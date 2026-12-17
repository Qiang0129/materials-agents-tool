import {
  SUPPORTED_UPLOAD_EXTENSIONS,
  UPLOAD_CONFIG,
  type FileInspectionReport,
  type ValidationIssue
} from "./constants.js";
import { extractLexicalIds, normalizeResourceId, parseLosslessJson } from "./lossless-json.js";
import {
  parseCsvBytes,
  parseXlsxFile,
  scanSpreadsheetAttachments,
  trimIncompleteUtf8Tail,
  wrapBytesAsSliceableFile
} from "./tabular-parser.js";

export interface SliceableFile {
  name: string;
  size: number;
  lastModified?: number;
  readSlice(start: number, end: number): Promise<Uint8Array>;
}

export interface ZipEntryMeta {
  name: string;
  compressedSize: number;
  uncompressedSize: number;
  compressionMethod: number;
  crc32: number;
  localHeaderOffset: number;
  flags: number;
  isDirectory: boolean;
}

const FORBIDDEN_EXTENSIONS = /\.(?:exe|dll|bat|cmd|ps1|sh|vbs|msi|scr|lnk|com|jar)$/i;
const IMAGE_EXTENSIONS = /\.(?:png|jpg|jpeg|gif|bmp|webp|tif|tiff|dcm|heic|svg)$/i;
const ATTACHMENT_REF_REGEX = /\.(?:png|jpg|jpeg|gif|bmp|webp|tif|tiff|dcm|heic|svg|pdf|csv|txt|xlsx|xls|docx|doc|xml|dat|raw|nii|gz)$/i;

const utf8Strict = new TextDecoder("utf-8", { fatal: true });
const utf8Loose = new TextDecoder("utf-8", { fatal: false });
let gb18030Decoder: TextDecoder | null = null;
try {
  gb18030Decoder = new TextDecoder("gb18030", { fatal: false });
} catch {
  gb18030Decoder = null;
}

function isSafeZipPath(entryName: string): boolean {
  const clean = entryName.replace(/\/$/, "");
  if (!clean || clean.length > 360) return false;
  if (clean.includes("\\") || clean.includes("\0") || clean.startsWith("/") || /^[A-Za-z]:/.test(clean)) {
    return false;
  }
  return clean.split("/").every((seg) => seg.length > 0 && seg !== "." && seg !== "..");
}

function decodeZipFilename(bytes: Uint8Array, utf8Flag: boolean): string {
  try {
    return utf8Strict.decode(bytes);
  } catch {
    if (utf8Flag) {
      return utf8Loose.decode(bytes);
    }
    if (gb18030Decoder) {
      return gb18030Decoder.decode(bytes);
    }
    return utf8Loose.decode(bytes);
  }
}

export function isMacOsMetadataEntry(entryName: string): boolean {
  const norm = String(entryName || "").replace(/\\/g, "/");
  return (
    /(?:^|\/)__MACOSX(?:\/|$)/i.test(norm) ||
    /(?:^|\/)\._[^/]+$/.test(norm) ||
    /(?:^|\/)\.DS_Store$/i.test(norm)
  );
}

function readUint16LE(buf: Uint8Array, offset: number): number {
  return buf[offset] | (buf[offset + 1] << 8);
}

function readUint32LE(buf: Uint8Array, offset: number): number {
  return (
    (buf[offset] |
      (buf[offset + 1] << 8) |
      (buf[offset + 2] << 16) |
      (buf[offset + 3] << 24)) >>>
    0
  );
}

function readUint64LESafe(buf: Uint8Array, offset: number): number {
  const lo = BigInt(readUint32LE(buf, offset));
  const hi = BigInt(readUint32LE(buf, offset + 4));
  const val = (hi << 32n) | lo;
  if (val > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw Object.assign(new Error("ZIP64_OFFSET_OVERFLOW"), { code: "ZIP64_OFFSET_OVERFLOW" });
  }
  return Number(val);
}

function applyZip64ExtraField(
  extraBuf: Uint8Array,
  rawUncompressed: number,
  rawCompressed: number,
  rawLocalHeaderOffset: number
): { uncompressedSize: number; compressedSize: number; localHeaderOffset: number } {
  let uncompressedSize = rawUncompressed;
  let compressedSize = rawCompressed;
  let localHeaderOffset = rawLocalHeaderOffset;
  let ep = 0;

  while (ep + 4 <= extraBuf.length) {
    const headerId = readUint16LE(extraBuf, ep);
    const dataSize = readUint16LE(extraBuf, ep + 2);
    const dataStart = ep + 4;
    const dataEnd = dataStart + dataSize;
    if (dataEnd > extraBuf.length) break;

    if (headerId === 0x0001) {
      let cursor = dataStart;
      if (uncompressedSize === 0xffffffff) {
        if (cursor + 8 > dataEnd) {
          throw Object.assign(new Error("ZIP64_BAD_EXTRA"), { code: "ZIP64_BAD_EXTRA" });
        }
        uncompressedSize = readUint64LESafe(extraBuf, cursor);
        cursor += 8;
      }
      if (compressedSize === 0xffffffff) {
        if (cursor + 8 > dataEnd) {
          throw Object.assign(new Error("ZIP64_BAD_EXTRA"), { code: "ZIP64_BAD_EXTRA" });
        }
        compressedSize = readUint64LESafe(extraBuf, cursor);
        cursor += 8;
      }
      if (localHeaderOffset === 0xffffffff) {
        if (cursor + 8 > dataEnd) {
          throw Object.assign(new Error("ZIP64_BAD_EXTRA"), { code: "ZIP64_BAD_EXTRA" });
        }
        localHeaderOffset = readUint64LESafe(extraBuf, cursor);
      }
      break;
    }
    ep = dataEnd;
  }

  return { uncompressedSize, compressedSize, localHeaderOffset };
}

async function inflateRawBytes(compressed: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === "undefined") {
    throw new Error("DECOMPRESSION_STREAM_UNAVAILABLE");
  }
  const ds = new DecompressionStream("deflate-raw");
  const writer = ds.writable.getWriter();
  const writePromise = writer.write(new Uint8Array(compressed)).then(() => writer.close());
  const chunks: Uint8Array[] = [];
  const reader = ds.readable.getReader();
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
  for (const chunk of chunks) {
    merged.set(chunk, pos);
    pos += chunk.byteLength;
  }
  return merged;
}

/**
 * Reads ONLY the End of Central Directory and Central Directory of a ZIP file via slice reads.
 * For a 174 MB ZIP with 1,642 entries, this reads < 200 KB total and takes < 30 ms.
 */
