export interface User {
  id: string;
  username: string;
  displayName: string;
  aiBaseUrl: string;
  hasPersonalAiKey: boolean;
  aiModel: string;
  hasWereadKey?: boolean;
  readingProfile?: string;
  isAdmin?: boolean;
  balanceCny?: number;
  serverAiConfigured: boolean;
  effectiveModel: string;
  usingPersonalKey: boolean;
  dailyUsage: number;
  dailyCostCny: number;
  dailyCostLimitCny: number;
}

export interface BookSummary {
  id: string;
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
  notes_count?: number;
  discussions_count?: number;
  exercises_count?: number;
  created_at: string;
  updated_at: string;
}

export interface ChapterMeta {
  id: string;
  idx: number;
  title: string;
  char_count: number;
  notes_count?: number;
}

export interface ChapterDetail extends ChapterMeta {
  content: string;
}

export interface BookMemoryItem {
  id: string;
  book_id: string;
  kind: 'insight' | 'shift' | 'open_question' | 'weak_point' | 'mastered' | 'rapport';
  content: string;
  prev_content: string;
  status: 'active' | 'resolved' | 'superseded';
  chapter_idx: number | null;
  source_note_id: string;
  source_quote: string;
  reinforce_count: number;
  created_at: string;
  updated_at: string;
  shortId?: string;
}

export interface BookContext {
  insights?: string[];
  mastered: string[];
  weakPoints: string[];
  openQuestions: string[];
  changelog: Array<{ date: string; summary: string }>;
  bookRapport?: string;
  memories?: BookMemoryItem[];
  memoryHistory?: BookMemoryItem[];
}

export interface NoteItem {
  id: string;
  book_id: string;
  chapter_idx: number;
  quote: string;
  paragraph_idx?: number | null;
  thought: string;
  ai_review: string;
  review_verdict: string;
  chat_json?: string;
  created_at: string;
  updated_at: string;
}

export interface ChapterReview {
  book_id: string;
  chapter_idx: number;
  review_md: string;
  notes_count: number;
  updated_at: string;
}

export interface DiscussionItem {
  id: string;
  book_id: string;
  chapter_idx: number;
  title: string;
  messages: Array<{ role: 'user' | 'assistant'; content: string }>;
  summary: string;
  saved: number;
  created_at: string;
  updated_at: string;
}

export interface ExerciseItem {
  id: string;
  book_id: string;
  chapter_idx: number;
  topic: string;
  questions_md: string;
  user_answers: string;
  grading_md: string;
  score: number | null;
  created_at: string;
  updated_at: string;
}
