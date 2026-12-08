import { useEffect, useLayoutEffect, useMemo, useRef, useState, useCallback } from 'react';
import type { ChapterDetail, NoteItem } from '../types';
import {
  highlightKey,
  parseBlockquoteLines,
  renderTextWithSpans,
  resolveChapterHighlights,
  type PopularHighlight,
} from './HighlightText';
import { computeRestoredPageIndex, type ReadingAnchor } from '../utils/readingPosition';

interface ThemeTokens {
  bg: string;
  text: string;
  muted: string;
  border: string;
  title: string;
}

export interface PaginatedPositionReport {
  chapterIdx: number;
  paragraphIdx: number | null;
  progress: number; // 0..1 within chapter
  page: number;
  totalPages: number;
}

interface Props {
  bookId: string;
  chapter: ChapterDetail;
  totalChapters: number;
  paragraphs: string[];
  fontSize: number;
  theme: ThemeTokens;
  navNonce?: number;
  startAtLastPage?: boolean;
  initialPosition?: ReadingAnchor | null;
  jumpTarget?: { pIdx: number; nonce: number } | null;
  popularHighlights?: PopularHighlight[];
  onSelectPopularHighlight?: (item: PopularHighlight) => void;
  userNotes?: NoteItem[];
  onSelectUserNote?: (note: NoteItem) => void;
  onViewAiWhispers?: () => void;
  onAskAiChapter?: () => void;
  onPrevChapter: () => void;
  onNextChapter: () => void;
  onToggleChrome: () => void;
  onZoomImage: (src: string) => void;
  onProgressChange: (pct: number) => void;
  onPositionChange?: (pos: PaginatedPositionReport) => void;
  readerContainerRef: React.RefObject<HTMLDivElement | null>;
}

const COL_GAP = 32;

function parseImageAspect(src: string): { cleanSrc: string; width?: number; height?: number; ratio: number } {
  const [cleanSrc, hash = ''] = src.split('#');
  const params = new URLSearchParams(hash);
  const w = Number(params.get('w'));
  const h = Number(params.get('h'));
  if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) {
    return { cleanSrc, width: w, height: h, ratio: w / h };
  }
  // Safe default 4:3 placeholder for legacy books without #w=&h=
  return { cleanSrc, ratio: 4 / 3 };
}

function getParagraphBounds(
  content: HTMLDivElement,
  pIdx: number,
  step: number
): { startPage: number; endPage: number } | null {
  const target = content.querySelector(`[data-pidx="${pIdx}"]`) as HTMLElement | null;
  if (!target || step <= 0) return null;
  // getBoundingClientRect delta is exact across CSS multi-column layouts (offsetLeft is often 0!)
  const contentLeft = content.getBoundingClientRect().left;
  const rect = target.getBoundingClientRect();
  const startPage = Math.max(0, Math.floor((rect.left - contentLeft + 2) / step));
  const endPage = Math.max(startPage, Math.floor((rect.right - contentLeft - 2) / step));
  return { startPage, endPage };
}

function detectPageParagraphIdx(
  content: HTMLDivElement,
  page: number,
  step: number
): number | null {
  if (step <= 0) return null;
  const contentLeft = content.getBoundingClientRect().left;
  const nodes = content.querySelectorAll<HTMLElement>('[data-pidx]');
  let spanningMatch: number | null = null;
  let lastBefore: number | null = null;
  for (let i = 0; i < nodes.length; i++) {
    const el = nodes[i];
    const pIdx = Number(el.dataset.pidx);
    if (!Number.isInteger(pIdx)) continue;
    const rect = el.getBoundingClientRect();
    const startPage = Math.max(0, Math.floor((rect.left - contentLeft + 2) / step));
    const endPage = Math.max(startPage, Math.floor((rect.right - contentLeft - 2) / step));
    if (startPage === page) {
      return pIdx;
    }
    if (startPage < page) {
      lastBefore = pIdx;
      if (endPage >= page && spanningMatch === null) {
        spanningMatch = pIdx;
      }
    } else if (startPage > page) {
      break;
    }
  }
  if (spanningMatch !== null) return spanningMatch;
  if (lastBefore !== null) return lastBefore;
  return nodes.length > 0 ? 0 : null;
}

