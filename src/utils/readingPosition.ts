import type { BookSummary } from '../types';

export interface ReadingAnchor {
  chapterIdx: number;
  paragraphIdx: number | null;
  progress: number; // 0..1 within chapter
  page?: number;
  totalPages?: number;
  scrollTop?: number;
  scrollHeight?: number;
}

export interface LocalReadingPosition extends ReadingAnchor {
  updatedAt: number; // client epoch ms (0 for legacy migrated entries)
  dirty?: boolean;
  lastServerUpdatedAt?: string;
}

export interface ServerReadingPosition {
  chapterIdx: number;
  paragraphIdx: number | null;
  progress: number; // 0..1
  updatedAtIso: string;
}

const STORAGE_PREFIX = 'gongdu_pos_';
const BOOK_STORAGE_PREFIX = 'gongdu_book_pos_';

export interface BookOpenResolution {
  chapterIdx: number;
  anchor: ReadingAnchor | null;
  source: 'local' | 'server' | 'default';
  syncLocalToServer: boolean;
}

function clamp(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
}

export function clamp01(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return clamp(val, 0, 1);
}

export function positionStorageKey(bookId: string, chapterIdx: number): string {
  return `${STORAGE_PREFIX}${bookId}_${chapterIdx}`;
}

export function bookPositionStorageKey(bookId: string): string {
  return `${BOOK_STORAGE_PREFIX}${bookId}`;
}

function parseStoredPosition(
  raw: string | null,
  fallbackChapterIdx?: number
): LocalReadingPosition | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<LocalReadingPosition>;
    if (!parsed || typeof parsed !== 'object') return null;
    const rawChap =
      typeof parsed.chapterIdx === 'number' &&
      Number.isInteger(parsed.chapterIdx) &&
      parsed.chapterIdx >= 0
        ? parsed.chapterIdx
        : fallbackChapterIdx;
    if (typeof rawChap !== 'number' || !Number.isInteger(rawChap) || rawChap < 0) return null;
    return {
      chapterIdx: rawChap,
      paragraphIdx:
        typeof parsed.paragraphIdx === 'number' &&
        Number.isInteger(parsed.paragraphIdx) &&
        parsed.paragraphIdx >= 0
          ? parsed.paragraphIdx
          : null,
      progress: clamp01(Number(parsed.progress ?? 0)),
      page:
        typeof parsed.page === 'number' && Number.isFinite(parsed.page) && parsed.page >= 0
          ? Math.floor(parsed.page)
          : undefined,
      totalPages:
        typeof parsed.totalPages === 'number' &&
        Number.isFinite(parsed.totalPages) &&
        parsed.totalPages >= 1
          ? Math.floor(parsed.totalPages)
          : undefined,
      scrollTop:
        typeof parsed.scrollTop === 'number' &&
        Number.isFinite(parsed.scrollTop) &&
        parsed.scrollTop >= 0
          ? Math.round(parsed.scrollTop)
          : undefined,
      scrollHeight:
        typeof parsed.scrollHeight === 'number' &&
        Number.isFinite(parsed.scrollHeight) &&
        parsed.scrollHeight > 0
          ? Math.round(parsed.scrollHeight)
          : undefined,
      updatedAt:
        typeof parsed.updatedAt === 'number' && Number.isFinite(parsed.updatedAt)
          ? parsed.updatedAt
          : 0,
      dirty: Boolean(parsed.dirty),
      lastServerUpdatedAt:
        typeof parsed.lastServerUpdatedAt === 'string' ? parsed.lastServerUpdatedAt : '',
    };
  } catch {
    return null;
  }
}

export function readLocalBookPosition(bookId: string): LocalReadingPosition | null {
  if (typeof localStorage === 'undefined' || !bookId) return null;
  try {
    return parseStoredPosition(localStorage.getItem(bookPositionStorageKey(bookId)));
  } catch {
    return null;
  }
}

export function writeLocalBookPosition(bookId: string, pos: LocalReadingPosition): void {
  if (typeof localStorage === 'undefined' || !bookId) return;
  try {
    localStorage.setItem(bookPositionStorageKey(bookId), JSON.stringify(pos));
  } catch {
    // ignore quota / privacy errors
  }
}

