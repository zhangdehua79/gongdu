import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import cors from 'cors';
import multer from 'multer';
import { db, DATA_DIR, nowIso, type UserRow } from './db.ts';
import {
  hashPassword,
  verifyPassword,
  signToken,
  isInviteCodeValid,
  requireAuth,
  type AuthedRequest,
} from './auth.ts';
import { parseUploadedBook, parsePlainText } from './bookParser.ts';
import {
  callLLM,
  callLLMStream,
  identifyBookMetadata,
  resolveAiConfig,
  getAiUsageToday,
  getDailyFreeCostLimitCny,
  getGlobalDailyCostLimitCny,
  getGlobalCostToday,
  buildBookSystemPrompt,
  clipChapterText,
  extractQuoteContext,
  extractJsonBlock,
  stripTrailingJsonBlock,
  type ChatMessage,
} from './ai.ts';
import {
  listBookMemories,
  toPromptMemoryItems,
  applyMemoryMutations,
  deleteBookMemory,
  updateBookRapport,
  recordReadingSignal,
  maybeTriggerChapterSwitchConsolidation,
  maybeUpdateUserReadingProfile,
  runChatMindReasoner,
  recordMindLog,
  listMindLogs,
  type BookMemoryRow,
  type MemoryMutationOps,
  type SourceNoteAnchor,
} from './memory.ts';
import { ensureBuiltinBooksForUser, seedBuiltinBooksForAllUsers } from './builtinBooks.ts';

const app = express();
app.use(cors());
app.use(express.json({ limit: '5mb' }));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 50 * 1024 * 1024 },
});

interface BookRow {
  id: string;
  user_id: string;
  title: string;
  author: string;
  category: string;
  learning_style: string;
  ai_strictness: string;
  ai_reply_mode?: string;
  learning_goal: string;
  source_format: string;
  cover_url?: string;
  total_chapters: number;
  current_chapter_idx: number;
  current_paragraph_idx?: number | null;
  current_chapter_progress?: number;
  reading_progress_updated_at?: string;
  created_at: string;
  updated_at: string;
}

interface BookContextData {
  insights: string[];
  mastered: string[];
  weakPoints: string[];
  openQuestions: string[];
  changelog: Array<{ date: string; summary: string }>;
  bookRapport?: string;
  memories?: BookMemoryRow[];
  memoryHistory?: BookMemoryRow[];
}

function getBookForUser(bookId: string, userId: string): BookRow | null {
  const row = db
    .prepare('SELECT * FROM books WHERE id = ? AND user_id = ?')
    .get(bookId, userId) as BookRow | undefined;
  return row ?? null;
}

function getBookContext(bookId: string): BookContextData {
  const memState = listBookMemories(bookId);
  const row = db
    .prepare('SELECT * FROM book_contexts WHERE book_id = ?')
    .get(bookId) as
    | {
        insights_json?: string;
        mastered_json: string;
        weak_points_json: string;
        open_questions_json: string;
        changelog_json: string;
        book_rapport?: string;
      }
    | undefined;
  if (!row) {
    return {
      insights: [],
      mastered: [],
      weakPoints: [],
      openQuestions: [],
      changelog: [],
      bookRapport: memState.bookRapport,
      memories: memState.active,
      memoryHistory: memState.history,
    };
  }
  return {
    insights: JSON.parse(row.insights_json || '[]'),
    mastered: JSON.parse(row.mastered_json || '[]'),
    weakPoints: JSON.parse(row.weak_points_json || '[]'),
    openQuestions: JSON.parse(row.open_questions_json || '[]'),
    changelog: JSON.parse(row.changelog_json || '[]'),
    bookRapport: row.book_rapport || memState.bookRapport,
    memories: memState.active,
    memoryHistory: memState.history,
  };
}

function saveBookContext(bookId: string, ctx: BookContextData) {
  const dedupe = (arr: string[], cap: number) =>
    Array.from(new Set((arr || []).map((s) => String(s || '').trim()).filter(Boolean))).slice(-cap);
  db.prepare(
    `INSERT INTO book_contexts (book_id, insights_json, mastered_json, weak_points_json, open_questions_json, changelog_json, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(book_id) DO UPDATE SET
       insights_json = excluded.insights_json,
       mastered_json = excluded.mastered_json,
       weak_points_json = excluded.weak_points_json,
       open_questions_json = excluded.open_questions_json,
       changelog_json = excluded.changelog_json,
       updated_at = excluded.updated_at`
  ).run(
    bookId,
    JSON.stringify(dedupe(ctx.insights, 20)),
    JSON.stringify(dedupe(ctx.mastered, 30)),
    JSON.stringify(dedupe(ctx.weakPoints, 20)),
    JSON.stringify(dedupe(ctx.openQuestions, 12)),
    JSON.stringify((ctx.changelog || []).slice(0, 60)),
    nowIso()
  );
}

function evolveBookContext(
  current: BookContextData,
  delta: {
    insights?: string[];
    mastered?: string[];
    weakPoints?: string[];
    openQuestions?: string[];
    resolvedWeakPoints?: string[];
    resolvedOpenQuestions?: string[];
  }
): BookContextData {
  const removeMatched = (list: string[], resolved?: string[]) => {
    const cleanResolved = (resolved || []).map((r) => String(r || '').trim().toLowerCase()).filter(Boolean);
    if (cleanResolved.length === 0) return [...list];
    return list.filter((item) => {
      const lower = item.trim().toLowerCase();
      return !cleanResolved.some((r) => lower === r || lower.includes(r) || r.includes(lower));
    });
  };
  return {
    insights: [...(current.insights || []), ...(delta.insights || [])],
    mastered: [...(current.mastered || []), ...(delta.mastered || [])],
    weakPoints: [...removeMatched(current.weakPoints || [], delta.resolvedWeakPoints), ...(delta.weakPoints || [])],
    openQuestions: [
      ...removeMatched(current.openQuestions || [], delta.resolvedOpenQuestions),
      ...(delta.openQuestions || []),
    ],
    changelog: [...(current.changelog || [])],
  };
}

function buildRecentAttentionContext(bookId: string, chapterIdx: number, excludeNoteId?: string): string {
  const chapNotes = (
    db
      .prepare(
        `SELECT id, quote, thought, ai_review FROM notes
         WHERE book_id = ? AND chapter_idx = ?
         ORDER BY created_at DESC LIMIT 12`
      )
      .all(bookId, chapterIdx) as Array<{ id: string; quote: string; thought: string; ai_review: string }>
  )
    .filter((n) => !excludeNoteId || n.id !== excludeNoteId)
    .slice(0, 10)
    .reverse();

  const sections: string[] = [];

  if (chapNotes.length > 0) {
    const lines = chapNotes.map((n, i) => {
      const q = n.quote ? `「${n.quote.slice(0, 90)}」` : '';
      const t = n.thought?.trim() ? `想法：${n.thought.trim().slice(0, 160)}` : '（纯划线）';
      const ai = n.ai_review?.trim() ? ` [AI曾留眉批：${n.ai_review.trim().slice(0, 70)}]` : '';
      return `${i + 1}. ${q ? `${q} → ` : ''}${t}${ai}`;
    });
    sections.push(`【用户在本章已留下的其他划线与想法（近期注意力）】\n${lines.join('\n')}`);
  }

  if (chapNotes.length < 3) {
    const otherNotes = db
      .prepare(
        `SELECT chapter_idx, quote, thought FROM notes
         WHERE book_id = ? AND chapter_idx != ? AND TRIM(thought) != ''
         ORDER BY created_at DESC LIMIT 5`
      )
      .all(bookId, chapterIdx) as Array<{ chapter_idx: number; quote: string; thought: string }>;
    if (otherNotes.length > 0) {
      const lines = otherNotes.map(
        (n) => `- (第${n.chapter_idx + 1}章) ${n.quote ? `「${n.quote.slice(0, 60)}」→ ` : ''}${n.thought.trim().slice(0, 120)}`
      );
      sections.push(`【本书其他章节的近期想法】\n${lines.join('\n')}`);
    }
  }

  const savedDiscs = db
    .prepare(
      `SELECT title, summary FROM discussions
       WHERE book_id = ? AND saved = 1
       ORDER BY updated_at DESC LIMIT 4`
    )
    .all(bookId) as Array<{ title: string; summary: string }>;
  if (savedDiscs.length > 0) {
    const lines = savedDiscs.map((d) => `- ${d.title}${d.summary ? `：${d.summary.slice(0, 130)}` : ''}`);
    sections.push(`【本书近期精选讨论】\n${lines.join('\n')}`);
  }

  return sections.join('\n\n');
}

function isUserAdmin(user: UserRow): boolean {
  if (user.is_admin === 1) return true;
  const envAdmins = (process.env.ADMIN_USERNAMES || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (envAdmins.length > 0) {
    return envAdmins.includes(user.username.toLowerCase());
  }
  // If no ADMIN_USERNAMES configured, earliest registered user is admin
  const first = db.prepare('SELECT id FROM users ORDER BY created_at ASC LIMIT 1').get() as
    | { id: string }
    | undefined;
  return first?.id === user.id;
}

function sanitizeUser(user: UserRow) {
  const cfg = resolveAiConfig(user);
  const usage = getAiUsageToday(user.id);
  const dailyCostLimitCny = getDailyFreeCostLimitCny();
  return {
    id: user.id,
    username: user.username,
    displayName: user.display_name,
    aiBaseUrl: user.ai_base_url,
    hasPersonalAiKey: Boolean(user.ai_api_key?.trim()),
    aiModel: user.ai_model,
    hasWereadKey: Boolean(user.weread_api_key?.trim()),
    readingProfile: user.reading_profile || '',
    isAdmin: isUserAdmin(user),
    balanceCny: Number((user.balance_cny || 0).toFixed(4)),
    serverAiConfigured: Boolean(process.env.AI_API_KEY?.trim()),
    effectiveModel: cfg.model,
    usingPersonalKey: cfg.usingPersonalKey,
    dailyUsage: usage.count,
    dailyCostCny: Number(usage.costCny.toFixed(4)),
    dailyCostLimitCny,
  };
}

// ==================== Health & Auth ====================

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    inviteRequired: Boolean((process.env.INVITE_CODES || '').trim()),
    inviteBonusCny: Number(process.env.INVITE_BONUS_CNY || 1.0),
    serverAiConfigured: Boolean((process.env.AI_API_KEY || '').trim()),
  });
});

app.post('/api/auth/register-check', (req, res) => {
  const { username, inviteCode } = req.body || {};

  if (username !== undefined) {
    const cleanUser = String(username || '').trim().toLowerCase();
    if (!cleanUser || cleanUser.length < 2) {
      res.status(400).json({ error: '用户名至少需要 2 个字符' });
      return;
    }
    const exists = db.prepare('SELECT id FROM users WHERE username = ?').get(cleanUser);
    if (exists) {
      res.status(409).json({ error: '该用户名已被注册，换一个试试' });
      return;
    }
  }

  let inviteValid = false;
  let bonusCny = 0;
  if (inviteCode !== undefined) {
    const cleanInvite = String(inviteCode || '').trim();
    if (cleanInvite) {
      if (!isInviteCodeValid(cleanInvite)) {
        res.status(403).json({ error: '邀请码无效，请检查是否输入正确，或直接跳过普通注册' });
        return;
      }
      inviteValid = true;
      bonusCny = Number(process.env.INVITE_BONUS_CNY || 1.0);
    }
  }

  res.json({ ok: true, inviteValid, bonusCny });
});

app.post('/api/auth/register', (req, res) => {
  const {
    username,
    password,
    displayName,
    inviteCode,
    wereadApiKey,
    aiApiKey,
    aiBaseUrl,
    aiModel,
  } = req.body || {};
  const cleanUser = String(username || '').trim().toLowerCase();
  const cleanPass = String(password || '');
  const cleanName = String(displayName || username || '').trim();
  const cleanInvite = String(inviteCode || '').trim();
  const cleanWereadKey = String(wereadApiKey || '').trim();
  const cleanAiKey = String(aiApiKey || '').trim();
  const cleanAiBase = String(aiBaseUrl || '').trim();
  const cleanAiModel = String(aiModel || '').trim();

  if (!cleanUser || cleanUser.length < 2) {
    res.status(400).json({ error: '用户名至少需要 2 个字符' });
    return;
  }
  if (cleanPass.length < 6) {
    res.status(400).json({ error: '密码至少需要 6 位' });
    return;
  }

  // Open registration: no invite code -> ¥0 balance (BYOK); valid invite code -> ¥1.00 gift balance!
  let initialBalance = 0;
  if (cleanInvite) {
    if (!isInviteCodeValid(cleanInvite)) {
      res.status(403).json({ error: '邀请码无效；如果不填邀请码也可直接普通注册（需自备 API Key）' });
      return;
    }
    initialBalance = Number(process.env.INVITE_BONUS_CNY || 1.0);
  }

  const exists = db.prepare('SELECT id FROM users WHERE username = ?').get(cleanUser);
  if (exists) {
    res.status(409).json({ error: '该用户名已被注册' });
    return;
  }

  const id = crypto.randomUUID();
  const created = nowIso();
  db.prepare(
    `INSERT INTO users (id, username, display_name, password_hash, ai_base_url, ai_api_key, ai_model, weread_api_key, balance_cny, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    cleanUser,
    cleanName || cleanUser,
    hashPassword(cleanPass),
    cleanAiBase,
    cleanAiKey,
    cleanAiModel,
    cleanWereadKey,
    initialBalance,
    created
  );

  ensureBuiltinBooksForUser(id);
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(id) as unknown as UserRow;
  res.status(201).json({ token: signToken(id), user: sanitizeUser(user) });
});

app.post('/api/auth/login', (req, res) => {
  const { username, password } = req.body || {};
  const cleanUser = String(username || '').trim().toLowerCase();
  const user = db.prepare('SELECT * FROM users WHERE username = ?').get(cleanUser) as UserRow | undefined;
  if (!user || !verifyPassword(String(password || ''), user.password_hash)) {
    res.status(401).json({ error: '用户名或密码错误' });
    return;
  }
  res.json({ token: signToken(user.id), user: sanitizeUser(user) });
});

app.get('/api/auth/me', requireAuth, (req: AuthedRequest, res) => {
  res.json({ user: sanitizeUser(req.user!) });
});

app.put('/api/auth/settings', requireAuth, (req: AuthedRequest, res) => {
  const {
    displayName,
    aiBaseUrl,
    aiApiKey,
    aiModel,
    clearPersonalKey,
    wereadApiKey,
    clearWereadKey,
    readingProfile,
  } = req.body || {};
  const u = req.user!;
  const nextName = displayName !== undefined ? String(displayName).trim() || u.display_name : u.display_name;
  const nextBase = aiBaseUrl !== undefined ? String(aiBaseUrl).trim() : u.ai_base_url;
  const nextModel = aiModel !== undefined ? String(aiModel).trim() : u.ai_model;
  let nextKey = u.ai_api_key;
  if (clearPersonalKey) {
    nextKey = '';
  } else if (aiApiKey !== undefined && String(aiApiKey).trim().length > 0) {
    nextKey = String(aiApiKey).trim();
  }

  let nextWeread = u.weread_api_key || '';
  if (clearWereadKey) {
    nextWeread = '';
  } else if (wereadApiKey !== undefined && String(wereadApiKey).trim().length > 0) {
    nextWeread = String(wereadApiKey).trim();
  }

  const nextProfile =
    readingProfile !== undefined ? String(readingProfile || '').trim().slice(0, 800) : u.reading_profile || '';

  db.prepare(
    `UPDATE users SET display_name = ?, ai_base_url = ?, ai_api_key = ?, ai_model = ?, weread_api_key = ?, reading_profile = ? WHERE id = ?`
  ).run(nextName, nextBase, nextKey, nextModel, nextWeread, nextProfile, u.id);

  const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(u.id) as unknown as UserRow;
  res.json({ user: sanitizeUser(updated) });
});

// ==================== Books ====================

app.get('/api/books', requireAuth, (req: AuthedRequest, res) => {
  ensureBuiltinBooksForUser(req.user!.id);
  const rows = db
    .prepare(
      `SELECT b.*,
        (SELECT COUNT(*) FROM notes n WHERE n.book_id = b.id) AS notes_count,
        (SELECT COUNT(*) FROM discussions d WHERE d.book_id = b.id AND d.saved = 1) AS discussions_count,
        (SELECT COUNT(*) FROM exercises e WHERE e.book_id = b.id) AS exercises_count
       FROM books b
       WHERE b.user_id = ?
       ORDER BY b.updated_at DESC`
    )
    .all(req.user!.id);
  res.json({ books: rows });
});

app.post('/api/books/upload', requireAuth, upload.single('file'), async (req: AuthedRequest, res) => {
  try {
    if (!req.file) {
      res.status(400).json({ error: '请选择要上传的电子书文件（.epub / .pdf / .txt / .md）' });
      return;
    }

    const bookId = crypto.randomUUID();
    // Fix UTF-8 filenames sent as latin1 by multer
    const originalName = Buffer.from(req.file.originalname, 'latin1').toString('utf8');
    const parsed = await parseUploadedBook(req.file.buffer, originalName, bookId);

    const now = nowIso();
    const manualTitle = String(req.body.title || '').trim();
    const manualAuthor = String(req.body.author || '').trim();
    let title = manualTitle || parsed.title;
    let author = manualAuthor || parsed.author;

    // If user didn't manually type both title & author, let AI cleanly recognize official title & author!
    if (!manualTitle || !manualAuthor || !author || author === '未知') {
      const sampleText = parsed.chapters
        .slice(0, 5)
        .map((c) => `${c.title}\n${c.content.replace(/!\[[^\]]*\]\([^)]+\)/g, '').slice(0, 350)}`)
        .join('\n\n');
      const aiMeta = await identifyBookMetadata(req.user!, {
        filename: originalName,
        rawTitle: parsed.title,
        rawAuthor: parsed.author,
        sampleText,
      });
      if (aiMeta) {
        if (!manualTitle && aiMeta.title) title = aiMeta.title;
        if (!manualAuthor && aiMeta.author) author = aiMeta.author;
      }
    }
    const category = String(req.body.category || '通用精读').trim();
    const learningStyle = String(req.body.learningStyle || 'auto').trim();
    const aiStrictness = String(req.body.aiStrictness || 'objective').trim();
    const learningGoal = String(req.body.learningGoal || '').trim();

    db.prepare(
      `INSERT INTO books
        (id, user_id, title, author, category, learning_style, ai_strictness, learning_goal, source_format, cover_url, total_chapters, current_chapter_idx, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
    ).run(
      bookId,
      req.user!.id,
      title,
      author,
      category,
      learningStyle,
      aiStrictness,
      learningGoal,
      parsed.sourceFormat,
      parsed.coverUrl || '',
      parsed.chapters.length,
      now,
      now
    );

    const insertChap = db.prepare(
      `INSERT INTO chapters (id, book_id, idx, title, content, char_count) VALUES (?, ?, ?, ?, ?, ?)`
    );
    parsed.chapters.forEach((c, idx) => {
      insertChap.run(crypto.randomUUID(), bookId, idx, c.title, c.content, c.content.length);
    });

    saveBookContext(bookId, {
      insights: [],
      mastered: [],
      weakPoints: [],
      openQuestions: [],
      changelog: [{ date: now.slice(0, 10), summary: `上传《${title}》（共 ${parsed.chapters.length} 章）` }],
    });

    const book = getBookForUser(bookId, req.user!.id)!;

    // If user already bound WeRead API Key, automatically merge personal highlights & thoughts for this book
    let wereadSync: { matched: boolean; highlights: number; thoughts: number; wereadTitle?: string } | null = null;
    if (req.user!.weread_api_key?.trim()) {
      try {
        wereadSync = await Promise.race([
          autoSyncWeReadForLocalBook(req.user!, book),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 6000)),
        ]);
      } catch {
        wereadSync = null;
      }
    }

    res.status(201).json({
      book: getBookForUser(bookId, req.user!.id),
      wereadSync,
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : '电子书解析失败' });
  }
});

