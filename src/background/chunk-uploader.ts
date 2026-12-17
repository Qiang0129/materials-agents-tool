import {
  UPLOAD_CONFIG,
  UPLOAD_PHASE_LABELS,
  UPLOAD_TERMINAL_PHASES,
  type ChunkTransferMetric,
  type UploadActivityStage,
  type UploadTaskSnapshot,
  type UploadTaskStatus,
  type UploadTransferDiagnostics
} from "../shared/constants.js";
import { base64ToUint8Array } from "../shared/chunk-ipc.js";
import { createPrefixedId } from "../shared/id.js";
import { computeUploadIdentifier } from "../shared/md5.js";
import type { PlatformApiClient, RemoteProgressEntry } from "./platform-api.js";

export { base64ToUint8Array };

const MAX_RECENT_CHUNK_METRICS = 12;
const RECENT_SPEED_WINDOW_CHUNKS = 6;

/**
 * On-demand slice reader: reads strictly `[start, end)` bytes of a native File
 * so even 174 MB ~ 20 GB archives never copy the entire file into Service Worker memory.
 */
export type ChunkSliceReader = (
  chunkNumber: number,
  start: number,
  end: number,
  signal: AbortSignal
) => Promise<Uint8Array>;

export interface StartUploadRequest {
  taskId?: string;
  fileIdLocal: string;
  fileName: string;
  fileSize: number;
  lastModified?: number;
  fingerprintTimestamp?: number;
  datasetId: string;
  datasetName: string;
  templateId: string;
  templateName: string;
  sample: "0" | "1";
  directoryId?: string | null;
  /** Optional resume seed when re-attaching a paused/interrupted task after page reload or SW restart */
  existingFileId?: string | null;
  existingIdentifier?: string | null;
  initialReconnectCount?: number;
}

export interface ChunkUploadEngineOptions {
  api: PlatformApiClient;
  chunkSizeBytes?: number;
  minInFlightChunksPerFile?: number;
  initialInFlightChunksPerFile?: number;
  maxInFlightChunksPerFile?: number;
  maxInFlightChunks?: number;
  maxActiveFiles?: number;
  maxActiveFilesPerDataset?: number;
  adaptiveConcurrency?: boolean;
  /** Baseline (minimum) per-chunk HTTP timeout in ms (default 300_000 = 5 min) */
  chunkTimeoutMs?: number;
  /** Adaptive upper cap for per-chunk HTTP timeout in ms (default 900_000 = 15 min) */
  maxChunkTimeoutMs?: number;
  chunkMaxRetries?: number;
  retryDelayMs?: number;
  /** Number of upcoming chunks to read ahead via Port while HTTP upload runs (default 1) */
  prefetchChunks?: number;
  pollIntervalMs?: number;
  maxPollAttempts?: number;
  /** Injectable clock for deterministic throughput/timeout tests */
  nowFn?: () => number;
  onSnapshot?: (snapshot: UploadTaskSnapshot) => void;
}

class AsyncSemaphore {
  private current = 0;
  private readonly queue: Array<() => void> = [];

  constructor(private readonly max: number) {}

  async acquire(): Promise<void> {
    if (this.current < this.max) {
      this.current++;
      return;
    }
    await new Promise<void>((resolve) => {
      this.queue.push(() => {
        this.current++;
        resolve();
      });
    });
  }

  release(): void {
    this.current = Math.max(0, this.current - 1);
    const next = this.queue.shift();
    if (next) next();
  }
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function phaseLabelFor(phase: string): string {
  return UPLOAD_PHASE_LABELS[phase] || `阶段 ${phase}`;
}

function formatChunkList(nums: number[]): string {
  const sorted = [...nums].sort((a, b) => a - b);
  if (sorted.length === 0) return "";
  if (sorted.length <= 4) return sorted.join("、");
  return `${sorted.slice(0, 3).join("、")} 等 ${sorted.length} 片`;
}

function formatSizeMb(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted || ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, Math.max(0, ms));
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Computes the union wall-clock duration (in ms) of potentially overlapping [start, end] intervals.
 * Prevents double-counting concurrent chunks AND excludes paused/idle gaps between chunks.
 */
export function computeMergedSpanMs(intervals: Array<{ startedAt: number; finishedAt: number }>): number {
  if (intervals.length === 0) return 0;
  const sorted = intervals
    .map((it) => ({
      start: Math.min(it.startedAt, it.finishedAt),
      end: Math.max(it.startedAt, it.finishedAt)
    }))
    .sort((a, b) => a.start - b.start);

  let total = 0;
  let curStart = sorted[0].start;
  let curEnd = sorted[0].end;
  for (let i = 1; i < sorted.length; i++) {
    const seg = sorted[i];
    if (seg.start <= curEnd) {
      if (seg.end > curEnd) curEnd = seg.end;
    } else {
      total += curEnd - curStart;
      curStart = seg.start;
      curEnd = seg.end;
    }
  }
  total += curEnd - curStart;
  return Math.max(1, total);
}

interface CompletedWindow {
  startedAt: number;
  finishedAt: number;
  bytes: number;
  httpMs: number;
  ipcMs: number;
  level: number;
}

interface ActiveChunkState {
  stage: "reading" | "uploading" | "retrying";
  attempt: number;
  bytes: number;
  startedAt: number;
  isRegistration: boolean;
  lastErrorCode?: string;
}

interface PrefetchEntry {
  promise: Promise<{ bytes: Uint8Array; ipcMs: number }>;
  controller: AbortController;
}

interface InternalTask {
  snapshot: UploadTaskSnapshot;
  directoryId: string | null;
  uploadedSet: Set<number>;
  reader: ChunkSliceReader;
  controller: AbortController;
  pauseRequested: boolean;
  cancelRequested: boolean;
  running: boolean;
  /** Monotonic generation counter to isolate overlapping pause/resume pipeline runs */
  runSeq: number;
  /** Set when a chunk in `runSeq` has already finalized failure and aborted sibling chunks */
  failedRunSeq: number | null;
  /** Elapsed active uploading milliseconds from prior runs before pause */
  priorActiveUploadMs: number;
  /** Start timestamp of current active uploading stretch (null when not actively uploading) */
  activeUploadStartAt: number | null;
  /** Bytes actually transmitted during this session (excludes chunks skipped by resume precheck) */
  sessionUploadedBytes: number;
  completedWindows: CompletedWindow[];
  waveSamples: CompletedWindow[];
  waveLevel: number;
  levelThroughput: Map<number, number>;
  targetConcurrency: number;
  probeCeiling: number;
  cooldownChunks: number;
  timeoutFloorMs: number;
  currentTimeoutMs: number;
  retryCount: number;
  timeoutCount: number;
  reconnectCount: number;
  prefetchHits: number;
  lastAdjustReason: string | null;
  recentChunks: ChunkTransferMetric[];
  inFlightStates: Map<number, ActiveChunkState>;
  manualActivityStage: UploadActivityStage;
  manualActivityLabel: string;
  manualActivitySince: number;
  listeners: Set<(snap: UploadTaskSnapshot) => void>;
  wakeDispatcher?: () => void;
}

function cloneSnapshot(snap: UploadTaskSnapshot): UploadTaskSnapshot {
  return {
    ...snap,
    diagnostics: snap.diagnostics
      ? {
          ...snap.diagnostics,
          activeChunkNumbers: [...snap.diagnostics.activeChunkNumbers],
          recentChunks: snap.diagnostics.recentChunks.map((c) => ({ ...c }))
        }
      : undefined
  };
}

/**
 * Production chunked upload engine aligned with the target platform's official `AsyncUploadManager`:
 * - `identifier = MD5(`${fileName}_${fileSize}_${fingerprintTimestamp}`)`
 * - `GET /fileUpload/upload` pre-check (`data === null`) & resume (`identifier + fileId`)
 * - Serial chunk 1 registration (`maxRegistrationRequests = 1`) returning lossless `fileId`
 * - Strict 5 MiB HTTP chunk size (compatible with MinIO/S3 multipart merge rules)
 * - Adaptive per-file concurrency (1~5 default) + dynamic per-chunk timeout (300s~900s)
 * - Accurate merged-interval recent speed + pause-excluded cumulative average speed & ETA
 * - 1-chunk read-ahead prefetch overlapping IPC read with HTTP network I/O
 * - `POST /fileUpload/merge` via URL Query String, strictly validating `res.data === "ACCEPTED"`
 * - Re-attachable live reader/listener for seamless MV3 Port reconnect recovery
 */
export class ChunkUploadEngine {
  private readonly api: PlatformApiClient;
  private readonly chunkSizeBytes: number;
  private readonly minPerFile: number;
  private readonly initialPerFile: number;
  private readonly maxPerFile: number;
  private readonly maxActiveFiles: number;
  private readonly maxPerDataset: number;
  private readonly adaptiveConcurrency: boolean;
  private readonly minChunkTimeoutMs: number;
  private readonly maxChunkTimeoutMs: number;
  private readonly chunkMaxRetries: number;
  private readonly retryDelayMs: number;
  private readonly prefetchChunks: number;
  private readonly pollIntervalMs: number;
  private readonly maxPollAttempts: number;
  private readonly nowFn: () => number;
  private readonly globalSnapshotCb?: (snapshot: UploadTaskSnapshot) => void;

  private readonly globalChunkSem: AsyncSemaphore;
  private readonly registrationSem = new AsyncSemaphore(UPLOAD_CONFIG.maxRegistrationRequests);
  private readonly tasks = new Map<string, InternalTask>();

