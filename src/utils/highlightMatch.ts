import type { NoteItem } from '../types';

export interface PopularHighlight {
  bookmarkId: string;
  chapterUid: number;
  chapterTitle: string;
  range: string;
  markText: string;
  totalCount: number;
}

export type HighlightSpan =
  | { kind: 'user'; start: number; end: number; note: NoteItem; showBadge: boolean }
  | { kind: 'popular'; start: number; end: number; item: PopularHighlight; showBadge: boolean };

interface TextUnit {
  key: string;
  pIdx: number;
  lineIdx: number;
  text: string;
  normMap?: { norm: string; origIdx: number[] };
}

interface SegmentMatch {
  start: number;
  end: number;
  tier: 1 | 2 | 3; // 1 = exact, 2 = full normalized, 3 = long-quote prefix/edition-tolerant
}

interface PlacedSegment {
  unitIdx: number;
  start: number;
  end: number;
  tier: 1 | 2 | 3;
}

const IMAGE_PARA_RE = /^!\[([^\]]*)\]\(([^)]+)\)$/;
const DIVIDER_PARA_RE = /^\s*-{3,}\s*$/;
const BLOCKQUOTE_PARA_RE = /^>\s?/;

export function highlightKey(pIdx: number, lineIdx = 0): string {
  return `${pIdx}:${lineIdx}`;
}

export function parseBlockquoteLines(para: string): string[] {
  return para
    .split('\n')
    .map((line) => line.replace(/^>\s?/, '').trim())
    .filter(Boolean);
}

/**
 * Strip whitespace and punctuation while keeping a mapping from each normalized
 * character back to its original index in `raw`, so minor edition punctuation
 * differences never break inline highlight matching.
 */
export function buildNormalizedMap(raw: string): { norm: string; origIdx: number[] } {
  let norm = '';
  const origIdx: number[] = [];
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (/[\s\p{P}]/u.test(ch)) continue;
    norm += ch.toLowerCase();
    origIdx.push(i);
  }
  return { norm, origIdx };
}

function getUnitNormMap(unit: TextUnit): { norm: string; origIdx: number[] } {
  if (!unit.normMap) {
    unit.normMap = buildNormalizedMap(unit.text);
  }
  return unit.normMap;
}

function buildTextUnits(paragraphs: string[]): TextUnit[] {
  const units: TextUnit[] = [];
  for (let pIdx = 0; pIdx < paragraphs.length; pIdx++) {
    const para = paragraphs[pIdx];
    if (!para || IMAGE_PARA_RE.test(para) || DIVIDER_PARA_RE.test(para)) continue;
    if (BLOCKQUOTE_PARA_RE.test(para)) {
      const lines = parseBlockquoteLines(para);
      for (let li = 0; li < lines.length; li++) {
        units.push({
          key: highlightKey(pIdx, li),
          pIdx,
          lineIdx: li,
          text: lines[li],
        });
      }
    } else {
      units.push({
        key: highlightKey(pIdx, 0),
        pIdx,
        lineIdx: 0,
        text: para,
      });
    }
  }
  return units;
}

function extractMatchableQuote(rawQuote: string): string {
  let q = (rawQuote || '').trim();
  const replyMetaIdx = q.search(/\n+【(?:回应书友|同句其他书友想法)/);
  if (replyMetaIdx !== -1) {
    q = q.slice(0, replyMetaIdx).trim();
  }
  return q;
}

function splitQuoteLines(quote: string): string[] {
  return quote
    .split(/\n+/)
    .map((line) => line.replace(/^>\s?/, '').trim())
    .filter((line) => line.length > 0);
}

function normalizeText(raw: string): string {
  return raw.replace(/[\s\p{P}]/gu, '').toLowerCase();
}