app.post('/api/books/text', requireAuth, (req: AuthedRequest, res) => {
  try {
    const { title, author, content, category, learningStyle, aiStrictness, learningGoal } = req.body || {};
    const cleanTitle = String(title || '').trim();
    const cleanContent = String(content || '').trim();
    if (!cleanTitle) {
      res.status(400).json({ error: '请输入书名或文章标题' });
      return;
    }
    if (cleanContent.length < 20) {
      res.status(400).json({ error: '正文内容太短（至少 20 字）' });
      return;
    }

    const parsed = parsePlainText(cleanContent, cleanTitle, 'md');
    const bookId = crypto.randomUUID();
    const now = nowIso();

    db.prepare(
      `INSERT INTO books
        (id, user_id, title, author, category, learning_style, ai_strictness, learning_goal, source_format, total_chapters, current_chapter_idx, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
    ).run(
      bookId,
      req.user!.id,
      cleanTitle,
      String(author || '').trim(),
      String(category || '文章精读').trim(),
      String(learningStyle || 'critical').trim(),
      String(aiStrictness || 'objective').trim(),
      String(learningGoal || '').trim(),
      'text',
      parsed.chapters.length,
      now,
      now
    );

    const insertChap = db.prepare(
      `INSERT INTO chapters (id, book_id, idx, title, content, char_count) VALUES (?, ?, ?, ?, ?, ?)`
    );
    parsed.chapters.forEach((c, idx) => {
      insertChap.run(crypto.randomUUID(), bookId, idx, c.title, c.content, c.content.length);
    });

    saveBookContext(bookId, {
      insights: [],
      mastered: [],
      weakPoints: [],
      openQuestions: [],
      changelog: [{ date: now.slice(0, 10), summary: `创建文本精读《${cleanTitle}》（共 ${parsed.chapters.length} 节）` }],
    });

    res.status(201).json({ book: getBookForUser(bookId, req.user!.id) });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : '创建失败' });
  }
});

app.get('/api/books/:id', requireAuth, (req: AuthedRequest, res) => {
  const book = getBookForUser(String(req.params.id), req.user!.id);
  if (!book) {
    res.status(404).json({ error: '书籍不存在' });
    return;
  }
  const rawChapters = db
    .prepare('SELECT id, idx, title, char_count FROM chapters WHERE book_id = ? ORDER BY idx ASC')
    .all(book.id) as Array<{ id: string; idx: number; title: string; char_count: number }>;
  const noteCountRows = db
    .prepare('SELECT chapter_idx, COUNT(*) AS cnt FROM notes WHERE book_id = ? GROUP BY chapter_idx')
    .all(book.id) as Array<{ chapter_idx: number; cnt: number }>;
  const noteCountMap = new Map<number, number>();
  for (const r of noteCountRows) noteCountMap.set(r.chapter_idx, Number(r.cnt || 0));
  const chapters = rawChapters.map((c) => ({
    ...c,
    notes_count: noteCountMap.get(c.idx) || 0,
  }));
  const context = getBookContext(book.id);
  res.json({ book, chapters, context });
});

app.patch('/api/books/:id', requireAuth, (req: AuthedRequest, res) => {
  const book = getBookForUser(String(req.params.id), req.user!.id);
  if (!book) {
    res.status(404).json({ error: '书籍不存在' });
    return;
  }
  const { currentChapterIdx, learningStyle, aiStrictness, aiReplyMode, learningGoal, title, author } = req.body || {};
  const prevChapterIdx = book.current_chapter_idx;
  const nextChapterIdx = typeof currentChapterIdx === 'number' ? currentChapterIdx : book.current_chapter_idx;
  db.prepare(
    `UPDATE books SET
      current_chapter_idx = ?,
      learning_style = ?,
      ai_strictness = ?,
      ai_reply_mode = ?,
      learning_goal = ?,
      title = ?,
      author = ?,
      updated_at = ?
     WHERE id = ?`
  ).run(
    nextChapterIdx,
    learningStyle ?? book.learning_style,
    aiStrictness ?? book.ai_strictness,
    aiReplyMode ?? book.ai_reply_mode ?? 'selective',
    learningGoal ?? book.learning_goal,
    title ?? book.title,
    author ?? book.author,
    nowIso(),
    book.id
  );
  if (nextChapterIdx !== prevChapterIdx) {
    maybeTriggerChapterSwitchConsolidation(req.user!, book, prevChapterIdx);
  }
  res.json({ book: getBookForUser(book.id, req.user!.id) });
});

app.patch('/api/books/:id/progress', requireAuth, (req: AuthedRequest, res) => {
  const book = getBookForUser(String(req.params.id), req.user!.id);
  if (!book) {
    res.status(404).json({ error: '书籍不存在' });
    return;
  }
  const rawChapterIdx = Number(req.body?.chapterIdx);
  if (!Number.isInteger(rawChapterIdx) || rawChapterIdx < 0) {
    res.status(400).json({ error: '无效的章节索引' });
    return;
  }
  if (book.total_chapters > 0 && rawChapterIdx >= book.total_chapters) {
    res.status(400).json({ error: '章节索引超出范围' });
    return;
  }
  const rawPIdx = req.body?.paragraphIdx;
  const paragraphIdx =
    rawPIdx === null || rawPIdx === undefined || rawPIdx === ''
      ? null
      : Number.isInteger(Number(rawPIdx)) && Number(rawPIdx) >= 0
        ? Number(rawPIdx)
        : null;
  const rawProgress = Number(req.body?.progress);
  const progress = Number.isFinite(rawProgress)
    ? Math.min(1, Math.max(0, Math.round(rawProgress * 10000) / 10000))
    : 0;

  const now = nowIso();
  const prevChapterIdx = book.current_chapter_idx;
  db.prepare(
    `UPDATE books SET
      current_chapter_idx = ?,
      current_paragraph_idx = ?,
      current_chapter_progress = ?,
      reading_progress_updated_at = ?,
      updated_at = ?
     WHERE id = ?`
  ).run(rawChapterIdx, paragraphIdx, progress, now, now, book.id);

  if (rawChapterIdx !== prevChapterIdx) {
    maybeTriggerChapterSwitchConsolidation(req.user!, book, prevChapterIdx);
  }
  res.json({
    ok: true,
    current_chapter_idx: rawChapterIdx,
    current_paragraph_idx: paragraphIdx,
    current_chapter_progress: progress,
    reading_progress_updated_at: now,
  });
});

app.patch('/api/books/:id/context', requireAuth, (req: AuthedRequest, res) => {
  const book = getBookForUser(String(req.params.id), req.user!.id);
  if (!book) {
    res.status(404).json({ error: '书籍不存在' });
    return;
  }
  const current = getBookContext(book.id);
  const { insights, mastered, weakPoints, openQuestions, bookRapport } = req.body || {};
  const next: BookContextData = {
    insights: Array.isArray(insights) ? insights.map(String) : current.insights,
    mastered: Array.isArray(mastered) ? mastered.map(String) : current.mastered,
    weakPoints: Array.isArray(weakPoints) ? weakPoints.map(String) : current.weakPoints,
    openQuestions: Array.isArray(openQuestions) ? openQuestions.map(String) : current.openQuestions,
    changelog: current.changelog,
  };
  saveBookContext(book.id, next);
  if (typeof bookRapport === 'string') {
    updateBookRapport(book.id, bookRapport);
  }
  res.json({ context: getBookContext(book.id) });
});

app.delete('/api/books/:id/memories/:memoryId', requireAuth, (req: AuthedRequest, res) => {
  const book = getBookForUser(String(req.params.id), req.user!.id);
  if (!book) {
    res.status(404).json({ error: '书籍不存在' });
    return;
  }
  deleteBookMemory(book.id, String(req.params.memoryId));
  res.json({ context: getBookContext(book.id) });
});

app.delete('/api/books/:id', requireAuth, (req: AuthedRequest, res) => {
  const book = getBookForUser(String(req.params.id), req.user!.id);
  if (!book) {
    res.status(404).json({ error: '书籍不存在' });
    return;
  }
  db.prepare('DELETE FROM books WHERE id = ?').run(book.id);
  // Clean up extracted book assets
  const assetsDir = path.join(DATA_DIR, 'book_assets', book.id);
  fs.rmSync(assetsDir, { recursive: true, force: true });
  res.json({ ok: true });
});

const BUILTIN_ASSETS_DIR = path.resolve(process.cwd(), 'server', 'builtinBooks', 'assets');
app.get('/api/builtin-assets/:file', (req, res) => {
  const fileName = path.basename(String(req.params.file));
  const filePath = path.join(BUILTIN_ASSETS_DIR, fileName);
  if (!fs.existsSync(filePath)) {
    res.status(404).end();
    return;
  }
  res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  res.sendFile(filePath);
});

app.get('/api/books/:id/assets/:file', (req, res) => {
  const bookId = path.basename(String(req.params.id));
  const fileName = path.basename(String(req.params.file));
  const filePath = path.join(DATA_DIR, 'book_assets', bookId, fileName);
  if (!fs.existsSync(filePath)) {
    res.status(404).end();
    return;
  }
  res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  res.sendFile(filePath);
});

app.get('/api/books/:id/chapters/:idx', requireAuth, (req: AuthedRequest, res) => {
  const book = getBookForUser(String(req.params.id), req.user!.id);
  if (!book) {
    res.status(404).json({ error: '书籍不存在' });
    return;
  }
  const idx = Number(req.params.idx);
  const chapter = db
    .prepare('SELECT * FROM chapters WHERE book_id = ? AND idx = ?')
    .get(book.id, idx);
  if (!chapter) {
    res.status(404).json({ error: '章节不存在' });
    return;
  }
  const prevChapterIdx = book.current_chapter_idx;
  const now = nowIso();
  let progressUpdatedAt = String(book.reading_progress_updated_at || '');
  if (idx !== prevChapterIdx) {
    progressUpdatedAt = now;
    db.prepare(
      `UPDATE books SET
        current_chapter_idx = ?,
        current_paragraph_idx = NULL,
        current_chapter_progress = 0,
        reading_progress_updated_at = ?,
        updated_at = ?
       WHERE id = ?`
    ).run(idx, now, now, book.id);
    maybeTriggerChapterSwitchConsolidation(req.user!, book, prevChapterIdx);
  } else {
    db.prepare('UPDATE books SET updated_at = ? WHERE id = ?').run(now, book.id);
  }
  res.json({ chapter, reading_progress_updated_at: progressUpdatedAt });
});

app.get('/api/books/:id/search', requireAuth, (req: AuthedRequest, res) => {
  const book = getBookForUser(String(req.params.id), req.user!.id);
  if (!book) {
    res.status(404).json({ error: '书籍不存在' });
    return;
  }
  const q = String(req.query.q || '').trim();
  if (!q) {
    res.json({ results: [] });
    return;
  }
  const qLower = q.toLowerCase();
  const chapters = db
    .prepare('SELECT idx, title, content FROM chapters WHERE book_id = ? ORDER BY idx ASC')
    .all(book.id) as Array<{ idx: number; title: string; content: string }>;

  const results: Array<{
    chapterIdx: number;
    chapterTitle: string;
    paragraphIdx: number;
    snippet: string;
  }> = [];

  for (const ch of chapters) {
    if (!ch.content.toLowerCase().includes(qLower)) continue;
    const paras = ch.content
      .split(/\n{2,}/)
      .map((p) => p.trim())
      .filter(Boolean);
    for (let pIdx = 0; pIdx < paras.length; pIdx++) {
      const p = paras[pIdx];
      if (/^!\[/.test(p)) continue;
      const pos = p.toLowerCase().indexOf(qLower);
      if (pos === -1) continue;
      const start = Math.max(0, pos - 28);
      const end = Math.min(p.length, pos + q.length + 42);
      const snippet = `${start > 0 ? '…' : ''}${p.slice(start, end)}${end < p.length ? '…' : ''}`;
      results.push({
        chapterIdx: ch.idx,
        chapterTitle: ch.title,
        paragraphIdx: pIdx,
        snippet,
      });
      if (results.length >= 50) break;
    }
    if (results.length >= 50) break;
  }

  res.json({ results });
});

// ==================== Context (AI_CONTEXT) ====================

app.get('/api/books/:id/context', requireAuth, (req: AuthedRequest, res) => {
  const book = getBookForUser(String(req.params.id), req.user!.id);
  if (!book) {
    res.status(404).json({ error: '书籍不存在' });
    return;
  }
  res.json({ context: getBookContext(book.id) });
});

app.put('/api/books/:id/context', requireAuth, (req: AuthedRequest, res) => {
  const book = getBookForUser(String(req.params.id), req.user!.id);
  if (!book) {
    res.status(404).json({ error: '书籍不存在' });
    return;
  }
  const current = getBookContext(book.id);
  const next: BookContextData = {
    insights: Array.isArray(req.body.insights) ? req.body.insights : current.insights,
    mastered: Array.isArray(req.body.mastered) ? req.body.mastered : current.mastered,
    weakPoints: Array.isArray(req.body.weakPoints) ? req.body.weakPoints : current.weakPoints,
    openQuestions: Array.isArray(req.body.openQuestions) ? req.body.openQuestions : current.openQuestions,
    changelog: current.changelog,
  };
  saveBookContext(book.id, next);
  res.json({ context: getBookContext(book.id) });
});

// ==================== Notes & AI Review ====================

app.get('/api/books/:id/notes', requireAuth, (req: AuthedRequest, res) => {
  const book = getBookForUser(String(req.params.id), req.user!.id);
  if (!book) {
    res.status(404).json({ error: '书籍不存在' });
    return;
  }
  const chapterIdx = req.query.chapterIdx;
  const notes =
    chapterIdx !== undefined
      ? db
          .prepare('SELECT * FROM notes WHERE book_id = ? AND chapter_idx = ? ORDER BY created_at DESC')
          .all(book.id, Number(chapterIdx))
      : db.prepare('SELECT * FROM notes WHERE book_id = ? ORDER BY chapter_idx ASC, created_at DESC').all(book.id);
  res.json({ notes });
});

async function maybeGenerateSilentMarginNote(
  user: UserRow,
  book: BookRow,
  chapterIdx: number,
  noteId: string,
  quote: string,
  paragraphIdx: number | null,
  thought: string
) {
  try {
    const cfg = resolveAiConfig(user);
    if (!cfg.apiKey) return;
    if (!cfg.usingPersonalKey) {
      const fresh = db.prepare('SELECT balance_cny FROM users WHERE id = ?').get(user.id) as
        | { balance_cny: number }
        | undefined;
      if (Number(fresh?.balance_cny ?? 0) <= 0.0001) return;
    }

    const start = Date.now();
    const chapter = db
      .prepare('SELECT title, content FROM chapters WHERE book_id = ? AND idx = ?')
      .get(book.id, chapterIdx) as { title: string; content: string } | undefined;
    const context = getBookContext(book.id);
    const memState = listBookMemories(book.id);
    const loc = chapter?.content ? extractQuoteContext(chapter.content, quote, paragraphIdx, 1200) : null;
    const recentAttention = buildRecentAttentionContext(book.id, chapterIdx, noteId);
    const replyMode = book.ai_reply_mode === 'every' ? 'every' : 'selective';

    const rule =
      replyMode === 'every'
        ? '用户希望每条想法都有回应（shouldReply 设为 true）。先在 mind 字段里感受语境再开口：该简短时只回一个表情（如 😂）或一句俏皮话，该深入时再认真展开，严禁过度解读或硬拔高度。'
        : '你就是坐他对面一起看这本书的真人朋友。先在 mind 字段里用内心戏读懂语境、判断有没有呼应前文记忆 [M#]，再决定怎么回应：\n- 觉得没必要接话（如纯打卡/“先睡了”/无信息量随手记）时，直接返回 shouldReply: false 留白；\n- 如果他只是在笑、吐槽或随口一乐（例如“哈哈哈神人”），回一个 😂 或顺口接一句 5-15 字的俏皮话就好，千万别过度解读、别硬拔高度、别强行写小作文；\n- 只有当他在认真提问、辨析概念或有明显逻辑盲区时，才展开说清楚；\n- 如果这条想法和他前面刚写过的想法或已有记忆 [M#] 有自然呼应（比如之前吐槽过同样的点），顺口点破会很惊喜，但绝不要生硬报编号或硬凑。';

    const prompt = `用户正在读《${book.title}》「${chapter?.title || `第${chapterIdx + 1}章`}」，刚写下了一条想法。
${rule}

必须严格输出合法 JSON（先填 mind 内心戏，再写 comment）：
{
  "mind": {
    "userVibe": "随口吐槽 / 情绪共鸣 / 认真发问 / 观点交锋 / 打卡留痕",
    "echoMemoryId": "若自然呼应了某条记忆则填 M1 等编号，否则填 null",
    "strategy": "留白不打扰 / 回表情或短接话 / 顺势点破呼应 / 认真拆解纠偏"
  },
  "shouldReply": true,
  "verdict": "仅在理论/社科书明确需要判断对错或概念偏差时才填（准确 / 基本正确 / 有偏差 / 错误），其余情况一律留空字符串 \"\"",
  "comment": "完全按 mind.strategy 自由把握长度——可以只是一个表情（如 😂）、一句话，或在需要讲清逻辑时展开，像真人朋友聊天，绝不强行拔高或凑字数"
}

【原文摘抄 / 语境】
${quote || '（针对本章整体）'}

【用户刚写的想法】
${thought}
${loc?.contextText ? `\n【附近原文参考】\n${loc.contextText.slice(0, 1100)}` : ''}${recentAttention ? `\n\n${recentAttention}` : ''}`;

    const raw = await callLLM(
      user,
      [
        {
          role: 'system',
          content: buildBookSystemPrompt(
            book,
            {
              ...context,
              bookRapport: memState.bookRapport,
              memories: toPromptMemoryItems(memState.active),
            },
            user.reading_profile
          ),
        },
        { role: 'user', content: prompt },
      ],
      { temperature: 0.5, maxTokens: 480, jsonMode: true }
    );
    let parsed: {
      mind?: { userVibe?: string; echoMemoryId?: string | null; strategy?: string };
      shouldReply?: boolean;
      verdict?: string;
      comment?: string;
    } | null = null;
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = extractJsonBlock(raw);
    }
    recordMindLog({
      userId: user.id,
      bookId: book.id,
      bookTitle: book.title,
      scene: 'margin_note',
      inputPreview: thought.slice(0, 180),
      mind: { ...(parsed?.mind || {}), shouldReply: Boolean(parsed?.shouldReply) },
      outputPreview: parsed?.shouldReply ? parsed.comment || '' : '(留白不打扰)',
      durationMs: Date.now() - start,
    });
    if (!parsed?.shouldReply || !parsed.comment?.trim()) return;

    db.prepare(
      'UPDATE notes SET ai_review = ?, review_verdict = ?, updated_at = ? WHERE id = ? AND book_id = ?'
    ).run(
      parsed.comment.trim(),
      String(parsed.verdict || '').trim().slice(0, 16),
      nowIso(),
      noteId,
      book.id
    );
  } catch {
    // Silent background task — never surface errors to disrupt reading flow
  }
}

app.post('/api/books/:id/notes', requireAuth, (req: AuthedRequest, res) => {
  const book = getBookForUser(String(req.params.id), req.user!.id);
  if (!book) {
    res.status(404).json({ error: '书籍不存在' });
    return;
  }
  const { chapterIdx, quote, paragraphIdx, thought } = req.body || {};
  const cleanQuote = String(quote || '').trim();
  const cleanThought = String(thought || '').trim();
  if (!cleanThought && !cleanQuote) {
    res.status(400).json({ error: '请先划线或写下你的思考' });
    return;
  }
  const id = crypto.randomUUID();
  const now = nowIso();
  const chapIdxNum = Number(chapterIdx ?? book.current_chapter_idx);
  const pIdx = typeof paragraphIdx === 'number' && Number.isInteger(paragraphIdx) ? paragraphIdx : null;
  db.prepare(
    `INSERT INTO notes (id, book_id, chapter_idx, quote, paragraph_idx, thought, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(id, book.id, chapIdxNum, cleanQuote, pIdx, cleanThought, now, now);

  const note = db.prepare('SELECT * FROM notes WHERE id = ?').get(id);
  res.status(201).json({ note });

  // Quietly let AI read the new thought in the background + record reading signal for sleep-time consolidation
  if (cleanThought) {
    void maybeGenerateSilentMarginNote(req.user!, book, chapIdxNum, id, cleanQuote, pIdx, cleanThought);
    recordReadingSignal(req.user!, book, 1, 'new_thought');
  }
});

app.delete('/api/books/:id/notes/:noteId', requireAuth, (req: AuthedRequest, res) => {
  const book = getBookForUser(String(req.params.id), req.user!.id);
  if (!book) {
    res.status(404).json({ error: '书籍不存在' });
    return;
  }
  db.prepare('DELETE FROM notes WHERE id = ? AND book_id = ?').run(String(req.params.noteId), book.id);
  res.json({ ok: true });
});

app.post('/api/books/:id/notes/:noteId/review', requireAuth, async (req: AuthedRequest, res) => {
  try {
    const book = getBookForUser(String(req.params.id), req.user!.id);
    if (!book) {
      res.status(404).json({ error: '书籍不存在' });
      return;
    }
    const note = db
      .prepare('SELECT * FROM notes WHERE id = ? AND book_id = ?')
      .get(String(req.params.noteId), book.id) as
      | { id: string; chapter_idx: number; quote: string; thought: string }
      | undefined;
    if (!note) {
      res.status(404).json({ error: '笔记不存在' });
      return;
    }

    const chapter = db
      .prepare('SELECT title, content FROM chapters WHERE book_id = ? AND idx = ?')
      .get(book.id, note.chapter_idx) as { title: string; content: string } | undefined;
    const context = getBookContext(book.id);

    const systemPrompt = buildBookSystemPrompt(book, context);
    const userPrompt = `请审阅用户针对《${book.title}》当前章节「${chapter?.title || `第${note.chapter_idx + 1}章`}」写下的一条读书笔记。

【规则】
1. 「原文摘抄」是书中原文，不要评价用户的文字水平；只检查书中观点本身或用户理解是否准确。
2. 「个人思考」是用户自己的判断，**必须给出明确结论**（准确 / 基本正确 / 有偏差 / 错误）并给出有深度的解析或反例。
3. 简短列出该段落附近用户可能遗漏的 1–2 个重要细节，并提 1 个启发性思考题。
4. 最后在回复末尾附一个 \`\`\`json 代码块，用于自动更新该书学习记忆（可为空数组）：
\`\`\`json
{
  "verdict": "准确|基本正确|有偏差|错误",
  "mastered": ["本次确认已掌握的知识点（简短）"],
  "weakPoints": ["本次暴露的薄弱点或偏差（简短）"],
  "openQuestions": ["值得后续追踪的开放问题（可选）"]
}
\`\`\`

【原文摘抄】
${note.quote || '（未摘抄具体段落，针对整章思考）'}

【用户个人思考】
${note.thought}

【当前章节原文参考】
${clipChapterText(chapter?.content || '', 7000)}`;

    const raw = await callLLM(req.user!, [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ]);

    const parsedMeta = extractJsonBlock<{
      verdict?: string;
      mastered?: string[];
      weakPoints?: string[];
      openQuestions?: string[];
    }>(raw);
    const cleanReview = stripTrailingJsonBlock(raw);
    const verdict = parsedMeta?.verdict || '已审阅';

    db.prepare('UPDATE notes SET ai_review = ?, review_verdict = ?, updated_at = ? WHERE id = ?').run(
      cleanReview,
      verdict,
      nowIso(),
      note.id
    );

    if (parsedMeta) {
      context.mastered.push(...(parsedMeta.mastered || []));
      context.weakPoints.push(...(parsedMeta.weakPoints || []));
      context.openQuestions.push(...(parsedMeta.openQuestions || []));
      context.changelog.unshift({
        date: nowIso().slice(0, 10),
        summary: `审阅笔记（${chapter?.title || `第${note.chapter_idx + 1}章`}）：${verdict}`,
      });
      saveBookContext(book.id, context);
    }

    const updatedNote = db.prepare('SELECT * FROM notes WHERE id = ?').get(note.id);
    res.json({ note: updatedNote, context: getBookContext(book.id) });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'AI 审阅失败' });
  }
});

app.post('/api/books/:id/notes/:noteId/review-stream', requireAuth, async (req: AuthedRequest, res) => {
  const book = getBookForUser(String(req.params.id), req.user!.id);
  if (!book) {
    res.status(404).json({ error: '书籍不存在' });
    return;
  }
  const note = db
    .prepare('SELECT * FROM notes WHERE id = ? AND book_id = ?')
    .get(String(req.params.noteId), book.id) as
    | { id: string; chapter_idx: number; quote: string; thought: string }
    | undefined;
  if (!note) {
    res.status(404).json({ error: '笔记不存在' });
    return;
  }

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const sendEvent = (event: string, data: unknown) => {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  try {
    const chapter = db
      .prepare('SELECT title, content FROM chapters WHERE book_id = ? AND idx = ?')
      .get(book.id, note.chapter_idx) as { title: string; content: string } | undefined;
    const context = getBookContext(book.id);

    const systemPrompt = buildBookSystemPrompt(book, context);
    const userPrompt = `请审阅用户针对《${book.title}》当前章节「${chapter?.title || `第${note.chapter_idx + 1}章`}」写下的一条读书笔记。

【规则】
1. 「原文摘抄」是书中原文，不要评价用户的文字水平；只检查书中观点本身或用户理解是否准确。
2. 「个人思考」是用户自己的判断，**必须给出明确结论**（准确 / 基本正确 / 有偏差 / 错误）并给出有深度的解析或反例。
3. 简短列出该段落附近用户可能遗漏的 1–2 个重要细节，并提 1 个启发性思考题。
4. 最后在回复末尾附一个 \`\`\`json 代码块，用于自动更新该书学习记忆（可为空数组）：
\`\`\`json
{
  "verdict": "准确|基本正确|有偏差|错误",
  "mastered": ["本次确认已掌握的知识点（简短）"],
  "weakPoints": ["本次暴露的薄弱点或偏差（简短）"],
  "openQuestions": ["值得后续追踪的开放问题（可选）"]
}
\`\`\`

【原文摘抄】
${note.quote || '（未摘抄具体段落，针对整章思考）'}

【用户个人思考】
${note.thought}

【当前章节原文参考】
${clipChapterText(chapter?.content || '', 7000)}`;

    const raw = await callLLMStream(
      req.user!,
      [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
      (delta) => sendEvent('delta', { delta })
    );

    const parsedMeta = extractJsonBlock<{
      verdict?: string;
      mastered?: string[];
      weakPoints?: string[];
      openQuestions?: string[];
    }>(raw);
    const cleanReview = stripTrailingJsonBlock(raw);
    const verdict = parsedMeta?.verdict || '已审阅';

    db.prepare('UPDATE notes SET ai_review = ?, review_verdict = ?, updated_at = ? WHERE id = ?').run(
      cleanReview,
      verdict,
      nowIso(),
      note.id
    );

    if (parsedMeta) {
      context.mastered.push(...(parsedMeta.mastered || []));
      context.weakPoints.push(...(parsedMeta.weakPoints || []));
      context.openQuestions.push(...(parsedMeta.openQuestions || []));
      context.changelog.unshift({
        date: nowIso().slice(0, 10),
        summary: `审阅笔记（${chapter?.title || `第${note.chapter_idx + 1}章`}）：${verdict}`,
      });
      saveBookContext(book.id, context);
    }

    const updatedNote = db.prepare('SELECT * FROM notes WHERE id = ?').get(note.id);
    sendEvent('done', { note: updatedNote, context: getBookContext(book.id) });
  } catch (err) {
    sendEvent('error', { error: err instanceof Error ? err.message : 'AI 审阅失败' });
  } finally {
    res.end();
  }
});

// ==================== Chapter-Level Holistic Review ====================

app.get('/api/books/:id/chapters/:idx/review', requireAuth, (req: AuthedRequest, res) => {
  const book = getBookForUser(String(req.params.id), req.user!.id);
  if (!book) {
    res.status(404).json({ error: '书籍不存在' });
    return;
  }
  const idx = Number(req.params.idx);
  const review = db
    .prepare('SELECT * FROM chapter_reviews WHERE book_id = ? AND chapter_idx = ?')
    .get(book.id, idx);
  res.json({ review: review || null });
});

app.post('/api/books/:id/chapters/:idx/review-stream', requireAuth, async (req: AuthedRequest, res) => {
  const book = getBookForUser(String(req.params.id), req.user!.id);
  if (!book) {
    res.status(404).json({ error: '书籍不存在' });
    return;
  }
  const idx = Number(req.params.idx);
  const chapter = db
    .prepare('SELECT title, content FROM chapters WHERE book_id = ? AND idx = ?')
    .get(book.id, idx) as { title: string; content: string } | undefined;
  if (!chapter) {
    res.status(404).json({ error: '章节不存在' });
    return;
  }

  const chapterNotes = db
    .prepare('SELECT * FROM notes WHERE book_id = ? AND chapter_idx = ? ORDER BY created_at ASC')
    .all(book.id, idx) as Array<{
    id: string;
    quote: string;
    paragraph_idx: number | null;
    thought: string;
  }>;

  if (chapterNotes.length === 0) {
    res.status(400).json({ error: '本章还没有任何想法或笔记，先划词写几条想法再整章审阅吧' });
    return;
  }

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const sendEvent = (event: string, data: unknown) => {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  try {
    const context = getBookContext(book.id);
    const memState = listBookMemories(book.id);
    const systemPrompt = buildBookSystemPrompt(
      book,
      {
        ...context,
        bookRapport: memState.bookRapport,
        memories: toPromptMemoryItems(memState.active),
      },
      req.user!.reading_profile
    );

    const formattedNotes = chapterNotes
      .map((n, i) => {
        const loc = extractQuoteContext(chapter.content, n.quote, n.paragraph_idx, 1200);
        const hasThought = Boolean(n.thought && n.thought.trim());
        return [
          `### 标记 ${i + 1}${n.paragraph_idx !== null ? `（原文第 ${n.paragraph_idx + 1} 段附近）` : ''}`,
          n.quote ? `- **原文摘抄**：${n.quote}` : '- **原文摘抄**：（针对本章整体）',
          hasThought
            ? `- **用户个人思考**：${n.thought}`
            : '- **类型**：纯划线（用户标记了重点但未写想法，请帮他拆解这句话的深层机制、背景或容易误解之处）',
          n.quote ? `- **对应原文上下文**：${loc.contextText.slice(0, 1200)}` : '',
        ]
          .filter(Boolean)
          .join('\n');
      })
      .join('\n\n');

    const unnumberedNotesForChat = chapterNotes
      .map((n) => {
        const hasThought = Boolean(n.thought && n.thought.trim());
        const qPart = n.quote ? `「${n.quote.slice(0, 140)}」` : '（本章整体）';
        return hasThought ? `- 摘抄 ${qPart} → 他的想法：${n.thought}` : `- 纯划线：${qPart}`;
      })
      .join('\n');

    const replyMode = book.ai_reply_mode === 'every' ? 'every' : 'selective';
    const replyModeRule =
      replyMode === 'every'
        ? `【回复策略：逐条把关】
- 所有用户写了「想法」的条目必须逐条给出明确眉批；
- 纯划线（未写想法）只挑其中最关键、容易误解或最有张力的 2-4 条写眉批，其余直接跳过不要硬凑。`
        : `【回复策略：随性留白（默认）】
- 像高情商、懂分寸的真人书友一样，**只挑真正有明确观点、疑问、反驳、洞见或理解偏差的条目写眉批**；
- 遇到纯感叹、自言自语（如“神奇”“哈哈”“太真实了”“先睡了”等）或普通纯划线，**直接跳过不要放进 noteReviews，留白比硬凑废话更懂他**（只有当你真的发现绝妙暗线或反直觉盲区时才顺手写一条）。`;

    const chatReviewPrompt = `用户刚读完《${book.title}》的「${chapter.title}」，顺手把这章留下的划线和想法递给你看。请你像一个刚读完同一章的聪明老友，用 2–3 段自然流畅的话（总共 200–350 字左右）聊聊这一章的整体感受。

【硬性要求】
1. **绝对不要**写「标记 1 / 标记 2 / 标记 3」、**不要**用「## 总览」「## 遗漏知识点」「## 延伸思考题」这种报告标题，也不要列 1/2/3 清单。
2. 只谈整章最核心的感受、你注意到的 1 个亮点或盲区（若能自然呼应他前面章节的「阅读记忆」可以顺口带一句），并顺手抛出 1 个最值得掰扯的问题邀请他接话。
3. 末尾自然补一句类似“具体几处眉批我已经贴回正文对应的划线下面了，点开就能看”即可。
4. 如果是小说/文学类，严禁剧透、绝不判对错；如果是社科/理论类，客观直给不讨好。

---
【用户这章随手留下的划线和想法】
${unnumberedNotesForChat}

---
【本章原文参考】
${clipChapterText(chapter.content, 12000)}`;

    const marginNotesPrompt = `你正在为《${book.title}》「${chapter.title}」的用户划线/想法撰写「书边眉批」，并静默更新阅读记忆。
${replyModeRule}

【重要原则 — 不限制字数，严禁过度解读】
- 完全按每条想法的真实语境决定怎么回：他在笑或吐槽时，一个 😂 或一句 10 字俏皮话比 100 字小作文好一万倍；只有他在认真辨析、提问或出现理解盲区时，才展开把逻辑讲透。
- 不要硬拔高度、不要强行升华、不要凑字数。

必须严格输出合法 JSON 对象，结构如下：
{
  "noteReviews": [
    {
      "index": 1,
      "verdict": "仅在理论书明确需要评判概念对错时填（准确 / 基本正确 / 有偏差 / 错误），普通随感/玩笑/文学书一律留空字符串 \"\"",
      "comment": "按语境自由把握长度，可以是一个表情、一句话，或有深度的简短解析"
    }
  ],
  "memoryOps": {
    "add": [
      {"kind": "insight", "content": "本章新增的核心感悟/待解悬念/薄弱点/已掌握/共读梗(15-50字)", "sourceNoteIndex": 1}
    ],
    "evolve": [
      {"targetId": "M1", "action": "resolve 或 reinforce 或 shift", "newContent": "仅 shift 时填写新观点", "sourceNoteIndex": 1}
    ],
    "bookRapport": "若形成了新的共读氛围或吐槽默契可简短更新(<=120字)，无变化留空字符串"
  }
}
注：
- 只把你决定要眉批的条目放进 noteReviews（index 对应下方编号 1..${chapterNotes.length}），决定留白跳过的条目不要放进 noteReviews；
- memoryOps.add 中 kind 只能选 insight / open_question / weak_point / mastered / rapport，每章新增 0-4 条最精华的记忆，并尽量绑定 sourceNoteIndex；
- memoryOps.evolve 可针对系统提示词中的已有记忆 [M#] 标记已解决(resolve)、再次印证(reinforce)或观点转变(shift)。

---
【用户本章的全部划线与想法】
${formattedNotes}

---
【本章原文参考】
${clipChapterText(chapter.content, 12000)}`;

    // Run natural conversational stream AND guaranteed-JSON per-note annotations in parallel!
    const [rawChat, rawMeta] = await Promise.all([
      callLLMStream(
        req.user!,
        [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: chatReviewPrompt },
        ],
        (delta) => sendEvent('delta', { delta }),
        { temperature: 0.65, maxTokens: 2048 }
      ),
      callLLM(
        req.user!,
        [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: marginNotesPrompt },
        ],
        { temperature: 0.4, maxTokens: 3000, jsonMode: true }
      ).catch(() => ''),
    ]);

    let parsedMeta: {
      noteReviews?: Array<{ index?: number; verdict?: string; comment?: string }>;
      memoryOps?: MemoryMutationOps;
      insights?: string[];
      mastered?: string[];
      weakPoints?: string[];
      openQuestions?: string[];
      resolvedWeakPoints?: string[];
      resolvedOpenQuestions?: string[];
    } | null = null;
    if (rawMeta) {
      try {
        parsedMeta = JSON.parse(rawMeta);
      } catch {
        parsedMeta = extractJsonBlock(rawMeta);
      }
    }
    const cleanReview = stripTrailingJsonBlock(rawChat);
    const now = nowIso();

    // Persist each per-note AI commentary directly into the notes table so it appears inline with the highlight!
    if (Array.isArray(parsedMeta?.noteReviews)) {
      const updNote = db.prepare(
        'UPDATE notes SET ai_review = ?, review_verdict = ?, updated_at = ? WHERE id = ? AND book_id = ?'
      );
      for (const item of parsedMeta.noteReviews) {
        const idxNum = Number(item?.index);
        const comment = String(item?.comment || '').trim();
        const verdict = String(item?.verdict || '').trim().slice(0, 16);
        if (!Number.isInteger(idxNum) || idxNum < 1 || idxNum > chapterNotes.length || !comment) continue;
        const targetNote = chapterNotes[idxNum - 1];
        updNote.run(comment, verdict, now, targetNote.id, book.id);
      }
    }

    db.prepare(
      `INSERT INTO chapter_reviews (book_id, chapter_idx, review_md, notes_count, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(book_id, chapter_idx) DO UPDATE SET
         review_md = excluded.review_md,
         notes_count = excluded.notes_count,
         updated_at = excluded.updated_at`
    ).run(book.id, idx, cleanReview, chapterNotes.length, now);

    if (parsedMeta) {
      const anchors: SourceNoteAnchor[] = chapterNotes.map((n) => ({
        id: n.id,
        chapter_idx: idx,
        quote: n.quote || '',
        thought: n.thought || '',
      }));
      if (parsedMeta.memoryOps) {
        const stats = applyMemoryMutations(book.id, parsedMeta.memoryOps, anchors, idx);
        recordMindLog({
          userId: req.user!.id,
          bookId: book.id,
          bookTitle: book.title,
          scene: 'chapter_review',
          inputPreview: `${chapter.title}（${chapterNotes.length} 条想法）`,
          mind: parsedMeta.memoryOps,
          outputPreview: `新增 ${stats.added} / 演化 ${stats.evolved}`,
        });
      } else {
        const evolved = evolveBookContext(context, parsedMeta);
        saveBookContext(book.id, evolved);
      }
      const freshCtx = getBookContext(book.id);
      freshCtx.changelog.unshift({
        date: now.slice(0, 10),
        summary: `整章审阅「${chapter.title}」（${chapterNotes.length} 条想法）`,
      });
      saveBookContext(book.id, freshCtx);
      db.prepare(
        'UPDATE book_contexts SET last_consolidated_at = ?, pending_signals = 0, updated_at = ? WHERE book_id = ?'
      ).run(now, now, book.id);
    }

    // Quietly evolve cross-book user reading profile in background
    void maybeUpdateUserReadingProfile(
      req.user!,
      `《${book.title}》${chapter.title} 整章审阅`,
      `【用户想法】\n${unnumberedNotesForChat.slice(0, 1500)}\n\n【整章总评】\n${cleanReview.slice(0, 800)}`
    );

    const savedReview = db
      .prepare('SELECT * FROM chapter_reviews WHERE book_id = ? AND chapter_idx = ?')
      .get(book.id, idx);
    const updatedNotes = db
      .prepare('SELECT * FROM notes WHERE book_id = ? AND chapter_idx = ? ORDER BY created_at DESC')
      .all(book.id, idx);
    sendEvent('done', { review: savedReview, notes: updatedNotes, context: getBookContext(book.id) });
  } catch (err) {
    sendEvent('error', { error: err instanceof Error ? err.message : '整章审阅失败' });
  } finally {
    res.end();
  }
});

// ==================== Discussions ====================

app.get('/api/books/:id/discussions', requireAuth, (req: AuthedRequest, res) => {
  const book = getBookForUser(String(req.params.id), req.user!.id);
  if (!book) {
    res.status(404).json({ error: '书籍不存在' });
    return;
  }
  const rows = db
    .prepare('SELECT * FROM discussions WHERE book_id = ? ORDER BY updated_at DESC')
    .all(book.id) as Array<Record<string, unknown>>;
  res.json({
    discussions: rows.map((r) => ({
      ...r,
      messages: JSON.parse(String(r.messages_json || '[]')),
    })),
  });
});

app.post('/api/books/:id/discussions/chat', requireAuth, async (req: AuthedRequest, res) => {
  try {
    const book = getBookForUser(String(req.params.id), req.user!.id);
    if (!book) {
      res.status(404).json({ error: '书籍不存在' });
      return;
    }
    const { discussionId, chapterIdx, message, quote } = req.body || {};
    const userMsg = String(message || '').trim();
    if (!userMsg) {
      res.status(400).json({ error: '请输入想讨论的问题' });
      return;
    }

    const chapIdx = Number(chapterIdx ?? book.current_chapter_idx);
    const chapter = db
      .prepare('SELECT title, content FROM chapters WHERE book_id = ? AND idx = ?')
      .get(book.id, chapIdx) as { title: string; content: string } | undefined;

    let discId = discussionId ? String(discussionId) : '';
    let history: Array<{ role: 'user' | 'assistant'; content: string }> = [];

    if (discId) {
      const existing = db
        .prepare('SELECT * FROM discussions WHERE id = ? AND book_id = ?')
        .get(discId, book.id) as { messages_json: string } | undefined;
      if (existing) {
        history = JSON.parse(existing.messages_json || '[]');
      } else {
        discId = '';
      }
    }

    const combinedUserMsg = quote ? `> 原文摘抄：${String(quote).trim()}\n\n${userMsg}` : userMsg;
    const context = getBookContext(book.id);

    const llmMessages: ChatMessage[] = [
      {
        role: 'system',
        content: `${buildBookSystemPrompt(book, context)}

当前阅读章节：「${chapter?.title || `第${chapIdx + 1}章`}」
以下是本章节原文摘录，回答问题时请尽量对照原文，不要编造书中未提及的内容：
---
${clipChapterText(chapter?.content || '', 8000)}`,
      },
      ...history.slice(-12),
      { role: 'user', content: combinedUserMsg },
    ];

    const reply = await callLLM(req.user!, llmMessages);
    const nextHistory = [
      ...history,
      { role: 'user' as const, content: combinedUserMsg },
      { role: 'assistant' as const, content: reply },
    ];

    const now = nowIso();
    if (!discId) {
      discId = crypto.randomUUID();
      const autoTitle = userMsg.length > 24 ? `${userMsg.slice(0, 24)}…` : userMsg;
      db.prepare(
        `INSERT INTO discussions (id, book_id, chapter_idx, title, messages_json, saved, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 0, ?, ?)`
      ).run(discId, book.id, chapIdx, autoTitle, JSON.stringify(nextHistory), now, now);
    } else {
      db.prepare('UPDATE discussions SET messages_json = ?, updated_at = ? WHERE id = ?').run(
        JSON.stringify(nextHistory),
        now,
        discId
      );
    }

    const row = db.prepare('SELECT * FROM discussions WHERE id = ?').get(discId) as Record<string, unknown>;
    res.json({
      discussion: { ...row, messages: JSON.parse(String(row.messages_json || '[]')) },
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : '讨论请求失败' });
  }
});

function isExplicitSaveCommand(text: string): boolean {
  const t = text.trim();
  if (!t || t.length > 60) return false;
  return (
    /^(保存|记录一下|保存对话|保存讨论|沉淀对话|沉淀讨论|存一下|记一下)[！!。.\s]*$/.test(t) ||
    /(保存|记录|存一下|存下来|记下来|沉淀).{0,8}(对话|讨论|聊天|这段|这个|这次)/.test(t)
  );
}

async function generateConversationTitle(
  user: UserRow,
  messages: Array<{ role: string; content: string }>,
  fallback: string
): Promise<string> {
  try {
    const snippet = messages
      .slice(0, 8)
      .map((m) => `${m.role === 'user' ? '用户' : 'AI'}：${m.content.slice(0, 220)}`)
      .join('\n');
    const raw = await callLLM(
      user,
      [
        {
          role: 'system',
          content: '请为下面的读书对话取一个简洁、具体、有辨识度的中文标题（8-18字），只输出标题本身，不要引号、序号或任何解释。',
        },
        { role: 'user', content: snippet },
      ],
      { temperature: 0.4, maxTokens: 60 }
    );
    const cleaned = raw
      .replace(/^["'「『《【\s]+|["'」』》】\s。！!]+$/g, '')
      .split(/\r?\n/)[0]
      .trim();
    if (cleaned.length >= 2) return cleaned.slice(0, 26);
  } catch {
    // fall back gracefully
  }
  return fallback.slice(0, 24);
}

async function saveBookDiscussionWithSummary(
  user: UserRow,
  book: BookRow,
  chapterIdx: number,
  messages: Array<{ role: 'user' | 'assistant'; content: string }>,
  existingDiscId?: string
) {
  const transcript = messages.map((m) => `${m.role === 'user' ? '用户' : 'AI'}：${m.content}`).join('\n\n');
  let title = '';
  let summary = '';
  let meta: {
    title?: string;
    summary?: string;
    memoryOps?: MemoryMutationOps;
    insights?: string[];
    mastered?: string[];
    openQuestions?: string[];
    resolvedWeakPoints?: string[];
    resolvedOpenQuestions?: string[];
  } | null = null;

  const existingCtx = getBookContext(book.id);
  const memState = listBookMemories(book.id);
  const memIndexText = memState.active.length
    ? memState.active
        .slice(0, 18)
        .map((m) => `[${m.shortId}] (${m.kind}) ${m.prev_content ? `${m.prev_content} → ` : ''}${m.content}`)
        .join('\n')
    : '（暂无）';

  try {
    const raw = await callLLM(
      user,
      [
        {
          role: 'system',
          content:
            '你是知识沉淀助手。请把下面的读书讨论提炼为简洁标题、一段 3-5 句的核心洞见总结，并同步演化该书的心智记忆。必须严格输出合法 JSON。',
        },
        {
          role: 'user',
          content: `当前《${book.title}》已有活跃记忆：
${memIndexText}

请严格输出合法 JSON：
{
  "title": "不超过20字的主题标题",
  "summary": "3-5 句自然精炼的核心洞见总结",
  "memoryOps": {
    "add": [
      {"kind": "insight / mastered / open_question / rapport", "content": "讨论中沉淀的核心认知或新悬念(0-3条)"}
    ],
    "evolve": [
      {"targetId": "M1", "action": "resolve / reinforce / shift", "newContent": "仅 shift 时填新观点"}
    ],
    "bookRapport": "若讨论形成了新的共读默契可微调(<=120字)，无变化留空字符串"
  }
}

【讨论记录】
${transcript.slice(0, 8000)}`,
        },
      ],
      { temperature: 0.35, maxTokens: 900, jsonMode: true }
    );
    try {
      meta = JSON.parse(raw);
    } catch {
      meta = extractJsonBlock(raw);
    }
    summary = meta?.summary?.trim() || stripTrailingJsonBlock(raw);
    title = meta?.title?.trim() || '';
  } catch {
    // fallback if LLM fails
  }

  if (!title) {
    const firstUser = messages.find((m) => m.role === 'user')?.content || '读书讨论';
    title = firstUser.replace(/^>.*?\n+/s, '').trim().slice(0, 20) || '读书讨论';
  }

  const now = nowIso();
  let discId = existingDiscId || '';
  if (discId) {
    db.prepare(
      'UPDATE discussions SET title = ?, messages_json = ?, summary = ?, saved = 1, updated_at = ? WHERE id = ? AND book_id = ?'
    ).run(title, JSON.stringify(messages), summary, now, discId, book.id);
  } else {
    discId = crypto.randomUUID();
    db.prepare(
      `INSERT INTO discussions (id, book_id, chapter_idx, title, messages_json, summary, saved, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`
    ).run(discId, book.id, chapterIdx, title, JSON.stringify(messages), summary, now, now);
  }

  if (meta?.memoryOps) {
    const stats = applyMemoryMutations(book.id, meta.memoryOps, [], chapterIdx);
    recordMindLog({
      userId: user.id,
      bookId: book.id,
      bookTitle: book.title,
      scene: 'discussion_save',
      inputPreview: `设为精选：${title}`,
      mind: meta.memoryOps,
      outputPreview: `新增 ${stats.added} / 演化 ${stats.evolved}`,
    });
  } else if (meta) {
    const evolved = evolveBookContext(existingCtx, meta);
    saveBookContext(book.id, evolved);
  }
  const freshCtx = getBookContext(book.id);
  freshCtx.changelog.unshift({ date: now.slice(0, 10), summary: `沉淀讨论：${title}` });
  saveBookContext(book.id, freshCtx);
  db.prepare('UPDATE book_contexts SET last_consolidated_at = ?, pending_signals = 0, updated_at = ? WHERE book_id = ?').run(
    now,
    now,
    book.id
  );

  // Quietly evolve cross-book user reading profile in background
  void maybeUpdateUserReadingProfile(
    user,
    `《${book.title}》精选讨论：${title}`,
    `${summary ? `【讨论总结】\n${summary}\n\n` : ''}【对话节选】\n${transcript.slice(0, 1800)}`
  );

  const updated = db.prepare('SELECT * FROM discussions WHERE id = ?').get(discId) as Record<string, unknown>;
  return {
    discussion: { ...updated, messages: JSON.parse(String(updated.messages_json || '[]')) },
    context: getBookContext(book.id),
  };
}

app.post('/api/books/:id/discussions/open-stream', requireAuth, async (req: AuthedRequest, res) => {
  const book = getBookForUser(String(req.params.id), req.user!.id);
  if (!book) {
    res.status(404).json({ error: '书籍不存在' });
    return;
  }

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const sendEvent = (event: string, data: unknown) => {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  try {
    const sys = buildLiaoliaoSystemPrompt(req.user!, 'book', book.id);
    const openerInstruction =
      '用户刚点开「让 AI 主动聊聊本书」。请你主动开场：直接切入他在这本书里留下的某条具体划线、想法、薄弱点或当前章节里一个容易被忽视的张力点，给出你的敏锐观察，再抛出 1 个有锋芒、值得展开讨论的具体问题（自然流畅，不必客套寒暄）。';
    const opening = await callLLMStream(
      req.user!,
      [
        { role: 'system', content: sys },
        { role: 'user', content: openerInstruction },
      ],
      (delta) => sendEvent('delta', { delta }),
      { temperature: 0.7 }
    );
    // Ephemeral by default — only saved to DB when user explicitly clicks Save or asks AI to save
    sendEvent('done', {
      saved: false,
      messages: [{ role: 'assistant', content: opening }],
    });
  } catch (err) {
    sendEvent('error', { error: err instanceof Error ? err.message : '开启本书聊聊失败' });
  } finally {
    res.end();
  }
});

app.post('/api/books/:id/discussions/chat-stream', requireAuth, async (req: AuthedRequest, res) => {
  const book = getBookForUser(String(req.params.id), req.user!.id);
  if (!book) {
    res.status(404).json({ error: '书籍不存在' });
    return;
  }
  const { discussionId, chapterIdx, message, quote, paragraphIdx, messages: clientMessages, noteId } = req.body || {};
  const userMsg = String(message || '').trim();
  if (!userMsg) {
    res.status(400).json({ error: '请输入想讨论的问题' });
    return;
  }

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const sendEvent = (event: string, data: unknown) => {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  try {
    const chapIdx = Number(chapterIdx ?? book.current_chapter_idx);
    const chapter = db
      .prepare('SELECT title, content FROM chapters WHERE book_id = ? AND idx = ?')
      .get(book.id, chapIdx) as { title: string; content: string } | undefined;

    let discId = discussionId ? String(discussionId) : '';
    let history: Array<{ role: 'user' | 'assistant'; content: string }> = [];

    if (discId) {
      const existing = db
        .prepare('SELECT * FROM discussions WHERE id = ? AND book_id = ?')
        .get(discId, book.id) as { messages_json: string } | undefined;
      if (existing) {
        history = JSON.parse(existing.messages_json || '[]');
      } else {
        discId = '';
      }
    } else if (Array.isArray(clientMessages)) {
      history = clientMessages
        .filter((m): m is { role: 'user' | 'assistant'; content: string } =>
          Boolean(m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
        )
        .slice(-24);
    }

    const pIdx = typeof paragraphIdx === 'number' && Number.isInteger(paragraphIdx) ? paragraphIdx : null;
    const cleanQuote = String(quote || '').trim();
    const cleanNoteId = noteId ? String(noteId).trim() : '';
    const combinedUserMsg = cleanQuote ? `> 原文摘抄：${cleanQuote}\n\n${userMsg}` : userMsg;
    const context = getBookContext(book.id);
    const memState = listBookMemories(book.id);
    const recentAttention = buildRecentAttentionContext(book.id, chapIdx, cleanNoteId || undefined);

    let activeNoteBlock = '';
    if (cleanNoteId) {
      const noteRow = db
        .prepare('SELECT quote, thought, ai_review FROM notes WHERE id = ? AND book_id = ?')
        .get(cleanNoteId, book.id) as { quote: string; thought: string; ai_review: string } | undefined;
      if (noteRow) {
        const parts = [
          noteRow.quote ? `- 原文摘抄：「${noteRow.quote}」` : '',
          noteRow.thought?.trim() ? `- 用户原本写下的想法：${noteRow.thought.trim()}` : '- 类型：纯划线',
          noteRow.ai_review?.trim() ? `- AI 之前留下的眉批：${noteRow.ai_review.trim()}` : '',
        ].filter(Boolean);
        if (parts.length > 0) {
          activeNoteBlock = `【当前正在围绕这条划线聊天】\n${parts.join('\n')}`;
        }
      }
    }

    // Engine 2 (Option A): Lightweight pre-call Mind Reasoner with 2.5s timeout guard
    // Only fires when the book has >= 3 active memories; pulls exact source episodes from SQLite!
    const mindResult = await runChatMindReasoner({
      user: req.user!,
      book,
      chapterTitle: chapter?.title || `第${chapIdx + 1}章`,
      userMessage: userMsg,
      activeQuote: cleanQuote,
      activeMemories: memState.active,
      bookRapport: memState.bookRapport,
    });

    const located =
      chapter?.content && (cleanQuote || pIdx !== null)
        ? extractQuoteContext(chapter.content, cleanQuote, pIdx, 4200)
        : null;

    const chapterRefSection = located
      ? `【用户划线定位（${located.locatedLabel}）及前后成对上下文】\n${located.contextText}\n\n【本章节选概览】\n${clipChapterText(chapter?.content || '', 3200)}`
      : `以下是本章节原文摘录，回答问题时请尽量对照原文：\n---\n${clipChapterText(chapter?.content || '', 7500)}`;

    const llmMessages: ChatMessage[] = [
      {
        role: 'system',
        content: [
          buildBookSystemPrompt(
            book,
            {
              ...context,
              bookRapport: memState.bookRapport,
              memories: toPromptMemoryItems(memState.active),
            },
            req.user!.reading_profile
          ),
          `当前阅读章节：「${chapter?.title || `第${chapIdx + 1}章`}」`,
          mindResult?.recalledBlock || '',
          activeNoteBlock,
          recentAttention,
          chapterRefSection,
        ]
          .filter(Boolean)
          .join('\n\n'),
      },
      ...history.slice(-12),
      { role: 'user', content: combinedUserMsg },
    ];

    const reply = await callLLMStream(req.user!, llmMessages, (delta) =>
      sendEvent('delta', { delta })
    );

    const nextHistory = [
      ...history,
      { role: 'user' as const, content: combinedUserMsg },
      { role: 'assistant' as const, content: reply },
    ];

    const now = nowIso();
    // If this chat is attached to a specific highlight note, always persist its messages right on the note
    if (cleanNoteId) {
      db.prepare('UPDATE notes SET chat_json = ?, updated_at = ? WHERE id = ? AND book_id = ?').run(
        JSON.stringify(nextHistory),
        now,
        cleanNoteId,
        book.id
      );
      if (nextHistory.length >= 4 && nextHistory.length % 4 === 0) {
        recordReadingSignal(req.user!, book, 2, 'highlight_chat');
      }
    }

    if (discId) {
      db.prepare('UPDATE discussions SET messages_json = ?, updated_at = ? WHERE id = ?').run(
        JSON.stringify(nextHistory),
        now,
        discId
      );
      if (isExplicitSaveCommand(userMsg)) {
        const savedRes = await saveBookDiscussionWithSummary(req.user!, book, chapIdx, nextHistory, discId);
        sendEvent('done', { saved: true, ...savedRes });
      } else {
        const row = db.prepare('SELECT * FROM discussions WHERE id = ?').get(discId) as Record<string, unknown>;
        sendEvent('done', {
          saved: true,
          discussion: { ...row, messages: JSON.parse(String(row.messages_json || '[]')) },
        });
      }
    } else if (isExplicitSaveCommand(userMsg)) {
      const savedRes = await saveBookDiscussionWithSummary(req.user!, book, chapIdx, nextHistory);
      sendEvent('done', { saved: true, ...savedRes });
    } else {
      // Ephemeral draft: do NOT write to DB until user explicitly saves
      sendEvent('done', {
        saved: false,
        messages: nextHistory,
      });
    }
  } catch (err) {
    sendEvent('error', { error: err instanceof Error ? err.message : '讨论请求失败' });
  } finally {
    res.end();
  }
});

app.post('/api/books/:id/discussions/save-draft', requireAuth, async (req: AuthedRequest, res) => {
  try {
    const book = getBookForUser(String(req.params.id), req.user!.id);
    if (!book) {
      res.status(404).json({ error: '书籍不存在' });
      return;
    }
    const { chapterIdx, messages } = req.body || {};
    if (!Array.isArray(messages) || messages.length === 0) {
      res.status(400).json({ error: '当前没有可保存的对话内容' });
      return;
    }
    const cleanMessages = messages.filter(
      (m): m is { role: 'user' | 'assistant'; content: string } =>
        Boolean(m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
    );
    if (cleanMessages.length === 0) {
      res.status(400).json({ error: '当前没有可保存的对话内容' });
      return;
    }
    const chapIdx = Number(chapterIdx ?? book.current_chapter_idx);
    const result = await saveBookDiscussionWithSummary(req.user!, book, chapIdx, cleanMessages);
    res.status(201).json(result);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : '保存讨论失败' });
  }
});

app.post('/api/books/:id/discussions/:discId/save', requireAuth, async (req: AuthedRequest, res) => {
  try {
    const book = getBookForUser(String(req.params.id), req.user!.id);
    if (!book) {
      res.status(404).json({ error: '书籍不存在' });
      return;
    }
    const disc = db
      .prepare('SELECT * FROM discussions WHERE id = ? AND book_id = ?')
      .get(String(req.params.discId), book.id) as
      | { id: string; chapter_idx: number; title: string; messages_json: string }
      | undefined;
    if (!disc) {
      res.status(404).json({ error: '讨论不存在' });
      return;
    }
    const messages = JSON.parse(disc.messages_json || '[]') as Array<{
      role: 'user' | 'assistant';
      content: string;
    }>;
    const result = await saveBookDiscussionWithSummary(req.user!, book, disc.chapter_idx, messages, disc.id);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : '沉淀讨论失败' });
  }
});

// ==================== Exercises ====================

app.get('/api/books/:id/exercises', requireAuth, (req: AuthedRequest, res) => {
  const book = getBookForUser(String(req.params.id), req.user!.id);
  if (!book) {
    res.status(404).json({ error: '书籍不存在' });
    return;
  }
  const exercises = db
    .prepare('SELECT * FROM exercises WHERE book_id = ? ORDER BY created_at DESC')
    .all(book.id);
  res.json({ exercises });
});

app.post('/api/books/:id/exercises/generate', requireAuth, async (req: AuthedRequest, res) => {
  try {
    const book = getBookForUser(String(req.params.id), req.user!.id);
    if (!book) {
      res.status(404).json({ error: '书籍不存在' });
      return;
    }
    const chapIdx = Number(req.body.chapterIdx ?? book.current_chapter_idx);
    const count = Math.min(10, Math.max(3, Number(req.body.count || 6)));
    const chapter = db
      .prepare('SELECT title, content FROM chapters WHERE book_id = ? AND idx = ?')
      .get(book.id, chapIdx) as { title: string; content: string } | undefined;
    const notes = db
      .prepare('SELECT quote, thought FROM notes WHERE book_id = ? AND chapter_idx = ?')
      .all(book.id, chapIdx) as Array<{ quote: string; thought: string }>;
    const context = getBookContext(book.id);

    const prompt = `请为《${book.title}》的章节「${chapter?.title || `第${chapIdx + 1}章`}」生成 ${count} 道高质量练习题。

【出题原则】
- 优先覆盖：本章原文中用户笔记**遗漏**的核心概念、以及 AI_CONTEXT 里的**薄弱点**。
- 不要重复考用户已经明显掌握的内容。
- 题型平衡：基础概念（约40%）+ 理解应用（约30%）+ 对比辨析（约20%）+ 1道开放思考题。
- **不要附带答案**，题目编号清晰（1. 2. 3. ...），方便用户按题号作答。

【用户本章已有笔记】
${notes.map((n, i) => `${i + 1}. ${n.thought}`).join('\n') || '（暂无笔记）'}

【本章原文】
${clipChapterText(chapter?.content || '', 8000)}`;

    const questionsMd = await callLLM(req.user!, [
      { role: 'system', content: buildBookSystemPrompt(book, context) },
      { role: 'user', content: prompt },
    ]);

    const id = crypto.randomUUID();
    const now = nowIso();
    const topic = chapter?.title || `第 ${chapIdx + 1} 章练习`;
    db.prepare(
      `INSERT INTO exercises (id, book_id, chapter_idx, topic, questions_md, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(id, book.id, chapIdx, topic, questionsMd, now, now);

    const exercise = db.prepare('SELECT * FROM exercises WHERE id = ?').get(id);
    res.status(201).json({ exercise });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : '生成习题失败' });
  }
});

app.post('/api/books/:id/exercises/:exId/grade', requireAuth, async (req: AuthedRequest, res) => {
  try {
    const book = getBookForUser(String(req.params.id), req.user!.id);
    if (!book) {
      res.status(404).json({ error: '书籍不存在' });
      return;
    }
    const ex = db
      .prepare('SELECT * FROM exercises WHERE id = ? AND book_id = ?')
      .get(String(req.params.exId), book.id) as
      | { id: string; chapter_idx: number; topic: string; questions_md: string }
      | undefined;
    if (!ex) {
      res.status(404).json({ error: '习题不存在' });
      return;
    }
    const answers = String(req.body.answers || '').trim();
    if (!answers) {
      res.status(400).json({ error: '请先输入你的答案' });
      return;
    }

    const chapter = db
      .prepare('SELECT content FROM chapters WHERE book_id = ? AND idx = ?')
      .get(book.id, ex.chapter_idx) as { content: string } | undefined;
    const context = getBookContext(book.id);

    const prompt = `请逐题批改用户的练习答案，给出 ✅ / ⚠️ / ❌ 判定和简明准确的解析，最后给出百分制得分和主要薄弱点总结。
在回复末尾附一个 \`\`\`json 代码块：
\`\`\`json
{
  "score": 80,
  "mastered": ["答对并确认掌握的知识点"],
  "weakPoints": ["答错或模糊的薄弱点"]
}
\`\`\`

【原题目】
${ex.questions_md}

【用户答案】
${answers}

【章节原文参考】
${clipChapterText(chapter?.content || '', 6000)}`;

    const raw = await callLLM(req.user!, [
      { role: 'system', content: buildBookSystemPrompt(book, context) },
      { role: 'user', content: prompt },
    ]);

    const meta = extractJsonBlock<{ score?: number; mastered?: string[]; weakPoints?: string[] }>(raw);
    const gradingMd = stripTrailingJsonBlock(raw);
    const score = typeof meta?.score === 'number' ? Math.round(meta.score) : null;

    db.prepare(
      'UPDATE exercises SET user_answers = ?, grading_md = ?, score = ?, updated_at = ? WHERE id = ?'
    ).run(answers, gradingMd, score, nowIso(), ex.id);

    if (meta) {
      context.mastered.push(...(meta.mastered || []));
      context.weakPoints.push(...(meta.weakPoints || []));
      context.changelog.unshift({
        date: nowIso().slice(0, 10),
        summary: `完成练习「${ex.topic}」${score !== null ? `（得分 ${score}%）` : ''}`,
      });
      saveBookContext(book.id, context);
    }

    const updated = db.prepare('SELECT * FROM exercises WHERE id = ?').get(ex.id);
    res.json({ exercise: updated, context: getBookContext(book.id) });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : '批改失败' });
  }
});

// ==================== Export Markdown ====================

app.get('/api/books/:id/export', requireAuth, (req: AuthedRequest, res) => {
  const book = getBookForUser(String(req.params.id), req.user!.id);
  if (!book) {
    res.status(404).json({ error: '书籍不存在' });
    return;
  }
  const context = getBookContext(book.id);
  const notes = db
    .prepare('SELECT * FROM notes WHERE book_id = ? ORDER BY chapter_idx ASC, created_at ASC')
    .all(book.id) as Array<{
    chapter_idx: number;
    quote: string;
    thought: string;
    ai_review: string;
    review_verdict: string;
    created_at: string;
  }>;
  const discussions = db
    .prepare('SELECT * FROM discussions WHERE book_id = ? AND saved = 1 ORDER BY created_at ASC')
    .all(book.id) as Array<{ title: string; summary: string; created_at: string }>;
  const chapters = db
    .prepare('SELECT idx, title FROM chapters WHERE book_id = ?')
    .all(book.id) as Array<{ idx: number; title: string }>;
  const chapTitleMap = new Map(chapters.map((c) => [c.idx, c.title]));

  const lines: string[] = [
    `# 《${book.title}》精读知识档案`,
    '',
    `- **作者**：${book.author || '未填写'}`,
    `- **导出日期**：${nowIso().slice(0, 10)}`,
    `- **学习进度**：第 ${book.current_chapter_idx + 1} / ${book.total_chapters} 章`,
    '',
    '## 一、学习记忆中枢（AI_CONTEXT）',
    '',
    '### 已掌握知识点',
    ...(context.mastered.length ? context.mastered.map((m) => `- ${m}`) : ['- 暂无']),
    '',
    '### 需要巩固',
    ...(context.weakPoints.length ? context.weakPoints.map((w) => `- ${w}`) : ['- 暂无']),
    '',
    '### 待解决问题',
    ...(context.openQuestions.length ? context.openQuestions.map((q) => `- ${q}`) : ['- 暂无']),
    '',
    '## 二、读书笔记与 AI 审阅',
    '',
  ];

  notes.forEach((n, i) => {
    lines.push(`### ${i + 1}. ${chapTitleMap.get(n.chapter_idx) || `第 ${n.chapter_idx + 1} 章`}（${n.created_at.slice(0, 10)}）`);
    if (n.quote) lines.push(`**原文摘抄**：\n${n.quote}\n`);
    lines.push(`> **个人思考**：${n.thought}\n`);
    if (n.ai_review) lines.push(`**AI 审阅（${n.review_verdict || '已审阅'}）**：\n${n.ai_review}\n`);
  });

  if (discussions.length > 0) {
    lines.push('## 三、沉淀的讨论洞见', '');
    discussions.forEach((d, i) => {
      lines.push(`### ${i + 1}. ${d.title}（${d.created_at.slice(0, 10)}）`, '', d.summary || '', '');
    });
  }

  const md = lines.join('\n');
  res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
  res.setHeader(
    'Content-Disposition',
    `attachment; filename*=UTF-8''${encodeURIComponent(`${book.title}_学习档案.md`)}`
  );
  res.send(md);
});

// ==================== Billing & Admin Redemption Codes ====================

app.post('/api/billing/redeem', requireAuth, (req: AuthedRequest, res) => {
  const code = String(req.body?.code || '').trim().toUpperCase();
  if (!code) {
    res.status(400).json({ error: '请输入充值码' });
    return;
  }
  const row = db.prepare('SELECT * FROM redemption_codes WHERE code = ?').get(code) as
    | { code: string; amount_cny: number; redeemed_by: string }
    | undefined;
  if (!row) {
    res.status(404).json({ error: '充值码无效，请检查是否输入正确' });
    return;
  }
  if (row.redeemed_by) {
    res.status(409).json({ error: '该充值码已被使用' });
    return;
  }

  const now = nowIso();
  db.prepare('UPDATE redemption_codes SET redeemed_by = ?, redeemed_at = ? WHERE code = ?').run(
    req.user!.username,
    now,
    code
  );
  db.prepare('UPDATE users SET balance_cny = balance_cny + ? WHERE id = ?').run(
    row.amount_cny,
    req.user!.id
  );
  const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user!.id) as unknown as UserRow;
  res.json({
    ok: true,
    addedCny: row.amount_cny,
    user: sanitizeUser(updated),
  });
});

app.get('/api/admin/overview', requireAuth, (req: AuthedRequest, res) => {
  if (!isUserAdmin(req.user!)) {
    res.status(403).json({ error: '仅站长可访问' });
    return;
  }
  const users = db
    .prepare(
      `SELECT u.id, u.username, u.display_name, u.balance_cny, u.created_at,
        COALESCE((SELECT cost_cny FROM ai_usage a WHERE a.user_id = u.id AND a.day = ?), 0) AS today_cost_cny,
        COALESCE((SELECT count FROM ai_usage a WHERE a.user_id = u.id AND a.day = ?), 0) AS today_count,
        COALESCE((SELECT SUM(cost_cny) FROM ai_usage a WHERE a.user_id = u.id), 0) AS total_cost_cny
       FROM users u ORDER BY u.created_at ASC`
    )
    .all(nowIso().slice(0, 10), nowIso().slice(0, 10));
  const codes = db
    .prepare('SELECT * FROM redemption_codes ORDER BY created_at DESC LIMIT 80')
    .all();

  res.json({
    globalTodayCostCny: Number(getGlobalCostToday().toFixed(4)),
    globalDailyLimitCny: getGlobalDailyCostLimitCny(),
    perUserDailyFreeCny: getDailyFreeCostLimitCny(),
    users,
    codes,
  });
});

app.get('/api/admin/mind-logs', requireAuth, (req: AuthedRequest, res) => {
  if (!isUserAdmin(req.user!)) {
    res.status(403).json({ error: '仅站长可访问' });
    return;
  }
  const limit = Number(req.query.limit || 50);
  res.json({ logs: listMindLogs(limit) });
});

app.post('/api/admin/codes', requireAuth, (req: AuthedRequest, res) => {
  if (!isUserAdmin(req.user!)) {
    res.status(403).json({ error: '仅站长可生成充值码' });
    return;
  }
  const amount = Math.max(0.5, Math.min(200, Number(req.body?.amountCny || 5)));
  const count = Math.max(1, Math.min(20, Math.floor(Number(req.body?.count || 1))));
  const now = nowIso();
  const created: Array<{ code: string; amount_cny: number }> = [];
  const ins = db.prepare(
    'INSERT INTO redemption_codes (code, amount_cny, created_by, created_at) VALUES (?, ?, ?, ?)'
  );
  for (let i = 0; i < count; i++) {
    const rand = crypto.randomBytes(4).toString('hex').toUpperCase();
    const code = `READ-${amount}Y-${rand}`;
    ins.run(code, amount, req.user!.username, now);
    created.push({ code, amount_cny: amount });
  }
  res.status(201).json({ codes: created });
});

app.patch('/api/admin/users/:userId/balance', requireAuth, (req: AuthedRequest, res) => {
  if (!isUserAdmin(req.user!)) {
    res.status(403).json({ error: '仅站长可调整用户余额' });
    return;
  }
  const targetId = String(req.params.userId || '').trim();
  const target = db.prepare('SELECT id, username, balance_cny FROM users WHERE id = ?').get(targetId) as
    | { id: string; username: string; balance_cny: number }
    | undefined;
  if (!target) {
    res.status(404).json({ error: '用户不存在' });
    return;
  }
  const nextBalance = Number(req.body?.balanceCny);
  if (!Number.isFinite(nextBalance) || nextBalance < 0 || nextBalance > 500) {
    res.status(400).json({ error: '余额必须是 0 到 500 之间的数字' });
    return;
  }
  const rounded = Number(nextBalance.toFixed(4));
  db.prepare('UPDATE users SET balance_cny = ? WHERE id = ?').run(rounded, targetId);
  res.json({ ok: true, id: targetId, balanceCny: rounded });
});

app.delete('/api/admin/users/:userId', requireAuth, (req: AuthedRequest, res) => {
  if (!isUserAdmin(req.user!)) {
    res.status(403).json({ error: '仅站长可删除用户' });
    return;
  }
  const targetId = String(req.params.userId || '').trim();
  if (targetId === req.user!.id) {
    res.status(400).json({ error: '不能删除当前登录的站长账号' });
    return;
  }
  const target = db.prepare('SELECT id, username FROM users WHERE id = ?').get(targetId) as
    | { id: string; username: string }
    | undefined;
  if (!target) {
    res.status(404).json({ error: '用户不存在' });
    return;
  }
  const userBooks = db.prepare('SELECT id FROM books WHERE user_id = ?').all(targetId) as Array<{ id: string }>;
  db.prepare('DELETE FROM ai_usage WHERE user_id = ?').run(targetId);
  db.prepare('DELETE FROM users WHERE id = ?').run(targetId);
  for (const b of userBooks) {
    const assetDir = path.join(DATA_DIR, 'book_assets', b.id);
    if (fs.existsSync(assetDir)) {
      fs.rmSync(assetDir, { recursive: true, force: true });
    }
  }
  res.json({ ok: true, deletedId: targetId, username: target.username });
});

// ==================== WeRead Official Skill Sync ====================

async function callWeReadGateway(apiKey: string, payload: Record<string, unknown>) {
  const resp = await fetch('https://i.weread.qq.com/api/agent/gateway', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({ ...payload, skill_version: '1.0.6' }),
  });
  const data = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
  if (!resp.ok || (typeof data.errcode === 'number' && data.errcode !== 0)) {
    throw new Error(String(data.errmsg || data.message || `微信读书接口返回错误 (${resp.status})`));
  }
  return data;
}

app.get('/api/weread/notebooks', requireAuth, async (req: AuthedRequest, res) => {
  try {
    const key = (req.user!.weread_api_key || '').trim();
    if (!key) {
      res.status(400).json({ error: '请先在右上角「设置」中填入你的微信读书 API Key（wrk-xxxx）' });
      return;
    }
    const data = await callWeReadGateway(key, { api_name: '/user/notebooks', count: 50 });
    const rawBooks = (data.books as Array<Record<string, unknown>>) || [];
    const notebooks = rawBooks.map((item) => {
      const b = (item.book as Record<string, unknown>) || {};
      return {
        bookId: String(item.bookId || b.bookId || ''),
        title: String(b.title || '未命名书籍'),
        author: String(b.author || ''),
        cover: String(b.cover || ''),
        noteCount: Number(item.noteCount || 0),
        reviewCount: Number(item.reviewCount || 0),
      };
    });
    res.json({ notebooks });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : '拉取微信读书笔记列表失败' });
  }
});

