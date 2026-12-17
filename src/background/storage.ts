import { createPrefixedId } from "../shared/id.js";
import {
  CHAT_IMAGE_CONFIG,
  isSafeImageDataUrl,
  normalizeStreamSpeedMode,
  TRANSFORM_CONFIG,
  UPLOAD_TERMINAL_PHASES,
  type AgentActionCard,
  type AppSettings,
  type ChatImageAttachment,
  type ChatMessageEntry,
  type ChatSessionRecord,
  type ChatSessionSummary,
  type FileInspectionReport,
  type ProviderConfig,
  type ProviderPublicView,
  type ReasoningEffortLevel,
  type SanitizedProviderExport,
  type SanitizedSettingsExport,
  type SessionWorkflowSnapshot,
  type StreamSpeedMode,
  type UploadTaskSnapshot,
  type WorkflowStage
} from "../shared/constants.js";
import { resolveModelReasoningCapability } from "../shared/model-capabilities.js";

const SETTINGS_KEY = "matAgents.settings.v1";
const SESSIONS_KEY = "matAgents.sessions.v1";
const UPLOAD_TASKS_KEY = "matAgents.uploadTasks.v1";
const MAX_SESSIONS_PER_ACCOUNT = 50;
const MAX_MESSAGES_PER_SESSION = 80;
const MAX_UPLOAD_TASKS_PER_ACCOUNT = 30;

const DEFAULT_SETTINGS: AppSettings = {
  providers: [],
  activeProviderId: null,
  displayMode: "floating",
  theme: "light",
  streamSpeed: "standard",
  onboardingDismissed: false,
  splitWidth: 440,
  floatingRect: {
    width: 440,
    height: 680,
    right: 20,
    bottom: 24
  }
};

let accessConfigured = false;
const storageLocks = new Map<string, Promise<void>>();

/**
 * Serializes concurrent read-modify-write operations on the same chrome.storage key
 * so overlapping SAVE_SESSION / RUN_AGENT / UPLOAD_SNAPSHOT writes never clobber each other.
 */
async function withStorageLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = storageLocks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = prev.then(() => gate);
  storageLocks.set(key, tail);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (storageLocks.get(key) === tail) {
      storageLocks.delete(key);
    }
  }
}

export async function ensureTrustedStorage(): Promise<void> {
  if (accessConfigured) return;
  if (typeof chrome !== "undefined" && chrome.storage) {
    try {
      await chrome.storage.local?.setAccessLevel?.({ accessLevel: "TRUSTED_CONTEXTS" });
    } catch {
      // Ignore in test environments where setAccessLevel is absent
    }
    try {
      await chrome.storage.session?.setAccessLevel?.({ accessLevel: "TRUSTED_CONTEXTS" });
    } catch {
      // Ignore
    }
  }
  accessConfigured = true;
}