  constructor(options: ChunkUploadEngineOptions) {
    this.api = options.api;
    this.chunkSizeBytes = options.chunkSizeBytes ?? UPLOAD_CONFIG.chunkSizeBytes;
    const rawMax = Math.max(1, options.maxInFlightChunksPerFile ?? UPLOAD_CONFIG.maxInFlightChunksPerFile);
    const rawMin = Math.max(1, options.minInFlightChunksPerFile ?? UPLOAD_CONFIG.minInFlightChunksPerFile);
    this.minPerFile = Math.min(rawMin, rawMax);
    this.maxPerFile = rawMax;
    const rawInitial = options.initialInFlightChunksPerFile ?? UPLOAD_CONFIG.initialInFlightChunksPerFile;
    this.initialPerFile = clamp(rawInitial, this.minPerFile, this.maxPerFile);
    this.maxActiveFiles = options.maxActiveFiles ?? UPLOAD_CONFIG.maxActiveFiles;
    this.maxPerDataset = options.maxActiveFilesPerDataset ?? UPLOAD_CONFIG.maxActiveFilesPerDataset;
    this.adaptiveConcurrency = options.adaptiveConcurrency ?? true;
    this.minChunkTimeoutMs = Math.max(50, options.chunkTimeoutMs ?? UPLOAD_CONFIG.chunkTimeoutMs);
    const defaultMaxTimeout = Math.max(this.minChunkTimeoutMs, UPLOAD_CONFIG.maxChunkTimeoutMs);
    this.maxChunkTimeoutMs = Math.max(
      this.minChunkTimeoutMs,
      options.maxChunkTimeoutMs ?? defaultMaxTimeout
    );
    this.chunkMaxRetries = Math.max(0, options.chunkMaxRetries ?? 2);
    this.retryDelayMs = Math.max(0, options.retryDelayMs ?? 1200);
    this.prefetchChunks = Math.max(0, Math.min(2, options.prefetchChunks ?? 1));
    this.pollIntervalMs = options.pollIntervalMs ?? 2000;
    this.maxPollAttempts = options.maxPollAttempts ?? 900; // ~30 min at 2s intervals
    this.nowFn = options.nowFn ?? (() => Date.now());
    this.globalSnapshotCb = options.onSnapshot;
    this.globalChunkSem = new AsyncSemaphore(
      Math.max(this.maxPerFile, options.maxInFlightChunks ?? UPLOAD_CONFIG.maxInFlightChunks)
    );
  }

  getSnapshot(taskId: string): UploadTaskSnapshot | null {
    const t = this.tasks.get(taskId);
    return t ? cloneSnapshot(t.snapshot) : null;
  }

  isTaskRunning(taskId: string): boolean {
    return Boolean(this.tasks.get(taskId)?.running);
  }

  listSnapshots(): UploadTaskSnapshot[] {
    return Array.from(this.tasks.values()).map((t) => cloneSnapshot(t.snapshot));
  }

  /**
   * Re-binds a live MV3 Port's slice reader and snapshot emitter to an already-running task
   * without interrupting in-flight HTTP chunk uploads.
   */
  reattachTask(
    taskId: string,
    reader: ChunkSliceReader,
    onProgress: (snapshot: UploadTaskSnapshot) => void,
    replaceListeners = true
  ): { attached: boolean; running: boolean; snapshot: UploadTaskSnapshot | null } {
    const task = this.tasks.get(taskId);
    if (!task) {
      return { attached: false, running: false, snapshot: null };
    }
    if (replaceListeners) {
      task.listeners.clear();
    }
    task.listeners.add(onProgress);
    if (!task.running) {
      this.emit(task);
      return { attached: false, running: false, snapshot: cloneSnapshot(task.snapshot) };
    }
    task.reader = reader;
    task.reconnectCount++;
    this.emit(task);
    return { attached: true, running: true, snapshot: cloneSnapshot(task.snapshot) };
  }

  private countRunningTasks(datasetId?: string): number {
    let count = 0;
    for (const t of this.tasks.values()) {
      if (!t.running) continue;
      const st = t.snapshot.status;
      if (st === "prechecking" || st === "uploading" || st === "merging") {
        if (!datasetId || t.snapshot.datasetId === datasetId) {
          count++;
        }
      }
    }
    return count;
  }

  private syncActionFlags(snap: UploadTaskSnapshot): void {
    snap.canPause = snap.status === "uploading" || snap.status === "prechecking";
    snap.canResume = snap.status === "paused" || (snap.status === "upload_failed" && snap.phase === "10");
    snap.canCancel =
      snap.status === "prechecking" ||
      snap.status === "uploading" ||
      snap.status === "paused";
    snap.canDiagnose = snap.status === "parse_failed" || snap.status === "upload_failed";
  }

  private pauseActiveClock(task: InternalTask): void {
    if (task.activeUploadStartAt !== null) {
      task.priorActiveUploadMs += Math.max(0, this.nowFn() - task.activeUploadStartAt);
      task.activeUploadStartAt = null;
    }
  }

  private startActiveClock(task: InternalTask): void {
    if (task.activeUploadStartAt === null) {
      task.activeUploadStartAt = this.nowFn();
    }
  }

  private setManualActivity(task: InternalTask, stage: UploadActivityStage, label: string): void {
    const keepSince =
      task.manualActivityStage === stage &&
      (stage === "polling" || stage === "merging") &&
      task.manualActivitySince > 0;
    task.manualActivityStage = stage;
    task.manualActivityLabel = label;
    if (!keepSince) {
      task.manualActivitySince = this.nowFn();
    }
  }

  private buildDiagnostics(task: InternalTask): UploadTransferDiagnostics {
    const snap = task.snapshot;
    const activeEntries = [...task.inFlightStates.entries()].sort((a, b) => a[0] - b[0]);
    const activeChunkNumbers = activeEntries.map(([num]) => num);

    let activeStage: UploadActivityStage = task.manualActivityStage;
    let activityLabel = task.manualActivityLabel;
    let activitySince = task.manualActivitySince;

    if (snap.status === "uploading" && activeEntries.length > 0) {
      const uploadingNums: number[] = [];
      const readingNums: number[] = [];
      const retryingList: Array<{ num: number; state: ActiveChunkState }> = [];
      let earliestSince = activeEntries[0][1].startedAt;

      for (const [num, st] of activeEntries) {
        if (st.startedAt < earliestSince) earliestSince = st.startedAt;
        if (st.stage === "uploading") uploadingNums.push(num);
        else if (st.stage === "reading") readingNums.push(num);
        else retryingList.push({ num, state: st });
      }
      activitySince = earliestSince;

      const regEntry = activeEntries.find(([, st]) => st.isRegistration);
      if (retryingList.length > 0 && uploadingNums.length === 0) {
        const first = retryingList[0];
        activeStage = "retrying";
        const errHint = first.state.lastErrorCode ? ` · ${first.state.lastErrorCode}` : "";
        activityLabel = `第 ${first.num} 片等待重试（第 ${first.state.attempt + 1}/${this.chunkMaxRetries + 1} 次${errHint}）`;
      } else if (regEntry) {
        const [regNum, regState] = regEntry;
        if (regState.stage === "reading") {
          activeStage = "reading";
          activityLabel = `读取本地第 ${regNum} 片（首片注册 · ${formatSizeMb(regState.bytes)}）`;
        } else {
          activeStage = "uploading";
          const retryTag = regState.attempt > 0 ? ` · 重试 ${regState.attempt}/${this.chunkMaxRetries}` : "";
          activityLabel = `正在上传第 ${regNum} 片（首片注册 · ${formatSizeMb(regState.bytes)}${retryTag}）`;
        }
      } else if (uploadingNums.length > 0) {
        activeStage = "uploading";
        const readHint = readingNums.length > 0 ? `，预读第 ${formatChunkList(readingNums)} 片` : "";
        const retryHint = retryingList.length > 0 ? `，${retryingList.length} 片待重试` : "";
        activityLabel = `正在上传第 ${formatChunkList(uploadingNums)} 片${readHint}${retryHint}`;
      } else {
        activeStage = "reading";
        activityLabel = `读取本地第 ${formatChunkList(readingNums)} 片…`;
      }
    }

    const activeElapsedMs =
      task.priorActiveUploadMs +
      (task.activeUploadStartAt !== null ? Math.max(1, this.nowFn() - task.activeUploadStartAt) : 0);
    const avgSpeedBytesPerSec =
      task.sessionUploadedBytes > 0 && activeElapsedMs > 0
        ? Math.round((task.sessionUploadedBytes * 1000) / activeElapsedMs)
        : snap.diagnostics?.avgSpeedBytesPerSec ?? 0;

    const recentSlice = task.completedWindows.slice(-RECENT_SPEED_WINDOW_CHUNKS);
    const recentBytes = recentSlice.reduce((acc, w) => acc + w.bytes, 0);
    const recentSpanMs = computeMergedSpanMs(recentSlice);
    const recentSpeedBytesPerSec =
      recentBytes > 0 && recentSpanMs > 0
        ? Math.round((recentBytes * 1000) / recentSpanMs)
        : avgSpeedBytesPerSec;

    return {
      targetConcurrency: task.targetConcurrency,
      minConcurrency: this.minPerFile,
      maxConcurrency: this.maxPerFile,
      currentTimeoutMs: task.currentTimeoutMs,
      avgSpeedBytesPerSec,
      recentSpeedBytesPerSec,
      retryCount: task.retryCount,
      timeoutCount: task.timeoutCount,
      reconnectCount: task.reconnectCount,
      prefetchHits: task.prefetchHits,
      activeChunkNumbers,
      activeStage,
      activityLabel,
      activitySince,
      lastAdjustReason: task.lastAdjustReason,
      recentChunks: task.recentChunks.slice(-MAX_RECENT_CHUNK_METRICS)
    };
  }

