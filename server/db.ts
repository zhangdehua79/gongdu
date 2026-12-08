import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.resolve(process.cwd(), 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

export const db = new DatabaseSync(path.join(DATA_DIR, 'app.db'));

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    username TEXT UNIQUE NOT NULL,
    display_name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    ai_base_url TEXT DEFAULT '',
    ai_api_key TEXT DEFAULT '',
    ai_model TEXT DEFAULT '',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS books (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    author TEXT DEFAULT '',
    category TEXT DEFAULT '通用精读',
    learning_style TEXT DEFAULT 'critical',
    ai_strictness TEXT DEFAULT 'objective',
    learning_goal TEXT DEFAULT '',
    source_format TEXT NOT NULL,
    total_chapters INTEGER NOT NULL DEFAULT 0,
    current_chapter_idx INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS chapters (
    id TEXT PRIMARY KEY,
    book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    idx INTEGER NOT NULL,
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    char_count INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS idx_chapters_book_idx ON chapters(book_id, idx);

  CREATE TABLE IF NOT EXISTS book_contexts (
    book_id TEXT PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
    mastered_json TEXT NOT NULL DEFAULT '[]',
    weak_points_json TEXT NOT NULL DEFAULT '[]',
    open_questions_json TEXT NOT NULL DEFAULT '[]',
    changelog_json TEXT NOT NULL DEFAULT '[]',
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS notes (
    id TEXT PRIMARY KEY,
    book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    chapter_idx INTEGER NOT NULL,
    quote TEXT DEFAULT '',
    paragraph_idx INTEGER,
    thought TEXT NOT NULL,
    ai_review TEXT DEFAULT '',
    review_verdict TEXT DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_notes_book_chap ON notes(book_id, chapter_idx);

  CREATE TABLE IF NOT EXISTS chapter_reviews (
    book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    chapter_idx INTEGER NOT NULL,
    review_md TEXT NOT NULL DEFAULT '',
    notes_count INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (book_id, chapter_idx)
  );

  CREATE TABLE IF NOT EXISTS discussions (
    id TEXT PRIMARY KEY,
    book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    chapter_idx INTEGER NOT NULL,
    title TEXT NOT NULL,
    messages_json TEXT NOT NULL DEFAULT '[]',
    summary TEXT DEFAULT '',
    saved INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_discussions_book ON discussions(book_id);

  CREATE TABLE IF NOT EXISTS exercises (
    id TEXT PRIMARY KEY,
    book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    chapter_idx INTEGER NOT NULL,
    topic TEXT NOT NULL,
    questions_md TEXT NOT NULL,
    user_answers TEXT DEFAULT '',
    grading_md TEXT DEFAULT '',
    score INTEGER,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_exercises_book ON exercises(book_id);

  CREATE TABLE IF NOT EXISTS ai_usage (
    user_id TEXT NOT NULL,
    day TEXT NOT NULL,
    count INTEGER NOT NULL DEFAULT 0,
    cost_cny REAL NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, day)
  );

  CREATE TABLE IF NOT EXISTS redemption_codes (
    code TEXT PRIMARY KEY,
    amount_cny REAL NOT NULL,
    created_by TEXT NOT NULL,
    redeemed_by TEXT DEFAULT '',
    redeemed_at TEXT DEFAULT '',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS chat_sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    scope TEXT NOT NULL DEFAULT 'global',
    book_id TEXT DEFAULT '',
    title TEXT NOT NULL DEFAULT '聊聊',
    messages_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_chat_sessions_user ON chat_sessions(user_id, scope, book_id);

  CREATE TABLE IF NOT EXISTS book_memories (
    id TEXT PRIMARY KEY,
    book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    content TEXT NOT NULL,
    prev_content TEXT DEFAULT '',
    status TEXT NOT NULL DEFAULT 'active',
    chapter_idx INTEGER,
    source_note_id TEXT DEFAULT '',
    source_quote TEXT DEFAULT '',
    reinforce_count INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_book_memories_book_status ON book_memories(book_id, status, updated_at);

  CREATE TABLE IF NOT EXISTS ai_mind_logs (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    book_id TEXT DEFAULT '',
    book_title TEXT DEFAULT '',
    scene TEXT NOT NULL,
    input_preview TEXT DEFAULT '',
    mind_json TEXT NOT NULL DEFAULT '{}',
    output_preview TEXT DEFAULT '',
    duration_ms INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_ai_mind_logs_created ON ai_mind_logs(created_at DESC);
`);

// Safe migrations for existing databases
const migrations = [
  'ALTER TABLE notes ADD COLUMN paragraph_idx INTEGER',
  "ALTER TABLE books ADD COLUMN cover_url TEXT DEFAULT ''",
  'ALTER TABLE ai_usage ADD COLUMN cost_cny REAL NOT NULL DEFAULT 0',
  'ALTER TABLE users ADD COLUMN balance_cny REAL NOT NULL DEFAULT 0',
  'ALTER TABLE users ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0',
  "ALTER TABLE users ADD COLUMN weread_api_key TEXT DEFAULT ''",
  "ALTER TABLE books ADD COLUMN ai_reply_mode TEXT DEFAULT 'selective'",
  "ALTER TABLE notes ADD COLUMN chat_json TEXT DEFAULT '[]'",
  "ALTER TABLE users ADD COLUMN reading_profile TEXT DEFAULT ''",
  "ALTER TABLE book_contexts ADD COLUMN insights_json TEXT NOT NULL DEFAULT '[]'",
  "ALTER TABLE book_contexts ADD COLUMN book_rapport TEXT DEFAULT ''",
  "ALTER TABLE book_contexts ADD COLUMN last_consolidated_at TEXT DEFAULT ''",
  "ALTER TABLE book_contexts ADD COLUMN pending_signals INTEGER NOT NULL DEFAULT 0",
  "ALTER TABLE book_contexts ADD COLUMN consolidation_count INTEGER NOT NULL DEFAULT 0",
  "ALTER TABLE users ADD COLUMN seeded_books_json TEXT DEFAULT '[]'",
  'ALTER TABLE books ADD COLUMN current_paragraph_idx INTEGER',
  'ALTER TABLE books ADD COLUMN current_chapter_progress REAL NOT NULL DEFAULT 0',
  "ALTER TABLE books ADD COLUMN reading_progress_updated_at TEXT DEFAULT ''",
];
for (const sql of migrations) {
  try {
    db.exec(sql);
  } catch {
    // column already exists
  }
}

export interface UserRow {
  id: string;
  username: string;
  display_name: string;
  password_hash: string;
  ai_base_url: string;
  ai_api_key: string;
  ai_model: string;
  balance_cny: number;
  is_admin: number;
  weread_api_key: string;
  reading_profile?: string;
  seeded_books_json?: string;
  created_at: string;
}

export function nowIso() {
  return new Date().toISOString();
}

export function todayKey() {
  return new Date().toISOString().slice(0, 10);
}
