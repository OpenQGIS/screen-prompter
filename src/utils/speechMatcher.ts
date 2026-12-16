import { ScriptSegment } from "../types";

export interface ScriptCharToken {
  char: string;
  segmentIndex: number;
  charEnd: number;
}

const MATCHABLE_RE = /[\p{L}\p{N}]/u;

export function normalizeText(text: string): string {
  let out = "";
  for (const ch of text) {
    if (MATCHABLE_RE.test(ch)) {
      out += ch.toLowerCase();
    }
  }
  return out;
}

/**
 * Flatten all non-skipped script segments into a sequence of matchable characters,
 * preserving exact (segmentIndex, charEnd) positions for word-by-word highlighting.
 */
export function buildScriptTokens(
  segments: ScriptSegment[],
  skippedIds?: Set<number>
): ScriptCharToken[] {
  const tokens: ScriptCharToken[] = [];
  for (let segIdx = 0; segIdx < segments.length; segIdx++) {
    const seg = segments[segIdx];
    if (seg.isChapter || skippedIds?.has(seg.id)) {
      continue;
    }
    const text = seg.text;
    let i = 0;
    while (i < text.length) {
      const cp = text.codePointAt(i)!;
      const ch = String.fromCodePoint(cp);
      const nextI = i + ch.length;
      if (MATCHABLE_RE.test(ch)) {
        tokens.push({
          char: ch.toLowerCase(),
          segmentIndex: segIdx,
          charEnd: nextI,
        });
      }
      i = nextI;
    }
  }
  return tokens;
}

/**
 * Return the first token index belonging to `segmentIndex` (or the next non-skipped segment).
 */
export function getSegmentStartToken(
  tokens: ScriptCharToken[],
  segmentIndex: number
): number {
  const idx = tokens.findIndex((t) => t.segmentIndex >= segmentIndex);
  return idx === -1 ? tokens.length : idx;
}

/**
 * Find exact substring match of `needle` inside `tokens[start..end)`.
 * Returns token index right after the match, or -1 if not found.
 */
function findExactInRange(
  tokens: ScriptCharToken[],
  start: number,
  end: number,
  needle: string
): number {
  const n = needle.length;
  if (n === 0 || end - start < n) return -1;
  for (let pos = start; pos <= end - n; pos++) {
    let ok = true;
    for (let k = 0; k < n; k++) {
      if (tokens[pos + k].char !== needle[k]) {
        ok = false;
        break;
      }
    }
    if (ok) return pos + n;
  }
  return -1;
}

/**
 * Compute fuzzy ordered-subsequence match inside `tokens[rangeStart..rangeEnd)`.
 */
function findFuzzyInRange(
  tokens: ScriptCharToken[],
  rangeStart: number,
  rangeEnd: number,
  probe: string,
  minRatio: number,
  minMatched: number
): number {
  const probeLen = probe.length;
  let bestEnd = -1;
  let bestScore = 0;
  const span = Math.max(1, rangeEnd - rangeStart);

  for (let end = rangeStart + minMatched; end <= rangeEnd; end++) {
    const start = Math.max(rangeStart, end - probeLen - 2);
    if (end - start < minMatched) continue;

    let p = 0;
    let matched = 0;
    for (let w = start; w < end && p < probeLen; w++) {
      const ch = tokens[w].char;
      for (let k = p; k < Math.min(probeLen, p + 3); k++) {
        if (probe[k] === ch) {
          matched++;
          p = k + 1;
          break;
        }
      }
    }

    const ratio = matched / probeLen;
    const lastCharBonus =
      tokens[end - 1].char === probe[probeLen - 1] ? 0.14 : 0;
    const distancePenalty = ((end - rangeStart) / span) * 0.12;
    const score = ratio + lastCharBonus - distancePenalty;

    if (ratio >= minRatio && matched >= minMatched && score > bestScore) {
      bestScore = score;
      bestEnd = end;
    }
  }
  return bestEnd;
}

/**
 * Forward-only fuzzy speech matcher with automatic cross-segment skip-ahead:
 * 1. Matches tightly near the current reading cursor (low latency, word-by-word).
 * 2. If the speaker skips the current paragraph and starts reading one of the next
 *    1–3 upcoming segments, locks onto that upcoming segment with a stricter threshold.
 */
export function matchSpeechCursor(
  tokens: ScriptCharToken[],
  currentTokenIndex: number,
  transcript: string
): number {
  if (tokens.length === 0 || currentTokenIndex >= tokens.length) {
    return currentTokenIndex;
  }

  const spoken = normalizeText(transcript);
  if (spoken.length < 2) {
    return currentTokenIndex;
  }

  const tailLen = Math.min(spoken.length, 14);
  const tail = spoken.slice(spoken.length - tailLen);

  // 1) Normal local forward tracking near current cursor
  const lookahead = 46;
  const maxPos = Math.min(tokens.length, currentTokenIndex + lookahead);

  for (const n of [4, 3, 2]) {
    if (tail.length < n) continue;
    const needle = tail.slice(tail.length - n);
    const localMax = n === 2 ? Math.min(maxPos, currentTokenIndex + 12) : maxPos;
    const hit = findExactInRange(tokens, currentTokenIndex, localMax, needle);
    if (hit !== -1) {
      return hit;
    }
  }

  if (tail.length >= 4) {
    const probe = tail.slice(tail.length - Math.min(tail.length, 10));
    const fuzzyHit = findFuzzyInRange(
      tokens,
      currentTokenIndex,
      maxPos,
      probe,
      0.55,
      3
    );
    if (fuzzyHit !== -1) {
      return fuzzyHit;
    }
  }

  // 2) Smart skip-ahead: if user skipped the current paragraph and started reading
  //    the beginning of one of the next 1..3 upcoming segments, jump right there!
  if (tail.length >= 5) {
    const currentSeg = tokens[currentTokenIndex].segmentIndex;
    const upcomingStarts: number[] = [];
    let lastSeenSeg = currentSeg;

    for (let i = currentTokenIndex + 1; i < tokens.length; i++) {
      const seg = tokens[i].segmentIndex;
      if (seg !== lastSeenSeg) {
        upcomingStarts.push(i);
        lastSeenSeg = seg;
        if (upcomingStarts.length >= 3) break;
      }
    }

    const skipNeedle5 = tail.slice(tail.length - 5);
    const skipProbe = tail.slice(tail.length - Math.min(tail.length, 10));

    for (const segStart of upcomingStarts) {
      const segEnd = Math.min(tokens.length, segStart + 32);

      // High-confidence exact 5-char match in upcoming segment opening
      const exactSkip = findExactInRange(tokens, segStart, segEnd, skipNeedle5);
      if (exactSkip !== -1) {
        return exactSkip;
      }

      // High-confidence fuzzy match (>= 72% across >= 5 chars)
      if (skipProbe.length >= 6) {
        const fuzzySkip = findFuzzyInRange(
          tokens,
          segStart,
          segEnd,
          skipProbe,
          0.72,
          5
        );
        if (fuzzySkip !== -1) {
          return fuzzySkip;
        }
      }
    }
  }

  return currentTokenIndex;
}
