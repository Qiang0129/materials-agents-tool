import { tool } from "@langchain/core/tools";
import { z } from "zod";
import {
  DOWNLOAD_BUNDLE_CONFIG,
  type AgentActionCard,
  type DownloadArtifactItemSummary,
  type DownloadArtifactMeta
} from "../../shared/constants.js";
import { base64ToUint8Array } from "../../shared/chunk-ipc.js";
import { normalizeResourceId } from "../../shared/lossless-json.js";
import { buildCompressedZip } from "../../shared/tabular-parser.js";
import { sanitizeDownloadFilename } from "../../shared/template-schema.js";
import { saveDownloadArtifact } from "../download-store.js";
import type { PlatformApiClient } from "../platform-api.js";

const MAX_CARD_ITEMS_PREVIEW = 60;
const utf8Enc = new TextEncoder();

export interface DownloadToolsContext {
  api: PlatformApiClient;
  signal?: AbortSignal;
  onTrace?: (entry: string) => void;
  onArtifactCard: (card: AgentActionCard) => void;
}

interface TemplateTargetItem {
  templateId: string;
  templateName: string;
  templateDescription?: string | null;
  datasetId?: string | null;
  datasetName?: string | null;
  rawTemplateJson?: Record<string, unknown> | null;
}

function isTransientCode(code?: string): boolean {
  if (!code) return false;
  return (
    code === "NETWORK_ERROR" ||
    code === "REQUEST_TIMEOUT" ||
    /^HTTP_5\d\d$/.test(code) ||
    code === "HTTP_429"
  );
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw Object.assign(new Error("DOWNLOAD_BUNDLE_ABORTED"), { code: "ABORTED" });
  }
}

