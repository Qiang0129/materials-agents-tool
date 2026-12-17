import {
  MATCH_THRESHOLDS,
  TARGET_ORIGIN,
  TARGET_PATH,
  UPLOAD_PHASE_LABELS,
  type AgentActionCard,
  type BatchMatchItemResult,
  type BatchUploadQueueItem,
  type BatchUploadQueueSnapshot,
  type DatasetCandidate,
  type DatasetExportCardData,
  type DatasetMatchTier,
  type DatasetNextStepCardData,
  type DownloadArtifactMeta,
  type DraftRecoveryAction,
  type DraftRecoveryCardData,
  type PlatformActionCardData,
  type PlatformNavCandidate,
  type TemplateAutoSavePreview,
  type TemplateNextStepCardData,
  type UploadTaskSnapshot,
  type UserClarificationCardData,
  type ValidationIssue
} from "../../shared/constants.js";
import { summarizeClarificationAnswer } from "../../shared/clarification.js";
import {
  describeCanvasOperation,
  getCanvasOpAccent,
  getCanvasOpActionLabel,
  type CanvasEditBatchCardData
} from "../../shared/canvas-ops.js";
import {
  buildDatasetCompletedPaths,
  DATASET_VISIBILITY_META,
  normalizeDatasetDraftIR,
  type DatasetDesignDraftIR,
  type DatasetTemplateOption,
  type DatasetVisibilityCode
} from "../../shared/dataset-builder.js";
import { isSamePlatformLocation, MAX_NAV_CANDIDATES, validatePlatformNavUrl } from "../../shared/platform-routes.js";
import {
  buildTemplateCompletedPaths,
  compileTemplateDesignIR,
  TEMPLATE_WIDGET_LABELS,
  type TemplateDesignDraftIR,
  type TemplateDesignFieldIR
} from "../../shared/template-builder.js";
import type { InlineChoiceSpec } from "./confirm-dock.js";
import { createIcon, type IconName } from "./icons.js";

export interface CardCallbacks {
  confirmAction: (spec: InlineChoiceSpec<boolean>) => Promise<boolean>;
  onSelectDataset: (
    candidate: DatasetCandidate,
    options?: {
      sampleMode?: "0" | "1";
      fileIdLocal?: string;
      buttonEl?: HTMLButtonElement;
      restoreButton?: () => void;
    }
  ) => void;
  onChangeSampleMode: (sampleMode: "0" | "1") => void;
  onConfirmSwitchBatch: (
    sampleMode: "0" | "1",
    options?: {
      buttonEl?: HTMLButtonElement;
      restoreButton?: () => void;
    }
  ) => void;
  onSkipPageLinkToConfirm?: (
    candidate: DatasetCandidate,
    sampleMode: "0" | "1",
    buttonEl: HTMLButtonElement
  ) => void;
  onContinueNextUpload?: () => void;
  onConfirmUpload: (cardData?: Record<string, unknown>, buttonEl?: HTMLButtonElement) => void;
  onPauseUpload?: (snapshot: UploadTaskSnapshot) => void;
  onResumeUpload?: (snapshot: UploadTaskSnapshot) => void;
  onCancelUpload?: (snapshot: UploadTaskSnapshot) => void;
  onDiagnoseUpload?: (
    snapshot: UploadTaskSnapshot,
    options?: {
      buttonEl?: HTMLButtonElement;
      restoreButton?: () => void;
    }
  ) => void;
  hasLocalFile?: (fileIdLocal: string) => boolean;
  onDownloadTemplate?: (
    params: { format: "xlsx" | "json"; templateId: string; datasetId?: string | null; templateName?: string },
    buttonEl: HTMLButtonElement
  ) => void;
  onRequestTransformFile?: (params: { fileIdLocal?: string | null; templateId?: string | null; datasetId?: string | null }) => void;
  onExportDraftJson?: (
    cardData: Record<string, unknown>,
    statusEl?: HTMLElement,
    buttonEl?: HTMLButtonElement
  ) => void;
  onExportDraftZip?: (
    cardData: Record<string, unknown>,
    buttonEl: HTMLButtonElement,
    statusEl?: HTMLElement
  ) => void;
  onStageDraftForUpload?: (
    cardData: Record<string, unknown>,
    buttonEl: HTMLButtonElement,
    statusEl?: HTMLElement
  ) => void;
  onSaveAutoTempDraft?: (
    cardData: Record<string, unknown>,
    statusEl: HTMLElement,
    buttonEl: HTMLButtonElement
  ) => void;
  onSaveManualFormDraft?: (
    cardData: Record<string, unknown>,
    sampleMode: "0" | "1",
    statusEl: HTMLElement,
    buttonEl: HTMLButtonElement
  ) => void;
  onSubmitOnlineForm?: (
    cardData: Record<string, unknown>,
    sampleMode: "0" | "1",
    statusEl: HTMLElement,
    buttonEl: HTMLButtonElement
  ) => void;
  onUploadFormAttachment?: (
    cardData: Record<string, unknown>,
    statusEl: HTMLElement,
    buttonEl: HTMLButtonElement
  ) => void;
  onDownloadCachedArtifact?: (
    artifact: DownloadArtifactMeta,
    statusEl: HTMLElement,
    buttonEl: HTMLButtonElement
  ) => void;
  onDiscardCurrentFile?: (buttonEl: HTMLButtonElement) => void;
  onRepickFile?: () => void;
  onStartBatchUpload?: (
    items: Array<{
      item: BatchMatchItemResult;
      candidate: DatasetCandidate;
      sampleMode: "0" | "1";
    }>,
    cardData: Record<string, unknown>,
    buttonEl: HTMLButtonElement
  ) => void;
  onPauseBatchQueue?: (batchId: string) => void;
  onResumeBatchQueue?: (batchId: string) => void;
  onCancelBatchQueue?: (batchId: string) => void;
  onBatchItemPause?: (batchId: string, queueItemId: string) => void;
  onBatchItemResume?: (batchId: string, queueItemId: string) => void;
  onBatchItemRetry?: (batchId: string, queueItemId: string) => void;
  onBatchItemCancel?: (batchId: string, queueItemId: string) => void;
  onBatchItemDiagnose?: (item: BatchUploadQueueItem) => void;
  onNavigatePlatform?: (
    candidate: PlatformNavCandidate,
    options: { openInNewTab: boolean; statusEl: HTMLElement; buttonEl: HTMLButtonElement }
  ) => void;
  onApplyTemplateDesign?: (
    ir: TemplateDesignDraftIR,
    statusEl: HTMLElement,
    buttonEl: HTMLButtonElement
  ) => void;
  onSavePlatformTemplate?: (
    ir: TemplateDesignDraftIR,
    controls: { statusEl: HTMLElement; buttonEl: HTMLButtonElement; cardEl: HTMLElement }
  ) => void;
  onUpdateTemplateDraftMeta?: (ir: TemplateDesignDraftIR) => void;
  onCopyTemplateDesignJson?: (
    jsonText: string,
    buttonEl: HTMLButtonElement,
    statusEl: HTMLElement
  ) => void;
  onDownloadTemplateDesignJson?: (
    jsonText: string,
    fileName: string,
    statusEl: HTMLElement
  ) => void;
  onDesignTemplateFromFile?: (fileIdLocal?: string | null) => void;
  onTemplateNextStepAction?: (
    action:
      | "design_from_meta"
      | "inject_saved_draft"
      | "upload_ref_for_template"
      | "refresh_editor_state"
      | "preview"
      | "save_draft"
      | "next_to_rules"
      | "submit_fragment"
      | "continue_refine"
      | "check_whole_rule"
      | "simulate_rule"
      | "back_to_editor"
      | "submit_template"
      | "goto_create_dataset"
      | "ai_design_dataset"
      | "goto_my_templates"
      | "design_another",
    stepData: TemplateNextStepCardData,
    controls: { statusEl: HTMLElement; buttonEl: HTMLButtonElement; cardEl: HTMLElement }
  ) => void;
  onUpdateDatasetDraftMeta?: (ir: DatasetDesignDraftIR) => void;
  onCreatePlatformDataset?: (
    ir: DatasetDesignDraftIR,
    controls: { statusEl: HTMLElement; buttonEl: HTMLButtonElement; cardEl: HTMLElement }
  ) => void;
  onDatasetNextStepAction?: (
    action:
      | "start_ai_design"
      | "upload_staged_file"
      | "transform_staged_file"
      | "goto_upload_data"
      | "goto_my_datasets"
      | "design_another_dataset",
    stepData: DatasetNextStepCardData,
    controls: { statusEl: HTMLElement; buttonEl: HTMLButtonElement; cardEl: HTMLElement }
  ) => void;
  onDraftRecoveryAction?: (
    action: DraftRecoveryAction,
    recoveryData: DraftRecoveryCardData,
    controls: { statusEl: HTMLElement; buttonEl: HTMLButtonElement; cardEl: HTMLElement }
  ) => void;
  onExecutePlatformAction?: (
    action: PlatformActionCardData,
    controls: { statusEl: HTMLElement; buttonEl: HTMLButtonElement; cardEl: HTMLElement }
  ) => void;
  onUploadPrepublishFile?: (
    file: File,
    action: PlatformActionCardData,
    controls: { statusEl: HTMLElement; buttonEl: HTMLButtonElement; cardEl: HTMLElement }
  ) => void;
  onDatasetExportAction?: (
    op: "start" | "refresh_parts" | "pause" | "resume" | "cancel" | "download_part",
    exportData: DatasetExportCardData,
    controls: { statusEl: HTMLElement; buttonEl: HTMLButtonElement; cardEl: HTMLElement; partNo?: number; fileName?: string }
  ) => void;
  onRetryCanvasEditBatch?: (
    batch: CanvasEditBatchCardData,
    controls: { cardEl: HTMLElement }
  ) => void;
  onCanvasQuickAction?: (
    action: "save_draft" | "next_to_rules" | "submit_fragment" | "preview",
    controls: { statusEl: HTMLElement; buttonEl: HTMLButtonElement; cardEl: HTMLElement }
  ) => void;
  onOpenClarificationDock?: (
    clarifyData: UserClarificationCardData,
    controls: { cardEl: HTMLElement }
  ) => void;
}

function formatBytesShort(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${Math.round(bytes)} B`;
}

function formatSpeed(bps: number): string {
  if (!Number.isFinite(bps) || bps <= 0) return "—";
  return `${formatBytesShort(bps)}/s`;
}

function formatEta(seconds: number | null): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds <= 0) return "—";
  if (seconds < 60) return `${Math.ceil(seconds)} 秒`;
  const m = Math.floor(seconds / 60);
  const s = Math.ceil(seconds % 60);
  if (m < 60) return `${m} 分 ${s} 秒`;
  return `${Math.floor(m / 60)} 时 ${m % 60} 分`;
}

export function formatElapsedShort(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  if (m < 60) return `${m}m ${s}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

function formatDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "—";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  return formatElapsedShort(ms);
}

/**
 * Lightweight 1-second timer tick: updates only `.upload-live-elapsed` text nodes in place
 * with zero DOM rebuild or layout flicker. Returns true if at least one active timer exists.
 */
export function refreshUploadCardElapsedTimers(root: ParentNode): boolean {
  const nodes = root.querySelectorAll<HTMLElement>(".upload-live-elapsed[data-live-since]");
  if (nodes.length === 0) return false;
  const now = Date.now();
  for (const el of nodes) {
    const since = Number(el.dataset.liveSince || 0);
    if (!Number.isFinite(since) || since <= 0) continue;
    el.textContent = `已等待 ${formatElapsedShort(now - since)}`;
  }
  return true;
}

function createKvGrid(pairs: Array<[string, string]>): HTMLElement {
  const grid = document.createElement("div");
  grid.className = "kv-grid";
  for (const [k, v] of pairs) {
    const kEl = document.createElement("div");
    kEl.className = "kv-k";
    kEl.textContent = k;
    const vEl = document.createElement("div");
    vEl.className = "kv-v";
    vEl.textContent = v;
    grid.append(kEl, vEl);
  }
  return grid;
}

function appendIssues(parent: HTMLElement, issues: ValidationIssue[]): void {
  if (!issues.length) return;
  const ul = document.createElement("ul");
  ul.className = "issue-list";
  for (const issue of issues) {
    const li = document.createElement("li");
    li.className = `issue-item ${issue.severity}`;
    const icoName: IconName =
      issue.severity === "blocking"
        ? "x-circle"
        : issue.severity === "warning"
          ? "alert-triangle"
          : "check-circle";
    const text = document.createElement("span");
    text.textContent = issue.message;
    li.append(createIcon(icoName, 14), text);
    ul.appendChild(li);
  }
  parent.appendChild(ul);
}

function buildCardTitle(iconName: IconName, text: string, trailingBadge?: HTMLElement): HTMLElement {
  const h4 = document.createElement("h4");
  h4.className = "card-title";
  const left = document.createElement("span");
  left.className = "card-title-left";
  left.append(createIcon(iconName, 14, "svg-ico card-title-ico"), document.createTextNode(text));
  h4.appendChild(left);
  if (trailingBadge) h4.appendChild(trailingBadge);
  return h4;
}

function resolveStepStates(snap: UploadTaskSnapshot): Array<"pending" | "active" | "done" | "paused" | "err"> {
  // 5 steps: 0=预检, 1=上传, 2=合并, 3=解析, 4=完成
  if (snap.status === "completed" || snap.phase === "5") {
    return ["done", "done", "done", "done", "done"];
  }
  if (snap.status === "parse_failed" || snap.phase === "6") {
    return ["done", "done", "done", "err", "pending"];
  }
  if (snap.status === "cancelled" || snap.phase === "7") {
    return snap.uploadedChunks > 0
      ? ["done", "err", "pending", "pending", "pending"]
      : ["err", "pending", "pending", "pending", "pending"];
  }
  if (snap.status === "upload_failed" || snap.phase === "8" || snap.phase === "10") {
    if (snap.uploadPercent >= 100 && snap.phase === "8") {
      return ["done", "done", "err", "pending", "pending"];
    }
    return snap.fileId
      ? ["done", "err", "pending", "pending", "pending"]
      : ["err", "pending", "pending", "pending", "pending"];
  }
  if (snap.status === "paused" || snap.phase === "9") {
    return ["done", "paused", "pending", "pending", "pending"];
  }
  if (snap.status === "prechecking") {
    return ["active", "pending", "pending", "pending", "pending"];
  }
  if (snap.status === "uploading") {
    return ["done", "active", "pending", "pending", "pending"];
  }
  if (snap.status === "merging" || snap.phase === "1") {
    return ["done", "done", "active", "pending", "pending"];
  }
  // phase 2 / 3 / 4
  return ["done", "done", "done", "active", "pending"];
}

/**
 * Populates or smoothly updates a live `upload_progress` card DOM element in place.
 */
export function populateUploadProgressCard(
  wrap: HTMLElement,
  snap: UploadTaskSnapshot,
  callbacks: CardCallbacks
): void {
  const prevDiagOpen = Boolean(
    (wrap.querySelector("details.upload-diag-box") as HTMLDetailsElement | null)?.open
  );
  wrap.dataset.uploadTaskId = snap.taskId;
  wrap.replaceChildren();

  const phaseText = snap.phaseLabel || UPLOAD_PHASE_LABELS[snap.phase] || `阶段 ${snap.phase}`;
  const pillTone =
    snap.status === "completed"
      ? "green"
      : snap.status === "parse_failed" || snap.status === "upload_failed"
        ? "red"
        : snap.status === "paused" || snap.status === "cancelled"
          ? "amber"
          : "blue";

  const statusBadge = document.createElement("span");
  statusBadge.className = `pill ${pillTone}`;
  statusBadge.textContent = `${phaseText} (phase ${snap.phase})`;

  const headerIcon: IconName =
    snap.status === "completed"
      ? "check-circle"
      : snap.status === "parse_failed" || snap.status === "upload_failed"
        ? "x-circle"
        : snap.status === "paused"
          ? "pause"
          : "upload-cloud";

  wrap.appendChild(buildCardTitle(headerIcon, "官方分片上传与解析进度", statusBadge));

  const fileLine = document.createElement("div");
  fileLine.className = "upload-file-line";
  const fn = document.createElement("span");
  fn.className = "upload-file-name";
  fn.textContent = snap.fileName;
  fn.title = snap.fileName;
  const fSize = document.createElement("span");
  fSize.style.flexShrink = "0";
  fSize.textContent = formatBytesShort(snap.fileSize);
  fileLine.append(fn, fSize);
  wrap.appendChild(fileLine);

  const targetLine = document.createElement("div");
  targetLine.className = "upload-file-target";
  targetLine.textContent = `目标：${snap.datasetName}（${snap.sample === "1" ? "样例数据" : "内容数据"}）`;
  targetLine.title = `${snap.datasetName} (${snap.datasetId}) · 模板 ${snap.templateName} (${snap.templateId})`;
  wrap.appendChild(targetLine);

  // 5-stage stepper: 预检 -> 分片 -> 合并 -> 解析 -> 完成
  const stepNames = ["预检", "分片上传", "合并", "服务端解析", "完成"];
  const stepStates = resolveStepStates(snap);
  const stepper = document.createElement("div");
  stepper.className = "phase-stepper";
  stepNames.forEach((label, idx) => {
    const node = document.createElement("div");
    node.className = `step-node ${stepStates[idx]}`;
    const bar = document.createElement("div");
    bar.className = "step-bar";
    const txt = document.createElement("span");
    txt.textContent = label;
    node.append(bar, txt);
    stepper.appendChild(node);
  });
  wrap.appendChild(stepper);

  // Compute primary progress display
  const isParseStage =
    snap.status === "polling" && (snap.phase === "2" || snap.phase === "3" || snap.phase === "4");
  const isMerging = snap.status === "merging" || snap.phase === "1";
  const isIndeterminate =
    snap.status === "prechecking" ||
    isMerging ||
    (isParseStage && snap.parsePercent <= 0);

  const displayPct =
    snap.status === "completed"
      ? 100
      : isParseStage && snap.parsePercent > 0
        ? Math.round(snap.parsePercent * 10) / 10
        : isMerging || isParseStage
          ? 100
          : Math.round(snap.uploadPercent * 10) / 10;

  const pHead = document.createElement("div");
  pHead.className = "progress-head";
  const pctEl = document.createElement("span");
  pctEl.className = "progress-pct";
  pctEl.textContent =
    snap.status === "prechecking"
      ? "预检中…"
      : isMerging
        ? "合并中…"
        : isParseStage && snap.parsePercent <= 0
          ? phaseText
          : `${displayPct}%`;

  const subEl = document.createElement("span");
  subEl.className = "progress-sub";
  if (snap.status === "completed") {
    subEl.textContent = "已入库解析完成";
  } else if (snap.status === "uploading") {
    subEl.textContent = `${formatBytesShort(snap.uploadedBytes)} / ${formatBytesShort(snap.fileSize)}`;
  } else if (isParseStage) {
    subEl.textContent = snap.parsePercent > 0 ? `服务端解析进度 ${snap.parsePercent}%` : "分片已传完，等待平台解析…";
  } else if (isMerging) {
    subEl.textContent = "服务端正在合并分片（已 ACCEPTED）";
  } else if (snap.status === "paused") {
    subEl.textContent = `已暂停 · 已传 ${snap.uploadedChunks}/${snap.totalChunks} 片`;
  } else if (snap.status === "cancelled") {
    subEl.textContent = "任务已取消";
  } else if (snap.status === "parse_failed") {
    subEl.textContent = "分片已上传，但服务端解析失败";
  } else if (snap.status === "upload_failed") {
    subEl.textContent = `中断于 ${snap.uploadedChunks}/${snap.totalChunks} 片`;
  }
  pHead.append(pctEl, subEl);
  wrap.appendChild(pHead);

  const track = document.createElement("div");
  track.className = "progress-track";
  const fill = document.createElement("div");
  const fillTone =
    snap.status === "completed"
      ? "ok"
      : snap.status === "parse_failed" || snap.status === "upload_failed"
        ? "err"
        : snap.status === "paused" || snap.status === "cancelled"
          ? "warn"
          : "";
  fill.className = `progress-fill ${fillTone} ${isIndeterminate ? "indeterminate" : ""}`.trim();
  fill.style.width = `${snap.status === "prechecking" ? 18 : Math.max(0, Math.min(100, displayPct))}%`;
  track.appendChild(fill);
  wrap.appendChild(track);

  const diag = snap.diagnostics;
  const isLiveStatus =
    snap.status === "prechecking" ||
    snap.status === "uploading" ||
    snap.status === "merging" ||
    snap.status === "polling";
  if (isLiveStatus) {
    const liveRow = document.createElement("div");
    liveRow.className = "upload-live-row";

    const left = document.createElement("span");
    left.className = "upload-live-left";
    const dot = document.createElement("span");
    const dotTone =
      diag?.activeStage === "retrying" || diag?.activeStage === "reconnecting" ? "warn" : "active";
    dot.className = `upload-live-dot ${dotTone}`;
    const labelEl = document.createElement("span");
    labelEl.className = "upload-live-text";
    const fallbackLabel =
      snap.status === "prechecking"
        ? "正在执行上传预检…"
        : snap.status === "merging"
          ? "正在请求服务端合并分片…"
          : snap.status === "polling"
            ? "等待服务端解析中…"
            : snap.fileId
              ? "正在传输分片…"
              : "正在上传第 1 片（首片注册）…";
    labelEl.textContent = diag?.activityLabel || fallbackLabel;
    labelEl.title = labelEl.textContent;
    left.append(dot, labelEl);

    const right = document.createElement("span");
    right.className = "upload-live-meta";
    const since = diag?.activitySince || snap.updatedAt || snap.startedAt;
    const elapsedEl = document.createElement("span");
    elapsedEl.className = "upload-live-elapsed";
    elapsedEl.dataset.liveSince = String(since);
    elapsedEl.textContent = `已等待 ${formatElapsedShort(Date.now() - since)}`;
    right.appendChild(elapsedEl);

    if (diag && snap.status === "uploading") {
      const metaParts: string[] = [`目标并发 ${diag.targetConcurrency}`];
      if (diag.retryCount > 0) metaParts.push(`重试 ${diag.retryCount}`);
      const metaTag = document.createElement("span");
      metaTag.textContent = ` · ${metaParts.join(" · ")}`;
      right.appendChild(metaTag);
    }

    liveRow.append(left, right);
    wrap.appendChild(liveRow);
  }

  // Metrics strip (chunks/concurrency, speed, ETA)
  const metrics = document.createElement("div");
  metrics.className = "upload-metrics";
  const mItems: Array<{ k: string; v: string; title?: string }> = [
    {
      k: "分片进度",
      v: `${snap.uploadedChunks} / ${snap.totalChunks}${snap.inFlightChunks > 0 ? ` (并发 ${snap.inFlightChunks})` : ""}`,
      title: diag
        ? `自适应并发目标 ${diag.targetConcurrency}（范围 ${diag.minConcurrency}~${diag.maxConcurrency}）`
        : undefined
    },
    {
      k: "传输速率",
      v:
        snap.status === "uploading"
          ? formatSpeed(snap.speedBytesPerSec)
          : snap.status === "completed" && diag && diag.avgSpeedBytesPerSec > 0
            ? `均 ${formatSpeed(diag.avgSpeedBytesPerSec)}`
            : "—",
      title: diag
        ? `最近窗口：${formatSpeed(diag.recentSpeedBytesPerSec)} · 累计均值：${formatSpeed(diag.avgSpeedBytesPerSec)}`
        : undefined
    },
    {
      k: "预计剩余",
      v:
        snap.status === "uploading"
          ? formatEta(snap.etaSeconds)
          : snap.status === "completed"
            ? "已完成"
            : "—"
    }
  ];
  for (const item of mItems) {
    const box = document.createElement("div");
    box.className = "metric-box";
    if (item.title) box.title = item.title;
    const kEl = document.createElement("span");
    kEl.className = "metric-k";
    kEl.textContent = item.k;
    const vEl = document.createElement("span");
    vEl.className = "metric-v";
    vEl.textContent = item.v;
    box.append(kEl, vEl);
    metrics.appendChild(box);
  }
  wrap.appendChild(metrics);

  if (snap.fileId) {
    const idRow = document.createElement("div");
    idRow.className = "upload-fileid-row";
    const idSpan = document.createElement("span");
    idSpan.textContent = `fileId: ${snap.fileId}`;
    const md5Span = document.createElement("span");
    md5Span.textContent = `md5: ${snap.identifier.slice(0, 10)}…`;
    md5Span.title = snap.identifier;
    idRow.append(idSpan, md5Span);
    wrap.appendChild(idRow);
  }

  // Default-collapsed transfer diagnostics panel (preserves open state across updates)
  if (diag) {
    const diagBox = document.createElement("details");
    diagBox.className = "upload-diag-box";
    diagBox.open = prevDiagOpen;

    const summary = document.createElement("summary");
    summary.className = "upload-diag-summary";
    const sumLeft = document.createElement("span");
    sumLeft.className = "upload-diag-summary-left";
    sumLeft.append(
      createIcon("chevron-right", 12, "svg-ico upload-diag-chev"),
      document.createTextNode("传输诊断详情")
    );
    const sumRight = document.createElement("span");
    sumRight.className = "upload-diag-summary-meta";
    const warnParts: string[] = [];
    if (diag.retryCount > 0) warnParts.push(`重试 ${diag.retryCount}`);
    if (diag.reconnectCount > 0) warnParts.push(`重连 ${diag.reconnectCount}`);
    sumRight.textContent = [
      `并发 ${diag.targetConcurrency}/${diag.maxConcurrency}`,
      `超时 ${Math.round(diag.currentTimeoutMs / 1000)}s`,
      ...warnParts
    ].join(" · ");
    summary.append(sumLeft, sumRight);
    diagBox.appendChild(summary);

    const body = document.createElement("div");
    body.className = "upload-diag-body";

    const kv = document.createElement("div");
    kv.className = "upload-diag-kv";
    const kvPairs: Array<[string, string]> = [
      ["最近窗口速率", formatSpeed(diag.recentSpeedBytesPerSec)],
      ["累计平均速率", formatSpeed(diag.avgSpeedBytesPerSec)],
      ["自适应并发", `${diag.targetConcurrency}（自动 ${diag.minConcurrency}~${diag.maxConcurrency}）`],
      ["动态分片超时", `${Math.round(diag.currentTimeoutMs / 1000)} 秒`],
      ["重试 / 超时 / 重连", `${diag.retryCount} / ${diag.timeoutCount} / ${diag.reconnectCount}`],
      ["预取命中 / 规格", `${diag.prefetchHits} 次 · ${formatBytesShort(snap.chunkSize)}`]
    ];
    for (const [k, v] of kvPairs) {
      const cell = document.createElement("div");
      cell.className = "upload-diag-cell";
      const ck = document.createElement("span");
      ck.className = "upload-diag-k";
      ck.textContent = k;
      const cv = document.createElement("span");
      cv.className = "upload-diag-v";
      cv.textContent = v;
      cell.append(ck, cv);
      kv.appendChild(cell);
    }
    body.appendChild(kv);

    if (diag.lastAdjustReason) {
      const reasonEl = document.createElement("div");
      reasonEl.className = "upload-diag-note";
      reasonEl.textContent = `调度记录：${diag.lastAdjustReason}`;
      body.appendChild(reasonEl);
    }

    if (diag.recentChunks.length > 0) {
      const tableWrap = document.createElement("div");
      tableWrap.className = "upload-diag-table-wrap";
      const table = document.createElement("table");
      table.className = "upload-diag-table";
      const thead = document.createElement("thead");
      const headRow = document.createElement("tr");
      for (const col of ["分片", "本地 IPC", "网络 HTTP", "单片速率", "状态"]) {
        const th = document.createElement("th");
        th.textContent = col;
        headRow.appendChild(th);
      }
      thead.appendChild(headRow);
      table.appendChild(thead);

      const tbody = document.createElement("tbody");
      const rows = [...diag.recentChunks].reverse();
      for (const c of rows) {
        const tr = document.createElement("tr");
        const tdNum = document.createElement("td");
        tdNum.textContent = `#${c.chunkNumber}${c.prefetched ? " · 预读" : ""}`;
        const tdIpc = document.createElement("td");
        tdIpc.textContent = formatDurationMs(c.ipcMs);
        const tdHttp = document.createElement("td");
        tdHttp.textContent = c.httpMs > 0 ? formatDurationMs(c.httpMs) : "—";
        const tdSpd = document.createElement("td");
        tdSpd.textContent = c.status === "ok" ? formatSpeed(c.speedBytesPerSec) : "—";
        const tdSt = document.createElement("td");
        tdSt.className = `diag-st ${c.status}`;
        tdSt.textContent =
          c.status === "ok"
            ? c.attempt > 1
              ? `成功(第${c.attempt}次)`
              : "成功"
            : c.status === "retry"
              ? `重试(${c.errorCode || "ERR"})`
              : `失败(${c.errorCode || "ERR"})`;
        tr.append(tdNum, tdIpc, tdHttp, tdSpd, tdSt);
        tbody.appendChild(tr);
      }
      table.appendChild(tbody);
      tableWrap.appendChild(table);
      body.appendChild(tableWrap);
    } else {
      const hint = document.createElement("div");
      hint.className = "upload-diag-note";
      hint.textContent = "首片完成后将显示逐片本地 IPC 与网络 HTTP 耗时拆分，便于定位瓶颈。";
      body.appendChild(hint);
    }

    diagBox.appendChild(body);
    wrap.appendChild(diagBox);
  }

  if (snap.failureReason) {
    appendIssues(wrap, [
      {
        code: "UPLOAD_ERROR_REASON",
        severity: "blocking",
        message: snap.failureReason
      }
    ]);
  } else if (snap.status === "completed") {
    appendIssues(wrap, [
      {
        code: "UPLOAD_COMPLETED",
        severity: "info",
        message: "分片上传、合并与服务端解析已全部完成（phase=5），可在平台「上传下载记录」中查看。"
      }
    ]);
  }

  // Action buttons
  const actions = document.createElement("div");
  actions.className = "card-actions";

  if (snap.canPause && callbacks.onPauseUpload) {
    const pauseBtn = document.createElement("button");
    pauseBtn.type = "button";
    pauseBtn.className = "btn";
    pauseBtn.append(createIcon("pause", 13), document.createTextNode("暂停上传"));
    pauseBtn.addEventListener("click", () => {
      pauseBtn.disabled = true;
      callbacks.onPauseUpload?.(snap);
    });
    actions.appendChild(pauseBtn);
  }

  if (snap.canResume && callbacks.onResumeUpload) {
    const localReady = callbacks.hasLocalFile ? callbacks.hasLocalFile(snap.fileIdLocal) : true;
    const resumeBtn = document.createElement("button");
    resumeBtn.type = "button";
    resumeBtn.className = "btn primary";
    resumeBtn.append(
      createIcon(localReady ? "play" : "folder-open", 13),
      document.createTextNode(localReady ? "继续上传（断点续传）" : "重选原文件并续传")
    );
    resumeBtn.addEventListener("click", () => {
      callbacks.onResumeUpload?.(snap);
    });
    actions.appendChild(resumeBtn);
  }

  if (snap.canCancel && callbacks.onCancelUpload) {
    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "btn danger";
    cancelBtn.append(createIcon("x-circle", 13), document.createTextNode("取消上传"));
    cancelBtn.addEventListener("click", () => {
      cancelBtn.disabled = true;
      callbacks.onCancelUpload?.(snap);
    });
    actions.appendChild(cancelBtn);
  }

  if (snap.canDiagnose && callbacks.onDiagnoseUpload) {
    const diagBtn = document.createElement("button");
    diagBtn.type = "button";
    diagBtn.className = "btn primary";
    diagBtn.append(createIcon("activity", 13), document.createTextNode("查看报错 & AI 诊断"));
    diagBtn.addEventListener("click", () => {
      if (diagBtn.disabled) return;
      const prevNodes = [...diagBtn.childNodes].map((n) => n.cloneNode(true));
      const restoreButton = () => {
        diagBtn.disabled = false;
        diagBtn.replaceChildren(...prevNodes.map((n) => n.cloneNode(true)));
      };
      diagBtn.disabled = true;
      diagBtn.textContent = "正在拉取日志并诊断…";
      callbacks.onDiagnoseUpload?.(snap, { buttonEl: diagBtn, restoreButton });
    });
    actions.appendChild(diagBtn);
  }

  if (snap.status === "completed") {
    if (callbacks.onContinueNextUpload) {
      const nextBtn = document.createElement("button");
      nextBtn.type = "button";
      nextBtn.className = "btn primary";
      nextBtn.append(createIcon("upload-cloud", 13), document.createTextNode("继续上传下一份"));
      nextBtn.addEventListener("click", () => {
        callbacks.onContinueNextUpload?.();
      });
      actions.appendChild(nextBtn);
    }

    const reviewLink = document.createElement("a");
    reviewLink.className = "btn-link-inline";
    reviewLink.href = `${TARGET_ORIGIN}${TARGET_PATH}/user-info/data-set/datalist`;
    reviewLink.target = "_blank";
    reviewLink.rel = "noopener noreferrer";
    reviewLink.append(document.createTextNode("去提交审核"), createIcon("external-link", 12));
    actions.appendChild(reviewLink);
  }

  if (snap.fileId && (snap.status === "completed" || snap.status === "polling" || snap.status === "parse_failed")) {
    const link = document.createElement("a");
    link.className = "btn-link-inline";
    link.href = `${TARGET_ORIGIN}${TARGET_PATH}/user-info/upload-file-list`;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.append(document.createTextNode("上传下载记录"), createIcon("external-link", 12));
    actions.appendChild(link);
  }

  if (actions.childNodes.length > 0) {
    wrap.appendChild(actions);
  }
}

