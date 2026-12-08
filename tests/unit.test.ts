import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createMinimalEpubBuffer } from './fixture.ts';

// Isolate DATA_DIR before importing server modules that initialize SQLite
const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'book-learning-unit-'));
process.env.DATA_DIR = tmpDataDir;

describe('纯函数单元测试 (Unit Tests)', () => {
  let auth: typeof import('../server/auth.ts');
  let parser: typeof import('../server/bookParser.ts');
  let ai: typeof import('../server/ai.ts');
  let memory: typeof import('../server/memory.ts');
  let dbMod: typeof import('../server/db.ts');

  before(async () => {
    auth = await import('../server/auth.ts');
    parser = await import('../server/bookParser.ts');
    ai = await import('../server/ai.ts');
    memory = await import('../server/memory.ts');
    dbMod = await import('../server/db.ts');
  });

  after(async () => {
    try {
      const m = await import('../server/db.ts');
      m.db.close();
    } catch {
      // ignore
    }
    fs.rmSync(tmpDataDir, { recursive: true, force: true });
  });

  it('密码 hash 生成随机盐且 verifyPassword 正确区分对错密码', () => {
    const h1 = auth.hashPassword('MySecretPass123');
    const h2 = auth.hashPassword('MySecretPass123');
    assert.notEqual(h1, h2, '相同密码每次 hash 应生成不同盐');
    assert.equal(auth.verifyPassword('MySecretPass123', h1), true);
    assert.equal(auth.verifyPassword('WrongPass', h1), false);
    assert.equal(auth.verifyPassword('MySecretPass123', 'malformed-hash'), false);
  });

  it('书名与正文归一化匹配逻辑（守住微信读书书名与划线匹配）', () => {
    assert.equal(parser.normalizeBookTitle('《津巴多普通心理学（第8版）》'), '津巴多普通心理学');
    assert.equal(parser.isTitleMatch('津巴多普通心理学（第8版）', '津巴多普通心理学'), true);
    assert.equal(parser.isTitleMatch('活着（余华作品）', '活着'), true);
    assert.equal(parser.isTitleMatch('时间简史', '三体'), false);
    assert.equal(
      parser.normalizeMatchText('“规范性影响”与信息性影响，差异明显！'),
      parser.normalizeMatchText('规范性影响与信息性影响差异明显')
    );
  });

  it('章节正文段落切分与中段划线上下文精准定位', () => {
    const paras = Array.from(
      { length: 40 },
      (_, i) => `第${i + 1}段：这是一段用于验证切分与中段定位的测试正文内容。`
    );
    const target = '阿希线段实验揭示了规范性影响与信息性影响的本质差异';
    paras[22] = `第23段：${target}，这一点非常关键。`;
    const joined = paras.join('\n\n');

    const split = ai.splitParagraphs(joined);
    assert.equal(split.length, 40);
    assert.equal(split[22], paras[22]);

    const byIdx = ai.extractQuoteContext(joined, target, 22);
    assert.ok(byIdx.contextText.includes('[P23]【划线所在段】'));
    assert.ok(byIdx.contextText.includes('[P22]') && byIdx.contextText.includes('[P24]'));

    const bySearch = ai.extractQuoteContext(joined, target, null);
    assert.ok(bySearch.contextText.includes(target));
  });

  it('EPUB 图片提取、封面识别与正文 Markdown 图片引用生成', async () => {
    const epubBuf = createMinimalEpubBuffer();
    const bookId = 'unit-epub-test';
    const parsed = await parser.parseUploadedBook(epubBuf, 'sample.epub', bookId);

    assert.equal(parsed.title, '测试精读样本书');
    assert.equal(parsed.author, '测试作者');
    assert.equal(parsed.chapters.length, 2);
    assert.match(parsed.coverUrl, /^\/api\/books\/unit-epub-test\/assets\/img_\d+\.png/);
    assert.match(
      parsed.chapters[0].content,
      /!\[认知偏差示意图\]\(\/api\/books\/unit-epub-test\/assets\/img_\d+\.png/,
      '第一章应包含提取出的正文插图 Markdown 引用'
    );

    const assetsDir = path.join(tmpDataDir, 'book_assets', bookId);
    const extracted = fs.readdirSync(assetsDir);
    assert.equal(extracted.length, 2, '应提取出封面和正文插图共 2 个文件');
  });

  it('守护今早三项功能不被破坏（无点页面藏工具栏 / AI识书名 / 容错划线匹配）', () => {
    const readerSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/PaginatedReader.tsx'),
      'utf8'
    );
    const workbenchSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/Workbench.tsx'),
      'utf8'
    );
    const highlightSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/HighlightText.tsx'),
      'utf8'
    );
    assert.ok(
      workbenchSrc.includes('const hideMobileChrome = false'),
      '阅读页不得恢复点击页面隐藏工具栏'
    );
    assert.ok(!readerSrc.includes('onToggleChrome()'), 'PaginatedReader 点击中间不应调用 onToggleChrome');
    assert.equal(typeof ai.identifyBookMetadata, 'function', 'AI 书名作者识别函数必须存在');
    assert.ok(
      highlightSrc.includes('buildNormalizedMap'),
      '微信读书正文划线必须保留标点/空格容错匹配'
    );
  });

  it('AI 系统提示词注入跨书读者画像与单书核心感悟', () => {
    const prompt = ai.buildBookSystemPrompt(
      {
        title: '测试书',
        author: '测试作者',
        category: '人文社科',
        learning_style: 'auto',
        ai_strictness: 'objective',
        learning_goal: '',
      },
      {
        insights: ['对制度激励与人性弱点特别敏感'],
        mastered: ['锚定效应'],
        weakPoints: [],
        openQuestions: ['如何克服群体极化'],
      },
      '- 讨厌爹味说教，喜欢结合现实案例直接聊'
    );
    assert.ok(prompt.includes('跨书记忆'), '应注入跨书读者画像区块');
    assert.ok(prompt.includes('讨厌爹味说教'), '应包含用户长期画像内容');
    assert.ok(prompt.includes('对制度激励与人性弱点特别敏感'), '应包含单书核心感悟与立场');

    const promptV2 = ai.buildBookSystemPrompt(
      {
        title: '测试书',
        author: '测试作者',
        category: '人文社科',
        learning_style: 'auto',
        ai_strictness: 'objective',
        learning_goal: '',
      },
      {
        mastered: [],
        weakPoints: [],
        openQuestions: [],
        bookRapport: '两人总一起吐槽作者太爱掉书袋',
        memories: [
          {
            shortId: 'M1',
            kind: 'shift',
            prev_content: '原以为群体极化全靠情绪',
            content: '后来意识到信息茧房也是推手',
            chapter_idx: 2,
            source_quote: '群体讨论往往强化初始倾向',
          },
        ],
      }
    );
    assert.ok(promptV2.includes('两人总一起吐槽作者太爱掉书袋'), '应注入本书共读默契');
    assert.ok(promptV2.includes('[M1] 认知转变(第3章)：原以为群体极化全靠情绪 → 后来意识到信息茧房也是推手'));
  });

  it('记忆系统 2.0：可溯源原子记忆演化（新增/去重强化/认知转变/解决）、原话回捞与低余额保护', () => {
    const now = dbMod.nowIso();
    const userId = 'mem-unit-user';
    const bookId = 'mem-unit-book';
    const noteId = 'mem-unit-note-1';

    dbMod.db
      .prepare(
        `INSERT INTO users (id, username, display_name, password_hash, balance_cny, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(userId, 'mem_tester', '记忆测试员', 'hash', 0.03, now);

    dbMod.db
      .prepare(
        `INSERT INTO books (id, user_id, title, author, source_format, total_chapters, current_chapter_idx, created_at, updated_at)
         VALUES (?, ?, '认知测试书', '作者A', 'txt', 5, 1, ?, ?)`
      )
      .run(bookId, userId, now, now);

    dbMod.db
      .prepare(
        `INSERT INTO notes (id, book_id, chapter_idx, quote, thought, ai_review, chat_json, created_at, updated_at)
         VALUES (?, ?, 1, '作者连续用了五个学术长难词解释一个简单道理', '又开始掉书袋了哈哈哈', '确实绕了半天', ?, ?, ?)`
      )
      .run(
        noteId,
        bookId,
        JSON.stringify([
          { role: 'user', content: '他是不是每章都这样？' },
          { role: 'assistant', content: '八成是，后面咱们数数他还能叠几个词。' },
        ]),
        now,
        now
      );

    // 1. Add source-linked memories & rapport
    const res1 = memory.applyMemoryMutations(
      bookId,
      {
        add: [
          { kind: 'insight', content: '反感作者故作深沉爱掉书袋', sourceNoteIndex: 1 },
          { kind: 'open_question', content: '第三章会不会给出实证数据？', sourceNoteIndex: 1 },
        ],
        bookRapport: '一起吐槽作者爱掉书袋的默契',
      },
      [
        {
          id: noteId,
          chapter_idx: 1,
          quote: '作者连续用了五个学术长难词解释一个简单道理',
          thought: '又开始掉书袋了哈哈哈',
        },
      ]
    );
    assert.equal(res1.added, 2);
    assert.equal(res1.rapportUpdated, true);

    // 2. Duplicate add should reinforce instead of duplicating
    const resDup = memory.applyMemoryMutations(bookId, {
      add: [{ kind: 'insight', content: '反感作者故作深沉爱掉书袋' }],
    });
    assert.equal(resDup.added, 0);
    assert.equal(resDup.evolved, 1);

    let state = memory.listBookMemories(bookId);
    assert.equal(state.active.length, 2);
    assert.equal(state.bookRapport, '一起吐槽作者爱掉书袋的默契');
    const insightMem = state.active.find((m) => m.kind === 'insight')!;
    const questionMem = state.active.find((m) => m.kind === 'open_question')!;
    assert.equal(insightMem.reinforce_count, 2);
    assert.equal(insightMem.source_note_id, noteId);
    assert.equal(insightMem.chapter_idx, 1);

    // 3. Episode recall should pull verbatim quote, thought, and chat tail from SQLite
    const recalled = memory.recallEpisodesByMemoryIds(bookId, state.active, [insightMem.shortId!]);
    assert.ok(recalled.includes('又开始掉书袋了哈哈哈'), '应回捞用户当年的原话');
    assert.ok(recalled.includes('数数他还能叠几个词'), '应回捞当时的延伸对话');

    // 4. Cognitive shift & resolve
    memory.applyMemoryMutations(bookId, {
      evolve: [
        { targetId: insightMem.shortId, action: 'shift', newContent: '发现作者术语虽绕但定义其实很严谨' },
        { targetId: questionMem.shortId, action: 'resolve' },
      ],
    });
    state = memory.listBookMemories(bookId);
    assert.equal(state.active.length, 1);
    assert.equal(state.active[0].kind, 'shift');
    assert.equal(state.active[0].prev_content, '反感作者故作深沉爱掉书袋');
    assert.equal(state.active[0].content, '发现作者术语虽绕但定义其实很严谨');
    assert.equal(state.history.length, 1);
    assert.equal(state.history[0].status, 'resolved');

    // 5. Low-balance protection brake (< ¥0.05 blocks silent background AI, personal key bypasses)
    const oldServerKey = process.env.AI_API_KEY;
    process.env.AI_API_KEY = 'sk-test-server-key';
    try {
      const lowUser = dbMod.db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as unknown as import('../server/db.ts').UserRow;
      assert.equal(memory.canRunBackgroundAi(lowUser), false, '余额 ¥0.03 应触发后台静默沉淀保护');

      dbMod.db.prepare('UPDATE users SET balance_cny = 0.25 WHERE id = ?').run(userId);
      const okUser = dbMod.db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as unknown as import('../server/db.ts').UserRow;
      assert.equal(memory.canRunBackgroundAi(okUser), true, '余额 ¥0.25 应允许后台静默沉淀');

      const personalUser = { ...lowUser, ai_api_key: 'sk-personal-key' };
      assert.equal(memory.canRunBackgroundAi(personalUser), true, '个人 Key 用户不应受余额保护限制');
    } finally {
      if (oldServerKey === undefined) delete process.env.AI_API_KEY;
      else process.env.AI_API_KEY = oldServerKey;
    }
  });

  it('章内阅读进度：本地/服务端冲突裁决、跨设备段落锚定与翻页恢复守卫', async () => {
    const pos = await import('../src/utils/readingPosition.ts');

    // 1. Same device (same server sync timestamp) keeps exact local page & totalPages
    const sameDevice = pos.resolveBestPosition(
      {
        chapterIdx: 2,
        paragraphIdx: 14,
        progress: 0.45,
        page: 5,
        totalPages: 12,
        updatedAt: 1_700_000_000_000,
        dirty: false,
        lastServerUpdatedAt: '2026-06-01T10:00:00.000Z',
      },
      {
        chapterIdx: 2,
        paragraphIdx: 14,
        progress: 0.45,
        updatedAtIso: '2026-06-01T10:00:00.000Z',
      },
      2
    );
    assert.equal(sameDevice?.page, 5);
    assert.equal(sameDevice?.totalPages, 12);

    // 2. Cross-device update (server timestamp strictly newer than lastServerUpdatedAt) wins even if local clock was ahead
    const crossDevice = pos.resolveBestPosition(
      {
        chapterIdx: 2,
        paragraphIdx: 5,
        progress: 0.2,
        page: 2,
        totalPages: 12,
        updatedAt: Date.parse('2026-06-01T12:00:00.000Z'), // client clock skew +2h
        dirty: false,
        lastServerUpdatedAt: '2026-06-01T10:00:00.000Z',
      },
      {
        chapterIdx: 2,
        paragraphIdx: 28,
        progress: 0.78,
        updatedAtIso: '2026-06-01T10:05:00.000Z',
      },
      2
    );
    assert.equal(crossDevice?.paragraphIdx, 28);
    assert.equal(crossDevice?.progress, 0.78);
    assert.equal(crossDevice?.page, undefined, '来自其他设备的进度不应携带旧设备页码');

    // 3. Unsynced dirty local position wins against slightly older server state
    const dirtyLocal = pos.resolveBestPosition(
      {
        chapterIdx: 2,
        paragraphIdx: 19,
        progress: 0.62,
        page: 7,
        totalPages: 12,
        updatedAt: Date.parse('2026-06-01T10:06:00.000Z'),
        dirty: true,
        lastServerUpdatedAt: '2026-06-01T10:00:00.000Z',
      },
      {
        chapterIdx: 2,
        paragraphIdx: 14,
        progress: 0.45,
        updatedAtIso: '2026-06-01T10:06:10.000Z',
      },
      2
    );
    assert.equal(dirtyLocal?.page, 7);

    // 4. computeRestoredPageIndex priorities
    // 4a. Exact same layout restores exact page
    assert.equal(
      pos.computeRestoredPageIndex({
        totalPages: 12,
        anchor: { chapterIdx: 0, paragraphIdx: 10, progress: 0.4, page: 5, totalPages: 12 },
        paragraphBounds: { startPage: 4, endPage: 4 },
      }),
      5
    );
    // 4b. Layout changed (font size / device width changed) -> anchors to paragraph startPage
    assert.equal(
      pos.computeRestoredPageIndex({
        totalPages: 20,
        anchor: { chapterIdx: 0, paragraphIdx: 10, progress: 0.4, page: 5, totalPages: 12 },
        paragraphBounds: { startPage: 9, endPage: 9 },
      }),
      9
    );
    // 4c. Single ultra-long paragraph spanning pages 4..10 -> interpolates progress inside paragraph bounds
    assert.equal(
      pos.computeRestoredPageIndex({
        totalPages: 15,
        anchor: { chapterIdx: 0, paragraphIdx: 0, progress: 0.5 },
        paragraphBounds: { startPage: 4, endPage: 10 },
      }),
      7
    );
    // 4d. Progress fallback when paragraphBounds is unavailable
    assert.equal(
      pos.computeRestoredPageIndex({
        totalPages: 11,
        anchor: { chapterIdx: 0, paragraphIdx: null, progress: 0.6 },
        paragraphBounds: null,
      }),
      6
    );

    // 5. Bookshelf progress percentage reflects within-chapter progress (especially for 1-chapter articles)
    assert.equal(pos.computeBookProgressPct(0, 1, 0), 0);
    assert.equal(pos.computeBookProgressPct(0, 1, 0.45), 45);
    assert.equal(pos.computeBookProgressPct(0, 1, 1), 100);
    assert.equal(pos.computeBookProgressPct(3, 12, 0.5), 29);

    // 6. Regression guard on PaginatedReader: never overwrite localStorage before restore commits
    const readerSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/PaginatedReader.tsx'),
      'utf8'
    );
    assert.ok(
      readerSrc.includes('if (restoredKey !== chapterKey) return;'),
      'PaginatedReader 必须在完成章内恢复后再上报页码，防止首次挂载用 0 覆盖进度'
    );
    assert.ok(
      !readerSrc.includes('localStorage.setItem(`page_'),
      'PaginatedReader 不应直接无保护覆盖旧 page_* localStorage 键'
    );
  });

  it('内置默认书目封面与改名对老用户平滑回填且不重复入架', async () => {
    const builtinMod = await import('../server/builtinBooks.ts');
    const now = dbMod.nowIso();
    const userId = 'legacy-builtin-user';
    const legacyBookId = 'legacy-builtin-book';

    const sampleDefs = [
      {
        slug: 'sample-novel-v1',
        title: '雾港夜行',
        legacyTitles: ['旧版书名草稿'],
        author: '示例作者',
        coverUrl: '/api/builtin-assets/sample-cover-v1.webp',
        category: '原创小说',
        learningStyle: 'fiction',
        aiStrictness: 'balanced',
        aiReplyMode: 'selective',
        learningGoal: '',
        chapters: [{ title: '第一章', content: '测试章节内容' }],
      },
    ];

    dbMod.db
      .prepare(
        `INSERT INTO users (id, username, display_name, password_hash, seeded_books_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(userId, 'legacy_reader', '老读者', 'hash', JSON.stringify(['sample-novel-v1']), now);

    dbMod.db
      .prepare(
        `INSERT INTO books (id, user_id, title, author, source_format, cover_url, total_chapters, current_chapter_idx, created_at, updated_at)
         VALUES (?, ?, '旧版书名草稿', '示例作者', 'builtin', '', 12, 4, ?, ?)`
      )
      .run(legacyBookId, userId, now, now);

    const inserted = builtinMod.ensureBuiltinBooksForUser(userId, sampleDefs);
    assert.equal(inserted, 0, '已入架老用户不应重复插入第二本');

    const rows = dbMod.db
      .prepare('SELECT id, title, cover_url, current_chapter_idx FROM books WHERE user_id = ?')
      .all(userId) as Array<{ id: string; title: string; cover_url: string; current_chapter_idx: number }>;
    assert.equal(rows.length, 1);
    assert.equal(rows[0].id, legacyBookId);
    assert.equal(rows[0].title, '雾港夜行');
    assert.equal(rows[0].cover_url, '/api/builtin-assets/sample-cover-v1.webp');
    assert.equal(rows[0].current_chapter_idx, 4, '老用户的阅读章节进度必须原样保留');
  });

  it('正文划线章节级精准定位（末尾落款不误伤全章人名 & 跨段/引用块/容错匹配）', async () => {
    const hl = await import('../src/utils/highlightMatch.ts');

    const paras12 = [
      '夜色漫过码头时，林远独自站在渡口石阶上。',
      '他想起十年前第一次离开这座城市的情形。',
      '林远把旧笔记本合上，揣进外套内袋里。',
      '远处的灯塔照常亮起，海风带着咸涩的味道。',
      '这一夜没有任何告别，只有潮声一遍遍拍岸。',
      '——林远',
    ];
    const lastIdx = paras12.length - 1;
    assert.equal(paras12[lastIdx], '——林远', '测试夹具末段应为带破折号的落款');

    const makeNote = (overrides: {
      id: string;
      quote: string;
      paragraph_idx?: number | null;
      chapter_idx?: number;
      thought?: string;
    }) => ({
      id: overrides.id,
      book_id: 'b1',
      chapter_idx: overrides.chapter_idx ?? 11,
      quote: overrides.quote,
      paragraph_idx: overrides.paragraph_idx ?? null,
      thought: overrides.thought ?? '',
      ai_review: '',
      review_verdict: '',
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    });

    // 1. Highlight ONLY last paragraph "——林远" WITH paragraph_idx
    const map1 = hl.resolveChapterHighlights(
      paras12,
      [makeNote({ id: 'n1', quote: '——林远', paragraph_idx: lastIdx })],
      [],
      11
    );
    assert.deepEqual(Array.from(map1.keys()), [hl.highlightKey(lastIdx)], '划末尾“——林远”只能命中最后一段，不能误伤前面的人名');
    assert.equal(map1.get(hl.highlightKey(lastIdx))?.[0].start, 0);
    assert.equal(map1.get(hl.highlightKey(lastIdx))?.[0].end, '——林远'.length);

    // 2. Highlight "——林远" WITHOUT paragraph_idx (legacy / unscoped)
    const map2 = hl.resolveChapterHighlights(
      paras12,
      [makeNote({ id: 'n2', quote: '——林远', paragraph_idx: null })],
      [],
      11
    );
    assert.deepEqual(Array.from(map2.keys()), [hl.highlightKey(lastIdx)], '即使没有 paragraph_idx，“——林远”也不得去标点模糊匹配到正文人名');

    // 3. Multi-paragraph highlight ending with "——林远" (forward drag, backward drag, and unscoped)
    const lastTwoQuote = `${paras12[lastIdx - 1]}\n\n${paras12[lastIdx]}`;
    for (const pAnchor of [lastIdx - 1, lastIdx, null] as Array<number | null>) {
      const mapMulti = hl.resolveChapterHighlights(
        paras12,
        [makeNote({ id: `m-${String(pAnchor)}`, quote: lastTwoQuote, paragraph_idx: pAnchor, thought: '收尾太戳了' })],
        [],
        11
      );
      assert.deepEqual(
        Array.from(mapMulti.keys()).sort(),
        [hl.highlightKey(lastIdx - 1), hl.highlightKey(lastIdx)].sort(),
        `跨末两段划线 (paragraph_idx=${String(pAnchor)}) 必须只命中最后两段，不能泄露到前文人名`
      );
      assert.equal(mapMulti.get(hl.highlightKey(lastIdx - 1))?.[0].showBadge, false, '多段划线的前段不应重复展示想法角标');
      assert.equal(mapMulti.get(hl.highlightKey(lastIdx))?.[0].showBadge, true, '多段划线的末段应展示想法角标');
    }

    // 4. Highlighting a repeated name "林远" in a specific paragraph only marks that paragraph
    const midParaWithName = paras12.findIndex((p, idx) => idx > 0 && idx < lastIdx && p.includes('林远'));
    assert.ok(midParaWithName > 0);
    const mapSingleName = hl.resolveChapterHighlights(
      paras12,
      [makeNote({ id: 'n4', quote: '林远', paragraph_idx: midParaWithName })],
      [],
      11
    );
    assert.deepEqual(Array.from(mapSingleName.keys()), [hl.highlightKey(midParaWithName)], '按段锚定的短词划线只能命中该段');

    // 5. Multi-paragraph highlight across a `---` scene divider matches both adjacent paragraphs cleanly
    const dividerParas = [
      '前文提到了林远的名字。',
      '这一段紧贴分隔线上方。',
      '---',
      '——林远',
    ];
    const mapDivider = hl.resolveChapterHighlights(
      dividerParas,
      [makeNote({ id: 'n5', quote: '这一段紧贴分隔线上方。\n\n——林远', paragraph_idx: 1, chapter_idx: 0 })],
      [],
      0
    );
    assert.deepEqual(
      Array.from(mapDivider.keys()).sort(),
      [hl.highlightKey(1), hl.highlightKey(3)].sort(),
      '跨 --- 分隔线划线应只命中上下两段且不误伤第 0 段'
    );

    // 6. Blockquote lines resolve per (pIdx, lineIdx) without leaking
    const paras11 = [
      '桌角放着一封拆开的信，落款写着沈青的名字。',
      '> 林远：\n> 码头起雾了，信放在旧书桌里。\n> 沈青',
      '他把信重新折好，夹回书页中间。',
    ];
    const letterIdx = paras11.findIndex((p) => p.startsWith('> '));
    assert.ok(letterIdx >= 0);
    const letterLines = hl.parseBlockquoteLines(paras11[letterIdx]);
    const mapLetter = hl.resolveChapterHighlights(
      paras11,
      [makeNote({ id: 'n6', quote: '沈青', paragraph_idx: letterIdx, chapter_idx: 10 })],
      [],
      10
    );
    assert.deepEqual(
      Array.from(mapLetter.keys()),
      [hl.highlightKey(letterIdx, letterLines.length - 1)],
      '引用块内划线应精准命中对应行，不泄露到正文其他段落'
    );

    // 7. WeRead punctuation-tolerant matching & friend-reply metadata stripping
    const editionParas = [
      '实验结果表明，规范性影响与信息性影响差异明显，这一点非常重要。',
      '另一段完全无关的正文，包含小明两个字。',
    ];
    const mapEdition = hl.resolveChapterHighlights(
      editionParas,
      [
        makeNote({
          id: 'n7',
          quote: '“规范性影响”与信息性影响，差异明显！\n\n【回应书友 小明】：写得真好',
          paragraph_idx: null,
          chapter_idx: 0,
        }),
      ],
      [],
      0
    );
    assert.deepEqual(Array.from(mapEdition.keys()), [hl.highlightKey(0)], '标点容错匹配有效且不匹配回应书友元数据');

    // 8. Cross-chapter note is ignored when chapterIdx mismatches
    const mapWrongChap = hl.resolveChapterHighlights(
      paras12,
      [makeNote({ id: 'n8', quote: '——林远', paragraph_idx: lastIdx, chapter_idx: 2 })],
      [],
      11
    );
    assert.equal(mapWrongChap.size, 0, '其他章节的笔记不应渲染在当前章');
  });

  it('单书唯一书签记忆：跳看第12章再看第3章退出重进始终落回上次退出页', async () => {
    const pos = await import('../src/utils/readingPosition.ts');

    // 1. User jumped Ch12 -> Ch3 -> page 3 and closed BEFORE PATCH finished (server still stuck on Ch12!)
    const dirtyChapterSwitch = pos.resolveBookOpenPosition(
      {
        chapterIdx: 2,
        paragraphIdx: 7,
        progress: 0.375,
        page: 3,
        totalPages: 9,
        updatedAt: Date.parse('2026-06-01T10:05:00.000Z'),
        dirty: true,
        lastServerUpdatedAt: '2026-06-01T10:04:50.000Z',
      },
      {
        chapterIdx: 11,
        paragraphIdx: 18,
        progress: 0.9,
        updatedAtIso: '2026-06-01T10:04:50.000Z',
      },
      12
    );
    assert.equal(dirtyChapterSwitch.chapterIdx, 2, '退出前刚切到第3章，重进必须回到第3章而非服务端旧的第12章');
    assert.equal(dirtyChapterSwitch.anchor?.page, 3);
    assert.equal(dirtyChapterSwitch.syncLocalToServer, true);

    // 2. User jumped to Ch3 (server GET updated ts to S2 with progress 0), flipped to page 3, closed immediately with 5-min slow local clock
    const slowClockDirty = pos.resolveBookOpenPosition(
      {
        chapterIdx: 2,
        paragraphIdx: 7,
        progress: 0.375,
        page: 3,
        totalPages: 9,
        updatedAt: Date.parse('2026-06-01T10:00:00.000Z'), // 5 min behind server!
        dirty: true,
        lastServerUpdatedAt: '2026-06-01T10:05:00.000Z',
      },
      {
        chapterIdx: 2,
        paragraphIdx: null,
        progress: 0,
        updatedAtIso: '2026-06-01T10:05:00.000Z',
      },
      12
    );
    assert.equal(slowClockDirty.chapterIdx, 2);
    assert.equal(slowClockDirty.anchor?.page, 3, '本地时钟偏慢也不得被服务端 GET 章节写入的 progress=0 覆盖');

    // 3. Same device synced cleanly -> reopen restores exact chapter & page
    const sameDeviceClean = pos.resolveBookOpenPosition(
      {
        chapterIdx: 2,
        paragraphIdx: 7,
        progress: 0.375,
        page: 3,
        totalPages: 9,
        updatedAt: Date.parse('2026-06-01T10:05:10.000Z'),
        dirty: false,
        lastServerUpdatedAt: '2026-06-01T10:05:10.000Z',
      },
      {
        chapterIdx: 2,
        paragraphIdx: 7,
        progress: 0.375,
        updatedAtIso: '2026-06-01T10:05:10.000Z',
      },
      12
    );
    assert.equal(sameDeviceClean.chapterIdx, 2);
    assert.equal(sameDeviceClean.anchor?.page, 3);
    assert.equal(sameDeviceClean.source, 'local');
    assert.equal(sameDeviceClean.syncLocalToServer, false);

    // 4. Another device genuinely read further (Ch8) after this device synced -> server wins without stale page
    const otherDevice = pos.resolveBookOpenPosition(
      {
        chapterIdx: 2,
        paragraphIdx: 7,
        progress: 0.375,
        page: 3,
        totalPages: 9,
        updatedAt: Date.parse('2026-06-01T10:05:10.000Z'),
        dirty: false,
        lastServerUpdatedAt: '2026-06-01T10:05:10.000Z',
      },
      {
        chapterIdx: 7,
        paragraphIdx: 12,
        progress: 0.6,
        updatedAtIso: '2026-06-01T10:20:00.000Z',
      },
      12
    );
    assert.equal(otherDevice.chapterIdx, 7);
    assert.equal(otherDevice.anchor?.paragraphIdx, 12);
    assert.equal(otherDevice.anchor?.page, undefined);
    assert.equal(otherDevice.source, 'server');
  });

  it('内置书更新正文与新增章节时，老用户副本原地同步且保留笔记、不复活已删书籍', async () => {
    const builtinMod = await import('../server/builtinBooks.ts');
    const userId = 'unit-builtin-sync-user';
    const now = dbMod.nowIso();
    dbMod.db
      .prepare(
        `INSERT INTO users (id, username, display_name, password_hash, created_at)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(userId, 'builtin_sync_u', '测试读者', 'hash', now);

    const v1 = [
      {
        slug: 'unit-mohei-v1',
        title: '六重人格的胡言乱语',
        author: '张德华',
        coverUrl: '/api/builtin-assets/v1.webp',
        category: '原创小说',
        learningStyle: 'fiction',
        aiStrictness: 'balanced',
        aiReplyMode: 'selective',
        learningGoal: '',
        chapters: [
          { title: '一、旧标题', content: '第一章旧正文。' },
          { title: '二、不变章', content: '第二章正文。' },
        ],
      },
    ];

    assert.equal(builtinMod.ensureBuiltinBooksForUser(userId, v1), 1);
    const bookRow = dbMod.db
      .prepare('SELECT id, title, cover_url, total_chapters FROM books WHERE user_id = ?')
      .get(userId) as { id: string; title: string; cover_url: string; total_chapters: number };
    assert.equal(bookRow.title, '六重人格的胡言乱语');
    assert.equal(bookRow.total_chapters, 2);

    const ch0Before = dbMod.db
      .prepare('SELECT id, title, content FROM chapters WHERE book_id = ? AND idx = 0')
      .get(bookRow.id) as { id: string; title: string; content: string };

    // 用户在第 0 章留下一条笔记
    dbMod.db
      .prepare(
        `INSERT INTO notes (id, book_id, chapter_idx, quote, paragraph_idx, thought, created_at, updated_at)
         VALUES (?, ?, 0, ?, 0, ?, ?, ?)`
      )
      .run('note-keep-1', bookRow.id, '旧正文', '很好的开头', now, now);

    // 模拟小说更名 + 修订第 1 章 + 新增第 3 章 + 更换封面
    const v2 = [
      {
        ...v1[0],
        title: '摸黑',
        legacyTitles: ['六重人格的胡言乱语'],
        coverUrl: '/api/builtin-assets/v2.webp',
        chapters: [
          { title: '一、白纸上的灰斑', content: '第一章新版正文内容。' },
          { title: '二、不变章', content: '第二章正文。' },
          { title: '三、醒着，还是醉着', content: '第三章新增正文。' },
        ],
      },
    ];

    assert.equal(builtinMod.ensureBuiltinBooksForUser(userId, v2), 0, '不应重复入架新书');

    const bookAfter = dbMod.db
      .prepare('SELECT id, title, cover_url, total_chapters FROM books WHERE id = ?')
      .get(bookRow.id) as { id: string; title: string; cover_url: string; total_chapters: number };
    assert.equal(bookAfter.title, '摸黑');
    assert.equal(bookAfter.cover_url, '/api/builtin-assets/v2.webp');
    assert.equal(bookAfter.total_chapters, 3);

    const chsAfter = dbMod.db
      .prepare('SELECT id, idx, title, content, char_count FROM chapters WHERE book_id = ? ORDER BY idx ASC')
      .all(bookRow.id) as Array<{ id: string; idx: number; title: string; content: string; char_count: number }>;
    assert.equal(chsAfter.length, 3);
    assert.equal(chsAfter[0].id, ch0Before.id, '已有章节应原地更新，保留原 chapter id');
    assert.equal(chsAfter[0].title, '一、白纸上的灰斑');
    assert.equal(chsAfter[0].content, '第一章新版正文内容。');
    assert.equal(chsAfter[0].char_count, '第一章新版正文内容。'.length);
    assert.equal(chsAfter[2].title, '三、醒着，还是醉着');

    const noteAfter = dbMod.db
      .prepare('SELECT thought FROM notes WHERE id = ?')
      .get('note-keep-1') as { thought: string } | undefined;
    assert.equal(noteAfter?.thought, '很好的开头', '已有划线与笔记不得被破坏');

    // 用户主动删除书籍后，再次同步绝不复活
    dbMod.db.prepare('DELETE FROM books WHERE id = ?').run(bookRow.id);
    assert.equal(builtinMod.ensureBuiltinBooksForUser(userId, v2), 0);
    const countAfterDelete = dbMod.db
      .prepare('SELECT COUNT(*) AS c FROM books WHERE user_id = ?')
      .get(userId) as { c: number };
    assert.equal(countAfterDelete.c, 0, '已删除的内置书不得复活');
  });
});