  private emit(task: InternalTask): void {
    task.snapshot.updatedAt = this.nowFn();
    task.snapshot.phaseLabel = phaseLabelFor(task.snapshot.phase);
    this.syncActionFlags(task.snapshot);
    task.snapshot.diagnostics = this.buildDiagnostics(task);
    const copy = cloneSnapshot(task.snapshot);
    this.globalSnapshotCb?.(copy);
    for (const fn of task.listeners) {
      try {
        fn(copy);
      } catch {
        // isolate subscriber errors
      }
    }
  }

  private computeUploadedBytes(task: InternalTask): number {
    let total = 0;
    const { fileSize, chunkSize, totalChunks } = task.snapshot;
    for (const num of task.uploadedSet) {
      if (num < 1 || num > totalChunks) continue;
      const start = (num - 1) * chunkSize;
      const end = Math.min(fileSize, start + chunkSize);
      total += Math.max(0, end - start);
    }
    return total;
  }

  private pushChunkMetric(task: InternalTask, metric: ChunkTransferMetric): void {
    task.recentChunks.push(metric);
    if (task.recentChunks.length > MAX_RECENT_CHUNK_METRICS) {
      task.recentChunks.splice(0, task.recentChunks.length - MAX_RECENT_CHUNK_METRICS);
    }
  }

  private recomputeDynamicTimeout(task: InternalTask, latestHttpMs: number, nextLevel: number): void {
    const recentHttp = task.completedWindows.slice(-RECENT_SPEED_WINDOW_CHUNKS).map((w) => w.httpMs);
    const avgHttpMs =
      recentHttp.length > 0
        ? recentHttp.reduce((a, b) => a + b, 0) / recentHttp.length
        : latestHttpMs;
    const refHttpMs = Math.max(latestHttpMs, avgHttpMs);

    // Anticipate per-chunk duration if total bandwidth is shared across `nextLevel` sockets
    let sharedEstMs = refHttpMs;
    const activeElapsedMs =
      task.priorActiveUploadMs +
      (task.activeUploadStartAt !== null ? Math.max(1, this.nowFn() - task.activeUploadStartAt) : 0);
    if (task.sessionUploadedBytes > 0 && activeElapsedMs > 0) {
      const aggBps = (task.sessionUploadedBytes * 1000) / activeElapsedMs;
      const perSocketBps = Math.max(1024, aggBps / Math.max(1, nextLevel));
      sharedEstMs = (this.chunkSizeBytes / perSocketBps) * 1000;
    }

    const estMs = Math.max(refHttpMs, sharedEstMs);
    const computed = Math.round(Math.max(task.timeoutFloorMs, estMs * 2.5));
    task.currentTimeoutMs = clamp(computed, task.timeoutFloorMs, this.maxChunkTimeoutMs);
  }

  private recordThroughput(
    task: InternalTask,
    windowEntry: CompletedWindow
  ): { avgBps: number; recentBps: number } {
    const now = windowEntry.finishedAt;
    task.sessionUploadedBytes += windowEntry.bytes;
    task.completedWindows.push(windowEntry);
    if (task.completedWindows.length > MAX_RECENT_CHUNK_METRICS) {
      task.completedWindows.splice(0, task.completedWindows.length - MAX_RECENT_CHUNK_METRICS);
    }

    const activeElapsedMs =
      task.priorActiveUploadMs +
      (task.activeUploadStartAt !== null ? Math.max(1, now - task.activeUploadStartAt) : 1);
    const avgBps = Math.round((task.sessionUploadedBytes * 1000) / Math.max(1, activeElapsedMs));

    const recentSlice = task.completedWindows.slice(-RECENT_SPEED_WINDOW_CHUNKS);
    const recentBytes = recentSlice.reduce((acc, w) => acc + w.bytes, 0);
    const recentSpanMs = computeMergedSpanMs(recentSlice);
    const recentBps = Math.round((recentBytes * 1000) / Math.max(1, recentSpanMs));

    // Blend recent merged-interval throughput with cumulative average for stable yet responsive ETA
    const blendedBps =
      task.completedWindows.length === 1
        ? avgBps
        : Math.round(recentBps * 0.65 + avgBps * 0.35);

    task.snapshot.speedBytesPerSec = blendedBps;
    const remaining = Math.max(0, task.snapshot.fileSize - task.snapshot.uploadedBytes);
    task.snapshot.etaSeconds = blendedBps > 0 ? Math.ceil(remaining / blendedBps) : null;

    this.recomputeDynamicTimeout(task, windowEntry.httpMs, task.targetConcurrency);
    return { avgBps, recentBps };
  }

  private findNearestLowerLevel(task: InternalTask, curLevel: number): { level: number; bps: number } | null {
    let bestLevel = -1;
    let bestBps = 0;
    for (const [lvl, bps] of task.levelThroughput.entries()) {
      if (lvl < curLevel && lvl > bestLevel && bps > 0) {
        bestLevel = lvl;
        bestBps = bps;
      }
    }
    return bestLevel > 0 ? { level: bestLevel, bps: bestBps } : null;
  }

  private onChunkSuccessAdaptive(
    task: InternalTask,
    entry: CompletedWindow,
    isRegistration: boolean,
    pendingRemaining: number
  ): void {
    if (!this.adaptiveConcurrency || this.maxPerFile <= this.minPerFile) {
      return;
    }

    if (isRegistration) {
      const singleBps = Math.round((entry.bytes * 1000) / Math.max(1, entry.httpMs));
      task.levelThroughput.set(1, singleBps);
      if (entry.httpMs > this.maxChunkTimeoutMs * 0.55 && this.minPerFile === 1) {
        task.targetConcurrency = 1;
        task.probeCeiling = Math.min(task.probeCeiling, 2);
        task.waveLevel = 1;
        task.waveSamples = [];
        task.lastAdjustReason = `首片耗时 ${Math.round(entry.httpMs / 1000)}s 较慢，先以 1 并发传输防超时`;
      } else {
        task.targetConcurrency = this.initialPerFile;
        task.waveLevel = task.targetConcurrency;
        task.waveSamples = [];
      }
      this.recomputeDynamicTimeout(task, entry.httpMs, task.targetConcurrency);
      return;
    }

    if (entry.level !== task.targetConcurrency) {
      return;
    }

    if (task.waveLevel !== task.targetConcurrency) {
      task.waveLevel = task.targetConcurrency;
      task.waveSamples = [];
    }
    task.waveSamples.push(entry);
    if (task.cooldownChunks > 0) {
      task.cooldownChunks--;
    }

    const curLevel = task.targetConcurrency;
    const waveSize = Math.max(2, curLevel);
    if (task.waveSamples.length < waveSize) {
      return;
    }

    const wave = task.waveSamples.splice(0, task.waveSamples.length);
    const waveBytes = wave.reduce((acc, w) => acc + w.bytes, 0);
    const waveSpanMs = computeMergedSpanMs(wave);
    const levelBps = Math.round((waveBytes * 1000) / Math.max(1, waveSpanMs));
    const avgWaveHttpMs = wave.reduce((acc, w) => acc + w.httpMs, 0) / wave.length;
    task.levelThroughput.set(curLevel, levelBps);

    const lower = this.findNearestLowerLevel(task, curLevel);

    // 1. Step down if single-chunk latency approaches the adaptive timeout ceiling
    if (avgWaveHttpMs > this.maxChunkTimeoutMs * 0.65 && curLevel > this.minPerFile) {
      const next = Math.max(this.minPerFile, curLevel - 1);
      task.targetConcurrency = next;
      task.probeCeiling = Math.min(task.probeCeiling, next);
      task.waveLevel = next;
      task.cooldownChunks = Math.max(2, next);
      task.lastAdjustReason = `单片均值 ${Math.round(avgWaveHttpMs / 1000)}s 逼近超时上限，降并发 ${curLevel} → ${next}`;
      this.recomputeDynamicTimeout(task, avgWaveHttpMs, next);
      return;
    }

    // 2. Step down on slow saturated link where raising concurrency yielded < 8% aggregate gain
    if (
      lower &&
      levelBps < lower.bps * 1.08 &&
      avgWaveHttpMs > this.minChunkTimeoutMs * 0.45 &&
      curLevel > this.minPerFile
    ) {
      const next = Math.max(this.minPerFile, curLevel - 1);
      task.targetConcurrency = next;
      task.probeCeiling = Math.min(task.probeCeiling, next);
      task.waveLevel = next;
      task.cooldownChunks = Math.max(2, next);
      task.lastAdjustReason = `总吞吐未随并发增长（疑似总带宽上限），降并发 ${curLevel} → ${next} 减少争抢`;
      this.recomputeDynamicTimeout(task, avgWaveHttpMs, next);
      return;
    }

    // 3. Stop probing upward once aggregate gain plateaus (< 12% over lower level)
    if (lower && levelBps < lower.bps * 1.12) {
      task.probeCeiling = Math.min(task.probeCeiling, curLevel);
      task.lastAdjustReason = `当前 ${curLevel} 并发已接近带宽平台，保持稳定`;
      return;
    }

    // 4. Probe upward when throughput scales well (>= +15%) or on first resumed wave with headroom
    const hasTimeoutHeadroom =
      avgWaveHttpMs < task.currentTimeoutMs * 0.65 &&
      avgWaveHttpMs < this.maxChunkTimeoutMs * 0.55;
    const canProbeMore =
      task.cooldownChunks <= 0 &&
      curLevel < task.probeCeiling &&
      pendingRemaining > 0 &&
      hasTimeoutHeadroom;

    if (!canProbeMore) {
      return;
    }

    if (lower && levelBps >= lower.bps * 1.15) {
      const gainPct = Math.round(((levelBps - lower.bps) / lower.bps) * 100);
      const next = Math.min(task.probeCeiling, curLevel + 1);
      task.targetConcurrency = next;
      task.waveLevel = next;
      task.lastAdjustReason = `吞吐较 ${lower.level} 并发提升 +${gainPct}%，自动探测升并发 ${curLevel} → ${next}`;
      this.recomputeDynamicTimeout(task, avgWaveHttpMs, next);
      task.wakeDispatcher?.();
    } else if (!lower && task.levelThroughput.size === 1 && curLevel === this.initialPerFile) {
      // Resumed task skipped chunk 1: run one cautious upward probe if plenty of headroom
      const next = Math.min(task.probeCeiling, curLevel + 1);
      if (next > curLevel && avgWaveHttpMs < this.maxChunkTimeoutMs * 0.4) {
        task.targetConcurrency = next;
        task.waveLevel = next;
        task.lastAdjustReason = `续传链路余量充足，试探升并发 ${curLevel} → ${next}`;
        this.recomputeDynamicTimeout(task, avgWaveHttpMs, next);
        task.wakeDispatcher?.();
      }
    }
  }