export function markLocalBookPositionSynced(
  bookId: string,
  chapterIdx: number,
  serverUpdatedAt: string,
  expectedClientUpdatedAt?: number
): void {
  const curr = readLocalBookPosition(bookId);
  if (!curr || curr.chapterIdx !== chapterIdx) return;
  const unchanged =
    expectedClientUpdatedAt === undefined || curr.updatedAt === expectedClientUpdatedAt;
  writeLocalBookPosition(bookId, {
    ...curr,
    dirty: unchanged ? false : curr.dirty,
    lastServerUpdatedAt: serverUpdatedAt || curr.lastServerUpdatedAt,
  });
}

/**
 * Single-bookmark open resolution: a book has ONE "last exited position".
 * Same-device reopen always lands on the exact chapter & page the user exited from;
 * only a genuinely newer cross-device server update overrides it.
 */
export function resolveBookOpenPosition(
  localBookPos: LocalReadingPosition | null,
  serverPos: ServerReadingPosition | null,
  totalChapters: number
): BookOpenResolution {
  const clampChap = (idx: number) =>
    totalChapters > 0 ? clamp(idx, 0, totalChapters - 1) : Math.max(0, idx);

  if (!localBookPos && !serverPos) {
    return { chapterIdx: 0, anchor: null, source: 'default', syncLocalToServer: false };
  }
  if (localBookPos && !serverPos) {
    const chapterIdx = clampChap(localBookPos.chapterIdx);
    return {
      chapterIdx,
      anchor: { ...localBookPos, chapterIdx },
      source: 'local',
      syncLocalToServer: Boolean(localBookPos.dirty),
    };
  }
  if (!localBookPos && serverPos) {
    const chapterIdx = clampChap(serverPos.chapterIdx);
    return {
      chapterIdx,
      anchor: {
        chapterIdx,
        paragraphIdx: serverPos.paragraphIdx,
        progress: clamp01(serverPos.progress),
      },
      source: 'server',
      syncLocalToServer: false,
    };
  }

  const lp = localBookPos!;
  const sp = serverPos!;
  const serverMs = sp.updatedAtIso ? Date.parse(sp.updatedAtIso) || 0 : 0;

  let serverAhead = false;
  if (sp.updatedAtIso) {
    if (lp.lastServerUpdatedAt) {
      serverAhead = sp.updatedAtIso > lp.lastServerUpdatedAt;
    } else if (lp.updatedAt === 0) {
      serverAhead = true;
    } else {
      serverAhead = serverMs > lp.updatedAt + 5_000;
    }
  } else if (lp.updatedAt === 0 && (sp.chapterIdx > 0 || sp.progress > 0 || (sp.paragraphIdx !== null && sp.paragraphIdx > 0))) {
    serverAhead = true;
  }

  if (lp.dirty) {
    const muchNewerOtherDevice =
      serverAhead && serverMs > 0 && lp.updatedAt > 0 && serverMs > lp.updatedAt + 60_000;
    if (muchNewerOtherDevice) {
      const chapterIdx = clampChap(sp.chapterIdx);
      return {
        chapterIdx,
        anchor: {
          chapterIdx,
          paragraphIdx: sp.paragraphIdx,
          progress: clamp01(sp.progress),
        },
        source: 'server',
        syncLocalToServer: false,
      };
    }
    const chapterIdx = clampChap(lp.chapterIdx);
    return {
      chapterIdx,
      anchor: { ...lp, chapterIdx },
      source: 'local',
      syncLocalToServer: true,
    };
  }

  if (serverAhead) {
    const chapterIdx = clampChap(sp.chapterIdx);
    return {
      chapterIdx,
      anchor: {
        chapterIdx,
        paragraphIdx: sp.paragraphIdx,
        progress: clamp01(sp.progress),
      },
      source: 'server',
      syncLocalToServer: false,
    };
  }

  const chapterIdx = clampChap(lp.chapterIdx);
  return {
    chapterIdx,
    anchor: { ...lp, chapterIdx },
    source: 'local',
    syncLocalToServer: false,
  };
}

