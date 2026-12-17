import type { LiveEditorCanvasSnapshot } from "./canvas-ops.js";

export const TARGET_ORIGIN = "http://171.221.175.91:50003";
export const TARGET_PATH = "/database-code";
export const UPLOAD_PAGE_PATH = "/database-code/create/upload-data";
export const API_BASE_URL = `${TARGET_ORIGIN}/dynamics`;
export const TOKEN_COOKIE_NAME = "database-code-Token";
export const TOKEN_COOKIE_URL = `${TARGET_ORIGIN}${UPLOAD_PAGE_PATH}`;

export const UPLOAD_CONFIG = Object.freeze({
  chunkSizeBytes: 5 * 1024 * 1024, // 5 MiB (matches platform AsyncUploadManager & S3/MinIO min part size)
  ipcFrameSizeBytes: 1024 * 1024, // 1 MiB raw slice (~1.33 MiB Base64) per MV3 Port frame
  maxFileSizeBytes: 20 * 1024 * 1024 * 1024, // 20 GiB
  maxFilesPerBatch: 20,
  maxBatchSizeBytes: 20 * 1024 * 1024 * 1024,
  maxChunksPerFile: 10000,
  minInFlightChunksPerFile: 1,
  initialInFlightChunksPerFile: 3,
  maxInFlightChunksPerFile: 5, // Safe inside Chrome's 6 HTTP/1.1 sockets/origin (reserves 1 for control/poll)
  maxInFlightChunks: 9,
  maxActiveFiles: 3,
  maxActiveFilesPerDataset: 1,
  maxRegistrationRequests: 1,
  chunkTimeoutMs: 300_000, // 5 min baseline
  maxChunkTimeoutMs: 900_000, // 15 min adaptive cap for slow links
  maxAutoReconnectAttempts: 3
});

export const DOWNLOAD_BUNDLE_CONFIG = Object.freeze({
  maxFilesPerBundle: 200,
  maxBundleBytes: 100 * 1024 * 1024, // 100 MiB max raw archive payload
  defaultConcurrency: 4,
  maxCachedArtifacts: 10,
  maxTotalCacheBytes: 150 * 1024 * 1024 // 150 MiB LRU CacheStorage cap
});

export const MATCH_THRESHOLDS = Object.freeze({
  strong: 70, // >= 70: 强匹配，直接主推
  weak: 40    // 40..69: 弱匹配，需人工核对；< 40: 未匹配，停止推荐
});

export const TRANSFORM_CONFIG = Object.freeze({
  maxRows: 10_000, // Hard cap for full browser-side tabular conversion (>10k triggers blocking split prompt)
  swInlineMaxRows: 200, // <=200 rows convert inline in SW; >200 sends sample to SW for mapping, full rows compiled locally
  sampleRowsForMapping: 20, // Sample rows forwarded to SW when isSampleOnly=true
  maxStoredPreviewChars: 8_192, // Truncated preview saved in chrome.storage.local sessions (full JSON lives in CacheStorage)
  maxInlineCardJsonChars: 262_144, // 256 KiB inline preview threshold for draft_preview card transport
  maxCsvReadBytes: 48 * 1024 * 1024 // 48 MiB CSV read cap for full conversion
});

export const CHAT_IMAGE_CONFIG = Object.freeze({
  maxImagesPerMessage: 4,
  maxRawBytesPerImage: 12 * 1024 * 1024, // 12 MiB raw clipboard image cap
  maxDimensionPx: 1600, // Keeps screenshot text crisp for OCR/error diagnostics
  maxDataUrlChars: 1_400_000, // ~1 MiB base64 cap per image sent to multimodal model
  maxStoredThumbChars: 24_000 // ~18 KiB compact preview thumbnail persisted in chrome.storage.local
});

export interface ChatImageAttachment {
  id: string;
  name: string;
  mimeType: string;
  width: number;
  height: number;
  byteLength: number;
  /** Resized raster data URL (`data:image/png|jpeg|webp|gif;base64,...`) used for live view & LLM call */
  dataUrl: string;
  /** Compact thumbnail data URL persisted inside chrome.storage.local session history */
  thumbDataUrl?: string;
}