  private onTransientFailureAdaptive(task: InternalTask, errorCode: string, isTimeout: boolean): void {
    if (isTimeout) {
      task.timeoutCount++;
      // Raise the sticky timeout floor immediately so subsequent fast chunks never shrink it back down
      const widened = clamp(
        Math.round(Math.max(task.currentTimeoutMs, task.timeoutFloorMs) * 1.5),
        this.minChunkTimeoutMs,
        this.maxChunkTimeoutMs
      );
      task.timeoutFloorMs = widened;
      task.currentTimeoutMs = widened;
    }

    if (!this.adaptiveConcurrency || this.maxPerFile <= this.minPerFile) {
      return;
    }

    const cur = task.targetConcurrency;
    if (cur > this.minPerFile) {
      const next = Math.max(this.minPerFile, cur - 1);
      task.targetConcurrency = next;
      task.waveLevel = next;
      task.waveSamples = [];
      task.cooldownChunks = Math.max(3, next + 1);
      if (isTimeout || task.timeoutCount >= 1) {
        task.probeCeiling = Math.min(task.probeCeiling, next);
      }
      task.lastAdjustReason = isTimeout
        ? `发生分片超时，降并发 ${cur} → ${next} 并放宽超时至 ${Math.round(task.currentTimeoutMs / 1000)}s`
        : `检测到网络波动（${errorCode}），降并发 ${cur} → ${next}`;
    } else if (isTimeout) {
      task.lastAdjustReason = `单连接超时，已放宽单分片超时至 ${Math.round(task.currentTimeoutMs / 1000)}s`;
    }
  }

  private updateUploadProgressNumbers(task: InternalTask): void {
    task.snapshot.uploadedChunks = task.uploadedSet.size;
    task.snapshot.uploadedBytes = this.computeUploadedBytes(task);
    task.snapshot.uploadPercent =
      task.snapshot.totalChunks > 0
        ? Math.min(
            100,
            Math.round((task.snapshot.uploadedChunks / task.snapshot.totalChunks) * 1000) / 10
          )
        : 100;
  }

  private chunkRange(task: InternalTask, chunkNumber: number): { start: number; end: number; size: number } {
    const start = (chunkNumber - 1) * task.snapshot.chunkSize;
    const end = Math.min(task.snapshot.fileSize, start + task.snapshot.chunkSize);
    return { start, end, size: Math.max(0, end - start) };
  }

  /**
   * Starts a brand-new upload task (or resumes one seeded with `existingFileId` + `existingIdentifier`).
   * Rejects immediately if a duplicate active upload already holds the dataset lock.
   */
  async startUpload(
    req: StartUploadRequest,
    reader: ChunkSliceReader,
    onProgress?: (snapshot: UploadTaskSnapshot) => void
  ): Promise<UploadTaskSnapshot> {
    if (!req.fileName || req.fileSize <= 0) {
      throw Object.assign(new Error("待上传文件为空或文件名无效。"), { code: "INVALID_FILE" });
    }
    if (req.fileSize > UPLOAD_CONFIG.maxFileSizeBytes) {
      throw Object.assign(new Error("单文件体积超过平台上限（20.0 GB）。"), {
        code: "FILE_TOO_LARGE"
      });
    }
    if (!req.datasetId || !req.templateId) {
      throw Object.assign(new Error("缺少目标数据集 ID 或绑定模板 ID。"), {
        code: "MISSING_TARGET_IDS"
      });
    }

    const totalChunks = Math.max(1, Math.ceil(req.fileSize / this.chunkSizeBytes));
    if (totalChunks > UPLOAD_CONFIG.maxChunksPerFile) {
      throw Object.assign(
        new Error(`分片总数（${totalChunks}）超过平台上限（${UPLOAD_CONFIG.maxChunksPerFile}）。`),
        { code: "TOO_MANY_CHUNKS" }
      );
    }

    if (req.taskId && this.tasks.get(req.taskId)?.running) {
      throw Object.assign(new Error("该上传任务正在执行中，请勿重复提交。"), {
        code: "DUPLICATE_TASK"
      });
    }
    if (this.countRunningTasks(req.datasetId) >= this.maxPerDataset) {
      throw Object.assign(new Error("当前数据集已有正在进行的上传任务，请等待完成或暂停后再试。"), {
        code: "DATASET_UPLOAD_BUSY"
      });
    }
    if (this.countRunningTasks() >= this.maxActiveFiles) {
      throw Object.assign(
        new Error(`同时上传的文件数已达上限（${this.maxActiveFiles} 个）。`),
        { code: "GLOBAL_UPLOAD_LIMIT" }
      );
    }

    const now = this.nowFn();
    const fingerprintTimestamp =
      typeof req.fingerprintTimestamp === "number" && req.fingerprintTimestamp > 0
        ? req.fingerprintTimestamp
        : typeof req.lastModified === "number" && req.lastModified > 0
          ? req.lastModified
          : now;
    const identifier =
      req.existingIdentifier ||
      computeUploadIdentifier(req.fileName, req.fileSize, fingerprintTimestamp);
    const taskId = req.taskId || createPrefixedId("upl");

    const snapshot: UploadTaskSnapshot = {
      taskId,
      fileIdLocal: req.fileIdLocal,
      fileId: req.existingFileId || null,
      identifier,
      fingerprintTimestamp,
      fileName: req.fileName,
      fileSize: req.fileSize,
      chunkSize: this.chunkSizeBytes,
      totalChunks,
      datasetId: String(req.datasetId),
      datasetName: req.datasetName || String(req.datasetId),
      templateId: String(req.templateId),
      templateName: req.templateName || String(req.templateId),
      sample: req.sample === "1" ? "1" : "0",
      taskType: "dataset",
      status: "prechecking",
      phase: "0",
      phaseLabel: phaseLabelFor("0"),
      uploadedChunks: 0,
      inFlightChunks: 0,
      uploadedBytes: 0,
      uploadPercent: 0,
      parsePercent: 0,
      speedBytesPerSec: 0,
      etaSeconds: null,
      startedAt: now,
      updatedAt: now,
      finishedAt: null,
      failureReason: null,
      historyRecordId: null,
      canPause: true,
      canResume: false,
      canCancel: true,
      canDiagnose: false
    };

    const task: InternalTask = {
      snapshot,
      directoryId: req.directoryId ? String(req.directoryId).trim() : null,
      uploadedSet: new Set<number>(),
      reader,
      controller: new AbortController(),
      pauseRequested: false,
      cancelRequested: false,
      running: true,
      runSeq: 1,
      failedRunSeq: null,
      priorActiveUploadMs: 0,
      activeUploadStartAt: null,
      sessionUploadedBytes: 0,
      completedWindows: [],
      waveSamples: [],
      waveLevel: this.initialPerFile,
      levelThroughput: new Map<number, number>(),
      targetConcurrency: this.initialPerFile,
      probeCeiling: this.maxPerFile,
      cooldownChunks: 0,
      timeoutFloorMs: this.minChunkTimeoutMs,
      currentTimeoutMs: this.minChunkTimeoutMs,
      retryCount: 0,
      timeoutCount: 0,
      reconnectCount: Math.max(0, Math.floor(req.initialReconnectCount ?? 0)),
      prefetchHits: 0,
      lastAdjustReason: null,
      recentChunks: [],
      inFlightStates: new Map<number, ActiveChunkState>(),
      manualActivityStage: "prechecking",
      manualActivityLabel: req.existingFileId ? "查询服务端已传分片（断点续传预检）…" : "正在执行上传预检…",
      manualActivitySince: now,
      listeners: new Set(onProgress ? [onProgress] : [])
    };
    this.tasks.set(taskId, task);

    return this.executeUploadPipeline(task, task.runSeq);
  }

