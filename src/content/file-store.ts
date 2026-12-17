import { createPrefixedId } from "../shared/id.js";
import {
  TRANSFORM_CONFIG,
  UPLOAD_CONFIG,
  type FileInspectionReport,
  type TransformSourcePayload
} from "../shared/constants.js";
import { uint8ArrayToBase64, type ChunkFramePacket } from "../shared/chunk-ipc.js";
import { parseLosslessJson } from "../shared/lossless-json.js";
import {
  buildStoreZip,
  decodeTextWithFallback,
  parseCsvBytes,
  parseXlsxFile,
  wrapBytesAsSliceableFile
} from "../shared/tabular-parser.js";
import {
  extractZipEntryBytes,
  inspectUploadFile,
  isMacOsMetadataEntry,
  readZipCentralDirectory,
  type SliceableFile
} from "../shared/zip-inspector.js";

/**
 * Holds browser native File handles strictly in content-script memory.
 * Even for 174 MB ~ 20 GB files, File.slice() keeps RAM usage near zero.
 */
const DEFAULT_MAX_STORED_FILES = 24;

class LocalFileStore {
  private readonly files = new Map<string, File>();
  private readonly reports = new Map<string, FileInspectionReport>();
  private activeFileId: string | null = null;
  private maxEntries = DEFAULT_MAX_STORED_FILES;

  get size(): number {
    return this.files.size;
  }

  setMaxEntriesForTest(limit: number): void {
    this.maxEntries = Math.max(1, Math.floor(limit));
    this.evictOldestIfNeeded();
  }

  private touchEntry(id: string): void {
    const f = this.files.get(id);
    if (!f) return;
    this.files.delete(id);
    this.files.set(id, f);
  }

  evictOldestIfNeeded(protectedIds?: ReadonlySet<string>): number {
    let evicted = 0;
    if (this.files.size <= this.maxEntries) return 0;
    for (const id of Array.from(this.files.keys())) {
      if (this.files.size <= this.maxEntries) break;
      if (id === this.activeFileId || protectedIds?.has(id)) continue;
      this.files.delete(id);
      this.reports.delete(id);
      evicted++;
    }
    return evicted;
  }

  private wrapBrowserFile(file: File): SliceableFile {
    return {
      name: file.name,
      size: file.size,
      lastModified: file.lastModified,
      async readSlice(start: number, end: number): Promise<Uint8Array> {
        const buf = await file.slice(start, end).arrayBuffer();
        return new Uint8Array(buf);
      }
    };
  }

  async stageAndInspect(file: File, protectedIds?: ReadonlySet<string>): Promise<FileInspectionReport> {
    const fileIdLocal = createPrefixedId("file");
    const prevActive = this.activeFileId;
    this.files.set(fileIdLocal, file);
    this.activeFileId = fileIdLocal;
    try {
      const report = await inspectUploadFile(this.wrapBrowserFile(file), fileIdLocal);
      this.reports.set(fileIdLocal, report);
      this.evictOldestIfNeeded(protectedIds);
      return report;
    } catch (err) {
      // Roll back failed staging entry so broken File handles never accumulate
      this.files.delete(fileIdLocal);
      this.reports.delete(fileIdLocal);
      if (this.activeFileId === fileIdLocal) {
        this.activeFileId = prevActive && this.files.has(prevActive) ? prevActive : null;
      }
      throw err;
    }
  }

  getActiveFile(): { id: string; file: File; report: FileInspectionReport } | null {
    if (!this.activeFileId) return null;
    const file = this.files.get(this.activeFileId);
    const report = this.reports.get(this.activeFileId);
    if (!file || !report) return null;
    return { id: this.activeFileId, file, report };
  }

  getFileById(id: string): File | null {
    const file = this.files.get(id) || null;
    if (file) this.touchEntry(id);
    return file;
  }

  relinkFile(file: File, preferredId?: string, protectedIds?: ReadonlySet<string>): string {
    const id = preferredId && preferredId.trim() ? preferredId.trim() : createPrefixedId("file");
    this.files.delete(id);
    this.files.set(id, file);
    this.activeFileId = id;
    this.evictOldestIfNeeded(protectedIds);
    return id;
  }

  removeFile(id: string): void {
    if (!id) return;
    this.files.delete(id);
    this.reports.delete(id);
    if (this.activeFileId === id) {
      this.activeFileId = null;
    }
  }