function computeBatchItemProgressPercent(item: BatchUploadQueueItem): number {
  if (item.state === "completed") return 100;
  if (item.state === "cancelled" || item.state === "queued") return 0;
  const snap = item.snapshot;
  if (!snap) return 0;
  if (item.state === "polling") {
    const p = Number.isFinite(snap.parsePercent) ? Math.max(0, Math.min(100, snap.parsePercent)) : 0;
    return Math.round(80 + p * 0.2);
  }
  if (item.state === "running" || item.state === "paused") {
    if (snap.status === "merging") return 80;
    const u = Number.isFinite(snap.uploadPercent) ? Math.max(0, Math.min(100, snap.uploadPercent)) : 0;
    return Math.round(u * 0.8);
  }
  // failed: show last reached progress gently
  if (snap.phase === "6") return 85;
  return Math.round(Math.max(0, Math.min(100, snap.uploadPercent || 0)) * 0.8);
}

/**
 * Populates/updates a unified `batch_upload_progress` card in place (flicker-free).
 */
export function populateBatchUploadProgressCard(
  wrap: HTMLElement,
  queue: BatchUploadQueueSnapshot,
  callbacks: CardCallbacks
): void {
  wrap.replaceChildren();
  wrap.className = "card upload-card batch-upload-card";
  wrap.dataset.batchUploadId = queue.batchId;

  const items = Array.isArray(queue.items) ? queue.items : [];
  let cntDone = 0;
  let cntPolling = 0;
  let cntRunning = 0;
  let cntQueued = 0;
  let cntPaused = 0;
  let cntFailed = 0;
  let cntCancelled = 0;

  let activeWeightCount = 0;
  let totalPctSum = 0;
  for (const it of items) {
    if (it.state === "completed") cntDone++;
    else if (it.state === "polling") cntPolling++;
    else if (it.state === "running") cntRunning++;
    else if (it.state === "queued") cntQueued++;
    else if (it.state === "paused") cntPaused++;
    else if (it.state === "failed") cntFailed++;
    else if (it.state === "cancelled") cntCancelled++;

    if (it.state !== "cancelled") {
      activeWeightCount++;
      totalPctSum += computeBatchItemProgressPercent(it);
    }
  }
  const overallPct =
    activeWeightCount > 0 ? Math.min(100, Math.round(totalPctSum / activeWeightCount)) : 0;

  const hasLocalWork = cntRunning > 0 || cntQueued > 0;
  const allFinished = cntRunning === 0 && cntQueued === 0 && cntPolling === 0 && cntPaused === 0;

  const headBadge = document.createElement("span");
  if (allFinished && cntDone > 0 && cntFailed === 0 && cntCancelled === 0) {
    headBadge.className = "pill green";
    headBadge.textContent = "全部完成";
  } else if (allFinished && cntFailed > 0) {
    headBadge.className = "pill amber";
    headBadge.textContent = `完成 ${cntDone} · 失败 ${cntFailed}`;
  } else if (allFinished && cntCancelled === items.length) {
    headBadge.className = "pill";
    headBadge.textContent = "已取消";
  } else if (queue.queuePaused) {
    headBadge.className = "pill amber";
    headBadge.textContent = "队列已暂停";
  } else if (cntRunning > 0) {
    headBadge.className = "pill blue";
    headBadge.textContent = `上传中 · ${overallPct}%`;
  } else if (cntPolling > 0) {
    headBadge.className = "pill blue";
    headBadge.textContent = `服务端解析中 (${cntPolling})`;
  } else {
    headBadge.className = "pill blue";
    headBadge.textContent = `总进度 ${overallPct}%`;
  }

  wrap.appendChild(
    buildCardTitle("upload-cloud", `批量上传队列（共 ${items.length} 个文件）`, headBadge)
  );

  // Aggregate progress bar
  const track = document.createElement("div");
  track.className = "upload-track";
  const fill = document.createElement("div");
  fill.className = `upload-fill ${allFinished && cntFailed === 0 && cntDone > 0 ? "ok" : cntFailed > 0 && allFinished ? "err" : ""}`.trim();
  fill.style.width = `${overallPct}%`;
  track.appendChild(fill);
  wrap.appendChild(track);

  // Compact stats pills
  const stats = document.createElement("div");
  stats.className = "batch-summary-pills";
  const addStat = (label: string, tone: string) => {
    const p = document.createElement("span");
    p.className = `pill ${tone}`.trim();
    p.textContent = label;
    stats.appendChild(p);
  };
  if (cntDone > 0) addStat(`已完成 ${cntDone}`, "green");
  if (cntPolling > 0) addStat(`解析中 ${cntPolling}`, "blue");
  if (cntRunning > 0) addStat(`上传中 ${cntRunning}`, "blue");
  if (cntQueued > 0) addStat(`排队 ${cntQueued}`, "");
  if (cntPaused > 0) addStat(`已暂停 ${cntPaused}`, "amber");
  if (cntFailed > 0) addStat(`失败 ${cntFailed}`, "red");
  if (cntCancelled > 0) addStat(`已取消 ${cntCancelled}`, "");
  wrap.appendChild(stats);

  // Queue-level controls
  if (hasLocalWork || cntPaused > 0) {
    const qBar = document.createElement("div");
    qBar.className = "card-actions batch-q-toolbar";
    if (!queue.queuePaused && hasLocalWork && callbacks.onPauseBatchQueue) {
      const pBtn = document.createElement("button");
      pBtn.type = "button";
      pBtn.className = "btn";
      pBtn.append(createIcon("pause", 12), document.createTextNode("暂停队列"));
      pBtn.addEventListener("click", () => callbacks.onPauseBatchQueue?.(queue.batchId));
      qBar.appendChild(pBtn);
    } else if (queue.queuePaused && (cntQueued > 0 || cntPaused > 0) && callbacks.onResumeBatchQueue) {
      const rBtn = document.createElement("button");
      rBtn.type = "button";
      rBtn.className = "btn primary";
      rBtn.append(createIcon("play", 12), document.createTextNode("继续队列"));
      rBtn.addEventListener("click", () => callbacks.onResumeBatchQueue?.(queue.batchId));
      qBar.appendChild(rBtn);
    }
    if ((hasLocalWork || cntPaused > 0) && callbacks.onCancelBatchQueue) {
      const cBtn = document.createElement("button");
      cBtn.type = "button";
      cBtn.className = "btn danger";
      cBtn.append(createIcon("x-circle", 12), document.createTextNode("取消待传"));
      cBtn.addEventListener("click", async () => {
        if (cBtn.disabled) return;
        const ok = await callbacks.confirmAction({
          title: "确认取消待传文件？",
          badge: "批量队列",
          tone: "danger",
          description: "将取消当前上传中与排队中的文件；已合并进入服务端解析的文件不受影响。",
          options: [
            { value: true, label: "取消上传中与排队中的文件", tone: "danger" },
            { value: false, label: "保留当前队列", recommended: true }
          ],
          cancelValue: false
        });
        if (!ok) return;
        callbacks.onCancelBatchQueue?.(queue.batchId);
      });
      qBar.appendChild(cBtn);
    }
    if (qBar.childElementCount > 0) wrap.appendChild(qBar);
  }

  // Per-file compact rows
  const list = document.createElement("div");
  list.className = "batch-q-list";
  for (const item of items) {
    const snap = item.snapshot;
    const row = document.createElement("div");
    row.className = `batch-q-row st-${item.state}`;

    const top = document.createElement("div");
    top.className = "batch-q-head";
    const nameEl = document.createElement("span");
    nameEl.className = "batch-q-name";
    nameEl.textContent = item.fileName;
    nameEl.title = item.fileName;

    const stPill = document.createElement("span");
    if (item.state === "completed") {
      stPill.className = "pill green";
      stPill.textContent = "解析完成";
    } else if (item.state === "polling") {
      stPill.className = "pill blue";
      const lbl = snap ? UPLOAD_PHASE_LABELS[snap.phase] || "解析中" : "解析中";
      stPill.textContent =
        snap && snap.phase === "4" && snap.parsePercent > 0
          ? `${lbl} ${Math.round(snap.parsePercent)}%`
          : `${lbl}`;
    } else if (item.state === "running") {
      stPill.className = "pill blue";
      if (snap?.status === "merging") stPill.textContent = "合并中";
      else if (snap?.status === "prechecking") stPill.textContent = "预检中";
      else stPill.textContent = `上传 ${Math.round(snap?.uploadPercent || 0)}%`;
    } else if (item.state === "queued") {
      stPill.className = "pill";
      stPill.textContent = "排队中";
    } else if (item.state === "paused") {
      stPill.className = "pill amber";
      stPill.textContent = `已暂停 ${Math.round(snap?.uploadPercent || 0)}%`;
    } else if (item.state === "failed") {
      stPill.className = "pill red";
      stPill.textContent = snap?.phase === "6" ? "解析失败" : "上传失败";
    } else {
      stPill.className = "pill";
      stPill.textContent = "已取消";
    }
    top.append(nameEl, stPill);

    const sub = document.createElement("div");
    sub.className = "batch-q-meta";
    const parts: string[] = [
      item.datasetName,
      item.sample === "1" ? "样例" : "内容",
      formatBytesShort(item.fileSize)
    ];
    if (item.state === "running" && snap) {
      parts.push(`${snap.uploadedChunks}/${snap.totalChunks}片`);
      if (snap.speedBytesPerSec > 0) parts.push(formatSpeed(snap.speedBytesPerSec));
      if (snap.etaSeconds != null && snap.etaSeconds > 0) parts.push(`剩 ${formatEta(snap.etaSeconds)}`);
    } else if (item.state === "polling" && snap) {
      parts.push(`phase ${snap.phase}`);
      if (snap.fileId) parts.push(`ID:${snap.fileId}`);
    } else if (item.state === "completed" && snap?.fileId) {
      parts.push(`ID:${snap.fileId}`);
    }
    sub.textContent = parts.join(" · ");

    const bar = document.createElement("div");
    bar.className = "batch-q-track";
    const barFill = document.createElement("div");
    barFill.className = `batch-q-fill ${item.state === "completed" ? "ok" : item.state === "failed" ? "err" : item.state === "paused" ? "warn" : ""}`.trim();
    barFill.style.width = `${computeBatchItemProgressPercent(item)}%`;
    bar.appendChild(barFill);

    row.append(top, sub, bar);

    const errTxt = item.errorMessage || snap?.failureReason || "";
    if (item.state === "failed" && errTxt) {
      const errEl = document.createElement("div");
      errEl.className = "batch-q-err";
      errEl.textContent = errTxt;
      errEl.title = errTxt;
      row.appendChild(errEl);
    }

    const rowActs = document.createElement("div");
    rowActs.className = "batch-q-actions";
    if (item.state === "running" && snap?.canPause && callbacks.onBatchItemPause) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "batch-mini-btn";
      b.textContent = "暂停";
      b.addEventListener("click", () => callbacks.onBatchItemPause?.(queue.batchId, item.queueItemId));
      rowActs.appendChild(b);
    }
    if (
      (item.state === "paused" || (item.state === "failed" && snap?.canResume)) &&
      callbacks.onBatchItemResume
    ) {
      const localReady = callbacks.hasLocalFile ? callbacks.hasLocalFile(item.fileIdLocal) : true;
      const b = document.createElement("button");
      b.type = "button";
      b.className = "batch-mini-btn accent";
      b.textContent = localReady ? "续传" : "重选续传";
      b.addEventListener("click", () => callbacks.onBatchItemResume?.(queue.batchId, item.queueItemId));
      rowActs.appendChild(b);
    } else if (item.state === "failed" && snap?.phase !== "6" && callbacks.onBatchItemRetry) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "batch-mini-btn accent";
      b.textContent = "重试";
      b.addEventListener("click", () => callbacks.onBatchItemRetry?.(queue.batchId, item.queueItemId));
      rowActs.appendChild(b);
    }
    if (item.state === "failed" && (snap?.canDiagnose || snap?.fileId) && callbacks.onBatchItemDiagnose) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "batch-mini-btn";
      b.textContent = "AI 诊断";
      b.addEventListener("click", () => callbacks.onBatchItemDiagnose?.(item));
      rowActs.appendChild(b);
    }
    if (
      (item.state === "queued" || item.state === "running" || item.state === "paused") &&
      callbacks.onBatchItemCancel
    ) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "batch-mini-btn danger";
      b.textContent = "取消";
      b.addEventListener("click", () => callbacks.onBatchItemCancel?.(queue.batchId, item.queueItemId));
      rowActs.appendChild(b);
    }
    if (rowActs.childElementCount > 0) row.appendChild(rowActs);

    list.appendChild(row);
  }
  wrap.appendChild(list);

  // Footer closure once local queue finishes (or any item has fileId)
  const footer = document.createElement("div");
  footer.className = "card-actions";
  if (allFinished && callbacks.onContinueNextUpload) {
    const nextBtn = document.createElement("button");
    nextBtn.type = "button";
    nextBtn.className = "btn primary";
    nextBtn.append(createIcon("upload-cloud", 13), document.createTextNode("继续上传下一批"));
    nextBtn.addEventListener("click", () => callbacks.onContinueNextUpload?.());
    footer.appendChild(nextBtn);
  }
  if (cntDone > 0) {
    const reviewLink = document.createElement("a");
    reviewLink.className = "btn-link-inline";
    reviewLink.href = `${TARGET_ORIGIN}${TARGET_PATH}/user-info/data-set/datalist`;
    reviewLink.target = "_blank";
    reviewLink.rel = "noopener noreferrer";
    reviewLink.append(document.createTextNode("去提交审核"), createIcon("external-link", 12));
    footer.appendChild(reviewLink);
  }
  if (cntDone > 0 || cntPolling > 0 || cntFailed > 0) {
    const histLink = document.createElement("a");
    histLink.className = "btn-link-inline";
    histLink.href = `${TARGET_ORIGIN}${TARGET_PATH}/user-info/upload-file-list`;
    histLink.target = "_blank";
    histLink.rel = "noopener noreferrer";
    histLink.append(document.createTextNode("上传下载记录"), createIcon("external-link", 12));
    footer.appendChild(histLink);
  }
  if (footer.childElementCount > 0) wrap.appendChild(footer);
}

export function refreshNavCardCurrentBadges(root: ParentNode, currentUrl?: string): void {
  const cur = currentUrl || (typeof window !== "undefined" ? window.location.href : "");
  if (!cur) return;
  const rows = root.querySelectorAll<HTMLElement>(".nav-cand-row[data-nav-url]");
  for (const row of rows) {
    const targetUrl = row.dataset.navUrl || "";
    const isCur = Boolean(targetUrl) && isSamePlatformLocation(cur, targetUrl);
    row.classList.toggle("is-current", isCur);
    const badge = row.querySelector<HTMLElement>(".nav-badge.current");
    if (badge) badge.hidden = !isCur;
    const goLabel = row.querySelector<HTMLElement>(".nav-cand-go-text");
    if (goLabel) goLabel.textContent = isCur ? "当前页" : "前往";
  }
}