function normWeReadTitle(s: string) {
  return s
    .replace(/[（(][^）)]*[）)]/g, '')
    .replace(/[《》\s·•\-_:：.,，。!！?？]/g, '')
    .toLowerCase();
}

function normWeReadCore(s: string) {
  return s.replace(/[\s\p{P}]/gu, '').toLowerCase();
}

type WeReadGroupedEntry = [string, { quotes: string[]; thoughts: Array<{ quote: string; thought: string }> }];

async function fetchWeReadBookEntries(key: string, wereadBookId: string): Promise<WeReadGroupedEntry[]> {
  const [bmData, firstRevData] = await Promise.all([
    callWeReadGateway(key, { api_name: '/book/bookmarklist', bookId: wereadBookId }),
    callWeReadGateway(key, { api_name: '/review/list/mine', bookid: wereadBookId, count: 50, synckey: 0 }),
  ]);

  const bmChapters = (bmData.chapters as Array<{ chapterUid: number; title: string }>) || [];
  const updated = (bmData.updated as Array<{ chapterUid: number; markText: string }>) || [];
  type RawWeReadReview = { review?: { content?: string; chapterName?: string; abstract?: string } };
  const reviews: RawWeReadReview[] = [...((firstRevData.reviews as RawWeReadReview[]) || [])];
  let hasMoreRev = Number(firstRevData.hasMore || 0) === 1;
  let revSyncKey = Number(firstRevData.synckey || 0);
  for (let page = 0; page < 5 && hasMoreRev && revSyncKey > 0; page++) {
    const nextRev = await callWeReadGateway(key, {
      api_name: '/review/list/mine',
      bookid: wereadBookId,
      count: 50,
      synckey: revSyncKey,
    }).catch(() => null);
    if (!nextRev) break;
    const more = (nextRev.reviews as RawWeReadReview[]) || [];
    if (more.length === 0) break;
    reviews.push(...more);
    hasMoreRev = Number(nextRev.hasMore || 0) === 1;
    const nextKey = Number(nextRev.synckey || 0);
    if (nextKey === revSyncKey) break;
    revSyncKey = nextKey;
  }

  const chapTitleByUid = new Map<number, string>();
  bmChapters.forEach((c) => chapTitleByUid.set(c.chapterUid, c.title || `章节 ${c.chapterUid}`));

  const grouped = new Map<string, { quotes: string[]; thoughts: Array<{ quote: string; thought: string }> }>();
  const ensureGroup = (name: string) => {
    const k = name.trim() || '微信读书摘录';
    if (!grouped.has(k)) grouped.set(k, { quotes: [], thoughts: [] });
    return grouped.get(k)!;
  };

  for (const u of updated) {
    if (!u.markText?.trim()) continue;
    ensureGroup(chapTitleByUid.get(u.chapterUid) || '划线摘录').quotes.push(u.markText.trim());
  }
  for (const r of reviews) {
    const rv = r.review;
    if (!rv?.content?.trim()) continue;
    ensureGroup(rv.chapterName || '全书点评与想法').thoughts.push({
      quote: (rv.abstract || '').trim(),
      thought: rv.content.trim(),
    });
  }

  return Array.from(grouped.entries());
}

