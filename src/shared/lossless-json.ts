/**
 * Lossless JSON parser for Java 64-bit Long IDs (e.g. 19-digit Snowflake IDs).
 * Native JSON.parse silently rounds integers above Number.MAX_SAFE_INTEGER (2^53 - 1).
 * This quotes any unquoted integer token with >= 16 digits outside string literals
 * while leaving decimals, exponents, and quoted strings completely untouched.
 */
export function quoteLongIntegers(text: string): string {
  if (typeof text !== "string") {
    throw new Error("INVALID_JSON_INPUT");
  }
  const out: string[] = [];
  let inString = false;
  let escaped = false;
  let sliceStart = 0;
  const len = text.length;

  for (let i = 0; i < len; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      continue;
    }

    if ((ch >= "0" && ch <= "9") || ch === "-") {
      const prev = i > 0 ? text[i - 1] : "";
      if (i > 0 && prev !== ":" && prev !== "," && prev !== "[" && !/\s/.test(prev)) {
        continue;
      }

      let j = ch === "-" ? i + 1 : i;
      const digitStart = j;
      while (j < len && text[j] >= "0" && text[j] <= "9") {
        j++;
      }
      const digitCount = j - digitStart;
      if (digitCount >= 16) {
        const next = j < len ? text[j] : "";
        // Do not quote floats or scientific notation
        if (next !== "." && next !== "e" && next !== "E") {
          const token = text.slice(i, j);
          out.push(text.slice(sliceStart, i), `"${token}"`);
          sliceStart = j;
          i = j - 1;
        }
      }
    }
  }

  out.push(text.slice(sliceStart));
  return out.join("");
}

export function parseLosslessJson<T = unknown>(text: string, maxChars = 32 * 1024 * 1024): T {
  if (typeof text !== "string" || text.length === 0 || text.length > maxChars) {
    throw new Error("INVALID_JSON_SIZE");
  }
  return JSON.parse(quoteLongIntegers(text)) as T;
}

/**
 * Normalizes platform ID fields that may be returned as:
 * - scalar string "2065779899511214082"
 * - scalar safe number
 * - JSON array ["2065779899511214082"]
 * - stringified JSON array "[2065779899511214082]" (observed live on platform)
 * - comma-separated string "2065...,2066..."
 */
export function parseIdArrayField(value: unknown): string[] {
  const result = new Set<string>();

  const visit = (item: unknown, depth = 0): void => {
    if (item == null || depth > 3) return;
    if (Array.isArray(item)) {
      for (const el of item) visit(el, depth + 1);
      return;
    }
    if (typeof item === "number") {
      if (Number.isSafeInteger(item) && item >= 0) {
        result.add(String(item));
      }
      return;
    }
    if (typeof item === "string") {
      const trimmed = item.trim();
      if (!trimmed) return;
      if (/^\d{1,30}$/.test(trimmed)) {
        result.add(trimmed);
        return;
      }
      if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
        try {
          const parsed = parseLosslessJson<unknown>(trimmed);
          visit(parsed, depth + 1);
          return;
        } catch {
          // Fallback to digit extraction below
        }
      }
      if (/^\d{1,30}(?:\s*[,，;；|\s]\s*\d{1,30})+$/.test(trimmed)) {
        for (const token of trimmed.split(/[,，;；|\s]+/)) {
          const clean = token.trim();
          if (/^\d{1,30}$/.test(clean)) result.add(clean);
        }
        return;
      }
      const matches = trimmed.match(/\d{6,30}/g);
      if (matches) {
        for (const m of matches) result.add(m);
      }
      return;
    }
    if (typeof item === "object") {
      const rec = item as Record<string, unknown>;
      for (const key of ["catalogId", "directoryId", "id", "_id"]) {
        if (rec[key] != null) visit(rec[key], depth + 1);
      }
    }
  };

  visit(value);
  return [...result];
}

export function normalizeResourceId(value: unknown): string | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return /^\d{1,30}$/.test(trimmed) ? trimmed : null;
  }
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) {
    return String(value);
  }
  return null;
}

/**
 * Fast lexical extraction of top-level dataset._id and template._id from raw JSON text,
 * preserving full 19-digit precision even before full JSON parse.
 */
export function extractLexicalIds(rawJson: string): {
  datasetId: string | null;
  templateId: string | null;
} {
  const head = rawJson.slice(0, 65536);
  const dsBlock = /"dataset"\s*:\s*\{[^}]{0,2048}?"_id"\s*:\s*(?:"(\d{1,30})"|(\d{1,30}))/u.exec(head);
  const tplBlock = /"template"\s*:\s*\{[^}]{0,4096}?"_id"\s*:\s*(?:"(\d{1,30})"|(\d{1,30}))/u.exec(head);
  return {
    datasetId: dsBlock ? dsBlock[1] || dsBlock[2] || null : null,
    templateId: tplBlock ? tplBlock[1] || tplBlock[2] || null : null
  };
}