export async function readZipCentralDirectory(
  file: SliceableFile
): Promise<{ entries: ZipEntryMeta[]; totalUncompressedBytes: number; issues: ValidationIssue[] }> {
  const issues: ValidationIssue[] = [];
  if (file.size < 22) {
    throw Object.assign(new Error("ZIP_TOO_SMALL"), { code: "ZIP_TOO_SMALL" });
  }

  const scanSize = Math.min(file.size, 65557);
  const tailStart = file.size - scanSize;
  const tail = await file.readSlice(tailStart, file.size);

  let eocdOffset = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (readUint32LE(tail, i) === 0x06054b50) {
      const commentLen = readUint16LE(tail, i + 20);
      if (i + 22 + commentLen === tail.length) {
        eocdOffset = i;
        break;
      }
    }
  }
  if (eocdOffset < 0) {
    throw Object.assign(new Error("ZIP_CENTRAL_DIRECTORY_MISSING"), { code: "ZIP_CENTRAL_DIRECTORY_MISSING" });
  }

  const diskNum = readUint16LE(tail, eocdOffset + 4);
  const cdDisk = readUint16LE(tail, eocdOffset + 6);
  let entryCount = readUint16LE(tail, eocdOffset + 10);
  let cdSize = readUint32LE(tail, eocdOffset + 12);
  let cdOffset = readUint32LE(tail, eocdOffset + 16);
  const eocdAbsOffset = tailStart + eocdOffset;
  let cdUpperBound = eocdAbsOffset;

  const needsZip64 =
    diskNum === 0xffff ||
    cdDisk === 0xffff ||
    entryCount === 0xffff ||
    cdSize === 0xffffffff ||
    cdOffset === 0xffffffff;

  if (needsZip64) {
    if (eocdAbsOffset < 20) {
      throw Object.assign(new Error("ZIP64_LOCATOR_MISSING"), { code: "ZIP64_LOCATOR_MISSING" });
    }
    const locBuf =
      eocdOffset >= 20
        ? tail.subarray(eocdOffset - 20, eocdOffset)
        : await file.readSlice(eocdAbsOffset - 20, eocdAbsOffset);
    if (locBuf.length < 20 || readUint32LE(locBuf, 0) !== 0x07064b50) {
      throw Object.assign(new Error("ZIP64_LOCATOR_MISSING"), { code: "ZIP64_LOCATOR_MISSING" });
    }
    const z64StartDisk = readUint32LE(locBuf, 4);
    const z64TotalDisks = readUint32LE(locBuf, 16);
    if (z64StartDisk !== 0 || z64TotalDisks > 1) {
      throw Object.assign(new Error("ZIP_MULTI_VOLUME_UNSUPPORTED"), { code: "ZIP_MULTI_VOLUME_UNSUPPORTED" });
    }
    const z64EocdOffset = readUint64LESafe(locBuf, 8);
    if (z64EocdOffset + 56 > eocdAbsOffset - 20) {
      throw Object.assign(new Error("ZIP64_BAD_EOCD"), { code: "ZIP64_BAD_EOCD" });
    }
    const z64Buf = await file.readSlice(z64EocdOffset, z64EocdOffset + 56);
    if (z64Buf.length < 56 || readUint32LE(z64Buf, 0) !== 0x06064b50) {
      throw Object.assign(new Error("ZIP64_BAD_EOCD"), { code: "ZIP64_BAD_EOCD" });
    }
    const z64DiskNum = readUint32LE(z64Buf, 16);
    const z64CdDisk = readUint32LE(z64Buf, 20);
    if (z64DiskNum !== 0 || z64CdDisk !== 0) {
      throw Object.assign(new Error("ZIP_MULTI_VOLUME_UNSUPPORTED"), { code: "ZIP_MULTI_VOLUME_UNSUPPORTED" });
    }
    entryCount = readUint64LESafe(z64Buf, 32);
    cdSize = readUint64LESafe(z64Buf, 40);
    cdOffset = readUint64LESafe(z64Buf, 48);
    cdUpperBound = z64EocdOffset;

    if (entryCount > 200_000 || cdSize > 64 * 1024 * 1024) {
      throw Object.assign(new Error("ZIP64_CD_TOO_LARGE"), { code: "ZIP64_CD_TOO_LARGE" });
    }
    if (cdOffset + cdSize > cdUpperBound) {
      throw Object.assign(new Error("ZIP64_BAD_DIRECTORY"), { code: "ZIP64_BAD_DIRECTORY" });
    }
    issues.push({
      code: "ZIP64_DETECTED",
      severity: "info",
      message: `检测到 ZIP64 大包格式（共 ${entryCount.toLocaleString()} 条目录记录），已通过切片完成结构预检。`
    });
  } else {
    if (diskNum !== 0 || cdDisk !== 0) {
      throw Object.assign(new Error("ZIP_MULTI_VOLUME_UNSUPPORTED"), { code: "ZIP_MULTI_VOLUME_UNSUPPORTED" });
    }
    if (cdSize > 64 * 1024 * 1024 || cdOffset + cdSize > cdUpperBound) {
      throw Object.assign(new Error("ZIP_BAD_DIRECTORY"), { code: "ZIP_BAD_DIRECTORY" });
    }
  }

  const cdBuf = await file.readSlice(cdOffset, cdOffset + cdSize);
  const entries: ZipEntryMeta[] = [];
  const seen = new Set<string>();
  let totalUncompressedBytes = 0;
  let pos = 0;

  for (let i = 0; i < entryCount; i++) {
    if (pos + 46 > cdBuf.length || readUint32LE(cdBuf, pos) !== 0x02014b50) {
      throw Object.assign(new Error("ZIP_BAD_DIRECTORY"), { code: "ZIP_BAD_DIRECTORY" });
    }
    const flags = readUint16LE(cdBuf, pos + 8);
    const method = readUint16LE(cdBuf, pos + 10);
    const crc = readUint32LE(cdBuf, pos + 16);
    let compressedSize = readUint32LE(cdBuf, pos + 20);
    let uncompressedSize = readUint32LE(cdBuf, pos + 24);
    const nameLen = readUint16LE(cdBuf, pos + 28);
    const extraLen = readUint16LE(cdBuf, pos + 30);
    const commentLen = readUint16LE(cdBuf, pos + 32);
    const externalAttr = readUint32LE(cdBuf, pos + 38);
    let localHeaderOffset = readUint32LE(cdBuf, pos + 42);

    if (pos + 46 + nameLen + extraLen + commentLen > cdBuf.length) {
      throw Object.assign(new Error("ZIP_BAD_DIRECTORY"), { code: "ZIP_BAD_DIRECTORY" });
    }

    if (
      uncompressedSize === 0xffffffff ||
      compressedSize === 0xffffffff ||
      localHeaderOffset === 0xffffffff
    ) {
      const extraBuf = cdBuf.subarray(pos + 46 + nameLen, pos + 46 + nameLen + extraLen);
      const resolved = applyZip64ExtraField(
        extraBuf,
        uncompressedSize,
        compressedSize,
        localHeaderOffset
      );
      uncompressedSize = resolved.uncompressedSize;
      compressedSize = resolved.compressedSize;
      localHeaderOffset = resolved.localHeaderOffset;
    }

    if (flags & 1) {
      throw Object.assign(new Error("ZIP_ENCRYPTED_UNSUPPORTED"), { code: "ZIP_ENCRYPTED_UNSUPPORTED" });
    }

    const nameBytes = cdBuf.subarray(pos + 46, pos + 46 + nameLen);
    const rawName = decodeZipFilename(nameBytes, Boolean(flags & 0x800));
    const isDirectory = rawName.endsWith("/");

    if (!isDirectory) {
      if (!isSafeZipPath(rawName)) {
        issues.push({
          code: "ZIP_UNSAFE_PATH",
          severity: "blocking",
          message: `压缩包内包含不安全路径：${rawName}`
        });
      }
      const unixType = (externalAttr >>> 16) & 0xf000;
      if (unixType === 0xa000) {
        issues.push({
          code: "ZIP_SYMLINK_DETECTED",
          severity: "blocking",
          message: `压缩包内包含软链接文件：${rawName}`
        });
      }
      if (FORBIDDEN_EXTENSIONS.test(rawName)) {
        issues.push({
          code: "ZIP_FORBIDDEN_EXECUTABLE",
          severity: "blocking",
          message: `压缩包内包含禁止上传的可执行/脚本文件：${rawName}`
        });
      }
      if (seen.has(rawName)) {
        issues.push({
          code: "ZIP_DUPLICATE_ENTRY",
          severity: "warning",
          message: `压缩包内存在重复文件名：${rawName}`
        });
      }
      seen.add(rawName);
      totalUncompressedBytes += uncompressedSize;
      entries.push({
        name: rawName,
        compressedSize,
        uncompressedSize,
        compressionMethod: method,
        crc32: crc,
        localHeaderOffset,
        flags,
        isDirectory: false
      });
    }

    pos += 46 + nameLen + extraLen + commentLen;
  }

  return { entries, totalUncompressedBytes, issues };
}