export function maskApiKey(key: string): string {
  const trimmed = String(key || "").trim();
  if (!trimmed) return "";
  if (trimmed.length <= 8) return "••••••••";
  return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`;
}

export function toProviderPublicView(provider: ProviderConfig): ProviderPublicView {
  const { apiKey, ...rest } = provider;
  return {
    ...rest,
    hasApiKey: Boolean(apiKey && apiKey.trim()),
    apiKeyPreview: maskApiKey(apiKey)
  };
}

export async function loadSettings(): Promise<AppSettings> {
  await ensureTrustedStorage();
  const data = await chrome.storage.local.get(SETTINGS_KEY);
  const raw = data?.[SETTINGS_KEY] as Partial<AppSettings> | undefined;
  if (!raw || typeof raw !== "object") {
    return structuredClone(DEFAULT_SETTINGS);
  }
  return {
    providers: Array.isArray(raw.providers)
      ? raw.providers.map((p) => ({
          ...p,
          models: Array.isArray(p.models)
            ? p.models.filter((m): m is string => typeof m === "string" && Boolean(m.trim()))
            : [],
          modelCatalog:
            p.modelCatalog && typeof p.modelCatalog === "object" && !Array.isArray(p.modelCatalog)
              ? { ...p.modelCatalog }
              : {},
          modelReasoningEfforts:
            p.modelReasoningEfforts && typeof p.modelReasoningEfforts === "object"
              ? { ...p.modelReasoningEfforts }
              : p.selectedModel && p.reasoningEffort
                ? { [p.selectedModel]: p.reasoningEffort }
                : {}
        }))
      : [],
    activeProviderId: typeof raw.activeProviderId === "string" ? raw.activeProviderId : null,
    displayMode: raw.displayMode === "split" ? "split" : "floating",
    theme: raw.theme === "dark" ? "dark" : "light",
    streamSpeed: normalizeStreamSpeedMode(raw.streamSpeed),
    onboardingDismissed: Boolean(raw.onboardingDismissed),
    splitWidth:
      typeof raw.splitWidth === "number" && raw.splitWidth >= 340 && raw.splitWidth <= 860
        ? raw.splitWidth
        : DEFAULT_SETTINGS.splitWidth,
    floatingRect: {
      width:
        typeof raw.floatingRect?.width === "number"
          ? Math.max(360, Math.min(920, raw.floatingRect.width))
          : DEFAULT_SETTINGS.floatingRect.width,
      height:
        typeof raw.floatingRect?.height === "number"
          ? Math.max(460, Math.min(960, raw.floatingRect.height))
          : DEFAULT_SETTINGS.floatingRect.height,
      right: typeof raw.floatingRect?.right === "number" ? raw.floatingRect.right : DEFAULT_SETTINGS.floatingRect.right,
      bottom:
        typeof raw.floatingRect?.bottom === "number" ? raw.floatingRect.bottom : DEFAULT_SETTINGS.floatingRect.bottom
    }
  };
}

export async function saveSettings(next: AppSettings): Promise<AppSettings> {
  await ensureTrustedStorage();
  await chrome.storage.local.set({ [SETTINGS_KEY]: next });
  return next;
}

export async function getPublicSettings(): Promise<{
  providers: ProviderPublicView[];
  activeProviderId: string | null;
  displayMode: "floating" | "split";
  theme: "light" | "dark";
  streamSpeed: StreamSpeedMode;
  onboardingDismissed: boolean;
  splitWidth: number;
  floatingRect: AppSettings["floatingRect"];
}> {
  const settings = await loadSettings();
  return {
    providers: settings.providers.map(toProviderPublicView),
    activeProviderId: settings.activeProviderId,
    displayMode: settings.displayMode,
    theme: settings.theme,
    streamSpeed: settings.streamSpeed,
    onboardingDismissed: Boolean(settings.onboardingDismissed),
    splitWidth: settings.splitWidth,
    floatingRect: settings.floatingRect
  };
}

export async function getActiveProvider(): Promise<ProviderConfig | null> {
  const settings = await loadSettings();
  if (!settings.providers.length) return null;
  const active =
    settings.providers.find((p) => p.id === settings.activeProviderId) || settings.providers[0];
  return active || null;
}

export interface UpsertProviderInput {
  id?: string;
  name: string;
  baseUrl: string;
  apiKey?: string;
  models: string[];
  selectedModel: string;
  reasoningEffort?: ReasoningEffortLevel;
  modelReasoningEfforts?: Record<string, ReasoningEffortLevel>;
  modelCatalog?: ProviderConfig["modelCatalog"];
}

export async function upsertProvider(input: UpsertProviderInput): Promise<{
  ok: boolean;
  provider?: ProviderPublicView;
  activeProviderId?: string | null;
  code?: string;
}> {
  return withStorageLock(SETTINGS_KEY, async () => {
    const name = String(input.name || "").trim();
    const baseUrl = String(input.baseUrl || "").trim().replace(/\/+$/, "");
    if (!name) return { ok: false, code: "PROVIDER_NAME_REQUIRED" };
    if (!/^https?:\/\/[^\s/$.?#].[^\s]*$/i.test(baseUrl)) {
      return { ok: false, code: "INVALID_BASE_URL" };
    }

    const models = [
      ...new Set(
        (Array.isArray(input.models) ? input.models : [])
          .map((m) => String(m || "").trim())
          .filter(Boolean)
      )
    ];
    const selectedModel = String(input.selectedModel || models[0] || "").trim();
    if (selectedModel && !models.includes(selectedModel)) {
      models.unshift(selectedModel);
    }
    if (!models.length) {
      return { ok: false, code: "MODEL_REQUIRED" };
    }

    const settings = await loadSettings();
    const existingIndex = input.id ? settings.providers.findIndex((p) => p.id === input.id) : -1;
    const existing = existingIndex >= 0 ? settings.providers[existingIndex] : null;
    const apiKey =
      typeof input.apiKey === "string" && input.apiKey.trim()
        ? input.apiKey.trim()
        : existing?.apiKey || "";
    if (!apiKey) {
      return { ok: false, code: "API_KEY_REQUIRED" };
    }

    const catalog = {
      ...(existing?.modelCatalog || {}),
      ...(input.modelCatalog || {})
    };
    const mergedEfforts: Record<string, ReasoningEffortLevel> = {
      ...(existing?.modelReasoningEfforts || {}),
      ...(input.modelReasoningEfforts || {})
    };
    if (input.reasoningEffort) {
      mergedEfforts[selectedModel] = input.reasoningEffort;
    }

    // Validate each model's effort strictly against its own upstream vendor capability
    for (const m of models) {
      const cap = resolveModelReasoningCapability(m, catalog[m]);
      const candidate = mergedEfforts[m] || "default";
      mergedEfforts[m] = cap.options.some((o) => o.value === candidate) ? candidate : "default";
    }

    const reasoningEffort: ReasoningEffortLevel = mergedEfforts[selectedModel] || "default";

    const now = Date.now();
    const record: ProviderConfig = {
      id: existing?.id || createPrefixedId("prov"),
      name: name.slice(0, 80),
      baseUrl,
      apiKey,
      models,
      selectedModel,
      reasoningEffort,
      modelReasoningEfforts: mergedEfforts,
      modelCatalog: catalog,
      createdAt: existing?.createdAt || now,
      updatedAt: now
    };

    if (existingIndex >= 0) {
      settings.providers[existingIndex] = record;
    } else {
      settings.providers.push(record);
    }
    settings.activeProviderId = record.id;
    await saveSettings(settings);

    return {
      ok: true,
      provider: toProviderPublicView(record),
      activeProviderId: settings.activeProviderId
    };
  });
}

export async function deleteProvider(providerId: string): Promise<{
  ok: boolean;
  activeProviderId: string | null;
}> {
  return withStorageLock(SETTINGS_KEY, async () => {
    const settings = await loadSettings();
    settings.providers = settings.providers.filter((p) => p.id !== providerId);
    if (settings.activeProviderId === providerId) {
      settings.activeProviderId = settings.providers[0]?.id || null;
    }
    await saveSettings(settings);
    return { ok: true, activeProviderId: settings.activeProviderId };
  });
}

export async function setActiveProvider(
  providerId: string,
  selectedModel?: string,
  reasoningEffort?: ReasoningEffortLevel
): Promise<{ ok: boolean; activeProviderId?: string | null; code?: string }> {
  return withStorageLock(SETTINGS_KEY, async () => {
    const settings = await loadSettings();
    const target = settings.providers.find((p) => p.id === providerId);
    if (!target) return { ok: false, code: "PROVIDER_NOT_FOUND" };
    if (!target.modelReasoningEfforts) target.modelReasoningEfforts = {};

    if (selectedModel && selectedModel.trim()) {
      target.selectedModel = selectedModel.trim();
      if (!target.models.includes(target.selectedModel)) {
        target.models.push(target.selectedModel);
      }
    }

    const cap = resolveModelReasoningCapability(target.selectedModel, target.modelCatalog?.[target.selectedModel]);
    if (reasoningEffort !== undefined) {
      const valid = cap.options.some((o) => o.value === reasoningEffort) ? reasoningEffort : "default";
      target.modelReasoningEfforts[target.selectedModel] = valid;
      target.reasoningEffort = valid;
    } else {
      // Load the newly selected model's own remembered thinking level!
      const remembered = target.modelReasoningEfforts[target.selectedModel] || "default";
      const valid = cap.options.some((o) => o.value === remembered) ? remembered : "default";
      target.modelReasoningEfforts[target.selectedModel] = valid;
      target.reasoningEffort = valid;
    }

    target.updatedAt = Date.now();
    settings.activeProviderId = target.id;
    await saveSettings(settings);
    return { ok: true, activeProviderId: target.id };
  });
}

export async function updateDisplayPreferences(patch: {
  displayMode?: "floating" | "split";
  theme?: "light" | "dark";
  streamSpeed?: StreamSpeedMode;
  onboardingDismissed?: boolean;
  splitWidth?: number;
  floatingRect?: Partial<AppSettings["floatingRect"]>;
}): Promise<AppSettings> {
  return withStorageLock(SETTINGS_KEY, async () => {
    const settings = await loadSettings();
    if (patch.displayMode === "floating" || patch.displayMode === "split") {
      settings.displayMode = patch.displayMode;
    }
    if (patch.theme === "light" || patch.theme === "dark") {
      settings.theme = patch.theme;
    }
    if (patch.streamSpeed === "gentle" || patch.streamSpeed === "standard" || patch.streamSpeed === "instant") {
      settings.streamSpeed = patch.streamSpeed;
    }
    if (typeof patch.onboardingDismissed === "boolean") {
      settings.onboardingDismissed = patch.onboardingDismissed;
    }
    if (typeof patch.splitWidth === "number" && patch.splitWidth >= 340 && patch.splitWidth <= 860) {
      settings.splitWidth = Math.round(patch.splitWidth);
    }
    if (patch.floatingRect) {
      settings.floatingRect = {
        ...settings.floatingRect,
        ...patch.floatingRect
      };
    }
    return saveSettings(settings);
  });
}

/**
 * Exports a strictly sanitized settings snapshot with ALL API keys stripped,
 * safe for sharing across team members.
 */
export async function exportSanitizedSettings(): Promise<SanitizedSettingsExport> {
  const settings = await loadSettings();
  const active = settings.providers.find((p) => p.id === settings.activeProviderId) || null;
  const providers: SanitizedProviderExport[] = settings.providers.map((p) => ({
    name: p.name,
    baseUrl: p.baseUrl,
    models: [...p.models],
    selectedModel: p.selectedModel,
    reasoningEffort: p.reasoningEffort,
    modelReasoningEfforts: { ...(p.modelReasoningEfforts || {}) },
    modelCatalog: p.modelCatalog ? { ...p.modelCatalog } : {}
  }));
  return {
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    app: "materials-agents-tool",
    note: "此配置已自动脱敏，不包含任何 API 密钥或平台 Cookie；导入后请为各供应商补充个人 API Key。",
    displayMode: settings.displayMode,
    theme: settings.theme,
    streamSpeed: settings.streamSpeed,
    activeProviderName: active?.name || null,
    providers
  };
}

const VALID_EFFORTS = new Set<ReasoningEffortLevel>([
  "default",
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max"
]);

/**
 * Imports a sanitized settings snapshot while preserving existing local API keys
 * (never accepts or overwrites keys from the imported file).
 */
export async function importSanitizedSettings(raw: unknown): Promise<{
  ok: boolean;
  importedCount: number;
  updatedCount: number;
  needsApiKeyNames: string[];
  code?: string;
  message?: string;
}> {
  return withStorageLock(SETTINGS_KEY, async () => {
    if (!raw || typeof raw !== "object") {
      return { ok: false, importedCount: 0, updatedCount: 0, needsApiKeyNames: [], code: "INVALID_JSON", message: "配置文件格式无效。" };
    }
    const obj = raw as Record<string, unknown>;
    const list = Array.isArray(obj.providers) ? obj.providers : null;
    if (!list) {
      return { ok: false, importedCount: 0, updatedCount: 0, needsApiKeyNames: [], code: "MISSING_PROVIDERS", message: "配置文件缺少 providers 数组。" };
    }

    const settings = await loadSettings();
    const now = Date.now();
    let importedCount = 0;
    let updatedCount = 0;
    const needsApiKeyNames: string[] = [];

    for (const item of list.slice(0, 20)) {
      if (!item || typeof item !== "object") continue;
      const p = item as Record<string, unknown>;
      const name = typeof p.name === "string" ? p.name.trim().slice(0, 80) : "";
      const baseUrlRaw = typeof p.baseUrl === "string" ? p.baseUrl.trim().replace(/\/+$/, "") : "";
      if (!name || !baseUrlRaw) continue;
      try {
        const parsedUrl = new URL(baseUrlRaw);
        if (parsedUrl.protocol !== "https:" && parsedUrl.protocol !== "http:") continue;
      } catch {
        continue;
      }

      const models = Array.isArray(p.models)
        ? [...new Set(p.models.map((m) => String(m || "").trim()).filter(Boolean))].slice(0, 60)
        : [];
      const selectedModel =
        typeof p.selectedModel === "string" && p.selectedModel.trim()
          ? p.selectedModel.trim()
          : models[0] || "";
      if (selectedModel && !models.includes(selectedModel)) {
        models.unshift(selectedModel);
      }
      if (models.length === 0) continue;

      const rawEffort = String(p.reasoningEffort || "default") as ReasoningEffortLevel;
      const reasoningEffort: ReasoningEffortLevel = VALID_EFFORTS.has(rawEffort) ? rawEffort : "default";
      const modelReasoningEfforts: Record<string, ReasoningEffortLevel> = {};
      if (p.modelReasoningEfforts && typeof p.modelReasoningEfforts === "object") {
        for (const [mk, mv] of Object.entries(p.modelReasoningEfforts as Record<string, unknown>)) {
          const eff = String(mv || "default") as ReasoningEffortLevel;
          if (VALID_EFFORTS.has(eff)) modelReasoningEfforts[mk] = eff;
        }
      }
      if (selectedModel && !modelReasoningEfforts[selectedModel]) {
        modelReasoningEfforts[selectedModel] = reasoningEffort;
      }

      const matchIdx = settings.providers.findIndex(
        (ex) => ex.name.toLowerCase() === name.toLowerCase() && ex.baseUrl.replace(/\/+$/, "") === baseUrlRaw
      );

      if (matchIdx >= 0) {
        const existing = settings.providers[matchIdx];
        settings.providers[matchIdx] = {
          ...existing,
          models: [...new Set([...models, ...existing.models])].slice(0, 60),
          selectedModel: selectedModel || existing.selectedModel,
          reasoningEffort,
          modelReasoningEfforts: { ...existing.modelReasoningEfforts, ...modelReasoningEfforts },
          updatedAt: now
        };
        updatedCount++;
        if (!existing.apiKey.trim()) needsApiKeyNames.push(name);
      } else {
        settings.providers.push({
          id: createPrefixedId("prov"),
          name,
          baseUrl: baseUrlRaw,
          apiKey: "", // Strictly never import secrets from shared JSON files
          models,
          selectedModel,
          reasoningEffort,
          modelReasoningEfforts,
          modelCatalog: {},
          createdAt: now,
          updatedAt: now
        });
        importedCount++;
        needsApiKeyNames.push(name);
      }
    }

    if (importedCount === 0 && updatedCount === 0) {
      return {
        ok: false,
        importedCount: 0,
        updatedCount: 0,
        needsApiKeyNames: [],
        code: "NO_VALID_PROVIDERS",
        message: "未在配置文件中发现有效的供应商条目（需包含名称、合法 http/https Base URL 与至少 1 个模型）。"
      };
    }

    if (obj.displayMode === "floating" || obj.displayMode === "split") {
      settings.displayMode = obj.displayMode;
    }
    if (obj.theme === "light" || obj.theme === "dark") {
      settings.theme = obj.theme;
    }
    if (obj.streamSpeed === "gentle" || obj.streamSpeed === "standard" || obj.streamSpeed === "instant") {
      settings.streamSpeed = obj.streamSpeed;
    }
    if (typeof obj.activeProviderName === "string" && obj.activeProviderName.trim()) {
      const matchedActive = settings.providers.find(
        (p) => p.name.toLowerCase() === String(obj.activeProviderName).trim().toLowerCase()
      );
      if (matchedActive && (!settings.activeProviderId || matchedActive.apiKey.trim())) {
        settings.activeProviderId = matchedActive.id;
      }
    }
    if (!settings.activeProviderId && settings.providers.length > 0) {
      settings.activeProviderId = settings.providers[0].id;
    }

    await saveSettings(settings);
    return { ok: true, importedCount, updatedCount, needsApiKeyNames };
  });
}

export interface AccountSessionsBucket {
  activeSessionId: string | null;
  sessions: ChatSessionRecord[];
}

type AllAccountSessionsMap = Record<string, AccountSessionsBucket>;

export function createDefaultWorkflowSnapshot(): SessionWorkflowSnapshot {
  return {
    stage: "idle",
    fileReport: null,
    selectedCandidate: null,
    selectedSampleMode: "0"
  };
}

export function deriveSessionTitle(
  messages: ChatMessageEntry[],
  fileReport?: FileInspectionReport | null
): string {
  const firstUser = messages.find((m) => m.role === "user" && m.text.trim());
  if (firstUser) {
    let clean = firstUser.text
      .replace(/^📦\s*/, "")
      .replace(/^(?:已发送|已添加)(?:待上传|上传|数据)?文件[：:]\s*/i, "")
      .replace(/^附件[：:]\s*/i, "")
      .replace(/（(?:请)?自动(?:识别并推荐|预检并匹配)数据集）/g, "")
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean)
      .join(" · ");
    clean = clean.replace(/\s+/g, " ").trim();
    if (clean) {
      return clean.length > 30 ? `${clean.slice(0, 30)}…` : clean;
    }
  }
  if (fileReport?.filename) {
    return fileReport.filename.length > 30
      ? `${fileReport.filename.slice(0, 30)}…`
      : fileReport.filename;
  }
  return "新会话";
}

export function toSessionSummary(session: ChatSessionRecord): ChatSessionSummary {
  const lastMsg = [...session.messages].reverse().find((m) => m.text && m.text.trim());
  const rawPreview = lastMsg ? lastMsg.text.replace(/[#*`>\n]+/g, " ").replace(/\s+/g, " ").trim() : "";
  return {
    id: session.id,
    title: session.title,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    messageCount: session.messages.length,
    preview: rawPreview.length > 64 ? `${rawPreview.slice(0, 64)}…` : rawPreview,
    stage: session.workflow?.stage || "idle",
    filename: session.workflow?.fileReport?.filename ?? null
  };
}