  async pauseUpload(taskId: string): Promise<UploadTaskSnapshot | null> {
    const task = this.tasks.get(taskId);
    if (!task) return null;
    if (UPLOAD_TERMINAL_PHASES.has(task.snapshot.phase)) {
      return cloneSnapshot(task.snapshot);
    }
    const pauseSeq = ++task.runSeq;
    task.pauseRequested = true;
    this.pauseActiveClock(task);
    task.inFlightStates.clear();
    task.controller.abort("paused");
    task.snapshot.inFlightChunks = 0;
    task.snapshot.speedBytesPerSec = 0;
    task.snapshot.etaSeconds = null;
    task.snapshot.status = "paused";
    task.snapshot.phase = "9";
    task.running = false;
    this.setManualActivity(task, "idle", "已暂停上传，可随时断点续传");
    this.emit(task);

    if (task.snapshot.fileId) {
      await this.api.setUploadPaused(task.snapshot.fileId, true).catch(() => {});
      if (task.runSeq !== pauseSeq) return cloneSnapshot(task.snapshot);
      const q = await this.api.querySingleUploadProgress(task.snapshot.fileId).catch(() => null);
      if (task.runSeq !== pauseSeq) return cloneSnapshot(task.snapshot);
      if (q?.ok && q.entry) {
        this.applyRemoteEntry(task, q.entry, /* allowTerminal */ true);
        if (!UPLOAD_TERMINAL_PHASES.has(task.snapshot.phase)) {
          task.snapshot.status = "paused";
          task.snapshot.phase = "9";
        }
        this.emit(task);
      }
    }
    return cloneSnapshot(task.snapshot);
  }

  async resumeUpload(
    taskId: string,
    reader: ChunkSliceReader,
    onProgress?: (snapshot: UploadTaskSnapshot) => void,
    options?: { isAutoReconnect?: boolean; replaceListeners?: boolean }
  ): Promise<UploadTaskSnapshot> {
    const task = this.tasks.get(taskId);
    if (!task) {
      throw Object.assign(new Error("未找到对应的上传任务，请重新发起上传。"), {
        code: "TASK_NOT_FOUND"
      });
    }
    if (options?.replaceListeners) {
      task.listeners.clear();
    }
    if (onProgress) task.listeners.add(onProgress);
    if (task.running) {
      task.reader = reader;
      return cloneSnapshot(task.snapshot);
    }
    if (this.countRunningTasks() >= this.maxActiveFiles) {
      throw Object.assign(
        new Error(`已达到同时上传文件数上限（${this.maxActiveFiles} 个），请等待当前任务完成或暂停后再续传。`),
        { code: "UPLOAD_CONCURRENCY_LIMIT" }
      );
    }
    if (this.countRunningTasks(task.snapshot.datasetId) >= this.maxPerDataset) {
      throw Object.assign(new Error("当前数据集已有正在进行的上传任务。"), {
        code: "DATASET_UPLOAD_BUSY"
      });
    }

    const nextRunSeq = ++task.runSeq;
    task.failedRunSeq = null;
    task.reader = reader;
    task.pauseRequested = false;
    task.cancelRequested = false;
    task.controller = new AbortController();
    task.running = true;
    task.inFlightStates.clear();
    task.waveSamples = [];
    if (options?.isAutoReconnect) {
      task.reconnectCount++;
    }
    task.snapshot.failureReason = null;
    task.snapshot.status = "prechecking";
    task.snapshot.phase = "0";
    this.setManualActivity(
      task,
      "prechecking",
      options?.isAutoReconnect ? "连接已恢复，正在核对已传分片并续传…" : "正在核对服务端已传分片…"
    );
    this.emit(task);

    if (task.snapshot.fileId) {
      await this.api.setUploadPaused(task.snapshot.fileId, false).catch(() => {});
      if (task.runSeq !== nextRunSeq || task.cancelRequested || task.pauseRequested) {
        return cloneSnapshot(task.snapshot);
      }
    }
    return this.executeUploadPipeline(task, nextRunSeq);
  }

  async cancelUpload(taskId: string): Promise<UploadTaskSnapshot | null> {
    const task = this.tasks.get(taskId);
    if (!task) return null;
    task.runSeq++;
    task.cancelRequested = true;
    task.pauseRequested = false;
    this.pauseActiveClock(task);
    task.inFlightStates.clear();
    task.controller.abort("cancelled");
    task.snapshot.inFlightChunks = 0;
    task.snapshot.speedBytesPerSec = 0;
    task.snapshot.etaSeconds = null;
    task.snapshot.status = "cancelled";
    task.snapshot.phase = "7";
    task.snapshot.finishedAt = this.nowFn();
    task.running = false;
    this.setManualActivity(task, "idle", "上传已取消");
    this.emit(task);

    if (task.snapshot.fileId) {
      await this.api.cancelUpload(task.snapshot.fileId).catch(() => {});
    }
    return cloneSnapshot(task.snapshot);
  }

  /**
   * Re-attaches server-side `phase 0~10` polling for a previously merged task (e.g. after page refresh).
   */
  async pollExistingTask(
    seed: UploadTaskSnapshot,
    onProgress?: (snapshot: UploadTaskSnapshot) => void
  ): Promise<UploadTaskSnapshot> {
    const now = this.nowFn();
    let task = this.tasks.get(seed.taskId);
    if (task) {
      if (onProgress) task.listeners.add(onProgress);
      if (task.running || UPLOAD_TERMINAL_PHASES.has(task.snapshot.phase)) {
        this.emit(task);
        return cloneSnapshot(task.snapshot);
      }
    } else {
      task = {
        snapshot: cloneSnapshot(seed),
        directoryId: null,
        uploadedSet: new Set<number>(),
        reader: async () => {
          throw new Error("POLL_ONLY_NO_READER");
        },
        controller: new AbortController(),
        pauseRequested: false,
        cancelRequested: false,
        running: true,
        runSeq: 1,
        failedRunSeq: null,
        priorActiveUploadMs: 0,
        activeUploadStartAt: null,
        sessionUploadedBytes: 0,
        completedWindows: [],
        waveSamples: [],
        waveLevel: seed.diagnostics?.targetConcurrency ?? this.initialPerFile,
        levelThroughput: new Map<number, number>(),
        targetConcurrency: seed.diagnostics?.targetConcurrency ?? this.initialPerFile,
        probeCeiling: this.maxPerFile,
        cooldownChunks: 0,
        timeoutFloorMs: Math.max(this.minChunkTimeoutMs, seed.diagnostics?.currentTimeoutMs ?? this.minChunkTimeoutMs),
        currentTimeoutMs: seed.diagnostics?.currentTimeoutMs ?? this.minChunkTimeoutMs,
        retryCount: seed.diagnostics?.retryCount ?? 0,
        timeoutCount: seed.diagnostics?.timeoutCount ?? 0,
        reconnectCount: seed.diagnostics?.reconnectCount ?? 0,
        prefetchHits: seed.diagnostics?.prefetchHits ?? 0,
        lastAdjustReason: seed.diagnostics?.lastAdjustReason ?? null,
        recentChunks: seed.diagnostics?.recentChunks ? [...seed.diagnostics.recentChunks] : [],
        inFlightStates: new Map<number, ActiveChunkState>(),
        manualActivityStage: "polling",
        manualActivityLabel: "正在轮询服务端解析进度…",
        manualActivitySince: now,
        listeners: new Set(onProgress ? [onProgress] : [])
      };
      this.tasks.set(seed.taskId, task);
    }

    if (!task.snapshot.fileId) {
      task.running = false;
      this.emit(task);
      return cloneSnapshot(task.snapshot);
    }

    const pollSeq = ++task.runSeq;
    task.running = true;
    task.cancelRequested = false;
    task.pauseRequested = false;
    task.controller = new AbortController();
    const pollController = task.controller;
    this.setManualActivity(task, "polling", "正在轮询服务端解析进度…");
    try {
      await this.runPollingLoop(task, pollSeq, pollController);
    } finally {
      if (task.runSeq === pollSeq) {
        task.running = false;
      }
    }
    return cloneSnapshot(task.snapshot);
  }