function matchSegmentInUnit(
  unit: TextUnit,
  segmentRaw: string,
  options: {
    allowShortNormalized: boolean;
    minLength: number;
    preferSuffix?: boolean;
  }
): SegmentMatch | null {
  const target = segmentRaw.trim();
  if (target.length < options.minLength) return null;

  // Tier 1: Exact substring match
  const exactIdx = options.preferSuffix
    ? unit.text.lastIndexOf(target)
    : unit.text.indexOf(target);
  if (exactIdx !== -1) {
    return { start: exactIdx, end: exactIdx + target.length, tier: 1 };
  }

  // Tier 2: Punctuation/whitespace-tolerant full normalized match
  const targetNorm = normalizeText(target);
  if (targetNorm.length < 2) return null;
  const normMap = getUnitNormMap(unit);

  // Guard: short punctuation-heavy quotes like "——张德华" (norm = "张德华")
  // must NOT fuzzily match inside unrelated long paragraphs.
  const canTryFullNorm =
    targetNorm.length >= 6 ||
    normMap.norm === targetNorm ||
    (options.allowShortNormalized && targetNorm.length >= 2);

  if (canTryFullNorm) {
    const normPos = options.preferSuffix
      ? normMap.norm.lastIndexOf(targetNorm)
      : normMap.norm.indexOf(targetNorm);
    if (normPos !== -1) {
      const startOrig = normMap.origIdx[normPos];
      const endOrig = normMap.origIdx[normPos + targetNorm.length - 1] + 1;
      return { start: startOrig, end: endOrig, tier: 2 };
    }
  }

  // Tier 3: Long-quote prefix fallback for minor mid-sentence edition diffs or split paragraphs
  if (targetNorm.length >= 20) {
    const anchor = targetNorm.slice(0, 20);
    const normPos = options.preferSuffix
      ? normMap.norm.lastIndexOf(anchor)
      : normMap.norm.indexOf(anchor);
    if (normPos !== -1) {
      const tail = targetNorm.slice(-8);
      const expectedEnd = normPos + targetNorm.length;
      const tailSearchStart = Math.max(normPos + 12, expectedEnd - 24);
      const tailSearchEnd = Math.min(normMap.norm.length, expectedEnd + 24);
      const tailRelPos = normMap.norm.slice(tailSearchStart, tailSearchEnd).indexOf(tail);

      if (tailRelPos !== -1) {
        const endNormIdx = tailSearchStart + tailRelPos + tail.length - 1;
        return {
          start: normMap.origIdx[normPos],
          end: normMap.origIdx[endNormIdx] + 1,
          tier: 3,
        };
      }

      // Paragraph may have been split in this edition right after the matching prefix
      const remUnitLen = normMap.norm.length - normPos;
      if (remUnitLen >= 20 && remUnitLen < targetNorm.length) {
        const extra = remUnitLen - 20;
        let matches = 0;
        for (let k = 0; k < extra; k++) {
          if (normMap.norm[normPos + 20 + k] === targetNorm[20 + k]) matches++;
        }
        if (extra === 0 || matches / extra >= 0.7) {
          return {
            start: normMap.origIdx[normPos],
            end: normMap.origIdx[normMap.origIdx.length - 1] + 1,
            tier: 3,
          };
        }
      }
    }
  }

  return null;
}

function findBestSingleUnitMatch(
  units: TextUnit[],
  candidateIndices: number[],
  target: string,
  options: { allowShortNormalized: boolean; minLength: number }
): PlacedSegment | null {
  let best: PlacedSegment | null = null;
  for (const unitIdx of candidateIndices) {
    const m = matchSegmentInUnit(units[unitIdx], target, options);
    if (!m) continue;
    if (!best || m.tier < best.tier) {
      best = { unitIdx, start: m.start, end: m.end, tier: m.tier };
      if (best.tier === 1) break;
    }
  }
  return best;
}

function matchContiguousForward(
  units: TextUnit[],
  startUnitIdx: number,
  lines: string[],
  allowShortNormFirst: boolean
): PlacedSegment[] {
  const placed: PlacedSegment[] = [];
  for (let i = 0; i < lines.length; i++) {
    const uIdx = startUnitIdx + i;
    if (uIdx >= units.length) break;
    const isFirst = i === 0;
    const m = matchSegmentInUnit(units[uIdx], lines[i], {
      allowShortNormalized: isFirst ? allowShortNormFirst : true,
      minLength: 1,
      preferSuffix: isFirst && lines.length > 1,
    });
    if (!m) break;
    placed.push({ unitIdx: uIdx, start: m.start, end: m.end, tier: m.tier });
  }
  return placed;
}

function matchContiguousBackward(
  units: TextUnit[],
  endUnitIdx: number,
  lines: string[],
  allowShortNormLast: boolean
): PlacedSegment[] {
  const revPlaced: PlacedSegment[] = [];
  for (let offset = 0; offset < lines.length; offset++) {
    const lineIdx = lines.length - 1 - offset;
    const uIdx = endUnitIdx - offset;
    if (uIdx < 0) break;
    const isLast = offset === 0;
    const isFirst = lineIdx === 0;
    const m = matchSegmentInUnit(units[uIdx], lines[lineIdx], {
      allowShortNormalized: isLast ? allowShortNormLast : true,
      minLength: 1,
      preferSuffix: isFirst && lines.length > 1,
    });
    if (!m) break;
    revPlaced.push({ unitIdx: uIdx, start: m.start, end: m.end, tier: m.tier });
  }
  return revPlaced.reverse();
}

