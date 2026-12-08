import crypto from 'node:crypto';
import { db, nowIso, type UserRow } from './db.ts';
import { callLLM, extractJsonBlock, resolveAiConfig, type PromptMemoryItem } from './ai.ts';

export type MemoryKind = 'insight' | 'shift' | 'open_question' | 'weak_point' | 'mastered' | 'rapport';
export type MemoryStatus = 'active' | 'resolved' | 'superseded';

export interface BookMemoryRow {
  id: string;
  book_id: string;
  kind: MemoryKind;
  content: string;
  prev_content: string;
  status: MemoryStatus;
  chapter_idx: number | null;
  source_note_id: string;
  source_quote: string;
  reinforce_count: number;
  created_at: string;
  updated_at: string;
  shortId?: string;
}

export interface BookRef {
  id: string;
  title: string;
  author?: string;
  current_chapter_idx: number;
}

export interface MemoryMutationOps {
  add?: Array<{
    kind?: string;
    content?: string;
    sourceNoteIndex?: number | null;
    chapterIdx?: number | null;
    sourceQuote?: string;
  }>;
  evolve?: Array<{
    targetId?: string;
    action?: 'reinforce' | 'resolve' | 'shift';
    newContent?: string;
    sourceNoteIndex?: number | null;
  }>;
  bookRapport?: string;
}

export interface SourceNoteAnchor {
  id: string;
  chapter_idx: number;
  quote: string;
  thought: string;
}

export const SILENT_CONSOLIDATION_MIN_BALANCE_CNY = 0.05;
export const CONSOLIDATION_SIGNAL_THRESHOLD = 5;
export const CONSOLIDATION_COOLDOWN_MS = 3 * 60 * 1000;
export const MIND_REASONER_TIMEOUT_MS = 2500;

const VALID_KINDS = new Set<MemoryKind>([
  'insight',
  'shift',
  'open_question',
  'weak_point',
  'mastered',
  'rapport',
]);

const KIND_PRIORITY: Record<MemoryKind, number> = {
  rapport: 1,
  shift: 2,
  open_question: 3,
  insight: 4,
  weak_point: 5,
  mastered: 6,
};

const consolidatingBooks = new Set<string>();
const lastConsolidationAttemptAt = new Map<string, number>();

export function canRunBackgroundAi(user: UserRow, minBalanceCny = SILENT_CONSOLIDATION_MIN_BALANCE_CNY): boolean {
  const cfg = resolveAiConfig(user);
  if (!cfg.apiKey) return false;
  if (cfg.usingPersonalKey) return true;
  const fresh = db.prepare('SELECT balance_cny FROM users WHERE id = ?').get(user.id) as
    | { balance_cny: number }
    | undefined;
  return Number(fresh?.balance_cny ?? 0) >= minBalanceCny;
}