/**
 * Extracts a single entry from the ZIP by slicing only its local header + compressed payload.
 */
export async function extractZipEntryBytes(
  file: SliceableFile,
  entry: ZipEntryMeta,
  maxBytes = 32 * 1024 * 1024
): Promise<Uint8Array> {
  if (entry.uncompressedSize > maxBytes) {
    throw Object.assign(new Error("ZIP_ENTRY_TOO_LARGE"), { code: "ZIP_ENTRY_TOO_LARGE" });
  }
  const localHdr = await file.readSlice(entry.localHeaderOffset, entry.localHeaderOffset + 30);
  if (localHdr.length < 30 || readUint32LE(localHdr, 0) !== 0x04034b50) {
    throw Object.assign(new Error("ZIP_BAD_LOCAL_HEADER"), { code: "ZIP_BAD_LOCAL_HEADER" });
  }
  const localNameLen = readUint16LE(localHdr, 26);
  const localExtraLen = readUint16LE(localHdr, 28);
  const dataStart = entry.localHeaderOffset + 30 + localNameLen + localExtraLen;
  if (entry.compressedSize === 0 && entry.uncompressedSize === 0) {
    return new Uint8Array(0);
  }
  const rawPayload = await file.readSlice(dataStart, dataStart + entry.compressedSize);
  if (entry.compressionMethod === 0) {
    return rawPayload;
  }
  if (entry.compressionMethod === 8) {
    return inflateRawBytes(rawPayload);
  }
  throw Object.assign(new Error("ZIP_COMPRESSION_UNSUPPORTED"), { code: "ZIP_COMPRESSION_UNSUPPORTED" });
}

/**
 * Extracts template name hint from standard downloaded template filenames such as:
 * "生物医用骨植入材料临床数据数据模板_2123757630139797505.json"
 */
export function parseTemplateFilenameHint(filename: string): {
  templateNameHint: string | null;
  templateIdHint: string | null;
} {
  const base = filename.split("/").pop() || filename;
  const stem = base.replace(/\.(?:json|xlsx|xls|csv|zip|rar)$/i, "");
  const m = /^(.+)_(\d{15,24})$/.exec(stem);
  if (m) {
    return { templateNameHint: m[1].trim(), templateIdHint: m[2] };
  }
  return { templateNameHint: stem.trim() || null, templateIdHint: null };
}

/**
 * Recursively collects all attachment/image file path references from record content objects.
 * Never returns personal text fields; only strings ending with known media/attachment extensions.
 */
function collectAttachmentRefs(node: unknown, refs: Set<string>, depth = 0): void {
  if (node == null || depth > 14 || refs.size > 50000) return;
  if (typeof node === "string") {
    const trimmed = node.trim();
    if (trimmed.length >= 3 && trimmed.length <= 260 && ATTACHMENT_REF_REGEX.test(trimmed) && !/^https?:\/\//i.test(trimmed)) {
      refs.add(trimmed.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, ""));
    }
    return;
  }
  if (Array.isArray(node)) {
    for (const item of node) collectAttachmentRefs(item, refs, depth + 1);
    return;
  }
  if (typeof node === "object") {
    for (const val of Object.values(node as Record<string, unknown>)) {
      collectAttachmentRefs(val, refs, depth + 1);
    }
  }
}

const MAX_INSPECTED_FIELDS = 300;

function collectFieldNames(obj: unknown, fields: Set<string>, depth = 0): void {
  if (obj == null || depth > 4 || fields.size >= MAX_INSPECTED_FIELDS) return;
  if (Array.isArray(obj)) {
    if (obj.length > 0) collectFieldNames(obj[0], fields, depth + 1);
    return;
  }
  if (typeof obj === "object") {
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      if (k !== "_ord" && k !== "_head" && k !== "_opt" && k !== "_id" && k !== "misc" && k !== "t" && k !== "r") {
        fields.add(k);
      }
      if (fields.size < MAX_INSPECTED_FIELDS) collectFieldNames(v, fields, depth + 1);
    }
  }
}

