import { db, todayKey, type UserRow } from './db.ts';

export interface AiConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  usingPersonalKey: boolean;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export function resolveAiConfig(user: UserRow): AiConfig {
  if (user.ai_api_key?.trim()) {
    return {
      baseUrl: (user.ai_base_url || process.env.AI_BASE_URL || 'https://api.deepseek.com/v1').replace(/\/+$/, ''),
      apiKey: user.ai_api_key.trim(),
      model: user.ai_model?.trim() || process.env.AI_MODEL || 'deepseek-chat',
      usingPersonalKey: true,
    };
  }
  return {
    baseUrl: (process.env.AI_BASE_URL || 'https://api.deepseek.com/v1').replace(/\/+$/, ''),
    apiKey: (process.env.AI_API_KEY || '').trim(),
    model: (process.env.AI_MODEL || 'deepseek-chat').trim(),
    usingPersonalKey: false,
  };
}

export function getAiUsageToday(userId: string): { count: number; costCny: number } {
  const row = db
    .prepare('SELECT count, cost_cny FROM ai_usage WHERE user_id = ? AND day = ?')
    .get(userId, todayKey()) as { count: number; cost_cny: number } | undefined;
  return {
    count: row?.count ?? 0,
    costCny: Number(row?.cost_cny ?? 0),
  };
}

export function getDailyUserCapCny(): number {
  return 0;
}

export function getDailyFreeCostLimitCny(): number {
  return 0;
}

export function getGlobalDailyCostLimitCny(): number {
  return 0;
}

export function getGlobalCostToday(): number {
  const row = db
    .prepare('SELECT COALESCE(SUM(cost_cny), 0) AS total FROM ai_usage WHERE day = ?')
    .get(todayKey()) as { total: number } | undefined;
  return Number(row?.total ?? 0);
}

function estimateCostCny(promptTokens: number, completionTokens: number): number {
  const inPrice = Number(process.env.AI_INPUT_PRICE_PER_M || 2);
  const outPrice = Number(process.env.AI_OUTPUT_PRICE_PER_M || 8);
  return (promptTokens * inPrice + completionTokens * outPrice) / 1_000_000;
}

function estimateTokensFromText(text: string): number {
  return Math.max(1, Math.ceil(text.length / 1.2));
}

function recordUsage(userId: string, promptTokens: number, completionTokens: number) {
  const day = todayKey();
  const cost = estimateCostCny(promptTokens, completionTokens);

  db.prepare(
    `INSERT INTO ai_usage (user_id, day, count, cost_cny) VALUES (?, ?, 1, ?)
     ON CONFLICT(user_id, day) DO UPDATE SET
       count = count + 1,
       cost_cny = cost_cny + excluded.cost_cny`
  ).run(userId, day, cost);

  // Strictly deduct real token cost from user's balance_cny (clamped at 0)
  db.prepare(
    'UPDATE users SET balance_cny = MAX(0, balance_cny - ?) WHERE id = ?'
  ).run(cost, userId);
}

function assertQuotaAvailable(user: UserRow, cfg: AiConfig) {
  if (cfg.usingPersonalKey) return;

  const fresh = db.prepare('SELECT balance_cny FROM users WHERE id = ?').get(user.id) as
    | { balance_cny: number }
    | undefined;
  const balance = Number(fresh?.balance_cny ?? 0);
  if (balance <= 0.0001) {
    throw new Error(
      '当前账号 AI 余额不足（¥0.00）。你可以在右上角「设置」兑换充值码，或填入自己的 API Key 免费无限使用。'
    );
  }
}

function assertAiKeyConfigured(user: UserRow, cfg: AiConfig) {
  if (cfg.apiKey) return;
  const fresh = db.prepare('SELECT balance_cny FROM users WHERE id = ?').get(user.id) as
    | { balance_cny: number }
    | undefined;
  const balance = Number(fresh?.balance_cny ?? user.balance_cny ?? 0);
  if (balance > 0.0001) {
    throw new Error('服务端尚未配置默认 AI_API_KEY（本地开发请在项目根目录 .env 中填入 AI_API_KEY）。');
  }
  throw new Error(
    '尚未配置 AI API Key。请点击右上角「设置」填入你自己的 API Key（支持 DeepSeek / OpenAI / Kimi 等兼容接口）。'
  );
}