async function loadAllAccountSessions(): Promise<AllAccountSessionsMap> {
  await ensureTrustedStorage();
  const res = await chrome.storage.local.get(SESSIONS_KEY);
  const raw = res?.[SESSIONS_KEY];
  if (!raw || typeof raw !== "object") return {};
  return raw as AllAccountSessionsMap;
}

function isStorageQuotaError(err: unknown): boolean {
  const msg = String(err instanceof Error ? err.message : err || "").toLowerCase();
  return msg.includes("quota") || msg.includes("kquota") || msg.includes("exceeded");
}

function sanitizeCardForStorage(card: AgentActionCard, compactLevel: 0 | 1): AgentActionCard {
  if (!card || typeof card !== "object" || card.kind !== "draft_preview" || !card.data) {
    return card;
  }
  const nextData: Record<string, unknown> = { ...card.data };
  // Never persist bulky transient template schema ASTs into chrome.storage.local
  if ("rawTemplateJson" in nextData) {
    delete nextData.rawTemplateJson;
  }
  if ("needsLocalFullBuild" in nextData) {
    delete nextData.needsLocalFullBuild;
  }
  const maxPreview = compactLevel === 0 ? TRANSFORM_CONFIG.maxStoredPreviewChars : 1024;
  if (typeof nextData.batchJsonText === "string" && nextData.batchJsonText.length > maxPreview) {
    if (typeof nextData.batchJsonByteLength !== "number") {
      nextData.batchJsonByteLength = new TextEncoder().encode(nextData.batchJsonText).byteLength;
    }
    nextData.batchJsonText = nextData.batchJsonText.slice(0, maxPreview);
    nextData.batchJsonPreviewOnly = true;
  }
  if (compactLevel === 1) {
    // Drop bulky per-card mapping/log arrays only during emergency quota eviction on older sessions
    if (Array.isArray(nextData.referencedAttachments) && nextData.referencedAttachments.length > 10) {
      nextData.referencedAttachments = nextData.referencedAttachments.slice(0, 10);
    }
  }
  return { ...card, data: nextData };
}

