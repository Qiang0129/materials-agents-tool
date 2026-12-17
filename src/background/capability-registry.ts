import type { ModelCatalogEntry } from "../shared/constants.js";
import { normalizeUpstreamModelId } from "../shared/model-capabilities.js";
import { ensureTrustedStorage } from "./storage.js";

const REGISTRY_CACHE_KEY = "matAgents.remoteCapabilityRegistry.v1";
const REGISTRY_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

interface CachedRegistry {
  fetchedAt: number;
  source: string;
  entries: Record<string, ModelCatalogEntry>;
}

let memoryCache: CachedRegistry | null = null;
let inflightRefresh: Promise<Record<string, ModelCatalogEntry>> | null = null;

function parseOpenRouterModels(payload: unknown): Record<string, ModelCatalogEntry> {
  const map: Record<string, ModelCatalogEntry> = {};
  const list =
    payload && typeof payload === "object" && Array.isArray((payload as { data?: unknown[] }).data)
      ? (payload as { data: unknown[] }).data
      : [];

  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const id = typeof r.id === "string" ? r.id.trim() : "";
    if (!id) continue;

    const normalized = normalizeUpstreamModelId(id);
    const params = Array.isArray(r.supported_parameters)
      ? r.supported_parameters.map(String)
      : [];
    const supportsReasoning = params.some((p) => /reasoning|include_reasoning|thinking/i.test(p));
    const vendorPrefix = id.includes("/") ? id.split("/")[0] : undefined;

    const entry: ModelCatalogEntry = {
      id,
      ownedBy: vendorPrefix,
      rawSupportedParameters: params.length ? params : undefined,
      supportsReasoning
    };

    map[id.toLowerCase()] = entry;
    if (normalized && !map[normalized]) {
      map[normalized] = entry;
    }
  }
  return map;
}

/**
 * Loads the 24h-cached public model capability registry (OpenRouter public /api/v1/models).
 * Fails fast and silently (5s timeout) so offline or firewalled environments always fall back
 * immediately to the verified built-in upstream vendor rules without ever delaying the UI.
 */
export async function getRemoteCapabilityRegistry(
  options: { forceRefresh?: boolean; fetchImpl?: typeof fetch } = {}
): Promise<Record<string, ModelCatalogEntry>> {
  const now = Date.now();
  if (!options.forceRefresh && memoryCache && now - memoryCache.fetchedAt < REGISTRY_TTL_MS) {
    return memoryCache.entries;
  }

  await ensureTrustedStorage();
  if (!options.forceRefresh && typeof chrome !== "undefined" && chrome.storage?.local) {
    try {
      const stored = (await chrome.storage.local.get(REGISTRY_CACHE_KEY))?.[REGISTRY_CACHE_KEY] as
        | CachedRegistry
        | undefined;
      if (stored && typeof stored.fetchedAt === "number" && now - stored.fetchedAt < REGISTRY_TTL_MS) {
        memoryCache = stored;
        return stored.entries || {};
      }
    } catch {
      // ignore cache read failure
    }
  }

  if (inflightRefresh && !options.forceRefresh) {
    return inflightRefresh;
  }

  const fetchFn = options.fetchImpl || ((...args) => globalThis.fetch(...args));
  inflightRefresh = (async () => {
    try {
      const res = await fetchFn("https://openrouter.ai/api/v1/models", {
        method: "GET",
        headers: { Accept: "application/json" },
        cache: "no-store",
        signal: AbortSignal.timeout(5_000)
      });
      if (!res.ok) return memoryCache?.entries || {};
      const payload = await res.json();
      const entries = parseOpenRouterModels(payload);
      if (Object.keys(entries).length > 0) {
        const record: CachedRegistry = {
          fetchedAt: Date.now(),
          source: "openrouter",
          entries
        };
        memoryCache = record;
        if (typeof chrome !== "undefined" && chrome.storage?.local) {
          await chrome.storage.local.set({ [REGISTRY_CACHE_KEY]: record }).catch(() => {});
        }
        return entries;
      }
      return memoryCache?.entries || {};
    } catch {
      return memoryCache?.entries || {};
    } finally {
      inflightRefresh = null;
    }
  })();

  return inflightRefresh;
}

export function lookupRemoteCapability(
  registry: Record<string, ModelCatalogEntry>,
  modelId: string
): ModelCatalogEntry | null {
  const full = String(modelId || "").trim().toLowerCase();
  if (!full) return null;
  if (registry[full]) return registry[full];
  const norm = normalizeUpstreamModelId(full);
  return (norm && registry[norm]) || null;
}
