import type { ModelCatalogEntry, ReasoningEffortLevel } from "../shared/constants.js";
import {
  buildReasoningRequestPatch,
  isUnsupportedReasoningParamError,
  resolveModelReasoningCapability,
  type ModelReasoningCapability
} from "../shared/model-capabilities.js";

export interface FetchedModelInfo {
  entry: ModelCatalogEntry;
  capability: ModelReasoningCapability;
}

export interface ModelProbeResult {
  model: string;
  ok: boolean;
  latencyMs: number;
  downgradedReasoning?: boolean;
  message: string;
  code?: string;
}

export function normalizeOpenAIBaseUrl(raw: string): string {
  const trimmed = String(raw || "").trim().replace(/\/+$/, "");
  if (!trimmed) throw new Error("BASE_URL_REQUIRED");
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("INVALID_BASE_URL");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("INVALID_BASE_URL_PROTOCOL");
  }
  return trimmed;
}

function extractModelCatalogEntry(raw: unknown): ModelCatalogEntry | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const id = typeof r.id === "string" ? r.id.trim() : "";
  if (!id) return null;

  const ownedBy = typeof r.owned_by === "string" ? r.owned_by.trim() : undefined;
  const rawSupportedParameters = Array.isArray(r.supported_parameters)
    ? r.supported_parameters.map(String)
    : undefined;

  let rawReasoningEfforts: string[] | undefined;
  const directEfforts =
    r.supported_reasoning_efforts ??
    r.reasoning_efforts ??
    (r.reasoning && typeof r.reasoning === "object"
      ? (r.reasoning as Record<string, unknown>).efforts ??
        (r.reasoning as Record<string, unknown>).supported_efforts
      : undefined) ??
    (r.capabilities && typeof r.capabilities === "object"
      ? (r.capabilities as Record<string, unknown>).reasoning_efforts
      : undefined);

  if (Array.isArray(directEfforts)) {
    rawReasoningEfforts = directEfforts.map(String);
  }

  let supportsReasoning: boolean | undefined;
  if (typeof r.supports_reasoning === "boolean") {
    supportsReasoning = r.supports_reasoning;
  } else if (typeof r.reasoning === "boolean") {
    supportsReasoning = r.reasoning;
  }

  return {
    id,
    ownedBy,
    rawSupportedParameters,
    rawReasoningEfforts,
    supportsReasoning
  };
}

/**
 * Fetches GET {baseUrl}/models from any OpenAI-compatible provider or relay
 * and resolves upstream reasoning_effort capabilities for each model.
 */
