import { ScriptSegment } from "../types";

const CUE_PATTERN =
  /^(口播|提示|旁白|动作|画面|字幕|总结|开场|结尾|注意|备注|#[#\s]?|【.+】)[:：]?$/;

export function parseScriptToSegments(raw: string): ScriptSegment[] {
  const normalized = raw.replace(/\r\n/g, "\n").trim();
  if (!normalized) {
    return [];
  }

  // Split by one or more blank lines
  const blocks = normalized
    .split(/\n\s*\n+/)
    .map((block) => block.trim())
    .filter(Boolean);

  return blocks.map((text, idx) => {
    const firstLine = text.split("\n")[0].trim();
    const isShortLabel =
      text.length <= 24 &&
      !text.includes("\n") &&
      (CUE_PATTERN.test(firstLine) ||
        firstLine.endsWith("：") ||
        firstLine.endsWith(":"));

    return {
      id: idx,
      text,
      isCueLabel: isShortLabel,
    };
  });
}
