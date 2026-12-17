import {
  DOWNLOAD_BUNDLE_CONFIG,
  type DownloadArtifactMeta
} from "../shared/constants.js";
import { createPrefixedId } from "../shared/id.js";

const CACHE_NAME = "mat-agents-downloads-v1";
const CACHE_ORIGIN = "https://mat-agents-artifacts.local";
const INDEX_URL = `${CACHE_ORIGIN}/__index__.json`;

// In-memory fallback for environments without Web CacheStorage (e.g. Node/Vitest)
const memoryStore = new Map<string, { meta: DownloadArtifactMeta; bytes: Uint8Array }>();

let downloadStoreLock: Promise<void> = Promise.resolve();

async function withDownloadStoreLock<T>(fn: () => Promise<T>): Promise<T> {
  const prev = downloadStoreLock;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  downloadStoreLock = prev.then(() => gate);
  await prev;
  try {
    return await fn();
  } finally {
    release();
  }
}

function hasWebCacheStorage(): boolean {
  try {
    return typeof globalThis.caches !== "undefined" && typeof globalThis.caches.open === "function";
  } catch {
    return false;
  }
}

function itemUrl(artifactId: string): string {
  return `${CACHE_ORIGIN}/artifact/${encodeURIComponent(artifactId)}`;
}

async function openCache(): Promise<Cache | null> {
  if (!hasWebCacheStorage()) return null;
  try {
    return await globalThis.caches.open(CACHE_NAME);
  } catch {
    return null;
  }
}

async function readCacheIndex(cache: Cache): Promise<DownloadArtifactMeta[]> {
  try {
    const res = await cache.match(INDEX_URL);
    if (!res) return [];
    const parsed = (await res.json()) as unknown;
    return Array.isArray(parsed) ? (parsed as DownloadArtifactMeta[]) : [];
  } catch {
    return [];
  }
}

async function writeCacheIndex(cache: Cache, list: DownloadArtifactMeta[]): Promise<void> {
  await cache.put(
    INDEX_URL,
    new Response(JSON.stringify(list), {
      status: 200,
      headers: { "Content-Type": "application/json; charset=utf-8" }
    })
  );
}

function enforceMemoryLru(): void {
  const entries = [...memoryStore.entries()].sort((a, b) => b[1].meta.createdAt - a[1].meta.createdAt);
  let totalBytes = 0;
  const keepIds = new Set<string>();
  for (const [id, item] of entries) {
    if (keepIds.size >= DOWNLOAD_BUNDLE_CONFIG.maxCachedArtifacts) break;
    if (keepIds.size > 0 && totalBytes + item.bytes.byteLength > DOWNLOAD_BUNDLE_CONFIG.maxTotalCacheBytes) {
      continue;
    }
    keepIds.add(id);
    totalBytes += item.bytes.byteLength;
  }
  for (const id of memoryStore.keys()) {
    if (!keepIds.has(id)) memoryStore.delete(id);
  }
}

/**
 * Persists a generated ZIP / file artifact in Chrome MV3 native `CacheStorage`
 * (zero extra extension permissions, survives Service Worker sleep and page reload)
 * with LRU eviction capped at 10 artifacts / 150 MiB.
 */