export function recordMindLog(entry: {
  userId: string;
  bookId?: string;
  bookTitle?: string;
  scene: string;
  inputPreview?: string;
  mind: unknown;
  outputPreview?: string;
  durationMs?: number;
}) {
  try {
    db.prepare(
      `INSERT INTO ai_mind_logs (id, user_id, book_id, book_title, scene, input_preview, mind_json, output_preview, duration_ms, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      crypto.randomUUID(),
      entry.userId,
      entry.bookId || '',
      (entry.bookTitle || '').slice(0, 80),
      entry.scene,
      (entry.inputPreview || '').slice(0, 240),
      JSON.stringify(entry.mind ?? {}),
      (entry.outputPreview || '').slice(0, 320),
      Math.max(0, Math.round(entry.durationMs || 0)),
      nowIso()
    );

    // Keep table compact (latest 80 entries)
    db.prepare(
      `DELETE FROM ai_mind_logs WHERE id NOT IN (
         SELECT id FROM ai_mind_logs ORDER BY created_at DESC LIMIT 80
       )`
    ).run();
  } catch {
    // Debug logging must never break production flow
  }
}

export function listMindLogs(limit = 50) {
  const safeLimit = Math.min(80, Math.max(1, Number(limit) || 50));
  const rows = db
    .prepare(
      `SELECT l.*, u.username, u.display_name
       FROM ai_mind_logs l
       LEFT JOIN users u ON u.id = l.user_id
       ORDER BY l.created_at DESC
       LIMIT ?`
    )
    .all(safeLimit) as Array<{
    id: string;
    user_id: string;
    username?: string;
    display_name?: string;
    book_id: string;
    book_title: string;
    scene: string;
    input_preview: string;
    mind_json: string;
    output_preview: string;
    duration_ms: number;
    created_at: string;
  }>;

  return rows.map((r) => {
    let mind: unknown = {};
    try {
      mind = JSON.parse(r.mind_json || '{}');
    } catch {
      mind = {};
    }
    return {
      id: r.id,
      userId: r.user_id,
      username: r.username || '',
      displayName: r.display_name || '',
      bookId: r.book_id,
      bookTitle: r.book_title,
      scene: r.scene,
      inputPreview: r.input_preview,
      mind,
      outputPreview: r.output_preview,
      durationMs: r.duration_ms,
      createdAt: r.created_at,
    };
  });
}

/**
 * Idempotently migrate legacy string arrays from book_contexts into book_memories
 * when a book has zero structured memory rows yet.
 */
export function ensureBookMemoriesMigrated(bookId: string) {
  const existingCount = db
    .prepare('SELECT COUNT(*) AS cnt FROM book_memories WHERE book_id = ?')
    .get(bookId) as { cnt: number };
  if (existingCount.cnt > 0) return;

  const ctxRow = db
    .prepare(
      'SELECT insights_json, mastered_json, weak_points_json, open_questions_json FROM book_contexts WHERE book_id = ?'
    )
    .get(bookId) as
    | {
        insights_json?: string;
        mastered_json?: string;
        weak_points_json?: string;
        open_questions_json?: string;
      }
    | undefined;
  if (!ctxRow) return;

  const pairs: Array<[MemoryKind, string[]]> = [
    ['insight', JSON.parse(ctxRow.insights_json || '[]')],
    ['weak_point', JSON.parse(ctxRow.weak_points_json || '[]')],
    ['open_question', JSON.parse(ctxRow.open_questions_json || '[]')],
    ['mastered', JSON.parse(ctxRow.mastered_json || '[]')],
  ];

  const now = nowIso();
  const ins = db.prepare(
    `INSERT INTO book_memories (id, book_id, kind, content, prev_content, status, chapter_idx, source_note_id, source_quote, reinforce_count, created_at, updated_at)
     VALUES (?, ?, ?, ?, '', 'active', NULL, '', '', 1, ?, ?)`
  );

  for (const [kind, list] of pairs) {
    for (const rawItem of list) {
      const text = String(rawItem || '').trim();
      if (!text) continue;
      ins.run(crypto.randomUUID(), bookId, kind, text, now, now);
    }
  }
}

export function listBookMemories(bookId: string): {
  active: BookMemoryRow[];
  history: BookMemoryRow[];
  bookRapport: string;
  pendingSignals: number;
  lastConsolidatedAt: string;
} {
  ensureBookMemoriesMigrated(bookId);

  const rows = db
    .prepare('SELECT * FROM book_memories WHERE book_id = ? ORDER BY updated_at DESC')
    .all(bookId) as unknown as BookMemoryRow[];

  const active = rows
    .filter((r) => r.status === 'active')
    .sort((a, b) => {
      const pa = KIND_PRIORITY[a.kind] ?? 9;
      const pb = KIND_PRIORITY[b.kind] ?? 9;
      if (pa !== pb) return pa - pb;
      if (b.reinforce_count !== a.reinforce_count) return b.reinforce_count - a.reinforce_count;
      return b.updated_at.localeCompare(a.updated_at);
    })
    .map((r, i) => ({ ...r, shortId: `M${i + 1}` }));

  const history = rows.filter((r) => r.status !== 'active').slice(0, 30);

  const meta = db
    .prepare(
      'SELECT book_rapport, pending_signals, last_consolidated_at FROM book_contexts WHERE book_id = ?'
    )
    .get(bookId) as
    | { book_rapport?: string; pending_signals?: number; last_consolidated_at?: string }
    | undefined;

  return {
    active,
    history,
    bookRapport: meta?.book_rapport || '',
    pendingSignals: Number(meta?.pending_signals ?? 0),
    lastConsolidatedAt: meta?.last_consolidated_at || '',
  };
}

export function toPromptMemoryItems(active: BookMemoryRow[], cap = 22): PromptMemoryItem[] {
  return active.slice(0, cap).map((m, idx) => ({
    shortId: m.shortId || `M${idx + 1}`,
    kind: m.kind,
    content: m.content,
    prev_content: m.prev_content || undefined,
    chapter_idx: m.chapter_idx,
    source_quote: m.source_quote || undefined,
  }));
}

export function syncLegacyContextFromMemories(bookId: string) {
  const rows = db
    .prepare("SELECT kind, content, prev_content FROM book_memories WHERE book_id = ? AND status = 'active' ORDER BY updated_at ASC")
    .all(bookId) as Array<{ kind: MemoryKind; content: string; prev_content: string }>;

  const insights: string[] = [];
  const mastered: string[] = [];
  const weakPoints: string[] = [];
  const openQuestions: string[] = [];

  for (const r of rows) {
    const text = r.kind === 'shift' && r.prev_content ? `${r.prev_content} → ${r.content}` : r.content;
    if (r.kind === 'insight' || r.kind === 'shift') insights.push(text);
    else if (r.kind === 'mastered') mastered.push(r.content);
    else if (r.kind === 'weak_point') weakPoints.push(r.content);
    else if (r.kind === 'open_question') openQuestions.push(r.content);
  }

  const dedupe = (arr: string[], cap: number) =>
    Array.from(new Set(arr.map((s) => s.trim()).filter(Boolean))).slice(-cap);

  const now = nowIso();
  const exists = db.prepare('SELECT book_id FROM book_contexts WHERE book_id = ?').get(bookId);
  if (exists) {
    db.prepare(
      `UPDATE book_contexts
       SET insights_json = ?, mastered_json = ?, weak_points_json = ?, open_questions_json = ?, updated_at = ?
       WHERE book_id = ?`
    ).run(
      JSON.stringify(dedupe(insights, 20)),
      JSON.stringify(dedupe(mastered, 30)),
      JSON.stringify(dedupe(weakPoints, 20)),
      JSON.stringify(dedupe(openQuestions, 12)),
      now,
      bookId
    );
  } else {
    db.prepare(
      `INSERT INTO book_contexts (book_id, insights_json, mastered_json, weak_points_json, open_questions_json, changelog_json, updated_at)
       VALUES (?, ?, ?, ?, ?, '[]', ?)`
    ).run(
      bookId,
      JSON.stringify(dedupe(insights, 20)),
      JSON.stringify(dedupe(mastered, 30)),
      JSON.stringify(dedupe(weakPoints, 20)),
      JSON.stringify(dedupe(openQuestions, 12)),
      now
    );
  }
}

export function deleteBookMemory(bookId: string, memoryId: string): boolean {
  const res = db.prepare('DELETE FROM book_memories WHERE id = ? AND book_id = ?').run(memoryId, bookId);
  if (res.changes > 0) {
    syncLegacyContextFromMemories(bookId);
    return true;
  }
  return false;
}

export function updateBookRapport(bookId: string, rapport: string) {
  const clean = rapport.trim().slice(0, 260);
  const exists = db.prepare('SELECT book_id FROM book_contexts WHERE book_id = ?').get(bookId);
  const now = nowIso();
  if (exists) {
    db.prepare('UPDATE book_contexts SET book_rapport = ?, updated_at = ? WHERE book_id = ?').run(
      clean,
      now,
      bookId
    );
  } else {
    db.prepare(
      `INSERT INTO book_contexts (book_id, book_rapport, updated_at) VALUES (?, ?, ?)`
    ).run(bookId, clean, now);
  }
}

function normalizeForMatch(text: string): string {
  return text.toLowerCase().replace(/[\s，。！？、；：“”‘’"'()（）\[\]【】]/g, '');
}

/**
 * Apply structured memory evolution operations (add / reinforce / resolve / shift)
 * with source-linked episode anchors and automatic capacity pruning.
 */
export function applyMemoryMutations(
  bookId: string,
  ops: MemoryMutationOps,
  sourceNotes: SourceNoteAnchor[] = [],
  defaultChapterIdx?: number | null
): { added: number; evolved: number; rapportUpdated: boolean } {
  ensureBookMemoriesMigrated(bookId);
  const current = listBookMemories(bookId).active;
  const byShortId = new Map<string, BookMemoryRow>();
  for (const m of current) {
    if (m.shortId) byShortId.set(m.shortId.toUpperCase(), m);
    byShortId.set(m.id, m);
  }

  const now = nowIso();
  let added = 0;
  let evolved = 0;
  let rapportUpdated = false;

  // 1. Evolve existing memories (reinforce / resolve / shift)
  if (Array.isArray(ops.evolve)) {
    for (const ev of ops.evolve) {
      const key = String(ev?.targetId || '').trim().toUpperCase();
      const target = byShortId.get(key) || byShortId.get(String(ev?.targetId || '').trim());
      if (!target) continue;

      const action = ev?.action;
      const anchor =
        typeof ev?.sourceNoteIndex === 'number' &&
        ev.sourceNoteIndex >= 1 &&
        ev.sourceNoteIndex <= sourceNotes.length
          ? sourceNotes[ev.sourceNoteIndex - 1]
          : null;

      if (action === 'reinforce') {
        db.prepare(
          `UPDATE book_memories SET reinforce_count = reinforce_count + 1, updated_at = ? WHERE id = ? AND book_id = ?`
        ).run(now, target.id, bookId);
        evolved++;
      } else if (action === 'resolve') {
        db.prepare(
          `UPDATE book_memories SET status = 'resolved', updated_at = ? WHERE id = ? AND book_id = ?`
        ).run(now, target.id, bookId);
        evolved++;
      } else if (action === 'shift') {
        const nextText = String(ev?.newContent || '').trim().slice(0, 120);
        if (!nextText || normalizeForMatch(nextText) === normalizeForMatch(target.content)) continue;
        const prev = target.prev_content || target.content;
        db.prepare(
          `UPDATE book_memories
           SET kind = 'shift',
               prev_content = ?,
               content = ?,
               status = 'active',
               chapter_idx = COALESCE(?, chapter_idx),
               source_note_id = CASE WHEN ? != '' THEN ? ELSE source_note_id END,
               source_quote = CASE WHEN ? != '' THEN ? ELSE source_quote END,
               reinforce_count = reinforce_count + 1,
               updated_at = ?
           WHERE id = ? AND book_id = ?`
        ).run(
          prev.slice(0, 120),
          nextText,
          anchor ? anchor.chapter_idx : defaultChapterIdx ?? null,
          anchor?.id || '',
          anchor?.id || '',
          anchor?.quote ? anchor.quote.slice(0, 90) : '',
          anchor?.quote ? anchor.quote.slice(0, 90) : '',
          now,
          target.id,
          bookId
        );
        evolved++;
      }
    }
  }

  // 2. Add new atomic memories (with near-duplicate reinforcement instead of bloating)
  const freshActive = db
    .prepare("SELECT * FROM book_memories WHERE book_id = ? AND status = 'active'")
    .all(bookId) as unknown as BookMemoryRow[];

  if (Array.isArray(ops.add)) {
    const ins = db.prepare(
      `INSERT INTO book_memories (id, book_id, kind, content, prev_content, status, chapter_idx, source_note_id, source_quote, reinforce_count, created_at, updated_at)
       VALUES (?, ?, ?, ?, '', 'active', ?, ?, ?, 1, ?, ?)`
    );
    for (const item of ops.add) {
      const kind = String(item?.kind || '').trim() as MemoryKind;
      const content = String(item?.content || '').trim().slice(0, 120);
      if (!VALID_KINDS.has(kind) || content.length < 3) continue;

      const normNew = normalizeForMatch(content);
      const dup = freshActive.find((m) => {
        const normOld = normalizeForMatch(m.content);
        return normOld === normNew || (normOld.length > 6 && (normOld.includes(normNew) || normNew.includes(normOld)));
      });
      if (dup) {
        db.prepare(
          'UPDATE book_memories SET reinforce_count = reinforce_count + 1, updated_at = ? WHERE id = ?'
        ).run(now, dup.id);
        evolved++;
        continue;
      }

      const anchor =
        typeof item?.sourceNoteIndex === 'number' &&
        item.sourceNoteIndex >= 1 &&
        item.sourceNoteIndex <= sourceNotes.length
          ? sourceNotes[item.sourceNoteIndex - 1]
          : null;

      const chapIdx =
        anchor !== null
          ? anchor.chapter_idx
          : typeof item?.chapterIdx === 'number'
          ? item.chapterIdx
          : defaultChapterIdx ?? null;
      const srcNoteId = anchor?.id || '';
      const srcQuote = (anchor?.quote || item?.sourceQuote || anchor?.thought || '').trim().slice(0, 90);

      const newId = crypto.randomUUID();
      ins.run(newId, bookId, kind, content, chapIdx, srcNoteId, srcQuote, now, now);
      freshActive.push({
        id: newId,
        book_id: bookId,
        kind,
        content,
        prev_content: '',
        status: 'active',
        chapter_idx: chapIdx,
        source_note_id: srcNoteId,
        source_quote: srcQuote,
        reinforce_count: 1,
        created_at: now,
        updated_at: now,
      });
      added++;
    }
  }

  // 3. Soft-prune if active memories grow beyond 32 items (retire oldest low-reinforce items)
  const totalActive = db
    .prepare("SELECT id FROM book_memories WHERE book_id = ? AND status = 'active' ORDER BY reinforce_count DESC, updated_at DESC")
    .all(bookId) as Array<{ id: string }>;
  if (totalActive.length > 32) {
    const toRetire = totalActive.slice(32);
    const updRetire = db.prepare("UPDATE book_memories SET status = 'superseded', updated_at = ? WHERE id = ?");
    for (const r of toRetire) {
      updRetire.run(now, r.id);
    }
  }

  // 4. Optional single-book rapport update
  if (typeof ops.bookRapport === 'string' && ops.bookRapport.trim().length >= 4) {
    updateBookRapport(bookId, ops.bookRapport);
    rapportUpdated = true;
  }

  syncLegacyContextFromMemories(bookId);
  return { added, evolved, rapportUpdated };
}

/**
 * Cross-book rolling reader profile update (silent background task).
 */
export async function maybeUpdateUserReadingProfile(user: UserRow, sourceLabel: string, snippet: string) {
  try {
    const cleanSnippet = snippet.trim();
    if (!cleanSnippet || cleanSnippet.length < 30) return;
    if (!canRunBackgroundAi(user, SILENT_CONSOLIDATION_MIN_BALANCE_CNY)) return;

    const latestRow = db.prepare('SELECT reading_profile FROM users WHERE id = ?').get(user.id) as
      | { reading_profile?: string }
      | undefined;
    const existingProfile = (latestRow?.reading_profile || '').trim();

    const start = Date.now();
    const raw = await callLLM(
      user,
      [
        {
          role: 'system',
          content:
            '你是私人阅读档案管理员，负责维护一份极简、高密度的「跨书读者画像」，帮助 AI 在后续阅读中真正懂这位读者。必须严格输出合法 JSON。',
        },
        {
          role: 'user',
          content: `请根据「现有画像」和「本次新阅读片段」，决定是否需要更新画像。

【更新原则】
1. 只记录能跨书迁移的长期特征：长期关注的母题、思维习惯（如爱找漏洞/爱联系现实/敏感人物动机）、偏好的交流风格（如讨厌说教/喜欢吐槽/重逻辑）。
2. 忽略单本书的琐碎细节或一次性闲聊；如果没有值得沉淀的新特征，直接返回 {"changed": false, "profile": ""}。
3. 若需要更新，请把新旧信息**融合成一份精炼文本**（不超过 280 字，3-5 条短句，用「- 」分行），淘汰过时或重复的描述，绝不无限追加。

【现有画像】
${existingProfile || '（暂无）'}

【本次新阅读片段（${sourceLabel}）】
${cleanSnippet.slice(0, 2600)}

严格输出 JSON：
{"changed": true, "profile": "- ..."}`,
        },
      ],
      { temperature: 0.3, maxTokens: 420, jsonMode: true }
    );

    let parsed: { changed?: boolean; profile?: string } | null = null;
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = extractJsonBlock(raw);
    }
    recordMindLog({
      userId: user.id,
      scene: 'profile_evolution',
      inputPreview: sourceLabel,
      mind: parsed || { raw: raw.slice(0, 200) },
      outputPreview: parsed?.changed ? parsed.profile || '' : '(无更新)',
      durationMs: Date.now() - start,
    });
    if (!parsed?.changed || !parsed.profile?.trim()) return;
    db.prepare('UPDATE users SET reading_profile = ? WHERE id = ?').run(
      parsed.profile.trim().slice(0, 800),
      user.id
    );
  } catch {
    // Silent background profile evolution — never interrupt user flow
  }
}

/**
 * Increment pending reading signals for a book and trigger sleep-time consolidation
 * once the signal waterline is reached.
 */
export function recordReadingSignal(user: UserRow, book: BookRef, weight: number, reason: string) {
  try {
    const exists = db.prepare('SELECT book_id, pending_signals FROM book_contexts WHERE book_id = ?').get(book.id) as
      | { book_id: string; pending_signals?: number }
      | undefined;
    const now = nowIso();
    let nextSignals = weight;
    if (exists) {
      nextSignals = Number(exists.pending_signals ?? 0) + weight;
      db.prepare('UPDATE book_contexts SET pending_signals = ?, updated_at = ? WHERE book_id = ?').run(
        nextSignals,
        now,
        book.id
      );
    } else {
      db.prepare(
        `INSERT INTO book_contexts (book_id, pending_signals, updated_at) VALUES (?, ?, ?)`
      ).run(book.id, nextSignals, now);
    }

    if (nextSignals >= CONSOLIDATION_SIGNAL_THRESHOLD) {
      void runBookSleepConsolidation(user, book, reason);
    }
  } catch {
    // Never disrupt primary user request
  }
}

/**
 * Trigger sleep-time consolidation on natural "chapter turn" boundaries when the user
 * left >= 2 thoughts in the chapter they just finished reading.
 */
export function maybeTriggerChapterSwitchConsolidation(user: UserRow, book: BookRef, prevChapterIdx: number) {
  try {
    const meta = db
      .prepare('SELECT last_consolidated_at FROM book_contexts WHERE book_id = ?')
      .get(book.id) as { last_consolidated_at?: string } | undefined;
    const watermark = meta?.last_consolidated_at || '';

    const countRow = db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM notes
         WHERE book_id = ? AND chapter_idx = ? AND TRIM(thought) != '' AND updated_at > ?`
      )
      .get(book.id, prevChapterIdx, watermark) as { cnt: number };

    if (countRow.cnt >= 2) {
      void runBookSleepConsolidation(user, book, `chapter_switch_from_${prevChapterIdx + 1}`);
    }
  } catch {
    // Silent guard
  }
}