  setActiveFileId(id: string | null): void {
    if (!id) {
      this.activeFileId = null;
      return;
    }
    if (this.files.has(id)) {
      this.activeFileId = id;
    }
  }

  clearActiveSelection(): void {
    this.activeFileId = null;
  }

  async readChunkBase64(fileIdLocal: string, start: number, end: number): Promise<string> {
    const file = this.files.get(fileIdLocal);
    if (!file) throw new Error("STAGED_FILE_NOT_FOUND");
    const bytes = new Uint8Array(await file.slice(start, end).arrayBuffer());
    return uint8ArrayToBase64(bytes);
  }

  /**
   * Streams a chunk range as <= 1 MiB raw slice Base64 sub-frames so content script
   * neither builds a single ~6.67 MiB JSON IPC string nor buffers the whole chunk twice.
   */
  async readChunkFrames(
    fileIdLocal: string,
    start: number,
    end: number,
    onFrame: (packet: ChunkFramePacket) => void,
    frameSizeBytes: number = UPLOAD_CONFIG.ipcFrameSizeBytes
  ): Promise<void> {
    const file = this.files.get(fileIdLocal);
    if (!file) throw new Error("STAGED_FILE_NOT_FOUND");
    const clampedStart = Math.max(0, Math.min(file.size, Math.floor(start)));
    const clampedEnd = Math.max(clampedStart, Math.min(file.size, Math.floor(end)));
    const totalBytes = clampedEnd - clampedStart;
    const safeFrameSize = Math.max(1024, Math.floor(frameSizeBytes));

    if (totalBytes === 0) {
      onFrame({ frameIndex: 0, totalFrames: 1, base64: "", totalBytes: 0 });
      return;
    }

    const totalFrames = Math.ceil(totalBytes / safeFrameSize);
    for (let i = 0; i < totalFrames; i++) {
      const fStart = clampedStart + i * safeFrameSize;
      const fEnd = Math.min(clampedEnd, fStart + safeFrameSize);
      const bytes = new Uint8Array(await file.slice(fStart, fEnd).arrayBuffer());
      onFrame({
        frameIndex: i,
        totalFrames,
        base64: uint8ArrayToBase64(bytes),
        totalBytes
      });
    }
  }

