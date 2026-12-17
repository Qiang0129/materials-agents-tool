/**
 * Zero-dependency browser/Node multi-format tabular parser & STORE ZIP packager:
 * - RFC 4180 CSV / TSV parser with UTF-8 BOM stripping & GB18030 fallback
 * - Pure-TS OOXML `.xlsx` parser reusing `readZipCentralDirectory` + `extractZipEntryBytes`
 * - Attachment path extractor & `/` separator rule checker
 * - Pure-TS IEEE CRC32 STORE `.zip` builder (UTF-8 filename flag 0x0800)
 */

import {
  extractZipEntryBytes,
  readZipCentralDirectory,
  type SliceableFile,
  type ZipEntryMeta
} from "./zip-inspector.js";

export interface ParsedSheet {
  name: string;
  headers: string[];
  rows: Array<Record<string, string>>;
  totalRows: number;
  truncated: boolean;
}

export interface ParsedTabularDocument {
  format: "csv" | "xlsx";
  sheets: ParsedSheet[];
  activeSheet: ParsedSheet;
  /** Complete workbook sheet name list (including any sheets beyond the 10-sheet parse cap) */
  allSheetNames?: string[];
  warnings: string[];
}

export interface SpreadsheetAttachmentScan {
  referencedPaths: string[];
  backslashPaths: string[];
  missingExtensionPaths: string[];
}

const ATTACHMENT_VALUE_RE = /\.(?:png|jpe?g|gif|bmp|webp|tiff?|dcm|pdf|csv|txt|xlsx?|docx?|xml|dat|raw|nii|gz)$/i;
const PATH_LIKE_NO_EXT_RE = /^(?:images?|imgs?|files?|attachments?|media|ct|mri|xray|photos?)[/\\][^/\\.\s]+$/i;

const utf8DecoderStrict = new TextDecoder("utf-8", { fatal: true });
const utf8DecoderLoose = new TextDecoder("utf-8");
const utf8Encoder = new TextEncoder();

let gb18030Decoder: TextDecoder | null = null;
try {
  gb18030Decoder = new TextDecoder("gb18030", { fatal: false });
} catch {
  gb18030Decoder = null;
}

/**
 * Trims incomplete trailing multi-byte UTF-8 sequences (and optionally trims back to the last
 * complete newline) when reading a byte-bounded head slice of a large UTF-8 CSV/JSON file so
 * strict UTF-8 decoding never falsely falls back to GB18030 mojibake.
 */
export function trimIncompleteUtf8Tail(bytes: Uint8Array, trimToLastNewline = false): Uint8Array {
  if (bytes.byteLength === 0) return bytes;
  let end = bytes.byteLength;

  if (trimToLastNewline) {
    let lastNl = -1;
    for (let i = end - 1; i >= Math.max(0, end - 65536); i--) {
      if (bytes[i] === 0x0a) {
        lastNl = i;
        break;
      }
    }
    if (lastNl > 0) {
      return bytes.subarray(0, lastNl + 1);
    }
  }

  // Walk back past at most 3 UTF-8 continuation bytes (10xxxxxx) to inspect the leading byte
  let back = 0;
  while (back < 3 && end - 1 - back >= 0 && (bytes[end - 1 - back] & 0xc0) === 0x80) {
    back++;
  }
  const leadIdx = end - 1 - back;
  if (leadIdx >= 0) {
    const lead = bytes[leadIdx];
    let expectedLen = 1;
    if ((lead & 0x80) === 0) expectedLen = 1;
    else if ((lead & 0xe0) === 0xc0) expectedLen = 2;
    else if ((lead & 0xf0) === 0xe0) expectedLen = 3;
    else if ((lead & 0xf8) === 0xf0) expectedLen = 4;
    else {
      // Stray continuation byte at end -> drop it
      expectedLen = 0;
    }
    const availableLen = end - leadIdx;
    if (expectedLen === 0 || availableLen < expectedLen) {
      end = leadIdx;
    }
  }
  return end < bytes.byteLength ? bytes.subarray(0, end) : bytes;
}

export function decodeTextWithFallback(bytes: Uint8Array): { text: string; encoding: "utf-8" | "gb18030" } {
  // Strip UTF-8 BOM if present
  const clean =
    bytes.byteLength >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf
      ? bytes.subarray(3)
      : bytes;
  try {
    return { text: utf8DecoderStrict.decode(clean), encoding: "utf-8" };
  } catch {
    if (gb18030Decoder) {
      return { text: gb18030Decoder.decode(clean), encoding: "gb18030" };
    }
    return { text: utf8DecoderLoose.decode(clean), encoding: "utf-8" };
  }
}