/**
 * Strips bulky draft JSON payloads (> 8 KiB) before persisting sessions to `chrome.storage.local`
 * (full lossless JSON lives in `CacheStorage` indexed by `draftArtifactId`) so the 10 MB quota
 * is never exhausted by repeated table conversions.
 */
function sanitizeImagesForStorage(
  images: ChatImageAttachment[] | undefined,
  compactLevel: 0 | 1
): ChatImageAttachment[] | undefined {
  if (!Array.isArray(images) || images.length === 0) return undefined;
  return images.slice(0, CHAT_IMAGE_CONFIG.maxImagesPerMessage).map((img) => {
    const thumbCandidate = isSafeImageDataUrl(img.thumbDataUrl)
      ? img.thumbDataUrl
      : isSafeImageDataUrl(img.dataUrl) && img.dataUrl.length <= CHAT_IMAGE_CONFIG.maxStoredThumbChars
        ? img.dataUrl
        : "";
    const safeThumb =
      compactLevel === 0 && thumbCandidate.length <= CHAT_IMAGE_CONFIG.maxStoredThumbChars
        ? thumbCandidate
        : "";
    return {
      id: String(img.id || ""),
      name: String(img.name || "image.png").slice(0, 120),
      mimeType: String(img.mimeType || "image/png"),
      width: Number(img.width || 0),
      height: Number(img.height || 0),
      byteLength: Number(img.byteLength || 0),
      // Never store multi-hundred-KB full data URLs inside chrome.storage.local
      dataUrl: safeThumb,
      ...(safeThumb ? { thumbDataUrl: safeThumb } : {})
    };
  });
}