function analyzeDatasetJson(
  rawJsonText: string,
  jsonFilename: string,
  issues: ValidationIssue[]
): {
  datasetId: string | null;
  templateId: string | null;
  templateNameHint: string | null;
  recordCount: number | null;
  sectionNames: string[];
  fieldSampleNames: string[];
  referencedAttachments: Set<string>;
  samplePreview: string;
} {
  const lexical = extractLexicalIds(rawJsonText);
  const nameHint = parseTemplateFilenameHint(jsonFilename);
  const referencedAttachments = new Set<string>();
  const fieldNames = new Set<string>();
  const sectionNames: string[] = [];

  let parsed: Record<string, unknown>;
  try {
    parsed = parseLosslessJson<Record<string, unknown>>(rawJsonText);
  } catch {
    issues.push({
      code: "JSON_PARSE_FAILED",
      severity: "blocking",
      message: `文件 ${jsonFilename} 不是合法的 UTF-8 JSON，无法解析。`
    });
    return {
      datasetId: lexical.datasetId,
      templateId: lexical.templateId || nameHint.templateIdHint,
      templateNameHint: nameHint.templateNameHint,
      recordCount: null,
      sectionNames: [],
      fieldSampleNames: [],
      referencedAttachments,
      samplePreview: rawJsonText.slice(0, 600)
    };
  }

  const dsObj = parsed.dataset as Record<string, unknown> | undefined;
  const tplObj = parsed.template as Record<string, unknown> | undefined;
  const datasetId = normalizeResourceId(dsObj?._id ?? dsObj?.id) || lexical.datasetId;
  const templateId =
    normalizeResourceId(tplObj?._id ?? tplObj?.id) || lexical.templateId || nameHint.templateIdHint;

  if (!dsObj || !tplObj || !Array.isArray(parsed.data)) {
    issues.push({
      code: "JSON_STRUCTURE_NONSTANDARD",
      severity: "blocking",
      message: "JSON 顶层缺少标准 { dataset, template, data[] } 结构，不能直接作为平台主格式批量上传。"
    });
  }

  let recordCount: number | null = null;
  if (Array.isArray(parsed.data)) {
    recordCount = parsed.data.length;
    if (recordCount === 0) {
      issues.push({
        code: "JSON_EMPTY_DATA",
        severity: "blocking",
        message: "JSON 中 data 数组为空（0 条记录），无法上传。"
      });
    } else {
      let invalidRecords = 0;
      for (const rec of parsed.data) {
        const r = rec as Record<string, unknown> | null;
        if (!r || typeof r !== "object" || !r.content || typeof r.content !== "object") {
          invalidRecords++;
          continue;
        }
        collectAttachmentRefs(r.content, referencedAttachments);
      }
      if (invalidRecords > 0) {
        issues.push({
          code: "JSON_INVALID_RECORDS",
          severity: "blocking",
          message: `发现 ${invalidRecords} 条记录缺少有效的 content 对象。`
        });
      }

      const first = parsed.data[0] as Record<string, unknown> | undefined;
      const content = first?.content as Record<string, unknown> | undefined;
      if (content && typeof content === "object") {
        for (const sec of ["object", "operations", "results"]) {
          if (content[sec] != null) sectionNames.push(sec);
        }
        collectFieldNames(content, fieldNames);
      }
    }
  }

  if (tplObj && typeof tplObj === "object") {
    for (const sec of ["object", "operations", "results"]) {
      const s = tplObj[sec];
      const containers = Array.isArray(s) ? s : s && typeof s === "object" ? [s] : [];
      for (const container of containers) {
        if (!container || typeof container !== "object") continue;
        const blocks = (container as Record<string, unknown>).blocks as Record<string, unknown> | undefined;
        if (blocks && Array.isArray(blocks._ord)) {
          for (const key of blocks._ord) {
            if (typeof key === "string") fieldNames.add(key);
          }
        }
      }
    }
  }

  const previewLines = [
    `文件: ${jsonFilename}`,
    `声明 dataset._id: ${datasetId ?? "未声明"}`,
    `声明 template._id: ${templateId ?? "未声明"}`,
    `记录数: ${recordCount ?? "未知"}`,
    `包含区块: ${sectionNames.join(", ") || "未识别"}`,
    `主要字段: ${[...fieldNames].slice(0, 24).join("、") || "无"}`
  ];

  return {
    datasetId,
    templateId,
    templateNameHint: nameHint.templateNameHint,
    recordCount,
    sectionNames,
    fieldSampleNames: [...fieldNames].slice(0, MAX_INSPECTED_FIELDS),
    referencedAttachments,
    samplePreview: previewLines.join("\n")
  };
}

/**
 * Lightweight inspection for an uploaded File (ZIP / JSON / XLSX / CSV / RAR).
 * Designed to stay fast and bounded in RAM even on 174 MB ~ 20 GB files.
 */