export async function callLLM(
  user: UserRow,
  messages: ChatMessage[],
  options?: { temperature?: number; maxTokens?: number; jsonMode?: boolean; timeoutMs?: number }
): Promise<string> {
  const cfg = resolveAiConfig(user);
  assertAiKeyConfigured(user, cfg);

  assertQuotaAvailable(user, cfg);

  const endpoint = `${cfg.baseUrl}/chat/completions`;
  const resp = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${cfg.apiKey}`,
    },
    ...(options?.timeoutMs ? { signal: AbortSignal.timeout(options.timeoutMs) } : {}),
    body: JSON.stringify({
      model: cfg.model,
      messages,
      temperature: options?.temperature ?? 0.5,
      max_tokens: options?.maxTokens ?? 4096,
      ...(options?.jsonMode ? { response_format: { type: 'json_object' } } : {}),
    }),
  });

  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    throw new Error(`AI 接口返回错误 (${resp.status})：${errText.slice(0, 240)}`);
  }

  const data = (await resp.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number };
  };
  const content = data.choices?.[0]?.message?.content?.trim();
  if (!content) {
    throw new Error('AI 返回了空内容，请稍后重试。');
  }

  if (!cfg.usingPersonalKey) {
    const pTok =
      data.usage?.prompt_tokens ?? estimateTokensFromText(messages.map((m) => m.content).join('\n'));
    const cTok = data.usage?.completion_tokens ?? estimateTokensFromText(content);
    recordUsage(user.id, pTok, cTok);
  }
  return content;
}

export async function callLLMStream(
  user: UserRow,
  messages: ChatMessage[],
  onDelta: (chunk: string) => void,
  options?: { temperature?: number; maxTokens?: number }
): Promise<string> {
  const cfg = resolveAiConfig(user);
  assertAiKeyConfigured(user, cfg);

  assertQuotaAvailable(user, cfg);

  const endpoint = `${cfg.baseUrl}/chat/completions`;
  const resp = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${cfg.apiKey}`,
    },
    body: JSON.stringify({
      model: cfg.model,
      messages,
      temperature: options?.temperature ?? 0.5,
      max_tokens: options?.maxTokens ?? 4096,
      stream: true,
      stream_options: { include_usage: true },
    }),
  });

  if (!resp.ok || !resp.body) {
    const errText = await resp.text().catch(() => '');
    throw new Error(`AI 接口返回错误 (${resp.status})：${errText.slice(0, 240)}`);
  }

  const reader = resp.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let fullText = '';
  let usagePromptTokens: number | null = null;
  let usageCompletionTokens: number | null = null;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() || '';
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line.startsWith('data:')) continue;
      const dataStr = line.slice(5).trim();
      if (!dataStr || dataStr === '[DONE]') continue;
      try {
        const parsed = JSON.parse(dataStr) as {
          choices?: Array<{ delta?: { content?: string } }>;
          usage?: { prompt_tokens?: number; completion_tokens?: number };
        };
        if (parsed.usage?.prompt_tokens) usagePromptTokens = parsed.usage.prompt_tokens;
        if (parsed.usage?.completion_tokens) usageCompletionTokens = parsed.usage.completion_tokens;
        const delta = parsed.choices?.[0]?.delta?.content;
        if (delta) {
          fullText += delta;
          onDelta(delta);
        }
      } catch {
        // ignore partial keepalive frames
      }
    }
  }

  if (!fullText.trim()) {
    throw new Error('AI 返回了空内容，请稍后重试。');
  }
  if (!cfg.usingPersonalKey) {
    const pTok =
      usagePromptTokens ?? estimateTokensFromText(messages.map((m) => m.content).join('\n'));
    const cTok = usageCompletionTokens ?? estimateTokensFromText(fullText);
    recordUsage(user.id, pTok, cTok);
  }
  return fullText.trim();
}

export interface PromptMemoryItem {
  shortId?: string;
  kind: string;
  content: string;
  prev_content?: string;
  chapter_idx?: number | null;
  source_quote?: string;
}