export function sanitizeMessagesForStorage(
  messages: ChatMessageEntry[],
  compactLevel: 0 | 1 = 0
): ChatMessageEntry[] {
  return messages.map((msg) => {
    const nextCards = Array.isArray(msg.cards)
      ? msg.cards.map((c) => sanitizeCardForStorage(c, compactLevel))
      : undefined;
    const nextImages = sanitizeImagesForStorage(msg.images, compactLevel);
    if (compactLevel === 1) {
      return {
        ...msg,
        ...(nextImages ? { images: nextImages } : {}),
        thinking: msg.thinking ? msg.thinking.slice(0, 400) : undefined,
        trace: undefined,
        cards: nextCards
      };
    }
    if (nextCards || nextImages) {
      return {
        ...msg,
        ...(nextImages ? { images: nextImages } : {}),
        ...(nextCards ? { cards: nextCards } : {})
      };
    }
    return msg;
  });
}

async function saveAllAccountSessions(
  map: AllAccountSessionsMap,
  protectedAccountKey?: string,
  protectedSessionId?: string | null
): Promise<void> {
  await ensureTrustedStorage();

  // Pass 0: standard sanitization (strip draft JSON > 8 KiB & transient rawTemplateJson)
  const sanitized: AllAccountSessionsMap = {};
  for (const [acct, bucket] of Object.entries(map)) {
    sanitized[acct] = {
      activeSessionId: bucket.activeSessionId,
      sessions: bucket.sessions.map((s) => ({
        ...s,
        messages: sanitizeMessagesForStorage(s.messages, 0)
      }))
    };
  }

  const syncBackPersistedMap = () => {
    for (const key of Object.keys(map)) {
      if (!Object.prototype.hasOwnProperty.call(sanitized, key)) {
        delete map[key];
      }
    }
    for (const [acct, bucket] of Object.entries(sanitized)) {
      map[acct] = bucket;
    }
  };

  try {
    await chrome.storage.local.set({ [SESSIONS_KEY]: sanitized });
    syncBackPersistedMap();
    return;
  } catch (err) {
    if (!isStorageQuotaError(err)) throw err;
  }

  // Pass 1: emergency compaction — trim trace/thinking/draft previews on all non-protected sessions
  for (const [acct, bucket] of Object.entries(sanitized)) {
    bucket.sessions = bucket.sessions.map((s) => {
      const isProtected = acct === protectedAccountKey && s.id === protectedSessionId;
      return isProtected
        ? s
        : { ...s, messages: sanitizeMessagesForStorage(s.messages, 1) };
    });
  }
  try {
    await chrome.storage.local.set({ [SESSIONS_KEY]: sanitized });
    syncBackPersistedMap();
    return;
  } catch (err) {
    if (!isStorageQuotaError(err)) throw err;
  }

  // Pass 2: evict oldest non-protected sessions one by one until within storage quota
  while (true) {
    let oldestAcct: string | null = null;
    let oldestIdx = -1;
    let oldestTs = Infinity;
    for (const [acct, bucket] of Object.entries(sanitized)) {
      for (let i = 0; i < bucket.sessions.length; i++) {
        const s = bucket.sessions[i];
        if (acct === protectedAccountKey && s.id === protectedSessionId) continue;
        if (s.updatedAt < oldestTs) {
          oldestTs = s.updatedAt;
          oldestAcct = acct;
          oldestIdx = i;
        }
      }
    }
    if (!oldestAcct || oldestIdx < 0) break;
    const targetBucket = sanitized[oldestAcct];
    const [removed] = targetBucket.sessions.splice(oldestIdx, 1);
    if (removed && targetBucket.activeSessionId === removed.id) {
      targetBucket.activeSessionId = targetBucket.sessions[0]?.id ?? null;
    }
    try {
      await chrome.storage.local.set({ [SESSIONS_KEY]: sanitized });
      syncBackPersistedMap();
      return;
    } catch (err) {
      if (!isStorageQuotaError(err)) throw err;
    }
  }

  // Pass 3: compact even the active session itself as a last resort
  if (protectedAccountKey && sanitized[protectedAccountKey]) {
    sanitized[protectedAccountKey].sessions = sanitized[protectedAccountKey].sessions.map((s) => ({
      ...s,
      messages: sanitizeMessagesForStorage(s.messages.slice(-20), 1)
    }));
  }
  await chrome.storage.local.set({ [SESSIONS_KEY]: sanitized });
  syncBackPersistedMap();
}