/**
 * Engine 1: Async Sleep-Time Memory Consolidator (delta-only, locked, cooldown & low-balance protected).
 */
export async function runBookSleepConsolidation(
  user: UserRow,
  book: BookRef,
  reason: string,
  options?: { force?: boolean }
): Promise<boolean> {
  if (consolidatingBooks.has(book.id)) return false;

  const nowMs = Date.now();
  const lastAttempt = lastConsolidationAttemptAt.get(book.id) || 0;
  if (!options?.force && nowMs - lastAttempt < CONSOLIDATION_COOLDOWN_MS) {
    return false;
  }

  if (!canRunBackgroundAi(user, options?.force ? 0.0002 : SILENT_CONSOLIDATION_MIN_BALANCE_CNY)) {
    return false;
  }

  consolidatingBooks.add(book.id);
  lastConsolidationAttemptAt.set(book.id, nowMs);

  const start = Date.now();
  try {
    const state = listBookMemories(book.id);
    const watermark = state.lastConsolidatedAt || '';

    const deltaNotes = db
      .prepare(
        `SELECT id, chapter_idx, quote, thought, ai_review, chat_json, updated_at
         FROM notes
         WHERE book_id = ? AND updated_at > ? AND (TRIM(thought) != '' OR (chat_json IS NOT NULL AND chat_json != '' AND chat_json != '[]'))
         ORDER BY updated_at ASC
         LIMIT 12`
      )
      .all(book.id, watermark) as Array<{
      id: string;
      chapter_idx: number;
      quote: string;
      thought: string;
      ai_review: string;
      chat_json: string;
      updated_at: string;
    }>;

    if (deltaNotes.length === 0) {
      db.prepare('UPDATE book_contexts SET pending_signals = 0 WHERE book_id = ?').run(book.id);
      return false;
    }

    const anchors: SourceNoteAnchor[] = deltaNotes.map((n) => ({
      id: n.id,
      chapter_idx: n.chapter_idx,
      quote: n.quote || '',
      thought: n.thought || '',
    }));

    const existingList = state.active.length
      ? state.active
          .slice(0, 22)
          .map((m) => {
            const ch = typeof m.chapter_idx === 'number' ? `(第${m.chapter_idx + 1}章)` : '';
            const prev = m.prev_content ? `${m.prev_content} → ` : '';
            return `- [${m.shortId}] (${m.kind})${ch} ${prev}${m.content}`;
          })
          .join('\n')
      : '（暂无历史记忆）';

    const deltaLines = deltaNotes
      .map((n, i) => {
        let chatSnippet = '';
        try {
          const parsedChat = JSON.parse(n.chat_json || '[]') as Array<{ role: string; content: string }>;
          if (parsedChat.length > 0) {
            chatSnippet = `\n  延伸对话：${parsedChat
              .slice(-4)
              .map((m) => `${m.role === 'user' ? '读者' : 'AI'}：${m.content.replace(/\s+/g, ' ').slice(0, 120)}`)
              .join(' / ')}`;
          }
        } catch {
          // ignore
        }
        return `[N${i + 1}] (第${n.chapter_idx + 1}章) 摘抄：「${(n.quote || '').slice(0, 90)}」
  读者想法：${(n.thought || '（纯划线后聊天）').slice(0, 200)}${
          n.ai_review ? `\n  AI眉批：${n.ai_review.slice(0, 100)}` : ''
        }${chatSnippet}`;
      })
      .join('\n\n');

    const raw = await callLLM(
      user,
      [
        {
          role: 'system',
          content:
            '你是「共读」应用的后台睡眠期记忆整理器（MindMem Consolidator）。你要把读者最新的零散阅读痕迹，提炼成极简、可溯源、可演化的心智状态增量，让 AI 越读越懂他。必须严格输出合法 JSON。',
        },
        {
          role: 'user',
          content: `书籍：《${book.title}》${book.author ? `（${book.author}）` : ''}
当前本书共读默契：${state.bookRapport || '（暂无）'}

【当前已有的活跃记忆（带短编号 M#）】
${existingList}

【上次整理后的新阅读痕迹（带编号 N#）】
${deltaLines}

【整理规则】
1. 宁缺毋滥：纯打卡、无信息量感叹直接跳过；只提炼真正能帮助未来“接梗/懂他/发现认知变化”的高价值记忆（每次 add 最多 3 条）。
2. 优先演化已有记忆（evolve）：
   - 如果新痕迹再次印证了已有记忆 M#，用 {"targetId":"M#","action":"reinforce"}；
   - 如果旧悬念/薄弱点已经解决，用 {"targetId":"M#","action":"resolve"}；
   - 如果读者观点发生明显转变或反转，用 {"targetId":"M#","action":"shift","newContent":"新观点","sourceNoteIndex":1}！
3. 每条新增记忆（add）尽量绑定 sourceNoteIndex（对应 N# 的数字 1..${deltaNotes.length}），方便未来精准回捞原话。
4. kind 只能选：insight（核心感悟/立场）、open_question（待解悬念）、weak_point（待巩固偏差）、mastered（已掌握）、rapport（本书共读梗/对作者的态度）。
5. 仅当形成新的共读氛围或吐槽默契时，才填写 bookRapport（≤120字，覆盖式重写）；否则留空字符串 ""。

严格输出合法 JSON：
{
  "add": [
    {"kind": "insight", "content": "精炼表述(15-50字)", "sourceNoteIndex": 1}
  ],
  "evolve": [
    {"targetId": "M1", "action": "reinforce", "newContent": "", "sourceNoteIndex": 1}
  ],
  "bookRapport": ""
}`,
        },
      ],
      { temperature: 0.3, maxTokens: 750, jsonMode: true }
    );

    let parsed: MemoryMutationOps | null = null;
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = extractJsonBlock(raw);
    }

    const now = nowIso();
    let stats = { added: 0, evolved: 0, rapportUpdated: false };
    if (parsed) {
      stats = applyMemoryMutations(book.id, parsed, anchors, book.current_chapter_idx);
    }

    // Advance watermark & reset pending signals
    const ctxRow = db
      .prepare('SELECT consolidation_count FROM book_contexts WHERE book_id = ?')
      .get(book.id) as { consolidation_count?: number } | undefined;
    const nextCount = Number(ctxRow?.consolidation_count ?? 0) + 1;
    db.prepare(
      `UPDATE book_contexts
       SET last_consolidated_at = ?, pending_signals = 0, consolidation_count = ?, updated_at = ?
       WHERE book_id = ?`
    ).run(now, nextCount, now, book.id);

    recordMindLog({
      userId: user.id,
      bookId: book.id,
      bookTitle: book.title,
      scene: 'sleep_consolidation',
      inputPreview: `触发:${reason}｜增量笔记:${deltaNotes.length}条`,
      mind: parsed || {},
      outputPreview: `新增 ${stats.added} / 演化 ${stats.evolved}${stats.rapportUpdated ? ' / 更新默契' : ''}`,
      durationMs: Date.now() - start,
    });

    // Cascade cross-book profile check every 3 consolidations
    if (nextCount % 3 === 0 && (stats.added > 0 || stats.evolved > 0)) {
      void maybeUpdateUserReadingProfile(
        user,
        `《${book.title}》自动阅读沉淀`,
        deltaLines.slice(0, 2000)
      );
    }

    return true;
  } catch {
    return false;
  } finally {
    consolidatingBooks.delete(book.id);
  }
}