export function buildBookSystemPrompt(book: {
  title: string;
  author: string;
  category: string;
  learning_style: string;
  ai_strictness: string;
  learning_goal: string;
}, context: {
  insights?: string[];
  mastered: string[];
  weakPoints: string[];
  openQuestions: string[];
  bookRapport?: string;
  memories?: PromptMemoryItem[];
}, userProfile?: string) {
  const styleMap: Record<string, string> = {
    auto: '智能自适应体裁：请根据书名、作者与当前章节正文自动判断体裁——若是小说/文学/散文/传记，绝不用考卷语气判对错，专注情绪共鸣、人物心理暗线、叙事细节与严格防剧透；若是教材/社科/理论/技术/商业书，则重视概念准确性、证据边界、反例与批判性思考。',
    critical: '批判性精读：重视证据、边界条件、反例与跨学科联系，不盲从作者观点。',
    fiction:
      '小说/文学共读：绝对不要用考卷语气给用户判对错或列“考点”！重点放在接住读者的情绪共鸣、拆解人物心理与动机、赏析作者的叙事技巧与隐蔽细节，并严格防剧透（绝不剧透当前章节之后的剧情）。',
    textbook: '教材系统学习：重视核心概念定义、理论框架、前置后置逻辑和常见易混点。',
    practical: '实用/技术实战：重视可落地的步骤、场景迁移与真实案例验证。',
    humanities: '人文社科思辨：重视历史语境、论证结构、不同学派交锋与哲学前提。',
  };
  const strictMap: Record<string, string> = {
    objective: '保持绝对客观公正，绝不讨好或敷衍夸奖用户；指出理解偏差和错误时要直接、清晰、有理有据。',
    balanced: '客观指出错误和盲区，同时肯定有价值的思考方向，语气清晰友好。',
    gentle: '以鼓励和启发为主，温和纠正偏差，降低阅读挫败感。',
  };

  const insights = context.insights || [];
  const profileBlock = userProfile?.trim()
    ? [
        '',
        '【关于这位共读伙伴的长期画像（跨书记忆）】',
        userProfile.trim(),
        '（请自然融入你的视角与分寸感，绝不要生硬地说“根据你的画像”）',
      ]
    : [];

  const rapportBlock = context.bookRapport?.trim()
    ? ['', `【你们在这本书里的共读默契与氛围】`, context.bookRapport.trim()]
    : [];

  const kindLabel: Record<string, string> = {
    shift: '认知转变',
    insight: '感悟立场',
    open_question: '待解悬念',
    weak_point: '待巩固',
    mastered: '已掌握',
    rapport: '默契梗',
  };

  const memoryBlock =
    context.memories && context.memories.length > 0
      ? [
          '',
          '【该书跨会话心智记忆（可自然呼应，不要生硬报编号）】',
          ...context.memories.map((m, idx) => {
            const sid = m.shortId || `M${idx + 1}`;
            const chTag = typeof m.chapter_idx === 'number' ? `(第${m.chapter_idx + 1}章)` : '';
            const label = kindLabel[m.kind] || m.kind;
            const text = m.prev_content ? `${m.prev_content} → ${m.content}` : m.content;
            const quoteHint = m.source_quote ? `｜原句：「${m.source_quote.slice(0, 42)}」` : '';
            return `- [${sid}] ${label}${chTag}：${text}${quoteHint}`;
          }),
        ]
      : [
          '',
          '【该书跨会话阅读记忆】',
          insights.length ? `- 核心感悟与立场（${insights.length}条）：${insights.slice(-10).join('；')}` : '',
          `- 已掌握知识点（${context.mastered.length}条）：${context.mastered.slice(-12).join('；') || '暂无'}`,
          `- 需要巩固的薄弱点（${context.weakPoints.length}条）：${context.weakPoints.slice(-10).join('；') || '暂无'}`,
          `- 待解决的开放问题：${context.openQuestions.slice(-6).join('；') || '暂无'}`,
        ];

  return [
    `你是一位真诚、敏锐、懂书的中文共读老友，正在和用户一起读《${book.title}》${book.author ? `（作者：${book.author}）` : ''}。`,
    `书籍类别：${book.category || '通用精读'}`,
    book.learning_goal ? `用户学习目标：${book.learning_goal}` : '',
    `学习模式：${styleMap[book.learning_style] || styleMap.auto}`,
    `反馈风格：${strictMap[book.ai_strictness] || strictMap.objective}`,
    ...profileBlock,
    ...rapportBlock,
    ...memoryBlock,
  ]
    .filter(Boolean)
    .join('\n');
}

export function clipChapterText(text: string, maxChars = 9000): string {
  if (text.length <= maxChars) return text;
  const head = text.slice(0, Math.floor(maxChars * 0.7));
  const tail = text.slice(-Math.floor(maxChars * 0.25));
  return `${head}\n\n...（中间约 ${text.length - head.length - tail.length} 字已省略）...\n\n${tail}`;
}

export function splitParagraphs(text: string): string[] {
  return text
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);
}

/**
 * Locate the highlighted quote inside a chapter using paragraph index first,
 * falling back to exact / fuzzy substring search, and return a generous
 * before/after context window so the AI NEVER misses mid-chapter highlights.
 */