async function sleepShort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted || ms <= 0) return;
  await new Promise<void>((resolve) => {
    const t = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      resolve();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function withOneTransientRetry<T extends { ok: boolean; code?: string }>(
  fn: () => Promise<T>,
  signal?: AbortSignal
): Promise<T> {
  throwIfAborted(signal);
  const first = await fn();
  if (first.ok || !isTransientCode(first.code) || signal?.aborted) {
    return first;
  }
  await sleepShort(450, signal);
  throwIfAborted(signal);
  return fn();
}

function sanitizeZipRelativePath(rawName: string, fallbackName: string): string {
  const normalized = String(rawName || "")
    .replace(/\\/g, "/")
    .replace(/^\/+/, "")
    .trim();
  const segments = normalized
    .split("/")
    .map((seg) => sanitizeDownloadFilename(seg))
    .filter((seg) => seg.length > 0 && seg !== "." && seg !== "..");
  if (segments.length === 0) return sanitizeDownloadFilename(fallbackName);
  return segments.slice(0, 6).join("/");
}

function deduplicateZipPath(desiredPath: string, used: Set<string>): string {
  const lower = desiredPath.toLowerCase();
  if (!used.has(lower)) {
    used.add(lower);
    return desiredPath;
  }
  const dotIdx = desiredPath.lastIndexOf(".");
  const slashIdx = desiredPath.lastIndexOf("/");
  const hasExt = dotIdx > slashIdx && dotIdx > 0;
  const stem = hasExt ? desiredPath.slice(0, dotIdx) : desiredPath;
  const ext = hasExt ? desiredPath.slice(dotIdx) : "";
  for (let n = 2; n < 1000; n++) {
    const candidate = `${stem}_${n}${ext}`;
    if (!used.has(candidate.toLowerCase())) {
      used.add(candidate.toLowerCase());
      return candidate;
    }
  }
  const unique = `${stem}_${Date.now()}${ext}`;
  used.add(unique.toLowerCase());
  return unique;
}

function ensureZipExt(rawName: string, fallbackStem: string): string {
  const clean = sanitizeDownloadFilename(rawName || fallbackStem);
  return clean.toLowerCase().endsWith(".zip") ? clean : `${clean}.zip`;
}

function escapeCsvCell(value: unknown): string {
  const text = value == null ? "" : typeof value === "object" ? JSON.stringify(value) : String(value);
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

/** Encodes rows into UTF-8 with BOM so Excel on Windows opens Chinese columns cleanly. */
function rowsToUtf8BomCsv(headers: string[], rows: Array<Record<string, unknown>>): Uint8Array {
  const lines = [headers.map(escapeCsvCell).join(",")];
  for (const row of rows) {
    lines.push(headers.map((h) => escapeCsvCell(row[h])).join(","));
  }
  return utf8Enc.encode(`\uFEFF${lines.join("\r\n")}\r\n`);
}

function guessMimeType(fileName: string, explicit?: string): string {
  if (explicit && explicit.trim()) return explicit.trim();
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".zip")) return "application/zip";
  if (lower.endsWith(".json")) return "application/json; charset=utf-8";
  if (lower.endsWith(".csv")) return "text/csv; charset=utf-8";
  if (lower.endsWith(".md")) return "text/markdown; charset=utf-8";
  if (lower.endsWith(".txt") || lower.endsWith(".log")) return "text/plain; charset=utf-8";
  if (lower.endsWith(".xlsx")) return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  return "application/octet-stream";
}

function buildTemplateEntryBase(templateName: string, templateId: string, index?: number): string {
  const safeName = sanitizeDownloadFilename(templateName || "模板").slice(0, 72);
  const withId = safeName.includes(templateId) ? safeName : `${safeName}_${templateId}`;
  if (index !== undefined) {
    const pad = String(index + 1).padStart(3, "0");
    return `${pad}_${withId}`;
  }
  return withId;
}

async function runConcurrentPool<T>(
  items: T[],
  concurrency: number,
  signal: AbortSignal | undefined,
  workerFn: (item: T, index: number) => Promise<void>
): Promise<void> {
  if (items.length === 0) return;
  let cursor = 0;
  const count = Math.max(1, Math.min(concurrency, items.length));
  const workers = Array.from({ length: count }, async () => {
    while (!signal?.aborted) {
      const idx = cursor++;
      if (idx >= items.length) return;
      await workerFn(items[idx], idx);
    }
  });
  await Promise.all(workers);
}

async function fetchPublicTemplatesSlice(
  api: PlatformApiClient,
  keyword: string,
  offset: number,
  limit: number,
  signal?: AbortSignal
): Promise<{ ok: boolean; items: TemplateTargetItem[]; total: number; code?: string }> {
  const needed = offset + limit;
  const pageSize = Math.min(50, Math.max(20, limit));
  const collected: TemplateTargetItem[] = [];
  const seen = new Set<string>();
  let total = 0;

  for (let pageNum = 1; pageNum <= 25 && collected.length < needed; pageNum++) {
    throwIfAborted(signal);
    const res = await withOneTransientRetry(
      () => api.searchTemplateWarehouse(keyword, pageNum, pageSize),
      signal
    );
    if (!res.ok) {
      if (collected.length > 0) break;
      return { ok: false, items: [], total: 0, code: res.code };
    }
    total = Math.max(total, res.total || 0);
    if (res.templates.length === 0) break;

    let addedOnPage = 0;
    for (const t of res.templates) {
      if (seen.has(t.templateId)) continue;
      seen.add(t.templateId);
      addedOnPage++;
      collected.push({
        templateId: t.templateId,
        templateName: t.templateName,
        templateDescription: t.templateDescription,
        rawTemplateJson: t.rawTemplateJson ?? null
      });
    }
    if (addedOnPage === 0) break;
    if (total > 0 && seen.size >= total) break;
  }

  return {
    ok: true,
    items: collected.slice(offset, offset + limit),
    total: total || collected.length
  };
}

function buildSchemaFallbackJsonBytes(
  target: TemplateTargetItem,
  schemaRoot: Record<string, unknown>,
  reasonNote: string
): Uint8Array {
  const payload = {
    templateId: target.templateId,
    templateName: target.templateName,
    templateDescription: target.templateDescription ?? null,
    exportedBy: "materials-agents-tool",
    source: "GET /dynamics/template/{templateId} (templateJson fallback)",
    note: reasonNote,
    templateJson: schemaRoot
  };
  return utf8Enc.encode(JSON.stringify(payload, null, 2));
}

/**
 * Creates Gemini-style autonomous **read-only** download & ZIP-packaging tools for ReAct agents.
 * - Strictly accesses read-only platform endpoints (no writes/uploads).
 * - Saves compressed ZIP / file blobs into Chrome native `CacheStorage` (survives SW sleep & reload).
 * - Emits compact `download_artifact` action cards directly into chat for instant 1-click saving.
 */
export function createReadOnlyDownloadTools(ctx: DownloadToolsContext) {
  const packageTemplatesTool = tool(
    async ({
      scope,
      keyword,
      offset,
      limit,
      templateIds,
      datasetId,
      format,
      fallbackToSchemaJson,
      zipFileName
    }) => {
      throwIfAborted(ctx.signal);

      const resolvedScope = scope || "public_warehouse";
      const resolvedFormat = format || "json";
      const allowFallback = fallbackToSchemaJson !== false;
      const safeOffset = Math.max(0, Math.floor(offset ?? 0));
      const maxTemplateCount =
        resolvedFormat === "both"
          ? Math.floor(DOWNLOAD_BUNDLE_CONFIG.maxFilesPerBundle / 2)
          : DOWNLOAD_BUNDLE_CONFIG.maxFilesPerBundle;
      const requestedLimit = Math.max(1, Math.min(maxTemplateCount, Math.floor(limit ?? 30)));
      const cleanKeyword = (keyword || "").trim();

      let targets: TemplateTargetItem[] = [];
      let warehouseTotal: number | null = null;

      if (resolvedScope === "specific_ids") {
        const ids = [...new Set((templateIds || []).map((id) => normalizeResourceId(id)).filter((x): x is string => Boolean(x)))].slice(
          0,
          maxTemplateCount
        );
        if (ids.length === 0) {
          return JSON.stringify({
            ok: false,
            code: "NO_TEMPLATE_IDS",
            message: "scope=specific_ids 时请提供至少 1 个有效的模板 ID。"
          });
        }
        targets = ids.map((id) => ({
          templateId: id,
          templateName: `模板_${id}`,
          datasetId: datasetId ? normalizeResourceId(datasetId) : null
        }));
      } else if (resolvedScope === "writable_datasets") {
        ctx.onTrace?.("[打包下载] 正在查询当前账号可上传数据集绑定的模板列表…");
        const dsRes = await withOneTransientRetry(() => ctx.api.getWritableDatasets(), ctx.signal);
        if (!dsRes.ok) {
          return JSON.stringify({
            ok: false,
            code: dsRes.code || "DATASET_LIST_FAILED",
            message: `查询可上传数据集失败（${dsRes.code || "UNKNOWN"}）。`
          });
        }
        const seenTpl = new Set<string>();
        const allBound: TemplateTargetItem[] = [];
        for (const ds of dsRes.datasets) {
          if (cleanKeyword && !ds.datasetName.includes(cleanKeyword) && !(ds.templateName || "").includes(cleanKeyword)) {
            continue;
          }
          let tid = ds.templateId;
          let tname = ds.templateName;
          if (!tid) {
            const det = await withOneTransientRetry(() => ctx.api.getDatasetDetail(ds.datasetId), ctx.signal);
            if (det.ok && det.detail) {
              tid = det.detail.templateId;
              tname = det.detail.templateName || tname;
            }
          }
          if (!tid || seenTpl.has(tid)) continue;
          seenTpl.add(tid);
          allBound.push({
            templateId: tid,
            templateName: tname || ds.datasetName || `模板_${tid}`,
            datasetId: ds.datasetId,
            datasetName: ds.datasetName
          });
        }
        warehouseTotal = allBound.length;
        targets = allBound.slice(safeOffset, safeOffset + requestedLimit);
      } else {
        ctx.onTrace?.(
          `[打包下载] 正在分页查询公开模板库${cleanKeyword ? `（关键词「${cleanKeyword}」）` : ""}：偏移 ${safeOffset}，目标 ${requestedLimit} 个…`
        );
        const wh = await fetchPublicTemplatesSlice(
          ctx.api,
          cleanKeyword,
          safeOffset,
          requestedLimit,
          ctx.signal
        );
        if (!wh.ok) {
          return JSON.stringify({
            ok: false,
            code: wh.code || "WAREHOUSE_QUERY_FAILED",
            message: `查询公开模板库失败（${wh.code || "UNKNOWN"}）。`
          });
        }
        warehouseTotal = wh.total;
        targets = wh.items;
      }

      if (targets.length === 0) {
        return JSON.stringify({
          ok: false,
          code: "EMPTY_RESULT",
          message: cleanKeyword
            ? `未在模板库中找到匹配关键词「${cleanKeyword}」的模板。`
            : "指定范围内未查询到任何模板。"
        });
      }

      ctx.onTrace?.(
        `[打包下载] 已锁定 ${targets.length} 个模板（格式=${resolvedFormat}，并发=${DOWNLOAD_BUNDLE_CONFIG.defaultConcurrency}），开始只读拉取…`
      );

      interface SlotResult {
        entries: Array<{ name: string; bytes: Uint8Array }>;
        items: DownloadArtifactItemSummary[];
      }

      const slotResults: Array<SlotResult | null> = new Array(targets.length).fill(null);
      let completedTargets = 0;
      let okCount = 0;
      let fallbackCount = 0;
      let failedCount = 0;
      let runningRawBytes = 0;
      let sizeLimitReached = false;
      const progressStep = targets.length <= 10 ? 2 : targets.length <= 40 ? 5 : 10;

      const resolveSchemaFallback = async (target: TemplateTargetItem, reason: string) => {
        if (target.rawTemplateJson && Object.keys(target.rawTemplateJson).length > 0) {
          return {
            name: target.templateName,
            bytes: buildSchemaFallbackJsonBytes(target, target.rawTemplateJson, reason)
          };
        }
        const det = await withOneTransientRetry(
          () => ctx.api.getTemplateDetail(target.templateId),
          ctx.signal
        );
        if (det.ok && det.template?.rawTemplateJson) {
          target.templateName = det.template.templateName || target.templateName;
          target.templateDescription = det.template.templateDescription ?? target.templateDescription;
          target.rawTemplateJson = det.template.rawTemplateJson;
          return {
            name: target.templateName,
            bytes: buildSchemaFallbackJsonBytes(target, det.template.rawTemplateJson, reason)
          };
        }
        return null;
      };

      const fetchOneFormat = async (
        target: TemplateTargetItem,
        idx: number,
        fmt: "json" | "xlsx",
        prefixDir: string
      ): Promise<{ entry?: { name: string; bytes: Uint8Array }; summary: DownloadArtifactItemSummary }> => {
        if (sizeLimitReached) {
          failedCount++;
          return {
            summary: {
              fileName: `${prefixDir}${buildTemplateEntryBase(target.templateName, target.templateId, idx)}.${fmt}`,
              sourceId: target.templateId,
              sourceName: target.templateName,
              format: fmt,
              byteLength: 0,
              status: "failed",
              note: "已达到单次打包体积上限（100 MB），已跳过"
            }
          };
        }

        const did = target.datasetId ?? (datasetId ? normalizeResourceId(datasetId) : null);

        // If scope=specific_ids, resolve templateName lazily when needed
        const dlRes = await withOneTransientRetry(
          () =>
            fmt === "xlsx"
              ? ctx.api.downloadExcelTemplate(target.templateId, did, target.templateName)
              : ctx.api.downloadJsonTemplate(target.templateId, did, target.templateName),
          ctx.signal
        );

        if (dlRes.ok && dlRes.base64) {
          const bytes = base64ToUint8Array(dlRes.base64);
          if (runningRawBytes + bytes.byteLength > DOWNLOAD_BUNDLE_CONFIG.maxBundleBytes) {
            sizeLimitReached = true;
            failedCount++;
            return {
              summary: {
                fileName: `${prefixDir}${buildTemplateEntryBase(target.templateName, target.templateId, idx)}.${fmt}`,
                sourceId: target.templateId,
                sourceName: target.templateName,
                format: fmt,
                byteLength: 0,
                status: "failed",
                note: "超出单次打包 100 MB 上限，已跳过"
              }
            };
          }
          runningRawBytes += bytes.byteLength;
          okCount++;
          // Hydrate placeholder `模板_<id>` name (from specific_ids) using real response filename, JSON template.name, or template detail
          const isPlaceholderName =
            !target.templateName ||
            target.templateName === `模板_${target.templateId}` ||
            target.templateName === `template_${target.templateId}`;
          if (isPlaceholderName) {
            let resolvedRealName = "";
            if (dlRes.fileName) {
              const stripped = dlRes.fileName
                .replace(/\.(?:json|xlsx|xls|zip)$/i, "")
                .replace(new RegExp(`[_-]${target.templateId}$`), "")
                .trim();
              if (stripped && !/^(?:template|数据模板|模板)(?:[_-]?\d+)?$/i.test(stripped)) {
                resolvedRealName = stripped;
              }
            }
            if (!resolvedRealName && fmt === "json" && bytes.byteLength <= 4 * 1024 * 1024) {
              try {
                const decoded = new TextDecoder("utf-8").decode(bytes);
                const nameMatch = /"template"\s*:\s*\{[\s\S]{0,400}?"name"\s*:\s*"([^"\\]{1,120})"/i.exec(decoded);
                if (nameMatch?.[1]?.trim()) {
                  resolvedRealName = nameMatch[1].trim();
                }
              } catch {
                // ignore
              }
            }
            if (!resolvedRealName) {
              const det = await ctx.api.getTemplateDetail(target.templateId).catch(() => null);
              if (det?.ok && det.template?.templateName) {
                resolvedRealName = det.template.templateName.trim();
              }
            }
            if (resolvedRealName) {
              target.templateName = resolvedRealName;
            }
          }
          const base = buildTemplateEntryBase(target.templateName, target.templateId, idx);
          const entryName = `${prefixDir}${base}.${fmt}`;
          return {
            entry: { name: entryName, bytes },
            summary: {
              fileName: entryName,
              sourceId: target.templateId,
              sourceName: target.templateName,
              format: fmt,
              byteLength: bytes.byteLength,
              status: "ok"
            }
          };
        }

        const errReason = dlRes.message || dlRes.code || "DOWNLOAD_FAILED";

        if (allowFallback) {
          const fb = await resolveSchemaFallback(
            target,
            `官方 ${fmt.toUpperCase()} 模板下载接口不可用（${errReason}），已自动降级导出 GET /template/${target.templateId} 完整 templateJson。`
          );
          if (fb) {
            if (runningRawBytes + fb.bytes.byteLength > DOWNLOAD_BUNDLE_CONFIG.maxBundleBytes) {
              sizeLimitReached = true;
              failedCount++;
              return {
                summary: {
                  fileName: `${prefixDir}${buildTemplateEntryBase(fb.name, target.templateId, idx)}.json`,
                  sourceId: target.templateId,
                  sourceName: fb.name,
                  format: "templateJson",
                  byteLength: 0,
                  status: "failed",
                  note: "超出单次打包 100 MB 上限，已跳过"
                }
              };
            }
            runningRawBytes += fb.bytes.byteLength;
            fallbackCount++;
            const base = buildTemplateEntryBase(fb.name, target.templateId, idx);
            const entryName = `${prefixDir}${base}${fmt === "xlsx" ? "_schema" : ""}.json`;
            return {
              entry: { name: entryName, bytes: fb.bytes },
              summary: {
                fileName: entryName,
                sourceId: target.templateId,
                sourceName: fb.name,
                format: "templateJson",
                byteLength: fb.bytes.byteLength,
                status: "fallback",
                note: `官方 ${fmt} 不可用（${dlRes.code || "ERR"}），已降级为 templateJson`
              }
            };
          }
        }

        failedCount++;
        return {
          summary: {
            fileName: `${prefixDir}${buildTemplateEntryBase(target.templateName, target.templateId, idx)}.${fmt}`,
            sourceId: target.templateId,
            sourceName: target.templateName,
            format: fmt,
            byteLength: 0,
            status: "failed",
            note: errReason
          }
        };
      };

      await runConcurrentPool(
        targets,
        DOWNLOAD_BUNDLE_CONFIG.defaultConcurrency,
        ctx.signal,
        async (target, idx) => {
          throwIfAborted(ctx.signal);
          const entries: Array<{ name: string; bytes: Uint8Array }> = [];
          const items: DownloadArtifactItemSummary[] = [];

          if (resolvedFormat === "both") {
            const jRes = await fetchOneFormat(target, idx, "json", "json/");
            if (jRes.entry) entries.push(jRes.entry);
            items.push(jRes.summary);
            throwIfAborted(ctx.signal);
            const xRes = await fetchOneFormat(target, idx, "xlsx", "xlsx/");
            if (xRes.entry) entries.push(xRes.entry);
            items.push(xRes.summary);
          } else {
            const one = await fetchOneFormat(target, idx, resolvedFormat, "");
            if (one.entry) entries.push(one.entry);
            items.push(one.summary);
          }

          slotResults[idx] = { entries, items };
          completedTargets++;
          if (completedTargets % progressStep === 0 || completedTargets === targets.length) {
            ctx.onTrace?.(
              `[打包下载] 已拉取模板 ${completedTargets}/${targets.length}（官方成功 ${okCount} · 降级 ${fallbackCount} · 失败 ${failedCount}）`
            );
          }
        }
      );

      throwIfAborted(ctx.signal);

      const usedPaths = new Set<string>(["_manifest.json"]);
      const zipEntries: Array<{ name: string; bytes: Uint8Array }> = [];
      const allItems: DownloadArtifactItemSummary[] = [];

      for (const slot of slotResults) {
        if (!slot) continue;
        for (const e of slot.entries) {
          const finalName = deduplicateZipPath(e.name, usedPaths);
          zipEntries.push({ name: finalName, bytes: e.bytes });
          const matchedSummary = slot.items.find((it) => it.fileName === e.name);
          if (matchedSummary) matchedSummary.fileName = finalName;
        }
        allItems.push(...slot.items);
      }

      if (zipEntries.length === 0) {
        return JSON.stringify({
          ok: false,
          code: "ALL_TEMPLATES_FAILED",
          message: `全部 ${targets.length} 个模板均拉取失败，请检查登录状态或网络连接。`,
          sampleErrors: allItems.slice(0, 5).map((i) => `${i.sourceId}: ${i.note}`)
        });
      }

      const defaultStem =
        resolvedScope === "public_warehouse"
          ? cleanKeyword
            ? `公开模板_${cleanKeyword}_${targets.length}个`
            : safeOffset > 0
              ? `公开模板_第${safeOffset + 1}至${safeOffset + targets.length}个`
              : `公开模板_前${targets.length}个`
          : resolvedScope === "writable_datasets"
            ? `我的数据集模板_${targets.length}个`
            : `指定模板_${targets.length}个`;
      const finalZipName = ensureZipExt(zipFileName || defaultStem, defaultStem);

      const manifestObj = {
        generatedAt: new Date().toISOString(),
        exportedBy: "材料数据多 Agent 上传助手 (materials-agents-tool)",
        scope: resolvedScope,
        keyword: cleanKeyword || null,
        offset: safeOffset,
        requestedLimit,
        warehouseTotal,
        format: resolvedFormat,
        fallbackToSchemaJson: allowFallback,
        totalIncludedFiles: zipEntries.length,
        okCount,
        fallbackCount,
        failedCount,
        sizeLimitReached,
        items: allItems
      };
      const manifestBytes = utf8Enc.encode(JSON.stringify(manifestObj, null, 2));
      const fullEntries = [{ name: "_manifest.json", bytes: manifestBytes }, ...zipEntries];
      const rawByteLength = fullEntries.reduce((acc, e) => acc + e.bytes.byteLength, 0);

      ctx.onTrace?.(`[打包下载] 正在压缩生成 ${finalZipName}（共 ${fullEntries.length} 个文件）…`);
      const zipBytes = await buildCompressedZip(fullEntries);

      const summaryParts: string[] = [`包含 ${zipEntries.length} 个模板文件 + _manifest.json`];
      if (okCount > 0) summaryParts.push(`官方下载 ${okCount}`);
      if (fallbackCount > 0) summaryParts.push(`templateJson 降级 ${fallbackCount}`);
      if (failedCount > 0) summaryParts.push(`失败跳过 ${failedCount}`);

      const savedMeta: DownloadArtifactMeta = await saveDownloadArtifact(
        {
          fileName: finalZipName,
          mimeType: "application/zip",
          rawByteLength,
          fileCount: fullEntries.length,
          okCount,
          fallbackCount,
          failedCount,
          summaryText: summaryParts.join(" · "),
          items: allItems.slice(0, MAX_CARD_ITEMS_PREVIEW),
          truncatedItems: allItems.length > MAX_CARD_ITEMS_PREVIEW
        },
        zipBytes
      );

      ctx.onArtifactCard({
        kind: "download_artifact",
        title: "打包下载已就绪",
        data: { artifact: savedMeta }
      });

      ctx.onTrace?.(
        `[打包下载] 完成：${finalZipName}（${(zipBytes.byteLength / 1024).toFixed(1)} KB，已缓存至本地 CacheStorage）`
      );

      return JSON.stringify({
        ok: true,
        artifactId: savedMeta.artifactId,
        fileName: savedMeta.fileName,
        zipByteLength: savedMeta.byteLength,
        rawByteLength: savedMeta.rawByteLength,
        templateCount: targets.length,
        includedTemplateFiles: zipEntries.length,
        totalZipEntries: fullEntries.length,
        okCount,
        fallbackCount,
        failedCount,
        warehouseTotal,
        sizeLimitReached,
        downloadCardAttached: true,
        hint: "下载按钮卡片已自动附加到本次回复下方，直接简明告知用户结果并提示点击下方按钮下载即可。"
      });
    },
    {
      name: "package_platform_templates_zip",
      description:
        "【只读自动打包工具】批量拉取材料平台公开模板库、当前账号可上传数据集绑定模板或指定 templateId 列表的模板文件，自动打包压缩为 .zip 并在聊天中生成一键下载链接卡片。默认导出 .json（若公开模板无 datasetId 导致官方下载接口不可用，自动无缝降级拉取 GET /template/{id} 原始 templateJson），并附 _manifest.json 清单。单次最多 200 个文件（format=both 时最多 100 个模板）。",
      schema: z.object({
        scope: z
          .enum(["public_warehouse", "writable_datasets", "specific_ids"])
          .optional()
          .describe("来源：public_warehouse=全站公开模板库(默认)，writable_datasets=当前账号可上传数据集绑定的模板，specific_ids=指定模板ID列表"),
        keyword: z.string().optional().describe("可选的模板名称关键词筛选（不填则按默认顺序拉取）"),
        offset: z.number().int().min(0).optional().describe("0-based 起始偏移量（例如前30个传 0，第31~60个传 30）"),
        limit: z.number().int().min(1).max(200).optional().describe("拉取模板数量，默认 30，最大 200（可一次打包全站 168 个公开模板）"),
        templateIds: z.array(z.string()).optional().describe("当 scope=specific_ids 时提供的 19 位模板 ID 字符串数组"),
        datasetId: z.string().optional().describe("可选的关联 datasetId"),
        format: z
          .enum(["json", "xlsx", "both"])
          .optional()
          .describe("目标格式：json(默认) / xlsx / both(分 json/ 与 xlsx/ 目录)"),
        fallbackToSchemaJson: z
          .boolean()
          .optional()
          .describe("官方下载接口失败时是否自动降级导出 templateJson（默认 true）"),
        zipFileName: z.string().optional().describe("可选的自定义 ZIP 文件名，如 公开模板_前30个.zip")
      })
    }
  );

  const exportReadonlyBundleTool = tool(
    async ({ archiveName, forceZip, includeResources, parseDiagnosticFileIds, customFiles }) => {
      throwIfAborted(ctx.signal);

      const used = new Set<string>();
      const entries: Array<{ name: string; bytes: Uint8Array }> = [];
      const items: DownloadArtifactItemSummary[] = [];
      let rawBytes = 0;
      let okCount = 0;
      let failedCount = 0;

      const addFile = (rawPath: string, bytes: Uint8Array, sourceName?: string, note?: string) => {
        if (entries.length >= DOWNLOAD_BUNDLE_CONFIG.maxFilesPerBundle) {
          failedCount++;
          items.push({
            fileName: rawPath,
            sourceName,
            byteLength: 0,
            status: "failed",
            note: `超过单次 ${DOWNLOAD_BUNDLE_CONFIG.maxFilesPerBundle} 个文件上限`
          });
          return;
        }
        if (rawBytes + bytes.byteLength > DOWNLOAD_BUNDLE_CONFIG.maxBundleBytes) {
          failedCount++;
          items.push({
            fileName: rawPath,
            sourceName,
            byteLength: 0,
            status: "failed",
            note: "超过单次 100 MB 体积上限"
          });
          return;
        }
        const safePath = deduplicateZipPath(sanitizeZipRelativePath(rawPath, "export.txt"), used);
        entries.push({ name: safePath, bytes });
        rawBytes += bytes.byteLength;
        okCount++;
        items.push({
          fileName: safePath,
          sourceName,
          byteLength: bytes.byteLength,
          status: "ok",
          note
        });
      };

      const resources = [...new Set(includeResources || [])];
      for (const kind of resources) {
        throwIfAborted(ctx.signal);
        if (kind === "writable_datasets") {
          ctx.onTrace?.("[导出打包] 正在拉取当前账号可上传数据集清单…");
          const res = await withOneTransientRetry(() => ctx.api.getWritableDatasets(), ctx.signal);
          if (res.ok) {
            addFile("writable_datasets.json", utf8Enc.encode(JSON.stringify(res.datasets, null, 2)), "可上传数据集");
            addFile(
              "writable_datasets.csv",
              rowsToUtf8BomCsv(
                ["datasetId", "datasetName", "templateId", "templateName", "catalogName", "dataCount", "dataVisibility", "deptName"],
                res.datasets as unknown as Array<Record<string, unknown>>
              ),
              "可上传数据集(CSV)"
            );
          } else {
            failedCount++;
            items.push({ fileName: "writable_datasets.json", byteLength: 0, status: "failed", note: res.code });
          }
        } else if (kind === "passed_datasets") {
          ctx.onTrace?.("[导出打包] 正在拉取全站公开数据集清单…");
          const collected: Array<Record<string, unknown>> = [];
          const seen = new Set<string>();
          for (let page = 1; page <= 10 && collected.length < 200; page++) {
            const res = await withOneTransientRetry(() => ctx.api.getPlatformPassedDatasets(page, 50), ctx.signal);
            if (!res.ok || res.datasets.length === 0) break;
            for (const d of res.datasets) {
              if (seen.has(d.datasetId)) continue;
              seen.add(d.datasetId);
              collected.push(d as unknown as Record<string, unknown>);
            }
            if (res.total > 0 && seen.size >= res.total) break;
          }
          addFile("passed_datasets.json", utf8Enc.encode(JSON.stringify(collected, null, 2)), "全站公开数据集");
          addFile(
            "passed_datasets.csv",
            rowsToUtf8BomCsv(
              ["datasetId", "datasetName", "templateId", "templateName", "catalogName", "dataCount", "deptName"],
              collected
            ),
            "全站公开数据集(CSV)"
          );
        } else if (kind === "template_warehouse_index") {
          ctx.onTrace?.("[导出打包] 正在拉取全站公开模板库目录索引…");
          const wh = await fetchPublicTemplatesSlice(ctx.api, "", 0, 200, ctx.signal);
          if (wh.ok) {
            const rows = wh.items.map((t, i) => ({
              index: i + 1,
              templateId: t.templateId,
              templateName: t.templateName,
              templateDescription: t.templateDescription || ""
            }));
            addFile("template_warehouse_index.json", utf8Enc.encode(JSON.stringify(rows, null, 2)), "公开模板目录");
            addFile(
              "template_warehouse_index.csv",
              rowsToUtf8BomCsv(["index", "templateId", "templateName", "templateDescription"], rows),
              "公开模板目录(CSV)"
            );
          } else {
            failedCount++;
            items.push({ fileName: "template_warehouse_index.json", byteLength: 0, status: "failed", note: wh.code });
          }
        } else if (kind === "upload_history") {
          ctx.onTrace?.("[导出打包] 正在拉取上传/下载历史记录…");
          const allRows: Record<string, unknown>[] = [];
          for (let page = 1; page <= 4 && allRows.length < 200; page++) {
            const res = await withOneTransientRetry(() => ctx.api.getUploadHistory(page, 50), ctx.signal);
            if (!res.ok || res.rows.length === 0) break;
            allRows.push(...res.rows);
            if (res.total > 0 && allRows.length >= res.total) break;
          }
          addFile("upload_history.json", utf8Enc.encode(JSON.stringify(allRows, null, 2)), "上传历史");
          const csvRows = allRows.map((r) => ({
            id: r.id ?? "",
            fileId: r.fileId ?? "",
            fileName: r.originalFileName ?? r.fileName ?? "",
            uploadPhase: r.uploadPhase ?? r.phase ?? "",
            operateResult: r.operateResult ?? "",
            failureReason: r.failureReason ?? r.resolveResult ?? "",
            createTime: r.createTime ?? ""
          }));
          addFile(
            "upload_history.csv",
            rowsToUtf8BomCsv(["id", "fileId", "fileName", "uploadPhase", "operateResult", "failureReason", "createTime"], csvRows),
            "上传历史(CSV)"
          );
        }
      }

      const diagIds = [...new Set((parseDiagnosticFileIds || []).map((id) => normalizeResourceId(id)).filter((x): x is string => Boolean(x)))].slice(
        0,
        30
      );
      if (diagIds.length > 0) {
        ctx.onTrace?.(`[导出打包] 正在拉取 ${diagIds.length} 个任务的解析报错明细与日志…`);
        await runConcurrentPool(diagIds, DOWNLOAD_BUNDLE_CONFIG.defaultConcurrency, ctx.signal, async (fid) => {
          const bundle = await ctx.api.collectParseDiagnostics(fid);
          if (bundle.ok) {
            addFile(
              `diagnostics/${fid}_diagnostics.json`,
              utf8Enc.encode(JSON.stringify(bundle, null, 2)),
              `报错诊断 ${fid}`
            );
            if (bundle.errorItems.length > 0) {
              addFile(
                `diagnostics/${fid}_errors.csv`,
                rowsToUtf8BomCsv(
                  ["rowIndex", "fieldName", "errorType", "errorMessage"],
                  bundle.errorItems as unknown as Array<Record<string, unknown>>
                ),
                `报错明细 ${fid}`
              );
            }
            if (bundle.logExcerpt) {
              addFile(`diagnostics/${fid}_parse.log`, utf8Enc.encode(bundle.logExcerpt), `解析日志 ${fid}`);
            }
          } else {
            failedCount++;
            items.push({
              fileName: `diagnostics/${fid}_diagnostics.json`,
              sourceId: fid,
              byteLength: 0,
              status: "failed",
              note: bundle.notes.join("；") || "未获取到诊断数据"
            });
          }
        });
        throwIfAborted(ctx.signal);
      }

      for (const cf of (customFiles || []).slice(0, 50)) {
        throwIfAborted(ctx.signal);
        const text = String(cf.content ?? "");
        const isCsv = cf.fileName.toLowerCase().endsWith(".csv");
        const bytes = utf8Enc.encode(isCsv && !text.startsWith("\uFEFF") ? `\uFEFF${text}` : text);
        addFile(cf.fileName, bytes, "AI 生成文件");
      }

      if (entries.length === 0) {
        return JSON.stringify({
          ok: false,
          code: "NO_FILES_TO_EXPORT",
          message: "未生成任何可导出文件，请指定 includeResources、parseDiagnosticFileIds 或 customFiles。"
        });
      }

      const shouldZip = Boolean(forceZip) || entries.length > 1 || (archiveName || "").toLowerCase().endsWith(".zip");
      let finalBytes: Uint8Array;
      let finalFileName: string;
      let finalMime: string;
      let totalFileCount = entries.length;
      let totalRawBytes = rawBytes;

      if (shouldZip) {
        finalFileName = ensureZipExt(archiveName || "平台数据导出包.zip", "平台数据导出包");
        finalMime = "application/zip";
        const manifestBytes = utf8Enc.encode(
          JSON.stringify(
            {
              generatedAt: new Date().toISOString(),
              exportedBy: "materials-agents-tool",
              okCount,
              failedCount,
              items
            },
            null,
            2
          )
        );
        const allEntries = used.has("_manifest.json")
          ? entries
          : [{ name: "_manifest.json", bytes: manifestBytes }, ...entries];
        totalFileCount = allEntries.length;
        totalRawBytes = allEntries.reduce((acc, e) => acc + e.bytes.byteLength, 0);
        finalBytes = await buildCompressedZip(allEntries);
      } else {
        const only = entries[0];
        finalFileName = sanitizeDownloadFilename(archiveName || only.name);
        finalMime = guessMimeType(finalFileName, customFiles?.[0]?.mimeType);
        finalBytes = only.bytes;
      }

      const savedMeta = await saveDownloadArtifact(
        {
          fileName: finalFileName,
          mimeType: finalMime,
          rawByteLength: totalRawBytes,
          fileCount: totalFileCount,
          okCount,
          fallbackCount: 0,
          failedCount,
          summaryText: shouldZip
            ? `包含 ${entries.length} 个导出文件（成功 ${okCount}${failedCount > 0 ? ` · 失败 ${failedCount}` : ""}）`
            : `单文件导出就绪`,
          items: items.slice(0, MAX_CARD_ITEMS_PREVIEW),
          truncatedItems: items.length > MAX_CARD_ITEMS_PREVIEW
        },
        finalBytes
      );

      ctx.onArtifactCard({
        kind: "download_artifact",
        title: shouldZip ? "打包下载已就绪" : "文件导出已就绪",
        data: { artifact: savedMeta }
      });

      ctx.onTrace?.(`[导出打包] 完成：${finalFileName}（${(finalBytes.byteLength / 1024).toFixed(1)} KB）`);

      return JSON.stringify({
        ok: true,
        artifactId: savedMeta.artifactId,
        fileName: savedMeta.fileName,
        byteLength: savedMeta.byteLength,
        rawByteLength: savedMeta.rawByteLength,
        fileCount: savedMeta.fileCount,
        okCount,
        failedCount,
        downloadCardAttached: true,
        hint: "下载按钮卡片已自动附加到本次回复下方，直接简明告知用户点击下载即可。"
      });
    },
    {
      name: "export_readonly_bundle",
      description:
        "【只读通用导出打包工具】导出平台只读资源（可上传数据集清单、全站公开数据集清单、公开模板目录索引、上传历史、解析报错明细与日志）和/或模型生成的文本/JSON/CSV/Markdown 文件。单文件直接生成下载链接，多文件或 forceZip=true 时自动压缩为 .zip 下载包并附在回复下方。",
      schema: z.object({
        archiveName: z.string().describe("下载文件名，例如 上传历史与报错日志.zip 或 模板汇总.csv"),
        forceZip: z.boolean().optional().describe("即使只有 1 个文件也强制打成 .zip"),
        includeResources: z
          .array(
            z.enum([
              "writable_datasets",
              "passed_datasets",
              "template_warehouse_index",
              "upload_history"
            ])
          )
          .optional()
          .describe("要自动拉取并附带（含 JSON 与 Excel 兼容 UTF-8 BOM CSV）的平台只读资源"),
        parseDiagnosticFileIds: z
          .array(z.string())
          .optional()
          .describe("要批量拉取解析报错明细与原始日志的上传任务 fileId 列表（最多 30 个）"),
        customFiles: z
          .array(
            z.object({
              fileName: z.string().describe("包内相对路径文件名，如 report.md 或 summary.json"),
              content: z.string().describe("UTF-8 文本内容"),
              mimeType: z.string().optional()
            })
          )
          .optional()
          .describe("模型自行整理生成的任意文本/JSON/CSV/Markdown 文件")
      })
    }
  );

  return [packageTemplatesTool, exportReadonlyBundleTool] as const;
}