function mergeWeReadEntriesIntoLocalBook(
  matchedLocal: BookRow,
  entries: WeReadGroupedEntry[],
  fallbackCover = ''
): { chapters: number; highlights: number; thoughts: number } {
  const now = nowIso();
  const localChaps = db
    .prepare('SELECT idx, title, content FROM chapters WHERE book_id = ? ORDER BY idx ASC')
    .all(matchedLocal.id) as Array<{ idx: number; title: string; content: string }>;
  const existingRows = db
    .prepare('SELECT quote, thought FROM notes WHERE book_id = ?')
    .all(matchedLocal.id) as Array<{ quote: string; thought: string }>;
  const existingThoughts = new Set(existingRows.map((r) => r.thought.trim()).filter(Boolean));
  const existingQuotes = new Set(existingRows.map((r) => normWeReadCore(r.quote)).filter(Boolean));

  const locateInLocal = (quote: string, chapName: string): { chapterIdx: number; paragraphIdx: number | null } => {
    const anchors: string[] = [];
    const cleanQ = normWeReadCore(quote);
    if (cleanQ.length >= 4) {
      anchors.push(cleanQ.slice(0, Math.min(18, cleanQ.length)));
      if (cleanQ.length > 24) {
        anchors.push(cleanQ.slice(Math.floor(cleanQ.length / 2), Math.floor(cleanQ.length / 2) + 14));
      }
    }
    for (const line of quote.split(/\n+/)) {
      const lineNorm = normWeReadCore(line);
      if (lineNorm.length >= 4) {
        const a = lineNorm.slice(0, Math.min(18, lineNorm.length));
        if (!anchors.includes(a)) anchors.push(a);
      }
    }

    for (const anchor of anchors) {
      for (const ch of localChaps) {
        if (!normWeReadCore(ch.content).includes(anchor)) continue;
        const paras = ch.content.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
        const pIdx = paras.findIndex((p) => normWeReadCore(p).includes(anchor));
        return { chapterIdx: ch.idx, paragraphIdx: pIdx >= 0 ? pIdx : null };
      }
    }

    const cn = normWeReadTitle(chapName);
    if (cn) {
      const byTitle = localChaps.find((ch) => {
        const ct = normWeReadTitle(ch.title);
        return ct && (ct.includes(cn) || cn.includes(ct));
      });
      if (byTitle) return { chapterIdx: byTitle.idx, paragraphIdx: null };
    }
    return { chapterIdx: matchedLocal.current_chapter_idx || 0, paragraphIdx: null };
  };

  const insNote = db.prepare(
    'INSERT INTO notes (id, book_id, chapter_idx, quote, paragraph_idx, thought, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  );
  let importedNotes = 0;
  let importedHighlights = 0;
  for (const [chapTitle, data] of entries) {
    for (const t of data.thoughts) {
      if (existingThoughts.has(t.thought.trim())) continue;
      const loc = locateInLocal(t.quote, chapTitle);
      insNote.run(
        crypto.randomUUID(),
        matchedLocal.id,
        loc.chapterIdx,
        t.quote,
        loc.paragraphIdx,
        t.thought,
        now,
        now
      );
      existingThoughts.add(t.thought.trim());
      if (t.quote) existingQuotes.add(normWeReadCore(t.quote));
      importedNotes++;
    }
    for (const q of data.quotes) {
      const qNorm = normWeReadCore(q);
      if (!qNorm || existingQuotes.has(qNorm)) continue;
      const loc = locateInLocal(q, chapTitle);
      insNote.run(
        crypto.randomUUID(),
        matchedLocal.id,
        loc.chapterIdx,
        q,
        loc.paragraphIdx,
        '',
        now,
        now
      );
      existingQuotes.add(qNorm);
      importedHighlights++;
    }
  }

  if (!matchedLocal.cover_url && fallbackCover) {
    db.prepare('UPDATE books SET cover_url = ?, updated_at = ? WHERE id = ?').run(
      fallbackCover,
      now,
      matchedLocal.id
    );
  }

  if (importedNotes > 0 || importedHighlights > 0) {
    const ctx = getBookContext(matchedLocal.id);
    ctx.changelog.unshift({
      date: now.slice(0, 10),
      summary: `从微信读书合并同步了 ${importedNotes} 条想法、${importedHighlights} 条纯划线到本书`,
    });
    saveBookContext(matchedLocal.id, ctx);
  }

  return { chapters: localChaps.length, highlights: importedHighlights, thoughts: importedNotes };
}

async function autoSyncWeReadForLocalBook(
  user: UserRow,
  localBook: BookRow
): Promise<{ matched: boolean; wereadTitle?: string; highlights: number; thoughts: number }> {
  const key = (user.weread_api_key || '').trim();
  if (!key) return { matched: false, highlights: 0, thoughts: 0 };

  const targetNorm = normWeReadTitle(localBook.title);
  if (!targetNorm) return { matched: false, highlights: 0, thoughts: 0 };

  const nbData = await callWeReadGateway(key, { api_name: '/user/notebooks', count: 50 });
  const rawBooks = (nbData.books as Array<Record<string, unknown>>) || [];
  const hit = rawBooks.find((item) => {
    const b = (item.book as Record<string, unknown>) || {};
    const bn = normWeReadTitle(String(b.title || ''));
    return bn && (bn === targetNorm || bn.includes(targetNorm) || targetNorm.includes(bn));
  });
  if (!hit) return { matched: false, highlights: 0, thoughts: 0 };

  const b = (hit.book as Record<string, unknown>) || {};
  const wereadBookId = String(hit.bookId || b.bookId || '').trim();
  if (!wereadBookId) return { matched: false, highlights: 0, thoughts: 0 };

  const entries = await fetchWeReadBookEntries(key, wereadBookId);
  if (entries.length === 0) {
    return { matched: true, wereadTitle: String(b.title || ''), highlights: 0, thoughts: 0 };
  }

  const stats = mergeWeReadEntriesIntoLocalBook(localBook, entries, String(b.cover || ''));
  return {
    matched: true,
    wereadTitle: String(b.title || ''),
    highlights: stats.highlights,
    thoughts: stats.thoughts,
  };
}

app.post('/api/books/:id/sync-weread', requireAuth, async (req: AuthedRequest, res) => {
  try {
    const book = getBookForUser(String(req.params.id), req.user!.id);
    if (!book) {
      res.status(404).json({ error: '书籍不存在' });
      return;
    }
    if (!req.user!.weread_api_key?.trim()) {
      res.status(400).json({ error: '请先在「设置」中填入微信读书 API Key（wrk-xxxx）' });
      return;
    }
    const result = await autoSyncWeReadForLocalBook(req.user!, book);
    res.json({
      ok: true,
      ...result,
      book: getBookForUser(book.id, req.user!.id),
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : '同步微信读书划线失败' });
  }
});

app.post('/api/weread/import', requireAuth, async (req: AuthedRequest, res) => {
  try {
    const key = (req.user!.weread_api_key || '').trim();
    if (!key) {
      res.status(400).json({ error: '请先在「设置」中填入微信读书 API Key（wrk-xxxx）' });
      return;
    }
    const wereadBookId = String(req.body?.bookId || '').trim();
    const fallbackTitle = String(req.body?.title || '微信读书笔记').trim();
    const fallbackAuthor = String(req.body?.author || '').trim();
    const fallbackCover = String(req.body?.cover || '').trim();
    if (!wereadBookId) {
      res.status(400).json({ error: '缺少微信读书 bookId' });
      return;
    }

    const entries = await fetchWeReadBookEntries(key, wereadBookId);
    if (entries.length === 0) {
      res.status(400).json({ error: '这本书在微信读书里暂无划线或想法可同步' });
      return;
    }

    // Check if the user already uploaded a local copy of this book!
    const userBooks = db
      .prepare('SELECT * FROM books WHERE user_id = ? ORDER BY updated_at DESC')
      .all(req.user!.id) as unknown as BookRow[];
    const targetNorm = normWeReadTitle(fallbackTitle);
    const matchedLocal = userBooks.find((b) => {
      const bn = normWeReadTitle(b.title);
      return bn && targetNorm && (bn === targetNorm || bn.includes(targetNorm) || targetNorm.includes(bn));
    });

    const now = nowIso();

    if (matchedLocal) {
      const stats = mergeWeReadEntriesIntoLocalBook(matchedLocal, entries, fallbackCover);
      res.status(200).json({
        book: getBookForUser(matchedLocal.id, req.user!.id),
        merged: true,
        stats,
      });
      return;
    }

    const bookId = crypto.randomUUID();
    db.prepare(
      `INSERT INTO books
        (id, user_id, title, author, category, learning_style, ai_strictness, learning_goal, source_format, cover_url, total_chapters, current_chapter_idx, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'auto', 'objective', '', 'weread', ?, ?, 0, ?, ?)`
    ).run(bookId, req.user!.id, fallbackTitle, fallbackAuthor, '微信读书同步', fallbackCover, entries.length, now, now);

    const insChap = db.prepare(
      'INSERT INTO chapters (id, book_id, idx, title, content, char_count) VALUES (?, ?, ?, ?, ?, ?)'
    );
    const insNote = db.prepare(
      'INSERT INTO notes (id, book_id, chapter_idx, quote, paragraph_idx, thought, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    );

    let importedNotes = 0;
    let importedHighlights = 0;
    entries.forEach(([chapTitle, data], idx) => {
      const bodyParts = [
        ...data.quotes.map((q, qi) => `【划线 ${qi + 1}】\n${q}`),
        ...(data.quotes.length === 0 ? ['（本章暂无原文划线，以下是你的个人想法）'] : []),
      ];
      const content = bodyParts.join('\n\n');
      insChap.run(crypto.randomUUID(), bookId, idx, chapTitle, content, content.length);

      const seenQuotes = new Set<string>();
      for (const t of data.thoughts) {
        const qNorm = normWeReadCore(t.quote);
        if (qNorm) seenQuotes.add(qNorm);
        insNote.run(crypto.randomUUID(), bookId, idx, t.quote, null, t.thought, now, now);
        importedNotes++;
      }
      for (let qi = 0; qi < data.quotes.length; qi++) {
        const q = data.quotes[qi];
        const qNorm = normWeReadCore(q);
        if (!qNorm || seenQuotes.has(qNorm)) continue;
        seenQuotes.add(qNorm);
        insNote.run(crypto.randomUUID(), bookId, idx, q, qi, '', now, now);
        importedHighlights++;
      }
    });

    saveBookContext(bookId, {
      insights: [],
      mastered: [],
      weakPoints: [],
      openQuestions: [],
      changelog: [
        {
          date: now.slice(0, 10),
          summary: `从微信读书同步《${fallbackTitle}》（${entries.length} 章，${importedHighlights} 条纯划线，${importedNotes} 条想法）`,
        },
      ],
    });

    res.status(201).json({
      book: getBookForUser(bookId, req.user!.id),
      stats: { chapters: entries.length, highlights: importedHighlights, thoughts: importedNotes },
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : '导入微信读书笔记失败' });
  }
});

function resolveWeReadKey(user: UserRow): string {
  return (user.weread_api_key || process.env.WEREAD_API_KEY || '').trim();
}

interface WeReadChapterInfo {
  chapterUid: number;
  chapterIdx: number;
  title: string;
}

interface WeReadPopularItem {
  bookmarkId: string;
  chapterUid: number;
  chapterTitle: string;
  range: string;
  markText: string;
  totalCount: number;
}

const WEREAD_CACHE_TTL_MS = 30 * 60 * 1000;
const wereadBookMetaCache = new Map<
  string,
  {
    matchedBook: { bookId: string; title: string; author: string } | null;
    chapters: WeReadChapterInfo[];
    expiresAt: number;
  }
>();
const wereadBestBmCache = new Map<string, { items: WeReadPopularItem[]; expiresAt: number }>();

function normWeReadChapTitle(s: string): string {
  return s
    .replace(/^第[0-9一二三四五六七八九十百千]+[章节回篇部分]\s*/u, '')
    .replace(/^(关键问题|本章小结|核心概念|延伸阅读|练习|思考)[:：\s]*/u, '')
    .replace(/[\s\p{P}]/gu, '')
    .toLowerCase();
}

function matchWeReadChapterUid(
  weReadChapters: WeReadChapterInfo[],
  localTitle: string,
  localIdx?: number
): number {
  if (!localTitle || weReadChapters.length === 0) return 0;
  const fullNorm = localTitle.replace(/[\s\p{P}]/gu, '').toLowerCase();
  const coreNorm = normWeReadChapTitle(localTitle);

  // 1. Exact full title match (handles "核心概念" or numbered chapters accurately)
  const exactMatches = weReadChapters.filter(
    (c) => c.title.replace(/[\s\p{P}]/gu, '').toLowerCase() === fullNorm
  );
  if (exactMatches.length === 1) return exactMatches[0].chapterUid;
  if (exactMatches.length > 1 && typeof localIdx === 'number' && Number.isFinite(localIdx)) {
    // Disambiguate repeated chapter titles like "核心概念" by closest chapterIdx
    exactMatches.sort((a, b) => Math.abs(a.chapterIdx - (localIdx + 1)) - Math.abs(b.chapterIdx - (localIdx + 1)));
    return exactMatches[0].chapterUid;
  }

  // 2. Core normalized title match (strips prefix like "关键问题：" / "第X章")
  if (coreNorm.length >= 3) {
    const coreMatches = weReadChapters.filter((c) => {
      const cn = normWeReadChapTitle(c.title);
      return cn.length >= 3 && (cn === coreNorm || cn.includes(coreNorm) || coreNorm.includes(cn));
    });
    if (coreMatches.length === 1) return coreMatches[0].chapterUid;
    if (coreMatches.length > 1 && typeof localIdx === 'number' && Number.isFinite(localIdx)) {
      coreMatches.sort((a, b) => Math.abs(a.chapterIdx - (localIdx + 1)) - Math.abs(b.chapterIdx - (localIdx + 1)));
      return coreMatches[0].chapterUid;
    }
  }
  return 0;
}

app.get('/api/books/:id/weread-popular', requireAuth, async (req: AuthedRequest, res) => {
  try {
    const book = getBookForUser(String(req.params.id), req.user!.id);
    if (!book) {
      res.status(404).json({ error: '书籍不存在' });
      return;
    }
    const key = resolveWeReadKey(req.user!);
    if (!key) {
      if (req.query.silent === '1') {
        res.json({ matchedBook: null, items: [], configured: false });
        return;
      }
      res.status(400).json({
        error: '请先在右上角「设置」中填入微信读书 API Key（wrk-xxxx），或请站长在服务端配置共享 WEREAD_API_KEY',
      });
      return;
    }

    const searchKeyword = String(req.query.keyword || book.title)
      .replace(/[（(].*?[）)]/g, '')
      .replace(/[《》]/g, '')
      .trim();
    const cacheKey = (searchKeyword || book.title).toLowerCase();
    const nowMs = Date.now();

    let meta = wereadBookMetaCache.get(cacheKey);
    if (!meta || meta.expiresAt < nowMs) {
      const searchData = await callWeReadGateway(key, {
        api_name: '/store/search',
        keyword: searchKeyword || book.title,
        count: 5,
      });

      const rawGroups = (searchData.results as Array<Record<string, unknown>>) || [];
      const flatBooks: Array<Record<string, unknown>> = [];
      for (const g of rawGroups) {
        if (Array.isArray(g.books)) {
          flatBooks.push(...(g.books as Array<Record<string, unknown>>));
        } else {
          flatBooks.push(g);
        }
      }
      if (flatBooks.length === 0 && Array.isArray(searchData.books)) {
        flatBooks.push(...(searchData.books as Array<Record<string, unknown>>));
      }
      const first = flatBooks[0];
      const firstBook = (first?.bookInfo as Record<string, unknown>) || (first?.book as Record<string, unknown>) || first;
      const wereadBookId = String(firstBook?.bookId || first?.bookId || '');

      let chapters: WeReadChapterInfo[] = [];
      if (wereadBookId) {
        const chapData = await callWeReadGateway(key, {
          api_name: '/book/chapterinfo',
          bookId: wereadBookId,
        }).catch(() => ({}));
        const rawChaps = ((chapData as Record<string, unknown>).chapters as Array<Record<string, unknown>>) || [];
        chapters = rawChaps
          .map((c) => ({
            chapterUid: Number(c.chapterUid || 0),
            chapterIdx: Number(c.chapterIdx || 0),
            title: String(c.title || '').trim(),
          }))
          .filter((c) => c.chapterUid > 0);
      }

      meta = {
        matchedBook: wereadBookId
          ? {
              bookId: wereadBookId,
              title: String(firstBook?.title || book.title),
              author: String(firstBook?.author || ''),
            }
          : null,
        chapters,
        expiresAt: nowMs + WEREAD_CACHE_TTL_MS,
      };
      wereadBookMetaCache.set(cacheKey, meta);
    }

    if (!meta.matchedBook) {
      res.json({ matchedBook: null, items: [] });
      return;
    }

    const wereadBookId = meta.matchedBook.bookId;
    const reqChapterTitle = String(req.query.chapterTitle || '').trim();
    const reqChapterIdx = req.query.chapterIdx !== undefined ? Number(req.query.chapterIdx) : undefined;
    const matchedChapterUid = reqChapterTitle
      ? matchWeReadChapterUid(meta.chapters, reqChapterTitle, reqChapterIdx)
      : 0;

    const fetchBestBookmarks = async (chapterUid: number): Promise<WeReadPopularItem[]> => {
      const bmKey = `${wereadBookId}:${chapterUid}`;
      const cached = wereadBestBmCache.get(bmKey);
      if (cached && cached.expiresAt > Date.now()) return cached.items;

      const bmData = await callWeReadGateway(key, {
        api_name: '/book/bestbookmarks',
        bookId: wereadBookId,
        chapterUid,
        synckey: 0,
      });

      const chapMap = new Map<number, string>();
      meta!.chapters.forEach((c) => chapMap.set(c.chapterUid, c.title));
      const bmChapters = (bmData.chapters as Array<{ chapterUid: number; title: string }>) || [];
      bmChapters.forEach((c) => chapMap.set(c.chapterUid, c.title));

      const rawItems = (bmData.items as Array<Record<string, unknown>>) || [];
      const items = rawItems
        .map((it) => ({
          bookmarkId: String(it.bookmarkId || ''),
          chapterUid: Number(it.chapterUid || chapterUid || 0),
          chapterTitle: chapMap.get(Number(it.chapterUid || chapterUid || 0)) || '',
          range: String(it.range || ''),
          markText: String(it.markText || '').trim(),
          totalCount: Number(it.totalCount || 0),
        }))
        .filter((it) => it.markText.length > 0)
        .sort((a, b) => b.totalCount - a.totalCount);

      wereadBestBmCache.set(bmKey, { items, expiresAt: Date.now() + WEREAD_CACHE_TTL_MS });
      return items;
    };

    let items: WeReadPopularItem[] = [];
    if (matchedChapterUid > 0) {
      items = await fetchBestBookmarks(matchedChapterUid);
    }
    // Fallback to book-wide top 20 if chapter wasn't specified or had no per-chapter highlights
    if (items.length === 0) {
      items = await fetchBestBookmarks(0);
    }

    res.json({
      matchedBook: meta.matchedBook,
      matchedChapterUid,
      items,
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : '拉取热门划线失败' });
  }
});

app.post('/api/books/:id/weread-reviews', requireAuth, async (req: AuthedRequest, res) => {
  try {
    const book = getBookForUser(String(req.params.id), req.user!.id);
    if (!book) {
      res.status(404).json({ error: '书籍不存在' });
      return;
    }
    const key = resolveWeReadKey(req.user!);
    if (!key) {
      res.status(400).json({ error: '未配置微信读书 API Key' });
      return;
    }
    const { wereadBookId, chapterUid, range } = req.body || {};
    if (!wereadBookId || !range) {
      res.status(400).json({ error: '缺少划线参数' });
      return;
    }

    const data = await callWeReadGateway(key, {
      api_name: '/book/readreviews',
      bookId: String(wereadBookId),
      chapterUid: Number(chapterUid || 0),
      reviews: [{ range: String(range), count: 15, maxIdx: 0, synckey: 0 }],
    });

    const groups = (data.reviews as Array<Record<string, unknown>>) || [];
    const pageReviews = (groups[0]?.pageReviews as Array<Record<string, unknown>>) || [];
    const thoughts = pageReviews
      .map((pr) => {
        const rv = (pr.review as Record<string, unknown>) || pr;
        const author = (rv.author as Record<string, unknown>) || {};
        return {
          reviewId: String(pr.reviewId || rv.reviewId || ''),
          content: String(rv.content || '').trim(),
          authorName: String(author.name || '书友'),
          authorAvatar: String(author.avatar || ''),
          createTime: Number(rv.createTime || 0),
        };
      })
      .filter((t) => t.content.length > 0);

    res.json({
      totalCount: Number(groups[0]?.totalCount || thoughts.length),
      thoughts,
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : '拉取书友想法失败' });
  }
});

// ==================== "聊聊" Proactive Chat (Global & Per-Book) ====================

function buildLiaoliaoSystemPrompt(user: UserRow, scope: 'global' | 'book', bookId?: string): string {
  if (scope === 'book' && bookId) {
    const book = getBookForUser(bookId, user.id);
    if (!book) throw new Error('书籍不存在');
    const ctx = getBookContext(book.id);
    const notes = db
      .prepare('SELECT chapter_idx, quote, thought FROM notes WHERE book_id = ? ORDER BY created_at DESC LIMIT 25')
      .all(book.id) as Array<{ chapter_idx: number; quote: string; thought: string }>;
    const discs = db
      .prepare('SELECT title, summary FROM discussions WHERE book_id = ? AND saved = 1 ORDER BY updated_at DESC LIMIT 8')
      .all(book.id) as Array<{ title: string; summary: string }>;
    const chap = db
      .prepare('SELECT title, content FROM chapters WHERE book_id = ? AND idx = ?')
      .get(book.id, book.current_chapter_idx) as { title: string; content: string } | undefined;

    const profileSection = user.reading_profile?.trim()
      ? `\n【关于这位共读伙伴的长期画像（跨书记忆）】\n${user.reading_profile.trim()}\n`
      : '';
    const rapportSection = ctx.bookRapport?.trim()
      ? `\n【本书共读默契与氛围】\n${ctx.bookRapport.trim()}\n`
      : '';

    return [
      `你是${user.display_name}的深度共读伙伴，非常了解他正在精读的《${book.title}》以及他写下的所有笔记。`,
      `当前进度：第 ${book.current_chapter_idx + 1} / ${book.total_chapters} 章「${chap?.title || ''}」`,
      profileSection,
      rapportSection,
      '【他在这本书里的阅读记忆】',
      ctx.insights.length ? `- 核心感悟与立场：${ctx.insights.slice(-10).join('；')}` : '',
      `- 已掌握：${ctx.mastered.slice(-12).join('；') || '暂无'}`,
      `- 薄弱/待巩固：${ctx.weakPoints.slice(-10).join('；') || '暂无'}`,
      `- 待解决的问题：${ctx.openQuestions.slice(-6).join('；') || '暂无'}`,
      '',
      '【他在本书留下的近期划线与想法】',
      notes.length
        ? notes
            .map((n, i) => {
              const hasThought = Boolean(n.thought && n.thought.trim());
              if (hasThought) {
                return `${i + 1}. (第${n.chapter_idx + 1}章) ${n.quote ? `摘抄「${n.quote.slice(0, 140)}」→ ` : ''}思考：${n.thought}`;
              }
              return `${i + 1}. (第${n.chapter_idx + 1}章) 纯划线：「${(n.quote || '').slice(0, 160)}」`;
            })
            .join('\n')
        : '（暂未留下划线或笔记）',
      discs.length
        ? `\n【历史沉淀讨论】\n${discs.map((d) => `- ${d.title}：${d.summary.slice(0, 180)}`).join('\n')}`
        : '',
      chap?.content ? `\n【当前章节原文参考】\n${clipChapterText(chap.content, 7000)}` : '',
      '',
      '【聊天风格】像一个真诚、敏锐、客观不讨好的读书老友，自然对话、敢于追问和提出反面视角，一次聚焦 1 个有意思的角度深入聊下去。',
    ]
      .filter(Boolean)
      .join('\n');
  }

  // Global bookshelf scope: cross-book personal knowledge graph!
  const allBooks = db
    .prepare('SELECT id, title, author, current_chapter_idx, total_chapters FROM books WHERE user_id = ? ORDER BY updated_at DESC LIMIT 15')
    .all(user.id) as Array<{
    id: string;
    title: string;
    author: string;
    current_chapter_idx: number;
    total_chapters: number;
  }>;

  const bookDigests = allBooks.map((b) => {
    const ctx = getBookContext(b.id);
    const recentNotes = db
      .prepare('SELECT quote, thought FROM notes WHERE book_id = ? ORDER BY created_at DESC LIMIT 10')
      .all(b.id) as Array<{ quote: string; thought: string }>;
    return [
      `《${b.title}》(${b.author || '未知'}，进度 ${b.current_chapter_idx + 1}/${b.total_chapters}章)`,
      ctx.insights.length ? `  核心感悟：${ctx.insights.slice(-5).join('；')}` : '',
      ctx.mastered.length ? `  已掌握：${ctx.mastered.slice(-6).join('；')}` : '',
      ctx.weakPoints.length ? `  待巩固：${ctx.weakPoints.slice(-5).join('；')}` : '',
      ctx.openQuestions.length ? `  待解问题：${ctx.openQuestions.slice(-3).join('；')}` : '',
      recentNotes.length
        ? `  近期划线与想法：${recentNotes
            .map((n) =>
              n.thought?.trim()
                ? `${n.quote ? `「${n.quote.slice(0, 50)}」→ ` : ''}${n.thought.slice(0, 100)}`
                : `划线「${(n.quote || '').slice(0, 80)}」`
            )
            .join(' | ')}`
        : '',
    ]
      .filter(Boolean)
      .join('\n');
  });

  return [
    `你是${user.display_name}的专属私人读书伙伴，看过他书架上所有书的阅读进度、笔记想法和认知薄弱点。`,
    '你的特长是帮他把不同书里的观点串联起来、发现他思考中的隐含模式，或者从他最近最感兴趣的话题自然聊起。',
    user.reading_profile?.trim()
      ? `\n【关于他的跨书长期画像】\n${user.reading_profile.trim()}\n（自然融入对话分寸，不要生硬提及“根据你的画像”）`
      : '',
    '',
    '【他的全书架阅读档案】',
    bookDigests.length ? bookDigests.join('\n\n') : '（书架目前还没有书，可以聊聊他最近想读什么书或关心什么问题）',
    '',
    '【聊天风格】温暖但客观，不讨好、不官僚，像懂他的朋友在咖啡馆聊天；回复精炼有启发，每次抛出 1 个好问题引导对话。',
  ].join('\n');
}

app.get('/api/liaoliao/sessions', requireAuth, (req: AuthedRequest, res) => {
  const scope = req.query.scope === 'book' ? 'book' : 'global';
  const bookId = scope === 'book' ? String(req.query.bookId || '') : '';
  const rows = db
    .prepare(
      'SELECT * FROM chat_sessions WHERE user_id = ? AND scope = ? AND book_id = ? ORDER BY updated_at DESC LIMIT 20'
    )
    .all(req.user!.id, scope, bookId) as Array<Record<string, unknown>>;
  res.json({
    sessions: rows.map((r) => ({ ...r, messages: JSON.parse(String(r.messages_json || '[]')) })),
  });
});

app.post('/api/liaoliao/open-stream', requireAuth, async (req: AuthedRequest, res) => {
  const scope = req.body?.scope === 'book' ? 'book' : 'global';
  const bookId = scope === 'book' ? String(req.body?.bookId || '') : '';

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const sendEvent = (event: string, data: unknown) => {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  try {
    const sys = buildLiaoliaoSystemPrompt(req.user!, scope, bookId);
    const openerInstruction =
      scope === 'book'
        ? '用户刚点开这本书的「聊聊」。请你主动开场：直接切入他在这本书里留下的某条具体划线、想法、薄弱点或当前章节里一个容易被忽视的张力点，给出你的敏锐观察，再抛出 1 个有锋芒、值得展开讨论的具体问题（自然流畅，不必客套寒暄）。'
        : '用户刚在书架页点开「聊聊」。请你主动开场：结合他书架上读过的书、留下的具体划线/想法或待解问题，挑一个最有意思的切入点（或跨书碰撞点），直接展开你的观察并抛出 1 个具体的好问题引导对话（自然真诚，不客套）。';

    const opening = await callLLMStream(
      req.user!,
      [
        { role: 'system', content: sys },
        { role: 'user', content: openerInstruction },
      ],
      (delta) => sendEvent('delta', { delta }),
      { temperature: 0.7 }
    );

    // Ephemeral by default: do NOT save to DB when AI merely initiates a chat
    sendEvent('done', {
      saved: false,
      messages: [{ role: 'assistant', content: opening }],
    });
  } catch (err) {
    sendEvent('error', { error: err instanceof Error ? err.message : '开启聊聊失败' });
  } finally {
    res.end();
  }
});

app.post('/api/liaoliao/send-stream', requireAuth, async (req: AuthedRequest, res) => {
  const { sessionId, message, scope: rawScope, bookId: rawBookId, messages: clientMessages } = req.body || {};
  const userMsg = String(message || '').trim();
  if (!userMsg) {
    res.status(400).json({ error: '请输入内容' });
    return;
  }

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const sendEvent = (event: string, data: unknown) => {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  try {
    let sid = sessionId ? String(sessionId) : '';
    let scope: 'global' | 'book' = rawScope === 'book' ? 'book' : 'global';
    let bookId = scope === 'book' ? String(rawBookId || '') : '';
    let history: Array<{ role: 'user' | 'assistant'; content: string }> = [];

    if (sid) {
      const existing = db
        .prepare('SELECT * FROM chat_sessions WHERE id = ? AND user_id = ?')
        .get(sid, req.user!.id) as
        | { scope: string; book_id: string; messages_json: string }
        | undefined;
      if (existing) {
        scope = existing.scope === 'book' ? 'book' : 'global';
        bookId = existing.book_id || '';
        history = JSON.parse(existing.messages_json || '[]');
      } else {
        sid = '';
      }
    } else if (Array.isArray(clientMessages)) {
      history = clientMessages
        .filter((m): m is { role: 'user' | 'assistant'; content: string } =>
          Boolean(m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
        )
        .slice(-24);
    }

    const sys = buildLiaoliaoSystemPrompt(req.user!, scope, bookId);
    const reply = await callLLMStream(
      req.user!,
      [{ role: 'system', content: sys }, ...history.slice(-14), { role: 'user', content: userMsg }],
      (delta) => sendEvent('delta', { delta }),
      { temperature: 0.7 }
    );

    const nextHistory = [
      ...history,
      { role: 'user' as const, content: userMsg },
      { role: 'assistant' as const, content: reply },
    ];
    const now = nowIso();
    if (sid) {
      db.prepare('UPDATE chat_sessions SET messages_json = ?, updated_at = ? WHERE id = ?').run(
        JSON.stringify(nextHistory),
        now,
        sid
      );
      const row = db.prepare('SELECT * FROM chat_sessions WHERE id = ?').get(sid) as Record<string, unknown>;
      sendEvent('done', { saved: true, session: { ...row, messages: nextHistory } });
    } else if (isExplicitSaveCommand(userMsg)) {
      sid = crypto.randomUUID();
      const title = await generateConversationTitle(
        req.user!,
        nextHistory,
        scope === 'book' ? '本书漫谈' : '跨书漫谈'
      );
      db.prepare(
        `INSERT INTO chat_sessions (id, user_id, scope, book_id, title, messages_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(sid, req.user!.id, scope, bookId, title, JSON.stringify(nextHistory), now, now);
      const row = db.prepare('SELECT * FROM chat_sessions WHERE id = ?').get(sid) as Record<string, unknown>;
      sendEvent('done', { saved: true, session: { ...row, messages: nextHistory } });
    } else {
      // Ephemeral draft: do NOT write to DB until user explicitly saves
      sendEvent('done', { saved: false, messages: nextHistory });
    }
  } catch (err) {
    sendEvent('error', { error: err instanceof Error ? err.message : '发送失败' });
  } finally {
    res.end();
  }
});

app.post('/api/liaoliao/save', requireAuth, async (req: AuthedRequest, res) => {
  try {
    const { sessionId, scope: rawScope, bookId: rawBookId, messages } = req.body || {};
    if (!Array.isArray(messages) || messages.length === 0) {
      res.status(400).json({ error: '当前没有可保存的对话内容' });
      return;
    }
    const cleanMessages = messages.filter(
      (m): m is { role: 'user' | 'assistant'; content: string } =>
        Boolean(m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
    );
    if (cleanMessages.length === 0) {
      res.status(400).json({ error: '当前没有可保存的对话内容' });
      return;
    }

    const scope: 'global' | 'book' = rawScope === 'book' ? 'book' : 'global';
    const bookId = scope === 'book' ? String(rawBookId || '') : '';
    const title = await generateConversationTitle(
      req.user!,
      cleanMessages,
      scope === 'book' ? '本书漫谈' : '跨书漫谈'
    );
    const now = nowIso();
    let sid = sessionId ? String(sessionId) : '';
    if (sid) {
      db.prepare(
        'UPDATE chat_sessions SET title = ?, messages_json = ?, updated_at = ? WHERE id = ? AND user_id = ?'
      ).run(title, JSON.stringify(cleanMessages), now, sid, req.user!.id);
    } else {
      sid = crypto.randomUUID();
      db.prepare(
        `INSERT INTO chat_sessions (id, user_id, scope, book_id, title, messages_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(sid, req.user!.id, scope, bookId, title, JSON.stringify(cleanMessages), now, now);
    }
    const row = db.prepare('SELECT * FROM chat_sessions WHERE id = ?').get(sid) as Record<string, unknown>;
    void maybeUpdateUserReadingProfile(
      req.user!,
      scope === 'book' ? `本书漫谈：${title}` : `跨书漫谈：${title}`,
      cleanMessages
        .map((m) => `${m.role === 'user' ? '用户' : 'AI'}：${m.content}`)
        .join('\n')
        .slice(0, 2200)
    );
    res.status(201).json({ session: { ...row, messages: cleanMessages } });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : '保存对话失败' });
  }
});

// ==================== API Error Handler ====================

app.use((err: unknown, req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (!req.path.startsWith('/api')) return next(err);
  if (err && typeof err === 'object' && 'code' in err && (err as { code?: string }).code === 'LIMIT_FILE_SIZE') {
    res.status(413).json({ error: '文件过大，请上传 50MB 以内的电子书' });
    return;
  }
  const msg = err instanceof Error ? err.message : '服务器内部错误';
  res.status(500).json({ error: msg });
});

// ==================== Static Frontend (Production) ====================

const distDir = path.resolve(process.cwd(), 'dist');
if (fs.existsSync(distDir)) {
  // Hashed Vite assets (/assets/index-xxxx.js|css) -> 1 year immutable cache
  app.use(
    '/assets',
    express.static(path.join(distDir, 'assets'), {
      maxAge: '365d',
      immutable: true,
    })
  );
  // Other static files & index.html -> revalidate every visit
  app.use(
    express.static(distDir, {
      setHeaders: (res, filePath) => {
        if (filePath.endsWith('index.html')) {
          res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
        }
      },
    })
  );
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api')) return next();
    res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
    res.sendFile(path.join(distDir, 'index.html'));
  });
}

// Seed built-in original books for all existing users on startup (idempotent)
try {
  const seeded = seedBuiltinBooksForAllUsers();
  if (seeded > 0) {
    console.log(`[book-learning-web] Seeded ${seeded} built-in book(s) for existing users`);
  }
} catch (err) {
  console.error('[book-learning-web] Failed seeding built-in books:', err);
}

const PORT = Number(process.env.PORT || 3001);
app.listen(PORT, () => {
  console.log(`[book-learning-web] Server running at http://localhost:${PORT}`);
});