function scorePlacement(segments: PlacedSegment[]): { count: number; exactCount: number; chars: number } {
  let exactCount = 0;
  let chars = 0;
  for (const s of segments) {
    if (s.tier === 1) exactCount++;
    chars += s.end - s.start;
  }
  return { count: segments.length, exactCount, chars };
}

function isBetterPlacement(a: PlacedSegment[], b: PlacedSegment[]): boolean {
  if (a.length === 0) return false;
  if (b.length === 0) return true;
  const sa = scorePlacement(a);
  const sb = scorePlacement(b);
  if (sa.count !== sb.count) return sa.count > sb.count;
  if (sa.exactCount !== sb.exactCount) return sa.exactCount > sb.exactCount;
  return sa.chars > sb.chars;
}

function locateQuoteInUnits(
  units: TextUnit[],
  rawQuote: string,
  paragraphIdx: number | null | undefined,
  minSingleLen: number
): PlacedSegment[] {
  const quote = extractMatchableQuote(rawQuote);
  if (quote.length < minSingleLen) return [];

  const allIndices = units.map((_, i) => i);
  const anchoredIndices =
    typeof paragraphIdx === 'number' && Number.isInteger(paragraphIdx) && paragraphIdx >= 0
      ? units.reduce<number[]>((acc, u, idx) => {
          if (u.pIdx === paragraphIdx) acc.push(idx);
          return acc;
        }, [])
      : [];

  const lines = splitQuoteLines(quote);
  if (lines.length === 0) return [];

  // Branch A: Single-line quote
  if (lines.length === 1) {
    const single = lines[0];
    if (anchoredIndices.length > 0) {
      const hit = findBestSingleUnitMatch(units, anchoredIndices, single, {
        allowShortNormalized: true,
        minLength: minSingleLen,
      });
      if (hit) return [hit];
    }
    const fallbackHit = findBestSingleUnitMatch(units, allIndices, single, {
      allowShortNormalized: false,
      minLength: minSingleLen,
    });
    return fallbackHit ? [fallbackHit] : [];
  }

  // Branch B: Multi-line quote
  // 1. Direct single-unit match first (handles single-\n poems/dialogue inside one paragraph)
  if (anchoredIndices.length > 0) {
    const exactInAnchor = findBestSingleUnitMatch(units, anchoredIndices, quote, {
      allowShortNormalized: false,
      minLength: minSingleLen,
    });
    if (exactInAnchor && exactInAnchor.tier === 1) {
      return [exactInAnchor];
    }
  } else {
    const exactInChapter = findBestSingleUnitMatch(units, allIndices, quote, {
      allowShortNormalized: false,
      minLength: minSingleLen,
    });
    if (exactInChapter && exactInChapter.tier === 1) {
      return [exactInChapter];
    }
  }

  // 2. Anchored contiguous matching around paragraphIdx (forward and backward for legacy reverse drags)
  if (anchoredIndices.length > 0) {
    let bestAnchored: PlacedSegment[] = [];
    for (const uIdx of anchoredIndices) {
      const fwd = matchContiguousForward(units, uIdx, lines, true);
      if (isBetterPlacement(fwd, bestAnchored)) bestAnchored = fwd;

      const bwd = matchContiguousBackward(units, uIdx, lines, true);
      if (isBetterPlacement(bwd, bestAnchored)) bestAnchored = bwd;
    }
    if (bestAnchored.length >= 2) {
      return bestAnchored;
    }

    // Check merged-paragraph match inside the anchored paragraph
    const mergedAnchor = findBestSingleUnitMatch(units, anchoredIndices, quote, {
      allowShortNormalized: true,
      minLength: minSingleLen,
    });
    if (mergedAnchor) return [mergedAnchor];

    // If only line 0 matched in the anchored paragraph (e.g. trailing non-body text), stay anchored
    if (bestAnchored.length === 1) {
      return bestAnchored;
    }
  }

  // 3. Chapter-wide contiguous multi-line search (for unscoped / WeRead highlights or fallback)
  let bestContiguous: PlacedSegment[] = [];
  for (let startU = 0; startU < units.length; startU++) {
    const candidate = matchContiguousForward(units, startU, lines, false);
    if (candidate.length >= 2 && isBetterPlacement(candidate, bestContiguous)) {
      bestContiguous = candidate;
      if (candidate.length === lines.length && candidate.every((s) => s.tier === 1)) {
        break;
      }
    }
  }
  if (bestContiguous.length >= 2) {
    return bestContiguous;
  }

  // 4. If lines[0] was missing/altered across editions, try contiguous suffixes starting at lines[offset]
  for (let offset = 1; offset < lines.length; offset++) {
    const subLines = lines.slice(offset);
    if (subLines.length < 2) break;
    for (let startU = 0; startU < units.length; startU++) {
      const candidate = matchContiguousForward(units, startU, subLines, false);
      if (candidate.length >= 2 && isBetterPlacement(candidate, bestContiguous)) {
        bestContiguous = candidate;
      }
    }
    if (bestContiguous.length >= 2) {
      return bestContiguous;
    }
  }

  // 5. Merged paragraph in local edition (WeRead split into 2 lines, local EPUB kept 1 paragraph)
  if (normalizeText(quote).length >= 6) {
    const mergedChapter = findBestSingleUnitMatch(units, allIndices, quote, {
      allowShortNormalized: false,
      minLength: minSingleLen,
    });
    if (mergedChapter) return [mergedChapter];
  }

  // 6. Final fallback: only match a single constituent line if it is distinctive enough (>= 8 norm chars)
  // so short lines like "——张德华" can NEVER leak across the chapter.
  for (const line of lines) {
    if (normalizeText(line).length < 8) continue;
    const hit = findBestSingleUnitMatch(units, allIndices, line, {
      allowShortNormalized: false,
      minLength: 4,
    });
    if (hit) return [hit];
  }

  return [];
}