export interface ChatMindResult {
  userVibe: string;
  toneHint: string;
  recalledIds: string[];
  reason: string;
  recalledBlock: string;
  durationMs: number;
}

/**
 * Retrieve verbatim source episodes (quote, user's original thought, AI margin note,
 * and recent highlight-chat excerpt) from SQLite by memory shortIds (< 1ms).
 */
export function recallEpisodesByMemoryIds(
  bookId: string,
  activeMemories: BookMemoryRow[],
  recalledShortIds: string[]
): string {
  const cleanIds = Array.from(
    new Set((recalledShortIds || []).map((id) => String(id || '').trim().toUpperCase()).filter(Boolean))
  ).slice(0, 2);
  if (cleanIds.length === 0) return '';

  const byShort = new Map<string, BookMemoryRow>();
  for (const m of activeMemories) {
    if (m.shortId) byShort.set(m.shortId.toUpperCase(), m);
  }

  const lines: string[] = [];
  for (const sid of cleanIds) {
    const mem = byShort.get(sid);
    if (!mem) continue;
    const chTag = typeof mem.chapter_idx === 'number' ? `第 ${mem.chapter_idx + 1} 章` : '前文';
    if (mem.source_note_id) {
      const note = db
        .prepare('SELECT chapter_idx, quote, thought, ai_review, chat_json FROM notes WHERE id = ? AND book_id = ?')
        .get(mem.source_note_id, bookId) as
        | { chapter_idx: number; quote: string; thought: string; ai_review: string; chat_json: string }
        | undefined;
      if (note) {
        let chatTail = '';
        try {
          const hist = JSON.parse(note.chat_json || '[]') as Array<{ role: string; content: string }>;
          if (hist.length > 0) {
            chatTail = `｜当时还聊过：${hist
              .slice(-2)
              .map((h) => `${h.role === 'user' ? '他' : '你'}说「${h.content.replace(/\s+/g, ' ').slice(0, 70)}」`)
              .join('；')}`;
          }
        } catch {
          // ignore
        }
        lines.push(
          `- 回溯片段（第 ${note.chapter_idx + 1} 章，关联记忆「${mem.content}」）：原句「${(note.quote || '').slice(0, 80)}」→ 他当时写下「${(note.thought || '纯划线').slice(0, 140)}」${chatTail}`
        );
        continue;
      }
    }
    lines.push(
      `- 回溯记忆（${chTag}）：${mem.prev_content ? `${mem.prev_content} → ` : ''}${mem.content}${
        mem.source_quote ? `｜原句「${mem.source_quote.slice(0, 70)}」` : ''
      }`
    );
  }

  return lines.join('\n');
}