function getBucket(map: AllAccountSessionsMap, accountKey: string): AccountSessionsBucket {
  const existing = map[accountKey];
  if (existing && Array.isArray(existing.sessions)) {
    return {
      activeSessionId: typeof existing.activeSessionId === "string" ? existing.activeSessionId : null,
      sessions: existing.sessions
    };
  }
  return { activeSessionId: null, sessions: [] };
}

function sortAndTrimSessions(sessions: ChatSessionRecord[]): ChatSessionRecord[] {
  return [...sessions]
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, MAX_SESSIONS_PER_ACCOUNT);
}

export async function getAccountSessionsState(accountKey: string): Promise<{
  activeSessionId: string | null;
  activeSession: ChatSessionRecord | null;
  summaries: ChatSessionSummary[];
}> {
  const map = await loadAllAccountSessions();
  const bucket = getBucket(map, accountKey);
  const sorted = sortAndTrimSessions(bucket.sessions);
  const activeSession = bucket.activeSessionId
    ? sorted.find((s) => s.id === bucket.activeSessionId) || null
    : null;
  return {
    activeSessionId: activeSession?.id ?? null,
    activeSession,
    summaries: sorted.map(toSessionSummary)
  };
}

export async function getSessionById(
  accountKey: string,
  sessionId: string
): Promise<ChatSessionRecord | null> {
  if (!sessionId) return null;
  const map = await loadAllAccountSessions();
  const bucket = getBucket(map, accountKey);
  return bucket.sessions.find((s) => s.id === sessionId) || null;
}