/**
 * Resolve all user notes and popular highlights for a chapter at once,
 * ensuring each highlight maps to its exact paragraph(s) without leaking
 * across repeated names/phrases in other paragraphs.
 */
export function resolveChapterHighlights(
  paragraphs: string[],
  userNotes: NoteItem[] = [],
  popularHighlights: PopularHighlight[] = [],
  chapterIdx?: number
): Map<string, HighlightSpan[]> {
  const spansByKey = new Map<string, HighlightSpan[]>();
  if ((!userNotes || userNotes.length === 0) && (!popularHighlights || popularHighlights.length === 0)) {
    return spansByKey;
  }

  const units = buildTextUnits(paragraphs);
  if (units.length === 0) return spansByKey;

  const overlapsInUnit = (key: string, start: number, end: number): boolean => {
    const list = spansByKey.get(key);
    if (!list) return false;
    return list.some((s) => start < s.end && end > s.start);
  };

  const pushSpan = (key: string, span: HighlightSpan) => {
    let list = spansByKey.get(key);
    if (!list) {
      list = [];
      spansByKey.set(key, list);
    }
    list.push(span);
  };

  // 1. User's own highlights take priority so they are always clearly visible
  for (const note of userNotes || []) {
    if (!note.quote) continue;
    if (chapterIdx !== undefined && note.chapter_idx !== chapterIdx) continue;
    const hasParagraphAnchor =
      typeof note.paragraph_idx === 'number' && Number.isInteger(note.paragraph_idx) && note.paragraph_idx >= 0;
    const minLen = hasParagraphAnchor ? 2 : 3;
    const placed = locateQuoteInUnits(units, note.quote, note.paragraph_idx, minLen);
    const added: HighlightSpan[] = [];
    for (const seg of placed) {
      const key = units[seg.unitIdx].key;
      if (overlapsInUnit(key, seg.start, seg.end)) continue;
      const span: HighlightSpan = {
        kind: 'user',
        start: seg.start,
        end: seg.end,
        note,
        showBadge: false,
      };
      pushSpan(key, span);
      added.push(span);
    }
    if (added.length > 0) {
      added[added.length - 1].showBadge = true;
    }
  }

  // 2. Popular highlights in any remaining non-overlapping ranges
  for (const item of popularHighlights || []) {
    if (!item.markText || item.markText.trim().length < 4) continue;
    const placed = locateQuoteInUnits(units, item.markText, null, 4);
    const added: HighlightSpan[] = [];
    for (const seg of placed) {
      const key = units[seg.unitIdx].key;
      if (overlapsInUnit(key, seg.start, seg.end)) continue;
      const span: HighlightSpan = {
        kind: 'popular',
        start: seg.start,
        end: seg.end,
        item,
        showBadge: false,
      };
      pushSpan(key, span);
      added.push(span);
    }
    if (added.length > 0) {
      added[added.length - 1].showBadge = true;
    }
  }

  for (const list of spansByKey.values()) {
    list.sort((a, b) => a.start - b.start);
  }

  return spansByKey;
}
