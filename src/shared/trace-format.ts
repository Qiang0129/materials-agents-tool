const PRIORITY_ARG_KEYS = [
  "templateName",
  "keyword",
  "datasetName",
  "name",
  "query",
  "title",
  "fileName",
  "templateId",
  "datasetId",
  "directoryId",
  "path",
  "id"
] as const;

const MAX_ARG_PREVIEW_CHARS = 36;

function truncateChars(value: string, maxChars: number): string {
  const chars = Array.from(value);
  if (chars.length <= maxChars) return value;
  return `${chars.slice(0, maxChars).join("")}…`;
}

function normalizeScalarPreview(value: unknown): string | null {
  if (typeof value === "string") {
    const cleaned = value.replace(/\s+/g, " ").trim();
    return cleaned ? truncateChars(cleaned, MAX_ARG_PREVIEW_CHARS) : null;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  return null;
}

function extractToolArgPreview(rawArgs: string): string | null {
  const trimmed = rawArgs.trim();
  if (!trimmed || trimmed === "{}") return null;

  if (trimmed.startsWith("{")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const record = parsed as Record<string, unknown>;
        for (const key of PRIORITY_ARG_KEYS) {
          const hit = normalizeScalarPreview(record[key]);
          if (hit) return hit;
        }
        for (const val of Object.values(record)) {
          if (typeof val === "string") {
            const hit = normalizeScalarPreview(val);
            if (hit) return hit;
          }
        }
        return null;
      }
    } catch {
      // Fallback for backend-truncated JSON argument previews.
      for (const key of PRIORITY_ARG_KEYS) {
        const strMatch = new RegExp(`"${key}"\\s*:\\s*"([^"\\\\]*(?:\\\\.[^"\\\\]*)*)"`).exec(trimmed);
        if (strMatch?.[1]) {
          const unescaped = strMatch[1].replace(/\\(["\\/])/g, "$1");
          const hit = normalizeScalarPreview(unescaped);
          if (hit) return hit;
        }
        const numMatch = new RegExp(`"${key}"\\s*:\\s*(-?\\d+(?:\\.\\d+)?)`).exec(trimmed);
        if (numMatch?.[1]) {
          return numMatch[1];
        }
      }
      return null;
    }
  }

  return null;
}

/**
 * Produces a compact single-line preview for the collapsed nested agent trace drawer.
 * Keeps expanded timeline items untouched so full agent prefixes and JSON arguments stay inspectable.
 */
export function formatTracePreviewLine(raw: string): string {
  const normalized = raw.replace(/\s+/g, " ").trim();
  if (!normalized) return "";

  const withoutPrefix = normalized.replace(/^(?:\[[^\]\r\n]{1,40}\]\s*)+/, "").trim();
  const body = withoutPrefix || normalized;

  const toolMatch = /^调用工具\s+([A-Za-z0-9_.:-]+)\s*\(([\s\S]*)\)\s*$/.exec(body);
  if (toolMatch) {
    const toolName = toolMatch[1];
    const argPreview = extractToolArgPreview(toolMatch[2]);
    return argPreview ? `调用 ${toolName}（${argPreview}）` : `调用 ${toolName}`;
  }

  const truncatedToolMatch = /^调用工具\s+([A-Za-z0-9_.:-]+)\s*\(([\s\S]*)$/.exec(body);
  if (truncatedToolMatch) {
    const toolName = truncatedToolMatch[1];
    const argPreview = extractToolArgPreview(truncatedToolMatch[2]);
    return argPreview ? `调用 ${toolName}（${argPreview}）` : `调用 ${toolName}`;
  }

  return body;
}
