import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { createMinimalEpubBuffer } from './fixture.ts';

const PORT = 3400 + Math.floor(Math.random() * 400);
const BASE = `http://127.0.0.1:${PORT}`;
const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'book-learning-int-'));

let serverProc: ChildProcess | null = null;

async function waitForHealth(timeoutMs = 10000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('Test server failed to start within timeout');
}

describe('接口集成测试 (Integration Tests)', () => {
  let token = '';
  let bookId = '';
  let noteId = '';
  let assetUrl = '';

  before(async () => {
    const tsxCli = path.resolve(process.cwd(), 'node_modules/tsx/dist/cli.mjs');
    serverProc = spawn(process.execPath, [tsxCli, 'server/index.ts'], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        PORT: String(PORT),
        DATA_DIR: tmpDataDir,
        INVITE_CODES: 'TESTINVITE',
        INVITE_BONUS_CNY: '1.00',
        AI_API_KEY: '', // disable outbound AI calls during deterministic tests
        WEREAD_API_KEY: '',
      },
      stdio: 'pipe',
    });
    await waitForHealth();
  });

  after(async () => {
    if (serverProc && !serverProc.killed) {
      serverProc.kill('SIGTERM');
      await new Promise((r) => setTimeout(r, 300));
    }
    fs.rmSync(tmpDataDir, { recursive: true, force: true });
  });

  it('分步注册预检接口：用户名可用性校验与邀请码实时校验', async () => {
    const okUser = await fetch(`${BASE}/api/auth/register-check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'fresh_reader' }),
    });
    assert.equal(okUser.status, 200);

    const shortUser = await fetch(`${BASE}/api/auth/register-check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'a' }),
    });
    assert.equal(shortUser.status, 400);

    const validInvite = await fetch(`${BASE}/api/auth/register-check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ inviteCode: 'TESTINVITE' }),
    });
    assert.equal(validInvite.status, 200);
    const validData = (await validInvite.json()) as { ok: boolean; inviteValid: boolean; bonusCny: number };
    assert.equal(validData.inviteValid, true);
    assert.equal(validData.bonusCny, 1);

    const badInvite = await fetch(`${BASE}/api/auth/register-check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ inviteCode: 'WRONG_CODE' }),
    });
    assert.equal(badInvite.status, 403);
  });

  it('注册接口：普通注册余额为 0，带邀请码注册赠送 ¥1.00', async () => {
    const rPlain = await fetch(`${BASE}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'plain_user', password: 'password123', displayName: '路人' }),
    });
    assert.equal(rPlain.status, 201);
    const plainData = (await rPlain.json()) as { user: { balanceCny: number } };
    assert.equal(plainData.user.balanceCny, 0);

    const dupCheck = await fetch(`${BASE}/api/auth/register-check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'plain_user' }),
    });
    assert.equal(dupCheck.status, 409);

    const rInvite = await fetch(`${BASE}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'friend_user',
        password: 'password123',
        displayName: '朋友',
        inviteCode: 'TESTINVITE',
      }),
    });
    assert.equal(rInvite.status, 201);
    const inviteData = (await rInvite.json()) as { token: string; user: { balanceCny: number } };
    assert.equal(inviteData.user.balanceCny, 1);
    token = inviteData.token;
  });

  it('登录、Token 鉴权与错误密码返回 401', async () => {
    const bad = await fetch(`${BASE}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'friend_user', password: 'wrong_password' }),
    });
    assert.equal(bad.status, 401);

    const noAuth = await fetch(`${BASE}/api/auth/me`);
    assert.equal(noAuth.status, 401);

    const ok = await fetch(`${BASE}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'friend_user', password: 'password123' }),
    });
    assert.equal(ok.status, 200);
    const loginData = (await ok.json()) as { token: string };
    token = loginData.token;

    const me = await fetch(`${BASE}/api/auth/me`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(me.status, 200);
    const meData = (await me.json()) as { user: { username: string } };
    assert.equal(meData.user.username, 'friend_user');
  });

  it('上传最小合法 EPUB 夹具并验证封面、插图资源与书架列表', async () => {
    const epubBuf = createMinimalEpubBuffer();
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(epubBuf)], { type: 'application/epub+zip' }), 'demo.epub');

    const up = await fetch(`${BASE}/api/books/upload`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: form,
    });
    assert.equal(up.status, 201);
    const upData = (await up.json()) as {
      book: { id: string; title: string; author: string; cover_url: string; total_chapters: number };
    };
    bookId = upData.book.id;
    assert.equal(upData.book.title, '测试精读样本书');
    assert.equal(upData.book.author, '测试作者');
    assert.equal(upData.book.total_chapters, 2);
    assert.ok(upData.book.cover_url.startsWith(`/api/books/${bookId}/assets/`));
    assetUrl = upData.book.cover_url.split('#')[0];

    // Bookshelf list (includes optional built-in books + uploaded book)
    const shelf = await fetch(`${BASE}/api/books`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(shelf.status, 200);
    const shelfData = (await shelf.json()) as {
      books: Array<{
        id: string;
        title: string;
        author: string;
        cover_url?: string;
        total_chapters: number;
        source_format: string;
      }>;
    };
    assert.ok(shelfData.books.some((b) => b.id === bookId), '书架应包含刚上传的测试书');

    const builtinDir = path.resolve(process.cwd(), 'server/builtinBooks');
    const builtinFiles = fs.existsSync(builtinDir)
      ? fs.readdirSync(builtinDir).filter((f) => f.endsWith('.json'))
      : [];
    assert.equal(shelfData.books.length, 1 + builtinFiles.length);

    const builtinBook = shelfData.books.find((b) => b.source_format === 'builtin');
    if (builtinFiles.length > 0) {
      assert.ok(builtinBook, '存在内置书目文件时，新注册用户书架应自动入架');
      if (builtinBook.cover_url?.startsWith('/api/builtin-assets/')) {
        const builtinCoverResp = await fetch(`${BASE}${builtinBook.cover_url}`);
        assert.equal(builtinCoverResp.status, 200);
        assert.match(builtinCoverResp.headers.get('cache-control') || '', /max-age=31536000.*immutable/);
      }
    }

    // Book image asset serves 200 with immutable Cache-Control
    const imgResp = await fetch(`${BASE}${assetUrl}`);
    assert.equal(imgResp.status, 200);
    assert.match(imgResp.headers.get('cache-control') || '', /max-age=31536000.*immutable/);
  });

  it('获取章节列表与单章正文', async () => {
    const detail = await fetch(`${BASE}/api/books/${bookId}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(detail.status, 200);
    const detailData = (await detail.json()) as { chapters: Array<{ idx: number; title: string }> };
    assert.equal(detailData.chapters.length, 2);
    assert.equal(detailData.chapters[0].title, '第一章 认知启发式');

    const ch0 = await fetch(`${BASE}/api/books/${bookId}/chapters/0`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(ch0.status, 200);
    const ch0Data = (await ch0.json()) as { chapter: { content: string } };
    assert.ok(ch0Data.chapter.content.includes('理解锚定效应'));
    assert.ok(ch0Data.chapter.content.includes('/api/books/'));
  });

  it('章内阅读进度保存、同章重进不丢失、切换章节自动重置', async () => {
    // Save within-chapter reading position on chapter 0
    const saveRes = await fetch(`${BASE}/api/books/${bookId}/progress`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ chapterIdx: 0, paragraphIdx: 3, progress: 0.4567 }),
    });
    assert.equal(saveRes.status, 200);
    const saveData = (await saveRes.json()) as {
      ok: boolean;
      current_chapter_idx: number;
      current_paragraph_idx: number;
      current_chapter_progress: number;
      reading_progress_updated_at: string;
    };
    assert.equal(saveData.ok, true);
    assert.equal(saveData.current_chapter_idx, 0);
    assert.equal(saveData.current_paragraph_idx, 3);
    assert.equal(saveData.current_chapter_progress, 0.4567);
    assert.ok(saveData.reading_progress_updated_at.length > 0);

    // Re-opening the SAME chapter must preserve paragraph index and progress
    const reopenSame = await fetch(`${BASE}/api/books/${bookId}/chapters/0`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(reopenSame.status, 200);

    const bookAfterReopen = await fetch(`${BASE}/api/books/${bookId}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(bookAfterReopen.status, 200);
    const bookData1 = (await bookAfterReopen.json()) as {
      book: {
        current_chapter_idx: number;
        current_paragraph_idx: number | null;
        current_chapter_progress: number;
        reading_progress_updated_at: string;
      };
    };
    assert.equal(bookData1.book.current_chapter_idx, 0);
    assert.equal(bookData1.book.current_paragraph_idx, 3);
    assert.equal(bookData1.book.current_chapter_progress, 0.4567);
    assert.equal(bookData1.book.reading_progress_updated_at, saveData.reading_progress_updated_at);

    // Switching to a DIFFERENT chapter resets within-chapter server progress cleanly
    const switchChap = await fetch(`${BASE}/api/books/${bookId}/chapters/1`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(switchChap.status, 200);
    const switchChapData = (await switchChap.json()) as {
      chapter: { idx: number };
      reading_progress_updated_at?: string;
    };
    assert.ok(
      typeof switchChapData.reading_progress_updated_at === 'string' &&
        switchChapData.reading_progress_updated_at.length > 0,
      '切换章节接口应返回最新的 reading_progress_updated_at 以便前端对齐时间戳'
    );

    const bookAfterSwitch = await fetch(`${BASE}/api/books/${bookId}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const bookData2 = (await bookAfterSwitch.json()) as {
      book: {
        current_chapter_idx: number;
        current_paragraph_idx: number | null;
        current_chapter_progress: number;
        reading_progress_updated_at: string;
      };
    };
    assert.equal(bookData2.book.current_chapter_idx, 1);
    assert.equal(bookData2.book.current_paragraph_idx, null);
    assert.equal(bookData2.book.current_chapter_progress, 0);
    assert.equal(bookData2.book.reading_progress_updated_at, switchChapData.reading_progress_updated_at);

    // Out-of-range chapter index rejected with 400
    const badRes = await fetch(`${BASE}/api/books/${bookId}/progress`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ chapterIdx: 99, paragraphIdx: 0, progress: 0.5 }),
    });
    assert.equal(badRes.status, 400);
  });

  it('笔记与划线增删查 (CRUD)', async () => {
    const created = await fetch(`${BASE}/api/books/${bookId}/notes`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chapterIdx: 1,
        quote: '规范性社会影响与信息性社会影响的差异',
        paragraphIdx: 0,
        thought: '两者的应对策略完全不同',
      }),
    });
    assert.equal(created.status, 201);
    const cData = (await created.json()) as { note: { id: string; paragraph_idx: number } };
    noteId = cData.note.id;
    assert.equal(cData.note.paragraph_idx, 0);

    const list = await fetch(`${BASE}/api/books/${bookId}/notes?chapterIdx=1`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(list.status, 200);
    const listData = (await list.json()) as { notes: Array<{ id: string }> };
    assert.equal(listData.notes.length, 1);

    const del = await fetch(`${BASE}/api/books/${bookId}/notes/${noteId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(del.status, 200);

    const afterDel = await fetch(`${BASE}/api/books/${bookId}/notes?chapterIdx=1`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const afterData = (await afterDel.json()) as { notes: Array<{ id: string }> };
    assert.equal(afterData.notes.length, 0);

    // Pure highlight (empty thought, non-empty quote) should succeed
    const pureHighlight = await fetch(`${BASE}/api/books/${bookId}/notes`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chapterIdx: 1,
        quote: '规范性社会影响与信息性社会影响的差异',
        paragraphIdx: 0,
        thought: '',
      }),
    });
    assert.equal(pureHighlight.status, 201);
    const phData = (await pureHighlight.json()) as { note: { id: string; thought: string } };
    assert.equal(phData.note.thought, '');
    await fetch(`${BASE}/api/books/${bookId}/notes/${phData.note.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
  });

  it('全书搜索命中准确章节与段落', async () => {
    const res = await fetch(`${BASE}/api/books/${bookId}/search?q=${encodeURIComponent('锚定效应')}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(res.status, 200);
    const data = (await res.json()) as {
      results: Array<{ chapterIdx: number; chapterTitle: string; snippet: string }>;
    };
    assert.equal(data.results.length, 1);
    assert.equal(data.results[0].chapterIdx, 0);
    assert.ok(data.results[0].snippet.includes('锚定效应'));
  });

  it('静态资源缓存策略：/assets/* 强缓存 immutable，index.html 保持 max-age=0', async () => {
    const htmlResp = await fetch(`${BASE}/`);
    assert.equal(htmlResp.status, 200);
    assert.match(htmlResp.headers.get('cache-control') || '', /max-age=0/);
    const html = await htmlResp.text();
    const jsMatch = html.match(/src="(\/assets\/[^"]+\.js)"/);
    assert.ok(jsMatch?.[1], 'index.html 应引用带 hash 的 /assets/*.js');

    const jsResp = await fetch(`${BASE}${jsMatch[1]}`);
    assert.equal(jsResp.status, 200);
    assert.match(jsResp.headers.get('cache-control') || '', /max-age=31536000.*immutable/);
  });

  it('站长控制台：调整用户余额、禁止删自己、删除测试账号', async () => {
    // plain_user is the earliest registered user -> admin
    const adminLogin = await fetch(`${BASE}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'plain_user', password: 'password123' }),
    });
    const adminData = (await adminLogin.json()) as { token: string; user: { id: string; isAdmin: boolean } };
    assert.equal(adminData.user.isAdmin, true);

    // Create a disposable test user
    const tempReg = await fetch(`${BASE}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'temp_tester', password: 'password123' }),
    });
    const tempData = (await tempReg.json()) as { user: { id: string } };

    // Update balance to 1.5
    const patchBal = await fetch(`${BASE}/api/admin/users/${tempData.user.id}/balance`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${adminData.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ balanceCny: 1.5 }),
    });
    assert.equal(patchBal.status, 200);
    const balJson = (await patchBal.json()) as { balanceCny: number };
    assert.equal(balJson.balanceCny, 1.5);

    // Cannot delete self
    const delSelf = await fetch(`${BASE}/api/admin/users/${adminData.user.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${adminData.token}` },
    });
    assert.equal(delSelf.status, 400);

    // Delete disposable test user
    const delTemp = await fetch(`${BASE}/api/admin/users/${tempData.user.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${adminData.token}` },
    });
    assert.equal(delTemp.status, 200);
  });

  it('跨书读者画像与单书核心感悟记忆读写', async () => {
    const saveProfile = await fetch(`${BASE}/api/auth/settings`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ readingProfile: '- 讨厌说教，喜欢直接聊反例' }),
    });
    assert.equal(saveProfile.status, 200);
    const profJson = (await saveProfile.json()) as { user: { readingProfile: string } };
    assert.equal(profJson.user.readingProfile, '- 讨厌说教，喜欢直接聊反例');

    const patchCtx = await fetch(`${BASE}/api/books/${bookId}/context`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        insights: ['关注现实中的行为偏差'],
        bookRapport: '喜欢一起挑作者论证里的漏洞',
      }),
    });
    assert.equal(patchCtx.status, 200);
    const ctxJson = (await patchCtx.json()) as {
      context: { insights: string[]; bookRapport?: string; memories?: Array<{ id: string; content: string }> };
    };
    assert.deepEqual(ctxJson.context.insights, ['关注现实中的行为偏差']);
    assert.equal(ctxJson.context.bookRapport, '喜欢一起挑作者论证里的漏洞');
    assert.ok(Array.isArray(ctxJson.context.memories), '应返回结构化 memories 列表');

    if (ctxJson.context.memories && ctxJson.context.memories.length > 0) {
      const memId = ctxJson.context.memories[0].id;
      const delMem = await fetch(`${BASE}/api/books/${bookId}/memories/${memId}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(delMem.status, 200);
      const afterDel = (await delMem.json()) as { context: { memories?: Array<{ id: string }> } };
      assert.equal(afterDel.context.memories?.some((m) => m.id === memId), false);
    }

    // Non-admin user (invite_user) cannot access admin mind logs
    const nonAdminLogs = await fetch(`${BASE}/api/admin/mind-logs`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(nonAdminLogs.status, 403);

    // Admin user (plain_user) can access admin mind logs
    const adminLogin = await fetch(`${BASE}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'plain_user', password: 'password123' }),
    });
    const adminData = (await adminLogin.json()) as { token: string };
    const adminLogs = await fetch(`${BASE}/api/admin/mind-logs`, {
      headers: { Authorization: `Bearer ${adminData.token}` },
    });
    assert.equal(adminLogs.status, 200);
    const logsJson = (await adminLogs.json()) as { logs: unknown[] };
    assert.ok(Array.isArray(logsJson.logs));
  });
});