function detectCsvDelimiter(sample: string): string {
  // Scan the entire first logical CSV row (respecting quoted embedded newlines!)
  let inQuotes = false;
  let comma = 0;
  let tab = 0;
  let semi = 0;
  for (let i = 0; i < sample.length; i++) {
    const ch = sample[i];
    if (inQuotes) {
      if (ch === '"') {
        if (sample[i + 1] === '"') i++;
        else inQuotes = false;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === "\r" || ch === "\n") {
      if (comma > 0 || tab > 0 || semi > 0) break;
    } else if (ch === ",") {
      comma++;
    } else if (ch === "\t") {
      tab++;
    } else if (ch === ";") {
      semi++;
    }
  }
  if (tab > comma && tab >= semi) return "\t";
  if (semi > comma && semi > tab) return ";";
  return ",";
}

/**
 * Full RFC 4180 CSV parser supporting quoted fields, embedded newlines, and escaped `""`.
 * When rows exceed `maxRows`, switches to a zero-allocation quote-aware counter so
 * `totalDataRows` reflects the true total non-empty data row count without silent drift.
 */
export function parseCsvMatrix(
  rawText: string,
  maxRows = 5000
): { matrix: string[][]; truncated: boolean; totalDataRows: number } {
  const text = rawText.charCodeAt(0) === 0xfeff ? rawText.slice(1) : rawText;
  if (!text.trim()) return { matrix: [], truncated: false, totalDataRows: 0 };
  const delimiter = detectCsvDelimiter(text.slice(0, 8192));

  const matrix: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let countingOnly = false;
  let countRowHasNonWs = false;
  let countAtFieldStart = true;
  let totalNonEmptyRows = 0;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (countingOnly) {
      if (inQuotes) {
        if (ch === '"') {
          if (text[i + 1] === '"') {
            countRowHasNonWs = true;
            i++;
          } else {
            inQuotes = false;
          }
        } else if (!countRowHasNonWs && ch > " ") {
          countRowHasNonWs = true;
        }
        continue;
      }
      if (ch === '"' && countAtFieldStart) {
        inQuotes = true;
        countAtFieldStart = false;
      } else if (ch === delimiter) {
        countAtFieldStart = true;
      } else if (ch === "\r" || ch === "\n") {
        if (ch === "\r" && text[i + 1] === "\n") i++;
        if (countRowHasNonWs) totalNonEmptyRows++;
        countRowHasNonWs = false;
        countAtFieldStart = true;
      } else {
        countAtFieldStart = false;
        if (!countRowHasNonWs && ch > " ") {
          countRowHasNonWs = true;
        }
      }
      continue;
    }

    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"' && field.length === 0) {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field.trim());
      field = "";
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field.trim());
      field = "";
      if (row.some((cell) => cell.length > 0)) {
        matrix.push(row);
        totalNonEmptyRows++;
        if (matrix.length >= maxRows + 1) {
          countingOnly = true;
          countRowHasNonWs = false;
        }
      }
      row = [];
    } else {
      field += ch;
    }
  }

  if (countingOnly) {
    if (countRowHasNonWs) totalNonEmptyRows++;
  } else if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    if (row.some((cell) => cell.length > 0)) {
      totalNonEmptyRows++;
      if (matrix.length < maxRows + 1) {
        matrix.push(row);
      }
    }
  }

  const totalDataRows = Math.max(0, totalNonEmptyRows - 1);
  const keptDataRows = Math.max(0, matrix.length - 1);
  return {
    matrix,
    truncated: totalDataRows > keptDataRows,
    totalDataRows
  };
}

function matrixToSheet(
  name: string,
  matrix: string[][],
  truncated: boolean,
  totalDataRows?: number
): ParsedSheet {
  if (matrix.length === 0) {
    return { name, headers: [], rows: [], totalRows: 0, truncated: false };
  }

  // Deduplicate blank/repeated header labels safely without suffix collisions (e.g. ["A", "A", "A_2"])
  const rawHeaders = matrix[0];
  const usedNames = new Set<string>();
  const headers: string[] = rawHeaders.map((raw, idx) => {
    const base = String(raw || "").trim() || `列${idx + 1}`;
    let candidate = base;
    let suffix = 2;
    while (usedNames.has(candidate)) {
      candidate = `${base}_${suffix++}`;
    }
    usedNames.add(candidate);
    return candidate;
  });

  const rows: Array<Record<string, string>> = [];
  for (let r = 1; r < matrix.length; r++) {
    const cells = matrix[r];
    if (!cells || !cells.some((c) => String(c || "").trim().length > 0)) continue;
    const obj: Record<string, string> = {};
    for (let c = 0; c < headers.length; c++) {
      obj[headers[c]] = cells[c] !== undefined ? String(cells[c]).trim() : "";
    }
    rows.push(obj);
  }

  const resolvedTotal =
    typeof totalDataRows === "number" && Number.isFinite(totalDataRows)
      ? Math.max(rows.length, totalDataRows)
      : rows.length;

  return {
    name,
    headers,
    rows,
    totalRows: resolvedTotal,
    truncated: Boolean(truncated || resolvedTotal > rows.length)
  };
}