export interface UpsertSessionInput {
  sessionId?: string | null;
  title?: string;
  messages?: ChatMessageEntry[];
  workflow?: Partial<SessionWorkflowSnapshot>;
  setAsActive?: boolean;
}

export async function upsertSession(
  accountKey: string,
  input: UpsertSessionInput
): Promise<{
  session: ChatSessionRecord;
  activeSessionId: string | null;
  summaries: ChatSessionSummary[];
}> {
  return withStorageLock(SESSIONS_KEY, async () => {
    const map = await loadAllAccountSessions();
    const bucket = getBucket(map, accountKey);
    const now = Date.now();
    const idx = input.sessionId ? bucket.sessions.findIndex((s) => s.id === input.sessionId) : -1;
    const existing = idx >= 0 ? bucket.sessions[idx] : null;

    const messages = Array.isArray(input.messages)
      ? sanitizeMessagesForStorage(input.messages.slice(-MAX_MESSAGES_PER_SESSION), 0)
      : existing?.messages || [];

    const workflowPatch: Partial<SessionWorkflowSnapshot> = {};
    if (input.workflow && typeof input.workflow === "object") {
      for (const [k, v] of Object.entries(input.workflow)) {
        if (v !== undefined) {
          (workflowPatch as Record<string, unknown>)[k] = v;
        }
      }
    }
    const mergedWorkflow: SessionWorkflowSnapshot = {
      ...(existing?.workflow || createDefaultWorkflowSnapshot()),
      ...workflowPatch
    };

    let title = existing?.title || "";
    let titleManual = Boolean(existing?.titleManual);
    if (typeof input.title === "string" && input.title.trim()) {
      title = input.title.trim().slice(0, 60);
      titleManual = true;
    } else if (!titleManual || !title || title === "新会话") {
      title = deriveSessionTitle(messages, mergedWorkflow.fileReport);
    }

    const record: ChatSessionRecord = {
      id: existing?.id || input.sessionId || createPrefixedId("sess"),
      accountKey,
      title,
      titleManual,
      createdAt: existing?.createdAt || now,
      updatedAt: now,
      messages,
      workflow: mergedWorkflow
    };

    const nextList = [...bucket.sessions];
    if (idx >= 0) {
      nextList[idx] = record;
    } else {
      nextList.unshift(record);
    }

    const trimmed = sortAndTrimSessions(nextList);
    const nextActiveId = input.setAsActive === false ? bucket.activeSessionId : record.id;
    map[accountKey] = {
      activeSessionId: nextActiveId,
      sessions: trimmed
    };
    await saveAllAccountSessions(map, accountKey, record.id);

    return {
      session: record,
      activeSessionId: nextActiveId,
      summaries: (map[accountKey]?.sessions || trimmed).map(toSessionSummary)
    };
  });
}

export async function setActiveSession(
  accountKey: string,
  sessionId: string | null
): Promise<{
  activeSessionId: string | null;
  activeSession: ChatSessionRecord | null;
  summaries: ChatSessionSummary[];
}> {
  return withStorageLock(SESSIONS_KEY, async () => {
    const map = await loadAllAccountSessions();
    const bucket = getBucket(map, accountKey);
    const sorted = sortAndTrimSessions(bucket.sessions);
    const target = sessionId ? sorted.find((s) => s.id === sessionId) || null : null;
    map[accountKey] = {
      activeSessionId: target?.id ?? null,
      sessions: sorted
    };
    await saveAllAccountSessions(map, accountKey, target?.id ?? null);
    return {
      activeSessionId: target?.id ?? null,
      activeSession: target,
      summaries: (map[accountKey]?.sessions || sorted).map(toSessionSummary)
    };
  });
}