export async function inspectUploadFile(
  file: SliceableFile,
  fileIdLocal: string
): Promise<FileInspectionReport> {
  const startedAt = Date.now();
  const issues: ValidationIssue[] = [];
  const extMatch = /(\.[a-z0-9]+)$/i.exec(file.name);
  const extension = extMatch ? extMatch[1].toLowerCase() : "";
  const totalChunks = Math.max(1, Math.ceil(file.size / UPLOAD_CONFIG.chunkSizeBytes));

  if (!(SUPPORTED_UPLOAD_EXTENSIONS as readonly string[]).includes(extension)) {
    issues.push({
      code: "UNSUPPORTED_EXTENSION",
      severity: "blocking",
      message: `不支持的文件后缀 "${extension || "(无)"}"，平台仅支持 ${SUPPORTED_UPLOAD_EXTENSIONS.join(" / ")}。`
    });
  }
  if (file.size <= 0) {
    issues.push({
      code: "EMPTY_FILE",
      severity: "blocking",
      message: "文件大小为 0 字节，无法上传。"
    });
  } else if (file.size > UPLOAD_CONFIG.maxFileSizeBytes) {
    issues.push({
      code: "FILE_TOO_LARGE",
      severity: "blocking",
      message: `文件体积超过平台单文件上限 20 GB。`
    });
  }
  if (totalChunks > UPLOAD_CONFIG.maxChunksPerFile) {
    issues.push({
      code: "TOO_MANY_CHUNKS",
      severity: "blocking",
      message: `分片数（${totalChunks}）超过平台上限 ${UPLOAD_CONFIG.maxChunksPerFile} 片。`
    });
  }

  const baseReport: FileInspectionReport = {
    fileIdLocal,
    filename: file.name,
    extension,
    size: file.size,
    lastModified: file.lastModified || Date.now(),
    totalChunks,
    kind: "unknown",
    entryCount: 1,
    uncompressedBytes: file.size,
    jsonFilename: null,
    excelFilename: null,
    datasetId: null,
    templateId: null,
    templateNameHint: null,
    recordCount: null,
    sectionNames: [],
    fieldSampleNames: [],
    imageCount: 0,
    otherBinaryCount: 0,
    referencedAttachmentCount: 0,
    missingAttachments: [],
    extraAttachmentCount: 0,
    samplePreview: "",
    issues,
    blockingIssues: [],
    warningIssues: [],
    canUpload: false,
    inspectDurationMs: 0
  };

  if (extension === ".zip" && issues.every((i) => i.severity !== "blocking")) {
    try {
      const cd = await readZipCentralDirectory(file);
      issues.push(...cd.issues);
      const effectiveEntries = cd.entries.filter((e) => !isMacOsMetadataEntry(e.name));
      const ignoredMacCount = cd.entries.length - effectiveEntries.length;
      if (ignoredMacCount > 0) {
        issues.push({
          code: "ZIP_MACOS_METADATA_IGNORED",
          severity: "info",
          message: `已自动忽略 ${ignoredMacCount} 个 macOS 隐藏元数据条目（__MACOSX / ._* / .DS_Store）。`
        });
      }
      baseReport.entryCount = effectiveEntries.length;
      baseReport.uncompressedBytes = cd.totalUncompressedBytes;

      const jsonEntries = effectiveEntries.filter((e) => e.name.toLowerCase().endsWith(".json"));
      const rootJsonEntries = jsonEntries.filter((e) => !e.name.includes("/"));
      const mainJsonEntry =
        rootJsonEntries.length === 1
          ? rootJsonEntries[0]
          : jsonEntries.length === 1
            ? jsonEntries[0]
            : null;
      const excelEntries = effectiveEntries.filter((e) => /\.(?:xlsx|xls)$/i.test(e.name));
      const csvEntries = effectiveEntries.filter((e) => e.name.toLowerCase().endsWith(".csv"));
      const imageEntries = effectiveEntries.filter((e) => IMAGE_EXTENSIONS.test(e.name));
      baseReport.imageCount = imageEntries.length;
      baseReport.otherBinaryCount = Math.max(
        0,
        effectiveEntries.length - jsonEntries.length - excelEntries.length - csvEntries.length - imageEntries.length
      );

      const entrySet = new Set(effectiveEntries.map((e) => e.name));
      const basenameSet = new Set(effectiveEntries.map((e) => e.name.split("/").pop() || e.name));

      if (mainJsonEntry) {
        baseReport.kind = "batch-zip-json";
        const jsonEntry = mainJsonEntry;
        baseReport.jsonFilename = jsonEntry.name;
        if (jsonEntry.name.includes("/")) {
          issues.push({
            code: "TEMPLATE_FILE_NOT_AT_ROOT",
            severity: "warning",
            message: `主 JSON 文件位于子目录 "${jsonEntry.name}"，请确认是否符合平台根目录模板文件规范。`
          });
        }
        const MAX_JSON_INSPECT_BYTES = 32 * 1024 * 1024;
        if (jsonEntry.uncompressedSize > MAX_JSON_INSPECT_BYTES) {
          const hint = parseTemplateFilenameHint(jsonEntry.name);
          baseReport.templateNameHint = hint.templateNameHint;
          baseReport.templateId = hint.templateIdHint;
          issues.push({
            code: "LARGE_JSON_SKIP_DEEP_INSPECT",
            severity: "warning",
            message: `主 JSON「${jsonEntry.name}」解压体积超过 32 MB，已跳过浏览器端全量解析；如确认归属，仍可直接走官方 5 MiB 分片上传。`
          });
          baseReport.samplePreview = `大体积 JSON 压缩包：${jsonEntry.name}（${(jsonEntry.uncompressedSize / (1024 * 1024)).toFixed(1)} MB）及 ${imageEntries.length} 张图片`;
        } else {
          const jsonBytes = await extractZipEntryBytes(file, jsonEntry, MAX_JSON_INSPECT_BYTES);
          const jsonText = new TextDecoder("utf-8", { fatal: true }).decode(jsonBytes);
          const analyzed = analyzeDatasetJson(jsonText, jsonEntry.name, issues);
          baseReport.datasetId = analyzed.datasetId;
          baseReport.templateId = analyzed.templateId;
          baseReport.templateNameHint = analyzed.templateNameHint;
          baseReport.recordCount = analyzed.recordCount;
          baseReport.sectionNames = analyzed.sectionNames;
          baseReport.fieldSampleNames = analyzed.fieldSampleNames;
          baseReport.samplePreview = analyzed.samplePreview;

          // Cross-verify every attachment/image referenced in JSON against ZIP entries!
          const missing: string[] = [];
          const matchedEntries = new Set<string>();
          for (const ref of analyzed.referencedAttachments) {
            if (entrySet.has(ref)) {
              matchedEntries.add(ref);
            } else {
              const baseName = ref.split("/").pop() || ref;
              if (basenameSet.has(baseName)) {
                matchedEntries.add(baseName);
              } else {
                missing.push(ref);
              }
            }
          }
          baseReport.referencedAttachmentCount = analyzed.referencedAttachments.size;
          baseReport.missingAttachments = missing.slice(0, 50);
          const nonJsonFiles = effectiveEntries.length - 1;
          baseReport.extraAttachmentCount = Math.max(0, nonJsonFiles - matchedEntries.size);

          if (missing.length > 0) {
            issues.push({
              code: "ZIP_MISSING_REFERENCED_FILES",
              severity: "warning",
              message: `JSON 中引用了 ${analyzed.referencedAttachments.size} 个图片/附件，其中有 ${missing.length} 个未在压缩包中找到（例如：${missing.slice(0, 3).join("、")}）。`,
              detail: missing.slice(0, 15).join(", ")
            });
          } else if (analyzed.referencedAttachments.size > 0) {
            issues.push({
              code: "ZIP_ATTACHMENTS_COMPLETE",
              severity: "info",
              message: `附件完整性核对通过：JSON 引用的全部 ${analyzed.referencedAttachments.size} 个图片/附件均已在压缩包中完整存在。`
            });
          }
        }
      } else if (excelEntries.length >= 1) {
        baseReport.kind = "batch-zip-excel";
        const rootExcel = excelEntries.find((e) => !e.name.includes("/")) || excelEntries[0];
        baseReport.excelFilename = rootExcel.name;
        const hint = parseTemplateFilenameHint(rootExcel.name);
        baseReport.templateNameHint = hint.templateNameHint;
        baseReport.templateId = hint.templateIdHint;
        if (rootExcel.name.includes("/")) {
          issues.push({
            code: "EXCEL_NOT_AT_ROOT",
            severity: "warning",
            message: `Excel 模板文件 "${rootExcel.name}" 不在压缩包第一层根目录，平台批量上传要求将填好的 Excel 放在根目录。`
          });
        }
        if (rootExcel.name.toLowerCase().endsWith(".xlsx") && rootExcel.uncompressedSize <= 16 * 1024 * 1024) {
          try {
            const xlsxBytes = await extractZipEntryBytes(file, rootExcel, 16 * 1024 * 1024);
            const parsed = await parseXlsxFile(wrapBytesAsSliceableFile(rootExcel.name, xlsxBytes), 1000);
            const sheet = parsed.activeSheet;
            baseReport.recordCount = sheet.totalRows;
            baseReport.totalFieldCount = sheet.headers.length;
            baseReport.fieldSampleNames = sheet.headers.slice(0, MAX_INSPECTED_FIELDS);
            const allSheetNames =
              parsed.allSheetNames && parsed.allSheetNames.length > 0
                ? parsed.allSheetNames
                : parsed.sheets.map((s) => s.name);
            baseReport.sectionNames = allSheetNames.slice(0, 10);
            const skippedSheets = allSheetNames.filter((n) => n !== sheet.name);
            if (skippedSheets.length > 0) {
              issues.push({
                code: "XLSX_MULTIPLE_SHEETS",
                severity: "warning",
                message: `Excel 共含 ${allSheetNames.length} 个工作表，当前仅解析主表「${sheet.name}」，其余 ${skippedSheets.length} 个工作表（${skippedSheets.slice(0, 5).join("、")}${skippedSheets.length > 5 ? "…" : ""}）未参与字段比对与转换。`
              });
            }

            const scan = scanSpreadsheetAttachments(sheet.rows);
            if (scan.backslashPaths.length > 0) {
              issues.push({
                code: "EXCEL_BACKSLASH_PATHS",
                severity: "warning",
                message: `Excel 中有 ${scan.backslashPaths.length} 个附件路径使用了反斜杠 "\\"，平台要求统一改为 "/" 相对路径（如：${scan.backslashPaths[0]}）。`
              });
            }
            if (scan.missingExtensionPaths.length > 0) {
              issues.push({
                code: "EXCEL_ATTACHMENT_NO_EXT",
                severity: "warning",
                message: `Excel 中有 ${scan.missingExtensionPaths.length} 个附件路径疑似缺少扩展名（如：${scan.missingExtensionPaths[0]}）。`
              });
            }
            if (scan.referencedPaths.length > 0) {
              const missing: string[] = [];
              const matched = new Set<string>();
              for (const ref of scan.referencedPaths) {
                const bn = ref.split("/").pop() || ref;
                if (entrySet.has(ref)) matched.add(ref);
                else if (basenameSet.has(bn)) matched.add(bn);
                else missing.push(ref);
              }
              baseReport.referencedAttachmentCount = scan.referencedPaths.length;
              baseReport.missingAttachments = missing.slice(0, 50);
              baseReport.extraAttachmentCount = Math.max(
                0,
                effectiveEntries.length - excelEntries.length - matched.size
              );
              if (missing.length > 0) {
                issues.push({
                  code: "ZIP_MISSING_REFERENCED_FILES",
                  severity: "warning",
                  message: `Excel 引用了 ${scan.referencedPaths.length} 个图片/附件，其中 ${missing.length} 个未在压缩包中找到（如：${missing.slice(0, 3).join("、")}）。`
                });
              } else {
                issues.push({
                  code: "ZIP_ATTACHMENTS_COMPLETE",
                  severity: "info",
                  message: `Excel 附件完整性核对通过：全部 ${scan.referencedPaths.length} 个引用附件均存在于压缩包内。`
                });
              }
            }
            baseReport.samplePreview = [
              `ZIP 含 Excel：${rootExcel.name}（工作表「${sheet.name}」，${sheet.totalRows} 行，${sheet.headers.length} 列）及 ${imageEntries.length} 张图片`,
              `列名：${sheet.headers.slice(0, 24).join("、") || "无"}`
            ].join("\n");
          } catch {
            baseReport.samplePreview = `ZIP 含 ${excelEntries.length} 个 Excel 文件（${rootExcel.name}）及 ${imageEntries.length} 张图片。`;
          }
        } else {
          baseReport.samplePreview = `ZIP 含 ${excelEntries.length} 个 Excel 文件（${rootExcel.name}）及 ${imageEntries.length} 张图片。`;
        }
      } else if (csvEntries.length >= 1) {
        baseReport.kind = "batch-zip-csv";
        const rootCsv = csvEntries.find((e) => !e.name.includes("/")) || csvEntries[0];
        baseReport.csvFilename = rootCsv.name;
        const hint = parseTemplateFilenameHint(rootCsv.name);
        baseReport.templateNameHint = hint.templateNameHint;
        baseReport.templateId = hint.templateIdHint;
        if (rootCsv.name.includes("/")) {
          issues.push({
            code: "CSV_NOT_AT_ROOT",
            severity: "warning",
            message: `CSV 数据文件 "${rootCsv.name}" 不在压缩包第一层根目录，请确认是否符合平台根目录规范或先 AI 转换为标准 JSON 包。`
          });
        }
        if (rootCsv.uncompressedSize <= 16 * 1024 * 1024) {
          try {
            const csvBytes = await extractZipEntryBytes(file, rootCsv, 16 * 1024 * 1024);
            const parsed = parseCsvBytes(csvBytes, 1000);
            const sheet = parsed.activeSheet;
            baseReport.recordCount = sheet.totalRows;
            baseReport.totalFieldCount = sheet.headers.length;
            baseReport.fieldSampleNames = sheet.headers.slice(0, MAX_INSPECTED_FIELDS);
            for (const w of parsed.warnings) {
              issues.push({ code: "CSV_PARSE_NOTICE", severity: "info", message: w });
            }
            const scan = scanSpreadsheetAttachments(sheet.rows);
            if (scan.backslashPaths.length > 0) {
              issues.push({
                code: "CSV_BACKSLASH_PATHS",
                severity: "warning",
                message: `CSV 中有 ${scan.backslashPaths.length} 个附件路径使用了反斜杠 "\\"，平台要求统一改为 "/" 相对路径（如：${scan.backslashPaths[0]}）。`
              });
            }
            if (scan.missingExtensionPaths.length > 0) {
              issues.push({
                code: "CSV_ATTACHMENT_NO_EXT",
                severity: "warning",
                message: `CSV 中有 ${scan.missingExtensionPaths.length} 个附件路径疑似缺少扩展名（如：${scan.missingExtensionPaths[0]}）。`
              });
            }
            if (scan.referencedPaths.length > 0) {
              const missing: string[] = [];
              const matched = new Set<string>();
              for (const ref of scan.referencedPaths) {
                const bn = ref.split("/").pop() || ref;
                if (entrySet.has(ref)) matched.add(ref);
                else if (basenameSet.has(bn)) matched.add(bn);
                else missing.push(ref);
              }
              baseReport.referencedAttachmentCount = scan.referencedPaths.length;
              baseReport.missingAttachments = missing.slice(0, 50);
              baseReport.extraAttachmentCount = Math.max(
                0,
                effectiveEntries.length - csvEntries.length - matched.size
              );
              if (missing.length > 0) {
                issues.push({
                  code: "ZIP_MISSING_REFERENCED_FILES",
                  severity: "warning",
                  message: `CSV 引用了 ${scan.referencedPaths.length} 个图片/附件，其中 ${missing.length} 个未在压缩包中找到（如：${missing.slice(0, 3).join("、")}）。`
                });
              } else {
                issues.push({
                  code: "ZIP_ATTACHMENTS_COMPLETE",
                  severity: "info",
                  message: `CSV 附件完整性核对通过：全部 ${scan.referencedPaths.length} 个引用附件均存在于压缩包内。`
                });
              }
            }
            baseReport.samplePreview = [
              `ZIP 含 CSV：${rootCsv.name}（${sheet.totalRows} 行 × ${sheet.headers.length} 列）及 ${imageEntries.length} 张图片`,
              `列名：${sheet.headers.slice(0, 24).join("、") || "无"}`
            ].join("\n");
          } catch {
            baseReport.samplePreview = `ZIP 含 ${csvEntries.length} 个 CSV 文件（${rootCsv.name}）及 ${imageEntries.length} 张图片。`;
          }
        } else {
          baseReport.samplePreview = `ZIP 含 ${csvEntries.length} 个 CSV 文件（${rootCsv.name}）及 ${imageEntries.length} 张图片。`;
        }
      } else {
        baseReport.kind = "batch-zip-other";
        issues.push({
          code: "ZIP_NO_MAIN_DATA_FILE",
          severity: "warning",
          message: `压缩包内未发现单个主 JSON、Excel 或 CSV 数据文件（共 ${effectiveEntries.length} 个有效文件，含 ${jsonEntries.length} 个 JSON）。`
        });
        baseReport.samplePreview = `压缩包文件列表（前 10 项）：${effectiveEntries.slice(0, 10).map((e) => e.name).join("、")}`;
      }
    } catch (error) {
      const code = (error as { code?: string })?.code || "ZIP_INSPECT_FAILED";
      if (code.startsWith("ZIP64_")) {
        baseReport.kind = "batch-zip-other";
        const hint = parseTemplateFilenameHint(file.name);
        baseReport.templateNameHint = hint.templateNameHint;
        baseReport.templateId = hint.templateIdHint;
        issues.push({
          code,
          severity: "warning",
          message: `检测到 ZIP64 大包但浏览器端未能完整解析目录（${code}），已跳过包内缺图校验；如确认归属，仍可手动指定数据集并走官方 5 MiB 分片直传。`
        });
        baseReport.samplePreview = `ZIP64 大包（跳过内部预检）：${file.name}`;
      } else {
        issues.push({
          code,
          severity: "blocking",
          message: `ZIP 压缩包结构解析失败（${code}）：请确认文件未损坏、未加密且非分卷压缩包。`
        });
      }
    }
  } else if (extension === ".json" && issues.every((i) => i.severity !== "blocking")) {
    baseReport.kind = "json";
    baseReport.jsonFilename = file.name;
    const MAX_JSON_INSPECT_BYTES = 32 * 1024 * 1024;
    if (file.size > MAX_JSON_INSPECT_BYTES) {
      // Large standalone JSON (> 32 MiB): inspect leading 1 MiB safely without blocking upload!
      try {
        const rawHead = await file.readSlice(0, Math.min(file.size, 1024 * 1024));
        const headText = new TextDecoder("utf-8", { fatal: false }).decode(trimIncompleteUtf8Tail(rawHead));
        const lexicalIds = extractLexicalIds(headText);
        const nameHint = parseTemplateFilenameHint(file.name);
        baseReport.datasetId = lexicalIds.datasetId;
        baseReport.templateId = lexicalIds.templateId || nameHint.templateIdHint;
        baseReport.templateNameHint = nameHint.templateNameHint;
        issues.push({
          code: "LARGE_JSON_PARTIAL_INSPECT",
          severity: "warning",
          message: `单 JSON 文件体积达 ${(file.size / (1024 * 1024)).toFixed(1)} MB（> 32 MB），已抽样读取头部标识并跳过全量解析，可直接走官方 5 MiB 分片上传。`
        });
        baseReport.samplePreview = `大体积 JSON（头部抽样）：${file.name}\n声明 dataset._id: ${baseReport.datasetId ?? "未声明"}\n声明 template._id: ${baseReport.templateId ?? "未声明"}`;
      } catch {
        const nameHint = parseTemplateFilenameHint(file.name);
        baseReport.templateId = nameHint.templateIdHint;
        baseReport.templateNameHint = nameHint.templateNameHint;
        issues.push({
          code: "LARGE_JSON_PARTIAL_INSPECT",
          severity: "warning",
          message: `单 JSON 文件体积超过 32 MB，已跳过浏览器端预检，仍可直接分片上传。`
        });
      }
    } else {
      try {
        const bytes = await file.readSlice(0, file.size);
        const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        const analyzed = analyzeDatasetJson(text, file.name, issues);
        baseReport.datasetId = analyzed.datasetId;
        baseReport.templateId = analyzed.templateId;
        baseReport.templateNameHint = analyzed.templateNameHint;
        baseReport.recordCount = analyzed.recordCount;
        baseReport.sectionNames = analyzed.sectionNames;
        baseReport.fieldSampleNames = analyzed.fieldSampleNames;
        baseReport.referencedAttachmentCount = analyzed.referencedAttachments.size;
        baseReport.samplePreview = analyzed.samplePreview;
        if (analyzed.referencedAttachments.size > 0) {
          issues.push({
            code: "STANDALONE_JSON_HAS_ATTACHMENTS",
            severity: "warning",
            message: `单 JSON 文件中引用了 ${analyzed.referencedAttachments.size} 个本地图片/附件路径，建议与图片一起打包为 ZIP 上传。`
          });
        }
      } catch {
        issues.push({
          code: "JSON_READ_FAILED",
          severity: "blocking",
          message: "无法按 UTF-8 读取该 JSON 文件。"
        });
      }
    }
  } else if (extension === ".csv") {
    baseReport.kind = "csv";
    const hint = parseTemplateFilenameHint(file.name);
    baseReport.templateNameHint = hint.templateNameHint;
    baseReport.templateId = hint.templateIdHint;
    try {
      const maxCsvInspect = 8 * 1024 * 1024;
      const isTruncatedSlice = file.size > maxCsvInspect;
      const readLen = Math.min(file.size, maxCsvInspect);
      const rawBytes = await file.readSlice(0, readLen);
      const bytes = isTruncatedSlice ? trimIncompleteUtf8Tail(rawBytes, /* trimToLastNewline */ true) : rawBytes;
      const parsed = parseCsvBytes(bytes, 1000);
      const sheet = parsed.activeSheet;
      baseReport.recordCount = sheet.totalRows;
      baseReport.totalFieldCount = sheet.headers.length;
      baseReport.fieldSampleNames = sheet.headers.slice(0, MAX_INSPECTED_FIELDS);
      for (const w of parsed.warnings) {
        issues.push({ code: "CSV_PARSE_NOTICE", severity: "info", message: w });
      }
      const scan = scanSpreadsheetAttachments(sheet.rows);
      baseReport.referencedAttachmentCount = scan.referencedPaths.length;
      if (scan.backslashPaths.length > 0) {
        issues.push({
          code: "CSV_BACKSLASH_PATHS",
          severity: "warning",
          message: `CSV 中有 ${scan.backslashPaths.length} 个附件路径使用了 "\\"，建议改为 "/" 相对路径。`
        });
      }
      if (scan.referencedPaths.length > 0) {
        issues.push({
          code: "STANDALONE_CSV_HAS_ATTACHMENTS",
          severity: "warning",
          message: `CSV 引用了 ${scan.referencedPaths.length} 个本地附件路径，可借助「数据转换与在线填报 Agent」转换并打包为 ZIP。`
        });
      }
      baseReport.samplePreview = [
        `CSV 文件：${file.name}（${sheet.totalRows} 行，${sheet.headers.length} 列）`,
        `列名：${sheet.headers.slice(0, 24).join("、") || "无"}`
      ].join("\n");
    } catch {
      issues.push({ code: "CSV_READ_FAILED", severity: "warning", message: "CSV 头部解析异常，仍可尝试直接转换或上传。" });
      baseReport.samplePreview = `CSV 文件：${file.name}`;
    }
  } else if (extension === ".xlsx" || extension === ".xls") {
    baseReport.kind = "excel";
    baseReport.excelFilename = file.name;
    const hint = parseTemplateFilenameHint(file.name);
    baseReport.templateNameHint = hint.templateNameHint;
    baseReport.templateId = hint.templateIdHint;
    if (extension === ".xlsx" && file.size <= 24 * 1024 * 1024) {
      try {
        const parsed = await parseXlsxFile(file, 1000);
        const sheet = parsed.activeSheet;
        baseReport.recordCount = sheet.totalRows;
        baseReport.totalFieldCount = sheet.headers.length;
        baseReport.fieldSampleNames = sheet.headers.slice(0, MAX_INSPECTED_FIELDS);
        const allSheetNames =
          parsed.allSheetNames && parsed.allSheetNames.length > 0
            ? parsed.allSheetNames
            : parsed.sheets.map((s) => s.name);
        baseReport.sectionNames = allSheetNames.slice(0, 10);
        const skippedSheets = allSheetNames.filter((n) => n !== sheet.name);
        if (skippedSheets.length > 0) {
          issues.push({
            code: "XLSX_MULTIPLE_SHEETS",
            severity: "warning",
            message: `Excel 共含 ${allSheetNames.length} 个工作表，当前仅解析主表「${sheet.name}」，其余 ${skippedSheets.length} 个工作表（${skippedSheets.slice(0, 5).join("、")}${skippedSheets.length > 5 ? "…" : ""}）未参与字段比对与转换。`
          });
        }
        const scan = scanSpreadsheetAttachments(sheet.rows);
        baseReport.referencedAttachmentCount = scan.referencedPaths.length;
        if (scan.backslashPaths.length > 0) {
          issues.push({
            code: "EXCEL_BACKSLASH_PATHS",
            severity: "warning",
            message: `Excel 中有 ${scan.backslashPaths.length} 个附件路径使用了 "\\"，平台要求改为 "/" 相对路径。`
          });
        }
        if (scan.referencedPaths.length > 0) {
          issues.push({
            code: "STANDALONE_EXCEL_HAS_ATTACHMENTS",
            severity: "warning",
            message: `Excel 引用了 ${scan.referencedPaths.length} 个本地图片/附件，建议与图片打包为 ZIP 上传（Excel 放在根目录）。`
          });
        }
        baseReport.samplePreview = [
          `Excel 文件：${file.name}（共 ${parsed.sheets.length} 个工作表，主表「${sheet.name}」${sheet.totalRows} 行 × ${sheet.headers.length} 列）`,
          `列名：${sheet.headers.slice(0, 24).join("、") || "无"}`
        ].join("\n");
      } catch {
        baseReport.samplePreview = `Excel 模板文件：${file.name}（${(file.size / 1024).toFixed(1)} KB）`;
      }
    } else {
      if (extension === ".xls") {
        issues.push({
          code: "LEGACY_XLS_NOTICE",
          severity: "info",
          message: "旧版二进制 .xls 暂不支持浏览器端表内字段解析；如需 AI 转换草稿请先另存为 .xlsx 或 .csv，亦可直接走平台分片上传。"
        });
      }
      baseReport.samplePreview = `Excel 模板文件：${file.name}（${(file.size / 1024).toFixed(1)} KB）`;
    }
  } else if (extension === ".rar") {
    baseReport.kind = "rar";
    const hint = parseTemplateFilenameHint(file.name);
    baseReport.templateNameHint = hint.templateNameHint;
    baseReport.templateId = hint.templateIdHint;
    issues.push({
      code: "RAR_LIMITED_INSPECTION",
      severity: "warning",
      message: "浏览器端暂不支持直接解压 RAR 校验内部文件，但仍可在确认数据集后直接走平台分片上传。"
    });
    baseReport.samplePreview = `RAR 压缩包：${file.name}`;
  }

  baseReport.blockingIssues = issues.filter((i) => i.severity === "blocking");
  baseReport.warningIssues = issues.filter((i) => i.severity === "warning");
  baseReport.canUpload = baseReport.blockingIssues.length === 0;
  baseReport.inspectDurationMs = Date.now() - startedAt;
  return baseReport;
}