export function readLocalChapterPosition(
  bookId: string,
  chapterIdx: number
): LocalReadingPosition | null {
  if (typeof localStorage === 'undefined' || !bookId) return null;
  try {
    const raw = localStorage.getItem(positionStorageKey(bookId, chapterIdx));
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<LocalReadingPosition>;
      if (parsed && typeof parsed === 'object') {
        return {
          chapterIdx,
          paragraphIdx:
            typeof parsed.paragraphIdx === 'number' &&
            Number.isInteger(parsed.paragraphIdx) &&
            parsed.paragraphIdx >= 0
              ? parsed.paragraphIdx
              : null,
          progress: clamp01(Number(parsed.progress ?? 0)),
          page:
            typeof parsed.page === 'number' && Number.isFinite(parsed.page) && parsed.page >= 0
              ? Math.floor(parsed.page)
              : undefined,
          totalPages:
            typeof parsed.totalPages === 'number' &&
            Number.isFinite(parsed.totalPages) &&
            parsed.totalPages >= 1
              ? Math.floor(parsed.totalPages)
              : undefined,
          scrollTop:
            typeof parsed.scrollTop === 'number' &&
            Number.isFinite(parsed.scrollTop) &&
            parsed.scrollTop >= 0
              ? Math.round(parsed.scrollTop)
              : undefined,
          scrollHeight:
            typeof parsed.scrollHeight === 'number' &&
            Number.isFinite(parsed.scrollHeight) &&
            parsed.scrollHeight > 0
              ? Math.round(parsed.scrollHeight)
              : undefined,
          updatedAt:
            typeof parsed.updatedAt === 'number' && Number.isFinite(parsed.updatedAt)
              ? parsed.updatedAt
              : 0,
          dirty: Boolean(parsed.dirty),
          lastServerUpdatedAt:
            typeof parsed.lastServerUpdatedAt === 'string' ? parsed.lastServerUpdatedAt : '',
        };
      }
    }

    // Legacy fallback: migrate old page_* / scroll_* keys if present
    const legacyPage = Number(localStorage.getItem(`page_${bookId}_${chapterIdx}`) || 0);
    const legacyScroll = Number(localStorage.getItem(`scroll_${bookId}_${chapterIdx}`) || 0);
    if ((Number.isFinite(legacyPage) && legacyPage > 0) || (Number.isFinite(legacyScroll) && legacyScroll > 0)) {
      return {
        chapterIdx,
        paragraphIdx: null,
        progress: 0,
        page: Number.isFinite(legacyPage) && legacyPage > 0 ? Math.floor(legacyPage) : undefined,
        scrollTop:
          Number.isFinite(legacyScroll) && legacyScroll > 0 ? Math.round(legacyScroll) : undefined,
        updatedAt: 0,
        dirty: false,
        lastServerUpdatedAt: '',
      };
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

export function writeLocalChapterPosition(
  bookId: string,
  chapterIdx: number,
  pos: LocalReadingPosition
): void {
  if (typeof localStorage === 'undefined' || !bookId) return;
  try {
    localStorage.setItem(positionStorageKey(bookId, chapterIdx), JSON.stringify(pos));
  } catch {
    // ignore quota / privacy errors
  }
}

export function markLocalPositionSynced(
  bookId: string,
  chapterIdx: number,
  serverUpdatedAt: string,
  expectedClientUpdatedAt?: number
): void {
  const curr = readLocalChapterPosition(bookId, chapterIdx);
  if (!curr) return;
  const unchanged =
    expectedClientUpdatedAt === undefined || curr.updatedAt === expectedClientUpdatedAt;
  writeLocalChapterPosition(bookId, chapterIdx, {
    ...curr,
    dirty: unchanged ? false : curr.dirty,
    lastServerUpdatedAt: serverUpdatedAt || curr.lastServerUpdatedAt,
  });
}

export function extractServerPosition(
  book: Pick<
    BookSummary,
    | 'current_chapter_idx'
    | 'current_paragraph_idx'
    | 'current_chapter_progress'
    | 'reading_progress_updated_at'
  > | null
): ServerReadingPosition | null {
  if (!book) return null;
  const pIdx =
    typeof book.current_paragraph_idx === 'number' &&
    Number.isInteger(book.current_paragraph_idx) &&
    book.current_paragraph_idx >= 0
      ? book.current_paragraph_idx
      : null;
  const progress = clamp01(Number(book.current_chapter_progress ?? 0));
  const updatedAtIso = String(book.reading_progress_updated_at || '').trim();
  if (!updatedAtIso && pIdx === null && progress <= 0) {
    return null;
  }
  return {
    chapterIdx: book.current_chapter_idx || 0,
    paragraphIdx: pIdx,
    progress,
    updatedAtIso,
  };
}

export function resolveBestPosition(
  localPos: LocalReadingPosition | null,
  serverPos: ServerReadingPosition | null,
  chapterIdx: number
): ReadingAnchor | null {
  const serverMatches = serverPos && serverPos.chapterIdx === chapterIdx ? serverPos : null;
  if (!localPos && !serverMatches) return null;
  if (!localPos && serverMatches) {
    return {
      chapterIdx,
      paragraphIdx: serverMatches.paragraphIdx,
      progress: clamp01(serverMatches.progress),
    };
  }
  if (localPos && !serverMatches) {
    return localPos;
  }

  // Both local and server positions exist for this chapter.
  const lp = localPos!;
  const sp = serverMatches!;
  const serverMs = sp.updatedAtIso ? Date.parse(sp.updatedAtIso) || 0 : 0;

  let serverAhead = false;
  if (sp.updatedAtIso) {
    if (lp.lastServerUpdatedAt) {
      serverAhead = sp.updatedAtIso > lp.lastServerUpdatedAt;
    } else if (lp.updatedAt === 0) {
      serverAhead = true;
    } else {
      serverAhead = serverMs > lp.updatedAt + 1500;
    }
  } else if (lp.updatedAt === 0 && (sp.progress > 0 || (sp.paragraphIdx !== null && sp.paragraphIdx > 0))) {
    serverAhead = true;
  }

  if (!lp.dirty) {
    if (serverAhead) {
      return {
        chapterIdx,
        paragraphIdx: sp.paragraphIdx,
        progress: clamp01(sp.progress),
      };
    }
    return lp;
  }

  // Local has unsynced edits: only yield if server was updated much later (e.g. another device)
  if (serverAhead && serverMs > 0 && lp.updatedAt > 0 && serverMs > lp.updatedAt + 60_000) {
    return {
      chapterIdx,
      paragraphIdx: sp.paragraphIdx,
      progress: clamp01(sp.progress),
    };
  }
  return lp;
}

export function computeRestoredPageIndex(params: {
  totalPages: number;
  anchor: ReadingAnchor | null;
  paragraphBounds?: { startPage: number; endPage: number } | null;
}): number {
  const { totalPages, anchor, paragraphBounds } = params;
  if (totalPages <= 1 || !anchor) return 0;
  const maxPage = totalPages - 1;

  // Priority 1: Exact page match when viewport & typography layout are unchanged
  if (
    typeof anchor.page === 'number' &&
    Number.isFinite(anchor.page) &&
    typeof anchor.totalPages === 'number' &&
    anchor.totalPages === totalPages
  ) {
    return clamp(Math.round(anchor.page), 0, maxPage);
  }

  // Priority 2: Layout-independent paragraph anchor (survives font-size, width, or cross-device changes)
  if (paragraphBounds) {
    const start = clamp(paragraphBounds.startPage, 0, maxPage);
    const end = clamp(paragraphBounds.endPage, start, maxPage);
    if (end > start && anchor.progress > 0) {
      const byProgress = Math.round(clamp01(anchor.progress) * maxPage);
      return clamp(byProgress, start, end);
    }
    return start;
  }

  // Priority 3: Proportional chapter progress
  if (anchor.progress > 0) {
    return clamp(Math.round(clamp01(anchor.progress) * maxPage), 0, maxPage);
  }

  // Priority 4: Legacy raw page index
  if (typeof anchor.page === 'number' && Number.isFinite(anchor.page) && anchor.page > 0) {
    return clamp(Math.round(anchor.page), 0, maxPage);
  }

  return 0;
}

export function computeBookProgressPct(
  currentChapterIdx: number,
  totalChapters: number,
  chapterProgress = 0
): number {
  if (totalChapters <= 0) return 0;
  const idx = Math.max(0, Math.min(currentChapterIdx, totalChapters - 1));
  const frac = clamp01(chapterProgress);
  return Math.min(100, Math.max(0, Math.round(((idx + frac) / totalChapters) * 100)));
}
