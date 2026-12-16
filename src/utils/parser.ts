import { ScriptSegment, ScriptVersionOption } from "../types";

const CUE_PATTERN =
  /^(口播|提示|旁白|动作|画面|字幕|总结|开场|结尾|注意|备注)[:：]?$/;

const BRACKET_CHAPTER_RE = /^【([^】]+)】$/;
const MARKDOWN_HEADING_RE = /^#{1,6}\s+(.+)$/;
const YAML_FRONTMATTER_RE = /^---\s*\n[\s\S]*?\n---\s*(?:\n|$)/;
const WIKILINK_RE = /\[\[([^\]|]+?)(?:\|([^\]]+?))?\]\]/g;

function stripFrontmatter(raw: string): string {
  return raw.replace(/\r\n/g, "\n").replace(YAML_FRONTMATTER_RE, "");
}

function cleanObsidianSyntax(text: string): string {
  return text.replace(WIKILINK_RE, (_m, target: string, alias?: string) => {
    if (alias && alias.trim()) return alias.trim();
    const parts = target.split("/");
    return parts[parts.length - 1].trim();
  });
}

function shortenHeadingLabel(heading: string): string {
  return heading
    .replace(/（直接点右上角复制[^）]*）/g, "")
    .replace(/\(直接点右上角复制[^)]*\)/g, "")
    .trim();
}

/**
 * Extract one or more clean teleprompter versions from an Obsidian Markdown or plain text file:
 * - Strips leading YAML frontmatter (`--- ... ---`).
 * - If the document contains fenced ```text / ```txt / ```prompter blocks, extracts each block
 *   as a selectable script version labeled by its nearest preceding Markdown heading (automatically
 *   ignoring prep checklists and tables outside the code blocks).
 * - Otherwise cleans Obsidian `[[wikilinks]]` and returns the full document as a single version.
 */
export function extractScriptVersions(raw: string): ScriptVersionOption[] {
  const withoutFm = stripFrontmatter(raw);
  const lines = withoutFm.split("\n");

  const versions: ScriptVersionOption[] = [];
  let lastHeading = "";
  let inFence = false;
  let fenceLang = "";
  let fenceTicks = 3;
  let fenceLines: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!inFence) {
      const fenceStart = /^(`{3,})\s*([a-zA-Z0-9_-]*)\s*$/.exec(trimmed);
      if (fenceStart) {
        inFence = true;
        fenceTicks = fenceStart[1].length;
        fenceLang = fenceStart[2].toLowerCase();
        fenceLines = [];
        continue;
      }
      const hMatch = /^#{1,4}\s+(.+)$/.exec(trimmed);
      if (hMatch) {
        lastHeading = shortenHeadingLabel(hMatch[1]);
      }
    } else {
      const fenceEnd = new RegExp(`^\`{${fenceTicks},}\\s*$`);
      if (fenceEnd.test(trimmed)) {
        if (fenceLang === "text" || fenceLang === "txt" || fenceLang === "prompter") {
          const content = fenceLines.join("\n").trim();
          if (content) {
            const idx = versions.length + 1;
            versions.push({
              id: `ver-${idx}`,
              label: lastHeading || `版本 ${idx}`,
              content,
            });
          }
        }
        inFence = false;
        fenceLang = "";
        fenceLines = [];
      } else {
        fenceLines.push(line);
      }
    }
  }

  if (versions.length > 0) {
    return versions;
  }

  const cleaned = cleanObsidianSyntax(withoutFm).trim();
  return [
    {
      id: "full",
      label: "全文",
      content: cleaned,
    },
  ];
}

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
