import { ScriptSegment } from "../types";

const CUE_PATTERN =
  /^(口播|提示|旁白|动作|画面|字幕|总结|开场|结尾|注意|备注)[:：]?$/;

const BRACKET_CHAPTER_RE = /^【([^】]+)】$/;
const MARKDOWN_HEADING_RE = /^#{1,6}\s+(.+)$/;

function extractChapterTitle(line: string): string | null {
  const trimmed = line.trim();
  const bracketMatch = BRACKET_CHAPTER_RE.exec(trimmed);
  if (bracketMatch) {
    return bracketMatch[1].trim();
  }
  const mdMatch = MARKDOWN_HEADING_RE.exec(trimmed);
  if (mdMatch) {
    return mdMatch[1].trim();
  }
  return null;
}

export function parseScriptToSegments(raw: string): ScriptSegment[] {
  const normalized = raw.replace(/\r\n/g, "\n").trim();
  if (!normalized) {
    return [];
  }

  // Split by one or more blank lines
  const rawBlocks = normalized
    .split(/\n\s*\n+/)
    .map((block) => block.trim())
    .filter(Boolean);

  // Also separate standalone chapter heading lines (e.g. `【...】` or `# ...`)
  // even when written immediately above a paragraph without a blank line.
  const segments: ScriptSegment[] = [];
  let nextId = 0;

  const pushBodyBlock = (lines: string[]) => {
    const text = lines.join("\n").trim();
    if (!text) return;
    const firstLine = text.split("\n")[0].trim();
    const isShortLabel =
      text.length <= 24 &&
      !text.includes("\n") &&
      (CUE_PATTERN.test(firstLine) ||
        firstLine.endsWith("：") ||
        firstLine.endsWith(":"));

    segments.push({
      id: nextId++,
      text,
      isCueLabel: isShortLabel,
      isChapter: false,
    });
  };

  for (const block of rawBlocks) {
    const lines = block.split("\n");
    let bodyBuffer: string[] = [];

    for (const line of lines) {
      const chapterTitle = extractChapterTitle(line);
      if (chapterTitle) {
        if (bodyBuffer.length > 0) {
          pushBodyBlock(bodyBuffer);
          bodyBuffer = [];
        }
        segments.push({
          id: nextId++,
          text: line.trim(),
          isCueLabel: false,
          isChapter: true,
          chapterTitle,
        });
      } else {
        bodyBuffer.push(line);
      }
    }

    if (bodyBuffer.length > 0) {
      pushBodyBlock(bodyBuffer);
    }
  }

  return segments;
}