export function renderActionCard(card: AgentActionCard, callbacks: CardCallbacks): HTMLElement {
  const wrap = document.createElement("section");
  wrap.className = "card";
  const data = card.data;

  if (card.kind === "file_inspection") {
    const badge = document.createElement("span");
    badge.className = `pill ${data.canUpload ? "green" : "amber"}`;
    badge.textContent = data.canUpload ? "格式通过" : "存在阻断项";
    wrap.appendChild(buildCardTitle("file-archive", card.title, badge));

    const pairs: Array<[string, string]> = [
      ["文件名", String(data.filename || "")],
      ["体积 / 分片", `${data.sizeText || ""}（预计 ${data.totalChunks || 1} × 5 MiB 分片）`],
      ["条目统计", `共 ${data.entryCount || 1} 项${data.imageCount ? `（含 ${data.imageCount} 张图片）` : ""}`]
    ];
    if (data.jsonFilename) pairs.push(["主数据文件", String(data.jsonFilename)]);
    else if (data.excelFilename) pairs.push(["主数据文件", String(data.excelFilename)]);
    else if (data.csvFilename) pairs.push(["主数据文件", String(data.csvFilename)]);
    if (data.datasetId) pairs.push(["声明数据集 ID", String(data.datasetId)]);
    if (data.templateId) pairs.push(["声明模板 ID", String(data.templateId)]);
    if (data.recordCount != null) {
      const colSuffix =
        typeof data.totalFieldCount === "number" && data.totalFieldCount > 0
          ? ` × ${data.totalFieldCount} 列`
          : "";
      pairs.push(["记录 / 列数", `${Number(data.recordCount).toLocaleString()} 条${colSuffix}`]);
    } else if (typeof data.totalFieldCount === "number" && data.totalFieldCount > 0) {
      pairs.push(["列数", `${data.totalFieldCount} 列`]);
    }
    if (Number(data.referencedAttachmentCount) > 0) {
      const missing = Array.isArray(data.missingAttachments) ? data.missingAttachments.length : 0;
      pairs.push([
        "附件核对",
        missing === 0
          ? `全部 ${data.referencedAttachmentCount} 个引用附件均完整存在`
          : `引用 ${data.referencedAttachmentCount} 个，缺失 ${missing} 个`
      ]);
    }
    wrap.appendChild(createKvGrid(pairs));

    const blocking = (Array.isArray(data.blockingIssues) ? data.blockingIssues : []) as ValidationIssue[];
    const warnings = (Array.isArray(data.warningIssues) ? data.warningIssues : []) as ValidationIssue[];
    appendIssues(wrap, [...blocking, ...warnings]);

    const kindStr = String(data.kind || "");
    const convertible =
      kindStr === "excel" ||
      kindStr === "csv" ||
      kindStr === "batch-zip-excel" ||
      kindStr === "batch-zip-csv" ||
      (kindStr === "json" && blocking.some((b) => b.code === "JSON_STRUCTURE_NONSTANDARD"));
    if (convertible && callbacks.onRequestTransformFile) {
      const actions = document.createElement("div");
      actions.className = "card-actions";
      const convBtn = document.createElement("button");
      convBtn.type = "button";
      convBtn.className = "btn";
      convBtn.append(createIcon("wand", 13), document.createTextNode("AI 对照模板转换为合规 JSON 草稿"));
      convBtn.addEventListener("click", () => {
        callbacks.onRequestTransformFile?.({
          fileIdLocal: typeof data.fileIdLocal === "string" ? data.fileIdLocal : null,
          templateId: typeof data.templateId === "string" ? data.templateId : null,
          datasetId: typeof data.datasetId === "string" ? data.datasetId : null
        });
      });
      actions.appendChild(convBtn);
      wrap.appendChild(actions);
    }
    return wrap;
  }

  if (card.kind === "dataset_recommendations") {
    const thresholdsObj =
      data.thresholds && typeof data.thresholds === "object"
        ? (data.thresholds as { strong?: unknown; weak?: unknown })
        : {};
    const strongThreshold =
      typeof thresholdsObj.strong === "number" && Number.isFinite(thresholdsObj.strong)
        ? thresholdsObj.strong
        : MATCH_THRESHOLDS.strong;
    const weakThreshold =
      typeof thresholdsObj.weak === "number" && Number.isFinite(thresholdsObj.weak)
        ? thresholdsObj.weak
        : MATCH_THRESHOLDS.weak;

    const rawWritable = (Array.isArray(data.writableCandidates) ? data.writableCandidates : []) as DatasetCandidate[];
    const rawFallback = (
      Array.isArray(data.fallbackWritableCandidates) ? data.fallbackWritableCandidates : []
    ) as DatasetCandidate[];
    const reference = (Array.isArray(data.referenceCandidates) ? data.referenceCandidates : []) as DatasetCandidate[];

    const hasExplicitTier =
      data.matchTier === "strong" || data.matchTier === "weak" || data.matchTier === "unmatched";
    const writable = hasExplicitTier ? rawWritable : rawWritable.filter((c) => c.score >= weakThreshold);
    const fallbackWritable = hasExplicitTier
      ? rawFallback
      : [...rawFallback, ...rawWritable.filter((c) => c.score < weakThreshold)];

    const computedTopScore = [...writable, ...fallbackWritable].reduce(
      (max, c) => (typeof c.score === "number" && c.score > max ? c.score : max),
      0
    );
    const topScore =
      typeof data.topScore === "number" && Number.isFinite(data.topScore) ? data.topScore : computedTopScore;
    const matchTier: DatasetMatchTier = hasExplicitTier
      ? (data.matchTier as DatasetMatchTier)
      : writable.length === 0
        ? "unmatched"
        : topScore >= strongThreshold
          ? "strong"
          : "weak";

    const totalWritableCount =
      typeof data.totalWritableCount === "number" && Number.isFinite(data.totalWritableCount)
        ? data.totalWritableCount
        : writable.length + fallbackWritable.length;
    const skippedTemplateInspectCount =
      typeof data.skippedTemplateInspectCount === "number" && Number.isFinite(data.skippedTemplateInspectCount)
        ? data.skippedTemplateInspectCount
        : 0;
    const inspectedTemplateLimit =
      typeof data.inspectedTemplateLimit === "number" && Number.isFinite(data.inspectedTemplateLimit)
        ? data.inspectedTemplateLimit
        : 15;
    const fileKindStr = typeof data.fileKind === "string" ? data.fileKind : "";
    const fileIdLocalStr = typeof data.fileIdLocal === "string" ? data.fileIdLocal : null;
    const isTabularConvertible =
      fileKindStr === "excel" ||
      fileKindStr === "csv" ||
      fileKindStr === "batch-zip-excel" ||
      fileKindStr === "batch-zip-csv";
    const inspectedFieldCount =
      typeof data.inspectedFieldCount === "number" && Number.isFinite(data.inspectedFieldCount)
        ? data.inspectedFieldCount
        : null;
    const totalFieldCount =
      typeof data.totalFieldCount === "number" && Number.isFinite(data.totalFieldCount)
        ? data.totalFieldCount
        : inspectedFieldCount;

    const headerBadge = document.createElement("span");
    if (matchTier === "strong") {
      headerBadge.className = "pill green";
      headerBadge.textContent = `强匹配 · ${topScore} 分`;
    } else if (matchTier === "weak") {
      headerBadge.className = "pill amber";
      headerBadge.textContent = `弱匹配 · ${topScore} 分`;
    } else if (totalWritableCount > 0) {
      headerBadge.className = "pill red";
      headerBadge.textContent = `最高 ${topScore} 分 < ${weakThreshold}`;
    } else {
      headerBadge.className = "pill amber";
      headerBadge.textContent = "无可写数据集";
    }
    wrap.appendChild(buildCardTitle(matchTier === "unmatched" ? "alert-triangle" : "database", card.title, headerBadge));

    const renderWritableItem = (cand: DatasetCandidate, mode: "strong" | "weak" | "manual"): HTMLElement => {
      const item = document.createElement("div");
      item.className =
        mode === "weak" ? "cand-item weak" : mode === "manual" ? "cand-item low-score" : "cand-item";

      const head = document.createElement("div");
      head.className = "cand-head";
      const name = document.createElement("span");
      name.className = "cand-name";
      name.textContent = cand.datasetName;
      const scorePill = document.createElement("span");
      if (mode === "strong") {
        scorePill.className = "pill green";
        scorePill.textContent =
          cand.score >= 95
            ? `精确匹配 · ${cand.score}分`
            : cand.matchType === "exact-template-id"
              ? `模板匹配 · ${cand.score}分`
              : `高度匹配 · ${cand.score}分`;
      } else if (mode === "weak") {
        scorePill.className = "pill amber";
        scorePill.textContent = `弱匹配 · ${cand.score}分`;
      } else {
        scorePill.className = "pill red";
        scorePill.textContent = `低匹配 · ${cand.score}分`;
      }
      head.append(name, scorePill);

      const meta = document.createElement("div");
      meta.className = "cand-meta";
      const catText = cand.catalogPathNames.join(" / ") || cand.catalogName || "未分类";
      const countText = cand.dataCount != null ? ` · 已有 ${cand.dataCount.toLocaleString()} 条数据` : "";
      meta.textContent = `ID: ${cand.datasetId} · 分类: ${catText} · 模板: ${cand.templateName || cand.templateId || "未知"}${countText}`;

      const reason = document.createElement("div");
      reason.className = "cand-reason";
      reason.textContent = `匹配依据：${cand.reason}`;

      item.append(head, meta, reason);

      const matched = Array.isArray(cand.matchedFields) ? cand.matchedFields : [];
      const missingReq = Array.isArray(cand.missingRequiredFields) ? cand.missingRequiredFields : [];
      if (matched.length > 0 || missingReq.length > 0) {
        const hint = document.createElement("div");
        hint.className = "cand-field-hint";
        const parts: string[] = [];
        if (matched.length > 0) {
          parts.push(`已命中字段：${matched.slice(0, 6).join("、")}${matched.length > 6 ? ` 等 ${matched.length} 项` : ""}`);
        }
        if (missingReq.length > 0) {
          parts.push(
            `缺失必填项：${missingReq.slice(0, 5).join("、")}${missingReq.length > 5 ? ` 等 ${missingReq.length} 项` : ""}`
          );
        }
        hint.textContent = parts.join(" ｜ ");
        item.appendChild(hint);
      }

      let chosenSample: "0" | "1" = data.defaultSampleMode === "1" ? "1" : "0";
      if (cand.dataVisibility === "2") {
        const sampleRow = document.createElement("div");
        sampleRow.className = "cand-sample-row";
        const sampleLbl = document.createElement("span");
        sampleLbl.className = "cand-sample-label";
        sampleLbl.textContent = "上传位置：";
        const seg = document.createElement("div");
        seg.className = "seg-group compact";
        const cBtn = document.createElement("button");
        cBtn.type = "button";
        cBtn.className = `seg-btn ${chosenSample === "0" ? "active" : ""}`;
        cBtn.textContent = "内容数据";
        const sBtn = document.createElement("button");
        sBtn.type = "button";
        sBtn.className = `seg-btn ${chosenSample === "1" ? "active" : ""}`;
        sBtn.textContent = "样例数据";
        const pickSample = (next: "0" | "1") => {
          chosenSample = next;
          data.defaultSampleMode = next;
          cBtn.classList.toggle("active", next === "0");
          sBtn.classList.toggle("active", next === "1");
        };
        cBtn.addEventListener("click", () => pickSample("0"));
        sBtn.addEventListener("click", () => pickSample("1"));
        seg.append(cBtn, sBtn);
        sampleRow.append(sampleLbl, seg);
        item.appendChild(sampleRow);
      }

      if ((cand.dataCount ?? 0) >= 1000 && mode !== "manual") {
        const prodTip = document.createElement("div");
        prodTip.className = "cand-prod-tip";
        prodTip.textContent = `提示：该数据集已有 ${Number(cand.dataCount).toLocaleString()} 条数据${cand.dataVisibility === "2" ? "，测试上传建议选「样例数据」" : ""}。`;
        item.appendChild(prodTip);
      }

      const actions = document.createElement("div");
      actions.className = "card-actions";
      const btn = document.createElement("button");
      btn.type = "button";

      const bindRestorableSelect = (busyText: string, requireConfirm = false) => {
        btn.addEventListener("click", async () => {
          if (btn.disabled) return;
          if (requireConfirm) {
            const confirmed = await callbacks.confirmAction({
              title: "手动指定低匹配数据集？",
              badge: `${cand.score} 分`,
              tone: "warn",
              description: `当前匹配得分仅 ${cand.score} 分（低于推荐阈值 ${weakThreshold} 分），字段可能与目标模板不兼容。`,
              details: [
                { label: "目标数据集", value: cand.datasetName },
                { label: "匹配得分", value: `${cand.score} 分（推荐 ≥ ${weakThreshold} 分）` }
              ],
              footnote: "确认后将进入最终上传核对，由扩展后台直连分片引擎上传，不会跳过最终确认。",
              options: [
                { value: true, label: "继续进入上传前核对", tone: "primary" },
                { value: false, label: "取消，重新选择", recommended: true }
              ],
              cancelValue: false
            });
            if (!confirmed || btn.disabled) return;
          }
          const prevNodes = [...btn.childNodes].map((n) => n.cloneNode(true));
          const restoreButton = () => {
            btn.disabled = false;
            btn.replaceChildren(...prevNodes);
          };
          btn.disabled = true;
          btn.textContent = busyText;
          callbacks.onSelectDataset(cand, {
            sampleMode: chosenSample,
            ...(fileIdLocalStr ? { fileIdLocal: fileIdLocalStr } : {}),
            buttonEl: btn,
            restoreButton
          });
        });
      };

      if (mode === "strong") {
        btn.className = "btn primary";
        btn.append(document.createTextNode("一键确认并上传"), createIcon("arrow-right", 13));
        bindRestorableSelect("请在下方面板确认…");
        actions.appendChild(btn);
      } else if (mode === "weak") {
        btn.className = "btn";
        btn.append(createIcon("alert-triangle", 13), document.createTextNode("核对后确认上传"));
        bindRestorableSelect("请在下方面板确认…");
        actions.appendChild(btn);

        if (isTabularConvertible && callbacks.onRequestTransformFile) {
          const convBtn = document.createElement("button");
          convBtn.type = "button";
          convBtn.className = "btn";
          convBtn.append(createIcon("wand", 13), document.createTextNode("AI 转换草稿"));
          convBtn.addEventListener("click", () => {
            callbacks.onRequestTransformFile?.({
              fileIdLocal: fileIdLocalStr,
              templateId: cand.templateId || null,
              datasetId: cand.datasetId || null
            });
          });
          actions.appendChild(convBtn);
        }
      } else {
        btn.className = "btn";
        btn.append(createIcon("alert-triangle", 13), document.createTextNode("仍要手动指定"));
        bindRestorableSelect("请在下方面板确认…", true);
        actions.appendChild(btn);
      }

      item.appendChild(actions);
      return item;
    };

    const list = document.createElement("div");
    list.className = "cand-list";

    if (matchTier === "unmatched") {
      const banner = document.createElement("div");
      banner.className = "cand-unmatched-banner";
      const bannerIco = createIcon("alert-triangle", 15, "svg-ico cand-banner-ico");
      const bannerText = document.createElement("div");
      bannerText.className = "cand-banner-text";
      const colInfo =
        inspectedFieldCount != null && totalFieldCount != null && totalFieldCount > 0
          ? `（已比对 ${inspectedFieldCount}/${totalFieldCount} 列）`
          : "";
      bannerText.textContent =
        totalWritableCount > 0
          ? `当前账号下 ${totalWritableCount} 个可上传数据集均未达到推荐阈值（≥ ${weakThreshold} 分，最高仅 ${topScore} 分）${colInfo}，已暂停推荐上传。请核对文件是否正确，或在平台新建对应数据集。`
          : `当前账号下暂无可上传数据集，请先在平台创建数据集或切换有写入权限的账号。`;
      banner.append(bannerIco, bannerText);
      list.appendChild(banner);

      const actionRow = document.createElement("div");
      actionRow.className = "card-actions";

      if (callbacks.onDiscardCurrentFile) {
        const discardBtn = document.createElement("button");
        discardBtn.type = "button";
        discardBtn.className = "btn";
        discardBtn.append(createIcon("trash", 13), document.createTextNode("暂不上传 / 移除文件"));
        discardBtn.addEventListener("click", () => {
          callbacks.onDiscardCurrentFile?.(discardBtn);
        });
        actionRow.appendChild(discardBtn);
      }

      if (callbacks.onRepickFile) {
        const repickBtn = document.createElement("button");
        repickBtn.type = "button";
        repickBtn.className = "btn";
        repickBtn.append(createIcon("folder-open", 13), document.createTextNode("重新选择文件"));
        repickBtn.addEventListener("click", () => {
          callbacks.onRepickFile?.();
        });
        actionRow.appendChild(repickBtn);
      }

      if (callbacks.onDesignTemplateFromFile) {
        const designBtn = document.createElement("button");
        designBtn.type = "button";
        designBtn.className = "btn primary";
        designBtn.append(createIcon("wand", 13), document.createTextNode("基于此文件设计新模板"));
        designBtn.addEventListener("click", () => {
          callbacks.onDesignTemplateFromFile?.(
            typeof data.fileIdLocal === "string" ? data.fileIdLocal : null
          );
        });
        actionRow.appendChild(designBtn);
      }

      const createLink = document.createElement("a");
      createLink.className = "btn-link-inline";
      createLink.href = `${TARGET_ORIGIN}${TARGET_PATH}/user-info/data-set/datalist`;
      createLink.target = "_blank";
      createLink.rel = "noopener noreferrer";
      createLink.append(document.createTextNode("去平台新建数据集"), createIcon("external-link", 12));
      actionRow.appendChild(createLink);

      list.appendChild(actionRow);
    } else {
      for (const cand of writable) {
        const itemMode: "strong" | "weak" = cand.score >= strongThreshold ? "strong" : "weak";
        list.appendChild(renderWritableItem(cand, itemMode));
      }
    }

    for (const ref of reference) {
      const item = document.createElement("div");
      item.className = "cand-item readonly";

      const head = document.createElement("div");
      head.className = "cand-head";
      const name = document.createElement("span");
      name.className = "cand-name";
      name.textContent = `${ref.datasetName}（全站对照）`;
      const pill = document.createElement("span");
      pill.className = "pill amber";
      pill.textContent = "当前账号无上传权限";
      head.append(name, pill);

      const meta = document.createElement("div");
      meta.className = "cand-meta";
      meta.textContent = `ID: ${ref.datasetId} · 部门: ${ref.deptName || "未知"} · 模板: ${ref.templateName || ref.templateId || "未知"}`;

      const reason = document.createElement("div");
      reason.className = "cand-reason";
      reason.textContent = ref.reason;

      item.append(head, meta, reason);
      list.appendChild(item);
    }

    if (fallbackWritable.length > 0) {
      const details = document.createElement("details");
      details.className = "upload-diag-box cand-fallback-details";
      const summary = document.createElement("summary");
      summary.className = "upload-diag-summary";
      const sumLeft = document.createElement("span");
      sumLeft.className = "upload-diag-summary-left";
      sumLeft.append(
        createIcon("chevron-right", 12, "svg-ico upload-diag-chev"),
        document.createTextNode(matchTier === "unmatched" ? "仍要手动指定数据集" : "查看其余低分数据集")
      );
      const sumMeta = document.createElement("span");
      sumMeta.className = "upload-diag-summary-meta";
      sumMeta.textContent = `低匹配兜底 · ${fallbackWritable.length} 项 (< ${weakThreshold} 分)`;
      summary.append(sumLeft, sumMeta);

      const body = document.createElement("div");
      body.className = "upload-diag-body";
      const note = document.createElement("div");
      note.className = "cand-fallback-note";
      note.textContent = `以下数据集得分均低于 ${weakThreshold} 分，仅建议确认表头为英文缩写或同义别名后手动关联；点击后需二次确认。`;
      body.appendChild(note);

      for (const cand of fallbackWritable) {
        body.appendChild(renderWritableItem(cand, "manual"));
      }
      details.append(summary, body);
      list.appendChild(details);
    }

    if (skippedTemplateInspectCount > 0) {
      appendIssues(list, [
        {
          code: "MATCH_TEMPLATE_INSPECT_LIMIT",
          severity: "info",
          message: `当前账号共 ${totalWritableCount} 个可写数据集，本次仅拉取前 ${inspectedTemplateLimit} 个模板做真实字段打分，其余 ${skippedTemplateInspectCount} 个仅参与精确 ID / 文件名 / 名称词比对。`
        }
      ]);
    }

    wrap.appendChild(list);
    return wrap;
  }

  if (card.kind === "batch_switch_confirm") {
    wrap.appendChild(buildCardTitle("layers", card.title));

    let selectedSample: "0" | "1" = data.sampleMode === "1" ? "1" : "0";
    const pairs: Array<[string, string]> = [
      ["目标数据集", `${data.datasetName || ""} (${data.datasetId || ""})`],
      ["科学分类", String(data.catalogPathText || "已由原页自动填充")],
      ["绑定模板", `${data.templateName || ""} (${data.templateId || ""})`]
    ];
    if (data.dataCount != null) {
      pairs.push(["现有数据量", `${Number(data.dataCount).toLocaleString()} 条`]);
    }
    wrap.appendChild(createKvGrid(pairs));

    if (data.hasSampleToggle) {
      const label = document.createElement("div");
      label.className = "field-hint";
      label.style.marginTop = "10px";
      label.textContent = "上传位置（同步原页按钮）：";
      const seg = document.createElement("div");
      seg.className = "seg-group";

      const contentBtn = document.createElement("button");
      contentBtn.type = "button";
      contentBtn.className = `seg-btn ${selectedSample === "0" ? "active" : ""}`;
      contentBtn.textContent = "内容数据";

      const sampleBtn = document.createElement("button");
      sampleBtn.type = "button";
      sampleBtn.className = `seg-btn ${selectedSample === "1" ? "active" : ""}`;
      sampleBtn.textContent = "样例数据";

      const updateSeg = (next: "0" | "1") => {
        selectedSample = next;
        contentBtn.classList.toggle("active", next === "0");
        sampleBtn.classList.toggle("active", next === "1");
        callbacks.onChangeSampleMode(next);
      };
      contentBtn.addEventListener("click", () => updateSeg("0"));
      sampleBtn.addEventListener("click", () => updateSeg("1"));

      seg.append(contentBtn, sampleBtn);
      wrap.append(label, seg);
    }

    if (data.isLargeProd) {
      appendIssues(wrap, [
        {
          code: "PROD_DATASET_NOTICE",
          severity: "warning",
          message: `该数据集已有 ${Number(data.dataCount).toLocaleString()} 条正式数据；如仅做测试请谨慎确认上传位置与数据来源。`
        }
      ]);
    }

    const actions = document.createElement("div");
    actions.className = "card-actions";
    const switchBtn = document.createElement("button");
    switchBtn.type = "button";
    switchBtn.className = "btn primary";
    switchBtn.append(document.createTextNode("同意，切换原页至「批量上传」"), createIcon("arrow-right", 13));
    switchBtn.addEventListener("click", () => {
      if (switchBtn.disabled) return;
      const prevNodes = [...switchBtn.childNodes].map((n) => n.cloneNode(true));
      const restoreButton = () => {
        switchBtn.disabled = false;
        switchBtn.replaceChildren(...prevNodes.map((n) => n.cloneNode(true)));
      };
      switchBtn.disabled = true;
      switchBtn.textContent = "正在切换至批量上传…";
      callbacks.onConfirmSwitchBatch(selectedSample, { buttonEl: switchBtn, restoreButton });
    });
    actions.appendChild(switchBtn);
    if (callbacks.onDownloadTemplate && data.templateId) {
      const tplXlsxBtn = document.createElement("button");
      tplXlsxBtn.type = "button";
      tplXlsxBtn.className = "btn";
      tplXlsxBtn.append(createIcon("download", 13), document.createTextNode("Excel 模板"));
      tplXlsxBtn.addEventListener("click", () => {
        callbacks.onDownloadTemplate?.(
          {
            format: "xlsx",
            templateId: String(data.templateId),
            datasetId: data.datasetId ? String(data.datasetId) : null,
            templateName: data.templateName ? String(data.templateName) : undefined
          },
          tplXlsxBtn
        );
      });
      const tplJsonBtn = document.createElement("button");
      tplJsonBtn.type = "button";
      tplJsonBtn.className = "btn";
      tplJsonBtn.append(createIcon("download", 13), document.createTextNode("JSON 模板"));
      tplJsonBtn.addEventListener("click", () => {
        callbacks.onDownloadTemplate?.(
          {
            format: "json",
            templateId: String(data.templateId),
            datasetId: data.datasetId ? String(data.datasetId) : null,
            templateName: data.templateName ? String(data.templateName) : undefined
          },
          tplJsonBtn
        );
      });
      actions.append(tplXlsxBtn, tplJsonBtn);
    }
    wrap.appendChild(actions);
    return wrap;
  }

  if (card.kind === "upload_confirm") {
    const skippedPageLink = Boolean(data.skippedPageLink);
    let badgeEl: HTMLElement | undefined;
    if (skippedPageLink) {
      badgeEl = document.createElement("span");
      badgeEl.className = "pill blue";
      badgeEl.textContent = "直连分片通道";
    }
    wrap.appendChild(buildCardTitle("shield-check", card.title, badgeEl));

    const blocking = (Array.isArray(data.blockingIssues) ? data.blockingIssues : []) as ValidationIssue[];
    const warnings = (Array.isArray(data.warningIssues) ? data.warningIssues : []) as ValidationIssue[];
    const canUpload = Boolean(data.canUpload) && blocking.length === 0;
    const alreadySubmitted = Boolean(data.submittedTaskId);
    let currentSample: "0" | "1" = data.sampleMode === "1" ? "1" : "0";
    data.sampleMode = currentSample;
    data.sampleLabel = currentSample === "1" ? "样例数据" : "内容数据";

    const kvPairs: Array<[string, string]> = [
      ["上传文件", `${data.filename || ""}（${data.sizeText || ""}，${data.totalChunks || 0} 分片）`],
      ["目标数据集", `${data.datasetName || ""} (${data.datasetId || ""})`],
      ["绑定模板", `${data.templateName || ""} (${data.templateId || ""})`],
      ["上传位置", String(data.sampleLabel)],
      [
        "记录与附件",
        `${data.recordCount ?? "?"} 条记录 · ${data.imageCount ?? 0} 张图片（缺失 ${data.missingAttachmentCount ?? 0}）`
      ]
    ];
    if (data.dataCount != null) {
      kvPairs.splice(2, 0, ["现有数据量", `${Number(data.dataCount).toLocaleString()} 条`]);
    }
    const kvGrid = createKvGrid(kvPairs);
    wrap.appendChild(kvGrid);

    if (data.hasSampleToggle && !alreadySubmitted) {
      const sampleRow = document.createElement("div");
      sampleRow.className = "cand-sample-row";
      const lbl = document.createElement("span");
      lbl.className = "cand-sample-label";
      lbl.textContent = skippedPageLink ? "上传位置：" : "上传位置（同步原页）：";
      const seg = document.createElement("div");
      seg.className = "seg-group compact";
      const cBtn = document.createElement("button");
      cBtn.type = "button";
      cBtn.className = `seg-btn ${currentSample === "0" ? "active" : ""}`;
      cBtn.textContent = "内容数据";
      const sBtn = document.createElement("button");
      sBtn.type = "button";
      sBtn.className = `seg-btn ${currentSample === "1" ? "active" : ""}`;
      sBtn.textContent = "样例数据";

      const updateSample = (next: "0" | "1") => {
        currentSample = next;
        data.sampleMode = next;
        data.sampleLabel = next === "1" ? "样例数据" : "内容数据";
        cBtn.classList.toggle("active", next === "0");
        sBtn.classList.toggle("active", next === "1");
        const keys = kvGrid.querySelectorAll<HTMLElement>(".kv-k");
        for (const kEl of keys) {
          if (kEl.textContent === "上传位置" && kEl.nextElementSibling) {
            kEl.nextElementSibling.textContent = String(data.sampleLabel);
            break;
          }
        }
        if (!skippedPageLink) {
          callbacks.onChangeSampleMode(next);
        }
      };
      cBtn.addEventListener("click", () => updateSample("0"));
      sBtn.addEventListener("click", () => updateSample("1"));
      seg.append(cBtn, sBtn);
      sampleRow.append(lbl, seg);
      wrap.appendChild(sampleRow);
    }

    if (data.isLargeProd && data.dataCount != null) {
      const prodTip = document.createElement("div");
      prodTip.className = "cand-prod-tip";
      prodTip.textContent = `注意：目标数据集已有 ${Number(data.dataCount).toLocaleString()} 条数据，如仅做测试请确认上传位置与数据来源。`;
      wrap.appendChild(prodTip);
    }

    appendIssues(wrap, [...blocking, ...warnings]);

    let warnAcked = warnings.length === 0;
    const uploadBtn = document.createElement("button");
    uploadBtn.type = "button";
    uploadBtn.className = "btn primary";
    if (alreadySubmitted) {
      uploadBtn.append(createIcon("check-circle", 14), document.createTextNode("已发起分片上传"));
      uploadBtn.disabled = true;
    } else {
      uploadBtn.append(createIcon("upload-cloud", 14), document.createTextNode("确认并开始上传"));
      uploadBtn.disabled = !canUpload || !warnAcked;
    }

    if (canUpload && warnings.length > 0 && !alreadySubmitted) {
      const ackLabel = document.createElement("label");
      ackLabel.className = "ack-label";
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.addEventListener("change", () => {
        warnAcked = checkbox.checked;
        uploadBtn.disabled = !canUpload || !warnAcked;
      });
      ackLabel.append(checkbox, document.createTextNode("我已知晓以上警告项，确认继续上传该文件"));
      wrap.appendChild(ackLabel);
    }

    const actions = document.createElement("div");
    actions.className = "card-actions";
    uploadBtn.addEventListener("click", () => {
      if (uploadBtn.disabled) return;
      uploadBtn.disabled = true;
      callbacks.onConfirmUpload(data, uploadBtn);
    });
    actions.appendChild(uploadBtn);
    if (skippedPageLink) {
      const pageLink = document.createElement("a");
      pageLink.className = "btn-link-inline";
      pageLink.href = `${TARGET_ORIGIN}${TARGET_PATH}/create/upload-data`;
      pageLink.target = "_blank";
      pageLink.rel = "noopener noreferrer";
      pageLink.append(document.createTextNode("打开上传页"), createIcon("external-link", 12));
      actions.appendChild(pageLink);
    }
    wrap.appendChild(actions);
    return wrap;
  }

  if (card.kind === "page_link_fallback") {
    const isOffUploadPage = Boolean(data.isOffUploadPage);
    const cand = data.candidate as DatasetCandidate | undefined;
    const sampleMode: "0" | "1" = data.sampleMode === "1" ? "1" : "0";
    const badge = document.createElement("span");
    badge.className = "pill amber";
    badge.textContent = isOffUploadPage ? "非上传页" : "联动待选";
    wrap.appendChild(buildCardTitle("alert-triangle", card.title, badge));

    const banner = document.createElement("div");
    banner.className = "cand-unmatched-banner";
    banner.append(
      createIcon("info", 15, "svg-ico cand-banner-ico"),
      (() => {
        const txt = document.createElement("div");
        txt.className = "cand-banner-text";
        txt.textContent = String(
          data.reason ||
            (isOffUploadPage
              ? "当前不在「上传数据」页面，无法自动填充原页下拉框。你可直接跳过原页联动进入最终确认卡（保留当前本地文件句柄，后台直连官方分片通道），或前往上传页后重新拖入文件。"
              : "未能自动完成原页面控件联动。你可以重新点击上方按钮重试，或直接跳过原页联动进入最终确认卡。")
        );
        return txt;
      })()
    );
    wrap.appendChild(banner);

    if (cand) {
      wrap.appendChild(
        createKvGrid([
          ["目标数据集", `${cand.datasetName} (${cand.datasetId})`],
          ["绑定模板", `${cand.templateName || cand.templateId || "未知"}`],
          ["上传位置", sampleMode === "1" ? "样例数据" : "内容数据"]
        ])
      );
    }

    const actions = document.createElement("div");
    actions.className = "card-actions";
    if (cand && callbacks.onSkipPageLinkToConfirm) {
      const skipBtn = document.createElement("button");
      skipBtn.type = "button";
      skipBtn.className = "btn primary";
      skipBtn.append(createIcon("upload-cloud", 13), document.createTextNode("跳过原页联动，直接确认上传"));
      skipBtn.addEventListener("click", () => {
        if (skipBtn.disabled) return;
        skipBtn.disabled = true;
        skipBtn.textContent = "正在生成最终确认卡…";
        callbacks.onSkipPageLinkToConfirm?.(cand, sampleMode, skipBtn);
      });
      actions.appendChild(skipBtn);
    }

    const goLink = document.createElement("a");
    goLink.className = "btn-link-inline";
    goLink.href = `${TARGET_ORIGIN}${TARGET_PATH}/create/upload-data`;
    goLink.title = "跳转至平台上传数据页面（跳转后需重新选择本地文件）";
    goLink.append(document.createTextNode("前往上传页"), createIcon("external-link", 12));
    actions.appendChild(goLink);

    wrap.appendChild(actions);

    const hint = document.createElement("div");
    hint.className = "field-hint";
    hint.style.marginTop = "6px";
    hint.textContent = "提示：直接点击「前往上传页」会刷新页面并释放浏览器内存中的文件句柄，跳转后重新拖入即可。";
    wrap.appendChild(hint);
    return wrap;
  }

  if (card.kind === "writable_datasets") {
    const datasets = (Array.isArray(data.datasets) ? data.datasets : []) as Array<{
      datasetId: string;
      datasetName: string;
      templateId?: string | null;
      templateName?: string | null;
      catalogPathNames?: string[];
      catalogName?: string | null;
      dataVisibility?: string | null;
      dataCount?: number | null;
    }>;
    const totalCount =
      typeof data.totalCount === "number" && Number.isFinite(data.totalCount)
        ? data.totalCount
        : datasets.length;
    const enrichedCount =
      typeof data.enrichedCount === "number" && Number.isFinite(data.enrichedCount)
        ? data.enrichedCount
        : datasets.length;

    const badge = document.createElement("span");
    badge.className = `pill ${datasets.length > 0 ? "green" : "amber"}`;
    badge.textContent = datasets.length > 0 ? `共 ${totalCount} 个可写` : "暂无可写";
    wrap.appendChild(buildCardTitle("database", card.title, badge));

    const list = document.createElement("div");
    list.className = "cand-list";

    for (const ds of datasets.slice(0, 20)) {
      const item = document.createElement("div");
      item.className = "cand-item";

      const head = document.createElement("div");
      head.className = "cand-head";
      const name = document.createElement("span");
      name.className = "cand-name";
      name.textContent = ds.datasetName;
      head.appendChild(name);
      if (ds.dataVisibility === "2") {
        const pill = document.createElement("span");
        pill.className = "pill blue";
        pill.textContent = "支持内容/样例";
        head.appendChild(pill);
      }

      const meta = document.createElement("div");
      meta.className = "cand-meta";
      const catText =
        Array.isArray(ds.catalogPathNames) && ds.catalogPathNames.length > 0
          ? ds.catalogPathNames.join(" / ")
          : ds.catalogName || "未分类";
      const countText = ds.dataCount != null ? ` · 已有 ${Number(ds.dataCount).toLocaleString()} 条` : "";
      meta.textContent = `ID: ${ds.datasetId} · 分类: ${catText} · 模板: ${ds.templateName || ds.templateId || "未拉取"}${countText}`;

      item.append(head, meta);

      if (ds.templateId && callbacks.onDownloadTemplate) {
        const rowActions = document.createElement("div");
        rowActions.className = "card-actions";
        const xBtn = document.createElement("button");
        xBtn.type = "button";
        xBtn.className = "btn";
        xBtn.append(createIcon("download", 12), document.createTextNode("Excel 模板"));
        xBtn.addEventListener("click", () => {
          callbacks.onDownloadTemplate?.(
            {
              format: "xlsx",
              templateId: String(ds.templateId),
              datasetId: ds.datasetId,
              templateName: ds.templateName ? String(ds.templateName) : undefined
            },
            xBtn
          );
        });
        const jBtn = document.createElement("button");
        jBtn.type = "button";
        jBtn.className = "btn";
        jBtn.append(createIcon("download", 12), document.createTextNode("JSON 模板"));
        jBtn.addEventListener("click", () => {
          callbacks.onDownloadTemplate?.(
            {
              format: "json",
              templateId: String(ds.templateId),
              datasetId: ds.datasetId,
              templateName: ds.templateName ? String(ds.templateName) : undefined
            },
            jBtn
          );
        });
        rowActions.append(xBtn, jBtn);
        item.appendChild(rowActions);
      }
      list.appendChild(item);
    }

    if (datasets.length === 0) {
      const empty = document.createElement("div");
      empty.className = "field-hint";
      empty.textContent = "当前登录账号下暂无可上传数据集，请先在平台创建数据集或切换有写入权限的账号。";
      list.appendChild(empty);
    } else if (totalCount > enrichedCount) {
      const more = document.createElement("div");
      more.className = "field-hint";
      more.textContent = `已展示前 ${enrichedCount} 个数据集详情（账号共 ${totalCount} 个可写数据集）。`;
      list.appendChild(more);
    }

    wrap.appendChild(list);

    const footerActions = document.createElement("div");
    footerActions.className = "card-actions";
    if (datasets.length > 0 && callbacks.onRepickFile) {
      const pickBtn = document.createElement("button");
      pickBtn.type = "button";
      pickBtn.className = "btn primary";
      pickBtn.append(createIcon("upload-cloud", 13), document.createTextNode("直接选择文件上传"));
      pickBtn.addEventListener("click", () => callbacks.onRepickFile?.());
      footerActions.appendChild(pickBtn);
    }
    const createLink = document.createElement("a");
    createLink.className = "btn-link-inline";
    createLink.href = `${TARGET_ORIGIN}${TARGET_PATH}/user-info/data-set/datalist`;
    createLink.target = "_blank";
    createLink.rel = "noopener noreferrer";
    createLink.append(document.createTextNode("去平台管理 / 新建数据集"), createIcon("external-link", 12));
    footerActions.appendChild(createLink);
    wrap.appendChild(footerActions);
    return wrap;
  }

  if (card.kind === "batch_match_manifest") {
    const items = (Array.isArray(data.items) ? data.items : []) as BatchMatchItemResult[];
    const totalBytes =
      typeof data.totalBytes === "number" && Number.isFinite(data.totalBytes)
        ? data.totalBytes
        : items.reduce((s, it) => s + (it.size || 0), 0);
    const alreadySubmitted = Boolean(data.submittedBatchId);
    const skippedTplCount =
      typeof data.skippedTemplateInspectCount === "number" ? data.skippedTemplateInspectCount : 0;
    const totalWritableCount =
      typeof data.totalWritableCount === "number" ? data.totalWritableCount : 0;
    const inspectedLimit =
      typeof data.inspectedTemplateLimit === "number" ? data.inspectedTemplateLimit : 15;

    const findSelectedCand = (it: BatchMatchItemResult): DatasetCandidate | null => {
      if (!it.selectedDatasetId) return null;
      return (
        it.writableCandidates.find((c) => c.datasetId === it.selectedDatasetId) ||
        it.fallbackWritableCandidates.find((c) => c.datasetId === it.selectedDatasetId) ||
        null
      );
    };

    const headBadge = document.createElement("span");
    headBadge.className = "pill blue";
    wrap.appendChild(
      buildCardTitle(
        "layers",
        `${card.title}（${formatBytesShort(totalBytes)}）`,
        headBadge
      )
    );

    // Summary pills
    const summaryRow = document.createElement("div");
    summaryRow.className = "batch-summary-pills";
    const strongCnt = items.filter((i) => i.canUpload && i.matchTier === "strong").length;
    const weakCnt = items.filter((i) => i.canUpload && i.matchTier === "weak").length;
    const unmatchedCnt = items.filter((i) => i.canUpload && i.matchTier === "unmatched").length;
    const blockedCnt = items.filter((i) => !i.canUpload).length;
    const addPill = (text: string, cls: string) => {
      const p = document.createElement("span");
      p.className = `pill ${cls}`.trim();
      p.textContent = text;
      summaryRow.appendChild(p);
    };
    if (strongCnt > 0) addPill(`强匹配 ${strongCnt}`, "green");
    if (weakCnt > 0) addPill(`弱匹配 ${weakCnt}`, "amber");
    if (unmatchedCnt > 0) addPill(`未匹配 ${unmatchedCnt}`, "red");
    if (blockedCnt > 0) addPill(`阻断 ${blockedCnt}`, "red");
    wrap.appendChild(summaryRow);

    const startBtn = document.createElement("button");
    startBtn.type = "button";
    startBtn.className = "btn primary";

    const rowControls: Array<{ item: BatchMatchItemResult; checkbox: HTMLInputElement; rowEl: HTMLElement }> = [];
    const syncSelectionUi = () => {
      let checkedCount = 0;
      let checkedBytes = 0;
      for (const rc of rowControls) {
        const cand = findSelectedCand(rc.item);
        const selectable = rc.item.canUpload && Boolean(cand) && !alreadySubmitted;
        rc.checkbox.disabled = !selectable;
        if (!selectable && !alreadySubmitted) rc.item.checked = false;
        rc.checkbox.checked = Boolean(rc.item.checked);
        rc.rowEl.classList.toggle("is-checked", Boolean(rc.item.checked));
        if (rc.item.checked && cand) {
          checkedCount++;
          checkedBytes += rc.item.size || 0;
        }
      }
      headBadge.textContent = alreadySubmitted ? "已加入队列" : `已选 ${checkedCount} / ${items.length}`;
      headBadge.className = `pill ${alreadySubmitted ? "green" : checkedCount > 0 ? "green" : "amber"}`;
      if (alreadySubmitted) {
        startBtn.disabled = true;
        startBtn.replaceChildren(createIcon("check-circle", 13), document.createTextNode("已启动批量上传队列"));
      } else {
        startBtn.disabled = checkedCount === 0;
        startBtn.replaceChildren(
          createIcon("upload-cloud", 13),
          document.createTextNode(
            checkedCount > 0
              ? `确认并开始批量上传（${checkedCount} 个 · ${formatBytesShort(checkedBytes)}）`
              : "请先勾选要上传的文件"
          )
        );
      }
    };

    if (!alreadySubmitted && items.length > 0) {
      const bulkBar = document.createElement("div");
      bulkBar.className = "batch-bulk-bar";
      const btnStrong = document.createElement("button");
      btnStrong.type = "button";
      btnStrong.className = "batch-mini-btn";
      btnStrong.textContent = "仅选强匹配(无警告)";
      btnStrong.addEventListener("click", () => {
        for (const it of items) {
          const cand = findSelectedCand(it);
          it.checked = Boolean(
            it.canUpload &&
              it.matchTier === "strong" &&
              it.warningIssues.length === 0 &&
              cand &&
              cand.score >= MATCH_THRESHOLDS.strong
          );
        }
        syncSelectionUi();
      });
      const btnQualified = document.createElement("button");
      btnQualified.type = "button";
      btnQualified.className = "batch-mini-btn";
      btnQualified.textContent = "全选已匹配(≥40分)";
      btnQualified.addEventListener("click", () => {
        for (const it of items) {
          const cand = findSelectedCand(it);
          it.checked = Boolean(it.canUpload && cand && cand.score >= MATCH_THRESHOLDS.weak);
        }
        syncSelectionUi();
      });
      const btnNone = document.createElement("button");
      btnNone.type = "button";
      btnNone.className = "batch-mini-btn";
      btnNone.textContent = "全不选";
      btnNone.addEventListener("click", () => {
        for (const it of items) it.checked = false;
        syncSelectionUi();
      });
      bulkBar.append(btnStrong, btnQualified, btnNone);
      wrap.appendChild(bulkBar);
    }

    const list = document.createElement("div");
    list.className = "batch-item-list";

    for (const item of items) {
      const row = document.createElement("div");
      row.className = `batch-item-row ${!item.canUpload ? "is-blocked" : `is-${item.matchTier}`}`;

      const top = document.createElement("div");
      top.className = "batch-item-top";
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.className = "batch-item-cb";
      cb.checked = Boolean(item.checked);
      cb.addEventListener("change", () => {
        item.checked = cb.checked;
        syncSelectionUi();
      });

      const fname = document.createElement("span");
      fname.className = "batch-item-name";
      fname.textContent = item.filename;
      fname.title = item.filename;

      const tPill = document.createElement("span");
      if (!item.canUpload) {
        tPill.className = "pill red";
        tPill.textContent = `阻断 (${item.blockingIssues.length})`;
      } else if (item.matchTier === "strong") {
        tPill.className = "pill green";
        tPill.textContent = `强 · ${item.topScore}分`;
      } else if (item.matchTier === "weak") {
        tPill.className = "pill amber";
        tPill.textContent = `弱 · ${item.topScore}分`;
      } else {
        tPill.className = "pill red";
        tPill.textContent = `未匹配 · ${item.topScore}分`;
      }
      top.append(cb, fname, tPill);

      const meta = document.createElement("div");
      meta.className = "batch-item-meta";
      const mParts: string[] = [
        formatBytesShort(item.size),
        `${item.totalChunks}片`
      ];
      if (item.recordCount != null) mParts.push(`${item.recordCount.toLocaleString()}条`);
      if (item.imageCount > 0) mParts.push(`${item.imageCount}图`);
      if (item.missingAttachmentCount > 0) mParts.push(`缺${item.missingAttachmentCount}图`);
      if (item.warningIssues.length > 0) mParts.push(`${item.warningIssues.length}项警告`);
      meta.textContent = mParts.join(" · ");

      row.append(top, meta);

      const hasAnyDs =
        item.writableCandidates.length > 0 || item.fallbackWritableCandidates.length > 0;
      if (item.canUpload && hasAnyDs) {
        const targetRow = document.createElement("div");
        targetRow.className = "batch-item-target";

        const sel = document.createElement("select");
        sel.className = "batch-ds-select";
        sel.disabled = alreadySubmitted;
        const blankOpt = document.createElement("option");
        blankOpt.value = "";
        blankOpt.textContent = "— 暂不上传（未指定数据集）—";
        sel.appendChild(blankOpt);

        if (item.writableCandidates.length > 0) {
          const g1 = document.createElement("optgroup");
          g1.label = `推荐候选 (≥ ${MATCH_THRESHOLDS.weak} 分)`;
          for (const c of item.writableCandidates) {
            const opt = document.createElement("option");
            opt.value = c.datasetId;
            opt.textContent = `${c.datasetName} (${c.score}分)`;
            g1.appendChild(opt);
          }
          sel.appendChild(g1);
        }

        if (item.fallbackWritableCandidates.length > 0) {
          const g2 = document.createElement("optgroup");
          g2.label = `低分兜底 (< ${MATCH_THRESHOLDS.weak} 分 · 需确认)`;
          for (const c of item.fallbackWritableCandidates) {
            const opt = document.createElement("option");
            opt.value = c.datasetId;
            opt.textContent = `${c.datasetName} (低匹配 ${c.score}分)`;
            g2.appendChild(opt);
          }
          sel.appendChild(g2);
        }

        sel.value = item.selectedDatasetId || "";
        const sampleSlot = document.createElement("div");
        sampleSlot.className = "batch-sample-slot";

        const renderSampleSlot = () => {
          sampleSlot.replaceChildren();
          const c = findSelectedCand(item);
          if (!c || c.dataVisibility !== "2") return;
          const seg = document.createElement("div");
          seg.className = "seg-group compact";
          const cBtn = document.createElement("button");
          cBtn.type = "button";
          cBtn.className = `seg-btn ${item.sampleMode === "0" ? "active" : ""}`;
          cBtn.textContent = "内容";
          cBtn.disabled = alreadySubmitted;
          const sBtn = document.createElement("button");
          sBtn.type = "button";
          sBtn.className = `seg-btn ${item.sampleMode === "1" ? "active" : ""}`;
          sBtn.textContent = "样例";
          sBtn.disabled = alreadySubmitted;
          const setS = (next: "0" | "1") => {
            item.sampleMode = next;
            cBtn.classList.toggle("active", next === "0");
            sBtn.classList.toggle("active", next === "1");
          };
          cBtn.addEventListener("click", () => setS("0"));
          sBtn.addEventListener("click", () => setS("1"));
          seg.append(cBtn, sBtn);
          sampleSlot.appendChild(seg);
        };

        let prevVal = sel.value;
        let changeSeq = 0;
        sel.addEventListener("change", async () => {
          const seq = ++changeSeq;
          const nextId = sel.value;
          if (!nextId) {
            item.selectedDatasetId = null;
            item.checked = false;
            prevVal = "";
            renderSampleSlot();
            syncSelectionUi();
            return;
          }
          const lowHit = item.fallbackWritableCandidates.find((c) => c.datasetId === nextId);
          if (lowHit) {
            sel.value = prevVal;
            const ok = await callbacks.confirmAction({
              title: "手动指定低匹配数据集？",
              badge: `${lowHit.score} 分`,
              tone: "warn",
              description: `当前匹配得分仅 ${lowHit.score} 分（低于推荐阈值 ${MATCH_THRESHOLDS.weak} 分），字段可能不兼容。`,
              details: [
                { label: "待传文件", value: item.filename },
                { label: "目标数据集", value: lowHit.datasetName },
                { label: "匹配得分", value: `${lowHit.score} 分（推荐 ≥ ${MATCH_THRESHOLDS.weak} 分）` }
              ],
              options: [
                { value: true, label: "确认指定该数据集", tone: "primary" },
                { value: false, label: "取消，保持原选择", recommended: true }
              ],
              cancelValue: false
            });
            if (!ok || seq !== changeSeq || sel.disabled) return;
            sel.value = nextId;
          }
          item.selectedDatasetId = nextId;
          prevVal = nextId;
          if (!lowHit && item.warningIssues.length === 0) {
            item.checked = true;
          }
          renderSampleSlot();
          syncSelectionUi();
        });

        renderSampleSlot();
        targetRow.append(sel, sampleSlot);
        row.appendChild(targetRow);
      }

      if (item.blockingIssues.length > 0) {
        const note = document.createElement("div");
        note.className = "batch-item-note err";
        note.textContent = `阻断：${item.blockingIssues[0].message}`;
        note.title = item.blockingIssues.map((b) => b.message).join("\n");
        row.appendChild(note);
      } else if (item.warningIssues.length > 0) {
        const note = document.createElement("div");
        note.className = "batch-item-note warn";
        note.textContent = `警告（勾选即知情确认）：${item.warningIssues[0].message}`;
        note.title = item.warningIssues.map((w) => w.message).join("\n");
        row.appendChild(note);
      } else if (item.writableCandidates.length === 0 && item.referenceCandidates.length > 0) {
        const ref = item.referenceCandidates[0];
        const note = document.createElement("div");
        note.className = "batch-item-note warn";
        note.textContent = `全站对照命中「${ref.datasetName}」（当前账号无上传权限）`;
        row.appendChild(note);
      }

      rowControls.push({ item, checkbox: cb, rowEl: row });
      list.appendChild(row);
    }
    wrap.appendChild(list);

    if (skippedTplCount > 0) {
      appendIssues(wrap, [
        {
          code: "MATCH_TEMPLATE_INSPECT_LIMIT",
          severity: "info",
          message: `当前账号共 ${totalWritableCount} 个可写数据集，本次仅拉取前 ${inspectedLimit} 个模板做真实字段打分，其余 ${skippedTplCount} 个仅参与 ID / 文件名 / 名称词比对。`
        }
      ]);
    }

    const actions = document.createElement("div");
    actions.className = "card-actions";
    startBtn.addEventListener("click", async () => {
      if (startBtn.disabled || alreadySubmitted) return;
      const picked: Array<{
        item: BatchMatchItemResult;
        candidate: DatasetCandidate;
        sampleMode: "0" | "1";
      }> = [];
      for (const it of items) {
        if (!it.checked || !it.canUpload) continue;
        const cand = findSelectedCand(it);
        if (!cand) continue;
        picked.push({ item: it, candidate: cand, sampleMode: it.sampleMode === "1" ? "1" : "0" });
      }
      if (picked.length === 0) return;
      const warnFiles = picked.filter((p) => p.item.warningIssues.length > 0);
      const lowFiles = picked.filter((p) => p.candidate.score < MATCH_THRESHOLDS.weak);
      if (warnFiles.length > 0 || lowFiles.length > 0) {
        const details: Array<{ label: string; value: string }> = [
          { label: "上传文件数", value: `${picked.length} 个（批量串行）` }
        ];
        if (warnFiles.length > 0) {
          details.push({ label: "预检警告", value: `${warnFiles.length} 个文件包含警告项` });
        }
        if (lowFiles.length > 0) {
          details.push({
            label: "低匹配指定",
            value: `${lowFiles.length} 个文件低于推荐阈值（< ${MATCH_THRESHOLDS.weak} 分）`
          });
        }
        const ok = await callbacks.confirmAction({
          title: "确认启动批量串行上传？",
          badge: "含风险提示",
          tone: "warn",
          description: "当前勾选列表中包含预检警告或低匹配手动指定的文件，请确认后加入上传队列。",
          details,
          options: [
            { value: true, label: `继续加入上传队列（${picked.length} 个文件）`, tone: "primary" },
            { value: false, label: "取消，返回核对", recommended: true }
          ],
          cancelValue: false
        });
        if (!ok || startBtn.disabled || alreadySubmitted) return;
      }
      startBtn.disabled = true;
      callbacks.onStartBatchUpload?.(picked, data, startBtn);
    });
    actions.appendChild(startBtn);

    if (callbacks.onRepickFile && !alreadySubmitted) {
      const addBtn = document.createElement("button");
      addBtn.type = "button";
      addBtn.className = "btn";
      addBtn.append(createIcon("folder-open", 13), document.createTextNode("重新选择文件"));
      addBtn.addEventListener("click", () => callbacks.onRepickFile?.());
      actions.appendChild(addBtn);
    }
    if (unmatchedCnt > 0 || totalWritableCount === 0) {
      const createLink = document.createElement("a");
      createLink.className = "btn-link-inline";
      createLink.href = `${TARGET_ORIGIN}${TARGET_PATH}/user-info/data-set/datalist`;
      createLink.target = "_blank";
      createLink.rel = "noopener noreferrer";
      createLink.append(document.createTextNode("去平台新建数据集"), createIcon("external-link", 12));
      actions.appendChild(createLink);
    }

    wrap.appendChild(actions);
    syncSelectionUi();
    return wrap;
  }

  if (card.kind === "batch_upload_progress" && data.queue && typeof data.queue === "object") {
    populateBatchUploadProgressCard(wrap, data.queue as BatchUploadQueueSnapshot, callbacks);
    return wrap;
  }

  if (card.kind === "upload_progress" && data.snapshot && typeof data.snapshot === "object") {
    populateUploadProgressCard(wrap, data.snapshot as UploadTaskSnapshot, callbacks);
    return wrap;
  }

  if (card.kind === "diagnostic_notice") {
    const badge = document.createElement("span");
    badge.className = "pill red";
    badge.textContent = `phase ${String(data.phase || "6")}`;
    wrap.appendChild(buildCardTitle("activity", card.title, badge));

    const pairs: Array<[string, string]> = [];
    if (data.fileName) pairs.push(["文件", String(data.fileName)]);
    if (data.fileId) pairs.push(["fileId", String(data.fileId)]);
    if (data.historyRecordId) pairs.push(["历史记录 ID", String(data.historyRecordId)]);
    if (data.failureReason) pairs.push(["失败摘要", String(data.failureReason)]);
    if (pairs.length > 0) wrap.appendChild(createKvGrid(pairs));

    const errItems = Array.isArray(data.errorItems)
      ? (data.errorItems as Array<{
          rowIndex?: string | number | null;
          fieldName?: string | null;
          errorMessage?: string;
        }>)
      : [];
    if (errItems.length > 0) {
      const list = document.createElement("div");
      list.className = "diag-errors";
      for (const item of errItems) {
        const row = document.createElement("div");
        row.className = "diag-err-row";
        const locParts: string[] = [];
        if (item.rowIndex != null && item.rowIndex !== "") locParts.push(`#${item.rowIndex}`);
        if (item.fieldName) locParts.push(`[${item.fieldName}]`);
        if (locParts.length > 0) {
          const loc = document.createElement("span");
          loc.className = "diag-err-loc";
          loc.textContent = locParts.join(" ");
          row.appendChild(loc);
        }
        row.appendChild(document.createTextNode(String(item.errorMessage || "")));
        list.appendChild(row);
      }
      wrap.appendChild(list);
    }

    if (typeof data.logExcerpt === "string" && data.logExcerpt.trim()) {
      const details = document.createElement("details");
      details.className = "diag-log-details";
      const sum = document.createElement("summary");
      sum.textContent = `查看服务端原始解析日志（${data.logExcerpt.length} 字符）`;
      const pre = document.createElement("pre");
      pre.className = "diag-log-pre";
      pre.textContent = data.logExcerpt;
      details.append(sum, pre);
      wrap.appendChild(details);
    }

    if (Array.isArray(data.notes) && data.notes.length > 0) {
      const hint = document.createElement("div");
      hint.className = "field-hint";
      hint.style.marginTop = "7px";
      hint.textContent = data.notes.map(String).join("；");
      wrap.appendChild(hint);
    } else if (!errItems.length && !data.logExcerpt && data.message) {
      const notice = document.createElement("div");
      notice.className = "field-hint";
      notice.textContent = String(data.message);
      wrap.appendChild(notice);
    }
    return wrap;
  }

  if (card.kind === "template_download") {
    const tid = String(data.templateId || "");
    const tname = String(data.templateName || "官方数据模板");
    const did = data.datasetId ? String(data.datasetId) : null;
    const badge = document.createElement("span");
    badge.className = "pill blue";
    badge.textContent = `${Number(data.totalFieldCount || 0)} 字段`;
    wrap.appendChild(buildCardTitle("layout-template", card.title, badge));

    const sec = (data.sections && typeof data.sections === "object"
      ? data.sections
      : {}) as { object?: string[]; operations?: string[]; results?: string[] };
    const reqList = Array.isArray(data.requiredFields) ? data.requiredFields.map(String) : [];

    const pairs: Array<[string, string]> = [
      ["模板名称", `${tname} (${tid})`],
      ...(did ? ([["关联数据集", `${String(data.datasetName || did)} (${did})`]] as Array<[string, string]>) : []),
      ["对象区域", sec.object?.join("、") || "无"],
      ["操作区域", sec.operations?.join("、") || "无"],
      ["结果区域", sec.results?.join("、") || "无"],
      ["必填字段", reqList.length > 0 ? `${reqList.length} 项：${reqList.slice(0, 10).join("、")}${reqList.length > 10 ? "…" : ""}` : "无强制必填项"]
    ];
    wrap.appendChild(createKvGrid(pairs));

    const typeCounts = Array.isArray(data.apiTypeCounts)
      ? (data.apiTypeCounts as Array<{ apiType: number; label: string; count: number }>)
      : [];
    if (typeCounts.length > 0) {
      const chips = document.createElement("div");
      chips.className = "tpl-type-chips";
      for (const tc of typeCounts) {
        const chip = document.createElement("span");
        chip.className = "tpl-type-chip";
        chip.textContent = `t=${tc.apiType} ${tc.label} ×${tc.count}`;
        chips.appendChild(chip);
      }
      wrap.appendChild(chips);
    }

    const fieldPreview = Array.isArray(data.fieldPreview)
      ? (data.fieldPreview as Array<{
          section: string;
          path: string;
          apiType: number;
          typeLabel: string;
          required: boolean;
          unit?: string | null;
        }>)
      : [];
    if (fieldPreview.length > 0) {
      const details = document.createElement("details");
      details.className = "upload-diag-box";
      const sum = document.createElement("summary");
      sum.className = "upload-diag-summary";
      const sl = document.createElement("span");
      sl.className = "upload-diag-summary-left";
      sl.append(createIcon("chevron-right", 12, "svg-ico upload-diag-chev"), document.createTextNode(`展开字段结构预览（前 ${fieldPreview.length} 项）`));
      sum.appendChild(sl);
      const body = document.createElement("div");
      body.className = "upload-diag-body";
      const tw = document.createElement("div");
      tw.className = "upload-diag-table-wrap";
      const tbl = document.createElement("table");
      tbl.className = "upload-diag-table";
      const thead = document.createElement("thead");
      const htr = document.createElement("tr");
      for (const h of ["字段路径", "类型", "必填", "单位"]) {
        const th = document.createElement("th");
        th.textContent = h;
        htr.appendChild(th);
      }
      thead.appendChild(htr);
      tbl.appendChild(thead);
      const tbody = document.createElement("tbody");
      for (const f of fieldPreview) {
        const tr = document.createElement("tr");
        const c1 = document.createElement("td");
        c1.textContent = f.path;
        const c2 = document.createElement("td");
        c2.textContent = `t=${f.apiType} ${f.typeLabel}`;
        const c3 = document.createElement("td");
        c3.textContent = f.required ? "是" : "否";
        if (f.required) c3.className = "diag-st retry";
        const c4 = document.createElement("td");
        c4.textContent = f.unit || "—";
        tr.append(c1, c2, c3, c4);
        tbody.appendChild(tr);
      }
      tbl.appendChild(tbody);
      tw.appendChild(tbl);
      body.appendChild(tw);
      details.append(sum, body);
      wrap.appendChild(details);
    }

    const actions = document.createElement("div");
    actions.className = "card-actions";
    if (callbacks.onDownloadTemplate && tid) {
      const xlsxBtn = document.createElement("button");
      xlsxBtn.type = "button";
      xlsxBtn.className = "btn primary";
      xlsxBtn.append(createIcon("download", 13), document.createTextNode("下载 Excel 模板 (.xlsx)"));
      xlsxBtn.addEventListener("click", () => {
        callbacks.onDownloadTemplate?.({ format: "xlsx", templateId: tid, datasetId: did, templateName: tname }, xlsxBtn);
      });
      const jsonBtn = document.createElement("button");
      jsonBtn.type = "button";
      jsonBtn.className = "btn";
      jsonBtn.append(createIcon("download", 13), document.createTextNode("下载 JSON 模板 (.json)"));
      jsonBtn.addEventListener("click", () => {
        callbacks.onDownloadTemplate?.({ format: "json", templateId: tid, datasetId: did, templateName: tname }, jsonBtn);
      });
      actions.append(xlsxBtn, jsonBtn);
    }
    if (callbacks.onRequestTransformFile) {
      const pickBtn = document.createElement("button");
      pickBtn.type = "button";
      pickBtn.className = "btn";
      pickBtn.append(createIcon("wand", 13), document.createTextNode("转换本地 Excel / CSV"));
      pickBtn.addEventListener("click", () => {
        callbacks.onRequestTransformFile?.({ templateId: tid, datasetId: did });
      });
      actions.appendChild(pickBtn);
    }
    wrap.appendChild(actions);
    return wrap;
  }

  if (card.kind === "draft_preview") {
    const mode = data.mode === "online_form" ? "online_form" : "batch";
    const blocking = (Array.isArray(data.blockingIssues) ? data.blockingIssues : []) as ValidationIssue[];
    const warnings = (Array.isArray(data.warningIssues) ? data.warningIssues : []) as ValidationIssue[];
    const hasDataset = Boolean(data.datasetId && String(data.datasetId).trim() && String(data.datasetId) !== "0");
    let selectedSample: "0" | "1" = data.sampleMode === "1" ? "1" : "0";

    const badge = document.createElement("span");
    badge.className = `pill ${blocking.length > 0 ? "red" : warnings.length > 0 ? "amber" : "green"}`;
    badge.textContent =
      blocking.length > 0
        ? `阻断 ${blocking.length} · 警告 ${warnings.length}`
        : warnings.length > 0
          ? `通过 (${warnings.length} 警告)`
          : mode === "online_form"
            ? "在线填报就绪"
            : "校验通过";
    wrap.appendChild(buildCardTitle("wand", card.title, badge));

    const mappingObj =
      data.appliedMapping && typeof data.appliedMapping === "object"
        ? (data.appliedMapping as Record<string, string>)
        : {};
    const mappedCount = Object.keys(mappingObj).length;
    const unmapped = Array.isArray(data.unmappedHeaders) ? data.unmappedHeaders.map(String) : [];

    const recordCountNum = Number(data.recordCount || 1);
    const totalSourceRowsNum =
      typeof data.totalSourceRows === "number" && Number.isFinite(data.totalSourceRows)
        ? data.totalSourceRows
        : recordCountNum;
    const rowsTruncated = Boolean(data.rowsTruncated || totalSourceRowsNum > recordCountNum);
    const byteLenNum =
      typeof data.batchJsonByteLength === "number" && Number.isFinite(data.batchJsonByteLength)
        ? data.batchJsonByteLength
        : null;
    const isJsonTruncated = Boolean(data.batchJsonTruncated);
    const hasCachedDraft = typeof data.draftArtifactId === "string" && data.draftArtifactId.trim().length > 0;
    const isPreviewOnly = Boolean(data.batchJsonPreviewOnly);

    const pairs: Array<[string, string]> = [
      [
        "草稿模式",
        mode === "online_form"
          ? "单条在线填报（扁平 dataTempJson）"
          : rowsTruncated
            ? `批量上传 JSON（已载入 ${recordCountNum.toLocaleString()} / 真实共 ${totalSourceRowsNum.toLocaleString()} 行 · 已阻断）`
            : `批量上传 JSON（${recordCountNum.toLocaleString()} 条记录${byteLenNum ? ` · ${formatBytesShort(byteLenNum)}` : ""}）`
      ],
      ["目标数据集", hasDataset ? `${String(data.datasetName || data.datasetId)} (${String(data.datasetId)})` : "未选定（请先选择数据集）"],
      ["绑定模板", `${String(data.templateName || "")} (${String(data.templateId || "")})`],
      [
        "建议文件名",
        `${String(data.suggestedFileName || "draft.json")}${hasCachedDraft ? "（完整正文已缓存）" : isPreviewOnly ? "（仅预览片段）" : ""}`
      ]
    ];
    if (mappedCount > 0 || unmapped.length > 0) {
      pairs.push(["列映射情况", `已匹配 ${mappedCount} 列${unmapped.length > 0 ? ` · 未匹配 ${unmapped.length} 列` : ""}`]);
    }
    const refAtt = Array.isArray(data.referencedAttachments) ? data.referencedAttachments : [];
    const missAtt = Array.isArray(data.missingAttachments) ? data.missingAttachments : [];
    if (refAtt.length > 0 || Number(data.zipAttachmentCount || 0) > 0) {
      pairs.push([
        "附件与影像",
        `引用 ${refAtt.length} 个${missAtt.length > 0 ? `（缺失 ${missAtt.length} 个）` : ""}${data.hasZipAttachments ? ` · 源包内含 ${Number(data.zipAttachmentCount)} 个附件` : ""}`
      ]);
    }
    wrap.appendChild(createKvGrid(pairs));

    if (data.hasSampleToggle) {
      const segLabel = document.createElement("div");
      segLabel.className = "field-hint";
      segLabel.style.marginTop = "8px";
      segLabel.textContent = "写入 / 提交位置：";
      const seg = document.createElement("div");
      seg.className = "seg-group";
      const cBtn = document.createElement("button");
      cBtn.type = "button";
      cBtn.className = `seg-btn ${selectedSample === "0" ? "active" : ""}`;
      cBtn.textContent = "内容数据";
      const sBtn = document.createElement("button");
      sBtn.type = "button";
      sBtn.className = `seg-btn ${selectedSample === "1" ? "active" : ""}`;
      sBtn.textContent = "样例数据";
      const setSample = (next: "0" | "1") => {
        selectedSample = next;
        data.sampleMode = next;
        cBtn.classList.toggle("active", next === "0");
        sBtn.classList.toggle("active", next === "1");
      };
      cBtn.addEventListener("click", () => setSample("0"));
      sBtn.addEventListener("click", () => setSample("1"));
      seg.append(cBtn, sBtn);
      wrap.append(segLabel, seg);
    }

    if (data.isLargeProd) {
      appendIssues(wrap, [
        {
          code: "PROD_DRAFT_NOTICE",
          severity: "warning",
          message: `目标数据集已有 ${Number(data.dataCount).toLocaleString()} 条正式数据；自动暂存（dataTempStorage）仅影响个人表单草稿，测试提交请优先使用「样例数据」。`
        }
      ]);
    }

    appendIssues(wrap, [...blocking.slice(0, 12), ...warnings.slice(0, 10)]);

    // Pure-text JSON preview with toggle (batch envelope vs flat dataTempJson)
    const previewTabs = document.createElement("div");
    previewTabs.className = "draft-preview-bar";
    let viewKind: "flat" | "batch" = mode === "online_form" ? "flat" : "batch";
    const tabBatch = document.createElement("button");
    tabBatch.type = "button";
    tabBatch.className = `draft-tab ${viewKind === "batch" ? "active" : ""}`;
    tabBatch.textContent = "批量 JSON 预览";
    const tabFlat = document.createElement("button");
    tabFlat.type = "button";
    tabFlat.className = `draft-tab ${viewKind === "flat" ? "active" : ""}`;
    tabFlat.textContent = "扁平 dataTempJson（第 1 条）";
    previewTabs.append(tabBatch, tabFlat);

    const previewDetails = document.createElement("details");
    previewDetails.className = "upload-diag-box";
    previewDetails.open = true;
    const pSum = document.createElement("summary");
    pSum.className = "upload-diag-summary";
    const pLeft = document.createElement("span");
    pLeft.className = "upload-diag-summary-left";
    pLeft.append(createIcon("chevron-right", 12, "svg-ico upload-diag-chev"), document.createTextNode("草稿纯文本预览（人工审核）"));
    pSum.appendChild(pLeft);
    const pBody = document.createElement("div");
    pBody.className = "upload-diag-body";
    const pre = document.createElement("pre");
    pre.className = "draft-json-pre";
    const renderPreText = () => {
      if (viewKind === "flat") {
        const flatText = JSON.stringify(data.firstFlatDataTempJson || {}, null, 2);
        pre.textContent = flatText.length > 6000 ? `${flatText.slice(0, 6000)}\n/* …已截断预览，导出/暂存含完整内容… */` : flatText;
      } else {
        const raw = String(data.batchJsonText || "{}");
        const suffix =
          isPreviewOnly || raw.length > 6000
            ? hasCachedDraft
              ? "\n/* …仅展示预览片段，导出 / 打包 / 上传将从本地 CacheStorage 读取完整无损 JSON… */"
              : "\n/* …仅保留预览片段，请重新转换源文件获取完整 JSON… */"
            : "";
        pre.textContent = (raw.length > 6000 ? raw.slice(0, 6000) : raw) + suffix;
      }
    };
    tabBatch.addEventListener("click", () => {
      viewKind = "batch";
      tabBatch.classList.add("active");
      tabFlat.classList.remove("active");
      renderPreText();
    });
    tabFlat.addEventListener("click", () => {
      viewKind = "flat";
      tabFlat.classList.add("active");
      tabBatch.classList.remove("active");
      renderPreText();
    });
    renderPreText();
    pBody.append(previewTabs, pre);
    previewDetails.append(pSum, pBody);
    wrap.appendChild(previewDetails);

    // Explicit HITL review acknowledgment checkbox before remote writes/submit
    let reviewed = false;
    const ackLabel = document.createElement("label");
    ackLabel.className = "ack-label";
    const ackBox = document.createElement("input");
    ackBox.type = "checkbox";
    ackLabel.append(ackBox, document.createTextNode("我已人工审核草稿字段与脱敏内容，允许执行所点写入/提交操作"));
    wrap.appendChild(ackLabel);

    const statusLine = document.createElement("div");
    statusLine.className = "draft-action-status";
    statusLine.hidden = true;

    // Group 1: Local export & batch upload staging
    const actionsExport = document.createElement("div");
    actionsExport.className = "card-actions";

    if (callbacks.onExportDraftJson) {
      const expJsonBtn = document.createElement("button");
      expJsonBtn.type = "button";
      expJsonBtn.className = "btn";
      expJsonBtn.disabled = isJsonTruncated;
      if (isJsonTruncated) expJsonBtn.title = "草稿超出上限且写入缓存失败，禁止导出残缺 JSON";
      expJsonBtn.append(createIcon("download", 13), document.createTextNode("导出 .json"));
      expJsonBtn.addEventListener("click", () => callbacks.onExportDraftJson?.(data, statusLine, expJsonBtn));
      actionsExport.appendChild(expJsonBtn);
    }

    if (callbacks.onExportDraftZip) {
      const expZipBtn = document.createElement("button");
      expZipBtn.type = "button";
      expZipBtn.className = "btn";
      expZipBtn.disabled = isJsonTruncated;
      if (isJsonTruncated) expZipBtn.title = "草稿超出上限且写入缓存失败，禁止打包残缺 JSON";
      expZipBtn.append(createIcon("file-archive", 13), document.createTextNode(data.hasZipAttachments ? "重打包 .zip（含源图）" : "打包导出 .zip"));
      expZipBtn.addEventListener("click", () => callbacks.onExportDraftZip?.(data, expZipBtn, statusLine));
      actionsExport.appendChild(expZipBtn);
    }

    let stageBtn: HTMLButtonElement | null = null;
    if (callbacks.onStageDraftForUpload && hasDataset) {
      stageBtn = document.createElement("button");
      stageBtn.type = "button";
      stageBtn.className = mode === "batch" ? "btn primary" : "btn";
      stageBtn.disabled = !reviewed || blocking.length > 0 || isJsonTruncated;
      stageBtn.append(createIcon("upload-cloud", 13), document.createTextNode("转入分片上传"));
      stageBtn.addEventListener("click", () => {
        if (!stageBtn || stageBtn.disabled) return;
        callbacks.onStageDraftForUpload?.(data, stageBtn, statusLine);
      });
      actionsExport.appendChild(stageBtn);
    }

    // Group 2: Native online form storage & attachment upload
    const actionsForm = document.createElement("div");
    actionsForm.className = "card-actions draft-form-actions";

    let tempBtn: HTMLButtonElement | null = null;
    if (callbacks.onSaveAutoTempDraft && hasDataset) {
      tempBtn = document.createElement("button");
      tempBtn.type = "button";
      tempBtn.className = mode === "online_form" ? "btn primary" : "btn";
      tempBtn.disabled = !reviewed;
      tempBtn.title = "写入 POST /dynamics/dataTempStorage，刷新页面即可触发官网原生回填";
      tempBtn.append(createIcon("save", 13), document.createTextNode("写入官网自动暂存"));
      tempBtn.addEventListener("click", () => {
        if (!tempBtn || tempBtn.disabled) return;
        callbacks.onSaveAutoTempDraft?.(data, statusLine, tempBtn);
      });
      actionsForm.appendChild(tempBtn);
    }

    let attBtn: HTMLButtonElement | null = null;
    if (callbacks.onUploadFormAttachment) {
      attBtn = document.createElement("button");
      attBtn.type = "button";
      attBtn.className = "btn";
      attBtn.title = "选择单个附件上传至 POST /dynamics/common/upload 获取服务端 fileName";
      attBtn.append(createIcon("paperclip", 13), document.createTextNode("上传表单附件"));
      attBtn.addEventListener("click", () => {
        if (!attBtn) return;
        callbacks.onUploadFormAttachment?.(data, statusLine, attBtn);
      });
      actionsForm.appendChild(attBtn);
    }

    let manualBtn: HTMLButtonElement | null = null;
    if (callbacks.onSaveManualFormDraft && hasDataset) {
      manualBtn = document.createElement("button");
      manualBtn.type = "button";
      manualBtn.className = "btn";
      manualBtn.disabled = !reviewed;
      manualBtn.title = "调用 POST /dynamics/business/StorageBusinessData 手动暂存第 1 条";
      manualBtn.append(createIcon("file-text", 13), document.createTextNode("手动暂存"));
      manualBtn.addEventListener("click", () => {
        if (!manualBtn || manualBtn.disabled) return;
        callbacks.onSaveManualFormDraft?.(data, selectedSample, statusLine, manualBtn);
      });
      actionsForm.appendChild(manualBtn);
    }

    let submitBtn: HTMLButtonElement | null = null;
    if (callbacks.onSubmitOnlineForm && hasDataset) {
      submitBtn = document.createElement("button");
      submitBtn.type = "button";
      submitBtn.className = "btn danger";
      submitBtn.disabled = !reviewed || blocking.length > 0;
      submitBtn.title = "显式提交第 1 条记录至 POST /dynamics/business";
      submitBtn.append(createIcon("shield-check", 13), document.createTextNode("直接提交单条"));
      submitBtn.addEventListener("click", () => {
        if (!submitBtn || submitBtn.disabled) return;
        callbacks.onSubmitOnlineForm?.(data, selectedSample, statusLine, submitBtn);
      });
      actionsForm.appendChild(submitBtn);
    }

    ackBox.addEventListener("change", () => {
      reviewed = ackBox.checked;
      if (stageBtn) stageBtn.disabled = !reviewed || blocking.length > 0 || isJsonTruncated;
      if (tempBtn) tempBtn.disabled = !reviewed;
      if (manualBtn) manualBtn.disabled = !reviewed;
      if (submitBtn) submitBtn.disabled = !reviewed || blocking.length > 0;
    });

    wrap.appendChild(actionsExport);
    if (actionsForm.childElementCount > 0) wrap.appendChild(actionsForm);
    wrap.appendChild(statusLine);
    return wrap;
  }

  if (card.kind === "download_artifact" && data.artifact && typeof data.artifact === "object") {
    const art = data.artifact as DownloadArtifactMeta;
    const isZip = art.fileName.toLowerCase().endsWith(".zip") || art.mimeType === "application/zip";
    const tone =
      art.failedCount > 0 && art.okCount === 0 && art.fallbackCount === 0
        ? "red"
        : art.failedCount > 0 || art.fallbackCount > 0
          ? "amber"
          : "green";
    const pillText =
      art.failedCount > 0
        ? `成功 ${art.okCount + art.fallbackCount} · 失败 ${art.failedCount}`
        : art.fallbackCount > 0
          ? `含 ${art.fallbackCount} 项降级`
          : "已就绪";

    const row = document.createElement("div");
    row.className = "dl-artifact-row";

    const icoWrap = document.createElement("div");
    icoWrap.className = "dl-artifact-ico";
    icoWrap.appendChild(createIcon(isZip ? "file-archive" : "file-text", 19));

    const info = document.createElement("div");
    info.className = "dl-artifact-info";

    const titleLine = document.createElement("div");
    titleLine.className = "dl-artifact-title-line";
    const nameEl = document.createElement("span");
    nameEl.className = "dl-artifact-name";
    nameEl.textContent = art.fileName;
    nameEl.title = art.fileName;
    const pill = document.createElement("span");
    pill.className = `pill ${tone}`;
    pill.textContent = pillText;
    titleLine.append(nameEl, pill);

    const metaLine = document.createElement("div");
    metaLine.className = "dl-artifact-meta";
    const savedRatio =
      art.rawByteLength > art.byteLength && isZip
        ? `（原 ${formatBytesShort(art.rawByteLength)}）`
        : "";
    metaLine.textContent = `${art.fileCount} 个文件 · ${formatBytesShort(art.byteLength)}${savedRatio}`;

    info.append(titleLine, metaLine);

    const dlBtn = document.createElement("button");
    dlBtn.type = "button";
    dlBtn.className = "btn primary dl-artifact-btn";
    dlBtn.append(createIcon("download", 13), document.createTextNode(isZip ? "下载 ZIP" : "下载文件"));

    row.append(icoWrap, info, dlBtn);
    wrap.appendChild(row);

    if (art.summaryText) {
      const sumLine = document.createElement("div");
      sumLine.className = "dl-artifact-summary";
      sumLine.textContent = art.summaryText;
      wrap.appendChild(sumLine);
    }

    const statusLine = document.createElement("div");
    statusLine.className = "draft-action-status";
    statusLine.hidden = true;
    wrap.appendChild(statusLine);

    dlBtn.addEventListener("click", () => {
      if (dlBtn.disabled) return;
      callbacks.onDownloadCachedArtifact?.(art, statusLine, dlBtn);
    });

    const items = Array.isArray(art.items) ? art.items : [];
    if (items.length > 0) {
      const details = document.createElement("details");
      details.className = "upload-diag-box";
      const sum = document.createElement("summary");
      sum.className = "upload-diag-summary";
      const sl = document.createElement("span");
      sl.className = "upload-diag-summary-left";
      sl.append(
        createIcon("chevron-right", 12, "svg-ico upload-diag-chev"),
        document.createTextNode(
          `查看包内文件清单（${art.truncatedItems ? `前 ${items.length} 项，完整见 _manifest.json` : `共 ${items.length} 项`}）`
        )
      );
      sum.appendChild(sl);

      const body = document.createElement("div");
      body.className = "upload-diag-body";
      const tw = document.createElement("div");
      tw.className = "upload-diag-table-wrap";
      const tbl = document.createElement("table");
      tbl.className = "upload-diag-table";
      const thead = document.createElement("thead");
      const htr = document.createElement("tr");
      for (const h of ["文件名", "大小", "状态"]) {
        const th = document.createElement("th");
        th.textContent = h;
        htr.appendChild(th);
      }
      thead.appendChild(htr);
      tbl.appendChild(thead);

      const tbody = document.createElement("tbody");
      for (const it of items) {
        const tr = document.createElement("tr");
        const cName = document.createElement("td");
        cName.textContent = it.fileName;
        cName.title = it.note ? `${it.fileName}\n${it.note}` : it.fileName;
        cName.style.maxWidth = "210px";
        cName.style.overflow = "hidden";
        cName.style.textOverflow = "ellipsis";
        const cSize = document.createElement("td");
        cSize.textContent = it.byteLength > 0 ? formatBytesShort(it.byteLength) : "—";
        const cSt = document.createElement("td");
        cSt.className = `diag-st ${it.status === "ok" ? "ok" : it.status === "fallback" ? "retry" : "failed"}`;
        cSt.textContent = it.status === "ok" ? "成功" : it.status === "fallback" ? "降级JSON" : "失败";
        if (it.note) cSt.title = it.note;
        tr.append(cName, cSize, cSt);
        tbody.appendChild(tr);
      }
      tbl.appendChild(tbody);
      tw.appendChild(tbl);
      body.appendChild(tw);
      details.append(sum, body);
      wrap.appendChild(details);
    }

    return wrap;
  }

  if (card.kind === "page_navigation") {
    const rawList = Array.isArray(data.candidates) ? (data.candidates as PlatformNavCandidate[]) : [];
    const safeCandidates: PlatformNavCandidate[] = [];
    for (const item of rawList) {
      if (!item || typeof item !== "object") continue;
      const checked = validatePlatformNavUrl(String(item.url || item.fullPath || ""));
      if (!checked.ok) continue;
      safeCandidates.push({
        ...item,
        url: checked.url,
        fullPath: checked.fullPath,
        routePath: checked.routePath
      });
      if (safeCandidates.length >= MAX_NAV_CANDIDATES) break;
    }

    const fallbackUsed = Boolean(data.fallbackUsed);
    const countPill = document.createElement("span");
    countPill.className = `pill ${fallbackUsed ? "amber" : "blue"}`;
    countPill.textContent = fallbackUsed
      ? `兜底入口 · ${safeCandidates.length} 项`
      : `${safeCandidates.length} 个候选`;
    wrap.appendChild(buildCardTitle("compass", card.title || "候选跳转页面", countPill));

    const summaryNote = typeof data.summaryNote === "string" ? data.summaryNote.trim() : "";
    if (summaryNote) {
      const noteEl = document.createElement("div");
      noteEl.className = "nav-summary-note";
      noteEl.append(createIcon("info", 13), document.createTextNode(summaryNote));
      wrap.appendChild(noteEl);
    }

    const statusLine = document.createElement("div");
    statusLine.className = "nav-status-line";
    statusLine.hidden = true;

    const listEl = document.createElement("div");
    listEl.className = "nav-cand-list";

    const liveHref = typeof window !== "undefined" ? window.location.href : "";
    const kindIcon = (kind: PlatformNavCandidate["kind"]): IconName => {
      if (kind === "dataset") return "database";
      if (kind === "template") return "layout-template";
      if (kind === "search") return "search";
      return "compass";
    };

    for (const cand of safeCandidates) {
      const isCur = liveHref ? isSamePlatformLocation(liveHref, cand.url) : Boolean(cand.isCurrent);
      const row = document.createElement("div");
      row.className = "nav-cand-row";
      row.dataset.navUrl = cand.url;
      if (isCur) row.classList.add("is-current");
      if (cand.accessStatus === "restricted") row.classList.add("is-restricted");
      if (cand.accessStatus === "login_required") row.classList.add("is-login-req");

      const mainBtn = document.createElement("button");
      mainBtn.type = "button";
      mainBtn.className = "nav-cand-main";
      mainBtn.title = `点击在当前窗口前往：${cand.title}`;

      const body = document.createElement("div");
      body.className = "nav-cand-body";

      const head = document.createElement("div");
      head.className = "nav-cand-head";
      head.appendChild(createIcon(kindIcon(cand.kind), 13, "svg-ico nav-cand-ico"));

      const titleSpan = document.createElement("span");
      titleSpan.className = "nav-cand-title";
      titleSpan.textContent = cand.title;
      head.appendChild(titleSpan);

      const curBadge = document.createElement("span");
      curBadge.className = "nav-badge current";
      curBadge.textContent = "当前页";
      curBadge.hidden = !isCur;
      head.appendChild(curBadge);

      if (cand.accessStatus === "login_required") {
        const authBadge = document.createElement("span");
        authBadge.className = "nav-badge auth";
        authBadge.textContent = cand.accessNote || "需先登录";
        head.appendChild(authBadge);
      } else if (cand.accessStatus === "restricted") {
        const restBadge = document.createElement("span");
        restBadge.className = "nav-badge restricted";
        restBadge.textContent = cand.accessNote || "当前账号未授权";
        head.appendChild(restBadge);
      }

      const modEl = document.createElement("div");
      modEl.className = "nav-cand-module";
      modEl.textContent = cand.entityLabel ? `${cand.module} · ${cand.entityLabel}` : cand.module;

      const reasonEl = document.createElement("div");
      reasonEl.className = "nav-cand-reason";
      reasonEl.textContent = cand.reason;

      body.append(head, modEl, reasonEl);

      const goWrap = document.createElement("span");
      goWrap.className = "nav-cand-go";
      const goText = document.createElement("span");
      goText.className = "nav-cand-go-text";
      goText.textContent = isCur ? "当前页" : "前往";
      goWrap.append(goText, createIcon("arrow-right", 12));

      mainBtn.append(body, goWrap);
      mainBtn.addEventListener("click", async () => {
        if (mainBtn.disabled) return;
        if (cand.accessStatus === "restricted") {
          const ok = await callbacks.confirmAction({
            title: "尝试打开未授权页面？",
            badge: cand.accessNote || "权限受限",
            tone: "warn",
            description: "该页面在当前账号菜单中未见授权，打开后可能无法访问或被平台重定向。",
            details: [
              { label: "目标页面", value: cand.title },
              { label: "所属模块", value: cand.entityLabel ? `${cand.module} · ${cand.entityLabel}` : cand.module },
              { label: "目标地址", value: cand.url }
            ],
            options: [
              { value: true, label: "仍在当前窗口尝试打开", tone: "primary" },
              { value: false, label: "取消跳转", recommended: true }
            ],
            cancelValue: false
          });
          if (!ok || mainBtn.disabled) return;
        }
        callbacks.onNavigatePlatform?.(cand, {
          openInNewTab: false,
          statusEl: statusLine,
          buttonEl: mainBtn
        });
      });

      const extBtn = document.createElement("button");
      extBtn.type = "button";
      extBtn.className = "nav-cand-ext";
      extBtn.title = `在新标签页打开「${cand.title}」`;
      extBtn.setAttribute("aria-label", `在新标签页打开 ${cand.title}`);
      extBtn.appendChild(createIcon("external-link", 13));
      extBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        callbacks.onNavigatePlatform?.(cand, {
          openInNewTab: true,
          statusEl: statusLine,
          buttonEl: extBtn
        });
      });

      row.append(mainBtn, extBtn);
      listEl.appendChild(row);
    }

    if (safeCandidates.length === 0) {
      const emptyEl = document.createElement("div");
      emptyEl.className = "field-hint";
      emptyEl.textContent = "暂无可跳转的平台同源候选页面。";
      listEl.appendChild(emptyEl);
    }

    wrap.append(listEl, statusLine);
    return wrap;
  }

  if (card.kind === "template_design_draft" && data.ir && typeof data.ir === "object") {
    const draftIr: TemplateDesignDraftIR = structuredClone(data.ir as TemplateDesignDraftIR);
    const compiledInit = compileTemplateDesignIR(draftIr);
    const stats = compiledInit.stats;
    const tagOptions = Array.isArray(data.tagOptions)
      ? (data.tagOptions as Array<{ id: string; name: string; label: string; path?: string }>)
      : [];
    const nameCheck = data.nameCheck as
      | { templateName?: string; available?: boolean | null; message?: string }
      | null
      | undefined;

    const isFrag = draftIr.templateType === "1";
    const isEditMode = Boolean(draftIr.templateId);
    const savedTemplateId = typeof data.savedTemplateId === "string" ? data.savedTemplateId : "";
    const isSaved = Boolean(savedTemplateId);
    const headPill = document.createElement("span");
    let syncDirectBtnLabel = () => {};
    const syncHeadPill = () => {
      if (isSaved) {
        headPill.className = "pill green";
        headPill.textContent = `${isEditMode ? "已保存修改" : "已创建"} · ${stats.leafFields} 字段`;
      } else {
        headPill.className = `pill ${draftIr.visibility === "0" ? "amber" : isEditMode ? "blue" : "green"}`;
        headPill.textContent = `${isEditMode ? "编辑模式 · " : ""}${
          draftIr.visibility === "0" ? "公开 · 需审核" : "私有 · 免审核"
        } · ${stats.leafFields} 字段`;
      }
      syncDirectBtnLabel();
    };
    syncHeadPill();
    wrap.appendChild(
      buildCardTitle(
        isSaved ? "check-circle" : "layout-template",
        isEditMode
          ? isFrag
            ? "编辑模板片段草案"
            : "编辑数据模板草案"
          : isFrag
            ? "模板片段草案"
            : "数据模板草案",
        headPill
      )
    );

    if (Array.isArray(draftIr.similarTemplates) && draftIr.similarTemplates.length > 0) {
      const simBox = document.createElement("div");
      simBox.className = "nav-summary-note";
      const simNames = draftIr.similarTemplates
        .slice(0, 3)
        .map((s) => `「${s.templateName}」`)
        .join("、");
      simBox.append(
        createIcon("info", 13),
        document.createTextNode(`模板库查重提醒：发现相似模板 ${simNames}，建议确认无需直接复用后再创建。`)
      );
      wrap.appendChild(simBox);
    }

    if (Array.isArray(draftIr.reusedFragments) && draftIr.reusedFragments.length > 0) {
      const fragRow = document.createElement("div");
      fragRow.className = "tpl-frag-chips";
      const lbl = document.createElement("span");
      lbl.className = "tpl-frag-label";
      lbl.textContent = "已参考片段：";
      fragRow.appendChild(lbl);
      for (const fg of draftIr.reusedFragments.slice(0, 5)) {
        const chip = document.createElement("span");
        chip.className = "pill blue";
        chip.textContent = fg.templateName;
        fragRow.appendChild(chip);
      }
      wrap.appendChild(fragRow);
    }

    const syncMetaToHost = () => {
      data.ir = structuredClone(draftIr);
      callbacks.onUpdateTemplateDraftMeta?.(structuredClone(draftIr));
    };

    // Compact editable Step 1 metadata strip
    const metaGrid = document.createElement("div");
    metaGrid.className = "tpl-design-meta";

    const nameRow = document.createElement("label");
    nameRow.className = "tpl-meta-field";
    const nameLbl = document.createElement("span");
    nameLbl.className = "tpl-meta-lbl";
    nameLbl.textContent = isFrag ? "片段名称 *" : "模板名称 *";
    const nameInp = document.createElement("input");
    nameInp.type = "text";
    nameInp.className = "text-input tpl-meta-input";
    nameInp.maxLength = 50;
    nameInp.value = draftIr.templateName || "";
    nameInp.placeholder = "请输入名称（≤ 50 字）";
    nameInp.addEventListener("input", () => {
      draftIr.templateName = nameInp.value.trim();
      syncMetaToHost();
    });
    nameRow.append(nameLbl, nameInp);
    metaGrid.appendChild(nameRow);

    if (nameCheck && nameCheck.available === false && nameCheck.templateName === draftIr.templateName) {
      const dupHint = document.createElement("div");
      dupHint.className = "field-hint";
      dupHint.style.color = "var(--err-fg, #b91c1c)";
      dupHint.textContent = `重名提醒：${nameCheck.message || "该名称已存在，请在上方修改模板名称。"}`;
      metaGrid.appendChild(dupHint);
    }

    if (!isFrag) {
      const tagRow = document.createElement("label");
      tagRow.className = "tpl-meta-field";
      const tagLbl = document.createElement("span");
      tagLbl.className = "tpl-meta-lbl";
      tagLbl.textContent = "模板标签 *";
      const tagSel = document.createElement("select");
      tagSel.className = "select-input tpl-meta-input";
      const blankOpt = document.createElement("option");
      blankOpt.value = "";
      blankOpt.textContent = tagOptions.length > 0 ? "请选择模板标签…" : "请进入第 1 步页面选择标签";
      tagSel.appendChild(blankOpt);
      for (const opt of tagOptions) {
        const o = document.createElement("option");
        o.value = opt.id;
        o.textContent = opt.label || `${opt.name}-通用`;
        if (opt.path) o.title = opt.path;
        tagSel.appendChild(o);
      }
      if (draftIr.directoryId && tagOptions.some((o) => o.id === draftIr.directoryId)) {
        tagSel.value = draftIr.directoryId;
      } else if (draftIr.directoryId && draftIr.directoryName) {
        const customOpt = document.createElement("option");
        customOpt.value = draftIr.directoryId;
        customOpt.textContent = `${draftIr.directoryName}-通用`;
        tagSel.appendChild(customOpt);
        tagSel.value = draftIr.directoryId;
      }
      tagSel.addEventListener("change", () => {
        draftIr.directoryId = tagSel.value;
        const found = tagOptions.find((o) => o.id === tagSel.value);
        draftIr.directoryName = found ? found.name : "";
        syncMetaToHost();
      });
      tagRow.append(tagLbl, tagSel);
      metaGrid.appendChild(tagRow);
    }

    const visRow = document.createElement("div");
    visRow.className = "tpl-meta-inline";
    const visGroup = document.createElement("div");
    visGroup.className = "stream-speed-seg";
    const makeVisBtn = (val: "1" | "0", text: string) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = `stream-speed-btn ${draftIr.visibility === val ? "active" : ""}`.trim();
      b.textContent = text;
      b.addEventListener("click", () => {
        draftIr.visibility = val;
        privBtn.classList.toggle("active", val === "1");
        pubBtn.classList.toggle("active", val === "0");
        syncHeadPill();
        syncMetaToHost();
      });
      return b;
    };
    const privBtn = makeVisBtn("1", "私有");
    const pubBtn = makeVisBtn("0", "公开");
    visGroup.append(privBtn, pubBtn);

    const consentWrap = document.createElement("label");
    consentWrap.className = "tpl-consent-chk";
    const consentChk = document.createElement("input");
    consentChk.type = "checkbox";
    consentChk.checked = draftIr.isConsent !== "0";
    consentChk.addEventListener("change", () => {
      draftIr.isConsent = consentChk.checked ? "1" : "0";
      syncMetaToHost();
    });
    consentWrap.append(consentChk, document.createTextNode("同意发布至大数据中心"));
    visRow.append(visGroup, consentWrap);
    metaGrid.appendChild(visRow);

    const descRow = document.createElement("label");
    descRow.className = "tpl-meta-field";
    const descLbl = document.createElement("span");
    descLbl.className = "tpl-meta-lbl";
    descLbl.textContent = "模板说明";
    const descInp = document.createElement("input");
    descInp.type = "text";
    descInp.className = "text-input tpl-meta-input";
    descInp.maxLength = 200;
    descInp.value = draftIr.templateDescription || "";
    descInp.placeholder = "可选简介（≤ 200 字）";
    descInp.addEventListener("input", () => {
      draftIr.templateDescription = descInp.value.trim();
      syncMetaToHost();
    });
    descRow.append(descLbl, descInp);
    metaGrid.appendChild(descRow);

    wrap.appendChild(metaGrid);

    // Human-readable Chinese collapsible field tree
    const treeWrap = document.createElement("div");
    treeWrap.className = "tpl-tree-wrap";

    const renderFieldList = (fields: TemplateDesignFieldIR[], ul: HTMLUListElement, depth: number) => {
      for (const f of fields) {
        const li = document.createElement("li");
        li.className = "tpl-tree-item";

        const row = document.createElement("div");
        row.className = "tpl-tree-row";
        const nm = document.createElement("span");
        nm.className = "tpl-tree-name";
        nm.textContent = f.name;
        if (f.r) {
          const star = document.createElement("span");
          star.className = "tpl-req-star";
          star.textContent = " *";
          star.title = "必填";
          nm.appendChild(star);
        }

        const badge = document.createElement("span");
        badge.className = `tpl-type-tag t-${f.t >= 7 ? "group" : "leaf"}`;
        let tagText = TEMPLATE_WIDGET_LABELS[f.t] || `t=${f.t}`;
        if (f.t === 3) tagText = f.rangeMode === 1 ? "误差 ±" : "范围 ~";
        if ((f.t === 4 || f.t === 5) && f.multi) tagText += "·多";
        badge.textContent = tagText;

        row.append(nm, badge);

        if (f.unit) {
          const u = document.createElement("span");
          u.className = "tpl-tree-extra";
          u.textContent = f.unit;
          row.appendChild(u);
        }
        if (f.t === 6) {
          const opts = [
            ...(f.options || []),
            ...(f.optionGroups || []).map((g) => `${g.name}(${g.items.length})`)
          ];
          if (opts.length > 0) {
            const oEl = document.createElement("span");
            oEl.className = "tpl-tree-extra";
            oEl.textContent = opts.slice(0, 4).join(" / ") + (opts.length > 4 ? ` +${opts.length - 4}` : "");
            row.appendChild(oEl);
          }
        }
        li.appendChild(row);

        const nested =
          f.t === 7 && f.item
            ? [f.item]
            : f.t === 8
              ? f.columns
              : f.t === 9
                ? f.children
                : f.t === 10
                  ? f.choices
                  : undefined;
        if (nested && nested.length > 0 && depth < 5) {
          const subUl = document.createElement("ul");
          subUl.className = "tpl-tree-list nested";
          renderFieldList(nested, subUl, depth + 1);
          li.appendChild(subUl);
        }
        ul.appendChild(li);
      }
    };

    const sections = isFrag
      ? draftIr.templatePart
        ? [draftIr.templatePart]
        : []
      : [
          ...(draftIr.object ? [draftIr.object] : []),
          ...(draftIr.operations || []),
          ...(draftIr.results || [])
        ];

    sections.forEach((sec, idx) => {
      const det = document.createElement("details");
      det.className = "tpl-sec-details";
      det.open = stats.leafFields <= 32 || idx === 0;
      const sum = document.createElement("summary");
      sum.className = "tpl-sec-summary";
      const left = document.createElement("span");
      left.className = "tpl-sec-title";
      left.append(createIcon("chevron-right", 12, "svg-ico upload-diag-chev"), document.createTextNode(sec.label));
      const cnt = document.createElement("span");
      cnt.className = "tpl-sec-count";
      cnt.textContent = `${sec.fields.length} 项`;
      sum.append(left, cnt);
      const ul = document.createElement("ul");
      ul.className = "tpl-tree-list";
      renderFieldList(sec.fields, ul, 0);
      det.append(sum, ul);
      treeWrap.appendChild(det);
    });
    wrap.appendChild(treeWrap);

    if (Array.isArray(draftIr.suggestions) && draftIr.suggestions.length > 0) {
      const tipBox = document.createElement("div");
      tipBox.className = "tpl-suggest-hint";
      tipBox.textContent = `可直接回复继续微调：${draftIr.suggestions.join(" · ")}`;
      wrap.appendChild(tipBox);
    }

    const statusLine = document.createElement("div");
    statusLine.className = `nav-status-line ${isSaved ? "ok" : ""}`.trim();
    if (isSaved) {
      statusLine.hidden = false;
      statusLine.textContent = isEditMode
        ? `已保存模板修改（templateId: ${savedTemplateId}）。`
        : `已一键直建成功（templateId: ${savedTemplateId}）。`;
    } else {
      statusLine.hidden = true;
    }

    const actionRow = document.createElement("div");
    actionRow.className = "card-actions";

    const directBtn = document.createElement("button");
    directBtn.type = "button";
    directBtn.className = "btn primary";
    directBtn.disabled = isSaved;
    syncDirectBtnLabel = () => {
      const lbl = isSaved
        ? isEditMode
          ? "已保存模板修改"
          : "已创建模板"
        : isEditMode
          ? isFrag
            ? "保存片段修改"
            : "保存模板修改"
          : draftIr.visibility === "0"
            ? isFrag
              ? "直建片段并提审"
              : "直建模板并提审"
            : isFrag
              ? "一键直建模板片段"
              : "一键直建模板";
      directBtn.replaceChildren(
        createIcon(isSaved ? "check-circle" : isEditMode ? "save" : "sparkles", 13),
        document.createTextNode(lbl)
      );
      directBtn.title =
        !isEditMode && draftIr.visibility !== "0"
          ? "L1 单击即直调平台官方接口创建私有模板（默认按整个模板计入数据量）"
          : "点击后在输入框上方停靠面板核对确认，再直调平台接口提交";
    };
    syncDirectBtnLabel();
    directBtn.addEventListener("click", () => {
      if (directBtn.disabled) return;
      if (!draftIr.templateName.trim()) {
        statusLine.hidden = false;
        statusLine.className = "nav-status-line err";
        statusLine.textContent = "请先填写模板名称。";
        nameInp.focus();
        return;
      }
      if (!isFrag && !draftIr.directoryId) {
        statusLine.hidden = false;
        statusLine.className = "nav-status-line warn";
        statusLine.textContent = "请先选择一个一级「模板标签」后再直建。";
        return;
      }
      callbacks.onSavePlatformTemplate?.(structuredClone(draftIr), {
        statusEl: statusLine,
        buttonEl: directBtn,
        cardEl: wrap
      });
    });

    const applyBtn = document.createElement("button");
    applyBtn.type = "button";
    applyBtn.className = "btn";
    applyBtn.disabled = isSaved;
    applyBtn.append(createIcon("wand", 13), document.createTextNode("填入页面编辑器微调"));
    applyBtn.addEventListener("click", () => {
      if (applyBtn.disabled) return;
      if (!draftIr.templateName.trim()) {
        statusLine.hidden = false;
        statusLine.className = "nav-status-line err";
        statusLine.textContent = "请先填写模板名称。";
        nameInp.focus();
        return;
      }
      callbacks.onApplyTemplateDesign?.(structuredClone(draftIr), statusLine, applyBtn);
    });
    actionRow.append(directBtn, applyBtn);
    wrap.append(actionRow, statusLine);

    // Collapsible power-user fallback: inspect / copy / download backend-format JSON
    const jsonFold = document.createElement("details");
    jsonFold.className = "upload-diag-box";
    const jsonSum = document.createElement("summary");
    jsonSum.className = "upload-diag-summary";
    const jsonSumLeft = document.createElement("span");
    jsonSumLeft.className = "upload-diag-summary-left";
    jsonSumLeft.append(
      createIcon("chevron-right", 12, "svg-ico upload-diag-chev"),
      document.createTextNode("高级：查看 / 复制 / 下载标准 JSON（用于手动「JSON解析」）")
    );
    jsonSum.appendChild(jsonSumLeft);
    const jsonBody = document.createElement("div");
    jsonBody.className = "upload-diag-body";
    const jsonBtns = document.createElement("div");
    jsonBtns.className = "card-actions";
    jsonBtns.style.marginTop = "0";
    jsonBtns.style.marginBottom = "6px";
    const copyJsonBtn = document.createElement("button");
    copyJsonBtn.type = "button";
    copyJsonBtn.className = "btn";
    copyJsonBtn.append(createIcon("copy", 12), document.createTextNode("复制 JSON"));
    copyJsonBtn.addEventListener("click", () => {
      const fresh = compileTemplateDesignIR(draftIr);
      if (fresh.ok) {
        callbacks.onCopyTemplateDesignJson?.(fresh.jsonText, copyJsonBtn, statusLine);
      }
    });
    const dlJsonBtn = document.createElement("button");
    dlJsonBtn.type = "button";
    dlJsonBtn.className = "btn";
    dlJsonBtn.append(createIcon("download", 12), document.createTextNode("下载 JSON"));
    dlJsonBtn.addEventListener("click", () => {
      const fresh = compileTemplateDesignIR(draftIr);
      if (fresh.ok) {
        const fname = `${draftIr.templateName.replace(/[\\/:*?"<>|]/g, "_") || "template"}.json`;
        callbacks.onDownloadTemplateDesignJson?.(fresh.jsonText, fname, statusLine);
      }
    });
    jsonBtns.append(copyJsonBtn, dlJsonBtn);
    const jsonPre = document.createElement("pre");
    jsonPre.className = "tpl-json-pre";
    jsonFold.addEventListener("toggle", () => {
      if (jsonFold.open) {
        const fresh = compileTemplateDesignIR(draftIr);
        jsonPre.textContent = fresh.ok
          ? fresh.jsonText.slice(0, 12_000) + (fresh.jsonText.length > 12_000 ? "\n…（已截断预览，下载/填入使用完整 JSON）" : "")
          : `校验错误：\n${fresh.errors.join("\n")}`;
      }
    });
    jsonBody.append(jsonBtns, jsonPre);
    jsonFold.append(jsonSum, jsonBody);
    wrap.appendChild(jsonFold);

    return wrap;
  }

  if (card.kind === "template_next_step") {
    const stepData = data as unknown as TemplateNextStepCardData;
    const isFrag = stepData.templateType === "1";
    const isPublic = stepData.visibility === "0";
    const step = stepData.step || "editor_ready";
    const isEmptyEditor = step === "editor_empty" || (step === "editor_ready" && (stepData.widgetCount ?? 0) === 0);
    const missingSections = Array.isArray(stepData.missingSections)
      ? stepData.missingSections.filter((s) => typeof s === "string" && s.trim())
      : [];
    const hasMissing = !isEmptyEditor && step === "editor_ready" && missingSections.length > 0;
    const uninjectedCount = typeof stepData.uninjectedFieldCount === "number" ? stepData.uninjectedFieldCount : 0;
    const tplName = stepData.templateName || (isFrag ? "未命名模板片段" : "未命名数据模板");

    const badge = document.createElement("span");
    badge.className = `pill ${
      step === "completed"
        ? "green"
        : isEmptyEditor || hasMissing || isPublic
          ? "amber"
          : "blue"
    }`;
    badge.textContent =
      step === "completed"
        ? isPublic
          ? "已提交 · 待审核"
          : "已生效 · 私有"
        : step === "rule_config"
          ? "第 3 / 3 步"
          : isEmptyEditor
            ? isFrag
              ? "第 2 / 2 步 · 待设计"
              : "第 2 / 3 步 · 待设计"
            : hasMissing
              ? "第 2 / 3 步 · 缺必填区"
              : isFrag
                ? "第 2 / 2 步"
                : "第 2 / 3 步";

    const titleIcon: IconName =
      step === "completed"
        ? "check-circle"
        : isEmptyEditor || hasMissing
          ? "alert-triangle"
          : step === "rule_config"
            ? "sliders"
            : "sparkles";
    const titleText =
      card.title ||
      (step === "completed"
        ? isFrag
          ? "模板片段提交完成"
          : "数据模板创建完成"
        : step === "rule_config"
          ? "下一步：配置数据量规则"
          : isEmptyEditor
            ? uninjectedCount > 0
              ? "画布为空 · 检测到暂存字段待补注"
              : "第 2 步 · 画布待设计"
            : hasMissing
              ? "画布待补全 · 仍有必填区为空"
              : isFrag
                ? "画布已就绪 · 可预览或提交片段"
                : "画布已就绪 · 下一步操作");
    wrap.appendChild(buildCardTitle(titleIcon, titleText, badge));

    // Compact stepper indicator
    const stepper = document.createElement("div");
    stepper.className = "tpl-stepper";
    const stepLabels = isFrag
      ? ["基础设置", "片段设计"]
      : ["基础设置", "模板设计", "规则配置"];
    const activeIdx =
      isEmptyEditor || step === "editor_ready" ? 1 : step === "rule_config" ? 2 : stepLabels.length;
    stepLabels.forEach((lbl, idx) => {
      const item = document.createElement("span");
      const stClass = idx < activeIdx ? "done" : idx === activeIdx ? "active" : "todo";
      item.className = `tpl-step-seg ${stClass}`;
      item.textContent = idx < activeIdx ? `✓ ${lbl}` : `${idx + 1}. ${lbl}`;
      stepper.appendChild(item);
    });
    wrap.appendChild(stepper);

    const summaryEl = document.createElement("div");
    summaryEl.className = "tpl-next-summary";
    if (isEmptyEditor) {
      const warnBox = document.createElement("div");
      warnBox.className = "tpl-warn-state";
      warnBox.textContent =
        uninjectedCount > 0
          ? `当前左侧画布显示 0 个控件，但恢复的暂存草稿中包含 ${uninjectedCount} 个字段。可直接点击下方一键补注，避免重新设计。`
          : isFrag
            ? "当前片段画布为空（0 个控件），需先添加至少 1 个控件后才能预览、暂存或提交。"
            : "当前模板画布为空（0 个控件），「对象 / 操作 / 结果」三区均须至少包含 1 个控件后才能进入第 3 步。";
      wrap.appendChild(warnBox);
      summaryEl.textContent = `目标${isFrag ? "片段" : "模板"}：「${tplName}」（${isPublic ? "公开 · 需审核" : "私有 · 免审核"}）${
        stepData.directoryName ? ` · 标签：${stepData.directoryName}` : ""
      }`;
      if (stepData.templateDescription?.trim()) {
        const descBox = document.createElement("div");
        descBox.className = "draft-rec-desc tpl-empty-desc";
        descBox.textContent = `说明：${stepData.templateDescription.trim()}`;
        wrap.append(summaryEl, descBox);
      } else {
        wrap.appendChild(summaryEl);
      }
    } else if (step === "editor_ready") {
      if (hasMissing) {
        const warnBox = document.createElement("div");
        warnBox.className = "tpl-warn-state";
        warnBox.textContent = `检测到以下必填区域仍为空：${missingSections.join("、")}。请先让 AI 补全或在左侧拖入控件，再${isFrag ? "提交" : "进入第 3 步"}。`;
        wrap.appendChild(warnBox);
      }
      const count = stepData.widgetCount || 0;
      const originPhrase =
        stepData.source === "injected"
          ? `共 ${count} 个原生可拖拽控件已铺入画布（尚未提交服务器）。`
          : `当前画布已有 ${count} 个原生控件（尚未提交服务器）。`;
      summaryEl.textContent =
        `「${tplName}」（${isPublic ? "公开 · 需审核" : "私有 · 免审核"}）· ${originPhrase}` +
        (hasMissing
          ? ""
          : isFrag
            ? " 模板片段无第 3 步规则配置，确认无误后可直接预览、暂存或提交。"
            : " 在左侧微调满意后，可直接从下方进入第 3 步「数据量规则配置」。");
      wrap.appendChild(summaryEl);
    } else if (step === "rule_config") {
      const ruleStateEl = document.createElement("div");
      ruleStateEl.className = "tpl-rule-state";
      if (stepData.wholeTemplateChecked) {
        ruleStateEl.textContent = "当前规则：已勾选「按整个模板计入」（每条记录计为 1 条数据量）。";
      } else if ((stepData.checkedFieldRuleCount || 0) > 0) {
        ruleStateEl.textContent = `当前规则：已在「结果」区勾选 ${stepData.checkedFieldRuleCount} 项字段级统计规则。`;
      } else {
        ruleStateEl.textContent =
          "当前尚未勾选统计规则：最常用做法是直接点下方「一键按整个模板计入」，或在左侧「结果」区单独为表格/数组/多图勾选计数方式。";
      }
      wrap.appendChild(ruleStateEl);
      summaryEl.textContent = `目标模板：「${tplName}」（${isPublic ? "公开模板，提交后进入审核" : "私有模板，提交后仅本人立即生效"}）。`;
      wrap.appendChild(summaryEl);
    } else {
      const paths = buildTemplateCompletedPaths({
        templateType: stepData.templateType,
        templateId: stepData.templateId,
        directoryId: stepData.directoryId
      });
      summaryEl.textContent = isFrag
        ? `「${tplName}」${stepData.modeNote || "已提交成功"}，后续设计数据模板时可在右侧「模板片段库」或直接对话引用它。`
        : paths.hasBoundTemplateId
          ? `「${tplName}」（ID: ${stepData.templateId}）${stepData.modeNote || "已提交成功"}！${isPublic ? "公开模板需待审核通过后方可用于新建数据集。" : "现在可以直接创建绑定该模板的数据集并上传数据。"}`
          : `「${tplName}」${stepData.modeNote || "已提交成功"}！进入「创建数据集」页后请在模板下拉框中选择「${tplName}」。`;
      wrap.appendChild(summaryEl);
    }

    const statusLine = document.createElement("div");
    statusLine.className = "nav-status-line";
    statusLine.hidden = true;

    const actions = document.createElement("div");
    actions.className = "card-actions";
    const addActionBtn = (
      label: string,
      icon: IconName,
      action: Parameters<NonNullable<CardCallbacks["onTemplateNextStepAction"]>>[0],
      primary = false
    ) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = primary ? "btn primary" : "btn";
      btn.append(createIcon(icon, 13), document.createTextNode(label));
      btn.addEventListener("click", () => {
        if (btn.disabled) return;
        callbacks.onTemplateNextStepAction?.(action, stepData, {
          statusEl: statusLine,
          buttonEl: btn,
          cardEl: wrap
        });
      });
      actions.appendChild(btn);
      return btn;
    };

    if (isEmptyEditor) {
      if (uninjectedCount > 0) {
        addActionBtn(`补注暂存的 ${uninjectedCount} 个控件`, "wand", "inject_saved_draft", true);
        addActionBtn("按名称与说明重新设计", "sparkles", "design_from_meta");
      } else {
        addActionBtn("按当前名称与说明，让 AI 设计字段", "wand", "design_from_meta", true);
      }
      addActionBtn("上传参考文件生成", "upload-cloud", "upload_ref_for_template");
      addActionBtn("手动输入要求", "pencil", "continue_refine");
      addActionBtn("刷新画布状态", "rotate-cw", "refresh_editor_state");
    } else if (step === "editor_ready") {
      if (hasMissing) {
        addActionBtn("让 AI 补全缺失区域", "wand", "design_from_meta", true);
        addActionBtn(
          isFrag ? "提交模板片段" : "进入下一步（规则配置）",
          isFrag ? "check-circle" : "arrow-right",
          isFrag ? "submit_fragment" : "next_to_rules",
          false
        );
        addActionBtn("刷新画布状态", "rotate-cw", "refresh_editor_state");
      } else {
        if (isFrag) {
          addActionBtn("提交模板片段", "check-circle", "submit_fragment", true);
        } else {
          addActionBtn("进入下一步（规则配置）", "arrow-right", "next_to_rules", true);
        }
        if (stepData.hasSaveDraftButton !== false) {
          addActionBtn("暂存草稿", "save", "save_draft");
        }
        addActionBtn("预览效果", "eye", "preview");
        addActionBtn("继续对话微调", "pencil", "continue_refine");
      }
    } else if (step === "rule_config") {
      addActionBtn(
        stepData.isUpdateMode ? "更新模板" : "创建并提交模板",
        "check-circle",
        "submit_template",
        true
      );
      addActionBtn(
        stepData.wholeTemplateChecked ? "已按整个模板计入" : "一键按整个模板计入",
        "check",
        "check_whole_rule"
      );
      addActionBtn("数据模拟", "eye", "simulate_rule");
      addActionBtn("返回修改控件", "arrow-left", "back_to_editor");
    } else {
      if (isFrag) {
        addActionBtn("查看我的模板片段", "layout-template", "goto_my_templates", true);
        addActionBtn("去创建数据模板", "wand", "design_another");
      } else {
        const paths = buildTemplateCompletedPaths({
          templateType: "0",
          templateId: stepData.templateId,
          directoryId: stepData.directoryId
        });
        addActionBtn(
          paths.hasBoundTemplateId ? "去创建绑定此模板的数据集" : "去创建数据集",
          "database",
          "goto_create_dataset",
          true
        );
        if (!isPublic) {
          addActionBtn("AI 生成数据集草案", "wand", "ai_design_dataset");
        }
        addActionBtn("查看我的模板", "layout-template", "goto_my_templates");
        addActionBtn("再设计一个模板", "wand", "design_another");
      }
    }

    wrap.append(actions, statusLine);
    return wrap;
  }

  if (card.kind === "dataset_design_draft" && data.ir && typeof data.ir === "object") {
    const draftIr = structuredClone(data.ir as DatasetDesignDraftIR);
    const tplOptions = (Array.isArray(data.templateOptions) ? data.templateOptions : []) as DatasetTemplateOption[];
    const createdId = typeof data.createdDatasetId === "string" ? data.createdDatasetId : "";
    const isCreated = Boolean(createdId);
    const isEditMode = Boolean(draftIr.datasetId);
    wrap.classList.add("ds-draft-card");

    const headPill = document.createElement("span");
    const syncHeadPill = () => {
      const vm = DATASET_VISIBILITY_META[draftIr.dataVisibility] || DATASET_VISIBILITY_META["1"];
      headPill.className = `pill ${
        isCreated ? "green" : draftIr.dataVisibility === "2" ? "amber" : draftIr.dataVisibility === "0" ? "green" : "blue"
      }`;
      headPill.textContent = isCreated
        ? `${isEditMode ? "已保存" : "已创建"} · ${vm.label}`
        : `${isEditMode ? "编辑 · " : ""}${vm.label}`;
    };
    syncHeadPill();
    wrap.appendChild(
      buildCardTitle(
        isCreated ? "check-circle" : "database",
        isEditMode ? "编辑数据集草案" : card.title || "数据集创建草案",
        headPill
      )
    );

    const body = document.createElement("div");
    body.className = "ds-form-body";

    const makeSection = (heading: string) => {
      const sec = document.createElement("section");
      sec.className = "ds-section";
      const h = document.createElement("div");
      h.className = "ds-section-title";
      h.textContent = heading;
      sec.appendChild(h);
      body.appendChild(sec);
      return sec;
    };

    const makeFieldHeader = (text: string, required: boolean, rightText = "") => {
      const row = document.createElement("div");
      row.className = "ds-field-head";
      const lbl = document.createElement("span");
      lbl.className = "ds-field-lbl";
      lbl.appendChild(document.createTextNode(text));
      if (required) {
        const star = document.createElement("span");
        star.className = "ds-req-star";
        star.textContent = "*";
        lbl.appendChild(star);
      }
      const right = document.createElement("span");
      right.className = "ds-field-aux";
      right.textContent = rightText;
      row.append(lbl, right);
      return { row, right };
    };

    let syncValidation = () => {};
    const syncToHost = () => {
      data.ir = structuredClone(draftIr);
      callbacks.onUpdateDatasetDraftMeta?.(structuredClone(draftIr));
      syncValidation();
    };

    // ===== Section 1: 基础信息 =====
    const basicSec = makeSection("基础信息");

    const nameField = document.createElement("label");
    nameField.className = "ds-field";
    const nameHead = makeFieldHeader("数据集名称", true);
    const nameInp = document.createElement("input");
    nameInp.type = "text";
    nameInp.className = "text-input ds-input";
    nameInp.maxLength = 200;
    nameInp.disabled = isCreated;
    nameInp.value = draftIr.datasetName || "";
    nameInp.placeholder = "请输入数据集名称（≤ 200 字）";
    const syncNameCounter = () => {
      const len = Array.from(nameInp.value.trim()).length;
      nameHead.right.textContent = `${len} / 200`;
      nameHead.right.classList.toggle("near-limit", len >= 170);
    };
    syncNameCounter();
    nameInp.addEventListener("input", () => {
      draftIr.datasetName = nameInp.value.trim();
      syncNameCounter();
      syncToHost();
    });
    nameField.append(nameHead.row, nameInp);
    basicSec.appendChild(nameField);

    if (draftIr.duplicateWarning && !isCreated) {
      const dupEl = document.createElement("div");
      dupEl.className = "tpl-warn-state";
      dupEl.textContent = draftIr.duplicateWarning;
      basicSec.appendChild(dupEl);
    }

    const sumField = document.createElement("label");
    sumField.className = "ds-field";
    const sumHead = makeFieldHeader("数据集摘要", true);
    const sumArea = document.createElement("textarea");
    sumArea.className = "text-input ds-textarea";
    sumArea.maxLength = 500;
    sumArea.disabled = isCreated;
    sumArea.value = draftIr.datasetSummary || "";
    sumArea.placeholder = "简要概括数据对象、实验/表征过程与主要结果（≤ 500 字）";
    const autoSizeSummary = (resetTop = false) => {
      sumArea.style.height = "auto";
      const nextH = Math.max(84, Math.min(180, sumArea.scrollHeight + 2));
      sumArea.style.height = `${nextH}px`;
      if (resetTop) sumArea.scrollTop = 0;
    };
    const syncSumCounter = () => {
      const len = Array.from(sumArea.value.trim()).length;
      sumHead.right.textContent = `${len} / 500`;
      sumHead.right.classList.toggle("near-limit", len >= 430);
    };
    syncSumCounter();
    requestAnimationFrame(() => autoSizeSummary(true));
    sumArea.addEventListener("input", () => {
      draftIr.datasetSummary = sumArea.value.trim();
      syncSumCounter();
      autoSizeSummary(false);
      syncToHost();
    });
    sumField.append(sumHead.row, sumArea);
    basicSec.appendChild(sumField);

    // ===== Section 2: 模板与级别 =====
    const tplSec = makeSection("模板与级别");

    const tplField = document.createElement("div");
    tplField.className = "ds-field";
    const tplHead = makeFieldHeader("绑定模板", true);
    const tplBox = document.createElement("div");
    tplBox.className = "ds-tpl-current";
    const tplInfo = document.createElement("div");
    tplInfo.className = "ds-tpl-info";
    const tplNameEl = document.createElement("div");
    tplNameEl.className = "ds-tpl-name";
    const tplMetaRow = document.createElement("div");
    tplMetaRow.className = "ds-tpl-badges";
    const tplDirBadge = document.createElement("span");
    tplDirBadge.className = "ds-mini-badge";
    const tplSourceBadge = document.createElement("span");
    tplSourceBadge.className = "ds-mini-badge";
    tplSourceBadge.textContent = "类别：数据集";
    tplMetaRow.append(tplDirBadge, tplSourceBadge);
    tplInfo.append(tplNameEl, tplMetaRow);

    const syncTplDisplay = () => {
      const nm = draftIr.templateName || draftIr.templateId || "未选择模板";
      tplNameEl.textContent = nm;
      tplNameEl.title = draftIr.templateId ? `${nm} (ID: ${draftIr.templateId})` : nm;
      const dirLabel = draftIr.directoryName ? `${draftIr.directoryName}-通用` : draftIr.directoryId || "未匹配";
      tplDirBadge.textContent = `标签：${dirLabel}`;
    };
    syncTplDisplay();
    tplBox.appendChild(tplInfo);

    const allTplOptions: DatasetTemplateOption[] = [...tplOptions];
    if (draftIr.templateId && !allTplOptions.some((o) => o.templateId === draftIr.templateId)) {
      allTplOptions.unshift({
        templateId: draftIr.templateId,
        templateName: draftIr.templateName || draftIr.templateId,
        directoryId: draftIr.directoryId || "",
        directoryName: draftIr.directoryName
      });
    }

    const pickerPanel = document.createElement("div");
    pickerPanel.className = "ds-tpl-picker";
    pickerPanel.hidden = true;

    if (!isCreated && allTplOptions.length > 0) {
      const swapBtn = document.createElement("button");
      swapBtn.type = "button";
      swapBtn.className = "ds-swap-btn";
      swapBtn.textContent = "更换";
      tplBox.appendChild(swapBtn);

      const searchWrap = document.createElement("div");
      searchWrap.className = "ds-tpl-search-wrap";
      const searchIco = createIcon("search", 12);
      const searchInp = document.createElement("input");
      searchInp.type = "text";
      searchInp.className = "ds-tpl-search";
      searchInp.placeholder = "搜索模板名称或一级标签…";
      const countSpan = document.createElement("span");
      countSpan.className = "ds-tpl-count";
      searchWrap.append(searchIco, searchInp, countSpan);

      const listEl = document.createElement("div");
      listEl.className = "ds-tpl-list";

      const closePicker = () => {
        pickerPanel.hidden = true;
        swapBtn.textContent = "更换";
        swapBtn.setAttribute("aria-expanded", "false");
      };

      const renderTplList = (query: string) => {
        listEl.replaceChildren();
        const tokens = query
          .trim()
          .toLowerCase()
          .split(/[\s/]+/)
          .filter(Boolean);
        const filtered =
          tokens.length === 0
            ? allTplOptions
            : allTplOptions.filter((opt) => {
                const hay = `${opt.templateName} ${opt.directoryName || ""}`.toLowerCase();
                return tokens.every((t) => hay.includes(t));
              });
        countSpan.textContent = `${filtered.length}/${allTplOptions.length}`;
        if (filtered.length === 0) {
          const empty = document.createElement("div");
          empty.className = "ds-tpl-empty";
          empty.textContent = "未找到匹配的可用模板";
          listEl.appendChild(empty);
          return;
        }
        for (const opt of filtered) {
          const selected = opt.templateId === draftIr.templateId;
          const rowBtn = document.createElement("button");
          rowBtn.type = "button";
          rowBtn.className = `ds-tpl-opt ${selected ? "is-selected" : ""}`.trim();
          const txtWrap = document.createElement("span");
          txtWrap.className = "ds-tpl-opt-text";
          const main = document.createElement("span");
          main.className = "ds-tpl-opt-name";
          main.textContent = opt.templateName;
          txtWrap.appendChild(main);
          if (opt.directoryName) {
            const sub = document.createElement("span");
            sub.className = "ds-tpl-opt-dir";
            sub.textContent = `${opt.directoryName}-通用`;
            txtWrap.appendChild(sub);
          }
          rowBtn.appendChild(txtWrap);
          if (selected) {
            rowBtn.appendChild(createIcon("check", 12, "svg-ico ds-tpl-opt-check"));
          }
          rowBtn.addEventListener("click", () => {
            draftIr.templateId = opt.templateId;
            draftIr.templateName = opt.templateName;
            if (opt.directoryId) draftIr.directoryId = opt.directoryId;
            if (opt.directoryName) draftIr.directoryName = opt.directoryName;
            syncTplDisplay();
            syncToHost();
            closePicker();
          });
          listEl.appendChild(rowBtn);
        }
      };

      searchInp.addEventListener("input", () => renderTplList(searchInp.value));
      searchInp.addEventListener("keydown", (ev) => {
        if (ev.key === "Escape") {
          ev.stopPropagation();
          closePicker();
        }
      });
      swapBtn.setAttribute("aria-expanded", "false");
      swapBtn.addEventListener("click", () => {
        if (!pickerPanel.hidden) {
          closePicker();
          return;
        }
        pickerPanel.hidden = false;
        swapBtn.textContent = "收起";
        swapBtn.setAttribute("aria-expanded", "true");
        searchInp.value = "";
        renderTplList("");
        requestAnimationFrame(() => searchInp.focus());
      });

      pickerPanel.append(searchWrap, listEl);
    }
    tplField.append(tplHead.row, tplBox, pickerPanel);
    tplSec.appendChild(tplField);

    // Visibility toggle (1=私有, 0=公益, 2=高值)
    const visField = document.createElement("div");
    visField.className = "ds-field";
    const visHead = makeFieldHeader(
      "数据级别",
      true,
      DATASET_VISIBILITY_META[draftIr.dataVisibility]?.shortDesc || ""
    );
    const visGroup = document.createElement("div");
    visGroup.className = "stream-speed-seg ds-seg-full";
    const visBtns = new Map<DatasetVisibilityCode, HTMLButtonElement>();
    const consentRow = document.createElement("div");
    consentRow.className = "ds-consent-row";
    const syncConsentVisibility = () => {
      const isHigh = draftIr.dataVisibility === "2";
      consentRow.hidden = !isHigh;
      if (!isHigh) draftIr.isConsent = "0";
      visHead.right.textContent = DATASET_VISIBILITY_META[draftIr.dataVisibility]?.shortDesc || "";
    };
    (["1", "0", "2"] as const).forEach((code) => {
      const b = document.createElement("button");
      b.type = "button";
      b.disabled = isCreated;
      b.className = `stream-speed-btn ${draftIr.dataVisibility === code ? "active" : ""}`.trim();
      b.textContent = DATASET_VISIBILITY_META[code].label;
      b.title = DATASET_VISIBILITY_META[code].shortDesc;
      b.addEventListener("click", () => {
        draftIr.dataVisibility = code;
        visBtns.forEach((btn, k) => btn.classList.toggle("active", k === code));
        syncConsentVisibility();
        syncHeadPill();
        syncToHost();
      });
      visBtns.set(code, b);
      visGroup.appendChild(b);
    });
    visField.append(visHead.row, visGroup);

    const consentLbl = document.createElement("span");
    consentLbl.className = "ds-field-lbl";
    consentLbl.textContent = "审核员可查看全部数据（高值必填）";
    const consentSeg = document.createElement("div");
    consentSeg.className = "stream-speed-seg ds-seg-full";
    const consentBtns = new Map<"0" | "1", HTMLButtonElement>();
    ([
      ["0", "同意"],
      ["1", "不同意"]
    ] as const).forEach(([code, label]) => {
      const b = document.createElement("button");
      b.type = "button";
      b.disabled = isCreated;
      b.className = `stream-speed-btn ${(draftIr.isConsent || "0") === code ? "active" : ""}`.trim();
      b.textContent = label;
      b.addEventListener("click", () => {
        draftIr.isConsent = code;
        consentBtns.forEach((btn, k) => btn.classList.toggle("active", k === code));
        syncToHost();
      });
      consentBtns.set(code, b);
      consentSeg.appendChild(b);
    });
    consentRow.append(consentLbl, consentSeg);
    syncConsentVisibility();
    tplSec.append(visField, consentRow);

    // ===== Section 3: 分类与标签 =====
    const taxSec = makeSection("分类与标签");
    const extractParentPath = (fullPath: string, name: string): string => {
      const parts = String(fullPath || "")
        .split(/\s*\/\s*/)
        .map((s) => s.trim())
        .filter(Boolean);
      if (parts.length <= 1) return "";
      if (parts[parts.length - 1] === name.trim()) parts.pop();
      return parts.join(" › ");
    };

    const renderTaxRows = <T,>(opts: {
      label: string;
      tone: "sci" | "prod";
      getItems: () => T[];
      setItems: (next: T[]) => void;
      nameOf: (item: T) => string;
      codeOf?: (item: T) => string;
      fullPathOf: (item: T) => string;
      idOf: (item: T) => string;
      emptyText: string;
    }) => {
      const field = document.createElement("div");
      field.className = "ds-field";
      const head = makeFieldHeader(opts.label, true);
      const list = document.createElement("div");
      list.className = "ds-tax-list";
      const repaint = () => {
        list.replaceChildren();
        const items = opts.getItems();
        head.right.textContent = items.length > 0 ? `已选 ${items.length} 项` : "待补充";
        head.right.classList.toggle("is-missing", items.length === 0);
        if (items.length === 0) {
          const empty = document.createElement("div");
          empty.className = "ds-tax-empty";
          empty.textContent = opts.emptyText;
          list.appendChild(empty);
          return;
        }
        items.forEach((item, idx) => {
          const row = document.createElement("div");
          row.className = `ds-tax-item tone-${opts.tone}`;
          const name = opts.nameOf(item);
          const fullPath = opts.fullPathOf(item);
          row.title = `${fullPath} (ID: ${opts.idOf(item)})`;

          const mainWrap = document.createElement("div");
          mainWrap.className = "ds-tax-main";
          const titleRow = document.createElement("div");
          titleRow.className = "ds-tax-title-row";
          const nameSpan = document.createElement("span");
          nameSpan.className = "ds-tax-name";
          nameSpan.textContent = name;
          titleRow.appendChild(nameSpan);
          const code = opts.codeOf?.(item) || "";
          if (code) {
            const codeBadge = document.createElement("span");
            codeBadge.className = "ds-code-badge";
            codeBadge.textContent = code;
            titleRow.appendChild(codeBadge);
          }
          mainWrap.appendChild(titleRow);

          const parentPath = extractParentPath(fullPath, name);
          if (parentPath) {
            const pathEl = document.createElement("div");
            pathEl.className = "ds-tax-path";
            pathEl.textContent = parentPath;
            mainWrap.appendChild(pathEl);
          }
          row.appendChild(mainWrap);

          if (!isCreated) {
            const rm = document.createElement("button");
            rm.type = "button";
            rm.className = "ds-tax-rm";
            rm.setAttribute("aria-label", `移除 ${name}`);
            rm.title = "移除此项";
            rm.textContent = "×";
            rm.addEventListener("click", () => {
              opts.setItems(items.filter((_, i) => i !== idx));
              repaint();
              syncToHost();
            });
            row.appendChild(rm);
          }
          list.appendChild(row);
        });
      };
      repaint();
      field.append(head.row, list);
      taxSec.appendChild(field);
    };

    renderTaxRows({
      label: "科学分类（叶子）",
      tone: "sci",
      getItems: () => draftIr.catalogItems,
      setItems: (next) => {
        draftIr.catalogItems = next;
      },
      nameOf: (c) => c.name,
      fullPathOf: (c) => c.fullPath,
      idOf: (c) => c.id,
      emptyText: "未选择，请在下方对话让助手补充科学分类叶子节点。"
    });

    renderTaxRows({
      label: "产品分类（≥3级）",
      tone: "prod",
      getItems: () => draftIr.industryClassificationItems,
      setItems: (next) => {
        draftIr.industryClassificationItems = next;
      },
      nameOf: (p) => p.name,
      codeOf: (p) => p.code,
      fullPathOf: (p) => p.fullPath,
      idOf: (p) => p.id,
      emptyText: "未选择，请在下方对话让助手补充三级产品分类。"
    });

    const tagField = document.createElement("div");
    tagField.className = "ds-field";
    const tagHead = makeFieldHeader("数据集标签", false, "选填");
    const tagBox = document.createElement("div");
    tagBox.className = "ds-chip-group";
    const repaintTags = () => {
      tagBox.replaceChildren();
      const items = draftIr.selectedTagsData;
      tagHead.right.textContent = items.length > 0 ? `选填 · ${items.length} 个` : "选填";
      if (items.length === 0) {
        const empty = document.createElement("span");
        empty.className = "draft-rec-meta";
        empty.textContent = "未选（可留空，或发消息让助手补充）";
        tagBox.appendChild(empty);
        return;
      }
      items.forEach((t, idx) => {
        const chip = document.createElement("span");
        chip.className = "ds-chip";
        chip.title = `${t.typeName ? `${t.typeName} / ` : ""}${t.tagName} (${t.tagId})`;
        if (t.typeName) {
          const grp = document.createElement("span");
          grp.className = "ds-chip-grp";
          grp.textContent = t.typeName;
          chip.appendChild(grp);
        }
        const txt = document.createElement("span");
        txt.className = "ds-chip-txt";
        txt.textContent = t.tagName;
        chip.appendChild(txt);
        if (!isCreated) {
          const rm = document.createElement("button");
          rm.type = "button";
          rm.className = "ds-chip-rm";
          rm.setAttribute("aria-label", `移除 ${t.tagName}`);
          rm.textContent = "×";
          rm.addEventListener("click", () => {
            draftIr.selectedTagsData = items.filter((_, i) => i !== idx);
            repaintTags();
            syncToHost();
          });
          chip.appendChild(rm);
        }
        tagBox.appendChild(chip);
      });
    };
    repaintTags();
    tagField.append(tagHead.row, tagBox);
    taxSec.appendChild(tagField);

    const coverHint = document.createElement("div");
    coverHint.className = "draft-rec-footnote";
    coverHint.textContent = "封面图留空使用平台默认封面；如需增改分类或标签，可直接发消息让助手调整。";
    wrap.append(body, coverHint);

    const statusLine = document.createElement("div");
    statusLine.className = `nav-status-line ${isCreated ? "ok" : ""}`.trim();
    if (isCreated) {
      statusLine.textContent = isEditMode
        ? `已保存修改（datasetId: ${createdId}）。`
        : `已创建成功（datasetId: ${createdId}）。`;
      statusLine.hidden = false;
    } else {
      statusLine.hidden = true;
    }

    const actions = document.createElement("div");
    actions.className = "card-actions";
    const submitBtn = document.createElement("button");
    submitBtn.type = "button";
    submitBtn.className = "btn primary";
    submitBtn.append(
      createIcon(isCreated ? "check-circle" : isEditMode ? "save" : "database", 13),
      document.createTextNode(
        isCreated
          ? isEditMode
            ? "已保存修改"
            : "已创建数据集"
          : isEditMode
            ? "保存数据集修改"
            : "确认创建数据集"
      )
    );
    syncValidation = () => {
      if (isCreated) {
        submitBtn.disabled = true;
        return;
      }
      const check = normalizeDatasetDraftIR(draftIr);
      submitBtn.disabled = !check.ok;
      if (!check.ok) {
        statusLine.hidden = false;
        statusLine.className = "nav-status-line warn";
        statusLine.textContent = check.errors[0];
      } else if (statusLine.classList.contains("warn")) {
        statusLine.hidden = true;
        statusLine.textContent = "";
      }
    };
    syncValidation();

    submitBtn.addEventListener("click", () => {
      if (submitBtn.disabled) return;
      callbacks.onCreatePlatformDataset?.(structuredClone(draftIr), {
        statusEl: statusLine,
        buttonEl: submitBtn,
        cardEl: wrap
      });
    });

    const refineBtn = document.createElement("button");
    refineBtn.type = "button";
    refineBtn.className = "btn";
    refineBtn.append(createIcon("pencil", 13), document.createTextNode("继续对话修改"));
    refineBtn.addEventListener("click", () => {
      statusLine.hidden = false;
      statusLine.className = "nav-status-line ok";
      statusLine.textContent = "请直接在下方输入调整意见，例如“把科学分类换成其他骨科材料”或“数据级别改为高值”。";
    });
    actions.append(submitBtn, ...(isCreated ? [] : [refineBtn]));
    wrap.append(actions, statusLine);
    return wrap;
  }

  if (card.kind === "dataset_next_step") {
    const dsData = data as unknown as DatasetNextStepCardData;
    const isCompleted = dsData.step === "completed";
    const badge = document.createElement("span");
    badge.className = `pill ${isCompleted ? "green" : "blue"}`;
    const visLabel =
      dsData.dataVisibility && DATASET_VISIBILITY_META[dsData.dataVisibility]
        ? DATASET_VISIBILITY_META[dsData.dataVisibility].label
        : "";
    badge.textContent = isCompleted ? `已生效${visLabel ? ` · ${visLabel}` : ""}` : "一键起草";

    wrap.appendChild(
      buildCardTitle(
        isCompleted ? "check-circle" : "sparkles",
        card.title || (isCompleted ? "数据集创建完成" : "AI 辅助创建数据集"),
        badge
      )
    );

    const hasStagedLocal = Boolean(
      isCompleted &&
        dsData.datasetId &&
        dsData.pendingFileName &&
        (dsData.pendingFileIdLocal
          ? callbacks.hasLocalFile
            ? callbacks.hasLocalFile(dsData.pendingFileIdLocal)
            : true
          : false)
    );
    const stagedNeedsTransform =
      dsData.pendingFileKind === "excel" ||
      dsData.pendingFileKind === "csv" ||
      dsData.pendingFileKind === "batch-zip-excel" ||
      dsData.pendingFileKind === "batch-zip-csv";
    const shortStagedName = dsData.pendingFileName
      ? dsData.pendingFileName.length > 22
        ? `${dsData.pendingFileName.slice(0, 19)}…`
        : dsData.pendingFileName
      : "";

    const summaryEl = document.createElement("div");
    summaryEl.className = "tpl-next-summary";
    if (isCompleted) {
      const paths = buildDatasetCompletedPaths(dsData.datasetId);
      if (hasStagedLocal && stagedNeedsTransform) {
        summaryEl.textContent = `数据集「${dsData.datasetName || "未命名数据集"}」（ID: ${dsData.datasetId}）已生效！检测到本地暂存表格「${dsData.pendingFileName}」，点击下方即可直接按新模板转换为合规 JSON 草稿并准备上传，无需跳页。`;
      } else if (hasStagedLocal) {
        summaryEl.textContent = `数据集「${dsData.datasetName || "未命名数据集"}」（ID: ${dsData.datasetId}）已生效！检测到本地待传文件「${dsData.pendingFileName}」，点击下方一步确认即可由后台分片引擎直传，无需跳页。`;
      } else {
        summaryEl.textContent = paths.hasDatasetId
          ? `数据集「${dsData.datasetName || "未命名数据集"}」（ID: ${dsData.datasetId}）已立即生效，无需审核！点击下方可直接跳转上传页并自动关联该数据集。`
          : `数据集「${dsData.datasetName || "未命名数据集"}」已创建成功！点击下方前往上传页选择该数据集即可上传数据。`;
        if (dsData.pendingFileName) {
          summaryEl.textContent += `（原待传文件：${dsData.pendingFileName}，若需直传可重新拖入）`;
        }
      }
    } else {
      const tplLabel = dsData.templateName || dsData.templateId || "当前模板";
      const dirLabel = dsData.directoryName ? `（${dsData.directoryName}-通用）` : "";
      summaryEl.textContent = `已识别当前绑定模板「${tplLabel}」${dirLabel}。我可以自动检索合法的科学分类叶子、产品分类与标签并生成草案卡，确认后直接创建数据集。`;
    }
    wrap.appendChild(summaryEl);

    const statusLine = document.createElement("div");
    statusLine.className = "nav-status-line";
    statusLine.hidden = true;

    const actions = document.createElement("div");
    actions.className = "card-actions";
    const addBtn = (
      label: string,
      icon: IconName,
      action: Parameters<NonNullable<CardCallbacks["onDatasetNextStepAction"]>>[0],
      primary = false
    ) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = primary ? "btn primary" : "btn";
      btn.append(createIcon(icon, 13), document.createTextNode(label));
      btn.addEventListener("click", () => {
        if (btn.disabled) return;
        callbacks.onDatasetNextStepAction?.(action, dsData, {
          statusEl: statusLine,
          buttonEl: btn,
          cardEl: wrap
        });
      });
      actions.appendChild(btn);
    };

    if (isCompleted) {
      if (hasStagedLocal && stagedNeedsTransform) {
        addBtn(`按新模板转换《${shortStagedName}》`, "wand", "transform_staged_file", true);
        addBtn("去上传数据页", "upload-cloud", "goto_upload_data", false);
      } else if (hasStagedLocal) {
        addBtn(`立即上传《${shortStagedName}》至此数据集`, "upload-cloud", "upload_staged_file", true);
        addBtn("去上传数据页", "arrow-right", "goto_upload_data", false);
      } else {
        addBtn("去上传数据", "upload-cloud", "goto_upload_data", true);
      }
      addBtn("查看我的数据集", "database", "goto_my_datasets");
      addBtn("再创建一个数据集", "wand", "design_another_dataset");
    } else {
      addBtn("AI 一键生成数据集草案", "wand", "start_ai_design", true);
    }

    wrap.append(actions, statusLine);
    return wrap;
  }

  if (card.kind === "draft_recovery") {
    const rec = data as unknown as DraftRecoveryCardData;
    const status = rec.status || "pending";
    const isPending = status === "pending";
    const isRecoveredTpl = status === "recovered_template" || status === "recovered_fragment";
    const isUpload = rec.kind === "upload_form_draft";
    const hasConflict = Boolean(rec.pendingNewTemplateName && !isUpload);

    wrap.dataset.recoverySig = rec.signature || "";
    wrap.dataset.recoveryStatus = status;
    if (!isPending && !isRecoveredTpl) {
      wrap.classList.add("is-settled");
    }

    const badge = document.createElement("span");
    const badgeMap: Record<DraftRecoveryCardData["status"], { cls: string; text: string }> = {
      pending: { cls: "amber", text: hasConflict ? "待确认 · 冲突拦截" : "待选择" },
      recovered_template: { cls: "green", text: "已恢复模板" },
      recovered_fragment: { cls: "green", text: "已恢复片段" },
      recovered_upload_form: { cls: "green", text: "已恢复填写" },
      continued_new_template: { cls: "blue", text: "已改用新模板" },
      dismissed: { cls: "", text: "已暂闭弹窗" },
      closed_externally: { cls: "", text: "已在原页处理" }
    };
    const bm = badgeMap[status] || badgeMap.pending;
    badge.className = `pill ${bm.cls}`.trim();
    badge.textContent = bm.text;

    const titleText =
      card.title ||
      (isUpload
        ? "检测到未完成的在线填写暂存"
        : hasConflict
          ? "检测到旧暂存 · 请选择如何继续"
          : "检测到未完成的模板创建暂存");
    wrap.appendChild(buildCardTitle(isPending ? "alert-triangle" : "check-circle", titleText, badge));

    const intro = document.createElement("div");
    intro.className = "tpl-next-summary";
    if (isUpload) {
      intro.textContent = isPending
        ? "原页面弹出「发现暂存数据」提示框。选择恢复后，表单将填回暂存记录并同步当前数据集上下文："
        : "该暂存提示已处理完毕，可直接在当前页面继续填写或向助手提问。";
    } else if (hasConflict && isPending) {
      intro.textContent = `在为你自动填入新设计的「${rec.pendingNewTemplateName}」前，平台检测到上次未创建完毕的暂存。为避免误覆盖，已暂停填入，请选择下一步：`;
    } else if (isPending) {
      intro.textContent =
        "原页面弹出「是否继续创建上次未创建完毕的数据」提示框。请直接在此选择，后续对话微调将基于你的选择衔接：";
    } else if (isRecoveredTpl) {
      intro.textContent =
        "已恢复暂存至第 1 步「基础设置」，并同步载入当前会话上下文。你可以核对表单、直接发消息微调字段，或点击下方进入第 2 步画布。";
    } else {
      intro.textContent = "该暂存提示已结束。";
    }
    wrap.appendChild(intro);

    const previewList = document.createElement("div");
    previewList.className = "draft-rec-list";
    const appendTplPreview = (label: string, preview: TemplateAutoSavePreview | null | undefined) => {
      const item = document.createElement("div");
      item.className = "draft-rec-item";
      const head = document.createElement("div");
      head.className = "draft-rec-head";
      const kindTag = document.createElement("span");
      kindTag.className = "draft-rec-kind";
      kindTag.textContent = label;
      const nameEl = document.createElement("strong");
      nameEl.className = "draft-rec-name";
      nameEl.textContent = preview?.templateName || "上次未完成草稿（未命名）";
      head.append(kindTag, nameEl);

      const meta = document.createElement("div");
      meta.className = "draft-rec-meta";
      if (preview) {
        const visLabel = preview.visibility === "0" ? "公开 · 需审核" : "私有 · 免审核";
        const countLabel =
          preview.hasTemplateJson && preview.fieldCount > 0
            ? `已暂存 ${preview.fieldCount} 个控件`
            : "仅暂存第 1 步基础信息";
        meta.textContent = `${visLabel} · ${countLabel}`;
      } else {
        meta.textContent = "未能预读详情，点击下方按钮仍可直接触发原弹窗恢复。";
      }
      item.append(head, meta);

      if (preview?.templateDescription) {
        const desc = document.createElement("div");
        desc.className = "draft-rec-desc";
        desc.textContent = preview.templateDescription;
        item.appendChild(desc);
      }
      previewList.appendChild(item);
    };

    if (isUpload) {
      const item = document.createElement("div");
      item.className = "draft-rec-item";
      const head = document.createElement("div");
      head.className = "draft-rec-head";
      const kindTag = document.createElement("span");
      kindTag.className = "draft-rec-kind";
      kindTag.textContent = "在线填写";
      const nameEl = document.createElement("strong");
      nameEl.className = "draft-rec-name";
      nameEl.textContent = rec.datasetName || "未知数据集";
      head.append(kindTag, nameEl);
      item.appendChild(head);
      if (rec.createTime) {
        const meta = document.createElement("div");
        meta.className = "draft-rec-meta";
        meta.textContent = `暂存时间：${rec.createTime}`;
        item.appendChild(meta);
      }
      previewList.appendChild(item);
    } else {
      if (rec.hasTemplateOption && (!isRecoveredTpl || status === "recovered_template")) {
        appendTplPreview("数据模板", rec.templatePreview);
      }
      if (rec.hasFragmentOption && (!isRecoveredTpl || status === "recovered_fragment")) {
        appendTplPreview("模板片段", rec.fragmentPreview);
      }
    }
    if (previewList.childElementCount > 0) {
      wrap.appendChild(previewList);
    }

    const statusLine = document.createElement("div");
    statusLine.className = `nav-status-line ${
      isRecoveredTpl || status === "recovered_upload_form" ? "ok" : ""
    }`.trim();
    if (rec.statusNote) {
      statusLine.textContent = rec.statusNote;
      statusLine.hidden = false;
    } else {
      statusLine.hidden = true;
    }

    const actions = document.createElement("div");
    actions.className = "card-actions";
    const addRecBtn = (label: string, icon: IconName, action: DraftRecoveryAction, primary = false) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = primary ? "btn primary" : "btn";
      btn.append(createIcon(icon, 13), document.createTextNode(label));
      btn.addEventListener("click", () => {
        if (btn.disabled) return;
        callbacks.onDraftRecoveryAction?.(action, rec, {
          statusEl: statusLine,
          buttonEl: btn,
          cardEl: wrap
        });
      });
      actions.appendChild(btn);
      return btn;
    };

    if (isPending) {
      if (isUpload) {
        addRecBtn("继续填写", "check-circle", "recover_upload_form", true);
        addRecBtn("取消（留在本页）", "x", "dismiss");
      } else {
        if (hasConflict) {
          addRecBtn("忽略旧暂存，继续填入新模板", "wand", "continue_new_template", true);
        }
        if (rec.hasTemplateOption) {
          addRecBtn("继续创建模板", "layout-template", "recover_template", !hasConflict);
        }
        if (rec.hasFragmentOption) {
          addRecBtn(
            "继续创建片段",
            "layers",
            "recover_fragment",
            !hasConflict && !rec.hasTemplateOption
          );
        }
        addRecBtn("取消（暂不恢复）", "x", "dismiss");
      }
      const hint = document.createElement("div");
      hint.className = "draft-rec-footnote";
      hint.textContent = "提示：平台「取消」仅关闭本次弹窗，不会删除后端暂存，下次重新进入仍会提醒。";
      wrap.append(actions, hint, statusLine);
    } else if (isRecoveredTpl) {
      addRecBtn(
        status === "recovered_fragment" ? "进入第 2 步（片段设计）" : "进入第 2 步（模板设计）",
        "arrow-right",
        "advance_step2",
        true
      );
      wrap.append(actions, statusLine);
    } else {
      wrap.appendChild(statusLine);
    }

    return wrap;
  }

  if (card.kind === "platform_action" && typeof data.actionType === "string") {
    const action = structuredClone(data as unknown as PlatformActionCardData);
    const isExecuted = action.status === "executed";
    const isDanger = action.riskLevel === "L2_danger";
    const isWarn = action.riskLevel === "L2_warn";
    wrap.classList.add(
      "pa-card",
      isDanger ? "risk-danger" : isWarn ? "risk-warn" : "risk-l1"
    );

    const riskPill = document.createElement("span");
    riskPill.className = `pill ${
      isExecuted ? "green" : isDanger ? "red" : isWarn ? "amber" : "blue"
    }`;
    riskPill.textContent = isExecuted
      ? "已执行"
      : isDanger
        ? "L2 高危 · 需二次确认"
        : isWarn
          ? "L2 · 需二次确认"
          : "L1 · 单击生效";

    const headIcon: IconName = isExecuted
      ? "check-circle"
      : action.actionType.startsWith("delete_")
        ? "trash"
        : isDanger || isWarn
          ? "alert-triangle"
          : "sparkles";
    wrap.appendChild(buildCardTitle(headIcon, action.title || card.title || "受控操作确认", riskPill));

    if (action.summary) {
      const sumEl = document.createElement("p");
      sumEl.className = "pa-summary";
      sumEl.textContent = action.summary;
      wrap.appendChild(sumEl);
    }

    if (Array.isArray(action.details) && action.details.length > 0) {
      const dl = document.createElement("dl");
      dl.className = "pa-kv";
      for (const row of action.details) {
        if (!row?.label || !row?.value) continue;
        const div = document.createElement("div");
        div.className = "pa-kv-row";
        const dt = document.createElement("dt");
        dt.textContent = row.label;
        const dd = document.createElement("dd");
        dd.textContent = row.value;
        div.append(dt, dd);
        dl.appendChild(div);
      }
      if (dl.childElementCount > 0) wrap.appendChild(dl);
    }

    if (action.warningNote && !isExecuted) {
      const warnBox = document.createElement("div");
      warnBox.className = `pa-warn-banner ${isDanger ? "" : "warn"}`.trim();
      warnBox.append(createIcon("alert-triangle", 13), document.createTextNode(action.warningNote));
      wrap.appendChild(warnBox);
    }

    const statusLine = document.createElement("div");
    statusLine.className = `nav-status-line ${
      isExecuted ? "ok" : action.status === "failed" ? "err" : ""
    }`.trim();
    if (action.statusMessage) {
      statusLine.textContent = action.statusMessage;
      statusLine.hidden = false;
    } else {
      statusLine.hidden = true;
    }

    const needsEvalFile = action.actionType === "prepublish_template" && action.templateType === "0";
    let uploadedFiles = Array.isArray(action.uploadedFiles) ? [...action.uploadedFiles] : [];
    const actions = document.createElement("div");
    actions.className = "card-actions";
    const execBtn = document.createElement("button");
    execBtn.type = "button";
    const syncExecDisabled = () => {
      execBtn.disabled = isExecuted || (needsEvalFile && uploadedFiles.length === 0);
      if (!isExecuted && needsEvalFile && uploadedFiles.length === 0) {
        execBtn.title = "请先上传《数据模板专家评价表》附件后再提交预发布";
      } else {
        execBtn.title = "";
      }
    };

    if (needsEvalFile && !isExecuted) {
      const attachBox = document.createElement("div");
      attachBox.className = "pa-attach-box";
      const head = document.createElement("div");
      head.className = "pa-attach-head";
      const lbl = document.createElement("span");
      lbl.textContent = "专家评价表附件（数据模板预发布必填）";
      const tplLink = document.createElement("a");
      tplLink.className = "btn-link-inline";
      tplLink.href = `${TARGET_ORIGIN}${TARGET_PATH}/${encodeURIComponent("数据模板专家评价表.docx")}`;
      tplLink.target = "_blank";
      tplLink.rel = "noopener noreferrer";
      tplLink.append(createIcon("download", 11), document.createTextNode("下载评价表模板"));
      head.append(lbl, tplLink);

      const chipList = document.createElement("div");
      chipList.className = "pa-attach-list";
      const repaintFiles = () => {
        chipList.replaceChildren();
        action.uploadedFiles = [...uploadedFiles];
        data.uploadedFiles = [...uploadedFiles];
        if (uploadedFiles.length === 0) {
          const hint = document.createElement("span");
          hint.className = "draft-rec-meta";
          hint.textContent = "尚未上传评价表文件（支持 .docx / .doc / .pdf）";
          chipList.appendChild(hint);
        } else {
          uploadedFiles.forEach((f, idx) => {
            const chip = document.createElement("span");
            chip.className = "ds-chip";
            const txt = document.createElement("span");
            txt.className = "ds-chip-txt";
            txt.textContent = f.fileName;
            const rm = document.createElement("button");
            rm.type = "button";
            rm.className = "ds-chip-rm";
            rm.textContent = "×";
            rm.setAttribute("aria-label", `移除 ${f.fileName}`);
            rm.addEventListener("click", () => {
              uploadedFiles = uploadedFiles.filter((_, i) => i !== idx);
              repaintFiles();
              syncExecDisabled();
            });
            chip.append(txt, rm);
            chipList.appendChild(chip);
          });
        }
      };
      repaintFiles();

      const fileInput = document.createElement("input");
      fileInput.type = "file";
      fileInput.accept = ".docx,.doc,.pdf";
      fileInput.hidden = true;
      const uploadBtn = document.createElement("button");
      uploadBtn.type = "button";
      uploadBtn.className = "btn";
      uploadBtn.append(createIcon("paperclip", 12), document.createTextNode("上传专家评价表"));
      uploadBtn.addEventListener("click", () => fileInput.click());
      fileInput.addEventListener("change", () => {
        const picked = fileInput.files?.[0];
        fileInput.value = "";
        if (!picked) return;
        callbacks.onUploadPrepublishFile?.(picked, structuredClone(action), {
          statusEl: statusLine,
          buttonEl: uploadBtn,
          cardEl: wrap
        });
      });
      attachBox.append(head, chipList, uploadBtn, fileInput);
      wrap.appendChild(attachBox);
    }

    syncExecDisabled();
    execBtn.className = `btn ${isExecuted ? "" : isDanger ? "danger" : "primary"}`.trim();
    execBtn.append(
      createIcon(
        isExecuted
          ? "check-circle"
          : action.actionType.startsWith("delete_") || action.actionType === "batch_delete_records"
            ? "trash"
            : isDanger || isWarn
              ? "shield-check"
              : "sparkles",
        13
      ),
      document.createTextNode(isExecuted ? "已完成" : action.confirmButtonLabel || "确认执行")
    );
    execBtn.addEventListener("click", () => {
      if (execBtn.disabled) return;
      callbacks.onExecutePlatformAction?.(
        structuredClone({ ...action, ...(needsEvalFile ? { uploadedFiles } : {}) }),
        {
          statusEl: statusLine,
          buttonEl: execBtn,
          cardEl: wrap
        }
      );
    });
    actions.appendChild(execBtn);
    wrap.append(actions, statusLine);
    return wrap;
  }

  if (card.kind === "dataset_export" && typeof data.datasetId === "string") {
    const exp = structuredClone(data as unknown as DatasetExportCardData);
    wrap.classList.add("exp-card");
    if (exp.exportId) {
      wrap.dataset.exportId = exp.exportId;
    }

    const statusBadgeMap: Record<DatasetExportCardData["status"], { cls: string; txt: string }> = {
      ready: { cls: "blue", txt: "已预检 · 待启动" },
      running: { cls: "amber", txt: "服务端分卷打包中" },
      paused: { cls: "amber", txt: "已暂停" },
      completed: { cls: "green", txt: "分卷打包完成" },
      failed: { cls: "red", txt: "导出失败" },
      cancelled: { cls: "amber", txt: "已取消" }
    };
    const badgeInfo = statusBadgeMap[exp.status] || statusBadgeMap.ready;
    const pill = document.createElement("span");
    pill.className = `pill ${badgeInfo.cls}`;
    pill.textContent = badgeInfo.txt;
    wrap.appendChild(buildCardTitle("download", card.title || `官方分卷导出：${exp.datasetName}`, pill));

    const dl = document.createElement("dl");
    dl.className = "pa-kv";
    const kvRows: Array<{ label: string; value: string }> = [
      { label: "数据集名称", value: exp.datasetName },
      { label: "数据集 ID", value: exp.datasetId }
    ];
    if (exp.precheck?.totalRows != null) {
      kvRows.push({ label: "数据总量", value: `${exp.precheck.totalRows.toLocaleString()} 条` });
    }
    if (exp.precheck?.estimatedPartCount != null) {
      kvRows.push({ label: "预估分卷", value: `${exp.precheck.estimatedPartCount} 卷` });
    }
    if (exp.taskId) {
      kvRows.push({ label: "导出任务 ID", value: exp.taskId });
    }
    for (const r of kvRows) {
      const row = document.createElement("div");
      row.className = "pa-kv-row";
      const dt = document.createElement("dt");
      dt.textContent = r.label;
      const dd = document.createElement("dd");
      dd.textContent = r.value;
      row.append(dt, dd);
      dl.appendChild(row);
    }
    wrap.appendChild(dl);

    if (exp.precheck?.rejectReason) {
      const warn = document.createElement("div");
      warn.className = "pa-warn-banner";
      warn.append(createIcon("alert-triangle", 13), document.createTextNode(`预检拦截：${exp.precheck.rejectReason}`));
      wrap.appendChild(warn);
    }

    const statusLine = document.createElement("div");
    statusLine.className = `nav-status-line ${
      exp.status === "completed" ? "ok" : exp.status === "failed" ? "err" : ""
    }`.trim();
    if (exp.statusMessage) {
      statusLine.textContent = exp.statusMessage;
      statusLine.hidden = false;
    } else {
      statusLine.hidden = true;
    }

    const isPreStart = exp.status === "ready" && !exp.taskId;
    if (isPreStart) {
      const optRow = document.createElement("div");
      optRow.className = "exp-opt-row";
      const fmtSeg = document.createElement("div");
      fmtSeg.className = "stream-speed-seg";
      const fmtBtns = new Map<"JSON" | "XLSX", HTMLButtonElement>();
      (["JSON", "XLSX"] as const).forEach((fmt) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = `stream-speed-btn ${exp.format === fmt ? "active" : ""}`.trim();
        b.textContent = fmt === "JSON" ? "JSON 标准包" : "Excel (XLSX)";
        b.addEventListener("click", () => {
          exp.format = fmt;
          exp.templateType = fmt === "XLSX" ? "DEFAULT" : undefined;
          data.format = fmt;
          fmtBtns.forEach((btn, k) => btn.classList.toggle("active", k === fmt));
        });
        fmtBtns.set(fmt, b);
        fmtSeg.appendChild(b);
      });

      const chkRow = document.createElement("div");
      chkRow.className = "exp-check-row";
      const mkChk = (label: string, init: boolean, onChange: (v: boolean) => void) => {
        const l = document.createElement("label");
        const inp = document.createElement("input");
        inp.type = "checkbox";
        inp.checked = init;
        inp.addEventListener("change", () => onChange(inp.checked));
        l.append(inp, document.createTextNode(label));
        return l;
      };
      chkRow.append(
        mkChk("包含数据内容", exp.includeData, (v) => {
          exp.includeData = v;
          data.includeData = v;
        }),
        mkChk("包含图片/附件", exp.includeAttachments, (v) => {
          exp.includeAttachments = v;
          data.includeAttachments = v;
        })
      );
      optRow.append(fmtSeg, chkRow);
      wrap.appendChild(optRow);
    }

    const actions = document.createElement("div");
    actions.className = "card-actions";
    if (isPreStart) {
      const startBtn = document.createElement("button");
      startBtn.type = "button";
      startBtn.className = "btn primary";
      startBtn.disabled = exp.precheck?.canExport === false;
      startBtn.append(createIcon("download", 13), document.createTextNode("启动官方异步分卷导出"));
      startBtn.addEventListener("click", () => {
        if (startBtn.disabled) return;
        if (!exp.includeData && !exp.includeAttachments) {
          statusLine.hidden = false;
          statusLine.className = "nav-status-line warn";
          statusLine.textContent = "请至少勾选「包含数据内容」或「包含图片/附件」。";
          return;
        }
        callbacks.onDatasetExportAction?.("start", structuredClone(exp), {
          statusEl: statusLine,
          buttonEl: startBtn,
          cardEl: wrap
        });
      });
      actions.appendChild(startBtn);
    } else if (exp.taskId) {
      const refBtn = document.createElement("button");
      refBtn.type = "button";
      refBtn.className = "btn primary";
      refBtn.append(createIcon("refresh", 12), document.createTextNode("刷新分卷列表"));
      refBtn.addEventListener("click", () =>
        callbacks.onDatasetExportAction?.("refresh_parts", structuredClone(exp), {
          statusEl: statusLine,
          buttonEl: refBtn,
          cardEl: wrap
        })
      );
      actions.appendChild(refBtn);

      if (exp.status === "running" || exp.status === "paused") {
        const isPaused = exp.status === "paused";
        const toggleBtn = document.createElement("button");
        toggleBtn.type = "button";
        toggleBtn.className = "btn";
        toggleBtn.append(
          createIcon(isPaused ? "play" : "pause", 12),
          document.createTextNode(isPaused ? "继续打包" : "暂停打包")
        );
        toggleBtn.addEventListener("click", () =>
          callbacks.onDatasetExportAction?.(isPaused ? "resume" : "pause", structuredClone(exp), {
            statusEl: statusLine,
            buttonEl: toggleBtn,
            cardEl: wrap
          })
        );
        const cancelBtn = document.createElement("button");
        cancelBtn.type = "button";
        cancelBtn.className = "btn danger";
        cancelBtn.append(createIcon("x-circle", 12), document.createTextNode("取消导出"));
        cancelBtn.addEventListener("click", () =>
          callbacks.onDatasetExportAction?.("cancel", structuredClone(exp), {
            statusEl: statusLine,
            buttonEl: cancelBtn,
            cardEl: wrap
          })
        );
        actions.append(toggleBtn, cancelBtn);
      }
    }
    wrap.appendChild(actions);

    const parts = Array.isArray(exp.parts) ? exp.parts : [];
    if (parts.length > 0 && exp.taskId) {
      const partList = document.createElement("div");
      partList.className = "exp-part-list";
      for (const p of parts) {
        const row = document.createElement("div");
        row.className = "exp-part-row";
        const meta = document.createElement("div");
        meta.className = "exp-part-meta";
        const nm = document.createElement("div");
        nm.className = "exp-part-name";
        nm.textContent = p.fileName || `第 ${p.partNo} 卷`;
        nm.title = nm.textContent;
        const sub = document.createElement("div");
        sub.className = "exp-part-sub";
        const subParts = [`第 ${p.partNo} 卷`];
        if (p.byteSize != null && p.byteSize > 0) subParts.push(formatBytesShort(p.byteSize));
        if (p.rowCount != null) subParts.push(`${p.rowCount} 条`);
        if (p.status) subParts.push(p.status);
        sub.textContent = subParts.join(" · ");
        meta.append(nm, sub);

        const dlBtn = document.createElement("button");
        dlBtn.type = "button";
        dlBtn.className = "btn";
        dlBtn.append(createIcon("download", 12), document.createTextNode("下载"));
        dlBtn.addEventListener("click", () =>
          callbacks.onDatasetExportAction?.("download_part", structuredClone(exp), {
            statusEl: statusLine,
            buttonEl: dlBtn,
            cardEl: wrap,
            partNo: p.partNo,
            fileName: p.fileName
          })
        );
        row.append(meta, dlBtn);
        partList.appendChild(row);
      }
      wrap.appendChild(partList);
    }

    wrap.appendChild(statusLine);
    return wrap;
  }

  if (card.kind === "canvas_edit_batch") {
    const batch = data as unknown as CanvasEditBatchCardData;
    wrap.dataset.canvasBatchId = batch.batchId || "";

    const statusMeta: Record<
      CanvasEditBatchCardData["status"],
      { text: string; pillClass: string; icon: IconName }
    > = {
      pending_auto: { text: "准备执行", pillClass: "pill info", icon: "sparkles" },
      running: { text: "执行中…", pillClass: "pill info", icon: "sparkles" },
      done: { text: "已完成", pillClass: "pill ok", icon: "check-circle" },
      partial: { text: "部分完成", pillClass: "pill warn", icon: "alert-triangle" },
      aborted: { text: "已停止", pillClass: "pill warn", icon: "alert-triangle" },
      failed: { text: "执行未成功", pillClass: "pill err", icon: "alert-triangle" }
    };
    const meta = statusMeta[batch.status || "pending_auto"] || statusMeta.pending_auto;
    const headRow = document.createElement("div");
    headRow.className = "card-head-row";
    headRow.appendChild(buildCardTitle(meta.icon, card.title || "画布原地直操"));
    const badge = document.createElement("span");
    badge.className = meta.pillClass;
    badge.textContent =
      batch.status === "done" && typeof batch.durationMs === "number"
        ? `${meta.text} · ${(batch.durationMs / 1000).toFixed(1)}s`
        : meta.text;
    headRow.appendChild(badge);
    wrap.appendChild(headRow);

    if (batch.summary) {
      const sumEl = document.createElement("div");
      sumEl.className = "field-hint";
      sumEl.style.marginBottom = "6px";
      sumEl.textContent = batch.summary;
      wrap.appendChild(sumEl);
    }

    const listEl = document.createElement("div");
    listEl.className = "nav-card-list";
    const results = Array.isArray(batch.results) ? batch.results : [];
    const modeLabels: Record<string, string> = {
      native_drag: "拟人拖拽",
      native_dom: "原生直操",
      native_clone: "原生克隆",
      surgical_patch: "局部补丁兜底",
      skipped: "已保护",
      failed: "失败",
      aborted: "已中断"
    };

    if (results.length > 0) {
      for (const r of results) {
        const accent = getCanvasOpAccent(r.op);
        const opLabel = getCanvasOpActionLabel(r.op);
        const row = document.createElement("div");
        row.className = `nav-card-item canvas-op-row accent-${accent}`;
        row.dataset.opAccent = accent;
        row.style.cursor = "default";
        row.style.padding = "7px 9px";
        const top = document.createElement("div");
        top.className = "canvas-op-top";
        const left = document.createElement("div");
        left.className = "canvas-op-left";
        const opPill = document.createElement("span");
        opPill.className = `canvas-op-pill accent-${accent}`;
        opPill.textContent = opLabel;
        const labelSpan = document.createElement("span");
        labelSpan.className = "canvas-op-label";
        labelSpan.textContent = `${r.ok ? "✅" : r.mode === "aborted" ? "⏹️" : "⚠️"} ${r.targetLabel}`;
        left.append(opPill, labelSpan);
        const tag = document.createElement("span");
        tag.className = r.ok ? `pill canvas-mode-pill accent-${accent}` : "pill warn";
        tag.textContent = modeLabels[r.mode] || r.mode;
        top.append(left, tag);
        const msg = document.createElement("div");
        msg.className = "field-hint";
        msg.style.marginTop = "2px";
        msg.textContent = r.message;
        row.append(top, msg);
        listEl.appendChild(row);
      }
    } else if (Array.isArray(batch.operations)) {
      for (const op of batch.operations) {
        const accent = getCanvasOpAccent(op.op);
        const opLabel = getCanvasOpActionLabel(op.op);
        const row = document.createElement("div");
        row.className = `nav-card-item canvas-op-row accent-${accent}`;
        row.dataset.opAccent = accent;
        row.style.cursor = "default";
        row.style.padding = "6px 9px";
        const line = document.createElement("div");
        line.className = "canvas-op-left";
        const opPill = document.createElement("span");
        opPill.className = `canvas-op-pill accent-${accent}`;
        opPill.textContent = opLabel;
        const txt = document.createElement("span");
        txt.className = "canvas-op-label";
        txt.textContent = `${batch.status === "running" ? "⏳" : "•"} ${describeCanvasOperation(op)}`;
        line.append(opPill, txt);
        row.appendChild(line);
        listEl.appendChild(row);
      }
    }
    wrap.appendChild(listEl);

    if (batch.statusNote) {
      const note = document.createElement("div");
      note.className = `nav-status-line ${batch.status === "done" ? "ok" : batch.status === "failed" ? "err" : "warn"}`;
      note.style.marginTop = "6px";
      note.textContent = batch.statusNote;
      wrap.appendChild(note);
    }

    const actionStatusEl = document.createElement("div");
    actionStatusEl.className = "nav-status-line";
    actionStatusEl.hidden = true;

    if (batch.status === "done" || batch.status === "partial") {
      const quickBar = document.createElement("div");
      quickBar.className = "card-actions";
      quickBar.style.marginTop = "8px";

      const isFrag = batch.editorType === "1";
      const primaryAction: "submit_fragment" | "next_to_rules" = isFrag ? "submit_fragment" : "next_to_rules";
      const primaryBtn = document.createElement("button");
      primaryBtn.type = "button";
      primaryBtn.className = "btn primary";
      primaryBtn.append(
        createIcon(isFrag ? "check-circle" : "arrow-right", 12),
        document.createTextNode(isFrag ? "提交模板片段" : "进入下一步（规则配置）")
      );
      primaryBtn.addEventListener("click", () =>
        callbacks.onCanvasQuickAction?.(primaryAction, {
          statusEl: actionStatusEl,
          buttonEl: primaryBtn,
          cardEl: wrap
        })
      );
      quickBar.appendChild(primaryBtn);

      if (batch.canSaveDraft !== false) {
        const draftBtn = document.createElement("button");
        draftBtn.type = "button";
        draftBtn.className = "btn";
        draftBtn.append(createIcon("save", 12), document.createTextNode("暂存草稿"));
        draftBtn.addEventListener("click", () =>
          callbacks.onCanvasQuickAction?.("save_draft", {
            statusEl: actionStatusEl,
            buttonEl: draftBtn,
            cardEl: wrap
          })
        );
        quickBar.appendChild(draftBtn);
      }

      const previewBtn = document.createElement("button");
      previewBtn.type = "button";
      previewBtn.className = "btn";
      previewBtn.append(createIcon("eye", 12), document.createTextNode("预览"));
      previewBtn.addEventListener("click", () =>
        callbacks.onCanvasQuickAction?.("preview", {
          statusEl: actionStatusEl,
          buttonEl: previewBtn,
          cardEl: wrap
        })
      );
      quickBar.appendChild(previewBtn);

      if (batch.status === "partial") {
        const retryBtn = document.createElement("button");
        retryBtn.type = "button";
        retryBtn.className = "btn";
        retryBtn.append(createIcon("refresh", 12), document.createTextNode("重试失败项"));
        retryBtn.addEventListener("click", () => {
          retryBtn.disabled = true;
          callbacks.onRetryCanvasEditBatch?.(structuredClone(batch), { cardEl: wrap });
        });
        quickBar.appendChild(retryBtn);
      }

      wrap.append(quickBar, actionStatusEl);
    } else if (batch.status === "failed" || batch.status === "aborted") {
      if (batch.status === "failed") {
        const failTip = document.createElement("div");
        failTip.className = "field-hint";
        failTip.style.marginTop = "4px";
        failTip.textContent = "以上改动尚未生效，请核对上方原因后点击重试，或直接告诉我调整方案。";
        wrap.appendChild(failTip);
      }
      const actions = document.createElement("div");
      actions.className = "card-actions";
      const retryBtn = document.createElement("button");
      retryBtn.type = "button";
      retryBtn.className = "btn primary";
      retryBtn.append(createIcon("refresh", 12), document.createTextNode("重新在画布执行"));
      retryBtn.addEventListener("click", () => {
        retryBtn.disabled = true;
        callbacks.onRetryCanvasEditBatch?.(structuredClone(batch), { cardEl: wrap });
      });
      actions.appendChild(retryBtn);
      wrap.appendChild(actions);
    }

    return wrap;
  }

  if (card.kind === "user_clarification") {
    const clarify = data as unknown as UserClarificationCardData;
    const questions = Array.isArray(clarify.questions) ? clarify.questions : [];
    const answers = Array.isArray(clarify.answers) ? clarify.answers : [];
    const status = clarify.status || "pending";
    const answeredCount = answers.filter(
      (a) => !a.skipped && ((a.selectedOptions && a.selectedOptions.length > 0) || Boolean(a.customText?.trim()))
    ).length;

    wrap.className = "card clarify-card";
    if (clarify.promptId) {
      wrap.dataset.clarifyPromptId = clarify.promptId;
    }

    const head = document.createElement("div");
    head.className = "clarify-card-head";

    const left = document.createElement("div");
    left.className = "clarify-card-left";
    left.appendChild(
      createIcon(
        status === "answered" ? "check-circle" : "sparkles",
        14,
        `svg-ico${status === "answered" ? " ok" : ""}`
      )
    );
    const titleEl = document.createElement("span");
    titleEl.className = "clarify-card-title";
    titleEl.textContent = clarify.title || card.title || "需求确认";
    left.appendChild(titleEl);

    const pill = document.createElement("span");
    if (status === "answered") {
      pill.className = "clarify-card-pill done";
      pill.textContent = `已确认 ${answeredCount}/${questions.length || answeredCount} 项`;
    } else if (status === "dismissed") {
      pill.className = "clarify-card-pill muted";
      pill.textContent = `已收起 · 共 ${questions.length} 项`;
    } else {
      pill.className = "clarify-card-pill";
      pill.textContent = `共 ${questions.length} 项待确认`;
    }
    left.appendChild(pill);
    head.appendChild(left);

    if (status !== "answered" && questions.length > 0) {
      const openBtn = document.createElement("button");
      openBtn.type = "button";
      openBtn.className = status === "dismissed" ? "btn primary" : "btn";
      openBtn.append(
        createIcon("sparkles", 12),
        document.createTextNode(status === "dismissed" ? "重新打开选择" : "打开选择面板")
      );
      openBtn.addEventListener("click", () => {
        callbacks.onOpenClarificationDock?.(structuredClone(clarify), { cardEl: wrap });
      });
      head.appendChild(openBtn);
    }

    wrap.appendChild(head);

    if (status === "answered" && answers.length > 0) {
      const details = document.createElement("details");
      details.className = "clarify-summary-details";
      const summary = document.createElement("summary");
      summary.textContent = `查看已确认的选择摘要（${answeredCount} 项）`;
      details.appendChild(summary);

      const list = document.createElement("ul");
      list.className = "clarify-summary-list";
      for (const item of answers) {
        const li = document.createElement("li");
        li.className = "clarify-summary-item";
        const qEl = document.createElement("span");
        qEl.className = "clarify-summary-q";
        qEl.textContent = item.question;
        const aEl = document.createElement("span");
        aEl.className = "clarify-summary-a";
        aEl.textContent = summarizeClarificationAnswer(item);
        li.append(qEl, aEl);
        list.appendChild(li);
      }
      details.appendChild(list);
      wrap.appendChild(details);
    } else if (questions.length > 0) {
      const preview = document.createElement("div");
      preview.className = "clarify-card-preview";
      questions.forEach((q, idx) => {
        const chip = document.createElement("span");
        chip.className = "clarify-q-chip";
        chip.title = q.question;
        chip.textContent = questions.length > 1 ? `${idx + 1}. ${q.question}` : q.question;
        preview.appendChild(chip);
      });
      wrap.appendChild(preview);
    }

    return wrap;
  }

  wrap.appendChild(buildCardTitle("sparkles", card.title));
  const notice = document.createElement("div");
  notice.className = "field-hint";
  notice.textContent = String(data.message || "");
  wrap.appendChild(notice);
  return wrap;
}
