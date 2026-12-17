import {
  API_BASE_URL,
  TARGET_ORIGIN,
  TOKEN_COOKIE_NAME,
  TOKEN_COOKIE_URL,
  UPLOAD_CONFIG,
  type AuthStatusResult,
  type CatalogNode,
  type ParseDiagnosticsBundle,
  type ParseErrorDetailItem,
  type PlatformUserInfo
} from "../shared/constants.js";
import { base64ToUint8Array, uint8ArrayToBase64 } from "../shared/chunk-ipc.js";
import { normalizeResourceId, parseIdArrayField, parseLosslessJson } from "../shared/lossless-json.js";
import {
  buildDatasetSavePayload,
  flattenSelectableProductNodes,
  flattenSelectableScientificLeaves,
  normalizeDatasetDraftIR,
  type DatasetDesignDraftIR,
  type DatasetTagTypeGroup,
  type DatasetTemplateOption,
  type ProductSelectableOption
} from "../shared/dataset-builder.js";
import {
  buildTemplateSavePayload,
  resolveTopLevelTemplateTagFromTree,
  stripTemplateTagSuffix,
  type TemplateDesignDraftIR,
  type TemplateParentTagOption
} from "../shared/template-builder.js";
import {
  normalizeTemplateRoot,
  parseTemplateJsonSummary,
  sanitizeDownloadFilename,
  type ParsedTemplateSummary
} from "../shared/template-schema.js";

export interface PlatformDatasetItem {
  datasetId: string;
  datasetName: string;
  templateId: string | null;
  templateName: string | null;
  catalogIds: string[];
  catalogName: string | null;
  dataVisibility: string | null;
  dataCount: number | null;
  reviewStatus: string | null;
  deptName: string | null;
  writable: boolean;
}

export interface PlatformDatasetDetail extends PlatformDatasetItem {
  datasetSummary: string | null;
  tagNames: string[];
  tagIds?: string[];
  directoryIds: string[];
  industryClassificationIds?: string[];
  cover?: string | null;
  isConsent?: string | null;
  disableStatus?: string | null;
  createBy?: string | null;
  createTime?: string | null;
}

export interface PlatformTemplateItem {
  templateId: string;
  templateName: string;
  templateDescription: string | null;
  templateType: string | null;
  visibility?: string | null;
  reviewStatus?: string | null;
  disableStatus?: string | null;
  isConsent?: string | null;
  directoryIds?: string[];
  directoryName?: string | null;
  createBy?: string | null;
  createTime?: string | null;
  sourceScope?: "mine_private" | "mine_public" | "public_warehouse";
  summary: ParsedTemplateSummary;
  rawTemplateJson?: Record<string, unknown> | null;
}

export interface PlatformWriteActionResult {
  ok: boolean;
  code?: string;
  message: string;
  data?: unknown;
}

export interface DownloadedTemplateFile {
  ok: boolean;
  fileName?: string;
  mimeType?: string;
  base64?: string;
  byteLength?: number;
  code?: string;
  message?: string;
}

export interface OnlineFormWriteResult {
  ok: boolean;
  recordId?: string | null;
  raw?: Record<string, unknown>;
  code?: string;
  message?: string;
}

export interface UploadedAttachmentResult {
  ok: boolean;
  fileName?: string | null;
  url?: string | null;
  originalFilename?: string | null;
  code?: string;
  message?: string;
}

export interface PlatformApiOptions {
  fetchImpl?: typeof fetch;
  getTokenImpl?: () => Promise<string | null>;
}

/**
 * Reads database-code-Token strictly inside the trusted extension service worker.
 * Never returns or logs the raw token value outside this module.
 */
async function readPlatformCookieToken(): Promise<string | null> {
  if (typeof chrome === "undefined" || !chrome.cookies?.get) return null;
  try {
    const cookie = await chrome.cookies.get({
      url: TOKEN_COOKIE_URL,
      name: TOKEN_COOKIE_NAME
    });
    if (cookie?.value && cookie.value.trim().length > 0) {
      return cookie.value.trim();
    }
    const fallback = await chrome.cookies.get({
      url: `${TARGET_ORIGIN}/`,
      name: TOKEN_COOKIE_NAME
    });
    return fallback?.value?.trim() || null;
  } catch {
    return null;
  }
}