  private async executeUploadPipeline(task: InternalTask, myRunSeq: number): Promise<UploadTaskSnapshot> {
    const snap = task.snapshot;
    const myController = task.controller;
    const isStale = () => task.runSeq !== myRunSeq;
    this.emit(task);

    try {
      // 1. Pre-check (new: identifier; resume: identifier + fileId)
      const pre = await this.api.precheckUpload(
        snap.identifier,
        snap.totalChunks,
        snap.fileId,
        myController.signal
      );
      if (isStale()) return cloneSnapshot(snap);
      if (task.cancelRequested) return this.finalizeCancelled(task);
      if (task.pauseRequested) return this.finalizePaused(task);

      if (!pre.ok) {
        return this.finalizeFailure(
          task,
          "upload_failed",
          pre.code === "NETWORK_ERROR" || pre.code === "REQUEST_TIMEOUT" ? "10" : "8",
          pre.message || `上传预检失败（${pre.code || "PRECHECK_ERROR"}）`
        );
      }

      if (pre.isResume) {
        task.uploadedSet = new Set<number>(pre.uploaded);
        this.updateUploadProgressNumbers(task);
        this.emit(task);

        if (pre.skipUpload) {
          snap.uploadPercent = 100;
          snap.uploadedChunks = snap.totalChunks;
          snap.uploadedBytes = snap.fileSize;
          snap.status = "polling";
          snap.phase = "2";
          this.setManualActivity(task, "polling", "服务端已存在完整分片，等待解析…");
          this.emit(task);
          await this.runPollingLoop(task, myRunSeq, myController);
          return cloneSnapshot(snap);
        }
        if (pre.needMerge && snap.fileId) {
          snap.uploadPercent = 100;
          snap.uploadedChunks = snap.totalChunks;
          snap.uploadedBytes = snap.fileSize;
          return await this.mergeAndPoll(task, myRunSeq, myController);
        }
      }

      // 2. Uploading phase (clock starts right here — excludes precheck & paused idle time)
      snap.status = "uploading";
      snap.phase = "0";
      this.startActiveClock(task);
      this.setManualActivity(task, "reading", "准备读取分片…");
      this.emit(task);

      // 2a. Chunk 1 strict serial registration (obtains lossless fileId)
      if (!snap.fileId || !task.uploadedSet.has(1)) {
        const isRegistration = !snap.fileId;
        const regOk = await this.uploadSingleChunkWithRetry(
          task,
          myRunSeq,
          myController,
          1,
          isRegistration,
          1,
          Math.max(0, snap.totalChunks - task.uploadedSet.size - 1)
        );
        if (!regOk || isStale()) {
          return cloneSnapshot(snap);
        }
      }

      // 2b. Remaining chunks 2..N with adaptive concurrency (1~5 default) & 1-chunk prefetch
      const pending: number[] = [];
      for (let num = 1; num <= snap.totalChunks; num++) {
        if (!task.uploadedSet.has(num)) pending.push(num);
      }

      if (pending.length > 0) {
        const allOk = await this.dispatchPendingChunks(task, myRunSeq, myController, pending);
        if (!allOk || isStale() || task.cancelRequested || task.pauseRequested) {
          return cloneSnapshot(snap);
        }
      }

      this.pauseActiveClock(task);

      // 3. Merge via URL Query String -> strictly check "ACCEPTED" -> poll phase 0..10
      return await this.mergeAndPoll(task, myRunSeq, myController);
    } catch (error) {
      if (isStale()) return cloneSnapshot(snap);
      if (task.cancelRequested) return this.finalizeCancelled(task);
      if (task.pauseRequested) return this.finalizePaused(task);
      if (task.failedRunSeq === myRunSeq) return cloneSnapshot(snap);
      task.failedRunSeq = myRunSeq;
      return this.finalizeFailure(
        task,
        "upload_failed",
        "8",
        error instanceof Error ? error.message : "上传过程中发生未知异常"
      );
    } finally {
      if (!isStale()) {
        this.pauseActiveClock(task);
        task.inFlightStates.clear();
        task.wakeDispatcher = undefined;
        task.snapshot.inFlightChunks = 0;
        task.running = false;
      }
    }
  }

  private async dispatchPendingChunks(
    task: InternalTask,
    myRunSeq: number,
    myController: AbortController,
    pending: number[]
  ): Promise<boolean> {
    let cursor = 0;
    let halted = false;
    const isStale = () => task.runSeq !== myRunSeq;
    const activeWorkers = new Set<Promise<void>>();
    const prefetchCache = new Map<number, PrefetchEntry>();

    const abortAllPrefetch = () => {
      for (const entry of prefetchCache.values()) {
        entry.controller.abort("prefetch-cleanup");
      }
      prefetchCache.clear();
    };

    const startPrefetch = (chunkNumber: number) => {
      if (this.prefetchChunks <= 0) return;
      if (prefetchCache.has(chunkNumber) || prefetchCache.size >= this.prefetchChunks) return;
      if (halted || isStale() || task.cancelRequested || task.pauseRequested || myController.signal.aborted) return;

      const { start, end } = this.chunkRange(task, chunkNumber);
      const childController = new AbortController();
      const onParentAbort = () => childController.abort("parent-aborted");
      myController.signal.addEventListener("abort", onParentAbort, { once: true });

      const readStart = this.nowFn();
      const rawPromise = task
        .reader(chunkNumber, start, end, childController.signal)
        .then((bytes) => ({
          bytes,
          ipcMs: Math.max(0, this.nowFn() - readStart)
        }))
        .finally(() => {
          myController.signal.removeEventListener("abort", onParentAbort);
        });

      // Prevent unhandled rejection if aborted/evicted before a worker claims it
      rawPromise.catch(() => {
        if (prefetchCache.get(chunkNumber)?.controller === childController) {
          prefetchCache.delete(chunkNumber);
        }
      });

      prefetchCache.set(chunkNumber, { promise: rawPromise, controller: childController });
    };

    const triggerPrefetchAhead = () => {
      if (this.prefetchChunks <= 0 || halted || isStale() || task.cancelRequested || task.pauseRequested) return;
      let offset = 0;
      while (prefetchCache.size < this.prefetchChunks && cursor + offset < pending.length) {
        const nextChunk = pending[cursor + offset];
        offset++;
        if (!prefetchCache.has(nextChunk)) {
          startPrefetch(nextChunk);
        }
      }
    };

    const claimPrefetch = (chunkNumber: number): Promise<{ bytes: Uint8Array; ipcMs: number }> | undefined => {
      const entry = prefetchCache.get(chunkNumber);
      if (!entry) return undefined;
      prefetchCache.delete(chunkNumber);
      return entry.promise;
    };

    let boundDispatcher: (() => void) | undefined;
    try {
      await new Promise<void>((resolveDone) => {
        const checkDoneOrSpawn = () => {
          if (halted || isStale() || task.cancelRequested || task.pauseRequested || task.failedRunSeq === myRunSeq) {
            abortAllPrefetch();
            if (activeWorkers.size === 0) resolveDone();
            return;
          }

          while (
            !halted &&
            !isStale() &&
            !task.cancelRequested &&
            !task.pauseRequested &&
            task.failedRunSeq !== myRunSeq &&
            cursor < pending.length &&
            activeWorkers.size < task.targetConcurrency
          ) {
            const chunkNumber = pending[cursor++];
            const dispatchLevel = task.targetConcurrency;
            const remainingAfter = pending.length - cursor;
            const prefetched = claimPrefetch(chunkNumber);

            const workerPromise = this.uploadSingleChunkWithRetry(
              task,
              myRunSeq,
              myController,
              chunkNumber,
              false,
              dispatchLevel,
              remainingAfter,
              prefetched,
              triggerPrefetchAhead
            )
              .then((ok) => {
                if (!ok) {
                  halted = true;
                  abortAllPrefetch();
                }
              })
              .catch(() => {
                halted = true;
                abortAllPrefetch();
              })
              .finally(() => {
                activeWorkers.delete(workerPromise);
                checkDoneOrSpawn();
              });

            activeWorkers.add(workerPromise);
          }

          if (activeWorkers.size === 0 && (cursor >= pending.length || halted || isStale())) {
            resolveDone();
          }
        };

        boundDispatcher = checkDoneOrSpawn;
        task.wakeDispatcher = checkDoneOrSpawn;
        checkDoneOrSpawn();
      });

      return !halted && !isStale();
    } finally {
      if (task.wakeDispatcher === boundDispatcher) {
        task.wakeDispatcher = undefined;
      }
      abortAllPrefetch();
    }
  }