export function parseCsvBytes(bytes: Uint8Array, maxRows = 2000): ParsedTabularDocument {
  const { text, encoding } = decodeTextWithFallback(bytes);
  const warnings: string[] = [];
  if (encoding === "gb18030") {
    warnings.push("检测到 CSV 非 UTF-8 编码，已自动按 GB18030 解码。");
  }
  const { matrix, truncated, totalDataRows } = parseCsvMatrix(text, maxRows);
  const sheet = matrixToSheet("Sheet1", matrix, truncated, totalDataRows);
  if (sheet.truncated) {
    warnings.push(
      `CSV 共 ${sheet.totalRows.toLocaleString()} 行，超过单次上限（${maxRows.toLocaleString()} 行），仅载入前 ${sheet.rows.length.toLocaleString()} 行。`
    );
  }
  return {
    format: "csv",
    sheets: [sheet],
    activeSheet: sheet,
    allSheetNames: ["Sheet1"],
    warnings
  };
}

/* ==================== Pure-TS OOXML (.xlsx) Parser ==================== */

function decodeXmlEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (full, ent: string) => {
    switch (ent) {
      case "amp":
        return "&";
      case "lt":
        return "<";
      case "gt":
        return ">";
      case "quot":
        return '"';
      case "apos":
        return "'";
      default: {
        const code = ent.startsWith("#x")
          ? parseInt(ent.slice(2), 16)
          : parseInt(ent.slice(1), 10);
        return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
          ? String.fromCodePoint(code)
          : full;
      }
    }
  });
}

function getXmlAttr(attrs: string, name: string): string | null {
  const re = new RegExp(`(?:^|\\s)(?:[a-zA-Z0-9_-]+:)?${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`);
  const m = re.exec(attrs);
  if (!m) return null;
  return decodeXmlEntities(m[1] ?? m[2] ?? "");
}

function colRefToIndex(ref: string): number {
  const m = /^([A-Za-z]+)/.exec(ref);
  if (!m) return -1;
  const letters = m[1].toUpperCase();
  let col = 0;
  for (let i = 0; i < letters.length; i++) {
    col = col * 26 + (letters.charCodeAt(i) - 64);
  }
  return col - 1;
}

function stripPhoneticRuns(xmlFragment: string): string {
  return xmlFragment.replace(/<(?:[\w-]+:)?rPh\b[^>]*>[\s\S]*?<\/(?:[\w-]+:)?rPh>/g, "");
}

function extractXmlTextNodes(xmlFragment: string): string {
  const cleaned = stripPhoneticRuns(xmlFragment);
  const tRe = /<(?:[\w-]+:)?t\b[^>]*?(?:\/>|>([\s\S]*?)<\/(?:[\w-]+:)?t>)/g;
  let tm: RegExpExecArray | null;
  let combined = "";
  while ((tm = tRe.exec(cleaned)) !== null) {
    if (tm[1] !== undefined) {
      combined += decodeXmlEntities(tm[1]);
    }
  }
  return combined;
}

function normalizeOoxmlRelTarget(rawTarget: string): string {
  const unified = rawTarget.replace(/\\/g, "/").trim();
  const isRootAbsolute = unified.startsWith("/");
  const baseParts = isRootAbsolute ? [] : ["xl"];
  for (const part of unified.replace(/^\/+/, "").split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      baseParts.pop();
    } else {
      baseParts.push(part);
    }
  }
  return baseParts.join("/");
}

function parseSharedStringsXml(xml: string): string[] {
  const strings: string[] = [];
  const siRe = /<(?:[\w-]+:)?si\b[^>]*?(?:\/>|>([\s\S]*?)<\/(?:[\w-]+:)?si>)/g;
  let m: RegExpExecArray | null;
  while ((m = siRe.exec(xml)) !== null) {
    const body = m[1] || "";
    strings.push(extractXmlTextNodes(body));
  }
  return strings;
}

const BUILTIN_EXCEL_DATE_FMT_IDS = new Set<number>([
  14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58
]);

function isDateFormatCode(formatCode: string): boolean {
  // Strip quoted literals, escaped chars, and bracketed color/locale tokens like [Red] or [$-409]
  const stripped = formatCode
    .replace(/"[^"]*"/g, "")
    .replace(/\\./g, "")
    .replace(/\[[^\]]*\]/g, "");
  return /[ymdhs]/i.test(stripped) && !/^[#0?.,%E+\-/\s]+$/.test(stripped);
}