export async function saveDownloadArtifact(
  metaInput: Omit<DownloadArtifactMeta, "artifactId" | "byteLength" | "createdAt"> & {
    artifactId?: string;
    createdAt?: number;
  },
  bytes: Uint8Array
): Promise<DownloadArtifactMeta> {
  return withDownloadStoreLock(async () => {
    const artifactId = metaInput.artifactId || createPrefixedId("dl");
    const createdAt = metaInput.createdAt ?? Date.now();
    const safeBytes = new Uint8Array(bytes.byteLength);
    safeBytes.set(bytes);

    const meta: DownloadArtifactMeta = {
      ...metaInput,
      artifactId,
      byteLength: safeBytes.byteLength,
      createdAt
    };

    const cache = await openCache();
    if (cache) {
      let wroteBinary = false;
      try {
        // Evict oldest LRU artifacts BEFORE writing the new payload so quota headroom is freed first
        const prev = (await readCacheIndex(cache)).filter((m) => m.artifactId !== artifactId);
        const sorted = [meta, ...prev].sort((a, b) => b.createdAt - a.createdAt);
        const kept: DownloadArtifactMeta[] = [];
        const evicted: DownloadArtifactMeta[] = [];
        let totalBytes = 0;

        for (const entry of sorted) {
          const fitsCount = kept.length < DOWNLOAD_BUNDLE_CONFIG.maxCachedArtifacts;
          const fitsSize =
            kept.length === 0 || totalBytes + entry.byteLength <= DOWNLOAD_BUNDLE_CONFIG.maxTotalCacheBytes;
          if (fitsCount && fitsSize) {
            kept.push(entry);
            totalBytes += entry.byteLength;
          } else {
            evicted.push(entry);
          }
        }

        for (const old of evicted) {
          await cache.delete(itemUrl(old.artifactId)).catch(() => {});
        }

        await cache.put(
          itemUrl(artifactId),
          new Response(safeBytes.buffer, {
            status: 200,
            headers: {
              "Content-Type": meta.mimeType || "application/octet-stream",
              "Content-Length": String(safeBytes.byteLength)
            }
          })
        );
        wroteBinary = true;
        await writeCacheIndex(cache, kept);
        memoryStore.delete(artifactId);
        return meta;
      } catch {
        // Roll back orphaned binary so a failed index write never leaves a nameless `.zip` stub
        if (wroteBinary) {
          await cache.delete(itemUrl(artifactId)).catch(() => {});
        }
        // Fall through to memory store if CacheStorage quota threw
      }
    }

    memoryStore.set(artifactId, { meta, bytes: safeBytes });
    enforceMemoryLru();
    return meta;
  });
}

export async function readDownloadArtifact(
  artifactId: string
): Promise<{ meta: DownloadArtifactMeta; bytes: Uint8Array } | null> {
  const cleanId = String(artifactId || "").trim();
  if (!cleanId) return null;

  const cache = await openCache();
  if (cache) {
    try {
      const [binRes, index] = await Promise.all([
        cache.match(itemUrl(cleanId)),
        readCacheIndex(cache)
      ]);
      if (binRes) {
        const bytes = new Uint8Array(await binRes.arrayBuffer());
        const meta = index.find((m) => m.artifactId === cleanId) || {
          artifactId: cleanId,
          fileName: `${cleanId}.zip`,
          mimeType: binRes.headers.get("Content-Type") || "application/zip",
          byteLength: bytes.byteLength,
          rawByteLength: bytes.byteLength,
          fileCount: 1,
          okCount: 1,
          fallbackCount: 0,
          failedCount: 0,
          createdAt: Date.now(),
          summaryText: "",
          items: []
        };
        return { meta, bytes };
      }
    } catch {
      // Fall back to memoryStore lookup
    }
  }

  const mem = memoryStore.get(cleanId);
  if (!mem) return null;
  const copy = new Uint8Array(mem.bytes.byteLength);
  copy.set(mem.bytes);
  return { meta: { ...mem.meta }, bytes: copy };
}

export async function listDownloadArtifacts(): Promise<DownloadArtifactMeta[]> {
  const byId = new Map<string, DownloadArtifactMeta>();
  const cache = await openCache();
  if (cache) {
    const idx = await readCacheIndex(cache);
    for (const item of idx) {
      byId.set(item.artifactId, item);
    }
  }
  for (const v of memoryStore.values()) {
    if (!byId.has(v.meta.artifactId)) {
      byId.set(v.meta.artifactId, { ...v.meta });
    }
  }
  return [...byId.values()].sort((a, b) => b.createdAt - a.createdAt);
}

export function clearDownloadArtifactsMemory(): void {
  memoryStore.clear();
}
