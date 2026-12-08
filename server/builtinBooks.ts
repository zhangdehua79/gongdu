import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db, nowIso } from './db.ts';

export interface BuiltinBookDefinition {
  slug: string;
  title: string;
  legacyTitles?: string[];
  author: string;
  coverUrl?: string;
  category: string;
  learningStyle: string;
  aiStrictness: string;
  aiReplyMode: string;
  learningGoal: string;
  chapters: Array<{ title: string; content: string }>;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BUILTIN_DIR = path.join(__dirname, 'builtinBooks');

function loadBuiltinBooks(): BuiltinBookDefinition[] {
  const list: BuiltinBookDefinition[] = [];
  if (!fs.existsSync(BUILTIN_DIR)) return list;
  const files = fs
    .readdirSync(BUILTIN_DIR)
    .filter((f) => f.endsWith('.json'))
    .sort();
  for (const file of files) {
    try {
      const raw = fs.readFileSync(path.join(BUILTIN_DIR, file), 'utf8');
      const parsed = JSON.parse(raw) as BuiltinBookDefinition;
      if (parsed?.slug && parsed?.title && Array.isArray(parsed.chapters) && parsed.chapters.length > 0) {
        list.push(parsed);
      }
    } catch {
      // Ignore malformed builtin file
    }
  }
  return list;
}

export const BUILTIN_BOOKS: BuiltinBookDefinition[] = loadBuiltinBooks();

/**
 * Idempotently ensure a user has received all built-in default books once.
 * Tracks seeded slugs in users.seeded_books_json so if a user later deletes a
 * built-in book, it respects their choice and never resurrects it.
 */
export function ensureBuiltinBooksForUser(
  userId: string,
  defs: BuiltinBookDefinition[] = BUILTIN_BOOKS
): number {
  if (defs.length === 0) return 0;

  const userRow = db
    .prepare('SELECT seeded_books_json FROM users WHERE id = ?')
    .get(userId) as { seeded_books_json?: string } | undefined;
  if (!userRow) return 0;

  let seeded: string[] = [];
  try {
    const parsed = JSON.parse(userRow.seeded_books_json || '[]');
    if (Array.isArray(parsed)) seeded = parsed.map(String);
  } catch {
    seeded = [];
  }

  const seededSet = new Set(seeded);
  let insertedCount = 0;

  for (const def of defs) {
    const matchTitles = Array.from(new Set([def.title, ...(def.legacyTitles || [])]));
    const placeholders = matchTitles.map(() => '?').join(', ');

    // Sync metadata & chapters for already-seeded or matching user copies without duplicating or resurrecting deleted books
    const existingRows = db
      .prepare(
        `SELECT id, title, cover_url, source_format, author, total_chapters, current_chapter_idx
         FROM books
         WHERE user_id = ? AND title IN (${placeholders})`
      )
      .all(userId, ...matchTitles) as Array<{
      id: string;
      title: string;
      cover_url: string;
      source_format: string;
      author: string;
      total_chapters: number;
      current_chapter_idx: number;
    }>;

    for (const row of existingRows) {
      const isBuiltin = row.source_format === 'builtin';
      const isSameAuthorCopy =
        row.author === def.author &&
        (!row.cover_url || row.cover_url.startsWith('/api/builtin-assets/'));
      if (!isBuiltin && !isSameAuthorCopy) continue;

      const nextTitle = matchTitles.includes(row.title) ? def.title : row.title;
      const nextCover = def.coverUrl ? def.coverUrl : row.cover_url || '';
      if (row.title !== nextTitle || (row.cover_url || '') !== nextCover) {
        db.prepare('UPDATE books SET title = ?, cover_url = ?, updated_at = ? WHERE id = ?').run(
          nextTitle,
          nextCover,
          nowIso(),
          row.id
        );
      }

      // Sync chapter contents in place for built-in books so updates reach existing users without breaking notes/memories
      if (isBuiltin) {
        const existingChapters = db
          .prepare('SELECT id, idx, title, content FROM chapters WHERE book_id = ? ORDER BY idx ASC')
          .all(row.id) as Array<{
          id: string;
          idx: number;
          title: string;
          content: string;
        }>;

        const chaptersChanged =
          existingChapters.length > 0 &&
          (existingChapters.length !== def.chapters.length ||
            row.total_chapters !== def.chapters.length ||
            def.chapters.some((ch, idx) => {
              const cur = existingChapters[idx];
              return !cur || cur.idx !== idx || cur.title !== ch.title || cur.content !== ch.content;
            }));

        if (chaptersChanged) {
          const byIdx = new Map(existingChapters.map((ch) => [ch.idx, ch]));
          const updChap = db.prepare(
            'UPDATE chapters SET title = ?, content = ?, char_count = ? WHERE id = ?'
          );
          const insChap = db.prepare(
            'INSERT INTO chapters (id, book_id, idx, title, content, char_count) VALUES (?, ?, ?, ?, ?, ?)'
          );
          const now = nowIso();
          const trimmedTail = existingChapters.some((ch) => ch.idx >= def.chapters.length);
          const nextCurrentIdx =
            trimmedTail && (row.current_chapter_idx || 0) >= def.chapters.length
              ? Math.max(0, def.chapters.length - 1)
              : row.current_chapter_idx || 0;

          db.exec('BEGIN');
          try {
            def.chapters.forEach((ch, idx) => {
              const cur = byIdx.get(idx);
              if (cur) {
                if (cur.title !== ch.title || cur.content !== ch.content) {
                  updChap.run(ch.title, ch.content, ch.content.length, cur.id);
                }
              } else {
                insChap.run(crypto.randomUUID(), row.id, idx, ch.title, ch.content, ch.content.length);
              }
            });

            if (trimmedTail) {
              db.prepare('DELETE FROM chapters WHERE book_id = ? AND idx >= ?').run(
                row.id,
                def.chapters.length
              );
            }

            db.prepare(
              'UPDATE books SET total_chapters = ?, current_chapter_idx = ?, updated_at = ? WHERE id = ?'
            ).run(def.chapters.length, nextCurrentIdx, now, row.id);
            db.exec('COMMIT');
          } catch (err) {
            db.exec('ROLLBACK');
            throw err;
          }
        }
      }
    }

    if (seededSet.has(def.slug)) continue;

    // Avoid duplicating if the user already uploaded/has a book with the exact same title (or legacy title)
    const existing = db
      .prepare(`SELECT id FROM books WHERE user_id = ? AND title IN (${placeholders}) LIMIT 1`)
      .get(userId, ...matchTitles) as { id: string } | undefined;

    if (!existing) {
      const bookId = crypto.randomUUID();
      const now = nowIso();
      db.prepare(
        `INSERT INTO books (id, user_id, title, author, category, learning_style, ai_strictness, ai_reply_mode, learning_goal, source_format, cover_url, total_chapters, current_chapter_idx, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
      ).run(
        bookId,
        userId,
        def.title,
        def.author,
        def.category,
        def.learningStyle,
        def.aiStrictness,
        def.aiReplyMode,
        def.learningGoal,
        'builtin',
        def.coverUrl || '',
        def.chapters.length,
        now,
        now
      );

      const insChap = db.prepare(
        `INSERT INTO chapters (id, book_id, idx, title, content, char_count) VALUES (?, ?, ?, ?, ?, ?)`
      );
      def.chapters.forEach((ch, idx) => {
        insChap.run(crypto.randomUUID(), bookId, idx, ch.title, ch.content, ch.content.length);
      });

      db.prepare(
        `INSERT INTO book_contexts (book_id, insights_json, mastered_json, weak_points_json, open_questions_json, changelog_json, updated_at)
         VALUES (?, '[]', '[]', '[]', '[]', ?, ?)`
      ).run(
        bookId,
        JSON.stringify([
          {
            date: now.slice(0, 10),
            summary: `默认书目入架《${def.title}》（共 ${def.chapters.length} 章）`,
          },
        ]),
        now
      );
      insertedCount++;
    }

    seededSet.add(def.slug);
  }

  if (seededSet.size !== seeded.length) {
    db.prepare('UPDATE users SET seeded_books_json = ? WHERE id = ?').run(
      JSON.stringify(Array.from(seededSet)),
      userId
    );
  }

  return insertedCount;
}

/**
 * Run once on server startup so all existing users immediately get new built-in books.
 */
export function seedBuiltinBooksForAllUsers(): number {
  if (BUILTIN_BOOKS.length === 0) return 0;
  const users = db.prepare('SELECT id FROM users').all() as Array<{ id: string }>;
  let total = 0;
  for (const u of users) {
    total += ensureBuiltinBooksForUser(u.id);
  }
  return total;
}