  /**
   * Extracts tabular rows + headers (for `.xlsx`, `.csv`, `.json`, or Excel/CSV+images `.zip`)
   * strictly in browser memory up to `TRANSFORM_CONFIG.maxRows` (10,000 rows), preserving
   * true `totalRows`, `truncated`, `byteTruncated`, and multi-sheet warnings.
   */
  async extractTransformSource(
    fileIdLocal: string,
    maxRows: number = TRANSFORM_CONFIG.maxRows
  ): Promise<TransformSourcePayload | null> {
    const file = this.files.get(fileIdLocal);
    if (!file) return null;
    const lower = file.name.toLowerCase();

    if (lower.endsWith(".csv")) {
      const readLen = Math.min(file.size, TRANSFORM_CONFIG.maxCsvReadBytes);
      const byteTruncated = file.size > readLen;
      const bytes = new Uint8Array(await file.slice(0, readLen).arrayBuffer());
      const doc = parseCsvBytes(bytes, maxRows);
      return {
        sourceKind: "csv",
        fileIdLocal,
        fileName: file.name,
        sheetName: doc.activeSheet.name,
        headers: doc.activeSheet.headers,
        totalRows: doc.activeSheet.totalRows,
        truncated: doc.activeSheet.truncated,
        rowLimit: maxRows,
        byteTruncated,
        parseWarnings: doc.warnings,
        rows: doc.activeSheet.rows
      };
    }

    if (lower.endsWith(".xlsx")) {
      const doc = await parseXlsxFile(this.wrapBrowserFile(file), maxRows);
      const allSheetNames =
        doc.allSheetNames && doc.allSheetNames.length > 0
          ? doc.allSheetNames
          : doc.sheets.map((s) => s.name);
      const skippedSheetNames = allSheetNames.filter((n) => n !== doc.activeSheet.name);
      return {
        sourceKind: "excel",
        fileIdLocal,
        fileName: file.name,
        sheetName: doc.activeSheet.name,
        sheetNames: allSheetNames,
        skippedSheetNames: skippedSheetNames.length > 0 ? skippedSheetNames : undefined,
        headers: doc.activeSheet.headers,
        totalRows: doc.activeSheet.totalRows,
        truncated: doc.activeSheet.truncated,
        rowLimit: maxRows,
        parseWarnings: doc.warnings,
        rows: doc.activeSheet.rows
      };
    }

    if (lower.endsWith(".json")) {
      const readLen = Math.min(file.size, TRANSFORM_CONFIG.maxCsvReadBytes);
      const byteTruncated = file.size > readLen;
      const bytes = new Uint8Array(await file.slice(0, readLen).arrayBuffer());
      const { text } = decodeTextWithFallback(bytes);
      const parsed = parseLosslessJson<unknown>(text);
      let rawList: Array<Record<string, unknown>> = [];
      if (Array.isArray(parsed)) {
        rawList = parsed.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === "object" && !Array.isArray(x)));
      } else if (parsed && typeof parsed === "object") {
        const obj = parsed as Record<string, unknown>;
        if (Array.isArray(obj.data)) {
          rawList = obj.data
            .map((item) => {
              if (item && typeof item === "object" && !Array.isArray(item)) {
                const rec = item as Record<string, unknown>;
                return rec.content && typeof rec.content === "object" && !Array.isArray(rec.content)
                  ? (rec.content as Record<string, unknown>)
                  : rec;
              }
              return null;
            })
            .filter((x): x is Record<string, unknown> => Boolean(x));
        } else {
          rawList = [obj];
        }
      }
      const sliced = rawList.slice(0, maxRows);
      const headerSet = new Set<string>();
      for (const r of sliced) {
        for (const k of Object.keys(r)) headerSet.add(k);
      }
      return {
        sourceKind: "json",
        fileIdLocal,
        fileName: file.name,
        headers: [...headerSet],
        totalRows: rawList.length,
        truncated: rawList.length > maxRows,
        rowLimit: maxRows,
        byteTruncated,
        rows: sliced
      };
    }

    if (lower.endsWith(".zip")) {
      const sliceable = this.wrapBrowserFile(file);
      const cd = await readZipCentralDirectory(sliceable);
      const effectiveEntries = cd.entries.filter((e) => !isMacOsMetadataEntry(e.name));
      const xlsxEntries = effectiveEntries.filter((e) => e.name.toLowerCase().endsWith(".xlsx"));
      const rootXlsx = xlsxEntries.find((e) => !e.name.includes("/")) || xlsxEntries[0];
      if (rootXlsx) {
        const xlsxBytes = await extractZipEntryBytes(sliceable, rootXlsx, 48 * 1024 * 1024);
        const doc = await parseXlsxFile(wrapBytesAsSliceableFile(rootXlsx.name, xlsxBytes), maxRows);
        const allSheetNames =
          doc.allSheetNames && doc.allSheetNames.length > 0
            ? doc.allSheetNames
            : doc.sheets.map((s) => s.name);
        const skippedSheetNames = allSheetNames.filter((n) => n !== doc.activeSheet.name);
        const zipAttachmentPaths = effectiveEntries
          .filter((e) => e.name !== rootXlsx.name && !/\.(?:xlsx?|json)$/i.test(e.name))
          .map((e) => e.name);
        return {
          sourceKind: "zip-excel",
          fileIdLocal,
          fileName: file.name,
          sheetName: doc.activeSheet.name,
          sheetNames: allSheetNames,
          skippedSheetNames: skippedSheetNames.length > 0 ? skippedSheetNames : undefined,
          headers: doc.activeSheet.headers,
          totalRows: doc.activeSheet.totalRows,
          truncated: doc.activeSheet.truncated,
          rowLimit: maxRows,
          parseWarnings: doc.warnings,
          rows: doc.activeSheet.rows,
          zipAttachmentPaths
        };
      }

      const csvEntries = effectiveEntries.filter((e) => e.name.toLowerCase().endsWith(".csv"));
      const rootCsv = csvEntries.find((e) => !e.name.includes("/")) || csvEntries[0];
      if (rootCsv) {
        const byteTruncated = rootCsv.uncompressedSize > TRANSFORM_CONFIG.maxCsvReadBytes;
        const csvBytes = byteTruncated
          ? new Uint8Array(0)
          : await extractZipEntryBytes(sliceable, rootCsv, TRANSFORM_CONFIG.maxCsvReadBytes);
        if (byteTruncated) {
          throw new Error(
            `压缩包内 CSV「${rootCsv.name}」超过浏览器端全量解析上限（${Math.round(TRANSFORM_CONFIG.maxCsvReadBytes / (1024 * 1024))} MB），请拆分后转换。`
          );
        }
        const doc = parseCsvBytes(csvBytes, maxRows);
        const zipAttachmentPaths = effectiveEntries
          .filter((e) => e.name !== rootCsv.name && !/\.(?:xlsx?|csv|json)$/i.test(e.name))
          .map((e) => e.name);
        return {
          sourceKind: "zip-csv",
          fileIdLocal,
          fileName: file.name,
          sheetName: doc.activeSheet.name,
          headers: doc.activeSheet.headers,
          totalRows: doc.activeSheet.totalRows,
          truncated: doc.activeSheet.truncated,
          rowLimit: maxRows,
          byteTruncated: false,
          parseWarnings: doc.warnings,
          rows: doc.activeSheet.rows,
          zipAttachmentPaths
        };
      }
      return null;
    }

    return null;
  }

  /**
   * Packages a generated compliant `.json` draft together with any non-Excel/JSON attachments
   * from an existing staged ZIP (plus optional extra selected Files) into a fresh upload-ready `.zip`.
   */
  async buildDraftZipFile(params: {
    sourceFileIdLocal?: string | null;
    jsonFileName: string;
    jsonText: string;
    extraAttachments?: File[];
    maxTotalBytes?: number;
  }): Promise<File> {
    const maxTotal = params.maxTotalBytes ?? 256 * 1024 * 1024;
    const jsonBytes = new TextEncoder().encode(params.jsonText);
    const entries: Array<{ name: string; bytes: Uint8Array }> = [
      { name: params.jsonFileName, bytes: jsonBytes }
    ];
    let runningBytes = jsonBytes.byteLength;
    const seen = new Set<string>([params.jsonFileName]);

    if (params.sourceFileIdLocal) {
      const srcFile = this.files.get(params.sourceFileIdLocal);
      if (srcFile && srcFile.name.toLowerCase().endsWith(".zip")) {
        const sliceable = this.wrapBrowserFile(srcFile);
        const cd = await readZipCentralDirectory(sliceable);
        for (const meta of cd.entries) {
          if (
            isMacOsMetadataEntry(meta.name) ||
            /\.(?:xlsx?|csv|json)$/i.test(meta.name) ||
            seen.has(meta.name)
          ) {
            continue;
          }
          if (runningBytes + meta.uncompressedSize > maxTotal) {
            throw new Error(`重打包附件总大小超过浏览器端上限（${Math.round(maxTotal / (1024 * 1024))} MB）。`);
          }
          const bytes = await extractZipEntryBytes(sliceable, meta, 64 * 1024 * 1024);
          entries.push({ name: meta.name, bytes });
          seen.add(meta.name);
          runningBytes += bytes.byteLength;
        }
      }
    }

    for (const extra of params.extraAttachments || []) {
      const cleanName = extra.name.replace(/\\/g, "/").replace(/^\/+/, "");
      if (!cleanName || seen.has(cleanName)) continue;
      if (runningBytes + extra.size > maxTotal) {
        throw new Error(`附件总大小超过浏览器端重打包上限（${Math.round(maxTotal / (1024 * 1024))} MB）。`);
      }
      const bytes = new Uint8Array(await extra.arrayBuffer());
      entries.push({ name: cleanName, bytes });
      seen.add(cleanName);
      runningBytes += bytes.byteLength;
    }

    const zipBytes = buildStoreZip(entries);
    const zipCopy = new Uint8Array(zipBytes.byteLength);
    zipCopy.set(zipBytes);
    const zipName = params.jsonFileName.replace(/\.json$/i, "") + "_打包上传.zip";
    return new File([zipCopy.buffer], zipName, {
      type: "application/zip",
      lastModified: Date.now()
    });
  }

  clear(): void {
    this.files.clear();
    this.reports.clear();
    this.activeFileId = null;
  }
}

export const localFileStore = new LocalFileStore();