  private async uploadSingleChunkWithRetry(
    task: InternalTask,
    myRunSeq: number,
    myController: AbortController,
    chunkNumber: number,
    isRegistration: boolean,
    dispatchLevel: number,
    pendingRemaining: number,
    prefetchedRead?: Promise<{ bytes: Uint8Array; ipcMs: number }>,
    onEnterHttpUpload?: () => void
  ): Promise<boolean> {
    const snap = task.snapshot;
    const isStale = () => task.runSeq !== myRunSeq;
    const isSiblingAborted = () => task.failedRunSeq === myRunSeq || myController.signal.aborted;
    const { start, end, size } = this.chunkRange(task, chunkNumber);
    let pendingPrefetch = prefetchedRead;

    for (let attempt = 0; attempt <= this.chunkMaxRetries; attempt++) {
      if (isStale()) return false;
      if (task.cancelRequested) {
        this.finalizeCancelled(task);
        return false;
      }
      if (task.pauseRequested) {
        this.finalizePaused(task);
        return false;
      }
      if (isSiblingAborted()) {
        task.inFlightStates.delete(chunkNumber);
        return false;
      }

      await this.globalChunkSem.acquire();
      if (isRegistration) {
        await this.registrationSem.acquire();
      }
      let countedInFlight = false;
      if (!isStale()) {
        snap.inFlightChunks++;
        countedInFlight = true;
      }

      let ipcMs = 0;
      let httpMs = 0;
      let usedPrefetch = false;
      let retryCode: string | undefined;

      try {
        if (isStale() || isSiblingAborted()) {
          if (!isStale()) task.inFlightStates.delete(chunkNumber);
          return false;
        }
        const readStartAt = this.nowFn();
        task.inFlightStates.set(chunkNumber, {
          stage: "reading",
          attempt,
          bytes: size,
          startedAt: readStartAt,
          isRegistration
        });
        this.emit(task);

        let bytes: Uint8Array;
        if (pendingPrefetch) {
          const p = pendingPrefetch;
          pendingPrefetch = undefined;
          try {
            const pre = await p;
            bytes = pre.bytes;
            ipcMs = pre.ipcMs;
            usedPrefetch = true;
            task.prefetchHits++;
          } catch {
            if (isStale() || task.cancelRequested || task.pauseRequested || isSiblingAborted()) {
              if (!isStale()) task.inFlightStates.delete(chunkNumber);
              return false;
            }
            // Prefetch aborted/failed (e.g. momentary Port blip): fall back to live reader
            const fallbackStart = this.nowFn();
            bytes = await task.reader(chunkNumber, start, end, myController.signal);
            ipcMs = Math.max(0, this.nowFn() - fallbackStart);
          }
        } else {
          bytes = await task.reader(chunkNumber, start, end, myController.signal);
          ipcMs = Math.max(0, this.nowFn() - readStartAt);
        }

        if (size > 0 && bytes.byteLength === 0) {
          throw Object.assign(
            new Error(`读取第 ${chunkNumber} 片返回 0 字节（预期 ${size} 字节），已触发重试。`),
            { code: "EMPTY_CHUNK_READ" }
          );
        }

        if (isStale()) return false;
        if (task.cancelRequested) {
          this.finalizeCancelled(task);
          return false;
        }
        if (task.pauseRequested) {
          this.finalizePaused(task);
          return false;
        }
        if (isSiblingAborted()) {
          task.inFlightStates.delete(chunkNumber);
          return false;
        }

        const safeCopy = new Uint8Array(bytes.byteLength);
        safeCopy.set(bytes);
        const actualBytes = safeCopy.byteLength || size;
        const blob = new Blob([safeCopy.buffer], { type: "application/octet-stream" });

        const httpStartAt = this.nowFn();
        const attemptTimeoutMs = task.currentTimeoutMs;
        task.inFlightStates.set(chunkNumber, {
          stage: "uploading",
          attempt,
          bytes: actualBytes,
          startedAt: httpStartAt,
          isRegistration
        });
        this.emit(task);

        // Overlap reading the next pending chunk while this chunk streams over HTTP
        onEnterHttpUpload?.();

        const res = await this.api.uploadChunk({
          blob,
          fileName: snap.fileName,
          chunkNumber,
          chunkSize: snap.chunkSize,
          currentChunkSize: actualBytes,
          identifier: snap.identifier,
          totalChunks: snap.totalChunks,
          totalSize: snap.fileSize,
          fileId: isRegistration ? null : snap.fileId,
          templateId: snap.templateId,
          datasetId: snap.datasetId,
          sample: snap.sample,
          taskType: "dataset",
          directoryId: task.directoryId,
          timeoutMs: attemptTimeoutMs,
          signal: myController.signal
        });

        const httpEndAt = this.nowFn();
        httpMs = Math.max(1, httpEndAt - httpStartAt);

        // Always persist server-assigned fileId from chunk 1 even if pause/cancel raced in-flight,
        // so subsequent pause/resume/cancel can reference the exact backend upload record.
        if (res.fileId && !snap.fileId) {
          snap.fileId = res.fileId;
        }
        if (isStale()) {
          return false;
        }
        if (task.cancelRequested) {
          this.finalizeCancelled(task);
          return false;
        }
        if (task.pauseRequested) {
          this.finalizePaused(task);
          return false;
        }
        if (task.failedRunSeq === myRunSeq || (res.aborted && myController.signal.aborted)) {
          // Aborted because a sibling chunk already failed in this run: never clobber the real failure!
          task.inFlightStates.delete(chunkNumber);
          return false;
        }

        if (res.breakFlag) {
          task.cancelRequested = true;
          myController.abort("server-break");
          this.finalizeCancelled(task);
          return false;
        }
        if (res.pauseFlag) {
          task.pauseRequested = true;
          myController.abort("server-pause");
          this.finalizePaused(task);
          return false;
        }
        if (res.ok) {
          task.inFlightStates.delete(chunkNumber);
          task.uploadedSet.add(chunkNumber);
          this.updateUploadProgressNumbers(task);
          const windowEntry: CompletedWindow = {
            startedAt: httpStartAt,
            finishedAt: httpEndAt,
            bytes: actualBytes,
            httpMs,
            ipcMs,
            level: isRegistration ? 1 : dispatchLevel
          };
          this.recordThroughput(task, windowEntry);
          this.pushChunkMetric(task, {
            chunkNumber,
            bytes: actualBytes,
            ipcMs,
            httpMs,
            speedBytesPerSec: Math.round((actualBytes * 1000) / Math.max(1, httpMs)),
            attempt: attempt + 1,
            prefetched: usedPrefetch,
            status: "ok",
            finishedAt: httpEndAt
          });
          this.onChunkSuccessAdaptive(task, windowEntry, isRegistration, pendingRemaining);
          this.emit(task);
          return true;
        }

        const errCode = res.code || "UNKNOWN";
        const isTimeout = errCode === "REQUEST_TIMEOUT";
        const nonRetryable =
          res.mismatchFlag ||
          errCode === "TOKEN_EXPIRED" ||
          errCode === "AUTH_REQUIRED" ||
          errCode === "API_BUSINESS_ERROR" ||
          errCode === "MISSING_FILE_ID" ||
          res.aborted;

        if (nonRetryable || attempt >= this.chunkMaxRetries) {
          task.inFlightStates.delete(chunkNumber);
          if (task.failedRunSeq === myRunSeq) {
            return false;
          }
          task.failedRunSeq = myRunSeq;
          this.pushChunkMetric(task, {
            chunkNumber,
            bytes: actualBytes,
            ipcMs,
            httpMs,
            speedBytesPerSec: 0,
            attempt: attempt + 1,
            prefetched: usedPrefetch,
            status: "failed",
            errorCode: errCode,
            finishedAt: httpEndAt
          });
          myController.abort("chunk-failed");
          this.finalizeFailure(
            task,
            "upload_failed",
            errCode === "NETWORK_ERROR" || errCode === "REQUEST_TIMEOUT" ? "10" : "8",
            res.message || `第 ${chunkNumber} 片上传失败（${errCode}）`
          );
          return false;
        }

        // Transient failure -> record retry metric, step down adaptive concurrency / widen timeout
        task.retryCount++;
        retryCode = errCode;
        this.pushChunkMetric(task, {
          chunkNumber,
          bytes: actualBytes,
          ipcMs,
          httpMs,
          speedBytesPerSec: 0,
          attempt: attempt + 1,
          prefetched: usedPrefetch,
          status: "retry",
          errorCode: errCode,
          finishedAt: httpEndAt
        });
        this.onTransientFailureAdaptive(task, errCode, isTimeout);
      } catch (err) {
        if (isStale()) return false;
        if (task.cancelRequested) {
          this.finalizeCancelled(task);
          return false;
        }
        if (task.pauseRequested) {
          this.finalizePaused(task);
          return false;
        }
        if (isSiblingAborted()) {
          task.inFlightStates.delete(chunkNumber);
          return false;
        }
        const errMsg = err instanceof Error ? err.message : `读取第 ${chunkNumber} 片失败`;
        const isPortDrop = errMsg === "UPLOAD_PORT_DISCONNECTED";
        const errCode = isPortDrop ? "PORT_DISCONNECTED" : "CHUNK_READ_ERROR";

        if (attempt >= this.chunkMaxRetries) {
          task.inFlightStates.delete(chunkNumber);
          if (task.failedRunSeq === myRunSeq) {
            return false;
          }
          task.failedRunSeq = myRunSeq;
          this.pushChunkMetric(task, {
            chunkNumber,
            bytes: size,
            ipcMs,
            httpMs,
            speedBytesPerSec: 0,
            attempt: attempt + 1,
            prefetched: usedPrefetch,
            status: "failed",
            errorCode: errCode,
            finishedAt: this.nowFn()
          });
          myController.abort("chunk-read-failed");
          this.finalizeFailure(task, "upload_failed", "10", errMsg);
          return false;
        }

        task.retryCount++;
        retryCode = errCode;
        this.pushChunkMetric(task, {
          chunkNumber,
          bytes: size,
          ipcMs,
          httpMs,
          speedBytesPerSec: 0,
          attempt: attempt + 1,
          prefetched: usedPrefetch,
          status: "retry",
          errorCode: errCode,
          finishedAt: this.nowFn()
        });
      } finally {
        if (countedInFlight && !isStale()) {
          snap.inFlightChunks = Math.max(0, snap.inFlightChunks - 1);
        }
        if (isRegistration) {
          this.registrationSem.release();
        }
        this.globalChunkSem.release();
      }

      if (isStale() || task.cancelRequested || task.pauseRequested || isSiblingAborted()) {
        return false;
      }

      // Surface retrying wait state immediately on the progress card
      task.inFlightStates.set(chunkNumber, {
        stage: "retrying",
        attempt: attempt + 1,
        bytes: size,
        startedAt: this.nowFn(),
        isRegistration,
        lastErrorCode: retryCode
      });
      this.emit(task);

      await sleepAbortable(this.retryDelayMs * (attempt + 1), myController.signal);
    }

    if (!isStale()) {
      task.inFlightStates.delete(chunkNumber);
    }
    return false;
  }