/**
 * Engine 2 (Scene B): Lightweight Pre-Call Mind Reasoner for real-time book/highlight chat.
 * Guarded by >= 3 active memories and strict 2.5s timeout so streaming never stalls.
 */
export async function runChatMindReasoner(params: {
  user: UserRow;
  book: BookRef;
  chapterTitle: string;
  userMessage: string;
  activeQuote?: string;
  activeMemories: BookMemoryRow[];
  bookRapport?: string;
}): Promise<ChatMindResult | null> {
  const { user, book, chapterTitle, userMessage, activeQuote, activeMemories, bookRapport } = params;
  if (activeMemories.length < 3) return null;
  if (!canRunBackgroundAi(user, 0.0002)) return null;

  const start = Date.now();
  try {
    const memIndex = activeMemories
      .slice(0, 18)
      .map((m) => {
        const ch = typeof m.chapter_idx === 'number' ? `(第${m.chapter_idx + 1}章)` : '';
        const txt = m.prev_content ? `${m.prev_content} → ${m.content}` : m.content;
        return `[${m.shortId}] ${ch} ${txt}`;
      })
      .join('\n');

    const raw = await callLLM(
      user,
      [
        {
          role: 'system',
          content:
            '你是共读老友说话前的 0.5 秒内心直觉（Mind Reasoner）。只做极速判断：读懂此刻语气、选出真正有隐含呼应的记忆编号（最多2个，没有则空数组）。必须严格输出极简 JSON。',
        },
        {
          role: 'user',
          content: `书：《${book.title}》「${chapterTitle}」
共读默契：${bookRapport || '无'}
${activeQuote ? `当前划线：「${activeQuote.slice(0, 120)}」` : ''}
用户刚说：「${userMessage.slice(0, 260)}」

【本书已有记忆索引】
${memIndex}

严格输出 JSON（recalledIds 宁缺毋滥，只有真正有暗线/观点呼应时才选，最多 2 个）：
{
  "userVibe": "一句话判断此刻情绪与意图(<=18字)",
  "toneHint": "给回复者的分寸建议(<=28字，例如：顺着吐槽接一句，别说教)",
  "recalledIds": ["M1"],
  "reason": "为何联想到这些记忆(<=25字，没联想则留空)"
}`,
        },
      ],
      {
        temperature: 0.2,
        maxTokens: 170,
        jsonMode: true,
        timeoutMs: MIND_REASONER_TIMEOUT_MS,
      }
    );

    let parsed: {
      userVibe?: string;
      toneHint?: string;
      recalledIds?: string[];
      reason?: string;
    } | null = null;
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = extractJsonBlock(raw);
    }
    if (!parsed) return null;

    const recalledIds = Array.isArray(parsed.recalledIds)
      ? parsed.recalledIds.map((x) => String(x || '').trim().toUpperCase()).filter(Boolean).slice(0, 2)
      : [];
    const episodeLines = recallEpisodesByMemoryIds(book.id, activeMemories, recalledIds);
    const toneHint = String(parsed.toneHint || '').trim();
    const userVibe = String(parsed.userVibe || '').trim();
    const reason = String(parsed.reason || '').trim();

    const blockParts: string[] = [];
    if (userVibe || toneHint) {
      blockParts.push(`- 此刻直觉：${userVibe}${toneHint ? `（回应分寸：${toneHint}）` : ''}`);
    }
    if (episodeLines) {
      blockParts.push(episodeLines);
    }

    const recalledBlock =
      blockParts.length > 0
        ? `【说话前的心智直觉与回溯原话（只供参考：有自然呼应就顺口带出，绝不要生硬地说“我查到你第X章写过”）】\n${blockParts.join('\n')}`
        : '';

    const durationMs = Date.now() - start;
    recordMindLog({
      userId: user.id,
      bookId: book.id,
      bookTitle: book.title,
      scene: 'chat_reasoner',
      inputPreview: userMessage.slice(0, 160),
      mind: { userVibe, toneHint, recalledIds, reason },
      outputPreview: episodeLines || toneHint || '(无回捞)',
      durationMs,
    });

    return {
      userVibe,
      toneHint,
      recalledIds,
      reason,
      recalledBlock,
      durationMs,
    };
  } catch {
    // Timeout or transient error: degrade gracefully with zero impact on streaming
    return null;
  }
}