export function PaginatedReader({
  bookId,
  chapter,
  totalChapters,
  paragraphs,
  fontSize,
  theme,
  navNonce = 0,
  startAtLastPage = false,
  initialPosition = null,
  jumpTarget = null,
  popularHighlights = [],
  onSelectPopularHighlight,
  userNotes = [],
  onSelectUserNote,
  onViewAiWhispers,
  onAskAiChapter,
  onPrevChapter,
  onNextChapter,
  onToggleChrome: _onToggleChrome,
  onZoomImage,
  onProgressChange,
  onPositionChange,
  readerContainerRef,
}: Props) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);

  const chapterKey = `${bookId}:${chapter.idx}:${navNonce}`;

  const chapterHighlightMap = useMemo(
    () => resolveChapterHighlights(paragraphs, userNotes, popularHighlights, chapter.idx),
    [paragraphs, userNotes, popularHighlights, chapter.idx]
  );

  const inlineBadgeCount = useMemo(() => {
    let n = 0;
    for (const spans of chapterHighlightMap.values()) {
      for (const s of spans) {
        if (s.showBadge) n++;
      }
    }
    return n;
  }, [chapterHighlightMap]);

  const [dims, setDims] = useState({ w: 0, h: 0 });
  const [page, setPage] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [restoredKey, setRestoredKey] = useState('');
  const [dragX, setDragX] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const [skipTransition, setSkipTransition] = useState(true);
  const [flashPIdx, setFlashPIdx] = useState<number | null>(null);

  const restoredKeyRef = useRef<string>('');
  const lastHandledJumpNonceRef = useRef<number | null>(null);
  const currentAnchorRef = useRef<{
    paragraphIdx: number | null;
    progress: number;
    page: number;
    totalPages: number;
  }>({
    paragraphIdx: null,
    progress: 0,
    page: 0,
    totalPages: 1,
  });
  const prevLayoutRef = useRef<{
    fontSize: number;
    w: number;
    h: number;
    paraLen: number;
    badgeCount: number;
  }>({
    fontSize,
    w: 0,
    h: 0,
    paraLen: paragraphs.length,
    badgeCount: inlineBadgeCount,
  });

  const onProgressChangeRef = useRef(onProgressChange);
  onProgressChangeRef.current = onProgressChange;
  const onPositionChangeRef = useRef(onPositionChange);
  onPositionChangeRef.current = onPositionChange;

  const touchRef = useRef<{
    x: number;
    y: number;
    startTime: number;
    active: boolean;
    moved: boolean;
    abortedForSelection: boolean;
  }>({
    x: 0,
    y: 0,
    startTime: 0,
    active: false,
    moved: false,
    abortedForSelection: false,
  });
  const mouseDownRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const measureTimerRef = useRef<number | null>(null);
  const measureRafRef = useRef<number | null>(null);

  // Track viewport dimensions via ResizeObserver (layout effect avoids 1-frame page-1 flash)
  useLayoutEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const update = () => {
      const rect = el.getBoundingClientRect();
      const nextW = Math.floor(rect.width);
      const nextH = Math.floor(rect.height);
      if (nextW > 0 && nextH > 0) {
        setDims((prev) => (prev.w === nextW && prev.h === nextH ? prev : { w: nextW, h: nextH }));
      }
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Measure total pages whenever font size, viewport size, or images settle
  const measurePages = useCallback(
    (mode: 'clamp' | 'keep-anchor' | 'snap-end' = 'clamp') => {
      const content = contentRef.current;
      if (!content || dims.w <= 0) return;
      const win = window as unknown as { __paginatedMeasureCount?: number };
      win.__paginatedMeasureCount = (win.__paginatedMeasureCount || 0) + 1;
      const step = dims.w + COL_GAP;
      const count = Math.max(1, Math.round((content.scrollWidth + COL_GAP) / step));
      setTotalPages(count);
      setPage((prev) => {
        if (mode === 'snap-end') return count - 1;
        if (mode === 'keep-anchor' && restoredKeyRef.current === chapterKey) {
          const anchor = currentAnchorRef.current;
          const bounds =
            anchor.paragraphIdx !== null
              ? getParagraphBounds(content, anchor.paragraphIdx, step)
              : null;
          return computeRestoredPageIndex({
            totalPages: count,
            anchor: {
              chapterIdx: chapter.idx,
              paragraphIdx: anchor.paragraphIdx,
              progress: anchor.progress,
              page: anchor.page,
              totalPages: anchor.totalPages,
            },
            paragraphBounds: bounds,
          });
        }
        return Math.min(prev, count - 1);
      });
    },
    [dims.w, chapterKey, chapter.idx]
  );

  // Coalesce burst image onLoad events within a 100ms window + rAF into a single layout read
  const scheduleMeasurePages = useCallback(() => {
    if (measureTimerRef.current !== null) {
      window.clearTimeout(measureTimerRef.current);
    }
    measureTimerRef.current = window.setTimeout(() => {
      measureTimerRef.current = null;
      if (measureRafRef.current !== null) {
        cancelAnimationFrame(measureRafRef.current);
      }
      measureRafRef.current = requestAnimationFrame(() => {
        measureRafRef.current = null;
        measurePages('keep-anchor');
      });
    }, 100);
  }, [measurePages]);

  useEffect(() => {
    return () => {
      if (measureTimerRef.current !== null) window.clearTimeout(measureTimerRef.current);
      if (measureRafRef.current !== null) cancelAnimationFrame(measureRafRef.current);
    };
  }, []);

  // Restore saved page ONCE when entering a chapter and viewport dimensions are ready
  useLayoutEffect(() => {
    const content = contentRef.current;
    if (!content || dims.w <= 0 || dims.h <= 0) return;
    if (restoredKeyRef.current === chapterKey) return;

    setSkipTransition(true);
    const win = window as unknown as { __paginatedMeasureCount?: number };
    win.__paginatedMeasureCount = (win.__paginatedMeasureCount || 0) + 1;

    const step = dims.w + COL_GAP;
    const count = Math.max(1, Math.round((content.scrollWidth + COL_GAP) / step));

    let targetPage = 0;
    let flashedPIdx: number | null = null;

    if (jumpTarget !== null && jumpTarget.nonce !== lastHandledJumpNonceRef.current) {
      const bounds = getParagraphBounds(content, jumpTarget.pIdx, step);
      targetPage = bounds ? Math.min(bounds.startPage, count - 1) : 0;
      lastHandledJumpNonceRef.current = jumpTarget.nonce;
      flashedPIdx = jumpTarget.pIdx;
    } else if (startAtLastPage) {
      targetPage = count - 1;
    } else if (initialPosition && initialPosition.chapterIdx === chapter.idx) {
      const bounds =
        initialPosition.paragraphIdx !== null
          ? getParagraphBounds(content, initialPosition.paragraphIdx, step)
          : null;
      targetPage = computeRestoredPageIndex({
        totalPages: count,
        anchor: initialPosition,
        paragraphBounds: bounds,
      });
    }

    const detectedPIdx = detectPageParagraphIdx(content, targetPage, step);
    const progress = count <= 1 ? 0 : targetPage / (count - 1);
    currentAnchorRef.current = {
      paragraphIdx: detectedPIdx,
      progress,
      page: targetPage,
      totalPages: count,
    };
    prevLayoutRef.current = {
      fontSize,
      w: dims.w,
      h: dims.h,
      paraLen: paragraphs.length,
      badgeCount: inlineBadgeCount,
    };
    restoredKeyRef.current = chapterKey;

    setTotalPages(count);
    setPage(targetPage);
    setRestoredKey(chapterKey);
    if (flashedPIdx !== null) {
      setFlashPIdx(flashedPIdx);
    }
  }, [chapterKey, chapter.idx, dims.w, dims.h, fontSize, paragraphs.length, inlineBadgeCount, startAtLastPage, jumpTarget, initialPosition]);

  // Re-enable page slide transitions on the next animation frame after an instant restore
  useEffect(() => {
    if (!skipTransition || restoredKey !== chapterKey) return;
    const raf = requestAnimationFrame(() => setSkipTransition(false));
    return () => cancelAnimationFrame(raf);
  }, [skipTransition, restoredKey, chapterKey, page]);

  // Re-measure once if web fonts settle after initial layout
  useEffect(() => {
    let active = true;
    const fonts = typeof document !== 'undefined' ? document.fonts : undefined;
    if (fonts && fonts.status !== 'loaded') {
      void fonts.ready.then(() => {
        if (active && restoredKeyRef.current === chapterKey) {
          scheduleMeasurePages();
        }
      });
    }
    return () => {
      active = false;
    };
  }, [chapterKey, scheduleMeasurePages]);

  // Clear highlight flash timer cleanly
  useEffect(() => {
    if (flashPIdx === null) return;
    const timer = window.setTimeout(() => setFlashPIdx(null), 2600);
    return () => window.clearTimeout(timer);
  }, [flashPIdx]);

  // Re-measure & stay anchored to current paragraph when font size, viewport, content, or inline badges change AFTER restore
  useEffect(() => {
    if (restoredKeyRef.current !== chapterKey || dims.w <= 0 || dims.h <= 0) return;
    const prev = prevLayoutRef.current;
    const layoutChanged =
      prev.fontSize !== fontSize ||
      prev.w !== dims.w ||
      prev.h !== dims.h ||
      prev.paraLen !== paragraphs.length;
    const badgesChanged = prev.badgeCount !== inlineBadgeCount;
    if (!layoutChanged && !badgesChanged) {
      return;
    }
    prevLayoutRef.current = {
      fontSize,
      w: dims.w,
      h: dims.h,
      paraLen: paragraphs.length,
      badgeCount: inlineBadgeCount,
    };
    if (layoutChanged) {
      setSkipTransition(true);
      const id = requestAnimationFrame(() => measurePages('keep-anchor'));
      return () => cancelAnimationFrame(id);
    }
    scheduleMeasurePages();
  }, [chapterKey, fontSize, dims.w, dims.h, paragraphs.length, inlineBadgeCount, measurePages, scheduleMeasurePages]);

  // Jump to a specific paragraph within the already-restored chapter (search / note click)
  useLayoutEffect(() => {
    if (!jumpTarget || dims.w <= 0 || restoredKeyRef.current !== chapterKey) return;
    if (jumpTarget.nonce === lastHandledJumpNonceRef.current) return;
    const content = contentRef.current;
    if (!content) return;
    lastHandledJumpNonceRef.current = jumpTarget.nonce;
    const step = dims.w + COL_GAP;
    const count = Math.max(1, Math.round((content.scrollWidth + COL_GAP) / step));
    const bounds = getParagraphBounds(content, jumpTarget.pIdx, step);
    const targetPage = bounds ? Math.min(bounds.startPage, count - 1) : 0;
    const progress = count <= 1 ? 0 : targetPage / (count - 1);
    currentAnchorRef.current = {
      paragraphIdx: jumpTarget.pIdx,
      progress,
      page: targetPage,
      totalPages: count,
    };
    setTotalPages(count);
    setPage(targetPage);
    setFlashPIdx(jumpTarget.pIdx);
  }, [jumpTarget, chapterKey, dims.w]);

  // Persist current page & emit progress ONLY after this chapter's initial restore has committed
  useEffect(() => {
    if (restoredKey !== chapterKey) return;
    const content = contentRef.current;
    const count = Math.max(1, totalPages);
    const clampedPage = Math.min(Math.max(0, page), count - 1);
    const pct = count <= 1 ? 100 : Math.round(((clampedPage + 1) / count) * 100);
    onProgressChangeRef.current(pct);

    if (!content || dims.w <= 0) return;
    const step = dims.w + COL_GAP;
    const detectedPIdx = detectPageParagraphIdx(content, clampedPage, step);
    const progress = count <= 1 ? 0 : clampedPage / (count - 1);
    currentAnchorRef.current = {
      paragraphIdx: detectedPIdx,
      progress,
      page: clampedPage,
      totalPages: count,
    };
    onPositionChangeRef.current?.({
      chapterIdx: chapter.idx,
      paragraphIdx: detectedPIdx,
      progress,
      page: clampedPage,
      totalPages: count,
    });
  }, [restoredKey, chapterKey, chapter.idx, page, totalPages, dims.w]);

  const goNext = useCallback(() => {
    if (page < totalPages - 1) {
      setPage((p) => p + 1);
    } else if (chapter.idx < totalChapters - 1) {
      onNextChapter();
    }
  }, [page, totalPages, chapter.idx, totalChapters, onNextChapter]);

  const goPrev = useCallback(() => {
    if (page > 0) {
      setPage((p) => p - 1);
    } else if (chapter.idx > 0) {
      onPrevChapter();
    }
  }, [page, chapter.idx, onPrevChapter]);

  // Desktop keyboard arrows
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'ArrowRight' || e.key === 'PageDown') {
        e.preventDefault();
        goNext();
      } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
        e.preventDefault();
        goPrev();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [goNext, goPrev]);

  function handleTouchStart(e: React.TouchEvent) {
    if (e.touches.length !== 1) return;
    const sel = window.getSelection();
    const hasSelection = Boolean(sel && !sel.isCollapsed && sel.toString().trim().length > 0);
    touchRef.current = {
      x: e.touches[0].clientX,
      y: e.touches[0].clientY,
      startTime: Date.now(),
      active: !hasSelection,
      moved: false,
      abortedForSelection: hasSelection,
    };
  }

  function handleTouchMove(e: React.TouchEvent) {
    if (!touchRef.current.active || touchRef.current.abortedForSelection || e.touches.length !== 1) return;
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) {
      touchRef.current.active = false;
      touchRef.current.abortedForSelection = true;
      setIsDragging(false);
      setDragX(0);
      return;
    }
    const dx = e.touches[0].clientX - touchRef.current.x;
    const dy = e.touches[0].clientY - touchRef.current.y;
    // If finger held still > 260ms before moving, user is long-pressing to select text — yield completely!
    if (!touchRef.current.moved && Date.now() - touchRef.current.startTime > 260) {
      touchRef.current.active = false;
      touchRef.current.abortedForSelection = true;
      return;
    }
    if (!touchRef.current.moved && Math.abs(dx) > 14 && Math.abs(dx) > Math.abs(dy) * 1.35) {
      touchRef.current.moved = true;
      setIsDragging(true);
    }
    if (touchRef.current.moved) {
      setDragX(dx);
    }
  }

  function handleTouchEnd() {
    if (!touchRef.current.active) return;
    const wasMoved = touchRef.current.moved;
    const elapsed = Date.now() - touchRef.current.startTime;
    touchRef.current.active = false;
    setIsDragging(false);
    // Quick flick (>36px in <300ms) or deliberate drag (>52px) turns page
    if (wasMoved && !touchRef.current.abortedForSelection) {
      if (dragX < -52 || (dragX < -32 && elapsed < 280)) goNext();
      else if (dragX > 52 || (dragX > 32 && elapsed < 280)) goPrev();
    }
    setDragX(0);
  }

  function handleMouseDown(e: React.MouseEvent) {
    mouseDownRef.current = { x: e.clientX, y: e.clientY };
  }

  function handleTap() {
    // Click-on-sides page turning disabled to prevent accidental turns while reading/selecting text.
  }

  const step = dims.w + COL_GAP;
  const translateX = -(page * step) + dragX;

  return (
    <div
      ref={readerContainerRef}
      className={`h-full w-full flex flex-col overflow-hidden select-text ${theme.bg}`}
    >
      {/* Subtle WeRead Top Running Header */}
      <div className={`h-7 shrink-0 px-5 sm:px-10 flex items-center justify-between text-[11px] ${theme.muted}`}>
        <span className="truncate max-w-[75%]">{chapter.title}</span>
        <span className="tabular-nums shrink-0">
          第 {chapter.idx + 1}/{totalChapters} 章
        </span>
      </div>

      {/* Paginated Viewport */}
      <div
        ref={viewportRef}
        onMouseDown={handleMouseDown}
        onClick={handleTap}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        className="flex-1 min-h-0 w-full overflow-hidden relative cursor-pointer"
      >
        {dims.w > 0 && dims.h > 0 && (
          <div
            ref={contentRef}
            style={{
              width: `${dims.w}px`,
              height: `${dims.h}px`,
              columnWidth: `${dims.w}px`,
              columnGap: `${COL_GAP}px`,
              columnFill: 'auto',
              transform: `translate3d(${translateX}px, 0, 0)`,
              transition:
                isDragging || skipTransition || restoredKey !== chapterKey
                  ? 'none'
                  : 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1)',
              fontSize: `${fontSize}px`,
            }}
            className={`reader-prose ${theme.text} will-change-transform`}
          >
            {/* Chapter Title at top of Page 1 */}
            <div className="px-5 sm:px-10 lg:px-14 pt-2 pb-5">
              <h1 className={`text-xl sm:text-2xl font-semibold ${theme.title} leading-snug`}>
                {chapter.title}
              </h1>
            </div>

            {paragraphs.map((para, pIdx) => {
              const imgMatch = para.match(/^!\[([^\]]*)\]\(([^)]+)\)$/);
              if (imgMatch) {
                const [, alt, src] = imgMatch;
                const imgMeta = parseImageAspect(src);
                const maxBoxH = Math.max(180, Math.min(360, dims.h - 130));
                const maxBoxW = Math.max(160, dims.w - 40);
                // Compute deterministic placeholder box matching original aspect ratio (or 4:3 fallback)
                const boxW = Math.min(maxBoxW, Math.round(maxBoxH * imgMeta.ratio));
                const boxH = Math.min(maxBoxH, Math.round(boxW / imgMeta.ratio));
                return (
                  <figure
                    key={pIdx}
                    data-pidx={pIdx}
                    style={{ breakInside: 'avoid' }}
                    className="px-5 sm:px-10 lg:px-14 py-3 flex flex-col items-center"
                  >
                    <div
                      style={{ width: `${boxW}px`, height: `${boxH}px` }}
                      className="max-w-full rounded-xl border border-stone-200/60 shadow-xs bg-stone-100/70 overflow-hidden flex items-center justify-center"
                    >
                      <img
                        src={imgMeta.cleanSrc}
                        alt={alt || '插图'}
                        width={imgMeta.width}
                        height={imgMeta.height}
                        loading="lazy"
                        decoding="async"
                        onLoad={scheduleMeasurePages}
                        onClick={(e) => {
                          e.stopPropagation();
                          onZoomImage(imgMeta.cleanSrc);
                        }}
                        className="w-full h-full cursor-zoom-in object-contain bg-white/90"
                      />
                    </div>
                    {alt && alt !== '插图' && alt.length > 2 && !/^\d+$/.test(alt) && (
                      <figcaption className={`mt-1.5 text-xs ${theme.muted} text-center`}>
                        {alt}
                      </figcaption>
                    )}
                  </figure>
                );
              }
              if (/^\s*-{3,}\s*$/.test(para)) {
                return (
                  <div
                    key={pIdx}
                    data-pidx={pIdx}
                    aria-hidden="true"
                    className={`px-5 sm:px-10 lg:px-14 my-6 text-center tracking-[0.6em] text-sm select-none opacity-45 ${theme.muted}`}
                  >
                    ···
                  </div>
                );
              }
              if (/^>\s?/.test(para)) {
                const quoteLines = parseBlockquoteLines(para);
                return (
                  <blockquote
                    key={pIdx}
                    data-pidx={pIdx}
                    className={`mx-5 sm:mx-10 lg:mx-14 my-5 pl-4 py-1 border-l-2 border-amber-700/35 reader-serif space-y-2 opacity-90 transition-colors duration-500 ${
                      flashPIdx === pIdx ? 'bg-amber-300/35 rounded-r-lg pr-2' : ''
                    }`}
                  >
                    {quoteLines.map((line, li) => (
                      <p key={li} className="!mb-0 leading-relaxed">
                        {renderTextWithSpans(
                          line,
                          chapterHighlightMap.get(highlightKey(pIdx, li)),
                          onSelectPopularHighlight,
                          onSelectUserNote
                        )}
                      </p>
                    ))}
                  </blockquote>
                );
              }
              return (
                <p
                  key={pIdx}
                  data-pidx={pIdx}
                  className={`px-5 sm:px-10 lg:px-14 mb-4 transition-colors duration-500 ${
                    flashPIdx === pIdx ? 'bg-amber-300/35 rounded-lg py-1' : ''
                  }`}
                >
                  {renderTextWithSpans(
                    para,
                    chapterHighlightMap.get(highlightKey(pIdx)),
                    onSelectPopularHighlight,
                    onSelectUserNote
                  )}
                </p>
              );
            })}

            {/* Subtle Chapter-End AI Whisper Cue */}
            {(() => {
              const aiCount = userNotes.filter((n) => Boolean(n.ai_review && n.ai_review.trim())).length;
              if (aiCount > 0) {
                return (
                  <div
                    data-highlight="true"
                    className="mx-5 sm:mx-10 lg:mx-14 mt-6 mb-2 rounded-xl border border-indigo-200/70 bg-indigo-50/60 px-4 py-3 text-xs text-indigo-950 flex flex-wrap items-center justify-between gap-2 font-sans select-none"
                  >
                    <span className="leading-relaxed">
                      <span className="text-indigo-500 mr-1">✦</span>
                      AI 在本章的 <strong>{aiCount}</strong> 处想法下悄悄留了眉批
                    </span>
                    <div className="flex items-center gap-2 shrink-0">
                      {onViewAiWhispers && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onViewAiWhispers();
                          }}
                          className="px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-medium cursor-pointer"
                        >
                          去看看
                        </button>
                      )}
                      {onAskAiChapter && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onAskAiChapter();
                          }}
                          className="px-2.5 py-1 rounded-lg border border-indigo-200 bg-white hover:bg-indigo-50 text-indigo-900 text-[11px] font-medium cursor-pointer"
                        >
                          给 AI 看看整章
                        </button>
                      )}
                    </div>
                  </div>
                );
              }
              return null;
            })()}

            {/* End-of-chapter subtle cue */}
            <div className={`px-5 sm:px-10 lg:px-14 pt-6 pb-4 text-center text-xs ${theme.muted}`}>
              — 本章完 —
            </div>
          </div>
        )}
      </div>

      {/* Subtle Bottom Page Footer with Intentional Prev/Next Controls */}
      <div className={`h-8 shrink-0 px-5 sm:px-10 flex items-center justify-between text-[11px] ${theme.muted}`}>
        <button
          type="button"
          disabled={page <= 0 && chapter.idx <= 0}
          onClick={goPrev}
          className="hover:text-stone-800 disabled:opacity-30 transition cursor-pointer"
        >
          ← 上一页
        </button>
        <span className="tabular-nums shrink-0">
          {page + 1} / {totalPages} 页
        </span>
        <button
          type="button"
          disabled={page >= totalPages - 1 && chapter.idx >= totalChapters - 1}
          onClick={goNext}
          className="hover:text-stone-800 disabled:opacity-30 transition cursor-pointer"
        >
          下一页 →
        </button>
      </div>
    </div>
  );
}