export async function renameSession(
  accountKey: string,
  sessionId: string,
  nextTitle: string
): Promise<{ ok: boolean; summaries: ChatSessionSummary[] }> {
  return withStorageLock(SESSIONS_KEY, async () => {
    const clean = String(nextTitle || "").trim().slice(0, 60);
    if (!sessionId || !clean) {
      const state = await getAccountSessionsState(accountKey);
      return { ok: false, summaries: state.summaries };
    }
    const map = await loadAllAccountSessions();
    const bucket = getBucket(map, accountKey);
    const target = bucket.sessions.find((s) => s.id === sessionId);
    if (!target) {
      return { ok: false, summaries: sortAndTrimSessions(bucket.sessions).map(toSessionSummary) };
    }
    target.title = clean;
    target.titleManual = true;
    const sorted = sortAndTrimSessions(bucket.sessions);
    map[accountKey] = {
      activeSessionId: bucket.activeSessionId,
      sessions: sorted
    };
    await saveAllAccountSessions(map, accountKey, target.id);
    return { ok: true, summaries: (map[accountKey]?.sessions || sorted).map(toSessionSummary) };
  });
}

export async function deleteSession(
  accountKey: string,
  sessionId: string
): Promise<{
  ok: boolean;
  activeSessionId: string | null;
  activeSession: ChatSessionRecord | null;
  summaries: ChatSessionSummary[];
}> {
  return withStorageLock(SESSIONS_KEY, async () => {
    const map = await loadAllAccountSessions();
    const bucket = getBucket(map, accountKey);
    const remaining = sortAndTrimSessions(bucket.sessions.filter((s) => s.id !== sessionId));
    let nextActiveId = bucket.activeSessionId;
    if (nextActiveId === sessionId) {
      nextActiveId = remaining[0]?.id ?? null;
    } else if (nextActiveId && !remaining.some((s) => s.id === nextActiveId)) {
      nextActiveId = remaining[0]?.id ?? null;
    }
    map[accountKey] = {
      activeSessionId: nextActiveId,
      sessions: remaining
    };
    await saveAllAccountSessions(map, accountKey, nextActiveId);
    const persisted = map[accountKey]?.sessions || remaining;
    const activeSession = nextActiveId ? persisted.find((s) => s.id === nextActiveId) || null : null;
    return {
      ok: true,
      activeSessionId: nextActiveId,
      activeSession,
      summaries: persisted.map(toSessionSummary)
    };
  });
}

/* ==================== Upload Task Snapshots Persistence ==================== */

export async function saveUploadTaskSnapshot(
  accountKey: string,
  snapshot: UploadTaskSnapshot
): Promise<void> {
  return withStorageLock(UPLOAD_TASKS_KEY, async () => {
    await ensureTrustedStorage();
    const res = await chrome.storage.local.get(UPLOAD_TASKS_KEY);
    const all = (res?.[UPLOAD_TASKS_KEY] && typeof res[UPLOAD_TASKS_KEY] === "object"
      ? res[UPLOAD_TASKS_KEY]
      : {}) as Record<string, UploadTaskSnapshot[]>;
    const list = Array.isArray(all[accountKey]) ? [...all[accountKey]] : [];
    const idx = list.findIndex((t) => t.taskId === snapshot.taskId);
    if (idx >= 0) {
      const existing = list[idx];
      const existingCompletedParse = existing.phase === "5" || existing.phase === "6";
      const incomingNonTerminal = !UPLOAD_TERMINAL_PHASES.has(snapshot.phase);
      const staleTerminalOverwrite =
        (existingCompletedParse && incomingNonTerminal) ||
        (UPLOAD_TERMINAL_PHASES.has(existing.phase) && snapshot.updatedAt < existing.updatedAt);
      if (staleTerminalOverwrite) {
        return;
      }
      list[idx] = { ...snapshot };
    } else {
      list.unshift({ ...snapshot });
    }
    all[accountKey] = list
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, MAX_UPLOAD_TASKS_PER_ACCOUNT);
    await chrome.storage.local.set({ [UPLOAD_TASKS_KEY]: all });
  });
}

export async function updateStoredUploadTaskSnapshot(
  accountKey: string,
  taskId: string,
  updater: (existing: UploadTaskSnapshot) => UploadTaskSnapshot
): Promise<UploadTaskSnapshot | null> {
  return withStorageLock(UPLOAD_TASKS_KEY, async () => {
    await ensureTrustedStorage();
    const res = await chrome.storage.local.get(UPLOAD_TASKS_KEY);
    const all = (res?.[UPLOAD_TASKS_KEY] && typeof res[UPLOAD_TASKS_KEY] === "object"
      ? res[UPLOAD_TASKS_KEY]
      : {}) as Record<string, UploadTaskSnapshot[]>;
    const list = Array.isArray(all[accountKey]) ? [...all[accountKey]] : [];
    const idx = list.findIndex((t) => t.taskId === taskId);
    if (idx < 0) return null;
    const updated = updater({ ...list[idx] });
    list[idx] = updated;
    all[accountKey] = list
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, MAX_UPLOAD_TASKS_PER_ACCOUNT);
    await chrome.storage.local.set({ [UPLOAD_TASKS_KEY]: all });
    return updated;
  });
}

export async function loadUploadTaskSnapshots(accountKey: string): Promise<UploadTaskSnapshot[]> {
  await ensureTrustedStorage();
  const res = await chrome.storage.local.get(UPLOAD_TASKS_KEY);
  const all = res?.[UPLOAD_TASKS_KEY] as Record<string, UploadTaskSnapshot[]> | undefined;
  return Array.isArray(all?.[accountKey]) ? all[accountKey] : [];
}