  private async mergeAndPoll(
    task: InternalTask,
    myRunSeq: number,
    myController: AbortController
  ): Promise<UploadTaskSnapshot> {
    const snap = task.snapshot;
    const isStale = () => task.runSeq !== myRunSeq;
    if (isStale()) return cloneSnapshot(snap);
    if (!snap.fileId) {
      return this.finalizeFailure(task, "upload_failed", "8", "缺少服务端 fileId，无法发起分片合并。");
    }

    task.inFlightStates.clear();
    snap.status = "merging";
    snap.phase = "1";
    snap.inFlightChunks = 0;
    snap.speedBytesPerSec = 0;
    snap.etaSeconds = null;
    snap.uploadPercent = 100;
    this.setManualActivity(task, "merging", "全部 5 MiB 分片已传完，正在请求服务端合并…");
    this.emit(task);

    const mergeRes = await this.api.mergeUploadedChunks({
      fileId: snap.fileId,
      fileName: snap.fileName,
      identifier: snap.identifier,
      totalSize: snap.fileSize,
      templateId: snap.templateId,
      datasetId: snap.datasetId,
      sample: snap.sample,
      taskType: "dataset",
      directoryId: task.directoryId,
      signal: myController.signal
    });

    if (isStale()) return cloneSnapshot(snap);
    if (task.cancelRequested) return this.finalizeCancelled(task);
    if (task.pauseRequested) return this.finalizePaused(task);
    if (!mergeRes.ok) {
      return this.finalizeFailure(
        task,
        "upload_failed",
        mergeRes.code === "NETWORK_ERROR" || mergeRes.code === "REQUEST_TIMEOUT" ? "10" : "8",
        mergeRes.message || `分片合并失败（${mergeRes.code || "MERGE_FAILED"}）`
      );
    }

    snap.status = "polling";
    snap.phase = "1";
    this.setManualActivity(task, "polling", "服务端已接收合并（ACCEPTED），正在等待解析…");
    this.emit(task);
    await this.runPollingLoop(task, myRunSeq, myController);
    return cloneSnapshot(snap);
  }

  private applyRemoteEntry(
    task: InternalTask,
    entry: RemoteProgressEntry,
    allowTerminal: boolean
  ): void {
    const snap = task.snapshot;
    if (entry.historyRecordId) {
      snap.historyRecordId = entry.historyRecordId;
    }
    if (entry.failureReason) {
      snap.failureReason = entry.failureReason;
    }
    if (entry.uploadProgress !== null) {
      snap.uploadPercent = Math.max(snap.uploadPercent, entry.uploadProgress);
    }
    if (entry.resolveProgress !== null) {
      snap.parsePercent = entry.resolveProgress;
    } else if (entry.progress !== null && (entry.phase === "4" || entry.phase === "5")) {
      snap.parsePercent = entry.progress;
    }

    if (!entry.phase) return;
    snap.phase = entry.phase;

    if (entry.phase === "1") {
      snap.status = "merging";
      this.setManualActivity(task, "merging", "服务端正在合并分片…");
    } else if (entry.phase === "2" || entry.phase === "3" || entry.phase === "4") {
      snap.status = "polling";
      snap.uploadPercent = 100;
      const pctText = snap.parsePercent > 0 ? `（${snap.parsePercent}%）` : "";
      this.setManualActivity(task, "polling", `${phaseLabelFor(entry.phase)}${pctText}…`);
    } else if (entry.phase === "5" && allowTerminal) {
      snap.status = "completed";
      snap.uploadPercent = 100;
      snap.parsePercent = 100;
      snap.failureReason = null;
      snap.finishedAt = this.nowFn();
      this.setManualActivity(task, "idle", "解析完成");
    } else if (entry.phase === "6" && allowTerminal) {
      snap.status = "parse_failed";
      snap.uploadPercent = 100;
      snap.finishedAt = this.nowFn();
      if (!snap.failureReason) {
        snap.failureReason = "服务端解析失败，可点击「查看报错 & AI 诊断」定位具体原因。";
      }
      this.setManualActivity(task, "idle", "服务端解析失败");
    } else if (entry.phase === "7" && allowTerminal) {
      snap.status = "cancelled";
      snap.finishedAt = this.nowFn();
      this.setManualActivity(task, "idle", "上传已取消");
    } else if (entry.phase === "8" && allowTerminal) {
      snap.status = "upload_failed";
      snap.finishedAt = this.nowFn();
      if (!snap.failureReason) {
        snap.failureReason = "服务端上传或合并失败。";
      }
      this.setManualActivity(task, "idle", "上传或合并失败");
    } else if (entry.phase === "9") {
      snap.status = "paused";
      this.setManualActivity(task, "idle", "已暂停上传");
    } else if (entry.phase === "10") {
      snap.status = "upload_failed";
      if (!snap.failureReason) {
        snap.failureReason = "上传中断，支持断点续传。";
      }
      this.setManualActivity(task, "idle", "上传中断");
    }
  }

  private async runPollingLoop(
    task: InternalTask,
    myRunSeq: number,
    myController: AbortController
  ): Promise<void> {
    const snap = task.snapshot;
    const fileId = snap.fileId;
    if (!fileId) return;

    for (let attempt = 0; attempt < this.maxPollAttempts; attempt++) {
      if (task.runSeq !== myRunSeq || task.cancelRequested || myController.signal.aborted) return;

      let entry: RemoteProgressEntry | null = null;
      const poll = await this.api.pollUploadProgress([fileId], myController.signal);
      if (task.runSeq !== myRunSeq || task.cancelRequested || myController.signal.aborted) return;
      if (!poll.ok && (poll.code === "TOKEN_EXPIRED" || poll.code === "AUTH_REQUIRED")) {
        this.finalizeFailure(
          task,
          "upload_failed",
          "10",
          "平台登录已过期，请刷新页面重新登录后查看或继续任务。"
        );
        return;
      }
      if (poll.ok && poll.items[fileId]) {
        entry = poll.items[fileId];
      } else {
        const single = await this.api.querySingleUploadProgress(fileId, myController.signal);
        if (task.runSeq !== myRunSeq || task.cancelRequested || myController.signal.aborted) return;
        if (!single.ok && (single.code === "TOKEN_EXPIRED" || single.code === "AUTH_REQUIRED")) {
          this.finalizeFailure(
            task,
            "upload_failed",
            "10",
            "平台登录已过期，请刷新页面重新登录后查看或继续任务。"
          );
          return;
        }
        if (single.ok && single.entry) {
          entry = single.entry;
        }
      }

      if (entry && (entry.phase === "4" || entry.phase === "3") && entry.resolveProgress === null) {
        const parseQ = await this.api.querySingleParseProgress(fileId, myController.signal);
        if (task.runSeq !== myRunSeq || task.cancelRequested || myController.signal.aborted) return;
        if (!parseQ.ok && (parseQ.code === "TOKEN_EXPIRED" || parseQ.code === "AUTH_REQUIRED")) {
          this.finalizeFailure(
            task,
            "upload_failed",
            "10",
            "平台登录已过期，请刷新页面重新登录后查看解析状态。"
          );
          return;
        }
        if (parseQ.ok && parseQ.entry) {
          entry = {
            ...entry,
            resolveProgress: parseQ.entry.resolveProgress ?? parseQ.entry.progress ?? entry.resolveProgress,
            historyRecordId: entry.historyRecordId || parseQ.entry.historyRecordId,
            failureReason: entry.failureReason || parseQ.entry.failureReason
          };
        }
      }

      if (entry) {
        if (task.runSeq !== myRunSeq) return;
        this.applyRemoteEntry(task, entry, true);
        this.emit(task);
        if (
          UPLOAD_TERMINAL_PHASES.has(snap.phase) ||
          snap.phase === "9" ||
          snap.phase === "10"
        ) {
          return;
        }
      }

      await sleepAbortable(this.pollIntervalMs, myController.signal);
    }

    // Exhausted maxPollAttempts without reaching terminal phase: stop spinning UI cleanly
    if (
      task.runSeq === myRunSeq &&
      !task.cancelRequested &&
      !task.pauseRequested &&
      !myController.signal.aborted &&
      !UPLOAD_TERMINAL_PHASES.has(snap.phase)
    ) {
      this.finalizeFailure(
        task,
        "parse_failed",
        "10",
        "后台解析耗时较长，已停止自动轮询；请前往平台「上传下载记录」查看最新状态，或点击「查看报错 & AI 诊断」。"
      );
    }
  }

  private finalizePaused(task: InternalTask): UploadTaskSnapshot {
    this.pauseActiveClock(task);
    task.inFlightStates.clear();
    task.snapshot.status = "paused";
    task.snapshot.phase = "9";
    task.snapshot.inFlightChunks = 0;
    task.snapshot.speedBytesPerSec = 0;
    task.snapshot.etaSeconds = null;
    this.setManualActivity(task, "idle", "已暂停上传，可随时断点续传");
    this.emit(task);
    return cloneSnapshot(task.snapshot);
  }

  private finalizeCancelled(task: InternalTask): UploadTaskSnapshot {
    this.pauseActiveClock(task);
    task.inFlightStates.clear();
    task.snapshot.status = "cancelled";
    task.snapshot.phase = "7";
    task.snapshot.inFlightChunks = 0;
    task.snapshot.speedBytesPerSec = 0;
    task.snapshot.etaSeconds = null;
    task.snapshot.finishedAt = task.snapshot.finishedAt ?? this.nowFn();
    this.setManualActivity(task, "idle", "上传已取消");
    this.emit(task);
    return cloneSnapshot(task.snapshot);
  }

  private finalizeFailure(
    task: InternalTask,
    status: UploadTaskStatus,
    phase: string,
    reason: string
  ): UploadTaskSnapshot {
    this.pauseActiveClock(task);
    task.inFlightStates.clear();
    task.snapshot.status = status;
    task.snapshot.phase = phase;
    task.snapshot.inFlightChunks = 0;
    task.snapshot.speedBytesPerSec = 0;
    task.snapshot.etaSeconds = null;
    task.snapshot.failureReason = reason;
    if (UPLOAD_TERMINAL_PHASES.has(phase)) {
      task.snapshot.finishedAt = this.nowFn();
    }
    this.setManualActivity(task, "idle", phase === "10" ? "上传中断，支持断点续传" : "上传失败");
    this.emit(task);
    return cloneSnapshot(task.snapshot);
  }
}