const SAFE_IMAGE_DATA_URL_RE = /^data:image\/(?:png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/i;

/** Strictly allows raster base64 data URLs (rejects SVG/HTML/remote URLs). */
export function isSafeImageDataUrl(value: unknown): value is string {
  return typeof value === "string" && value.length > 32 && SAFE_IMAGE_DATA_URL_RE.test(value);
}

export type DatasetMatchTier = "strong" | "weak" | "unmatched";

/**
 * Strictly honors the explicit `sampleMode` captured on a confirmation card (`"0"` or `"1"`),
 * only falling back to session-level `fallbackSampleMode` when the card does not declare one.
 */
export function resolveUploadSampleMode(
  cardSampleMode: unknown,
  fallbackSampleMode: "0" | "1"
): "0" | "1" {
  if (cardSampleMode === "1") return "1";
  if (cardSampleMode === "0") return "0";
  return fallbackSampleMode === "1" ? "1" : "0";
}

export const SUPPORTED_UPLOAD_EXTENSIONS = [
  ".zip",
  ".json",
  ".xlsx",
  ".xls",
  ".csv",
  ".rar"
] as const;

export const UPLOAD_PHASE_LABELS: Record<string, string> = {
  "0": "上传中",
  "1": "合并中",
  "2": "上传完成",
  "3": "等待解析",
  "4": "解析中",
  "5": "解析完成",
  "6": "解析失败",
  "7": "已取消",
  "8": "上传/合并失败",
  "9": "已暂停",
  "10": "上传中断"
};

export const UPLOAD_SUCCESS_PHASES = new Set(["2", "3", "4", "5", "6"]);
export const UPLOAD_TERMINAL_PHASES = new Set(["5", "6", "7", "8"]);

export type ReasoningEffortLevel =
  | "default"
  | "none"
  | "minimal"
  | "low"
  | "medium"
  | "high"
  | "xhigh"
  | "max";

export interface ModelCatalogEntry {
  id: string;
  ownedBy?: string;
  rawSupportedParameters?: string[];
  rawReasoningEfforts?: string[];
  supportsReasoning?: boolean;
}

export interface ProviderConfig {
  id: string;
  name: string;
  baseUrl: string;
  apiKey: string;
  models: string[];
  selectedModel: string;
  reasoningEffort: ReasoningEffortLevel;
  modelReasoningEfforts: Record<string, ReasoningEffortLevel>;
  modelCatalog: Record<string, ModelCatalogEntry>;
  createdAt: number;
  updatedAt: number;
}

export interface ProviderPublicView extends Omit<ProviderConfig, "apiKey"> {
  hasApiKey: boolean;
  apiKeyPreview: string;
}

export type StreamSpeedMode = "gentle" | "standard" | "instant";

export interface StreamSpeedPreset {
  value: StreamSpeedMode;
  label: string;
  description: string;
  baseCps: number;
  maxCps: number;
  comfortBuffer: number;
  catchUpFactor: number;
  doneDrainMs: number;
}

export const STREAM_SPEED_PRESETS: Readonly<Record<StreamSpeedMode, StreamSpeedPreset>> = Object.freeze({
  gentle: {
    value: "gentle",
    label: "柔和",
    description: "约 35~50 字/秒，舒缓跟读",
    baseCps: 38,
    maxCps: 180,
    comfortBuffer: 24,
    catchUpFactor: 1.2,
    doneDrainMs: 1000
  },
  standard: {
    value: "standard",
    label: "标准",
    description: "约 55~85 字/秒，积压时平滑追赶",
    baseCps: 62,
    maxCps: 360,
    comfortBuffer: 16,
    catchUpFactor: 2.2,
    doneDrainMs: 750
  },
  instant: {
    value: "instant",
    label: "极速直出",
    description: "不限速直出，保留增量流畅渲染",
    baseCps: 0,
    maxCps: 0,
    comfortBuffer: 0,
    catchUpFactor: 0,
    doneDrainMs: 0
  }
});

export function normalizeStreamSpeedMode(value: unknown): StreamSpeedMode {
  if (value === "gentle" || value === "standard" || value === "instant") {
    return value;
  }
  return "standard";
}

export interface AppSettings {
  providers: ProviderConfig[];
  activeProviderId: string | null;
  displayMode: "floating" | "split";
  theme: "light" | "dark";
  streamSpeed: StreamSpeedMode;
  onboardingDismissed?: boolean;
  splitWidth: number;
  floatingRect: {
    width: number;
    height: number;
    right: number;
    bottom: number;
  };
}

export interface SanitizedProviderExport {
  name: string;
  baseUrl: string;
  models: string[];
  selectedModel: string;
  reasoningEffort: ReasoningEffortLevel;
  modelReasoningEfforts: Record<string, ReasoningEffortLevel>;
  modelCatalog?: Record<string, ModelCatalogEntry>;
}

export interface SanitizedSettingsExport {
  schemaVersion: 1;
  exportedAt: string;
  app: "materials-agents-tool";
  note: string;
  displayMode: "floating" | "split";
  theme: "light" | "dark";
  streamSpeed?: StreamSpeedMode;
  activeProviderName: string | null;
  providers: SanitizedProviderExport[];
}

export interface ValidationIssue {
  code: string;
  severity: "blocking" | "warning" | "info";
  message: string;
  detail?: string;
}

export interface FileInspectionReport {
  fileIdLocal: string;
  filename: string;
  extension: string;
  size: number;
  lastModified: number;
  totalChunks: number;
  kind:
    | "batch-zip-json"
    | "batch-zip-excel"
    | "batch-zip-csv"
    | "batch-zip-other"
    | "json"
    | "excel"
    | "csv"
    | "rar"
    | "unknown";
  entryCount: number;
  uncompressedBytes: number;
  jsonFilename: string | null;
  excelFilename: string | null;
  csvFilename?: string | null;
  datasetId: string | null;
  templateId: string | null;
  templateNameHint: string | null;
  recordCount: number | null;
  sectionNames: string[];
  fieldSampleNames: string[];
  totalFieldCount?: number;
  imageCount: number;
  otherBinaryCount: number;
  referencedAttachmentCount: number;
  missingAttachments: string[];
  extraAttachmentCount: number;
  samplePreview: string;
  issues: ValidationIssue[];
  blockingIssues: ValidationIssue[];
  warningIssues: ValidationIssue[];
  canUpload: boolean;
  inspectDurationMs: number;
}

export interface CatalogNode {
  id: string;
  name: string;
  level?: number;
  parentId?: string | null;
  datasetCount?: number;
  templateCount?: number;
  pathNames?: string[];
  children?: CatalogNode[];
}

export interface DatasetCandidate {
  datasetId: string;
  datasetName: string;
  templateId: string | null;
  templateName: string | null;
  catalogIds: string[];
  catalogName: string | null;
  catalogPathNames: string[];
  dataVisibility: string | null;
  dataCount: number | null;
  reviewStatus: string | null;
  deptName: string | null;
  writable: boolean;
  matchType:
    | "exact-dataset-id"
    | "exact-template-id"
    | "filename-template"
    | "semantic"
    | "unmatched"
    | "reference-only";
  matchTier?: DatasetMatchTier;
  score: number;
  matchedFields?: string[];
  missingRequiredFields?: string[];
  reason: string;
}

export interface PageStateSnapshot {
  url: string;
  isUploadPage: boolean;
  selectedCatalogTags: string[];
  selectedDatasetName: string;
  hasSampleToggle: boolean;
  sampleMode: "0" | "1";
  uploadMode: "inline" | "batch";
  hasDraftModal: boolean;
  batchMounted: boolean;
  /** Normalized route path relative to /database-code (e.g. /user-info/user-template) */
  routePath?: string;
  /** Human-readable title of the active platform route */
  routeTitle?: string;
  /** Entity IDs automatically parsed from the active platform page URL */
  urlDatasetId?: string | null;
  urlDatasetName?: string | null;
  urlTemplateId?: string | null;
  urlRecordId?: string | null;
  urlDirectoryId?: string | null;
  /** True when the user explicitly clicked × on the context pill to detach page entity binding */
  contextIgnored?: boolean;
  /** Live DOM widget tree captured whenever the user is on /create-template-manage/editor */
  editorCanvas?: LiveEditorCanvasSnapshot | null;
}

export type WorkflowStage =
  | "idle"
  | "file_inspected"
  | "awaiting_dataset_choice"
  | "dataset_filled"
  | "awaiting_batch_switch"
  | "batch_ready"
  | "awaiting_upload_confirm"
  | "uploading"
  | "completed"
  | "failed";

export interface PlatformUserInfo {
  userId: string;
  userName: string;
  nickName: string;
  deptId: string | null;
  deptName: string | null;
  roles: string[];
}

export interface AuthStatusResult {
  ok: boolean;
  authorized: boolean;
  user: PlatformUserInfo | null;
  code?: string;
}

export interface AgentActionCard {
  kind:
    | "file_inspection"
    | "dataset_recommendations"
    | "batch_switch_confirm"
    | "upload_confirm"
    | "upload_progress"
    | "diagnostic_notice"
    | "template_download"
    | "draft_preview"
    | "download_artifact"
    | "page_link_fallback"
    | "writable_datasets"
    | "batch_match_manifest"
    | "batch_upload_progress"
    | "page_navigation"
    | "template_design_draft"
    | "template_next_step"
    | "dataset_design_draft"
    | "dataset_next_step"
    | "draft_recovery"
    | "platform_action"
    | "dataset_export"
    | "canvas_edit_batch"
    | "user_clarification";
  title: string;
  data: Record<string, unknown>;
}

export interface UserClarificationOption {
  label: string;
  description?: string;
  recommended?: boolean;
}

export interface UserClarificationQuestion {
  id: string;
  question: string;
  hint?: string;
  multiSelect?: boolean;
  options: UserClarificationOption[];
  allowCustom?: boolean;
  customPlaceholder?: string;
}

export interface UserClarificationAnswerRecord {
  questionId: string;
  question: string;
  selectedOptions: string[];
  customText?: string;
  skipped?: boolean;
}

export type UserClarificationStatus = "pending" | "answered" | "dismissed";

export interface UserClarificationCardData {
  promptId: string;
  title: string;
  intro: string;
  sourceIntent: ReplayableAgentIntent;
  sourceAgent?: string;
  questions: UserClarificationQuestion[];
  status: UserClarificationStatus;
  answers?: UserClarificationAnswerRecord[];
  submittedText?: string;
  answeredAt?: number;
}

export type PlatformActionType =
  | "delete_template"
  | "delete_fragment"
  | "delete_dataset"
  | "set_template_disable_status"
  | "set_dataset_disable_status"
  | "toggle_collection"
  | "submit_dataset_review"
  | "recall_dataset_review"
  | "prerelease_dataset"
  | "prepublish_template"
  | "sync_audit_status"
  | "batch_delete_records"
  | "cancel_record_operation"
  | "copy_records_to_sample";

export type PlatformActionRiskLevel = "L1" | "L2_warn" | "L2_danger";

export interface PlatformActionCardData {
  actionId: string;
  actionType: PlatformActionType;
  riskLevel: PlatformActionRiskLevel;
  title: string;
  summary: string;
  warningNote?: string;
  targetId: string;
  targetName: string;
  /** Optional secondary ID (e.g. datasetId when toggling a business record collection) */
  secondaryId?: string;
  /** For set_*_disable_status: "2" = 停用, "1" = 启用/恢复正常 */
  disableStatus?: "1" | "2";
  /** For toggle_collection: asset or record target kind */
  collectionTargetKind?: "dataset" | "template" | "fragment" | "data";
  /** For toggle_collection: 1 = 收藏, 0 = 取消收藏 */
  collectionStatus?: 0 | 1;
  /** For record-level actions (submit/recall review, batch delete, cancel op, copy to sample) */
  recordIds?: string[];
  /** For dataset-level submit/recall review across all eligible records */
  selectAll?: boolean;
  /** For sync_audit_status: 0 = dataset, 1 = template */
  syncType?: 0 | 1;
  /** For prepublish_template: "0" = data template (requires expert eval file), "1" = fragment */
  templateType?: "0" | "1";
  /** Uploaded attachment descriptors for template pre-publish */
  uploadedFiles?: Array<{ fileName: string; fileUrl: string }>;
  details?: Array<{ label: string; value: string }>;
  confirmButtonLabel: string;
  status?: "pending" | "executed" | "failed";
  statusMessage?: string;
}

export interface DatasetExportPartItem {
  partNo: number;
  fileName?: string;
  byteSize?: number;
  rowCount?: number;
  status?: string;
}

export interface DatasetExportCardData {
  exportId: string;
  datasetId: string;
  datasetName: string;
  format: "JSON" | "XLSX";
  templateType?: string;
  includeData: boolean;
  includeAttachments: boolean;
  precheck?: {
    canExport?: boolean;
    totalRows?: number | null;
    estimatedPartCount?: number | null;
    rejectReason?: string | null;
  };
  taskId?: string | null;
  status: "ready" | "running" | "paused" | "completed" | "failed" | "cancelled";
  parts?: DatasetExportPartItem[];
  statusMessage?: string;
}

export type TemplateNextStepStage = "editor_empty" | "editor_ready" | "rule_config" | "completed";

export interface TemplateNextStepCardData {
  step: TemplateNextStepStage;
  templateType: "0" | "1";
  templateName: string;
  templateDescription?: string;
  visibility: "0" | "1";
  directoryId?: string;
  directoryName?: string;
  widgetCount?: number;
  missingSections?: string[];
  /** Number of fields present in recovered `activeTemplateDraft` when the editor canvas shows 0 widgets */
  uninjectedFieldCount?: number;
  source?: "injected" | "recovered" | "detected";
  templateId?: string | null;
  flowDataKey?: string | null;
  hasSaveDraftButton?: boolean;
  isUpdateMode?: boolean;
  wholeTemplateChecked?: boolean;
  checkedFieldRuleCount?: number;
  modeNote?: string;
}

export type DatasetNextStepStage = "ready_to_design" | "completed";

export interface DatasetNextStepCardData {
  step: DatasetNextStepStage;
  datasetId?: string | null;
  datasetName?: string;
  dataVisibility?: "0" | "1" | "2";
  templateId?: string | null;
  templateName?: string;
  directoryId?: string;
  directoryName?: string;
  templateDescription?: string;
  pendingFileName?: string;
  pendingFileIdLocal?: string | null;
  pendingFileKind?: FileInspectionReport["kind"] | null;
}

export type DraftRecoveryKind = "template_autosave" | "upload_form_draft";

export type DraftRecoveryStatus =
  | "pending"
  | "recovered_template"
  | "recovered_fragment"
  | "recovered_upload_form"
  | "dismissed"
  | "continued_new_template"
  | "closed_externally";

export type DraftRecoveryAction =
  | "recover_template"
  | "recover_fragment"
  | "advance_step2"
  | "recover_upload_form"
  | "continue_new_template"
  | "dismiss";

export interface TemplateAutoSavePreview {
  templateType: "0" | "1";
  templateName: string;
  templateDescription?: string;
  visibility: "0" | "1";
  isConsent?: "1" | "0";
  directoryId?: string;
  fieldCount: number;
  hasTemplateJson: boolean;
}

export interface DraftRecoveryCardData {
  kind: DraftRecoveryKind;
  signature: string;
  status: DraftRecoveryStatus;
  hasTemplateOption?: boolean;
  hasFragmentOption?: boolean;
  templatePreview?: TemplateAutoSavePreview | null;
  fragmentPreview?: TemplateAutoSavePreview | null;
  datasetName?: string;
  createTime?: string;
  pendingNewTemplateName?: string;
  pendingNewTemplateType?: "0" | "1";
  statusNote?: string;
}

export type PlatformNavAccessStatus = "accessible" | "login_required" | "restricted";

export interface PlatformNavCandidate {
  id: string;
  title: string;
  module: string;
  /** Canonical absolute same-origin URL under http://171.221.175.91:50003/database-code/... */
  url: string;
  /** Path + optional query relative to origin (e.g. /database-code/create/upload-data?dataset_id=...) */
  fullPath: string;
  /** Vue Router route path relative to /database-code (e.g. /create/upload-data) */
  routePath: string;
  reason: string;
  kind: "menu" | "dataset" | "template" | "search" | "fallback";
  accessStatus: PlatformNavAccessStatus;
  accessNote?: string;
  /** Optional entity badge (e.g. datasetId / templateId / search keyword) */
  entityLabel?: string;
  /** Server-side hint whether this matches pageState.url at generation time (re-checked live in UI) */
  isCurrent?: boolean;
}

export interface PageNavigationCardData {
  query: string;
  summaryNote?: string;
  fallbackUsed?: boolean;
  authorized?: boolean;
  candidates: PlatformNavCandidate[];
}

export interface BatchMatchItemResult {
  fileIdLocal: string;
  filename: string;
  size: number;
  totalChunks: number;
  kind: FileInspectionReport["kind"];
  recordCount: number | null;
  imageCount: number;
  referencedAttachmentCount: number;
  missingAttachmentCount: number;
  blockingIssues: ValidationIssue[];
  warningIssues: ValidationIssue[];
  canUpload: boolean;
  matchTier: DatasetMatchTier;
  topScore: number;
  selectedDatasetId: string | null;
  sampleMode: "0" | "1";
  checked: boolean;
  writableCandidates: DatasetCandidate[];
  fallbackWritableCandidates: DatasetCandidate[];
  referenceCandidates: DatasetCandidate[];
}

export interface BatchUploadQueueItem {
  queueItemId: string;
  taskId: string | null;
  fileIdLocal: string;
  fileName: string;
  fileSize: number;
  totalChunks: number;
  datasetId: string;
  datasetName: string;
  templateId: string;
  templateName: string;
  sample: "0" | "1";
  state: "queued" | "running" | "polling" | "paused" | "completed" | "failed" | "cancelled";
  snapshot: UploadTaskSnapshot | null;
  errorMessage: string | null;
}

export interface BatchUploadQueueSnapshot {
  batchId: string;
  createdAt: number;
  updatedAt: number;
  queuePaused: boolean;
  items: BatchUploadQueueItem[];
}

/**
 * Deterministic serial batch queue selector:
 * - Allows at most 1 item in local transfer (`state === "running"`, i.e. prechecking/uploading/merging).
 * - As soon as the running item enters server-side `polling` (post-merge), `completed`, `failed`,
 *   `paused`, or `cancelled`, returns the next `"queued"` item index (unless the whole queue is paused).
 */
export function selectNextBatchQueueIndex(queue: BatchUploadQueueSnapshot): number {
  if (queue.queuePaused) return -1;
  if (queue.items.some((item) => item.state === "running")) return -1;
  return queue.items.findIndex((item) => item.state === "queued");
}

export interface DownloadArtifactItemSummary {
  fileName: string;
  sourceId?: string;
  sourceName?: string;
  format?: string;
  byteLength: number;
  status: "ok" | "fallback" | "failed";
  note?: string;
}

export interface DownloadArtifactMeta {
  artifactId: string;
  fileName: string;
  mimeType: string;
  byteLength: number;
  rawByteLength: number;
  fileCount: number;
  okCount: number;
  fallbackCount: number;
  failedCount: number;
  createdAt: number;
  summaryText: string;
  items: DownloadArtifactItemSummary[];
  truncatedItems?: boolean;
}

export interface TransformSourcePayload {
  sourceKind: "excel" | "csv" | "json" | "zip-excel" | "zip-csv" | "text";
  fileIdLocal?: string | null;
  fileName?: string | null;
  rawJsonText?: string | null;
  sheetName?: string | null;
  headers: string[];
  /** True total non-empty data row count in the parsed source (even when `rows` is capped or sampled) */
  totalRows: number;
  /** True when the source exceeds `rowLimit` and rows beyond the limit were NOT loaded */
  truncated?: boolean;
  /** Row limit applied during extraction (e.g. TRANSFORM_CONFIG.maxRows = 10_000) */
  rowLimit?: number;
  /** True when raw byte size exceeded browser parser read cap (e.g. CSV > 48 MiB) */
  byteTruncated?: boolean;
  /** True when `rows` contains only a sample sent to SW for LLM column mapping while full rows stay in content memory */
  isSampleOnly?: boolean;
  /** All worksheet names when reading an `.xlsx` workbook */
  sheetNames?: string[];
  /** Non-active worksheet names skipped during single-sheet conversion */
  skippedSheetNames?: string[];
  /** Non-fatal parser warnings (e.g. GB18030 decoding, skipped sheets) */
  parseWarnings?: string[];
  /** Bounded tabular rows sent to background for deterministic mapping (privacy-safe capped sample sent to LLM) */
  rows: Array<Record<string, unknown>>;
  /** Available attachment paths inside source ZIP (if sourceKind === "zip-excel" | "zip-csv") */
  zipAttachmentPaths?: string[];
  /** Optional free-text experimental/clinical note for single-record online form extraction */
  rawText?: string;
  /** Preferred output target mode */
  targetMode?: "batch" | "online_form" | "template_only";
}

export type ReplayableAgentIntent =
  | "user_chat"
  | "analyze_file"
  | "diagnose_upload"
  | "transform_data"
  | "template_tools"
  | "design_template"
  | "design_dataset"
  | "manage_assets";

export interface ChatMessageReplayMeta {
  intent: ReplayableAgentIntent;
  prompt?: string;
  sampleMode?: "0" | "1";
  hasImages?: boolean;
  /** True when regenerating requires volatile in-memory payload (fileReport / uploadTask / transformSource). */
  requiresMemoryPayload?: boolean;
}

export interface ChatMessageEntry {
  id: string;
  role: "user" | "assistant" | "system";
  text: string;
  images?: ChatImageAttachment[];
  agentName?: string;
  thinking?: string;
  thinkingDurationMs?: number;
  trace?: string[];
  cards?: AgentActionCard[];
  replay?: ChatMessageReplayMeta;
  timestamp: number;
}

export interface SessionWorkflowSnapshot {
  stage: WorkflowStage;
  fileReport: FileInspectionReport | null;
  selectedCandidate: DatasetCandidate | null;
  selectedSampleMode: "0" | "1";
  activeTemplateDraft?: unknown | null;
  activeDatasetDraft?: unknown | null;
}

export interface ChatSessionRecord {
  id: string;
  accountKey: string;
  title: string;
  titleManual?: boolean;
  createdAt: number;
  updatedAt: number;
  messages: ChatMessageEntry[];
  workflow: SessionWorkflowSnapshot;
}

export interface ChatSessionSummary {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messageCount: number;
  preview: string;
  stage: WorkflowStage;
  filename?: string | null;
}

export type UploadTaskStatus =
  | "prechecking"
  | "uploading"
  | "merging"
  | "polling"
  | "paused"
  | "completed"
  | "parse_failed"
  | "upload_failed"
  | "cancelled";

export interface ChunkTransferMetric {
  chunkNumber: number;
  bytes: number;
  ipcMs: number;
  httpMs: number;
  speedBytesPerSec: number;
  attempt: number;
  prefetched?: boolean;
  status: "ok" | "retry" | "failed";
  errorCode?: string;
  finishedAt: number;
}

export type UploadActivityStage =
  | "idle"
  | "prechecking"
  | "reading"
  | "uploading"
  | "retrying"
  | "merging"
  | "polling"
  | "reconnecting";

export interface UploadTransferDiagnostics {
  targetConcurrency: number;
  minConcurrency: number;
  maxConcurrency: number;
  currentTimeoutMs: number;
  avgSpeedBytesPerSec: number;
  recentSpeedBytesPerSec: number;
  retryCount: number;
  timeoutCount: number;
  reconnectCount: number;
  prefetchHits: number;
  activeChunkNumbers: number[];
  activeStage: UploadActivityStage;
  activityLabel: string;
  activitySince: number;
  lastAdjustReason: string | null;
  recentChunks: ChunkTransferMetric[];
}

export interface UploadTaskSnapshot {
  taskId: string;
  fileIdLocal: string;
  fileId: string | null;
  identifier: string;
  fingerprintTimestamp: number;
  fileName: string;
  fileSize: number;
  chunkSize: number;
  totalChunks: number;
  datasetId: string;
  datasetName: string;
  templateId: string;
  templateName: string;
  sample: "0" | "1";
  taskType: "dataset";
  status: UploadTaskStatus;
  phase: string;
  phaseLabel: string;
  uploadedChunks: number;
  inFlightChunks: number;
  uploadedBytes: number;
  uploadPercent: number;
  parsePercent: number;
  speedBytesPerSec: number;
  etaSeconds: number | null;
  startedAt: number;
  updatedAt: number;
  finishedAt: number | null;
  failureReason: string | null;
  historyRecordId: string | null;
  canPause: boolean;
  canResume: boolean;
  canCancel: boolean;
  canDiagnose: boolean;
  diagnostics?: UploadTransferDiagnostics;
}

export interface ParseErrorDetailItem {
  rowIndex?: string | number | null;
  fieldName?: string | null;
  errorType?: string | null;
  errorMessage: string;
  raw?: Record<string, unknown>;
}

export interface ParseDiagnosticsBundle {
  ok: boolean;
  fileId: string;
  historyRecordId: string | null;
  fileName: string | null;
  uploadPhase: string | null;
  failureReason: string | null;
  errorTotal: number;
  errorItems: ParseErrorDetailItem[];
  logExcerpt: string | null;
  fetchedAt: number;
  notes: string[];
}