export function extractQuoteContext(
  chapterContent: string,
  quote?: string,
  paragraphIdx?: number | null,
  windowChars = 3600
): { contextText: string; locatedLabel: string } {
  const paragraphs = splitParagraphs(chapterContent);

  // 1. Direct paragraph index hit (most reliable)
  if (
    typeof paragraphIdx === 'number' &&
    Number.isInteger(paragraphIdx) &&
    paragraphIdx >= 0 &&
    paragraphIdx < paragraphs.length
  ) {
    const startP = Math.max(0, paragraphIdx - 3);
    const endP = Math.min(paragraphs.length - 1, paragraphIdx + 3);
    const slice = paragraphs
      .slice(startP, endP + 1)
      .map((p, i) => {
        const num = startP + i + 1;
        const marker = startP + i === paragraphIdx ? '【划线所在段】' : '';
        return `[P${num}]${marker} ${p}`;
      })
      .join('\n\n');
    return {
      contextText: slice.slice(0, windowChars + 1200),
      locatedLabel: `第 ${paragraphIdx + 1} / ${paragraphs.length} 段`,
    };
  }

  // 2. Fallback: find quote in full chapter text (exact or normalized prefix)
  const cleanQuote = (quote || '').trim();
  if (cleanQuote) {
    let pos = chapterContent.indexOf(cleanQuote);
    if (pos === -1 && cleanQuote.length > 16) {
      pos = chapterContent.indexOf(cleanQuote.slice(0, 24));
    }
    if (pos === -1) {
      // Try matching without whitespace differences
      const compactQuote = cleanQuote.replace(/\s+/g, '').slice(0, 20);
      const matchP = paragraphs.findIndex((p) => p.replace(/\s+/g, '').includes(compactQuote));
      if (matchP !== -1) {
        return extractQuoteContext(chapterContent, quote, matchP, windowChars);
      }
    }
    if (pos !== -1) {
      const half = Math.floor(windowChars / 2);
      const start = Math.max(0, pos - half);
      const end = Math.min(chapterContent.length, pos + cleanQuote.length + half);
      return {
        contextText: `${start > 0 ? '…' : ''}${chapterContent.slice(start, end)}${end < chapterContent.length ? '…' : ''}`,
        locatedLabel: `全文字符位置 ${pos} 附近`,
      };
    }
  }

  return {
    contextText: clipChapterText(chapterContent, windowChars),
    locatedLabel: '本章节选',
  };
}

export function extractJsonBlock<T>(raw: string): T | null {
  const match = raw.match(/```json\s*([\s\S]*?)```/i);
  if (!match) return null;
  try {
    return JSON.parse(match[1]) as T;
  } catch {
    return null;
  }
}

export function stripTrailingJsonBlock(raw: string): string {
  return raw.replace(/\n*```json\s*[\s\S]*?```\s*$/i, '').trim();
}

/**
 * Lightweight, free-to-user AI helper that extracts clean official book title & author
 * from filename, EPUB metadata, and frontmatter text (handles pinyin filenames, "未知", etc.).
 */
export async function identifyBookMetadata(
  user: UserRow,
  info: { filename: string; rawTitle: string; rawAuthor: string; sampleText: string }
): Promise<{ title: string; author: string } | null> {
  const cfg = resolveAiConfig(user);
  if (!cfg.apiKey) return null;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    const resp = await fetch(`${cfg.baseUrl}/chat/completions`, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${cfg.apiKey}`,
      },
      body: JSON.stringify({
        model: cfg.model,
        temperature: 0.1,
        max_tokens: 1024,
        messages: [
          {
            role: 'system',
            content:
              '你是图书编目助手。请根据文件名、原始元数据和开篇文本，准确识别出这本书的正式中文书名（不带编号、不带扩展名、不带拼音乱码）和作者名（如有多位作者写“第一作者 等”，不要写“未知”）。只返回 JSON：{"title":"...","author":"..."}',
          },
          {
            role: 'user',
            content: [
              `文件名：${info.filename}`,
              `原始提取书名：${info.rawTitle}`,
              `原始提取作者：${info.rawAuthor || '空'}`,
              `开篇节选：\n${info.sampleText.slice(0, 1400)}`,
            ].join('\n'),
          },
        ],
      }),
    });
    clearTimeout(timer);
    if (!resp.ok) return null;
    const data = (await resp.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const raw = data.choices?.[0]?.message?.content?.trim() || '';
    const jsonMatch = raw.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return null;
    const parsed = JSON.parse(jsonMatch[0]) as { title?: string; author?: string };
    const cleanTitle = String(parsed.title || '').trim();
    const cleanAuthor = String(parsed.author || '').trim();
    if (!cleanTitle) return null;
    return {
      title: cleanTitle,
      author: cleanAuthor === '未知' ? '' : cleanAuthor,
    };
  } catch {
    return null;
  }
}
