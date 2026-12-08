import { Fragment, type ReactNode } from 'react';
import type { NoteItem } from '../types';
import {
  buildNormalizedMap,
  highlightKey,
  parseBlockquoteLines,
  resolveChapterHighlights,
  type HighlightSpan,
  type PopularHighlight,
} from '../utils/highlightMatch';

export {
  buildNormalizedMap,
  highlightKey,
  parseBlockquoteLines,
  resolveChapterHighlights,
  type HighlightSpan,
  type PopularHighlight,
};

/**
 * Renders a text segment using pre-resolved, non-overlapping highlight spans:
 * - User's own highlights & thoughts (warm amber highlight + solid underline + thought pill)
 * - WeRead popular highlights (subtle dashed underline + reader count pill)
 */
export function renderTextWithSpans(
  text: string,
  spans: HighlightSpan[] | undefined,
  onSelectHighlight?: (item: PopularHighlight) => void,
  onSelectUserNote?: (note: NoteItem) => void
): ReactNode {
  if (!spans || spans.length === 0) return text;

  const nodes: ReactNode[] = [];
  let cursor = 0;

  for (let i = 0; i < spans.length; i++) {
    const span = spans[i];
    if (span.start < cursor || span.start >= text.length) continue;
    const end = Math.min(text.length, span.end);
    if (end <= span.start) continue;

    if (span.start > cursor) {
      nodes.push(<Fragment key={`t-${i}`}>{text.slice(cursor, span.start)}</Fragment>);
    }
    const hit = text.slice(span.start, end);

    if (span.kind === 'user') {
      const note = span.note;
      const hasThought = Boolean(note.thought && note.thought.trim().length > 0);
      const hasAiWhisper = Boolean(note.ai_review && note.ai_review.trim().length > 0);
      nodes.push(
        <Fragment key={`u-${note.id}-${i}`}>
          <span
            data-highlight="true"
            onClick={(e) => {
              e.stopPropagation();
              const sel = window.getSelection();
              if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) return;
              onSelectUserNote?.(note);
            }}
            title={
              hasThought
                ? `我的想法：${note.thought.slice(0, 60)}${hasAiWhisper ? '（AI 留了眉批）' : ''}`
                : hasAiWhisper
                  ? '我的划线（AI 留了眉批）'
                  : '我的划线，点击查看'
            }
            className="bg-amber-200/55 border-b-2 border-amber-500/80 hover:bg-amber-300/65 rounded-[2px] transition-colors cursor-pointer"
          >
            {hit}
          </span>
          {span.showBadge && (hasThought || hasAiWhisper) && (
            <button
              type="button"
              data-highlight="true"
              onClick={(e) => {
                e.stopPropagation();
                onSelectUserNote?.(note);
              }}
              title={
                hasAiWhisper
                  ? '查看我的想法与 AI 留下的眉批'
                  : `查看我的想法：${note.thought.slice(0, 60)}`
              }
              className={`inline-flex items-center gap-0.5 ml-1 px-1.5 py-0.5 align-middle rounded-full text-[10px] font-sans font-medium leading-none cursor-pointer select-none transition ${
                hasAiWhisper
                  ? 'bg-amber-600/90 hover:bg-amber-700 text-white ring-1 ring-indigo-300/80'
                  : 'bg-amber-600/85 hover:bg-amber-700 text-white'
              }`}
            >
              <span>{hasThought ? '想法' : '批注'}</span>
              {hasAiWhisper && <span className="text-indigo-200 text-[9px]">✦</span>}
            </button>
          )}
        </Fragment>
      );
    } else {
      const item = span.item;
      nodes.push(
        <Fragment key={`p-${item.bookmarkId || i}-${i}`}>
          <span
            data-highlight="true"
            onClick={(e) => {
              e.stopPropagation();
              const sel = window.getSelection();
              if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) return;
              onSelectHighlight?.(item);
            }}
            className="border-b-[1.5px] border-dashed border-amber-600/70 hover:bg-amber-200/30 transition-colors cursor-pointer"
          >
            {hit}
          </span>
          {span.showBadge && (
            <button
              type="button"
              data-highlight="true"
              onClick={(e) => {
                e.stopPropagation();
                onSelectHighlight?.(item);
              }}
              title={`${item.totalCount} 人划线，点击查看书友想法`}
              className="inline-flex items-center gap-0.5 ml-1 px-1.5 py-0.5 align-middle rounded-full bg-amber-100/90 hover:bg-amber-200/90 text-amber-900 text-[10px] font-sans font-medium leading-none cursor-pointer select-none"
            >
              {item.totalCount > 999
                ? `${(item.totalCount / 1000).toFixed(1)}k`
                : item.totalCount}
            </button>
          )}
        </Fragment>
      );
    }

    cursor = end;
  }

  if (cursor < text.length) {
    nodes.push(<Fragment key="t-end">{text.slice(cursor)}</Fragment>);
  }

  return nodes;
}

/**
 * Convenience single-paragraph wrapper retained for direct callers.
 * For full chapter rendering, prefer `resolveChapterHighlights` + `renderTextWithSpans`
 * so paragraph anchoring and cross-paragraph matching never leak into unrelated paragraphs.
 */
export function renderParagraphWithHighlights(
  text: string,
  highlights: PopularHighlight[],
  onSelectHighlight: (item: PopularHighlight) => void,
  userNotes: NoteItem[] = [],
  onSelectUserNote?: (note: NoteItem) => void
): ReactNode {
  if ((!highlights || highlights.length === 0) && (!userNotes || userNotes.length === 0)) {
    return text;
  }
  const resolved = resolveChapterHighlights([text], userNotes, highlights);
  return renderTextWithSpans(text, resolved.get(highlightKey(0)), onSelectHighlight, onSelectUserNote);
}