export async function fetchOpenAIModels(
  baseUrl: string,
  apiKey: string,
  fetchFn: typeof fetch = (...args) => globalThis.fetch(...args),
  remoteRegistry?: Record<string, ModelCatalogEntry>
): Promise<{ ok: true; models: FetchedModelInfo[] } | { ok: false; code: string; message: string }> {
  let cleanBase: string;
  try {
    cleanBase = normalizeOpenAIBaseUrl(baseUrl);
  } catch (err) {
    return { ok: false, code: (err as Error).message, message: "Base URL 格式不正确，请填如 https://.../v1" };
  }
  const key = String(apiKey || "").trim();
  if (!key) {
    return { ok: false, code: "API_KEY_REQUIRED", message: "请先填写 API 密钥。" };
  }

  try {
    const response = await fetchFn(`${cleanBase}/models`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${key}`,
        Accept: "application/json"
      },
      cache: "no-store",
      signal: AbortSignal.timeout(20_000)
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => "");
      const code =
        response.status === 401
          ? "INVALID_API_KEY"
          : response.status === 403
            ? "API_FORBIDDEN"
            : `HTTP_${response.status}`;
      return {
        ok: false,
        code,
        message: `获取模型列表失败（HTTP ${response.status}）${errText ? `: ${errText.slice(0, 140)}` : ""}`
      };
    }

    const payload = (await response.json()) as { data?: unknown[]; models?: unknown[] };
    const rawList = Array.isArray(payload?.data)
      ? payload.data
      : Array.isArray(payload?.models)
        ? payload.models
        : [];
    const seen = new Set<string>();
    const models: FetchedModelInfo[] = [];

    for (const item of rawList) {
      const entry = extractModelCatalogEntry(item);
      if (!entry || seen.has(entry.id)) continue;
      seen.add(entry.id);
      const remote =
        remoteRegistry?.[entry.id.toLowerCase()] ||
        remoteRegistry?.[entry.id.split("/").pop()?.toLowerCase() || ""] ||
        null;
      const mergedEntry: ModelCatalogEntry = remote
        ? {
            ...remote,
            ...entry,
            rawReasoningEfforts: entry.rawReasoningEfforts || remote.rawReasoningEfforts,
            rawSupportedParameters: entry.rawSupportedParameters || remote.rawSupportedParameters,
            supportsReasoning: entry.supportsReasoning ?? remote.supportsReasoning
          }
        : entry;
      models.push({
        entry: mergedEntry,
        capability: resolveModelReasoningCapability(entry.id, entry, remote)
      });
    }

    models.sort((a, b) => a.entry.id.localeCompare(b.entry.id));
    if (!models.length) {
      return { ok: false, code: "EMPTY_MODEL_LIST", message: "接口连接成功，但未返回可用模型列表，可手动输入模型 ID。" };
    }
    return { ok: true, models };
  } catch (error) {
    const name = (error as { name?: string })?.name;
    return {
      ok: false,
      code: name === "TimeoutError" ? "MODEL_FETCH_TIMEOUT" : "NETWORK_ERROR",
      message:
        name === "TimeoutError"
          ? "获取模型超时，请检查 Base URL 与网络连通性。"
          : "无法连接到该 Base URL，请确认地址正确并已授予扩展站点访问权限。"
    };
  }
}

/**
 * Probes one model with a minimal chat completion request.
 * If the relay rejects reasoning_effort, automatically retries without it and reports downgrade.
 */
export async function probeOpenAIModel(
  params: {
    baseUrl: string;
    apiKey: string;
    model: string;
    reasoningEffort?: ReasoningEffortLevel;
    catalogEntry?: ModelCatalogEntry | null;
  },
  fetchFn: typeof fetch = (...args) => globalThis.fetch(...args)
): Promise<ModelProbeResult> {
  const started = Date.now();
  let cleanBase: string;
  try {
    cleanBase = normalizeOpenAIBaseUrl(params.baseUrl);
  } catch {
    return { model: params.model, ok: false, latencyMs: 0, code: "INVALID_BASE_URL", message: "Base URL 无效" };
  }
  const key = String(params.apiKey || "").trim();
  if (!key) {
    return { model: params.model, ok: false, latencyMs: 0, code: "API_KEY_REQUIRED", message: "缺少 API 密钥" };
  }

  const cap = resolveModelReasoningCapability(params.model, params.catalogEntry);
  const reasoningPatch = buildReasoningRequestPatch(params.reasoningEffort, cap);

  const isReasoningTokenModel = (() => {
    const bare = String(params.model || "")
      .trim()
      .toLowerCase()
      .replace(/^[^/]+\//, "");
    return /^(?:o1|o3|o4|gpt-5)(?:$|[-_.:])/.test(bare);
  })();

  const sendOnce = async (withReasoning: boolean, useCompletionTokensParam = isReasoningTokenModel) => {
    const body: Record<string, unknown> = {
      model: params.model,
      messages: [{ role: "user", content: "Reply with OK only." }],
      ...(useCompletionTokensParam ? { max_completion_tokens: 32 } : { max_tokens: 16 }),
      stream: false,
      ...(withReasoning ? reasoningPatch : {})
    };
    const res = await fetchFn(`${cleanBase}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
        Accept: "application/json"
      },
      body: JSON.stringify(body),
      cache: "no-store",
      signal: AbortSignal.timeout(25_000)
    });
    const text = await res.text().catch(() => "");
    return { res, text };
  };

  try {
    let first = await sendOnce(Object.keys(reasoningPatch).length > 0);
    if (
      !first.res.ok &&
      !isReasoningTokenModel &&
      /max_completion_tokens|unsupported parameter.*max_tokens/i.test(first.text)
    ) {
      first = await sendOnce(Object.keys(reasoningPatch).length > 0, true);
    }
    if (first.res.ok) {
      return {
        model: params.model,
        ok: true,
        latencyMs: Date.now() - started,
        message: `可用（${Date.now() - started}ms）`
      };
    }

    // Automatic fallback when relay rejects reasoning_effort
    if (Object.keys(reasoningPatch).length > 0 && isUnsupportedReasoningParamError(first.text)) {
      const retry = await sendOnce(false);
      if (retry.res.ok) {
        return {
          model: params.model,
          ok: true,
          latencyMs: Date.now() - started,
          downgradedReasoning: true,
          message: `可用（${Date.now() - started}ms；中转站不支持 reasoning_effort，运行时将自动降级）`
        };
      }
    }

    return {
      model: params.model,
      ok: false,
      latencyMs: Date.now() - started,
      code: `HTTP_${first.res.status}`,
      message: `HTTP ${first.res.status}${first.text ? `: ${first.text.slice(0, 120)}` : ""}`
    };
  } catch (error) {
    const name = (error as { name?: string })?.name;
    return {
      model: params.model,
      ok: false,
      latencyMs: Date.now() - started,
      code: name === "TimeoutError" ? "PROBE_TIMEOUT" : "NETWORK_ERROR",
      message: name === "TimeoutError" ? "检测超时" : "网络连接失败"
    };
  }
}