interface ParsedXlsxStyles {
  /** Maps 0-based cell style index (`s` attribute) to true when the format represents a date/datetime */
  isDateStyleIndex: boolean[];
}

function parseStylesXml(stylesXml: string | null): ParsedXlsxStyles {
  if (!stylesXml) return { isDateStyleIndex: [] };
  const customDateFmtIds = new Set<number>();
  const numFmtRe = /<(?:[\w-]+:)?numFmt\b([^>]*?)\/?>/g;
  let nm: RegExpExecArray | null;
  while ((nm = numFmtRe.exec(stylesXml)) !== null) {
    const attrs = nm[1] || "";
    const id = Number(getXmlAttr(attrs, "numFmtId"));
    const code = getXmlAttr(attrs, "formatCode");
    if (Number.isFinite(id) && code && isDateFormatCode(decodeXmlEntities(code))) {
      customDateFmtIds.add(id);
    }
  }

  const isDateStyleIndex: boolean[] = [];
  const cellXfsMatch = /<(?:[\w-]+:)?cellXfs\b[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?cellXfs>/.exec(stylesXml);
  if (cellXfsMatch) {
    const xfRe = /<(?:[\w-]+:)?xf\b([^>]*?)(?:\/>|>[\s\S]*?<\/(?:[\w-]+:)?xf>)/g;
    let xm: RegExpExecArray | null;
    while ((xm = xfRe.exec(cellXfsMatch[1])) !== null) {
      const numFmtId = Number(getXmlAttr(xm[1] || "", "numFmtId"));
      isDateStyleIndex.push(
        Number.isFinite(numFmtId) &&
          (BUILTIN_EXCEL_DATE_FMT_IDS.has(numFmtId) || customDateFmtIds.has(numFmtId))
      );
    }
  }
  return { isDateStyleIndex };
}

function formatExcelSerialDate(serial: number, date1904: boolean): string {
  if (!Number.isFinite(serial)) return String(serial);
  // Excel 1900 date system has the historical 1900-02-29 leap-year bug (epoch = 1899-12-30 UTC);
  // 1904 date system starts at 1904-01-01 UTC.
  const epochMs = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
  const wholeDays = Math.floor(serial);
  const fracDay = serial - wholeDays;
  const totalSeconds = Math.round(fracDay * 86_400);
  const dt = new Date(epochMs + wholeDays * 86_400_000 + totalSeconds * 1000);
  if (Number.isNaN(dt.getTime())) return String(serial);
  const pad = (n: number) => String(n).padStart(2, "0");
  const ymd = `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
  if (totalSeconds <= 0) return ymd;
  return `${ymd} ${pad(dt.getUTCHours())}:${pad(dt.getUTCMinutes())}:${pad(dt.getUTCSeconds())}`;
}

function parseWorkbookSheets(
  workbookXml: string,
  relsXml: string | null
): { sheets: Array<{ name: string; target: string }>; date1904: boolean } {
  const relMap = new Map<string, string>();
  if (relsXml) {
    const relRe = /<(?:[\w-]+:)?Relationship\b([^>]*?)\/?>/g;
    let rm: RegExpExecArray | null;
    while ((rm = relRe.exec(relsXml)) !== null) {
      const id = getXmlAttr(rm[1], "Id");
      const target = getXmlAttr(rm[1], "Target");
      if (id && target) {
        relMap.set(id, normalizeOoxmlRelTarget(target));
      }
    }
  }

  const wbPrMatch = /<(?:[\w-]+:)?workbookPr\b([^>]*?)\/?>/.exec(workbookXml);
  const date1904Raw = wbPrMatch ? getXmlAttr(wbPrMatch[1], "date1904") : null;
  const date1904 = date1904Raw === "1" || date1904Raw?.toLowerCase() === "true";

  const sheets: Array<{ name: string; target: string }> = [];
  const sheetRe = /<(?:[\w-]+:)?sheet\b([^>]*?)\/?>/g;
  let sm: RegExpExecArray | null;
  let idx = 1;
  while ((sm = sheetRe.exec(workbookXml)) !== null) {
    const attrs = sm[1];
    const name = getXmlAttr(attrs, "name") || `Sheet${idx}`;
    const rId =
      /(?:^|\s)(?:[\w-]+:)?id\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(attrs)?.[1] ||
      /(?:^|\s)(?:[\w-]+:)?id\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(attrs)?.[2] ||
      null;
    const target = (rId && relMap.get(rId)) || `xl/worksheets/sheet${idx}.xml`;
    sheets.push({ name, target });
    idx++;
  }
  return { sheets, date1904 };
}

function parseWorksheetXml(
  xml: string,
  sharedStrings: string[],
  maxRows = 2000,
  styleCtx?: { isDateStyleIndex: boolean[]; date1904: boolean }
): { matrix: string[][]; truncated: boolean; totalDataRows: number } {
  const matrix: string[][] = [];
  let totalNonEmptyRows = 0;
  let countingOnly = false;
  const rowRe = /<(?:[\w-]+:)?row\b[^>]*?(?:\/>|>([\s\S]*?)<\/(?:[\w-]+:)?row>)/g;
  const rowHasNonEmptyResolvedCell = (body: string): boolean => {
    const cRe = /<(?:[\w-]+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:[\w-]+:)?c>)/g;
    let cm: RegExpExecArray | null;
    while ((cm = cRe.exec(body)) !== null) {
      const attrs = cm[1] || "";
      const cBody = cm[2] || "";
      if (!cBody) continue;
      const t = getXmlAttr(attrs, "t") || "";
      if (t === "inlineStr") {
        if (extractXmlTextNodes(cBody).trim().length > 0) return true;
        continue;
      }
      const vm = /<(?:[\w-]+:)?v\b[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?v>/.exec(cBody);
      if (!vm) continue;
      const rawV = decodeXmlEntities(vm[1]).trim();
      if (!rawV) continue;
      if (t === "s") {
        const sIdx = Number(rawV);
        if (
          Number.isInteger(sIdx) &&
          sIdx >= 0 &&
          sIdx < sharedStrings.length &&
          sharedStrings[sIdx].trim().length > 0
        ) {
          return true;
        }
      } else {
        return true;
      }
    }
    return false;
  };
  let rm: RegExpExecArray | null;

  while ((rm = rowRe.exec(xml)) !== null) {
    const rowBody = rm[1] || "";
    if (!rowBody) continue;
    if (countingOnly) {
      if (rowHasNonEmptyResolvedCell(rowBody)) {
        totalNonEmptyRows++;
      }
      continue;
    }

    const cells: string[] = [];
    let fallbackCol = 0;
    const cellRe = /<(?:[\w-]+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:[\w-]+:)?c>)/g;
    let cm: RegExpExecArray | null;

    while ((cm = cellRe.exec(rowBody)) !== null) {
      const attrs = cm[1] || "";
      const body = cm[2] || "";
      const ref = getXmlAttr(attrs, "r");
      const colIdx = ref ? colRefToIndex(ref) : fallbackCol;
      if (colIdx < 0 || colIdx > 512) continue;
      fallbackCol = colIdx + 1;

      const cellType = getXmlAttr(attrs, "t") || "";
      const styleIdxRaw = getXmlAttr(attrs, "s");
      const styleIdx = styleIdxRaw !== null ? Number(styleIdxRaw) : -1;
      let value = "";

      if (cellType === "inlineStr") {
        value = extractXmlTextNodes(body);
      } else {
        const vm = /<(?:[\w-]+:)?v\b[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?v>/.exec(body);
        const rawV = vm ? decodeXmlEntities(vm[1]) : "";
        if (cellType === "s") {
          const sIdx = Number(rawV);
          value = Number.isInteger(sIdx) && sIdx >= 0 && sIdx < sharedStrings.length ? sharedStrings[sIdx] : "";
        } else if (cellType === "b") {
          value = rawV === "1" ? "true" : "false";
        } else if (
          (cellType === "" || cellType === "n") &&
          rawV !== "" &&
          styleCtx &&
          styleIdx >= 0 &&
          styleCtx.isDateStyleIndex[styleIdx]
        ) {
          const serial = Number(rawV);
          value = Number.isFinite(serial) && serial > 0 ? formatExcelSerialDate(serial, styleCtx.date1904) : rawV;
        } else {
          value = rawV;
        }
      }

      while (cells.length <= colIdx) cells.push("");
      cells[colIdx] = value.trim();
    }

    if (cells.some((c) => c.length > 0)) {
      matrix.push(cells);
      totalNonEmptyRows++;
      if (matrix.length >= maxRows + 1) {
        countingOnly = true;
      }
    }
  }

  const totalDataRows = Math.max(0, totalNonEmptyRows - 1);
  const keptDataRows = Math.max(0, matrix.length - 1);
  return {
    matrix,
    truncated: totalDataRows > keptDataRows,
    totalDataRows
  };
}

export function wrapBytesAsSliceableFile(name: string, bytes: Uint8Array): SliceableFile {
  return {
    name,
    size: bytes.byteLength,
    async readSlice(start: number, end: number): Promise<Uint8Array> {
      return bytes.subarray(Math.max(0, start), Math.min(bytes.byteLength, end));
    }
  };
}

/**
 * Reads an OOXML `.xlsx` file without external dependencies by slicing its internal XML entries.
 */
export async function parseXlsxFile(file: SliceableFile, maxRows = 2000): Promise<ParsedTabularDocument> {
  const cd = await readZipCentralDirectory(file);
  const byLower = new Map<string, ZipEntryMeta>();
  for (const entry of cd.entries) {
    byLower.set(entry.name.toLowerCase(), entry);
  }

  const readEntryXml = async (entryPath: string): Promise<string | null> => {
    const meta = byLower.get(entryPath.toLowerCase());
    if (!meta) return null;
    const raw = await extractZipEntryBytes(file, meta, 64 * 1024 * 1024);
    return decodeTextWithFallback(raw).text;
  };

  const warnings: string[] = [];
  const [sharedStringsXml, stylesXml, workbookXml, relsXml] = await Promise.all([
    readEntryXml("xl/sharedStrings.xml"),
    readEntryXml("xl/styles.xml"),
    readEntryXml("xl/workbook.xml"),
    readEntryXml("xl/_rels/workbook.xml.rels")
  ]);
  const sharedStrings = sharedStringsXml ? parseSharedStringsXml(sharedStringsXml) : [];
  const parsedStyles = parseStylesXml(stylesXml);
  const wbInfo = workbookXml ? parseWorkbookSheets(workbookXml, relsXml) : { sheets: [], date1904: false };
  let sheetDefs = wbInfo.sheets;
  if (sheetDefs.length === 0) {
    const fallbackEntries = cd.entries
      .filter((e) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(e.name))
      .sort((a, b) => a.name.localeCompare(b.name));
    sheetDefs = fallbackEntries.map((e, i) => ({ name: `Sheet${i + 1}`, target: e.name }));
  }

  if (sheetDefs.length === 0) {
    throw Object.assign(new Error("XLSX_NO_WORKSHEETS"), { code: "XLSX_NO_WORKSHEETS" });
  }

  const allSheetNames = sheetDefs.map((s) => s.name);
  const sheets: ParsedSheet[] = [];
  const styleCtx = { isDateStyleIndex: parsedStyles.isDateStyleIndex, date1904: wbInfo.date1904 };
  for (const sDef of sheetDefs.slice(0, 10)) {
    const xml = await readEntryXml(sDef.target);
    if (!xml) continue;
    const { matrix, truncated, totalDataRows } = parseWorksheetXml(xml, sharedStrings, maxRows, styleCtx);
    const parsed = matrixToSheet(sDef.name, matrix, truncated, totalDataRows);
    if (parsed.truncated) {
      warnings.push(
        `工作表「${sDef.name}」共 ${parsed.totalRows.toLocaleString()} 行，超过单次解析上限（${maxRows.toLocaleString()} 行），仅载入前 ${parsed.rows.length.toLocaleString()} 行。`
      );
    }
    sheets.push(parsed);
  }

  const activeSheet =
    sheets.find((s) => s.rows.length > 0) ||
    sheets[0] || { name: "Sheet1", headers: [], rows: [], totalRows: 0, truncated: false };

  return {
    format: "xlsx",
    sheets,
    activeSheet,
    allSheetNames,
    warnings
  };
}

/**
 * Scans spreadsheet cell values for relative attachment/image paths and checks
 * platform formatting rules (`/` separator and required extension).
 */
export function scanSpreadsheetAttachments(rows: Array<Record<string, unknown>>): SpreadsheetAttachmentScan {
  const referenced = new Set<string>();
  const backslashes = new Set<string>();
  const missingExt = new Set<string>();

  for (const row of rows) {
    for (const val of Object.values(row)) {
      if (typeof val !== "string") continue;
      const parts = val
        .split(/[;；|]/)
        .map((s) => s.trim())
        .filter((s) => s.length > 0 && s.length <= 260);
      for (const raw of parts) {
        if (/^https?:\/\//i.test(raw)) continue;
        if (ATTACHMENT_VALUE_RE.test(raw)) {
          if (raw.includes("\\")) backslashes.add(raw);
          referenced.add(raw.replace(/\\/g, "/").replace(/^\.\//, ""));
        } else if (PATH_LIKE_NO_EXT_RE.test(raw)) {
          if (raw.includes("\\")) backslashes.add(raw);
          missingExt.add(raw);
        }
      }
    }
  }

  return {
    referencedPaths: [...referenced],
    backslashPaths: [...backslashes],
    missingExtensionPaths: [...missingExt]
  };
}

/* ==================== Pure-TS IEEE CRC32 & STORE ZIP Builder ==================== */

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32Bytes(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.byteLength; i++) {
    c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function writeU16LE(buf: Uint8Array, offset: number, val: number): void {
  buf[offset] = val & 0xff;
  buf[offset + 1] = (val >>> 8) & 0xff;
}

function writeU32LE(buf: Uint8Array, offset: number, val: number): void {
  buf[offset] = val & 0xff;
  buf[offset + 1] = (val >>> 8) & 0xff;
  buf[offset + 2] = (val >>> 16) & 0xff;
  buf[offset + 3] = (val >>> 24) & 0xff;
}

function dosDateTimeNow(date = new Date()): { time: number; day: number } {
  const year = Math.max(1980, date.getFullYear());
  const time =
    ((date.getHours() & 0x1f) << 11) |
    ((date.getMinutes() & 0x3f) << 5) |
    ((Math.floor(date.getSeconds() / 2)) & 0x1f);
  const day =
    (((year - 1980) & 0x7f) << 9) |
    (((date.getMonth() + 1) & 0x0f) << 5) |
    (date.getDate() & 0x1f);
  return { time, day };
}

/**
 * Builds a standard uncompressed (STORE, method 0) ZIP archive with UTF-8 filenames (`0x0800`).
 * Ideal for fast client-side packaging of a JSON draft + already-compressed `.png`/`.jpg` images.
 */
export function buildStoreZip(entries: Array<{ name: string; bytes: Uint8Array }>): Uint8Array {
  const { time, day } = dosDateTimeNow();
  const prepared = entries.map((e) => {
    const cleanName = String(e.name || "file")
      .replace(/\\/g, "/")
      .replace(/^\/+/, "");
    const nameBytes = utf8Encoder.encode(cleanName);
    const crc = crc32Bytes(e.bytes);
    return { nameBytes, data: e.bytes, crc, offset: 0 };
  });

  let localTotal = 0;
  let cdTotal = 0;
  for (const item of prepared) {
    item.offset = localTotal;
    localTotal += 30 + item.nameBytes.byteLength + item.data.byteLength;
    cdTotal += 46 + item.nameBytes.byteLength;
  }

  const out = new Uint8Array(localTotal + cdTotal + 22);
  let pos = 0;

  for (const item of prepared) {
    writeU32LE(out, pos, 0x04034b50); // Local file header signature
    writeU16LE(out, pos + 4, 20); // Version needed (2.0)
    writeU16LE(out, pos + 6, 0x0800); // UTF-8 filename flag
    writeU16LE(out, pos + 8, 0); // Method 0: STORE
    writeU16LE(out, pos + 10, time);
    writeU16LE(out, pos + 12, day);
    writeU32LE(out, pos + 14, item.crc);
    writeU32LE(out, pos + 18, item.data.byteLength);
    writeU32LE(out, pos + 22, item.data.byteLength);
    writeU16LE(out, pos + 26, item.nameBytes.byteLength);
    writeU16LE(out, pos + 28, 0); // extra length
    pos += 30;
    out.set(item.nameBytes, pos);
    pos += item.nameBytes.byteLength;
    out.set(item.data, pos);
    pos += item.data.byteLength;
  }

  const cdStart = pos;
  for (const item of prepared) {
    writeU32LE(out, pos, 0x02014b50); // Central directory signature
    writeU16LE(out, pos + 4, 20); // Version made by
    writeU16LE(out, pos + 6, 20); // Version needed
    writeU16LE(out, pos + 8, 0x0800); // UTF-8 filename flag
    writeU16LE(out, pos + 10, 0); // Method 0: STORE
    writeU16LE(out, pos + 12, time);
    writeU16LE(out, pos + 14, day);
    writeU32LE(out, pos + 16, item.crc);
    writeU32LE(out, pos + 20, item.data.byteLength);
    writeU32LE(out, pos + 24, item.data.byteLength);
    writeU16LE(out, pos + 28, item.nameBytes.byteLength);
    writeU16LE(out, pos + 30, 0);
    writeU16LE(out, pos + 32, 0);
    writeU16LE(out, pos + 34, 0);
    writeU16LE(out, pos + 36, 0);
    writeU32LE(out, pos + 38, 0);
    writeU32LE(out, pos + 42, item.offset);
    pos += 46;
    out.set(item.nameBytes, pos);
    pos += item.nameBytes.byteLength;
  }

  writeU32LE(out, pos, 0x06054b50); // EOCD signature
  writeU16LE(out, pos + 4, 0);
  writeU16LE(out, pos + 6, 0);
  writeU16LE(out, pos + 8, prepared.length);
  writeU16LE(out, pos + 10, prepared.length);
  writeU32LE(out, pos + 12, cdTotal);
  writeU32LE(out, pos + 16, cdStart);
  writeU16LE(out, pos + 20, 0);

  return out;
}

const ALREADY_COMPRESSED_EXT_RE = /\.(?:xlsx|zip|png|jpe?g|webp|gif|gz|rar|7z|pdf|docx|pptx|mp4|dcm)$/i;

async function deflateRawBytes(raw: Uint8Array): Promise<Uint8Array | null> {
  if (typeof CompressionStream === "undefined" || raw.byteLength < 64) {
    return null;
  }
  try {
    const cs = new CompressionStream("deflate-raw");
    const writer = cs.writable.getWriter();
    const safeInput = new Uint8Array(raw.byteLength);
    safeInput.set(raw);
    const writePromise = writer.write(safeInput).then(() => writer.close());
    const chunks: Uint8Array[] = [];
    const reader = cs.readable.getReader();
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          chunks.push(value);
          total += value.byteLength;
        }
      }
    } finally {
      await writePromise.catch(() => {});
    }
    const merged = new Uint8Array(total);
    let pos = 0;
    for (const c of chunks) {
      merged.set(c, pos);
      pos += c.byteLength;
    }
    return merged;
  } catch {
    return null;
  }
}

/**
 * Builds a standard ZIP archive using native `CompressionStream("deflate-raw")` (method 8)
 * for compressible files (JSON/CSV/TXT/MD/XML) and STORE (method 0) for already-compressed
 * binaries (`.xlsx`, `.png`, `.jpg`, `.zip`). Falls back to STORE cleanly if unavailable.
 */
export async function buildCompressedZip(
  entries: Array<{ name: string; bytes: Uint8Array }>
): Promise<Uint8Array> {
  const { time, day } = dosDateTimeNow();
  const prepared: Array<{
    nameBytes: Uint8Array;
    payload: Uint8Array;
    rawLen: number;
    method: number;
    crc: number;
    offset: number;
  }> = [];

  let localTotal = 0;
  let cdTotal = 0;

  for (const e of entries) {
    const cleanName = String(e.name || "file")
      .replace(/\\/g, "/")
      .replace(/^\/+/, "");
    const nameBytes = utf8Encoder.encode(cleanName);
    const crc = crc32Bytes(e.bytes);
    let payload = e.bytes;
    let method = 0;

    if (!ALREADY_COMPRESSED_EXT_RE.test(cleanName)) {
      const compressed = await deflateRawBytes(e.bytes);
      if (compressed && compressed.byteLength < e.bytes.byteLength) {
        payload = compressed;
        method = 8;
      }
    }

    prepared.push({
      nameBytes,
      payload,
      rawLen: e.bytes.byteLength,
      method,
      crc,
      offset: localTotal
    });
    localTotal += 30 + nameBytes.byteLength + payload.byteLength;
    cdTotal += 46 + nameBytes.byteLength;
  }

  const out = new Uint8Array(localTotal + cdTotal + 22);
  let pos = 0;

  for (const item of prepared) {
    writeU32LE(out, pos, 0x04034b50);
    writeU16LE(out, pos + 4, 20);
    writeU16LE(out, pos + 6, 0x0800); // UTF-8 filename flag
    writeU16LE(out, pos + 8, item.method);
    writeU16LE(out, pos + 10, time);
    writeU16LE(out, pos + 12, day);
    writeU32LE(out, pos + 14, item.crc);
    writeU32LE(out, pos + 18, item.payload.byteLength);
    writeU32LE(out, pos + 22, item.rawLen);
    writeU16LE(out, pos + 26, item.nameBytes.byteLength);
    writeU16LE(out, pos + 28, 0);
    pos += 30;
    out.set(item.nameBytes, pos);
    pos += item.nameBytes.byteLength;
    out.set(item.payload, pos);
    pos += item.payload.byteLength;
  }

  const cdStart = pos;
  for (const item of prepared) {
    writeU32LE(out, pos, 0x02014b50);
    writeU16LE(out, pos + 4, 20);
    writeU16LE(out, pos + 6, 20);
    writeU16LE(out, pos + 8, 0x0800);
    writeU16LE(out, pos + 10, item.method);
    writeU16LE(out, pos + 12, time);
    writeU16LE(out, pos + 14, day);
    writeU32LE(out, pos + 16, item.crc);
    writeU32LE(out, pos + 20, item.payload.byteLength);
    writeU32LE(out, pos + 24, item.rawLen);
    writeU16LE(out, pos + 28, item.nameBytes.byteLength);
    writeU16LE(out, pos + 30, 0);
    writeU16LE(out, pos + 32, 0);
    writeU16LE(out, pos + 34, 0);
    writeU16LE(out, pos + 36, 0);
    writeU32LE(out, pos + 38, 0);
    writeU32LE(out, pos + 42, item.offset);
    pos += 46;
    out.set(item.nameBytes, pos);
    pos += item.nameBytes.byteLength;
  }

  writeU32LE(out, pos, 0x06054b50);
  writeU16LE(out, pos + 4, 0);
  writeU16LE(out, pos + 6, 0);
  writeU16LE(out, pos + 8, prepared.length);
  writeU16LE(out, pos + 10, prepared.length);
  writeU32LE(out, pos + 12, cdTotal);
  writeU32LE(out, pos + 16, cdStart);
  writeU16LE(out, pos + 20, 0);

  return out;
}