export async function getSessionFingerprint(options?: PlatformApiOptions): Promise<string> {
  const token = await (options?.getTokenImpl ? options.getTokenImpl() : readPlatformCookieToken());
  if (!token) return "anonymous";
  const bytes = new TextEncoder().encode(token);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Matches the platform frontend's Axios tansParams serialization for arrays,
 * e.g. { catalogId: ["123"] } -> "catalogId%5B0%5D=123"
 */
export function serializePlatformQuery(params: Record<string, unknown>): string {
  const parts: string[] = [];
  for (const [key, value] of Object.entries(params)) {
    if (value == null || value === "") continue;
    if (Array.isArray(value)) {
      value.forEach((item, index) => {
        if (item != null && item !== "") {
          parts.push(`${encodeURIComponent(`${key}[${index}]`)}=${encodeURIComponent(String(item))}`);
        }
      });
    } else {
      parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`);
    }
  }
  return parts.join("&");
}

export interface PrecheckUploadResult {
  ok: boolean;
  isResume: boolean;
  uploaded: number[];
  needMerge: boolean;
  skipUpload: boolean;
  mismatchFlag: boolean;
  code?: string;
  message?: string;
}

export interface UploadChunkParams {
  blob: Blob;
  fileName: string;
  chunkNumber: number; // 1-based
  chunkSize: number;
  currentChunkSize: number;
  identifier: string;
  totalChunks: number;
  totalSize: number;
  fileId?: string | null;
  templateId: string;
  datasetId: string;
  sample: "0" | "1";
  taskType?: "dataset";
  directoryId?: string | null;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface UploadChunkResult {
  ok: boolean;
  fileId: string | null;
  mismatchFlag: boolean;
  pauseFlag: boolean;
  breakFlag: boolean;
  aborted?: boolean;
  code?: string;
  message?: string;
}

export interface MergeChunksParams {
  fileId: string;
  fileName: string;
  identifier: string;
  totalSize: number;
  templateId: string;
  datasetId: string;
  sample: "0" | "1";
  taskType?: "dataset";
  directoryId?: string | null;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface RemoteProgressEntry {
  fileId: string;
  historyRecordId: string | null;
  phase: string | null;
  uploadProgress: number | null;
  resolveProgress: number | null;
  progress: number | null;
  failureReason: string | null;
  fileName: string | null;
}

function buildTimedSignal(
  timeoutMs: number,
  external?: AbortSignal
): {
  signal: AbortSignal;
  cleanup: () => void;
  wasExternalAbort: () => boolean;
  wasTimedOut: () => boolean;
} {
  const controller = new AbortController();
  let externalAborted = Boolean(external?.aborted);
  let timedOut = false;
  if (externalAborted) {
    controller.abort(external?.reason ?? "aborted");
  }
  const onExternalAbort = () => {
    externalAborted = true;
    controller.abort(external?.reason ?? "aborted");
  };
  external?.addEventListener("abort", onExternalAbort, { once: true });
  const timer = setTimeout(() => {
    if (!externalAborted) {
      timedOut = true;
    }
    controller.abort("timeout");
  }, Math.max(1000, timeoutMs));
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      external?.removeEventListener("abort", onExternalAbort);
    },
    wasExternalAbort: () => externalAborted,
    wasTimedOut: () => timedOut
  };
}

function toFinitePercent(raw: unknown): number | null {
  if (raw == null || raw === "") return null;
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.min(100, n));
}

function normalizeRemoteProgress(fileIdFallback: string, raw: Record<string, unknown>): RemoteProgressEntry {
  const rawPhase = raw.phase ?? raw.uploadPhase;
  const fileId = normalizeResourceId(raw.fileId) || fileIdFallback;
  const historyRecordId = normalizeResourceId(raw.id ?? raw.historyId);
  const failureReason =
    typeof raw.failureReason === "string" && raw.failureReason.trim()
      ? raw.failureReason.trim()
      : typeof raw.errorMessage === "string" && raw.errorMessage.trim()
        ? raw.errorMessage.trim()
        : typeof raw.resolveResult === "string" &&
            raw.resolveResult.trim() &&
            String(rawPhase) === "6"
          ? raw.resolveResult.trim()
          : null;
  return {
    fileId,
    historyRecordId,
    phase: rawPhase != null && String(rawPhase).trim() !== "" ? String(rawPhase).trim() : null,
    uploadProgress: toFinitePercent(raw.uploadProgress),
    resolveProgress: toFinitePercent(raw.resolveProgress ?? raw.parseProgress),
    progress: toFinitePercent(raw.progress),
    failureReason,
    fileName:
      typeof raw.originalFileName === "string"
        ? raw.originalFileName
        : typeof raw.fileName === "string"
          ? raw.fileName
          : null
  };
}

export class PlatformApiClient {
  private readonly fetchFn: typeof fetch;
  private readonly getTokenFn: () => Promise<string | null>;

  constructor(options: PlatformApiOptions = {}) {
    this.fetchFn = options.fetchImpl || ((...args) => globalThis.fetch(...args));
    this.getTokenFn = options.getTokenImpl || readPlatformCookieToken;
  }

  private async requestJson<T = Record<string, unknown>>(
    path: string,
    init: {
      method?: string;
      query?: Record<string, unknown>;
      body?: BodyInit | null;
      timeoutMs?: number;
      signal?: AbortSignal;
    } = {}
  ): Promise<
    | { ok: true; data: T }
    | { ok: false; code: string; httpStatus?: number; message?: string; aborted?: boolean }
  > {
    const token = await this.getTokenFn();
    if (!token) {
      return { ok: false, code: "AUTH_REQUIRED", message: "未检测到登录凭证，请先在平台登录。" };
    }
    if (!path.startsWith("/") || path.startsWith("//")) {
      return { ok: false, code: "INVALID_API_PATH" };
    }

    const qs = init.query ? serializePlatformQuery(init.query) : "";
    const url = `${API_BASE_URL}${path}${qs ? (path.includes("?") ? "&" : "?") + qs : ""}`;
    if (!url.startsWith(`${TARGET_ORIGIN}/dynamics/`)) {
      return { ok: false, code: "INVALID_API_PATH" };
    }

    const headers = new Headers({
      Authorization: `Bearer ${token}`,
      Accept: "application/json"
    });
    if (typeof init.body === "string") {
      headers.set("Content-Type", "application/json; charset=utf-8");
    }

    const timed = buildTimedSignal(init.timeoutMs ?? 20_000, init.signal);
    try {
      const response = await this.fetchFn(url, {
        method: init.method || "GET",
        headers,
        body: init.body ?? undefined,
        credentials: "omit",
        cache: "no-store",
        redirect: "error",
        signal: timed.signal
      });

      const rawText = await response.text();
      let payload: Record<string, unknown> | null = null;
      try {
        payload = parseLosslessJson<Record<string, unknown>>(rawText);
      } catch {
        payload = null;
      }

      const businessCode = payload?.code != null ? String(payload.code) : null;
      if (response.status === 401 || businessCode === "401") {
        return {
          ok: false,
          code: "TOKEN_EXPIRED",
          httpStatus: response.status,
          message: "登录已过期，请刷新页面重新登录。"
        };
      }
      if (!response.ok) {
        return {
          ok: false,
          code: `HTTP_${response.status}`,
          httpStatus: response.status,
          message:
            typeof payload?.msg === "string"
              ? payload.msg.slice(0, 240)
              : `HTTP ${response.status}`
        };
      }
      if (!payload) {
        return { ok: false, code: "INVALID_JSON_RESPONSE", httpStatus: response.status };
      }
      if (businessCode && businessCode !== "200" && businessCode !== "0") {
        return {
          ok: false,
          code: "API_BUSINESS_ERROR",
          httpStatus: response.status,
          message:
            typeof payload.msg === "string"
              ? payload.msg.slice(0, 240)
              : `业务错误 ${businessCode}`
        };
      }
      return { ok: true, data: payload as T };
    } catch (error) {
      if (timed.wasExternalAbort()) {
        return { ok: false, code: "ABORTED", aborted: true, message: "请求已取消或暂停" };
      }
      const name = (error as { name?: string })?.name;
      const isTimeout = timed.wasTimedOut() || name === "TimeoutError" || name === "AbortError";
      return {
        ok: false,
        code: isTimeout ? "REQUEST_TIMEOUT" : "NETWORK_ERROR",
        message: isTimeout
          ? "请求超时，请稍后重试"
          : error instanceof Error
            ? error.message.slice(0, 180)
            : "网络请求异常"
      };
    } finally {
      timed.cleanup();
    }
  }

  private async requestText(
    path: string,
    init: { query?: Record<string, unknown>; timeoutMs?: number; maxChars?: number } = {}
  ): Promise<{ ok: true; text: string } | { ok: false; code: string; message?: string }> {
    const token = await this.getTokenFn();
    if (!token) {
      return { ok: false, code: "AUTH_REQUIRED", message: "未检测到登录凭证，请先在平台登录。" };
    }
    if (!path.startsWith("/") || path.startsWith("//")) {
      return { ok: false, code: "INVALID_API_PATH" };
    }
    const qs = init.query ? serializePlatformQuery(init.query) : "";
    const url = `${API_BASE_URL}${path}${qs ? (path.includes("?") ? "&" : "?") + qs : ""}`;
    if (!url.startsWith(`${TARGET_ORIGIN}/dynamics/`)) {
      return { ok: false, code: "INVALID_API_PATH" };
    }
    const timed = buildTimedSignal(init.timeoutMs ?? 20_000);
    try {
      const response = await this.fetchFn(url, {
        method: "GET",
        headers: new Headers({
          Authorization: `Bearer ${token}`,
          Accept: "text/plain, application/json, */*"
        }),
        credentials: "omit",
        cache: "no-store",
        redirect: "error",
        signal: timed.signal
      });
      const raw = await response.text();
      if (response.status === 401) {
        return { ok: false, code: "TOKEN_EXPIRED", message: "登录已过期" };
      }
      if (!response.ok) {
        return { ok: false, code: `HTTP_${response.status}` };
      }
      const maxChars = init.maxChars ?? 16_000;
      // Some Spring endpoints return JSON wrapper { code: 200, data: "log text" }
      const trimmed = raw.trim();
      if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
        try {
          const parsed = parseLosslessJson<Record<string, unknown>>(trimmed);
          const code = parsed.code != null ? String(parsed.code) : "200";
          if (code === "401") return { ok: false, code: "TOKEN_EXPIRED" };
          if (code !== "200" && code !== "0") {
            return {
              ok: false,
              code: "API_BUSINESS_ERROR",
              message: typeof parsed.msg === "string" ? parsed.msg : `业务错误 ${code}`
            };
          }
          if (typeof parsed.data === "string") {
            return { ok: true, text: parsed.data.slice(0, maxChars) };
          }
        } catch {
          // Treat as raw plain text log
        }
      }
      return { ok: true, text: raw.slice(0, maxChars) };
    } catch (error) {
      const name = (error as { name?: string })?.name;
      const isTimeout = timed.wasTimedOut() || name === "TimeoutError" || name === "AbortError";
      return {
        ok: false,
        code: isTimeout ? "REQUEST_TIMEOUT" : "NETWORK_ERROR"
      };
    } finally {
      timed.cleanup();
    }
  }

  async getAuthStatus(): Promise<AuthStatusResult> {
    const res = await this.requestJson<Record<string, unknown>>("/getInfo", { timeoutMs: 12_000 });
    if (!res.ok) {
      return { ok: res.code === "AUTH_REQUIRED" || res.code === "TOKEN_EXPIRED", authorized: false, user: null, code: res.code };
    }
    const u = (res.data.user || {}) as Record<string, unknown>;
    const dept = (u.dept || {}) as Record<string, unknown>;
    const user: PlatformUserInfo = {
      userId: String(u.userId ?? ""),
      userName: String(u.userName ?? ""),
      nickName: String(u.nickName ?? u.userName ?? ""),
      deptId: dept.deptId != null ? String(dept.deptId) : u.deptId != null ? String(u.deptId) : null,
      deptName: typeof dept.deptName === "string" ? dept.deptName : null,
      roles: Array.isArray(res.data.roles) ? res.data.roles.map(String) : []
    };
    return { ok: true, authorized: Boolean(user.userName || user.userId), user };
  }

  async getCatalogTree(): Promise<{
    ok: boolean;
    tree: CatalogNode[];
    pathById: Record<string, string[]>;
    code?: string;
  }> {
    const res = await this.requestJson<{ data?: unknown[] }>("/catalogtable/tree");
    if (!res.ok) return { ok: false, tree: [], pathById: {}, code: res.code };

    const pathById: Record<string, string[]> = {};
    const normalizeNode = (raw: unknown, ancestors: string[]): CatalogNode | null => {
      if (!raw || typeof raw !== "object") return null;
      const r = raw as Record<string, unknown>;
      const id = normalizeResourceId(r.id);
      const name = typeof r.name === "string" ? r.name.trim() : "";
      if (!id || !name) return null;
      const pathNames = [...ancestors, name];
      pathById[id] = pathNames;
      const children = Array.isArray(r.children)
        ? r.children.map((c) => normalizeNode(c, pathNames)).filter((c): c is CatalogNode => Boolean(c))
        : [];
      return {
        id,
        name,
        level: typeof r.level === "number" ? r.level : undefined,
        parentId: normalizeResourceId(r.parentId),
        datasetCount: typeof r.datasetCount === "number" ? r.datasetCount : undefined,
        templateCount: typeof r.templateCount === "number" ? r.templateCount : undefined,
        pathNames,
        children: children.length ? children : undefined
      };
    };

    const rawList = Array.isArray(res.data.data) ? res.data.data : [];
    const tree = rawList
      .map((item) => normalizeNode(item, []))
      .filter((item): item is CatalogNode => Boolean(item));
    return { ok: true, tree, pathById };
  }

  /**
   * Read-only fetch matching Step 1 (`基础设置`) `模板标签` dropdown (`GET /dynamics/catalogtable/getParent`).
   * The platform renders ONLY the returned top-level rows formatted as `${name}-通用`.
   * Falls back to top-level roots of `/catalogtable/tree` only when `/getParent` fails or returns non-array data.
   */
  async getTemplateParentTags(): Promise<{
    ok: boolean;
    tags: TemplateParentTagOption[];
    tree: CatalogNode[];
  }> {
    const collectDescendants = (nodes: CatalogNode[] | undefined, bucket: string[]) => {
      if (!Array.isArray(nodes)) return;
      for (const n of nodes) {
        if (n.name) bucket.push(n.name);
        collectDescendants(n.children, bucket);
      }
    };

    const [parentRes, treeRes] = await Promise.all([
      this.requestJson<{ data?: unknown }>("/catalogtable/getParent").catch(() => null),
      this.getCatalogTree().catch(() => ({ ok: false, tree: [] as CatalogNode[], pathById: {} }))
    ]);
    const tree = treeRes.ok ? treeRes.tree : [];
    const descendantsById = new Map<string, string[]>();
    for (const root of tree) {
      const subs: string[] = [];
      collectDescendants(root.children, subs);
      if (subs.length > 0) descendantsById.set(root.id, subs);
    }

    const rawParents = parentRes?.ok && Array.isArray(parentRes.data?.data) ? parentRes.data.data : [];
    const tags: TemplateParentTagOption[] = [];
    const seen = new Set<string>();
    for (const raw of rawParents) {
      if (!raw || typeof raw !== "object") continue;
      const r = raw as Record<string, unknown>;
      const id = normalizeResourceId(r.id);
      const baseName = stripTemplateTagSuffix(typeof r.name === "string" ? r.name : "");
      if (!id || !baseName || seen.has(id)) continue;
      seen.add(id);
      const subs: string[] = [...(descendantsById.get(id) || [])];
      if (subs.length === 0 && Array.isArray(r.children)) {
        const stack = [...r.children];
        while (stack.length > 0) {
          const item = stack.shift();
          if (!item || typeof item !== "object") continue;
          const obj = item as Record<string, unknown>;
          if (typeof obj.name === "string" && obj.name.trim()) subs.push(obj.name.trim());
          if (Array.isArray(obj.children)) stack.push(...obj.children);
        }
      }
      tags.push({
        id,
        name: baseName,
        label: `${baseName}-通用`,
        ...(subs.length > 0 ? { subKeywords: subs } : {})
      });
    }

    if (tags.length === 0 && tree.length > 0) {
      for (const root of tree) {
        const baseName = stripTemplateTagSuffix(root.name);
        if (!root.id || !baseName || seen.has(root.id)) continue;
        seen.add(root.id);
        const subs = descendantsById.get(root.id);
        tags.push({
          id: root.id,
          name: baseName,
          label: `${baseName}-通用`,
          ...(subs && subs.length > 0 ? { subKeywords: subs } : {})
        });
      }
    }

    return { ok: tags.length > 0 || Boolean(parentRes?.ok || treeRes.ok), tags, tree };
  }

  /**
   * Resolves a template tag ID/name (including level-2/3 child catalog nodes from legacy drafts)
   * strictly up the catalog tree to the corresponding platform top-level parent tag.
   */
  async resolveTopLevelTemplateTag(params: {
    directoryId?: string | null;
    directoryName?: string | null;
  }): Promise<{
    ok: boolean;
    tag: TemplateParentTagOption | null;
    mappedFrom: { id?: string; name: string } | null;
  }> {
    const cleanId = typeof params.directoryId === "string" ? params.directoryId.trim() : "";
    const cleanName = typeof params.directoryName === "string" ? params.directoryName.trim() : "";
    if (!cleanId && !cleanName) return { ok: true, tag: null, mappedFrom: null };
    const { ok, tags, tree } = await this.getTemplateParentTags();
    if (!ok) return { ok: false, tag: null, mappedFrom: null };
    const hit = resolveTopLevelTemplateTagFromTree({
      directoryId: cleanId,
      directoryName: cleanName,
      parentTags: tags,
      catalogTree: tree
    });
    return {
      ok: true,
      tag: hit ? { id: hit.tag.id, name: hit.tag.name, label: hit.tag.label } : null,
      mappedFrom: hit?.mappedFrom || null
    };
  }

  /**
   * Read-only product classification tree for `/create/create-data-set` (`ProductClassificationDialog`),
   * filtered to nodes matching the platform's selectability rule (dotted code depth > 2 or leaf).
   */
  async getProductClassificationTree(): Promise<{
    ok: boolean;
    options: ProductSelectableOption[];
    code?: string;
  }> {
    const res = await this.requestJson<{ data?: unknown }>("/classificationCatalogue/getCatalogueTree", {
      query: {
        industryClassificationName: "",
        industryName: "",
        productsServices: "",
        obtainerStatus: "1"
      },
      timeoutMs: 25_000
    });
    if (!res.ok) return { ok: false, options: [], code: res.code };
    const rawList = Array.isArray(res.data?.data) ? res.data.data : [];
    return { ok: true, options: flattenSelectableProductNodes(rawList) };
  }

  /**
   * Read-only dictionary code lookup for dataset `dataSource` (`GET /dynamics/dict/getItemList/3`),
   * matching the sole enabled option `dictItemName === "数据集"`.
   */
  async getDatasetDataSourceCode(): Promise<{ ok: boolean; codeValue: string; code?: string }> {
    const res = await this.requestJson<{ data?: unknown }>("/dict/getItemList/3");
    if (!res.ok) return { ok: false, codeValue: "", code: res.code };
    const list = Array.isArray(res.data?.data) ? res.data.data : [];
    for (const raw of list) {
      if (!raw || typeof raw !== "object") continue;
      const r = raw as Record<string, unknown>;
      const label = String(r.dictItemName ?? r.name ?? r.label ?? r.dictLabel ?? "").trim();
      if (label === "数据集") {
        const val = String(r.code ?? r.dictValue ?? r.value ?? "").trim();
        if (val) return { ok: true, codeValue: val };
      }
    }
    return { ok: false, codeValue: "", code: "DATASOURCE_NOT_FOUND" };
  }

  /**
   * Read-only available template list accepted by `/create/create-data-set`
   * (`POST /dynamics/template/getTemplateByDirectory`).
   */
  async getTemplatesByDirectory(
    directoryIds: string[] = []
  ): Promise<{ ok: boolean; templates: DatasetTemplateOption[]; code?: string }> {
    const res = await this.requestJson<{ data?: unknown; rows?: unknown }>(
      "/template/getTemplateByDirectory",
      {
        method: "POST",
        body: JSON.stringify(directoryIds)
      }
    );
    if (!res.ok) return { ok: false, templates: [], code: res.code };
    const list = Array.isArray(res.data?.data)
      ? res.data.data
      : Array.isArray(res.data?.rows)
        ? res.data.rows
        : [];
    const templates: DatasetTemplateOption[] = [];
    const seen = new Set<string>();
    for (const raw of list) {
      if (!raw || typeof raw !== "object") continue;
      const r = raw as Record<string, unknown>;
      const templateId = normalizeResourceId(r.templateId ?? r.id);
      const templateName = typeof r.templateName === "string" ? r.templateName.trim() : "";
      if (!templateId || !templateName || seen.has(templateId)) continue;
      seen.add(templateId);
      let directoryId = "";
      if (Array.isArray(r.directoryId) && r.directoryId.length > 0) {
        directoryId = normalizeResourceId(r.directoryId[0]) || "";
      } else if (Array.isArray(r.directoryIds) && r.directoryIds.length > 0) {
        directoryId = normalizeResourceId(r.directoryIds[0]) || "";
      } else if (r.directoryId != null) {
        const m = /\d{1,30}/.exec(String(r.directoryId));
        directoryId = m ? m[0] : "";
      }
      const directoryName =
        typeof r.directoryName === "string" ? stripTemplateTagSuffix(r.directoryName) : undefined;
      templates.push({
        templateId,
        templateName,
        directoryId,
        ...(directoryName ? { directoryName } : {})
      });
    }
    return { ok: true, templates };
  }

  /**
   * Read-only grouped dataset tags for `TagSelectionDialog` (`GET /dynamics/tag-types/tree`).
   */
  async getDatasetTagTypesTree(): Promise<{
    ok: boolean;
    groups: DatasetTagTypeGroup[];
    code?: string;
  }> {
    const res = await this.requestJson<{ data?: unknown }>("/tag-types/tree");
    if (!res.ok) return { ok: false, groups: [], code: res.code };
    const list = Array.isArray(res.data?.data) ? res.data.data : [];
    const groups: DatasetTagTypeGroup[] = [];
    for (const raw of list) {
      if (!raw || typeof raw !== "object") continue;
      const r = raw as Record<string, unknown>;
      const rawTypeId = r.tagTypeId ?? r.id;
      const tagTypeId = rawTypeId !== null && rawTypeId !== undefined ? String(rawTypeId).trim() : "";
      const typeName = String(r.typeName ?? r.name ?? "").trim();
      const rawTags = Array.isArray(r.tags) ? r.tags : Array.isArray(r.children) ? r.children : [];
      const tags: Array<{ tagId: string; tagName: string }> = [];
      for (const rt of rawTags) {
        if (!rt || typeof rt !== "object") continue;
        const t = rt as Record<string, unknown>;
        const rawTagId = t.tagId ?? t.id;
        const tagId = rawTagId !== null && rawTagId !== undefined ? String(rawTagId).trim() : "";
        const tagName = String(t.tagName ?? t.name ?? "").trim();
        if (tagId && tagName) tags.push({ tagId, tagName });
      }
      if (typeName && tags.length > 0) {
        groups.push({ tagTypeId, typeName, tags });
      }
    }
    return { ok: true, groups };
  }

  /**
   * Submits a human-confirmed dataset creation or update draft directly to
   * `POST /dynamics/dataset/save` (create) or `POST /dynamics/dataset/update` (edit when `draft.datasetId` is set).
   * NEVER exposed as an autonomous LLM tool — invoked strictly after user click + secondary confirm.
   */
  async createDataset(draft: DatasetDesignDraftIR): Promise<{
    ok: boolean;
    isUpdate?: boolean;
    datasetId?: string | null;
    datasetName?: string;
    templateName?: string;
    dataVisibility?: "0" | "1" | "2";
    code?: string;
    message: string;
  }> {
    const auth = await this.getAuthStatus();
    if (!auth.authorized || !auth.user) {
      return {
        ok: false,
        code: auth.code || "AUTH_REQUIRED",
        message: "登录状态已失效，请重新登录平台后再提交数据集。"
      };
    }

    const checked = normalizeDatasetDraftIR(draft);
    if (!checked.ok) {
      return {
        ok: false,
        code: "VALIDATION_FAILED",
        message: checked.errors.join(" ")
      };
    }
    const isUpdate = Boolean(checked.normalized.datasetId);

    const [dsCodeRes, catalogRes, productRes, tplRes] = await Promise.all([
      this.getDatasetDataSourceCode(),
      this.getCatalogTree(),
      this.getProductClassificationTree(),
      this.getTemplatesByDirectory([])
    ]);

    if (!dsCodeRes.ok || !dsCodeRes.codeValue) {
      return {
        ok: false,
        code: dsCodeRes.code || "DATASOURCE_FAILED",
        message: "未能读取平台「数据类别（数据集）」字典编码，请稍后重试。"
      };
    }
    if (!catalogRes.ok) {
      return {
        ok: false,
        code: catalogRes.code || "CATALOG_FAILED",
        message: "未能校验科学分类树，请检查网络或登录状态后重试。"
      };
    }
    if (!productRes.ok) {
      return {
        ok: false,
        code: productRes.code || "PRODUCT_FAILED",
        message: "未能校验产品分类目录，请检查网络或登录状态后重试。"
      };
    }

    const leafById = new Map(
      flattenSelectableScientificLeaves(catalogRes.tree).map((l) => [l.id, l])
    );
    const rawCatalogById = new Map<string, Record<string, unknown>>();
    const indexCatalogRaw = (nodes: CatalogNode[], ancestors: string[] = []) => {
      for (const n of nodes) {
        const path = [...ancestors, n.name];
        rawCatalogById.set(n.id, { id: n.id, name: n.name, fullPath: path.join(" / ") });
        if (n.children?.length) indexCatalogRaw(n.children, path);
      }
    };
    indexCatalogRaw(catalogRes.tree);

    const resolvedCatalogItems: Record<string, unknown>[] = [];
    for (const c of checked.normalized.catalogItems) {
      const leaf = leafById.get(c.id);
      if (!leaf) {
        return {
          ok: false,
          code: "INVALID_CATALOG",
          message: `科学分类「${c.name}」(${c.id}) 不是有效的可选叶子节点，请先让助手重新选择。`
        };
      }
      resolvedCatalogItems.push(
        rawCatalogById.get(c.id) || { id: leaf.id, name: leaf.name, fullPath: leaf.fullPath }
      );
    }

    const prodById = new Map(productRes.options.map((p) => [p.id, p]));
    const resolvedProductItems: Record<string, unknown>[] = [];
    for (const p of checked.normalized.industryClassificationItems) {
      const hit = prodById.get(p.id);
      if (!hit) {
        return {
          ok: false,
          code: "INVALID_PRODUCT",
          message: `产品分类「${p.name}」(${p.id}) 不符合平台三级/叶子节点要求，请先让助手重新选择。`
        };
      }
      const rawCopy: Record<string, unknown> = { ...hit.raw, id: hit.id, fullPath: hit.fullPath };
      delete rawCopy.children;
      if (!rawCopy.name) rawCopy.name = hit.name;
      if (hit.code && !rawCopy.code) rawCopy.code = hit.code;
      resolvedProductItems.push(rawCopy);
    }

    const finalDraft: DatasetDesignDraftIR = { ...checked.normalized };
    if (tplRes.ok && tplRes.templates.length > 0) {
      const matchedTpl = tplRes.templates.find((t) => t.templateId === finalDraft.templateId);
      if (!matchedTpl) {
        return {
          ok: false,
          code: "TEMPLATE_UNAVAILABLE",
          message: `所选模板「${finalDraft.templateName}」(${finalDraft.templateId}) 当前不在平台可用模板列表中（若为公开模板，需待审核通过后方可用于新建数据集）。`
        };
      }
      finalDraft.templateName = matchedTpl.templateName;
      if (matchedTpl.directoryId) finalDraft.directoryId = matchedTpl.directoryId;
    }

    const payload = buildDatasetSavePayload({
      draft: finalDraft,
      dataSource: dsCodeRes.codeValue,
      depId: auth.user.deptId || "",
      deptName: auth.user.deptName || "",
      resolvedCatalogItems,
      resolvedProductItems
    });

    const endpoint = isUpdate ? "/dataset/update" : "/dataset/save";
    const saveRes = await this.requestJson<{ code?: number; msg?: string; data?: unknown; id?: unknown }>(
      endpoint,
      {
        method: "POST",
        body: JSON.stringify(payload),
        timeoutMs: 25_000
      }
    );
    if (!saveRes.ok) {
      return {
        ok: false,
        isUpdate,
        code: saveRes.code || (isUpdate ? "UPDATE_FAILED" : "SAVE_FAILED"),
        message: saveRes.message || `调用平台${isUpdate ? "修改" : "创建"}数据集接口失败，请稍后重试。`
      };
    }

    const dataVal = saveRes.data?.data;
    const datasetId =
      normalizeResourceId(
        dataVal && typeof dataVal === "object"
          ? (dataVal as Record<string, unknown>).datasetId ?? (dataVal as Record<string, unknown>).id
          : dataVal ?? saveRes.data?.id
      ) ||
      finalDraft.datasetId ||
      null;

    return {
      ok: true,
      isUpdate,
      datasetId,
      datasetName: finalDraft.datasetName,
      templateName: finalDraft.templateName,
      dataVisibility: finalDraft.dataVisibility,
      message: isUpdate
        ? `数据集「${finalDraft.datasetName}」修改成功${datasetId ? `（ID: ${datasetId}）` : ""}！`
        : datasetId
          ? `数据集「${finalDraft.datasetName}」创建成功（ID: ${datasetId}）！`
          : `数据集「${finalDraft.datasetName}」创建成功！`
    };
  }

  /**
   * Submits a human-confirmed template/fragment draft directly to
   * `POST /dynamics/template/add` (create) or `POST /dynamics/template/update` (edit when `ir.templateId` is set).
   * NEVER exposed as an autonomous LLM tool — invoked strictly after user confirmation in the sidebar.
   */
  async saveOrUpdateTemplate(
    ir: TemplateDesignDraftIR,
    options: { statisticScope?: "0" | "1" } = {}
  ): Promise<{
    ok: boolean;
    isUpdate: boolean;
    templateId: string | null;
    templateName: string;
    templateType: "0" | "1";
    visibility: "0" | "1";
    directoryId?: string;
    directoryName?: string;
    code?: string;
    message: string;
  }> {
    const auth = await this.getAuthStatus();
    if (!auth.authorized || !auth.user) {
      return {
        ok: false,
        isUpdate: Boolean(ir?.templateId),
        templateId: ir?.templateId || null,
        templateName: String(ir?.templateName || "").trim(),
        templateType: ir?.templateType === "1" ? "1" : "0",
        visibility: ir?.visibility === "0" ? "0" : "1",
        code: auth.code || "AUTH_REQUIRED",
        message: "登录状态已失效，请重新登录平台后再提交模板。"
      };
    }

    const effectiveIr: TemplateDesignDraftIR = structuredClone(ir);
    if (effectiveIr.templateType === "0") {
      const resolved = await this.resolveTopLevelTemplateTag({
        directoryId: effectiveIr.directoryId,
        directoryName: effectiveIr.directoryName
      });
      if (resolved.tag) {
        effectiveIr.directoryId = resolved.tag.id;
        effectiveIr.directoryName = resolved.tag.name;
      }
    }

    const [imgFormats, fileFormats] = await Promise.all([
      this.getTemplateFormatDict(1).catch(() => []),
      this.getTemplateFormatDict(2).catch(() => [])
    ]);

    // When updating an existing template, check read-only whether datasets already stored rows
    // under this template (`hasData === "t"`). Forwarding `hasData: "t"` makes `TemplateServiceImpl.updateTemplate`
    // safely update only metadata & directory relations without dropping/recreating PostgreSQL tables.
    let existingHasData = false;
    const rawUpdateId = typeof effectiveIr.templateId === "string" ? effectiveIr.templateId.trim() : "";
    if (/^\d{6,30}$/.test(rawUpdateId)) {
      const detailRes = await this.requestJson<{ data?: Record<string, unknown> }>(
        `/template/${encodeURIComponent(rawUpdateId)}`
      ).catch(() => ({ ok: false as const }));
      if (detailRes.ok && detailRes.data?.data && typeof detailRes.data.data === "object") {
        const info = detailRes.data.data;
        if (info.hasData === "t" || info.has_data === true || info.has_data === "t") {
          existingHasData = true;
        }
      }
    }

    const built = buildTemplateSavePayload(effectiveIr, {
      imageFormats: imgFormats.length > 0 ? imgFormats : undefined,
      fileFormats: fileFormats.length > 0 ? fileFormats : undefined,
      statisticScope: options.statisticScope || "1",
      ...(existingHasData ? { hasData: "t" as const } : {})
    });
    if (!built.ok || !built.payload) {
      return {
        ok: false,
        isUpdate: built.isUpdate,
        templateId: built.compiled.normalizedIr.templateId || null,
        templateName: built.compiled.normalizedIr.templateName,
        templateType: built.compiled.normalizedIr.templateType,
        visibility: built.compiled.normalizedIr.visibility,
        code: "VALIDATION_FAILED",
        message: built.errors.join(" ")
      };
    }

    const norm = built.compiled.normalizedIr;
    const nameCheck = await this.checkTemplateName(
      norm.templateName,
      norm.visibility,
      built.isUpdate ? norm.templateId || "" : ""
    ).catch(() => ({ ok: false, available: null as boolean | null, message: undefined as string | undefined }));
    if (nameCheck.ok && nameCheck.available === false) {
      return {
        ok: false,
        isUpdate: built.isUpdate,
        templateId: norm.templateId || null,
        templateName: norm.templateName,
        templateType: norm.templateType,
        visibility: norm.visibility,
        code: "DUPLICATE_TEMPLATE_NAME",
        message: nameCheck.message || `模板名称「${norm.templateName}」已存在，请更换名称后再提交。`
      };
    }

    const endpoint = built.isUpdate ? "/template/update" : "/template/add";
    const saveRes = await this.requestJson<{ code?: number; msg?: string; data?: unknown; id?: unknown }>(
      endpoint,
      {
        method: "POST",
        body: JSON.stringify(built.payload),
        timeoutMs: 30_000
      }
    );
    if (!saveRes.ok) {
      const rawErr = saveRes.message || "";
      const friendlyErr =
        !rawErr || /^业务错误\s*500$/i.test(rawErr.trim())
          ? `平台服务端返回 500（未附具体原因），可能是字段校验或建表规则受限；请点击右侧「填入页面编辑器微调」在官方编辑器内核对并提交。`
          : rawErr;
      return {
        ok: false,
        isUpdate: built.isUpdate,
        templateId: norm.templateId || null,
        templateName: norm.templateName,
        templateType: norm.templateType,
        visibility: norm.visibility,
        code: saveRes.code || (built.isUpdate ? "TEMPLATE_UPDATE_FAILED" : "TEMPLATE_CREATE_FAILED"),
        message: friendlyErr
      };
    }

    const d = saveRes.data?.data;
    let templateId =
      normalizeResourceId(
        d && typeof d === "object"
          ? (d as Record<string, unknown>).templateId ?? (d as Record<string, unknown>).id
          : d ?? saveRes.data?.id
      ) ||
      norm.templateId ||
      null;

    if (!templateId) {
      const lookup = await this.lookupTemplateIdByExactName(norm.templateName, norm.templateType).catch(() => ({
        ok: false,
        templateId: null
      }));
      if (lookup.templateId) templateId = lookup.templateId;
    }

    const kindLabel = norm.templateType === "1" ? "模板片段" : "数据模板";
    const scopeHint = norm.visibility === "0" ? "（公开，已进入审核流）" : "（私有，立即可用）";
    const safeDataHint = existingHasData ? "（检测到该模板已有入库数据，已按安全模式仅更新元信息与目录，未重建底层表结构）" : "";
    return {
      ok: true,
      isUpdate: built.isUpdate,
      templateId,
      templateName: norm.templateName,
      templateType: norm.templateType,
      visibility: norm.visibility,
      ...(norm.directoryId ? { directoryId: norm.directoryId } : {}),
      ...(norm.directoryName ? { directoryName: norm.directoryName } : {}),
      message: built.isUpdate
        ? `${kindLabel}「${norm.templateName}」修改成功${templateId ? `（ID: ${templateId}）` : ""}！${safeDataHint}`
        : `${kindLabel}「${norm.templateName}」创建成功${templateId ? `（ID: ${templateId}）` : ""}${scopeHint}`
    };
  }

  private normalizeDatasetRow(raw: Record<string, unknown>, writable: boolean): PlatformDatasetItem | null {
    const id = normalizeResourceId(raw.datasetId ?? raw.id ?? raw._id);
    const name = typeof (raw.datasetName ?? raw.name) === "string" ? String(raw.datasetName ?? raw.name).trim() : "";
    if (!id || !name) return null;
    const rawCount = raw.dataCount != null ? Number(raw.dataCount) : null;
    return {
      datasetId: id,
      datasetName: name,
      templateId: normalizeResourceId(raw.templateId ?? raw.template_id),
      templateName: typeof raw.templateName === "string" ? raw.templateName.trim() : null,
      catalogIds: parseIdArrayField(raw.catalogId ?? raw.catalogIds),
      catalogName: typeof raw.catalogName === "string" ? raw.catalogName.trim() : null,
      dataVisibility: raw.dataVisibility != null ? String(raw.dataVisibility) : null,
      dataCount: rawCount != null && Number.isFinite(rawCount) ? rawCount : null,
      reviewStatus: raw.reviewStatus != null ? String(raw.reviewStatus) : null,
      deptName: typeof raw.deptName === "string" ? raw.deptName.trim() : null,
      writable
    };
  }

  /**
   * Matches /database-code/create/upload-data's exact writable dataset dropdown endpoint:
   * GET /dynamics/dataset/getDatasetListBy
   */
  async getWritableDatasets(catalogIds?: string[]): Promise<{
    ok: boolean;
    datasets: PlatformDatasetItem[];
    code?: string;
  }> {
    const query = catalogIds && catalogIds.length ? { catalogId: catalogIds } : undefined;
    const res = await this.requestJson<{ data?: { list?: unknown[] } | unknown[] }>("/dataset/getDatasetListBy", {
      query
    });
    if (!res.ok) return { ok: false, datasets: [], code: res.code };
    const rawData = res.data.data;
    const list = Array.isArray(rawData)
      ? rawData
      : Array.isArray((rawData as { list?: unknown[] })?.list)
        ? (rawData as { list: unknown[] }).list
        : [];
    const datasets = list
      .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object"))
      .map((r) => this.normalizeDatasetRow(r, true))
      .filter((d): d is PlatformDatasetItem => Boolean(d));
    return { ok: true, datasets };
  }

  async getUserDatasets(pageNum = 1, pageSize = 30): Promise<{
    ok: boolean;
    datasets: PlatformDatasetItem[];
    total: number;
    code?: string;
  }> {
    const res = await this.requestJson<{ rows?: unknown[]; total?: string | number }>(
      "/datasetByUser/datasetReviewList",
      { query: { pageNum, pageSize } }
    );
    if (!res.ok) return { ok: false, datasets: [], total: 0, code: res.code };
    const rows = Array.isArray(res.data.rows) ? res.data.rows : [];
    const datasets = rows
      .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object"))
      .map((r) => this.normalizeDatasetRow(r, true))
      .filter((d): d is PlatformDatasetItem => Boolean(d));
    return { ok: true, datasets, total: Number(res.data.total ?? datasets.length) || datasets.length };
  }

  async getPlatformPassedDatasets(pageNum = 1, pageSize = 50): Promise<{
    ok: boolean;
    datasets: PlatformDatasetItem[];
    total: number;
    code?: string;
  }> {
    const res = await this.requestJson<{ rows?: unknown[]; total?: string | number }>(
      "/dataset/getDatasetPassList",
      { query: { pageNum, pageSize } }
    );
    if (!res.ok) return { ok: false, datasets: [], total: 0, code: res.code };
    const rows = Array.isArray(res.data.rows) ? res.data.rows : [];
    const datasets = rows
      .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object"))
      .map((r) => this.normalizeDatasetRow(r, false))
      .filter((d): d is PlatformDatasetItem => Boolean(d));
    return { ok: true, datasets, total: Number(res.data.total ?? datasets.length) || datasets.length };
  }

  async getDatasetDetail(datasetId: string): Promise<{
    ok: boolean;
    detail: PlatformDatasetDetail | null;
    code?: string;
  }> {
    const id = normalizeResourceId(datasetId);
    if (!id) return { ok: false, detail: null, code: "INVALID_DATASET_ID" };
    let res = await this.requestJson<{ data?: Record<string, unknown> }>(`/dataset/getDatasetById/${id}`);
    if (!res.ok) {
      res = await this.requestJson<{ data?: Record<string, unknown> }>(`/datasetByUser/${id}`);
    }
    if (!res.ok) return { ok: false, detail: null, code: res.code };

    const wrap = res.data.data || {};
    const info = ((wrap.datasetInfo || wrap.dataset || wrap) ?? {}) as Record<string, unknown>;
    const normalized = this.normalizeDatasetRow({ ...info, datasetId: info.datasetId ?? id }, true);
    if (!normalized) return { ok: false, detail: null, code: "UNEXPECTED_DETAIL_RESPONSE" };

    const catalogIds = [
      ...new Set([
        ...normalized.catalogIds,
        ...parseIdArrayField(wrap.directoryList),
        ...parseIdArrayField(info.catalogId ?? info.catalogIds)
      ])
    ];
    const tagNames = Array.isArray(wrap.tagList)
      ? wrap.tagList
          .map((t) => (t && typeof t === "object" ? String((t as Record<string, unknown>).tagName || "").trim() : ""))
          .filter(Boolean)
      : [];
    const tagIds = Array.isArray(wrap.tagList)
      ? wrap.tagList
          .map((t) =>
            t && typeof t === "object"
              ? String((t as Record<string, unknown>).tagId ?? (t as Record<string, unknown>).id ?? "").trim()
              : ""
          )
          .filter(Boolean)
      : parseIdArrayField(info.tagIds);
    const industryClassificationIds = [
      ...new Set([
        ...parseIdArrayField(info.industryClassificationId ?? info.industryClassificationIds),
        ...parseIdArrayField(wrap.industryClassificationList)
      ])
    ];

    return {
      ok: true,
      detail: {
        ...normalized,
        catalogIds,
        datasetSummary: typeof info.datasetSummary === "string" ? info.datasetSummary : null,
        tagNames,
        tagIds,
        directoryIds: parseIdArrayField(info.directoryId ?? info.directoryIds),
        industryClassificationIds,
        cover: typeof info.cover === "string" ? info.cover : null,
        isConsent: info.isConsent != null ? String(info.isConsent) : null,
        disableStatus: info.disableStatus != null ? String(info.disableStatus) : null,
        createBy: typeof info.createBy === "string" ? info.createBy : null,
        createTime: typeof info.createTime === "string" ? info.createTime : null
      }
    };
  }

  private normalizeTemplateRow(
    r: Record<string, unknown>,
    sourceScope?: "mine_private" | "mine_public" | "public_warehouse"
  ): PlatformTemplateItem | null {
    const id = normalizeResourceId(r.templateId ?? r.id);
    if (!id) return null;
    const name = typeof r.templateName === "string" ? r.templateName.trim() : `模板 ${id}`;
    const vis = r.visibility != null ? String(r.visibility) : null;
    const inferredScope =
      sourceScope || (vis === "1" ? "mine_private" : "public_warehouse");
    return {
      templateId: id,
      templateName: name,
      templateDescription: typeof r.templateDescription === "string" ? r.templateDescription : null,
      templateType: r.templateType != null ? String(r.templateType) : null,
      visibility: vis,
      reviewStatus: r.reviewStatus != null ? String(r.reviewStatus) : null,
      disableStatus: r.disableStatus != null ? String(r.disableStatus) : null,
      isConsent: r.isConsent != null ? String(r.isConsent) : null,
      directoryIds: parseIdArrayField(r.directoryIds ?? r.directoryId),
      directoryName: typeof r.directoryName === "string" ? r.directoryName.trim() : null,
      createBy: typeof r.createBy === "string" ? r.createBy : null,
      createTime: typeof r.createTime === "string" ? r.createTime : null,
      sourceScope: inferredScope,
      summary: parseTemplateJsonSummary(r.templateJson, { templateId: id, templateName: name }),
      rawTemplateJson: normalizeTemplateRoot(r.templateJson)
    };
  }

  async getTemplateDetail(templateId: string): Promise<{
    ok: boolean;
    template: PlatformTemplateItem | null;
    code?: string;
  }> {
    const id = normalizeResourceId(templateId);
    if (!id) return { ok: false, template: null, code: "INVALID_TEMPLATE_ID" };

    let res = await this.requestJson<{ data?: Record<string, unknown> }>(`/template/${id}`);
    if (!res.ok) {
      res = await this.requestJson<{ data?: Record<string, unknown> }>(`/templateByUser/${id}`);
    }
    if (!res.ok) {
      res = await this.requestJson<{ data?: Record<string, unknown> }>(`/fragmentByUser/${id}`);
    }
    if (!res.ok) return { ok: false, template: null, code: res.code };

    const info = (res.data.data || {}) as Record<string, unknown>;
    const normalized = this.normalizeTemplateRow({ ...info, templateId: info.templateId ?? id });
    if (!normalized) return { ok: false, template: null, code: "UNEXPECTED_DETAIL_RESPONSE" };
    return { ok: true, template: normalized };
  }

  /**
   * Read-only fetch of the current user's own data templates (both private & public, all review states):
   * GET /dynamics/templateByUser/list
   */
  async getUserTemplates(params: {
    keyword?: string;
    pageNum?: number;
    pageSize?: number;
    visibility?: string;
    reviewStatus?: string;
    disableStatus?: string;
  } = {}): Promise<{
    ok: boolean;
    templates: PlatformTemplateItem[];
    total: number;
    code?: string;
  }> {
    const pageNum = Math.max(1, Math.floor(params.pageNum ?? 1));
    const pageSize = Math.max(1, Math.min(100, Math.floor(params.pageSize ?? 20)));
    const kw = String(params.keyword || "").trim();
    const res = await this.requestJson<{ rows?: unknown[]; total?: string | number }>("/templateByUser/list", {
      query: {
        pageNum,
        pageSize,
        ...(kw ? { templateName: kw } : {}),
        ...(params.visibility ? { visibility: params.visibility } : {}),
        ...(params.reviewStatus ? { reviewStatus: params.reviewStatus } : {}),
        ...(params.disableStatus ? { disableStatus: params.disableStatus } : {})
      }
    });
    if (!res.ok) return { ok: false, templates: [], total: 0, code: res.code };
    const rows = Array.isArray(res.data.rows) ? res.data.rows : [];
    const templates: PlatformTemplateItem[] = [];
    for (const raw of rows) {
      if (!raw || typeof raw !== "object") continue;
      const r = raw as Record<string, unknown>;
      const vis = r.visibility != null ? String(r.visibility) : "1";
      const item = this.normalizeTemplateRow(
        { ...r, templateType: r.templateType ?? "0" },
        vis === "0" ? "mine_public" : "mine_private"
      );
      if (item) templates.push(item);
    }
    return { ok: true, templates, total: Number(res.data.total ?? templates.length) || templates.length };
  }

  /**
   * Read-only fetch of the current user's own template fragments (private & public):
   * GET /dynamics/fragmentByUser/list
   */
  async getUserFragments(params: {
    keyword?: string;
    pageNum?: number;
    pageSize?: number;
    visibility?: string;
    reviewStatus?: string;
    disableStatus?: string;
  } = {}): Promise<{
    ok: boolean;
    fragments: PlatformTemplateItem[];
    total: number;
    code?: string;
  }> {
    const pageNum = Math.max(1, Math.floor(params.pageNum ?? 1));
    const pageSize = Math.max(1, Math.min(100, Math.floor(params.pageSize ?? 20)));
    const kw = String(params.keyword || "").trim();
    const res = await this.requestJson<{ rows?: unknown[]; total?: string | number }>("/fragmentByUser/list", {
      query: {
        pageNum,
        pageSize,
        ...(kw ? { templateName: kw } : {}),
        ...(params.visibility ? { visibility: params.visibility } : {}),
        ...(params.reviewStatus ? { reviewStatus: params.reviewStatus } : {}),
        ...(params.disableStatus ? { disableStatus: params.disableStatus } : {})
      }
    });
    if (!res.ok) return { ok: false, fragments: [], total: 0, code: res.code };
    const rows = Array.isArray(res.data.rows) ? res.data.rows : [];
    const fragments: PlatformTemplateItem[] = [];
    for (const raw of rows) {
      if (!raw || typeof raw !== "object") continue;
      const r = raw as Record<string, unknown>;
      const vis = r.visibility != null ? String(r.visibility) : "1";
      const item = this.normalizeTemplateRow(
        { ...r, templateType: r.templateType ?? "1" },
        vis === "0" ? "mine_public" : "mine_private"
      );
      if (item) fragments.push(item);
    }
    return { ok: true, fragments, total: Number(res.data.total ?? fragments.length) || fragments.length };
  }

  /**
   * Combined read-only template search covering BOTH the current user's own private/public templates
   * (`templateByUser/list` or `fragmentByUser/list`) AND the approved public warehouse (`TemplateWarehouse`),
   * with user's own templates ranked first and deduplicated by lossless `templateId`.
   */
  async searchAccessibleTemplates(
    queryText = "",
    pageNum = 1,
    pageSize = 20,
    templateType: "0" | "1" = "0"
  ): Promise<{
    ok: boolean;
    templates: PlatformTemplateItem[];
    myCount: number;
    publicCount: number;
    total: number;
    code?: string;
  }> {
    const kw = String(queryText || "").trim();
    const safePage = Math.max(1, Math.floor(pageNum));
    const safeSize = Math.max(1, Math.min(50, Math.floor(pageSize)));

    const [mineRes, pubRes] = await Promise.all([
      templateType === "1"
        ? this.getUserFragments({ keyword: kw, pageNum: safePage, pageSize: safeSize }).then((r) => ({
            ok: r.ok,
            templates: r.fragments,
            total: r.total,
            code: r.code
          }))
        : this.getUserTemplates({ keyword: kw, pageNum: safePage, pageSize: safeSize }),
      this.searchTemplateWarehouse(kw, safePage, safeSize, templateType)
    ]);

    if (!mineRes.ok && !pubRes.ok) {
      return { ok: false, templates: [], myCount: 0, publicCount: 0, total: 0, code: mineRes.code || pubRes.code };
    }

    const merged: PlatformTemplateItem[] = [];
    const seen = new Set<string>();
    for (const t of mineRes.templates) {
      if (seen.has(t.templateId)) continue;
      seen.add(t.templateId);
      merged.push(t);
    }
    let myPageCount = merged.length;
    let overlapCount = 0;
    for (const t of pubRes.templates) {
      if (seen.has(t.templateId)) {
        overlapCount += 1;
        continue;
      }
      seen.add(t.templateId);
      merged.push(t);
    }
    let publicPageCount = merged.length - myPageCount;

    // Fallback safety net: if keyword search missed in both lists, probe `/template/getByName` (public OR mine private)
    if (kw && merged.length === 0) {
      const byName = await this.requestJson<{ rows?: unknown[]; data?: unknown }>("/template/getByName", {
        query: { pageNum: 1, pageSize: safeSize, templateName: kw }
      });
      if (byName.ok) {
        const d = byName.data.data;
        const rows = Array.isArray(byName.data.rows)
          ? byName.data.rows
          : Array.isArray(d)
            ? d
            : Array.isArray((d as { rows?: unknown[] } | undefined)?.rows)
              ? (d as { rows: unknown[] }).rows
              : [];
        for (const raw of rows) {
          if (!raw || typeof raw !== "object") continue;
          const r = raw as Record<string, unknown>;
          if (r.templateType != null && String(r.templateType) !== templateType) continue;
          const item = this.normalizeTemplateRow(r);
          if (item && !seen.has(item.templateId)) {
            seen.add(item.templateId);
            merged.push(item);
            if (item.sourceScope === "mine_private" || item.sourceScope === "mine_public" || item.visibility === "1") {
              myPageCount += 1;
            } else {
              publicPageCount += 1;
            }
          }
        }
      }
    }

    const myCount = mineRes.ok && mineRes.total > 0 ? Math.max(myPageCount, mineRes.total) : myPageCount;
    const publicCount =
      pubRes.ok && pubRes.total > 0
        ? Math.max(publicPageCount, Math.max(0, pubRes.total - overlapCount))
        : publicPageCount;

    return {
      ok: true,
      templates: merged.slice(0, safeSize),
      myCount,
      publicCount,
      total: Math.max(merged.length, myCount + publicCount)
    };
  }

  async searchTemplateWarehouse(
    queryText = "",
    pageNum = 1,
    pageSize = 30,
    templateType: "0" | "1" = "0"
  ): Promise<{
    ok: boolean;
    templates: PlatformTemplateItem[];
    total: number;
    code?: string;
  }> {
    const res = await this.requestJson<{ rows?: unknown[]; total?: string | number }>(
      "/template/TemplateWarehouse",
      {
        query: {
          pageNum,
          pageSize,
          templateType,
          ...(queryText.trim() ? { templateName: queryText.trim() } : {})
        }
      }
    );
    if (!res.ok) return { ok: false, templates: [], total: 0, code: res.code };
    const rows = Array.isArray(res.data.rows) ? res.data.rows : [];
    const templates: PlatformTemplateItem[] = [];
    for (const raw of rows) {
      if (!raw || typeof raw !== "object") continue;
      const item = this.normalizeTemplateRow(raw as Record<string, unknown>, "public_warehouse");
      if (item) templates.push(item);
    }
    return { ok: true, templates, total: Number(res.data.total ?? templates.length) || templates.length };
  }

  /**
   * Read-only Step 1 duplicate template name check:
   * GET /dynamics/template/checkTemplateName
   */
  async checkTemplateName(
    templateName: string,
    visibility: "0" | "1" = "1",
    templateId = ""
  ): Promise<{ ok: boolean; available: boolean | null; message?: string; code?: string }> {
    const name = String(templateName || "").trim();
    if (!name) return { ok: false, available: false, message: "模板名称为空", code: "EMPTY_NAME" };
    const res = await this.requestJson<{ code?: number; msg?: string; data?: unknown }>(
      "/template/checkTemplateName",
      {
        query: { templateName: name, visibility, templateId }
      }
    );
    if (!res.ok) {
      return { ok: false, available: null, message: res.message, code: res.code };
    }
    const rawData = res.data.data;
    const msg = typeof res.data.msg === "string" ? res.data.msg : "";
    const available =
      typeof rawData === "boolean"
        ? rawData
        : /已存在|重复|占用/.test(msg)
          ? false
          : true;
    return { ok: true, available, ...(msg ? { message: msg } : {}) };
  }

  /**
   * Read-only lookup matching Step 1's exact search endpoint (`GET /dynamics/template/getByName`),
   * used strictly after submit confirmation to capture the real lossless 19-digit `templateId`.
   */
  async lookupTemplateIdByExactName(
    templateName: string,
    templateType: "0" | "1" = "0"
  ): Promise<{ ok: boolean; templateId: string | null }> {
    const target = String(templateName || "").trim();
    if (!target) return { ok: false, templateId: null };

    const pickMatch = (rows: unknown[]): string | null => {
      for (const raw of rows) {
        if (!raw || typeof raw !== "object") continue;
        const r = raw as Record<string, unknown>;
        const nm = typeof r.templateName === "string" ? r.templateName.trim() : "";
        if (nm !== target) continue;
        if (r.templateType != null && String(r.templateType) !== templateType) continue;
        const id = normalizeResourceId(r.templateId ?? r.id);
        if (id) return id;
      }
      return null;
    };

    const byName = await this.requestJson<{ rows?: unknown[]; data?: { rows?: unknown[]; list?: unknown[] } | unknown[] }>(
      "/template/getByName",
      { query: { pageNum: 1, pageSize: 20, templateName: target } }
    );
    if (byName.ok) {
      const d = byName.data.data;
      const rows = Array.isArray(byName.data.rows)
        ? byName.data.rows
        : Array.isArray(d)
          ? d
          : Array.isArray((d as { rows?: unknown[] } | undefined)?.rows)
            ? (d as { rows: unknown[] }).rows
            : Array.isArray((d as { list?: unknown[] } | undefined)?.list)
              ? (d as { list: unknown[] }).list
              : [];
      const found = pickMatch(rows);
      if (found) return { ok: true, templateId: found };
    }

    const mine =
      templateType === "1"
        ? await this.getUserFragments({ keyword: target, pageNum: 1, pageSize: 20 }).then((r) => ({
            ok: r.ok,
            templates: r.fragments
          }))
        : await this.getUserTemplates({ keyword: target, pageNum: 1, pageSize: 20 });
    if (mine.ok) {
      const exactMine = mine.templates.find((t) => t.templateName.trim() === target);
      if (exactMine?.templateId) return { ok: true, templateId: exactMine.templateId };
    }

    const wh = await this.searchTemplateWarehouse(target, 1, 10, templateType);
    if (wh.ok) {
      const exact = wh.templates.find((t) => t.templateName.trim() === target);
      if (exact?.templateId) return { ok: true, templateId: exact.templateId };
    }
    return { ok: true, templateId: null };
  }

  /**
   * Read-only fetch of the platform's 30-second auto-saved template/fragment draft shown by
   * `autoSaveRecoveryDialog.vue` on `/database-code/create-template-manage`.
   */
  async getTemplateAutoSaveStorage(
    submitType: 0 | 1 = 0,
    templateId?: string | null
  ): Promise<{
    ok: boolean;
    template: Record<string, unknown> | null;
    fragment: Record<string, unknown> | null;
  }> {
    const cleanId = typeof templateId === "string" ? templateId.trim() : "";
    const query: Record<string, string | number> =
      submitType === 1 && /^\d{6,30}$/.test(cleanId)
        ? { submitType: 1, templateId: cleanId }
        : { submitType: 0 };
    const res = await this.requestJson<{
      data?: { template?: unknown; fragment?: unknown } | null;
    }>("/template/getStorageTemplate", { query });
    if (!res.ok) {
      return { ok: false, template: null, fragment: null };
    }
    const asNonEmpty = (v: unknown): Record<string, unknown> | null =>
      v && typeof v === "object" && !Array.isArray(v) && Object.keys(v as Record<string, unknown>).length > 0
        ? (v as Record<string, unknown>)
        : null;
    const payload = res.data?.data;
    return {
      ok: true,
      template: asNonEmpty(payload?.template),
      fragment: asNonEmpty(payload?.fragment)
    };
  }

  /**
   * Read-only upload extension whitelist dictionary used by the template editor:
   * dictId 1 = imageFormats, dictId 2 = fileFormats.
   */
  async getTemplateFormatDict(dictId: 1 | 2): Promise<string[]> {
    const res = await this.requestJson<{ data?: unknown[] }>(`/dict/getItemList/${dictId}`);
    if (!res.ok || !Array.isArray(res.data.data)) return [];
    const formats: string[] = [];
    for (const item of res.data.data) {
      if (typeof item === "string" && item.trim()) {
        formats.push(item.trim().toLowerCase());
      } else if (item && typeof item === "object") {
        const obj = item as Record<string, unknown>;
        const val = obj.itemValue ?? obj.dictValue ?? obj.value ?? obj.label ?? obj.itemName ?? obj.name;
        if (typeof val === "string" && val.trim()) {
          const clean = val.trim().toLowerCase();
          formats.push(clean.startsWith(".") ? clean : `.${clean}`);
        }
      }
    }
    return [...new Set(formats)];
  }

  /**
   * Read-only dynamic menu/router fetch matching Vue Router's `generateRoutes()`:
   * GET /dynamics/getRouters — returns the current account's role-permitted routes.
   */
  async getRouters(): Promise<{
    ok: boolean;
    routers: unknown[];
    code?: string;
  }> {
    const res = await this.requestJson<{ data?: unknown }>("/getRouters");
    if (!res.ok) return { ok: false, routers: [], code: res.code };
    const routers = Array.isArray(res.data.data) ? res.data.data : [];
    return { ok: true, routers };
  }

  /**
   * Read-only search menu blacklist check matching `usePermissionStore.checkSearchBlacklist()`:
   * GET /dynamics/menuControl/isMenuBlacklisted
   */
  async checkMenuSearchBlacklisted(): Promise<boolean | null> {
    const res = await this.requestJson<{ data?: unknown }>("/menuControl/isMenuBlacklisted");
    if (!res.ok) return null;
    return typeof res.data.data === "boolean" ? res.data.data : null;
  }

  async getUploadHistory(
    pageNum = 1,
    pageSize = 10,
    extra: { fileId?: string; originalFileName?: string; uploadPhase?: string } = {},
    signal?: AbortSignal
  ): Promise<{
    ok: boolean;
    rows: Record<string, unknown>[];
    total: number;
    code?: string;
  }> {
    const res = await this.requestJson<{ rows?: unknown[]; total?: string | number }>(
      "/fileOperateHistory/list",
      {
        query: {
          pageNum,
          pageSize,
          ...(extra.fileId ? { fileId: extra.fileId } : {}),
          ...(extra.originalFileName ? { originalFileName: extra.originalFileName } : {}),
          ...(extra.uploadPhase ? { uploadPhase: extra.uploadPhase } : {})
        },
        signal
      }
    );
    if (!res.ok) return { ok: false, rows: [], total: 0, code: res.code };
    const rows = Array.isArray(res.data.rows)
      ? res.data.rows.filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object"))
      : [];
    return { ok: true, rows, total: Number(res.data.total ?? rows.length) || rows.length };
  }

  /* ==================== Official AsyncUploadManager Protocol (Phase 2) ==================== */

  /**
   * GET /dynamics/fileUpload/upload
   * - New task (!existingFileId): identifier=<md5>, expects code=200 & data === null
   * - Resume task (existingFileId): identifier=<md5><fileId>, returns { uploaded[], needMerge, skipUpload, mismatchFlag }
   */
  async precheckUpload(
    identifier: string,
    totalChunks: number,
    existingFileId?: string | null,
    signal?: AbortSignal
  ): Promise<PrecheckUploadResult> {
    const isResume = Boolean(existingFileId && String(existingFileId).trim());
    const queryIdentifier = isResume ? `${identifier}${String(existingFileId).trim()}` : identifier;
    const res = await this.requestJson<{ data?: unknown }>("/fileUpload/upload", {
      method: "GET",
      query: { identifier: queryIdentifier, totalChunks },
      timeoutMs: 30_000,
      signal
    });
    if (!res.ok) {
      return {
        ok: false,
        isResume,
        uploaded: [],
        needMerge: false,
        skipUpload: false,
        mismatchFlag: false,
        code: res.code,
        message: res.message || `预检失败（${res.code}）`
      };
    }

    const payload = res.data.data;
    if (!isResume) {
      if (payload === null || payload === undefined) {
        return {
          ok: true,
          isResume: false,
          uploaded: [],
          needMerge: false,
          skipUpload: false,
          mismatchFlag: false
        };
      }
      const obj = typeof payload === "object" ? (payload as Record<string, unknown>) : null;
      const mismatch = Boolean(obj?.mismatchFlag);
      return {
        ok: false,
        isResume: false,
        uploaded: [],
        needMerge: false,
        skipUpload: false,
        mismatchFlag: mismatch,
        code: mismatch ? "PRECHECK_MISMATCH" : "PRECHECK_UNEXPECTED_DATA",
        message: mismatch
          ? "文件指纹或分片数与服务端记录不一致（mismatchFlag=true），请重新选择文件。"
          : "预检返回非空状态，服务端可能已存在相同指纹的未完成任务。"
      };
    }

    const obj = payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
    const mismatchFlag = Boolean(obj.mismatchFlag);
    if (mismatchFlag) {
      return {
        ok: false,
        isResume: true,
        uploaded: [],
        needMerge: false,
        skipUpload: false,
        mismatchFlag: true,
        code: "RESUME_MISMATCH",
        message: "续传文件与原上传记录不匹配（mismatchFlag=true），请确认选择了同一份本地文件。"
      };
    }
    const uploaded = Array.isArray(obj.uploaded)
      ? obj.uploaded
          .map((n) => Number(n))
          .filter((n) => Number.isInteger(n) && n >= 1 && n <= totalChunks)
      : [];
    return {
      ok: true,
      isResume: true,
      uploaded: [...new Set(uploaded)].sort((a, b) => a - b),
      needMerge: Boolean(obj.needMerge),
      skipUpload: Boolean(obj.skipUpload),
      mismatchFlag: false
    };
  }

  /**
   * POST /dynamics/fileUpload/upload (multipart/form-data)
   * - Chunk 1 (!fileId): registers task with templateId, datasetId, sample, taskType="dataset" (omits directoryId unless provided)
   * - Chunks 2..N (fileId): sends fileId only, omitting business registration fields
   */
  async uploadChunk(params: UploadChunkParams): Promise<UploadChunkResult> {
    const fd = new FormData();
    fd.append("file", params.blob, params.fileName);
    fd.append("chunkNumber", String(params.chunkNumber));
    fd.append("chunkSize", String(params.chunkSize));
    fd.append("currentChunkSize", String(params.currentChunkSize));
    fd.append("fileName", params.fileName);
    fd.append("identifier", params.identifier);
    fd.append("totalChunks", String(params.totalChunks));
    fd.append("totalSize", String(params.totalSize));

    const existingFileId = params.fileId ? String(params.fileId).trim() : "";
    if (!existingFileId) {
      fd.append("templateId", String(params.templateId));
      fd.append("datasetId", String(params.datasetId));
      fd.append("sample", params.sample === "1" ? "1" : "0");
      fd.append("taskType", params.taskType || "dataset");
      if (params.directoryId && String(params.directoryId).trim()) {
        fd.append("directoryId", String(params.directoryId).trim());
      }
    } else {
      fd.append("fileId", existingFileId);
    }

    const res = await this.requestJson<{ data?: Record<string, unknown> | null }>("/fileUpload/upload", {
      method: "POST",
      body: fd,
      timeoutMs: params.timeoutMs ?? UPLOAD_CONFIG.chunkTimeoutMs,
      signal: params.signal
    });

    if (!res.ok) {
      return {
        ok: false,
        fileId: existingFileId || null,
        mismatchFlag: false,
        pauseFlag: false,
        breakFlag: false,
        aborted: res.aborted,
        code: res.code,
        message: res.message || `第 ${params.chunkNumber} 片上传失败（${res.code}）`
      };
    }

    const d = res.data.data && typeof res.data.data === "object" ? res.data.data : {};
    const returnedFileId = normalizeResourceId(d.fileId) || existingFileId || null;
    const mismatchFlag = Boolean(d.mismatchFlag);
    const pauseFlag = Boolean(d.pauseFlag);
    const breakFlag = Boolean(d.breakFlag);

    if (mismatchFlag) {
      return {
        ok: false,
        fileId: returnedFileId,
        mismatchFlag: true,
        pauseFlag,
        breakFlag,
        code: "CHUNK_MISMATCH",
        message: `第 ${params.chunkNumber} 片校验不一致（mismatchFlag=true）。`
      };
    }

    if (!existingFileId && !returnedFileId && !breakFlag && !pauseFlag) {
      return {
        ok: false,
        fileId: null,
        mismatchFlag: false,
        pauseFlag: false,
        breakFlag: false,
        code: "MISSING_FILE_ID",
        message: "首片注册成功但服务端未返回有效 fileId。"
      };
    }

    return {
      ok: true,
      fileId: returnedFileId,
      mismatchFlag: false,
      pauseFlag,
      breakFlag
    };
  }

  /**
   * POST /dynamics/fileUpload/merge?<URL Query>
   * Strictly passes all parameters via URL Query String (no body, no chunkSize/totalChunks)
   * and verifies code === 200 && res.data === "ACCEPTED".
   */
  async mergeUploadedChunks(params: MergeChunksParams): Promise<{
    ok: boolean;
    rawResult?: unknown;
    code?: string;
    message?: string;
  }> {
    const query: Record<string, unknown> = {
      fileId: params.fileId,
      fileName: params.fileName,
      identifier: params.identifier,
      totalSize: params.totalSize,
      templateId: params.templateId,
      datasetId: params.datasetId,
      sample: params.sample === "1" ? "1" : "0",
      taskType: params.taskType || "dataset"
    };
    if (params.directoryId && String(params.directoryId).trim()) {
      query.directoryId = String(params.directoryId).trim();
    }

    const res = await this.requestJson<{ data?: unknown }>("/fileUpload/merge", {
      method: "POST",
      query,
      body: null,
      timeoutMs: params.timeoutMs ?? 30_000,
      signal: params.signal
    });
    if (!res.ok) {
      return {
        ok: false,
        code: res.code,
        message: res.message || `合并请求失败（${res.code}）`
      };
    }
    if (res.data.data !== "ACCEPTED") {
      return {
        ok: false,
        rawResult: res.data.data,
        code: "MERGE_NOT_ACCEPTED",
        message: `合并未被服务端接受（预期 ACCEPTED，实际返回 ${JSON.stringify(res.data.data)}）。`
      };
    }
    return { ok: true, rawResult: res.data.data };
  }

  async setUploadPaused(fileId: string, paused: boolean): Promise<{ ok: boolean; code?: string; message?: string }> {
    const id = encodeURIComponent(String(fileId).trim());
    if (!id) return { ok: false, code: "INVALID_FILE_ID" };
    const res = await this.requestJson(`/fileUpload/pause/${id}`, {
      method: "GET",
      query: { paused: paused ? "true" : "false" },
      timeoutMs: 15_000
    });
    return res.ok ? { ok: true } : { ok: false, code: res.code, message: res.message };
  }

  async cancelUpload(fileId: string): Promise<{ ok: boolean; code?: string; message?: string }> {
    const id = encodeURIComponent(String(fileId).trim());
    if (!id) return { ok: false, code: "INVALID_FILE_ID" };
    const res = await this.requestJson(`/fileUpload/cancel/${id}`, {
      method: "GET",
      timeoutMs: 15_000
    });
    return res.ok ? { ok: true } : { ok: false, code: res.code, message: res.message };
  }

  async pollUploadProgress(
    fileIds: string[],
    signal?: AbortSignal
  ): Promise<{ ok: boolean; items: Record<string, RemoteProgressEntry>; code?: string }> {
    const cleaned = fileIds.map((id) => String(id || "").trim()).filter(Boolean);
    if (!cleaned.length) return { ok: true, items: {} };
    const res = await this.requestJson<{ data?: unknown }>("/fileOperateHistory/progress/poll", {
      method: "GET",
      query: { fileIds: cleaned.join(",") },
      timeoutMs: 15_000,
      signal
    });
    if (!res.ok) return { ok: false, items: {}, code: res.code };

    const items: Record<string, RemoteProgressEntry> = {};
    const raw = res.data.data;
    if (Array.isArray(raw)) {
      for (const entry of raw) {
        if (entry && typeof entry === "object") {
          const norm = normalizeRemoteProgress(cleaned[0], entry as Record<string, unknown>);
          if (norm.fileId) items[norm.fileId] = norm;
        }
      }
    } else if (raw && typeof raw === "object") {
      for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
        if (val && typeof val === "object") {
          const norm = normalizeRemoteProgress(key, val as Record<string, unknown>);
          items[norm.fileId || key] = norm;
        }
      }
    }
    return { ok: true, items };
  }

  async querySingleUploadProgress(
    fileId: string,
    signal?: AbortSignal
  ): Promise<{ ok: boolean; entry: RemoteProgressEntry | null; code?: string }> {
    const id = String(fileId || "").trim();
    if (!id) return { ok: false, entry: null, code: "INVALID_FILE_ID" };

    const res = await this.requestJson<{ data?: Record<string, unknown> }>(
      "/fileOperateHistory/upload/progress/query",
      { method: "GET", query: { fileId: id }, timeoutMs: 15_000, signal }
    );
    if (res.ok && res.data.data && typeof res.data.data === "object") {
      const entry = normalizeRemoteProgress(id, res.data.data);
      if (entry.phase !== null) {
        return { ok: true, entry };
      }
    }

    // Fallback to /fileOperateHistory/list?fileId=... when phase is omitted (strict fileId match!)
    const hist = await this.getUploadHistory(1, 5, { fileId: id }, signal);
    if (hist.ok && hist.rows.length > 0) {
      const matched = hist.rows.find((r) => normalizeResourceId(r.fileId) === id);
      if (matched) {
        return { ok: true, entry: normalizeRemoteProgress(id, matched) };
      }
    }
    return {
      ok: false,
      entry: null,
      code: !hist.ok && (hist.code === "TOKEN_EXPIRED" || hist.code === "AUTH_REQUIRED")
        ? hist.code
        : res.ok
          ? "PROGRESS_EMPTY"
          : res.code
    };
  }

  async querySingleParseProgress(
    fileId: string,
    signal?: AbortSignal
  ): Promise<{ ok: boolean; entry: RemoteProgressEntry | null; code?: string }> {
    const id = String(fileId || "").trim();
    if (!id) return { ok: false, entry: null, code: "INVALID_FILE_ID" };
    const res = await this.requestJson<{ data?: Record<string, unknown> }>(
      "/fileOperateHistory/parse/progress/query",
      { method: "GET", query: { fileId: id }, timeoutMs: 15_000, signal }
    );
    if (!res.ok || !res.data.data || typeof res.data.data !== "object") {
      return { ok: false, entry: null, code: res.ok ? "PARSE_PROGRESS_EMPTY" : res.code };
    }
    return { ok: true, entry: normalizeRemoteProgress(id, res.data.data) };
  }

  async getParseErrorDetails(params: {
    fileId?: string;
    historyId?: string | null;
    pageNum?: number;
    pageSize?: number;
  }): Promise<{ ok: boolean; items: ParseErrorDetailItem[]; total: number; code?: string }> {
    const query: Record<string, unknown> = {
      pageNum: params.pageNum ?? 1,
      pageSize: params.pageSize ?? 25
    };
    if (params.fileId) query.fileId = params.fileId;
    if (params.historyId) query.historyId = params.historyId;

    const res = await this.requestJson<{
      rows?: unknown[];
      data?: { rows?: unknown[]; list?: unknown[]; total?: number } | unknown[];
      total?: string | number;
    }>("/fileOperateHistory/parseErrorDetail/list", { query, timeoutMs: 20_000 });
    if (!res.ok) return { ok: false, items: [], total: 0, code: res.code };

    const rawList = Array.isArray(res.data.rows)
      ? res.data.rows
      : Array.isArray(res.data.data)
        ? res.data.data
        : Array.isArray((res.data.data as { rows?: unknown[] })?.rows)
          ? (res.data.data as { rows: unknown[] }).rows
          : Array.isArray((res.data.data as { list?: unknown[] })?.list)
            ? (res.data.data as { list: unknown[] }).list
            : [];

    const items: ParseErrorDetailItem[] = rawList
      .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object"))
      .map((r) => {
        const msg =
          (typeof r.errorMsg === "string" && r.errorMsg) ||
          (typeof r.errorMessage === "string" && r.errorMessage) ||
          (typeof r.detail === "string" && r.detail) ||
          (typeof r.reason === "string" && r.reason) ||
          (typeof r.message === "string" && r.message) ||
          JSON.stringify(r).slice(0, 260);
        return {
          rowIndex:
            (r.rowNum ?? r.rowIndex ?? r.lineNumber ?? r.recordIndex ?? null) as
              | string
              | number
              | null,
          fieldName:
            typeof (r.fieldName ?? r.columnName ?? r.field) === "string"
              ? String(r.fieldName ?? r.columnName ?? r.field)
              : null,
          errorType:
            typeof (r.errorType ?? r.code) === "string" ? String(r.errorType ?? r.code) : null,
          errorMessage: msg.slice(0, 500),
          raw: r
        };
      });

    const total =
      Number(res.data.total ?? (res.data.data as { total?: number })?.total ?? items.length) ||
      items.length;
    return { ok: true, items, total };
  }

  async getParseLogText(historyRecordId: string): Promise<{ ok: boolean; text: string | null; code?: string }> {
    const id = encodeURIComponent(String(historyRecordId || "").trim());
    if (!id) return { ok: false, text: null, code: "INVALID_HISTORY_ID" };
    const res = await this.requestText(`/fileOperateHistory/parse/log/${id}`, {
      timeoutMs: 20_000,
      maxChars: 16_000
    });
    if (!res.ok) return { ok: false, text: null, code: res.code };
    return { ok: true, text: res.text };
  }

  async collectParseDiagnostics(
    fileId: string,
    knownHistoryRecordId?: string | null,
    knownFailureReason?: string | null
  ): Promise<ParseDiagnosticsBundle> {
    const notes: string[] = [];
    let historyRecordId = knownHistoryRecordId ? String(knownHistoryRecordId).trim() : null;
    let fileName: string | null = null;
    let uploadPhase: string | null = null;
    let failureReason: string | null = knownFailureReason || null;

    if (fileId) {
      const hist = await this.getUploadHistory(1, 5, { fileId });
      if (hist.ok && hist.rows.length > 0) {
        const matched = hist.rows.find((r) => normalizeResourceId(r.fileId) === fileId);
        if (matched) {
          const norm = normalizeRemoteProgress(fileId, matched);
          if (!historyRecordId && norm.historyRecordId) historyRecordId = norm.historyRecordId;
          fileName = norm.fileName;
          uploadPhase = norm.phase;
          if (!failureReason && norm.failureReason) failureReason = norm.failureReason;
        }
      } else if (!hist.ok) {
        notes.push(`查询上传历史记录失败（${hist.code || "UNKNOWN"}）`);
      }
    }

    const [errRes, logRes] = await Promise.all([
      fileId || historyRecordId
        ? this.getParseErrorDetails({ fileId, historyId: historyRecordId, pageNum: 1, pageSize: 25 })
        : Promise.resolve({ ok: false, items: [] as ParseErrorDetailItem[], total: 0, code: "NO_ID" }),
      historyRecordId
        ? this.getParseLogText(historyRecordId)
        : Promise.resolve({ ok: false, text: null as string | null, code: "NO_HISTORY_ID" })
    ]);

    if (!errRes.ok && errRes.code !== "NO_ID") {
      notes.push(`拉取 parseErrorDetail/list 失败（${errRes.code || "UNKNOWN"}）`);
    }
    if (!logRes.ok && historyRecordId) {
      notes.push(`拉取 parse/log/${historyRecordId} 失败（${logRes.code || "UNKNOWN"}）`);
    } else if (!historyRecordId) {
      notes.push("尚未匹配到上传历史记录主键 id，暂未下载 parse/log/{id} 全文。");
    }

    return {
      ok: Boolean(errRes.ok || logRes.ok || failureReason),
      fileId,
      historyRecordId,
      fileName,
      uploadPhase,
      failureReason,
      errorTotal: errRes.total,
      errorItems: errRes.items,
      logExcerpt: logRes.text,
      fetchedAt: Date.now(),
      notes
    };
  }

  /* ==================== Phase 3: Official Template Download & Online Form APIs ==================== */

  private async requestBinary(
    path: string,
    init: { query?: Record<string, unknown>; timeoutMs?: number; maxBytes?: number } = {}
  ): Promise<
    | { ok: true; bytes: Uint8Array; contentType: string; contentDisposition: string | null }
    | { ok: false; code: string; message?: string }
  > {
    const token = await this.getTokenFn();
    if (!token) {
      return { ok: false, code: "AUTH_REQUIRED", message: "未检测到登录凭证，请先在平台登录。" };
    }
    if (!path.startsWith("/") || path.startsWith("//")) {
      return { ok: false, code: "INVALID_API_PATH" };
    }
    const qs = init.query ? serializePlatformQuery(init.query) : "";
    const url = `${API_BASE_URL}${path}${qs ? (path.includes("?") ? "&" : "?") + qs : ""}`;
    if (!url.startsWith(`${TARGET_ORIGIN}/dynamics/`)) {
      return { ok: false, code: "INVALID_API_PATH" };
    }

    const timed = buildTimedSignal(init.timeoutMs ?? 60_000);
    try {
      const response = await this.fetchFn(url, {
        method: "GET",
        headers: new Headers({
          Authorization: `Bearer ${token}`,
          Accept: "application/octet-stream, application/json, */*"
        }),
        credentials: "omit",
        cache: "no-store",
        redirect: "error",
        signal: timed.signal
      });
      if (response.status === 401) {
        return { ok: false, code: "TOKEN_EXPIRED", message: "登录已过期，请刷新页面重新登录。" };
      }
      if (!response.ok) {
        return { ok: false, code: `HTTP_${response.status}`, message: `下载模板失败（HTTP ${response.status}）` };
      }
      const buf = new Uint8Array(await response.arrayBuffer());
      const maxBytes = init.maxBytes ?? 32 * 1024 * 1024;
      if (buf.byteLength > maxBytes) {
        return { ok: false, code: "FILE_TOO_LARGE", message: "模板文件体积超出安全下载上限（32 MB）。" };
      }
      return {
        ok: true,
        bytes: buf,
        contentType: response.headers.get("content-type") || "application/octet-stream",
        contentDisposition: response.headers.get("content-disposition")
      };
    } catch (error) {
      const name = (error as { name?: string })?.name;
      const isTimeout = timed.wasTimedOut() || name === "AbortError" || name === "TimeoutError";
      return {
        ok: false,
        code: isTimeout ? "REQUEST_TIMEOUT" : "NETWORK_ERROR",
        message: isTimeout
          ? "下载模板超时，请稍后重试"
          : error instanceof Error
            ? error.message.slice(0, 180)
            : "下载模板网络异常"
      };
    } finally {
      timed.cleanup();
    }
  }

  private buildTemplateFilename(templateName: string | undefined, templateId: string, ext: ".xlsx" | ".json"): string {
    const clean = sanitizeDownloadFilename(templateName || "数据模板");
    return clean.includes(templateId) ? `${clean}${ext}` : `${clean}_${templateId}${ext}`;
  }

  /**
   * GET /dynamics/datasetFile/download/template?templateId=&datasetId=
   * Official Excel (.xlsx) template download.
   */
  async downloadExcelTemplate(
    templateId: string,
    datasetId?: string | null,
    templateName?: string
  ): Promise<DownloadedTemplateFile> {
    const tid = normalizeResourceId(templateId);
    if (!tid) return { ok: false, code: "INVALID_TEMPLATE_ID", message: "缺少有效的模板 ID。" };
    const did = datasetId ? normalizeResourceId(datasetId) : null;
    const query: Record<string, unknown> = { templateId: tid };
    if (did) query.datasetId = did;

    const res = await this.requestBinary("/datasetFile/download/template", { query, timeoutMs: 60_000 });
    if (!res.ok) return { ok: false, code: res.code, message: res.message };

    // Detect JSON/HTML/text error responses disguised under HTTP 200 (never save error payloads as corrupted .xlsx)
    const ctLower = res.contentType.toLowerCase();
    const isTextOrJsonCt =
      ctLower.includes("application/json") || ctLower.includes("text/html") || ctLower.includes("text/plain");
    const looksLikeZipOrOle =
      res.bytes.byteLength >= 4 &&
      ((res.bytes[0] === 0x50 && res.bytes[1] === 0x4b) ||
        (res.bytes[0] === 0xd0 && res.bytes[1] === 0xcf));

    if (isTextOrJsonCt || (!looksLikeZipOrOle && res.bytes[0] === 0x7b && res.bytes.byteLength < 32_768)) {
      const text = new TextDecoder("utf-8").decode(res.bytes).trim();
      try {
        const parsed = parseLosslessJson<Record<string, unknown>>(text);
        const code = parsed.code != null ? String(parsed.code) : "";
        if (code === "401") {
          return {
            ok: false,
            code: "TOKEN_EXPIRED",
            message: typeof parsed.msg === "string" && parsed.msg ? parsed.msg : "登录已过期，请刷新页面重新登录。"
          };
        }
        if (code && code !== "200" && code !== "0") {
          return {
            ok: false,
            code: "API_BUSINESS_ERROR",
            message: typeof parsed.msg === "string" ? parsed.msg : `服务端返回错误码 ${code}`
          };
        }
        if (typeof parsed.data === "string" && parsed.data.length > 0) {
          const decoded = base64ToUint8Array(parsed.data);
          return {
            ok: true,
            fileName: this.buildTemplateFilename(templateName, tid, ".xlsx"),
            mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            base64: uint8ArrayToBase64(decoded),
            byteLength: decoded.byteLength
          };
        }
        if (isTextOrJsonCt) {
          return {
            ok: false,
            code: "INVALID_TEMPLATE_BINARY",
            message:
              typeof parsed.msg === "string" && parsed.msg
                ? parsed.msg
                : "模板下载接口返回了 JSON 而非有效 Excel 文件。"
          };
        }
      } catch {
        if (isTextOrJsonCt) {
          return {
            ok: false,
            code: "INVALID_TEMPLATE_BINARY",
            message: `模板下载接口返回了非二进制内容（${res.contentType || "text"}），已拦截防止生成损坏的 .xlsx 文件。`
          };
        }
      }
    }

    if (res.bytes.byteLength === 0) {
      return { ok: false, code: "EMPTY_TEMPLATE_FILE", message: "服务端返回了空的 Excel 模板文件。" };
    }

    return {
      ok: true,
      fileName: this.buildTemplateFilename(templateName, tid, ".xlsx"),
      mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      base64: uint8ArrayToBase64(res.bytes),
      byteLength: res.bytes.byteLength
    };
  }

  /**
   * GET /dynamics/convert/download?templateId=&datasetId=
   * Official JSON (.json) template download — handles raw JSON blob, JSON-wrapped text, or Base64 string.
   */
  async downloadJsonTemplate(
    templateId: string,
    datasetId?: string | null,
    templateName?: string
  ): Promise<DownloadedTemplateFile> {
    const tid = normalizeResourceId(templateId);
    if (!tid) return { ok: false, code: "INVALID_TEMPLATE_ID", message: "缺少有效的模板 ID。" };
    const did = datasetId ? normalizeResourceId(datasetId) : null;
    const query: Record<string, unknown> = { templateId: tid };
    if (did) query.datasetId = did;

    const res = await this.requestBinary("/convert/download", { query, timeoutMs: 60_000 });
    if (!res.ok) return { ok: false, code: res.code, message: res.message };

    let finalBytes = res.bytes;
    const text = new TextDecoder("utf-8").decode(res.bytes).trim();
    if (text.startsWith("{") && text.endsWith("}")) {
      try {
        const parsed = parseLosslessJson<Record<string, unknown>>(text);
        const code = parsed.code != null ? String(parsed.code) : null;
        if (code === "401") {
          return {
            ok: false,
            code: "TOKEN_EXPIRED",
            message: typeof parsed.msg === "string" && parsed.msg ? parsed.msg : "登录已过期，请刷新页面重新登录。"
          };
        }
        if (code && code !== "200" && code !== "0") {
          return {
            ok: false,
            code: "API_BUSINESS_ERROR",
            message: typeof parsed.msg === "string" ? parsed.msg : `服务端返回错误码 ${code}`
          };
        }
        // Unwrap Spring R<String> Base64 or JSON string payload when present
        if (code && typeof parsed.data === "string" && parsed.data.trim().length > 0) {
          const inner = parsed.data.trim();
          if (inner.startsWith("{") || inner.startsWith("[")) {
            finalBytes = new TextEncoder().encode(inner);
          } else {
            try {
              const b64Bytes = base64ToUint8Array(inner.replace(/^data:[^;]+;base64,/i, ""));
              const decodedText = new TextDecoder("utf-8").decode(b64Bytes).trim();
              finalBytes = decodedText.startsWith("{") || decodedText.startsWith("[")
                ? b64Bytes
                : new TextEncoder().encode(inner);
            } catch {
              finalBytes = new TextEncoder().encode(inner);
            }
          }
        }
      } catch {
        // Keep raw lossless JSON bytes verbatim!
      }
    } else if (/^[A-Za-z0-9+/=\r\n]+$/.test(text) && text.length >= 16) {
      // Bare Base64-encoded JSON text
      try {
        const b64Bytes = base64ToUint8Array(text.replace(/\s+/g, ""));
        const decodedText = new TextDecoder("utf-8").decode(b64Bytes).trim();
        if (decodedText.startsWith("{") || decodedText.startsWith("[")) {
          finalBytes = b64Bytes;
        }
      } catch {
        // Keep original bytes
      }
    }

    return {
      ok: true,
      fileName: this.buildTemplateFilename(templateName, tid, ".json"),
      mimeType: "application/json; charset=utf-8",
      base64: uint8ArrayToBase64(finalBytes),
      byteLength: finalBytes.byteLength
    };
  }

  /**
   * GET /dynamics/dataTempStorage/dataset
   * Read-only lookup of the user's latest auto-saved online form draft.
   */
  async getAutoSavedFormDraft(): Promise<{
    ok: boolean;
    draft: { datasetId: string | null; dataTempJson: unknown } | null;
    code?: string;
    message?: string;
  }> {
    const res = await this.requestJson<{ data?: unknown }>("/dataTempStorage/dataset");
    if (!res.ok) return { ok: false, draft: null, code: res.code, message: res.message };
    const list = Array.isArray(res.data.data)
      ? res.data.data
      : res.data.data && typeof res.data.data === "object"
        ? [res.data.data]
        : [];
    const first = list[0] as Record<string, unknown> | undefined;
    if (!first) return { ok: true, draft: null };
    return {
      ok: true,
      draft: {
        datasetId: normalizeResourceId(first.datasetId),
        dataTempJson: first.dataTempJson ?? null
      }
    };
  }

  /**
   * POST /dynamics/dataTempStorage — writes flat top-level block `dataTempJson`
   * so refreshing `/create/upload-data` natively triggers "发现暂存数据 → 继续填写".
   * MUST ONLY be called after explicit user button confirmation.
   */
  async saveAutoFormDraft(
    datasetId: string,
    dataTempJson: Record<string, unknown> | string
  ): Promise<OnlineFormWriteResult> {
    const did = normalizeResourceId(datasetId);
    if (!did) return { ok: false, code: "INVALID_DATASET_ID", message: "缺少有效的目标数据集 ID。" };
    const payload = {
      datasetId: did,
      dataTempJson
    };
    const res = await this.requestJson<Record<string, unknown>>("/dataTempStorage", {
      method: "POST",
      body: JSON.stringify(payload),
      timeoutMs: 30_000
    });
    if (!res.ok) return { ok: false, code: res.code, message: res.message };
    return { ok: true, raw: res.data };
  }

  /**
   * POST /dynamics/business/StorageBusinessData — explicit manual form draft save.
   * MUST ONLY be called after explicit user button confirmation.
   */
  async saveManualFormDraft(params: {
    datasetId: string;
    content: Record<string, unknown>;
    sample: "0" | "1";
    recordId?: string | null;
  }): Promise<OnlineFormWriteResult> {
    const did = normalizeResourceId(params.datasetId);
    if (!did) return { ok: false, code: "INVALID_DATASET_ID", message: "缺少有效的目标数据集 ID。" };
    const body = {
      content: params.content,
      meta: {
        dataset_id: did,
        ...(params.recordId ? { id: String(params.recordId) } : {})
      },
      dbData: {
        sample: params.sample === "1" ? "1" : "0"
      }
    };
    const res = await this.requestJson<Record<string, unknown>>("/business/StorageBusinessData", {
      method: "POST",
      body: JSON.stringify(body),
      timeoutMs: 30_000
    });
    if (!res.ok) return { ok: false, code: res.code, message: res.message };
    const d = res.data.data && typeof res.data.data === "object" ? (res.data.data as Record<string, unknown>) : {};
    return {
      ok: true,
      recordId: normalizeResourceId(d.id ?? res.data.data),
      raw: res.data
    };
  }

  /**
   * POST /dynamics/business — explicit online single-record submit.
   * MUST ONLY be called after explicit user button confirmation.
   */
  async submitOnlineFormRecord(params: {
    datasetId: string;
    content: Record<string, unknown>;
    sample: "0" | "1";
    recordId?: string | null;
  }): Promise<OnlineFormWriteResult> {
    const did = normalizeResourceId(params.datasetId);
    if (!did) return { ok: false, code: "INVALID_DATASET_ID", message: "缺少有效的目标数据集 ID。" };
    const body = {
      content: params.content,
      meta: {
        dataset_id: did,
        ...(params.recordId ? { id: String(params.recordId) } : {})
      },
      dbData: {
        sample: params.sample === "1" ? "1" : "0"
      }
    };
    const res = await this.requestJson<Record<string, unknown>>("/business", {
      method: "POST",
      body: JSON.stringify(body),
      timeoutMs: 30_000
    });
    if (!res.ok) return { ok: false, code: res.code, message: res.message };
    const d = res.data.data && typeof res.data.data === "object" ? (res.data.data as Record<string, unknown>) : {};
    return {
      ok: true,
      recordId: normalizeResourceId(d.id ?? res.data.data),
      raw: res.data
    };
  }

  /**
   * POST /dynamics/common/upload — single form attachment upload (official typo `bussinessType` preserved).
   * MUST ONLY be called after explicit user file selection & confirmation.
   */
  async uploadFormAttachment(params: {
    fileName: string;
    mimeType?: string;
    bytes: Uint8Array;
    targetType?: string;
    bussinessType?: string;
  }): Promise<UploadedAttachmentResult> {
    if (!params.fileName || params.bytes.byteLength === 0) {
      return { ok: false, code: "INVALID_FILE", message: "附件为空或缺少文件名。" };
    }
    const safeCopy = new Uint8Array(params.bytes.byteLength);
    safeCopy.set(params.bytes);
    const fd = new FormData();
    fd.append(
      "file",
      new Blob([safeCopy.buffer], { type: params.mimeType || "application/octet-stream" }),
      params.fileName
    );
    if (params.bussinessType && params.bussinessType.trim()) {
      fd.append("bussinessType", params.bussinessType.trim());
    }
    fd.append("targetType", params.targetType?.trim() || "dataset");

    const res = await this.requestJson<Record<string, unknown>>("/common/upload", {
      method: "POST",
      body: fd,
      timeoutMs: 120_000
    });
    if (!res.ok) return { ok: false, code: res.code, message: res.message };
    const d = res.data.data && typeof res.data.data === "object" ? (res.data.data as Record<string, unknown>) : res.data;
    return {
      ok: true,
      fileName: typeof d.fileName === "string" ? d.fileName : typeof d.newFileName === "string" ? d.newFileName : null,
      url: typeof d.url === "string" ? d.url : null,
      originalFilename: typeof d.originalFilename === "string" ? d.originalFilename : params.fileName
    };
  }

  /* ==================== Personal Asset Insights & Controlled Lifecycle Actions (Batch 1) ==================== */

  async getTemplateReviewLogs(templateId: string): Promise<{
    ok: boolean;
    logs: Record<string, unknown>[];
    code?: string;
  }> {
    const id = normalizeResourceId(templateId);
    if (!id) return { ok: false, logs: [], code: "INVALID_TEMPLATE_ID" };
    const res = await this.requestJson<{ data?: unknown; rows?: unknown }>(`/templateByUser/getReviewLogs/${id}`);
    if (!res.ok) return { ok: false, logs: [], code: res.code };
    const raw = Array.isArray(res.data.data)
      ? res.data.data
      : Array.isArray(res.data.rows)
        ? res.data.rows
        : [];
    return {
      ok: true,
      logs: raw.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === "object"))
    };
  }

  async getDatasetReviewLogs(datasetId: string): Promise<{
    ok: boolean;
    logs: Record<string, unknown>[];
    history: Record<string, unknown>[];
    code?: string;
  }> {
    const id = normalizeResourceId(datasetId);
    if (!id) return { ok: false, logs: [], history: [], code: "INVALID_DATASET_ID" };
    const [logsRes, histRes] = await Promise.all([
      this.requestJson<{ data?: unknown; rows?: unknown }>(`/datasetByUser/getReviewLogs/${id}`),
      this.requestJson<{ data?: unknown; rows?: unknown }>(`/dataset/reviewHistoryList/${id}`)
    ]);
    if (!logsRes.ok && !histRes.ok) {
      return { ok: false, logs: [], history: [], code: logsRes.code || histRes.code };
    }
    const pickArr = (r: { ok: boolean; data?: { data?: unknown; rows?: unknown } }): Record<string, unknown>[] => {
      if (!r.ok || !r.data) return [];
      const arr = Array.isArray(r.data.data) ? r.data.data : Array.isArray(r.data.rows) ? r.data.rows : [];
      return arr.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === "object"));
    };
    return { ok: true, logs: pickArr(logsRes), history: pickArr(histRes) };
  }

  async checkDatasetSampleFull(datasetId: string): Promise<{
    ok: boolean;
    sampleFull: boolean | null;
    raw?: unknown;
    code?: string;
  }> {
    const id = normalizeResourceId(datasetId);
    if (!id) return { ok: false, sampleFull: null, code: "INVALID_DATASET_ID" };
    const res = await this.requestJson<{ data?: unknown }>("/dataset/sampleFull", {
      query: { datasetId: id }
    });
    if (!res.ok) return { ok: false, sampleFull: null, code: res.code };
    return {
      ok: true,
      sampleFull: typeof res.data.data === "boolean" ? res.data.data : null,
      raw: res.data.data
    };
  }

  /**
   * Read-only paginated business record query inside a dataset:
   * POST /dynamics/business/queryBusinessData?pageNum=...&pageSize=...
   */
  async queryDatasetBusinessData(params: {
    datasetId: string;
    pageNum?: number;
    pageSize?: number;
    conditions?: Record<string, unknown>;
    needMasking?: boolean;
  }): Promise<{
    ok: boolean;
    total: number;
    rows: Record<string, unknown>[];
    code?: string;
    message?: string;
  }> {
    const id = normalizeResourceId(params.datasetId);
    if (!id) return { ok: false, total: 0, rows: [], code: "INVALID_DATASET_ID", message: "无效的数据集 ID。" };
    const pageNum = Math.max(1, Math.floor(params.pageNum ?? 1));
    const pageSize = Math.max(1, Math.min(30, Math.floor(params.pageSize ?? 10)));
    const body = {
      datasetId: id,
      conditions: params.conditions || {},
      needMasking: params.needMasking !== false
    };
    const res = await this.requestJson<{
      rows?: unknown[];
      total?: string | number;
      data?: { rows?: unknown[]; list?: unknown[]; records?: unknown[]; total?: string | number } | unknown[];
    }>("/business/queryBusinessData", {
      method: "POST",
      query: { pageNum, pageSize },
      body: JSON.stringify(body),
      timeoutMs: 25_000
    });
    if (!res.ok) {
      return { ok: false, total: 0, rows: [], code: res.code, message: res.message };
    }
    const d = res.data.data;
    const rawList = Array.isArray(res.data.rows)
      ? res.data.rows
      : Array.isArray(d)
        ? d
        : Array.isArray((d as { rows?: unknown[] } | undefined)?.rows)
          ? (d as { rows: unknown[] }).rows
          : Array.isArray((d as { list?: unknown[] } | undefined)?.list)
            ? (d as { list: unknown[] }).list
            : Array.isArray((d as { records?: unknown[] } | undefined)?.records)
              ? (d as { records: unknown[] }).records
              : [];
    const rows = rawList.filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object"));
    const totalRaw =
      res.data.total ??
      (d && !Array.isArray(d) ? (d as { total?: string | number }).total : undefined) ??
      rows.length;
    return { ok: true, total: Number(totalRaw) || rows.length, rows };
  }

  /**
   * Read-only dataset statistics breakdown:
   * GET /dynamics/business/statisticsByDatasetId?datasetId=...
   */
  async getDatasetBusinessStats(datasetId: string): Promise<{
    ok: boolean;
    stats: unknown;
    code?: string;
  }> {
    const id = normalizeResourceId(datasetId);
    if (!id) return { ok: false, stats: null, code: "INVALID_DATASET_ID" };
    const res = await this.requestJson<{ data?: unknown }>("/business/statisticsByDatasetId", {
      query: { datasetId: id }
    });
    if (!res.ok) return { ok: false, stats: null, code: res.code };
    return { ok: true, stats: res.data.data ?? res.data };
  }

  /**
   * Read-only fetch of user collections (datasets / templates / fragments via `collectionLogs/list`,
   * or individual business records via `dataCollection/list`).
   */
  async listMyCollections(params: {
    kind?: "dataset" | "template" | "fragment" | "data";
    keyword?: string;
    pageNum?: number;
    pageSize?: number;
  } = {}): Promise<{
    ok: boolean;
    kind: "dataset" | "template" | "fragment" | "data";
    total: number;
    rows: Record<string, unknown>[];
    code?: string;
  }> {
    const kind = params.kind || "dataset";
    const pageNum = Math.max(1, Math.floor(params.pageNum ?? 1));
    const pageSize = Math.max(1, Math.min(50, Math.floor(params.pageSize ?? 20)));
    const kw = String(params.keyword || "").trim();

    const path = kind === "data" ? "/dataCollection/list" : "/collectionLogs/list";
    const query: Record<string, unknown> = { pageNum, pageSize };
    if (kind === "dataset") {
      query.collectionType = "1";
      if (kw) query.datasetName = kw;
    } else if (kind === "template") {
      query.collectionType = "3";
      query.templateType = "0";
      if (kw) query.templateName = kw;
    } else if (kind === "fragment") {
      query.collectionType = "3";
      query.templateType = "1";
      if (kw) query.templateName = kw;
    } else if (kw) {
      query.datasetName = kw;
    }

    const res = await this.requestJson<{ rows?: unknown[]; total?: string | number }>(path, { query });
    if (!res.ok) return { ok: false, kind, total: 0, rows: [], code: res.code };
    const rows = Array.isArray(res.data.rows)
      ? res.data.rows.filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object"))
      : [];
    return { ok: true, kind, total: Number(res.data.total ?? rows.length) || rows.length, rows };
  }

  /**
   * Controlled L1 write: toggle collection/bookmark on a dataset, template, fragment, or data record.
   * NEVER exposed as an autonomous LLM tool — invoked strictly on explicit user card click.
   */
  async toggleCollection(params: {
    kind: "dataset" | "template" | "fragment" | "data";
    targetId: string;
    datasetId?: string;
    collect: boolean;
  }): Promise<PlatformWriteActionResult> {
    const id = normalizeResourceId(params.targetId);
    if (!id) return { ok: false, code: "INVALID_ID", message: "缺少有效的目标对象 ID。" };
    const statusNum = params.collect ? 1 : 0;
    const actionText = params.collect ? "收藏" : "取消收藏";

    if (params.kind === "data") {
      const did = normalizeResourceId(params.datasetId);
      if (!did) return { ok: false, code: "INVALID_DATASET_ID", message: "收藏单条业务数据需要提供所属数据集 ID。" };
      const res = await this.requestJson<Record<string, unknown>>("/dataCollection/handle", {
        method: "POST",
        body: JSON.stringify({ dataId: id, datasetId: did, collectionStatus: statusNum })
      });
      if (!res.ok) return { ok: false, code: res.code, message: res.message || `${actionText}失败。` };
      return { ok: true, message: `${actionText}成功。`, data: res.data };
    }

    const collectionType = params.kind === "dataset" ? "1" : "3";
    const res = await this.requestJson<Record<string, unknown>>(
      `/collectionLogs/${encodeURIComponent(id)}/${statusNum}/${collectionType}`
    );
    if (!res.ok) return { ok: false, code: res.code, message: res.message || `${actionText}失败。` };
    return { ok: true, message: `${actionText}成功。`, data: res.data };
  }

  /**
   * Controlled L2 danger write: delete a template owned by the current user (`GET /templateByUser/delete/{id}`).
   */
  async deleteMyTemplate(templateId: string): Promise<PlatformWriteActionResult> {
    const id = normalizeResourceId(templateId);
    if (!id) return { ok: false, code: "INVALID_TEMPLATE_ID", message: "无效的模板 ID。" };
    const res = await this.requestJson<Record<string, unknown>>(`/templateByUser/delete/${encodeURIComponent(id)}`);
    if (!res.ok) return { ok: false, code: res.code, message: res.message || "删除模板失败。" };
    return { ok: true, message: `已删除模板（ID: ${id}）。`, data: res.data };
  }

  /**
   * Controlled L2 danger write: delete a template fragment owned by the current user (`GET /fragmentByUser/delete/{id}`).
   */
  async deleteMyFragment(templateId: string): Promise<PlatformWriteActionResult> {
    const id = normalizeResourceId(templateId);
    if (!id) return { ok: false, code: "INVALID_TEMPLATE_ID", message: "无效的模板片段 ID。" };
    const res = await this.requestJson<Record<string, unknown>>(`/fragmentByUser/delete/${encodeURIComponent(id)}`);
    if (!res.ok) return { ok: false, code: res.code, message: res.message || "删除模板片段失败。" };
    return { ok: true, message: `已删除模板片段（ID: ${id}）。`, data: res.data };
  }

  /**
   * Controlled L2 danger write: delete a dataset owned by the current user (`GET /datasetByUser/delete/{id}`).
   */
  async deleteMyDataset(datasetId: string): Promise<PlatformWriteActionResult> {
    const id = normalizeResourceId(datasetId);
    if (!id) return { ok: false, code: "INVALID_DATASET_ID", message: "无效的数据集 ID。" };
    const res = await this.requestJson<Record<string, unknown>>(`/datasetByUser/delete/${encodeURIComponent(id)}`);
    if (!res.ok) return { ok: false, code: res.code, message: res.message || "删除数据集失败。" };
    return { ok: true, message: `已删除数据集（ID: ${id}）。`, data: res.data };
  }

  /**
   * Controlled L2 write: disable ("2") or enable ("1") a template (`GET /template/{id}/{disableStatus}`).
   */
  async setTemplateDisableStatus(templateId: string, disableStatus: "1" | "2"): Promise<PlatformWriteActionResult> {
    const id = normalizeResourceId(templateId);
    if (!id) return { ok: false, code: "INVALID_TEMPLATE_ID", message: "无效的模板 ID。" };
    const verb = disableStatus === "2" ? "停用" : "启用";
    const res = await this.requestJson<Record<string, unknown>>(
      `/template/${encodeURIComponent(id)}/${disableStatus}`
    );
    if (!res.ok) return { ok: false, code: res.code, message: res.message || `${verb}模板失败。` };
    return { ok: true, message: `已${verb}模板（ID: ${id}）。`, data: res.data };
  }

  /**
   * Controlled L2 write: disable ("2") or enable ("1") a dataset (`GET /dataset/{id}/{disableStatus}`).
   */
  async setDatasetDisableStatus(datasetId: string, disableStatus: "1" | "2"): Promise<PlatformWriteActionResult> {
    const id = normalizeResourceId(datasetId);
    if (!id) return { ok: false, code: "INVALID_DATASET_ID", message: "无效的数据集 ID。" };
    const verb = disableStatus === "2" ? "停用" : "启用";
    const res = await this.requestJson<Record<string, unknown>>(
      `/dataset/${encodeURIComponent(id)}/${disableStatus}`
    );
    if (!res.ok) return { ok: false, code: res.code, message: res.message || `${verb}数据集失败。` };
    return { ok: true, message: `已${verb}数据集（ID: ${id}）。`, data: res.data };
  }

  /* ==================== Batch 2: Official Export, Review, Pre-Release & Record Ops ==================== */

  /**
   * Read-only precheck for official multi-volume dataset export:
   * POST /dynamics/dataset/export/precheck (body: raw JSON array of lossless 64-bit integer IDs).
   */
  async precheckDatasetExport(datasetIds: string[]): Promise<{
    ok: boolean;
    items: Array<{
      datasetId: string;
      canExport: boolean;
      totalRows: number | null;
      estimatedPartCount: number | null;
      rejectReason: string | null;
      raw?: Record<string, unknown>;
    }>;
    code?: string;
    message?: string;
  }> {
    const ids = datasetIds
      .map((x) => normalizeResourceId(x))
      .filter((x): x is string => Boolean(x && /^\d{6,30}$/.test(x)));
    if (ids.length === 0) {
      return { ok: false, items: [], code: "INVALID_DATASET_ID", message: "缺少有效的数据集 ID。" };
    }
    const rawBody = `[${ids.join(",")}]`;
    const res = await this.requestJson<{ data?: unknown; rows?: unknown }>("/dataset/export/precheck", {
      method: "POST",
      body: rawBody,
      timeoutMs: 25_000
    });
    if (!res.ok) {
      return { ok: false, items: [], code: res.code, message: res.message || "导出预检失败。" };
    }
    const rawList = Array.isArray(res.data.data)
      ? res.data.data
      : Array.isArray(res.data.rows)
        ? res.data.rows
        : res.data.data && typeof res.data.data === "object"
          ? [res.data.data]
          : [];
    const items = rawList
      .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === "object"))
      .map((r) => {
        const rejectReason = typeof r.rejectReason === "string" && r.rejectReason.trim() ? r.rejectReason.trim() : null;
        const canExport =
          typeof r.canExport === "boolean"
            ? r.canExport
            : typeof r.allowed === "boolean"
              ? r.allowed
              : !rejectReason;
        const totalRows = r.totalRows != null ? Number(r.totalRows) : r.dataCount != null ? Number(r.dataCount) : null;
        const estParts = r.estimatedPartCount != null ? Number(r.estimatedPartCount) : null;
        return {
          datasetId: normalizeResourceId(r.datasetId ?? r.id) || ids[0],
          canExport,
          totalRows: totalRows != null && Number.isFinite(totalRows) ? totalRows : null,
          estimatedPartCount: estParts != null && Number.isFinite(estParts) ? estParts : null,
          rejectReason,
          raw: r
        };
      });
    return { ok: true, items };
  }

  /**
   * Starts an official async multi-volume dataset export task on the server:
   * POST /dynamics/dataset/export/task
   */
  async createDatasetExportTask(params: {
    datasetIds: string[];
    includeData?: boolean;
    includeAttachments?: boolean;
    format?: "JSON" | "XLSX";
    templateType?: string;
    fieldScope?: "ALL" | "PARTIAL";
    selectedFields?: string[];
  }): Promise<{
    ok: boolean;
    results: Array<{
      datasetId: string;
      taskId: string | null;
      estimatedPartCount: number | null;
      rejectReason: string | null;
    }>;
    code?: string;
    message?: string;
  }> {
    const ids = params.datasetIds
      .map((x) => normalizeResourceId(x))
      .filter((x): x is string => Boolean(x && /^\d{6,30}$/.test(x)));
    if (ids.length === 0) {
      return { ok: false, results: [], code: "INVALID_DATASET_ID", message: "缺少有效的数据集 ID。" };
    }
    const format = params.format === "XLSX" ? "XLSX" : "JSON";
    const includeData = params.includeData !== false;
    const includeAttachments = params.includeAttachments !== false;
    const fieldScope = params.fieldScope === "PARTIAL" ? "PARTIAL" : "ALL";
    const selectedFields = Array.isArray(params.selectedFields) ? params.selectedFields : [];
    // Serialize datasetIds as raw JSON integer literals to preserve 19-digit Snowflake Long precision
    const restObj: Record<string, unknown> = {
      includeData,
      includeAttachments,
      fieldScope,
      selectedFields,
      format,
      ...(format === "XLSX" ? { templateType: params.templateType || "DEFAULT" } : {})
    };
    const restJson = JSON.stringify(restObj).slice(1); // strip leading '{'
    const rawBody = `{"datasetIds":[${ids.join(",")}],${restJson}`;

    const res = await this.requestJson<{ data?: unknown }>("/dataset/export/task", {
      method: "POST",
      body: rawBody,
      timeoutMs: 30_000
    });
    if (!res.ok) {
      return { ok: false, results: [], code: res.code, message: res.message || "创建官方导出任务失败。" };
    }
    const rawList = Array.isArray(res.data.data)
      ? res.data.data
      : res.data.data && typeof res.data.data === "object"
        ? [res.data.data]
        : [];
    const results = rawList
      .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === "object"))
      .map((r) => ({
        datasetId: normalizeResourceId(r.datasetId) || ids[0],
        taskId: normalizeResourceId(r.taskId ?? r.id),
        estimatedPartCount:
          r.estimatedPartCount != null && Number.isFinite(Number(r.estimatedPartCount))
            ? Number(r.estimatedPartCount)
            : null,
        rejectReason: typeof r.rejectReason === "string" && r.rejectReason.trim() ? r.rejectReason.trim() : null
      }));
    return { ok: true, results };
  }

  /**
   * Read-only list of sealed/available export volumes for a download task:
   * GET /dynamics/dataset/export/parts/{taskId}
   */
  async getDatasetExportParts(taskId: string): Promise<{
    ok: boolean;
    taskStatus: string | null;
    parts: Array<{
      partNo: number;
      fileName?: string;
      byteSize?: number;
      rowCount?: number;
      status?: string;
    }>;
    raw?: unknown;
    code?: string;
    message?: string;
  }> {
    const id = normalizeResourceId(taskId);
    if (!id) return { ok: false, taskStatus: null, parts: [], code: "INVALID_TASK_ID", message: "无效的导出任务 ID。" };
    const res = await this.requestJson<{ data?: unknown; rows?: unknown }>(
      `/dataset/export/parts/${encodeURIComponent(id)}`
    );
    if (!res.ok) {
      return { ok: false, taskStatus: null, parts: [], code: res.code, message: res.message || "查询分卷列表失败。" };
    }
    const d = res.data.data;
    const obj = d && typeof d === "object" && !Array.isArray(d) ? (d as Record<string, unknown>) : null;
    const rawParts = Array.isArray(d)
      ? d
      : Array.isArray(obj?.parts)
        ? obj.parts
        : Array.isArray(obj?.rows)
          ? obj.rows
          : Array.isArray(res.data.rows)
            ? res.data.rows
            : [];
    const parts = rawParts
      .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === "object"))
      .map((p, idx) => ({
        partNo: Number(p.partNo ?? p.partIndex ?? idx + 1) || idx + 1,
        fileName:
          typeof p.fileName === "string"
            ? p.fileName
            : typeof p.name === "string"
              ? p.name
              : undefined,
        byteSize:
          p.byteSize != null
            ? Number(p.byteSize)
            : p.fileSize != null
              ? Number(p.fileSize)
              : p.size != null
                ? Number(p.size)
                : undefined,
        rowCount: p.rowCount != null ? Number(p.rowCount) : undefined,
        status: p.status != null ? String(p.status) : p.partStatus != null ? String(p.partStatus) : undefined
      }));
    const taskStatus =
      obj && (obj.status ?? obj.phase ?? obj.taskStatus ?? obj.uploadPhase) != null
        ? String(obj.status ?? obj.phase ?? obj.taskStatus ?? obj.uploadPhase)
        : null;
    return { ok: true, taskStatus, parts, raw: d };
  }

  async pauseDatasetExportTask(taskId: string, paused: boolean): Promise<PlatformWriteActionResult> {
    const id = normalizeResourceId(taskId);
    if (!id) return { ok: false, code: "INVALID_TASK_ID", message: "无效的导出任务 ID。" };
    const res = await this.requestJson<Record<string, unknown>>(
      `/dataset/export/pause/${encodeURIComponent(id)}`,
      { query: { paused: paused ? "true" : "false" } }
    );
    if (!res.ok) return { ok: false, code: res.code, message: res.message || `${paused ? "暂停" : "恢复"}导出任务失败。` };
    return { ok: true, message: paused ? "已暂停导出任务。" : "已恢复导出任务。", data: res.data };
  }

  async cancelDatasetExportTask(taskId: string): Promise<PlatformWriteActionResult> {
    const id = normalizeResourceId(taskId);
    if (!id) return { ok: false, code: "INVALID_TASK_ID", message: "无效的导出任务 ID。" };
    const res = await this.requestJson<Record<string, unknown>>(`/dataset/export/cancel/${encodeURIComponent(id)}`);
    if (!res.ok) return { ok: false, code: res.code, message: res.message || "取消导出任务失败。" };
    return { ok: true, message: "已取消官方导出任务。", data: res.data };
  }

  /**
   * Downloads a sealed export volume inside the trusted SW with auth headers:
   * GET /dynamics/dataset/export/part/{taskId}/{partNo}
   */
  async downloadDatasetExportPart(
    taskId: string,
    partNo: number,
    fallbackName?: string,
    options?: { timeoutMs?: number; maxBytes?: number; signal?: AbortSignal }
  ): Promise<DownloadedTemplateFile> {
    const id = normalizeResourceId(taskId);
    if (!id || !Number.isFinite(partNo) || partNo < 1) {
      return { ok: false, code: "INVALID_PART", message: "缺少有效的任务 ID 或分卷编号。" };
    }
    const token = await this.getTokenFn();
    if (!token) return { ok: false, code: "AUTH_REQUIRED", message: "未登录平台，无法下载分卷。" };
    const url = `${API_BASE_URL}/dataset/export/part/${encodeURIComponent(id)}/${Math.floor(partNo)}`;
    const maxBytes = options?.maxBytes ?? 40 * 1024 * 1024;
    const timed = buildTimedSignal(options?.timeoutMs ?? 120_000, options?.signal);
    try {
      const resp = await this.fetchFn(url, {
        method: "GET",
        credentials: "include",
        headers: { Authorization: `Bearer ${token}` },
        signal: timed.signal
      });
      if (resp.status === 401) {
        return { ok: false, code: "TOKEN_EXPIRED", message: "登录已过期，请刷新页面重新登录。" };
      }
      if (!resp.ok) {
        return { ok: false, code: `HTTP_${resp.status}`, message: `下载分卷失败（HTTP ${resp.status}）。` };
      }
      const ct = resp.headers.get("content-type") || "application/octet-stream";
      if (ct.includes("application/json")) {
        const txt = await resp.text();
        const parsed = parseLosslessJson<{ code?: number | string; msg?: string }>(txt);
        if (String(parsed?.code ?? "") === "401") {
          return { ok: false, code: "TOKEN_EXPIRED", message: parsed?.msg || "登录已过期，请刷新页面重新登录。" };
        }
        return { ok: false, code: `BIZ_${parsed?.code ?? 500}`, message: parsed?.msg || "分卷尚未就绪或不可下载。" };
      }
      const declaredLen = Number(resp.headers.get("content-length") || "");
      if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
        return {
          ok: false,
          code: "FILE_TOO_LARGE",
          message: `导出分卷体积超出扩展内存下载安全上限（${Math.round(maxBytes / (1024 * 1024))} MB），请前往平台「上传下载记录」页面直接下载。`
        };
      }
      const disp = resp.headers.get("content-disposition") || "";
      const fnMatch = /filename\*=UTF-8''([^;]+)|filename="?([^";]+)"?/i.exec(disp);
      let rawName = fallbackName || `dataset_export_${id}_part${Math.floor(partNo)}.zip`;
      if (fnMatch) {
        const captured = (fnMatch[1] || fnMatch[2] || "").trim();
        if (captured) {
          try {
            rawName = decodeURIComponent(captured);
          } catch {
            // Literal '%' in Content-Disposition filename="..." must not throw URIError
            rawName = captured;
          }
        }
      }
      const buf = new Uint8Array(await resp.arrayBuffer());
      if (buf.byteLength > maxBytes) {
        return {
          ok: false,
          code: "FILE_TOO_LARGE",
          message: `导出分卷体积超出扩展内存下载安全上限（${Math.round(maxBytes / (1024 * 1024))} MB），请前往平台「上传下载记录」页面直接下载。`
        };
      }
      return {
        ok: true,
        fileName:
          sanitizeDownloadFilename(rawName) || `export_${id}_part${Math.floor(partNo)}.zip`,
        mimeType: ct,
        base64: uint8ArrayToBase64(buf),
        byteLength: buf.byteLength
      };
    } catch (err) {
      if (timed.wasExternalAbort()) {
        return { ok: false, code: "ABORTED", message: "已取消分卷下载。" };
      }
      const name = (err as { name?: string })?.name;
      const isTimeout = timed.wasTimedOut() || name === "AbortError" || name === "TimeoutError";
      return {
        ok: false,
        code: isTimeout ? "REQUEST_TIMEOUT" : "NETWORK_ERROR",
        message: isTimeout
          ? "下载分卷超时，请稍后重试或前往平台「上传下载记录」下载。"
          : err instanceof Error
            ? err.message
            : "下载分卷网络异常。"
      };
    } finally {
      timed.cleanup();
    }
  }

  /** Read-only count of reviewable records in a dataset (`GET /dataset/getBatchCount/{datasetId}`). */
  async getDatasetSubmitBatchCount(datasetId: string): Promise<{ ok: boolean; count: number | null; raw?: unknown }> {
    const id = normalizeResourceId(datasetId);
    if (!id) return { ok: false, count: null };
    const res = await this.requestJson<{ data?: unknown }>(`/dataset/getBatchCount/${encodeURIComponent(id)}`);
    if (!res.ok) return { ok: false, count: null };
    const d = res.data.data;
    const n =
      typeof d === "number" || typeof d === "string"
        ? Number(d)
        : d && typeof d === "object"
          ? Number((d as Record<string, unknown>).count ?? (d as Record<string, unknown>).canSubmitCount)
          : NaN;
    return { ok: true, count: Number.isFinite(n) ? n : null, raw: d };
  }

  /** Read-only count of deletable records in a dataset (`GET /business/getDeleteBatchCount/{datasetId}`). */
  async getDatasetDeleteBatchCount(datasetId: string): Promise<{ ok: boolean; count: number | null; raw?: unknown }> {
    const id = normalizeResourceId(datasetId);
    if (!id) return { ok: false, count: null };
    const res = await this.requestJson<{ data?: unknown }>(`/business/getDeleteBatchCount/${encodeURIComponent(id)}`);
    if (!res.ok) return { ok: false, count: null };
    const d = res.data.data;
    const n =
      typeof d === "number" || typeof d === "string"
        ? Number(d)
        : d && typeof d === "object"
          ? Number((d as Record<string, unknown>).canDeleteCount ?? (d as Record<string, unknown>).count)
          : NaN;
    return { ok: true, count: Number.isFinite(n) ? n : null, raw: d };
  }

  /**
   * Controlled L2 write: submit ("1") or recall ("0") dataset records for review (`POST /dataset/submitReview`).
   */
  async submitOrRecallDatasetReview(params: {
    datasetId: string;
    operationType: "1" | "0";
    dataIds?: string[];
    excludeIds?: string[];
    isChooseAll?: boolean;
  }): Promise<PlatformWriteActionResult> {
    const id = normalizeResourceId(params.datasetId);
    if (!id) return { ok: false, code: "INVALID_DATASET_ID", message: "无效的数据集 ID。" };
    const isAll = params.isChooseAll ?? (!params.dataIds || params.dataIds.length === 0);
    const dataIds = isAll ? [] : (params.dataIds || []).map((x) => String(x).trim()).filter(Boolean);
    const excludeIds = isAll ? (params.excludeIds || []).map((x) => String(x).trim()).filter(Boolean) : [];
    const opLabel = params.operationType === "1" ? "提交审核" : "召回审核";
    const res = await this.requestJson<Record<string, unknown>>("/dataset/submitReview", {
      method: "POST",
      body: JSON.stringify({
        datasetId: id,
        dataIds,
        excludeIds,
        isChooseAll: isAll,
        operationType: params.operationType
      }),
      timeoutMs: 30_000
    });
    if (!res.ok) return { ok: false, code: res.code, message: res.message || `${opLabel}失败。` };
    return {
      ok: true,
      message: typeof res.data.msg === "string" && res.data.msg.trim() ? res.data.msg.trim() : `${opLabel}成功。`,
      data: res.data
    };
  }

  /** Read-only list of pre-release datasets (`GET /datasetPreRelease/list`). */
  async listPreReleaseDatasets(params: {
    keyword?: string;
    preReleaseStatus?: string;
    pageNum?: number;
    pageSize?: number;
  } = {}): Promise<{ ok: boolean; total: number; rows: Record<string, unknown>[]; code?: string }> {
    const res = await this.requestJson<{ rows?: unknown[]; total?: string | number }>("/datasetPreRelease/list", {
      query: {
        pageNum: Math.max(1, Math.floor(params.pageNum ?? 1)),
        pageSize: Math.max(1, Math.min(50, Math.floor(params.pageSize ?? 20))),
        ...(params.keyword?.trim() ? { datasetName: params.keyword.trim() } : {}),
        ...(params.preReleaseStatus ? { preReleaseStatus: params.preReleaseStatus } : {})
      }
    });
    if (!res.ok) return { ok: false, total: 0, rows: [], code: res.code };
    const rows = Array.isArray(res.data.rows)
      ? res.data.rows.filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object"))
      : [];
    return { ok: true, total: Number(res.data.total ?? rows.length) || rows.length, rows };
  }

  /** Read-only dataset pre-release logs (`GET /datasetPreRelease/getReleaseLogs/{datasetId}`). */
  async getDatasetPreReleaseLogs(datasetId: string): Promise<{
    ok: boolean;
    logs: Record<string, unknown>[];
    code?: string;
  }> {
    const id = normalizeResourceId(datasetId);
    if (!id) return { ok: false, logs: [], code: "INVALID_DATASET_ID" };
    const res = await this.requestJson<{ data?: unknown; rows?: unknown }>(
      `/datasetPreRelease/getReleaseLogs/${encodeURIComponent(id)}`
    );
    if (!res.ok) return { ok: false, logs: [], code: res.code };
    const arr = Array.isArray(res.data.rows)
      ? res.data.rows
      : Array.isArray(res.data.data)
        ? res.data.data
        : [];
    return {
      ok: true,
      logs: arr.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === "object"))
    };
  }

  /**
   * Controlled L2 write: pre-release one or more datasets to the resource center
   * (`POST /datasetPreRelease/preRelease`, body: `datasetId[]`).
   */
  async preReleaseDatasets(datasetIds: string[]): Promise<PlatformWriteActionResult> {
    const ids = datasetIds.map((x) => normalizeResourceId(x)).filter((x): x is string => Boolean(x));
    if (ids.length === 0) return { ok: false, code: "INVALID_DATASET_ID", message: "缺少有效的数据集 ID。" };
    const res = await this.requestJson<Record<string, unknown>>("/datasetPreRelease/preRelease", {
      method: "POST",
      body: JSON.stringify(ids),
      timeoutMs: 30_000
    });
    if (!res.ok) return { ok: false, code: res.code, message: res.message || "数据集预发布失败。" };
    return {
      ok: true,
      message: typeof res.data.msg === "string" && res.data.msg.trim() ? res.data.msg.trim() : "数据集预发布成功。",
      data: res.data
    };
  }

  /**
   * Controlled L2 write: pre-publish templates/fragments to the center
   * (`POST /template/prepublish/batchCreatePrepublish`).
   */
  async prepublishTemplates(
    items: Array<{ templateId: string; files: Array<{ fileName: string; fileUrl: string }> }>
  ): Promise<PlatformWriteActionResult> {
    const valid = items
      .map((it) => ({
        templateId: normalizeResourceId(it.templateId) || "",
        files: Array.isArray(it.files)
          ? it.files.filter((f) => f && typeof f.fileName === "string" && typeof f.fileUrl === "string")
          : []
      }))
      .filter((it) => it.templateId);
    if (valid.length === 0) return { ok: false, code: "INVALID_TEMPLATE_ID", message: "缺少有效的模板 ID。" };
    const res = await this.requestJson<Record<string, unknown>>("/template/prepublish/batchCreatePrepublish", {
      method: "POST",
      body: JSON.stringify({ prepublishInfoListVo: valid }),
      timeoutMs: 30_000
    });
    if (!res.ok) return { ok: false, code: res.code, message: res.message || "模板预发布失败。" };
    return {
      ok: true,
      message: typeof res.data.msg === "string" && res.data.msg.trim() ? res.data.msg.trim() : "模板预发布成功。",
      data: res.data
    };
  }

  /**
   * Controlled L1 write: sync latest review/release status from the central node (`POST /business/sync/status`).
   * syncType: 0 = dataset, 1 = template.
   */
  async syncAuditStatus(syncType: 0 | 1, ids: string[]): Promise<PlatformWriteActionResult> {
    const validIds = ids.map((x) => normalizeResourceId(x)).filter((x): x is string => Boolean(x));
    if (validIds.length === 0) return { ok: false, code: "INVALID_ID", message: "缺少有效的对象 ID。" };
    const res = await this.requestJson<{ data?: { message?: string }; msg?: string }>("/business/sync/status", {
      method: "POST",
      body: JSON.stringify({ syncType, ids: validIds }),
      timeoutMs: 25_000
    });
    if (!res.ok) return { ok: false, code: res.code, message: res.message || "获取最新审核状态失败。" };
    const msg = res.data?.data?.message || res.data?.msg || "已同步最新中心审核状态。";
    return { ok: true, message: msg, data: res.data };
  }

  /**
   * Controlled L2 danger write: batch soft-delete business data records (`POST /business/batchFakeDelete`).
   */
  async batchFakeDeleteRecords(params: {
    datasetId: string;
    ids?: string[];
    excludeIds?: string[];
    isChooseAll?: boolean;
  }): Promise<PlatformWriteActionResult> {
    const id = normalizeResourceId(params.datasetId);
    if (!id) return { ok: false, code: "INVALID_DATASET_ID", message: "无效的数据集 ID。" };
    const isAll = Boolean(params.isChooseAll);
    const ids = isAll ? [] : (params.ids || []).map((x) => String(x).trim()).filter(Boolean);
    if (!isAll && ids.length === 0) {
      return { ok: false, code: "EMPTY_RECORD_IDS", message: "请至少指定 1 条要删除的业务记录 ID。" };
    }
    const res = await this.requestJson<Record<string, unknown>>("/business/batchFakeDelete", {
      method: "POST",
      body: JSON.stringify({
        datasetId: id,
        ids,
        excludeIds: isAll ? (params.excludeIds || []).map((x) => String(x).trim()).filter(Boolean) : [],
        isChooseAll: isAll
      }),
      timeoutMs: 30_000
    });
    if (!res.ok) return { ok: false, code: res.code, message: res.message || "批量删除业务数据失败。" };
    return {
      ok: true,
      message: isAll ? "已提交全量清理该数据集内可删数据。" : `已删除 ${ids.length} 条业务数据记录。`,
      data: res.data
    };
  }

  /**
   * Controlled L1 write: undo pending edit/delete on business data records (`POST /business/cancelOperation`).
   * Matches `index-_DvW0LNr.js` wire format: `ids` serialized as JSON array string `"[id1,id2]"`.
   */
  async cancelRecordOperation(params: {
    datasetId: string;
    ids: string[];
  }): Promise<PlatformWriteActionResult> {
    const id = normalizeResourceId(params.datasetId);
    if (!id) return { ok: false, code: "INVALID_DATASET_ID", message: "无效的数据集 ID。" };
    const cleanIds = params.ids.map((x) => String(x).trim()).filter(Boolean);
    if (cleanIds.length === 0) {
      return { ok: false, code: "EMPTY_RECORD_IDS", message: "缺少要撤销操作的记录 ID。" };
    }
    const idsExpr = `[${cleanIds.join(",")}]`;
    const res = await this.requestJson<Record<string, unknown>>("/business/cancelOperation", {
      method: "POST",
      body: JSON.stringify({ datasetId: id, ids: idsExpr }),
      timeoutMs: 25_000
    });
    if (!res.ok) return { ok: false, code: res.code, message: res.message || "撤销操作失败。" };
    return { ok: true, message: `已撤销 ${cleanIds.length} 条记录的编辑/删除操作。`, data: res.data };
  }

  /**
   * Controlled L2 warn write: copy up to 15 records into dataset sample data (`POST /business/copyToSample`).
   */
  async copyRecordsToSample(params: {
    datasetId: string;
    ids: string[];
  }): Promise<PlatformWriteActionResult> {
    const id = normalizeResourceId(params.datasetId);
    if (!id) return { ok: false, code: "INVALID_DATASET_ID", message: "无效的数据集 ID。" };
    const cleanIds = params.ids.map((x) => String(x).trim()).filter(Boolean);
    if (cleanIds.length === 0) {
      return { ok: false, code: "EMPTY_RECORD_IDS", message: "请至少提供 1 条要设为样例的数据记录 ID。" };
    }
    if (cleanIds.length > 15) {
      return { ok: false, code: "SAMPLE_LIMIT_EXCEEDED", message: "平台样例数据最多支持 15 条，请减少所选记录数。" };
    }
    const res = await this.requestJson<Record<string, unknown>>("/business/copyToSample", {
      method: "POST",
      body: JSON.stringify({ datasetId: id, id: cleanIds }),
      timeoutMs: 25_000
    });
    if (!res.ok) return { ok: false, code: res.code, message: res.message || "复制为样例数据失败。" };
    return { ok: true, message: `已将 ${cleanIds.length} 条记录复制为样例数据。`, data: res.data };
  }
}
