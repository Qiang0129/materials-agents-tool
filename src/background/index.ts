import { AIMessage, HumanMessage } from "@langchain/core/messages";
import {
  CHAT_IMAGE_CONFIG,
  DOWNLOAD_BUNDLE_CONFIG,
  isSafeImageDataUrl,
  TARGET_ORIGIN,
  TARGET_PATH,
  UPLOAD_CONFIG,
  UPLOAD_TERMINAL_PHASES,
  type AuthStatusResult,
  type ChatImageAttachment,
  type ChatMessageEntry,
  type DatasetCandidate,
  type FileInspectionReport,
  type ModelCatalogEntry,
  type PageStateSnapshot,
  type PlatformActionCardData,
  type ReasoningEffortLevel,
  type SessionWorkflowSnapshot,
  type TransformSourcePayload,
  type UploadTaskSnapshot
} from "../shared/constants.js";
import { ChunkFrameAssembler, splitBytesToBase64Frames } from "../shared/chunk-ipc.js";
import { resolveModelReasoningCapability } from "../shared/model-capabilities.js";
import type { DatasetDesignDraftIR } from "../shared/dataset-builder.js";
import type { TemplateDesignDraftIR } from "../shared/template-builder.js";
import { buildUploadMultiAgentGraph, REGISTERED_SUB_AGENTS } from "./agents/supervisor.js";
import { runBatchMatchFiles } from "./agents/match-agent.js";
import type { SupervisorIntent } from "./agents/state.js";
import { getRemoteCapabilityRegistry, lookupRemoteCapability } from "./capability-registry.js";
import {
  base64ToUint8Array,
  ChunkUploadEngine,
  type ChunkSliceReader,
  type StartUploadRequest
} from "./chunk-uploader.js";
import { listDownloadArtifacts, readDownloadArtifact, saveDownloadArtifact } from "./download-store.js";
import { fetchOpenAIModels, probeOpenAIModel } from "./model-service.js";
import { PlatformApiClient } from "./platform-api.js";
import {
  createDefaultWorkflowSnapshot,
  deleteProvider,
  deleteSession,
  ensureTrustedStorage,
  exportSanitizedSettings,
  getAccountSessionsState,
  getActiveProvider,
  getPublicSettings,
  getSessionById,
  importSanitizedSettings,
  loadSettings,
  loadUploadTaskSnapshots,
  renameSession,
  saveUploadTaskSnapshot,
  setActiveProvider,
  setActiveSession,
  updateDisplayPreferences,
  updateStoredUploadTaskSnapshot,
  upsertProvider,
  upsertSession,
  type UpsertProviderInput
} from "./storage.js";

const platformApi = new PlatformApiClient();
const uploadEngine = new ChunkUploadEngine({ api: platformApi });

function deriveAccountKeyFromAuth(auth: AuthStatusResult | null): string {
  if (auth?.authorized && auth.user) {
    const id = String(auth.user.userId || auth.user.userName || "").trim();
    if (id) return `user:${id}`;
  }
  return "guest";
}

async function resolveCurrentAccountKey(preferredAuth?: AuthStatusResult | null): Promise<string> {
  const auth = preferredAuth ?? (await platformApi.getAuthStatus());
  return deriveAccountKeyFromAuth(auth);
}

function isTrustedPlatformSender(sender: chrome.runtime.MessageSender): boolean {
  if (sender.id && sender.id !== chrome.runtime.id) return false;
  if (sender.frameId != null && sender.frameId !== 0) return false;
  const senderUrl = sender.url || sender.tab?.url;
  if (!senderUrl) return false;
  try {
    const u = new URL(senderUrl);
    return (
      u.origin === TARGET_ORIGIN &&
      (u.pathname === TARGET_PATH || u.pathname.startsWith(`${TARGET_PATH}/`))
    );
  } catch {
    return false;
  }
}

function isTrustedOptionsSender(sender: chrome.runtime.MessageSender): boolean {
  try {
    return Boolean(
      sender &&
        sender.id === chrome.runtime.id &&
        sender.url === chrome.runtime.getURL("options.html")
    );
  } catch {
    return false;
  }
}

function isTrustedSender(sender: chrome.runtime.MessageSender): boolean {
  return isTrustedPlatformSender(sender) || isTrustedOptionsSender(sender);
}

async function resolveApiKeyForProbe(providerId?: string, rawApiKey?: string): Promise<string> {
  if (typeof rawApiKey === "string" && rawApiKey.trim()) {
    return rawApiKey.trim();
  }
  if (providerId) {
    const settings = await loadSettings();
    const existing = settings.providers.find((p) => p.id === providerId);
    if (existing?.apiKey) return existing.apiKey;
  }
  return "";
}

let offscreenCopyQueue: Promise<unknown> = Promise.resolve();

async function copyTextViaOffscreen(text: string): Promise<boolean> {
  if (!text || text.length > 2_000_000) return false;
  const offscreenApi = chrome.offscreen;
  if (!offscreenApi || typeof offscreenApi.createDocument !== "function") {
    return false;
  }

  const run = async (): Promise<boolean> => {
    const offscreenUrl = chrome.runtime.getURL("offscreen.html");
    let createdByUs = false;
    try {
      let alreadyOpen = false;
      if (typeof chrome.runtime.getContexts === "function") {
        const contexts = await chrome.runtime.getContexts({
          contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
          documentUrls: [offscreenUrl]
        });
        alreadyOpen = contexts.length > 0;
      }
      if (!alreadyOpen) {
        try {
          await offscreenApi.createDocument({
            url: "offscreen.html",
            reasons: [chrome.offscreen.Reason.CLIPBOARD],
            justification: "Copy assistant answer Markdown text to the system clipboard on HTTP platform pages."
          });
          createdByUs = true;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (!/single offscreen/i.test(msg)) {
            return false;
          }
        }
      }

      const res = (await chrome.runtime.sendMessage({
        target: "offscreen",
        type: "OFFSCREEN_COPY_TEXT",
        text
      })) as { ok?: boolean } | undefined;
      return Boolean(res?.ok);
    } catch {
      return false;
    } finally {
      if (createdByUs && typeof offscreenApi.closeDocument === "function") {
        await offscreenApi.closeDocument().catch(() => {});
      }
    }
  };

  const task = offscreenCopyQueue.then(run, run);
  offscreenCopyQueue = task.then(
    () => undefined,
    () => undefined
  );
  return task;
}

async function handleMessage(
  message: Record<string, unknown>,
  sender: chrome.runtime.MessageSender
): Promise<unknown> {
  await ensureTrustedStorage();
  if (!isTrustedSender(sender)) {
    return { ok: false, code: "UNTRUSTED_SENDER" };
  }

  const type = String(message?.type || "");

  switch (type) {
    case "COPY_TO_CLIPBOARD": {
      const text = typeof message.text === "string" ? message.text : "";
      if (!text) return { ok: false, code: "EMPTY_TEXT" };
      const ok = await copyTextViaOffscreen(text);
      return { ok };
    }

    case "LOOKUP_TEMPLATE_BY_NAME": {
      const templateName = typeof message.templateName === "string" ? message.templateName.trim() : "";
      const templateType: "0" | "1" = message.templateType === "1" ? "1" : "0";
      if (!templateName) return { ok: false, templateId: null };
      return platformApi.lookupTemplateIdByExactName(templateName, templateType);
    }

    case "GET_TEMPLATE_AUTOSAVE_STORAGE": {
      const submitType: 0 | 1 = message.submitType === 1 ? 1 : 0;
      const templateId = typeof message.templateId === "string" ? message.templateId.trim() : undefined;
      return platformApi.getTemplateAutoSaveStorage(submitType, templateId);
    }

    case "RESOLVE_TEMPLATE_TAG": {
      const directoryId = typeof message.directoryId === "string" ? message.directoryId.trim() : undefined;
      const directoryName = typeof message.directoryName === "string" ? message.directoryName.trim() : undefined;
      return platformApi.resolveTopLevelTemplateTag({ directoryId, directoryName });
    }

    case "CREATE_PLATFORM_DATASET": {
      if (!isTrustedPlatformSender(sender)) {
        return { ok: false, code: "UNTRUSTED_SENDER", message: "拒绝非平台来源的写操作请求。" };
      }
      const draft = message.draft as DatasetDesignDraftIR | undefined;
      if (!draft || typeof draft !== "object") {
        return { ok: false, code: "INVALID_DRAFT", message: "缺少有效的数据集草案数据。" };
      }
      return platformApi.createDataset(draft);
    }

    case "SAVE_PLATFORM_TEMPLATE": {
      if (!isTrustedPlatformSender(sender)) {
        return { ok: false, code: "UNTRUSTED_SENDER", message: "拒绝非平台来源的模板写入请求。" };
      }
      const draft = message.draft as TemplateDesignDraftIR | undefined;
      if (!draft || typeof draft !== "object") {
        return { ok: false, code: "INVALID_DRAFT", message: "缺少有效的模板设计草案。" };
      }
      const scope = message.statisticScope === "0" ? "0" : "1";
      return platformApi.saveOrUpdateTemplate(draft, { statisticScope: scope });
    }

    case "EXECUTE_PLATFORM_ACTION": {
      if (!isTrustedPlatformSender(sender)) {
        return { ok: false, code: "UNTRUSTED_SENDER", message: "拒绝非平台来源的受控操作请求。" };
      }
      const action = message.action as Partial<PlatformActionCardData> | undefined;
      if (!action || typeof action !== "object" || typeof action.actionType !== "string") {
        return { ok: false, code: "INVALID_ACTION", message: "缺少有效的操作指令。" };
      }
      const targetId = typeof action.targetId === "string" ? action.targetId.trim() : "";
      switch (action.actionType) {
        case "toggle_collection":
          return platformApi.toggleCollection({
            kind:
              action.collectionTargetKind === "template" ||
              action.collectionTargetKind === "fragment" ||
              action.collectionTargetKind === "data"
                ? action.collectionTargetKind
                : "dataset",
            targetId,
            datasetId: typeof action.secondaryId === "string" ? action.secondaryId.trim() : undefined,
            collect: action.collectionStatus !== 0
          });
        case "delete_template":
          return platformApi.deleteMyTemplate(targetId);
        case "delete_fragment":
          return platformApi.deleteMyFragment(targetId);
        case "delete_dataset":
          return platformApi.deleteMyDataset(targetId);
        case "set_template_disable_status":
          return platformApi.setTemplateDisableStatus(targetId, action.disableStatus === "1" ? "1" : "2");
        case "set_dataset_disable_status":
          return platformApi.setDatasetDisableStatus(targetId, action.disableStatus === "1" ? "1" : "2");
        case "submit_dataset_review":
          return platformApi.submitOrRecallDatasetReview({
            datasetId: targetId,
            operationType: "1",
            dataIds: Array.isArray(action.recordIds) ? action.recordIds : undefined,
            isChooseAll: action.selectAll
          });
        case "recall_dataset_review":
          return platformApi.submitOrRecallDatasetReview({
            datasetId: targetId,
            operationType: "0",
            dataIds: Array.isArray(action.recordIds) ? action.recordIds : undefined,
            isChooseAll: action.selectAll
          });
        case "prerelease_dataset":
          return platformApi.preReleaseDatasets([targetId]);
        case "prepublish_template":
          return platformApi.prepublishTemplates([
            {
              templateId: targetId,
              files: Array.isArray(action.uploadedFiles) ? action.uploadedFiles : []
            }
          ]);
        case "sync_audit_status":
          return platformApi.syncAuditStatus(action.syncType === 1 ? 1 : 0, [targetId]);
        case "batch_delete_records":
          return platformApi.batchFakeDeleteRecords({
            datasetId: targetId,
            ids: Array.isArray(action.recordIds) ? action.recordIds : undefined,
            isChooseAll: Boolean(action.selectAll)
          });
        case "cancel_record_operation":
          return platformApi.cancelRecordOperation({
            datasetId: targetId,
            ids: Array.isArray(action.recordIds) ? action.recordIds : []
          });
        case "copy_records_to_sample":
          return platformApi.copyRecordsToSample({
            datasetId: targetId,
            ids: Array.isArray(action.recordIds) ? action.recordIds : []
          });
        default:
          return { ok: false, code: "UNSUPPORTED_ACTION", message: "不支持的操作类型。" };
      }
    }

    case "START_DATASET_EXPORT": {
      if (!isTrustedPlatformSender(sender)) {
        return { ok: false, code: "UNTRUSTED_SENDER", message: "拒绝非平台来源的导出任务请求。" };
      }
      const datasetId = typeof message.datasetId === "string" ? message.datasetId.trim() : "";
      const format = message.format === "XLSX" ? "XLSX" : "JSON";
      const includeData = message.includeData !== false;
      const includeAttachments = message.includeAttachments !== false;
      const res = await platformApi.createDatasetExportTask({
        datasetIds: [datasetId],
        format,
        includeData,
        includeAttachments,
        ...(format === "XLSX" ? { templateType: typeof message.templateType === "string" ? message.templateType : "DEFAULT" } : {})
      });
      if (!res.ok) return { ok: false, code: res.code, message: res.message || "创建官方导出任务失败。" };
      const first = res.results[0];
      if (!first || first.rejectReason || !first.taskId) {
        return {
          ok: false,
          code: "EXPORT_REJECTED",
          message: first?.rejectReason || "平台拒绝创建该数据集导出任务。"
        };
      }
      return {
        ok: true,
        taskId: first.taskId,
        estimatedPartCount: first.estimatedPartCount,
        message: `官方异步导出任务已创建（taskId: ${first.taskId}）。`
      };
    }

    case "GET_DATASET_EXPORT_PARTS": {
      if (!isTrustedPlatformSender(sender)) {
        return { ok: false, code: "UNTRUSTED_SENDER", message: "拒绝非平台来源的分卷查询请求。" };
      }
      return platformApi.getDatasetExportParts(String(message.taskId || ""));
    }

    case "PAUSE_DATASET_EXPORT": {
      if (!isTrustedPlatformSender(sender)) {
        return { ok: false, code: "UNTRUSTED_SENDER", message: "拒绝非平台来源的导出控制请求。" };
      }
      return platformApi.pauseDatasetExportTask(String(message.taskId || ""), Boolean(message.paused));
    }

    case "CANCEL_DATASET_EXPORT": {
      if (!isTrustedPlatformSender(sender)) {
        return { ok: false, code: "UNTRUSTED_SENDER", message: "拒绝非平台来源的导出取消请求。" };
      }
      return platformApi.cancelDatasetExportTask(String(message.taskId || ""));
    }

    case "DOWNLOAD_DATASET_EXPORT_PART": {
      if (!isTrustedPlatformSender(sender)) {
        return { ok: false, code: "UNTRUSTED_SENDER", message: "拒绝非平台来源的分卷下载请求。" };
      }
      const partNo = Number(message.partNo || 0);
      const taskId = String(message.taskId || "");
      const dlRes = await platformApi.downloadDatasetExportPart(
        taskId,
        partNo,
        typeof message.fileName === "string" ? message.fileName : undefined
      );
      // Route > 16 MiB export parts through CacheStorage + chunked Port transfer so they never hit Chrome's 64 MiB sendMessage IPC ceiling
      const INLINE_IPC_BYTE_LIMIT = 16 * 1024 * 1024;
      if (dlRes.ok && dlRes.base64 && (dlRes.byteLength ?? 0) > INLINE_IPC_BYTE_LIMIT) {
        const bytes = base64ToUint8Array(dlRes.base64);
        const fname = dlRes.fileName || `export_${taskId}_part${Math.floor(partNo)}.zip`;
        const mime = dlRes.mimeType || "application/octet-stream";
        const meta = await saveDownloadArtifact(
          {
            fileName: fname,
            mimeType: mime,
            rawByteLength: bytes.byteLength,
            fileCount: 1,
            okCount: 1,
            fallbackCount: 0,
            failedCount: 0,
            summaryText: `官方导出分卷 #${Math.floor(partNo)}（${fname}）`,
            items: [
              {
                fileName: fname,
                format: "export_part",
                byteLength: bytes.byteLength,
                status: "ok"
              }
            ]
          },
          bytes
        );
        return {
          ok: true,
          fileName: meta.fileName,
          mimeType: meta.mimeType,
          byteLength: meta.byteLength,
          cachedArtifact: meta
        };
      }
      return dlRes;
    }

    case "GET_BOOTSTRAP_STATE": {
      const [settings, auth] = await Promise.all([
        getPublicSettings(),
        platformApi.getAuthStatus()
      ]);
      const accountKey = deriveAccountKeyFromAuth(auth);
      const sessionsState = await getAccountSessionsState(accountKey);
      return {
        ok: true,
        settings,
        auth,
        accountKey,
        activeSessionId: sessionsState.activeSessionId,
        activeSession: sessionsState.activeSession,
        sessions: sessionsState.summaries,
        chatHistory: sessionsState.activeSession?.messages || [],
        workflow: sessionsState.activeSession?.workflow || createDefaultWorkflowSnapshot(),
        subAgents: REGISTERED_SUB_AGENTS
      };
    }

    case "GET_AUTH_STATUS":
      return platformApi.getAuthStatus();

    case "GET_SETTINGS":
      return { ok: true, settings: await getPublicSettings() };

    case "UPSERT_PROVIDER": {
      const res = await upsertProvider(message.payload as UpsertProviderInput);
      const settings = await getPublicSettings();
      return { ...res, settings };
    }

    case "DELETE_PROVIDER": {
      const res = await deleteProvider(String(message.providerId || ""));
      const settings = await getPublicSettings();
      return { ...res, settings };
    }

    case "SET_ACTIVE_PROVIDER": {
      const res = await setActiveProvider(
        String(message.providerId || ""),
        typeof message.selectedModel === "string" ? message.selectedModel : undefined,
        typeof message.reasoningEffort === "string"
          ? (message.reasoningEffort as ReasoningEffortLevel)
          : undefined
      );
      const settings = await getPublicSettings();
      return { ...res, settings };
    }

    case "UPDATE_DISPLAY_PREFS": {
      await updateDisplayPreferences({
        displayMode:
          message.displayMode === "split" || message.displayMode === "floating"
            ? message.displayMode
            : undefined,
        theme:
          message.theme === "dark" || message.theme === "light"
            ? message.theme
            : undefined,
        streamSpeed:
          message.streamSpeed === "gentle" ||
          message.streamSpeed === "standard" ||
          message.streamSpeed === "instant"
            ? message.streamSpeed
            : undefined,
        splitWidth: typeof message.splitWidth === "number" ? message.splitWidth : undefined,
        floatingRect:
          message.floatingRect && typeof message.floatingRect === "object"
            ? (message.floatingRect as Record<string, number>)
            : undefined
      });
      return { ok: true, settings: await getPublicSettings() };
    }

    case "FETCH_MODELS": {
      const apiKey = await resolveApiKeyForProbe(
        typeof message.providerId === "string" ? message.providerId : undefined,
        typeof message.apiKey === "string" ? message.apiKey : undefined
      );
      const remoteRegistry = await getRemoteCapabilityRegistry();
      return fetchOpenAIModels(String(message.baseUrl || ""), apiKey, undefined, remoteRegistry);
    }

    case "PROBE_MODELS": {
      const apiKey = await resolveApiKeyForProbe(
        typeof message.providerId === "string" ? message.providerId : undefined,
        typeof message.apiKey === "string" ? message.apiKey : undefined
      );
      const baseUrl = String(message.baseUrl || "");
      const models = Array.isArray(message.models)
        ? message.models.map(String).filter(Boolean).slice(0, 12)
        : [];
      const fallbackEffort = (message.reasoningEffort || "default") as ReasoningEffortLevel;
      const effortsByModel = (message.modelReasoningEfforts || {}) as Record<string, ReasoningEffortLevel>;
      const catalog = (message.modelCatalog || {}) as Record<string, ModelCatalogEntry>;
      const results = [];
      for (const model of models) {
        results.push(
          await probeOpenAIModel({
            baseUrl,
            apiKey,
            model,
            reasoningEffort: effortsByModel[model] || fallbackEffort,
            catalogEntry: catalog[model]
          })
        );
      }
      return { ok: true, results };
    }

    case "RESOLVE_MODEL_CAPABILITY": {
      const modelId = String(message.model || "");
      const entry = (message.catalogEntry || null) as ModelCatalogEntry | null;
      const remoteRegistry = await getRemoteCapabilityRegistry();
      const remote = lookupRemoteCapability(remoteRegistry, modelId);
      return {
        ok: true,
        capability: resolveModelReasoningCapability(modelId, entry, remote)
      };
    }

    case "GET_CATALOG_TREE":
      return platformApi.getCatalogTree();

    case "GET_WRITABLE_DATASETS":
      return platformApi.getWritableDatasets(
        Array.isArray(message.catalogIds) ? message.catalogIds.map(String) : undefined
      );

    case "GET_WRITABLE_DATASETS_ENRICHED": {
      if (!isTrustedPlatformSender(sender)) return { ok: false, code: "UNTRUSTED_SENDER" };
      const [auth, catalogRes, writableRes, userDsRes] = await Promise.all([
        platformApi.getAuthStatus(),
        platformApi.getCatalogTree(),
        platformApi.getWritableDatasets(),
        platformApi.getUserDatasets(1, 100)
      ]);
      if (!writableRes.ok) {
        return { ok: false, code: writableRes.code || "QUERY_FAILED", auth, datasets: [] };
      }
      const pathById = catalogRes.ok ? catalogRes.pathById : {};
      const countById = new Map<string, number>();
      if (userDsRes.ok) {
        for (const r of userDsRes.datasets) {
          if (r.dataCount != null) countById.set(r.datasetId, r.dataCount);
        }
      }
      const list = writableRes.datasets;
      const maxEnrich = Math.min(list.length, 20);
      const enriched = list.map((d) => ({
        datasetId: d.datasetId,
        datasetName: d.datasetName,
        templateId: d.templateId || null,
        templateName: d.templateName || null,
        catalogIds: [...d.catalogIds],
        catalogName: d.catalogName || null,
        catalogPathNames:
          d.catalogIds.map((cid) => pathById[cid]).find((p) => Array.isArray(p) && p.length > 0) ||
          (d.catalogName ? [d.catalogName] : []),
        dataVisibility: d.dataVisibility || null,
        dataCount: countById.get(d.datasetId) ?? d.dataCount ?? null,
        deptName: d.deptName || null
      }));
      let cursor = 0;
      await Promise.all(
        Array.from({ length: Math.min(4, maxEnrich) }, async () => {
          while (true) {
            const idx = cursor++;
            if (idx >= maxEnrich) return;
            const item = enriched[idx];
            if (item.templateId && item.catalogPathNames.length > 0 && item.dataVisibility) continue;
            const det = await platformApi.getDatasetDetail(item.datasetId).catch(() => ({ ok: false, detail: null }));
            if (det.ok && det.detail) {
              item.templateId = det.detail.templateId || item.templateId;
              item.templateName = det.detail.templateName || item.templateName;
              if (det.detail.catalogIds.length > 0) item.catalogIds = det.detail.catalogIds;
              item.catalogName = det.detail.catalogName || item.catalogName;
              item.catalogPathNames =
                item.catalogIds.map((cid) => pathById[cid]).find((p) => Array.isArray(p) && p.length > 0) ||
                (item.catalogName ? [item.catalogName] : []);
              item.dataVisibility = det.detail.dataVisibility || item.dataVisibility;
              item.deptName = det.detail.deptName || item.deptName;
            }
          }
        })
      );
      return {
        ok: true,
        auth,
        totalCount: list.length,
        enrichedCount: maxEnrich,
        datasets: enriched
      };
    }

    case "BATCH_MATCH_FILES": {
      if (!isTrustedPlatformSender(sender)) return { ok: false, code: "UNTRUSTED_SENDER" };
      const reports = Array.isArray(message.reports)
        ? (message.reports as FileInspectionReport[])
        : [];
      const defaultSampleMode: "0" | "1" = message.defaultSampleMode === "1" ? "1" : "0";
      return runBatchMatchFiles(reports, platformApi, defaultSampleMode);
    }

    case "GET_DATASET_DETAIL":
      return platformApi.getDatasetDetail(String(message.datasetId || ""));

    case "GET_TEMPLATE_DETAIL":
      return platformApi.getTemplateDetail(String(message.templateId || ""));

    case "GET_PARSE_DIAGNOSTICS": {
      const fileId = String(message.fileId || "").trim();
      const historyRecordId =
        typeof message.historyRecordId === "string" ? message.historyRecordId : null;
      const failureReason =
        typeof message.failureReason === "string" ? message.failureReason : null;
      return platformApi.collectParseDiagnostics(fileId, historyRecordId, failureReason);
    }

    case "LIST_UPLOAD_TASKS": {
      const accountKey = await resolveCurrentAccountKey();
      const persisted = await loadUploadTaskSnapshots(accountKey);
      const live = uploadEngine.listSnapshots();
      const byId = new Map<string, UploadTaskSnapshot>();
      for (const item of persisted) byId.set(item.taskId, item);
      for (const item of live) byId.set(item.taskId, item);
      const merged = Array.from(byId.values()).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 30);
      return { ok: true, tasks: merged };
    }

    case "LIST_SESSIONS": {
      const accountKey = await resolveCurrentAccountKey();
      const state = await getAccountSessionsState(accountKey);
      return {
        ok: true,
        activeSessionId: state.activeSessionId,
        sessions: state.summaries
      };
    }

    case "SAVE_SESSION": {
      const accountKey = await resolveCurrentAccountKey();
      const entries = Array.isArray(message.entries) ? (message.entries as ChatMessageEntry[]) : [];
      const workflow =
        message.workflow && typeof message.workflow === "object"
          ? (message.workflow as Partial<SessionWorkflowSnapshot>)
          : undefined;
      const saved = await upsertSession(accountKey, {
        sessionId: typeof message.sessionId === "string" ? message.sessionId : null,
        title: typeof message.title === "string" ? message.title : undefined,
        messages: entries,
        workflow,
        setAsActive: message.setAsActive !== false
      });
      return {
        ok: true,
        sessionId: saved.session.id,
        sessionTitle: saved.session.title,
        activeSessionId: saved.activeSessionId,
        sessions: saved.summaries
      };
    }

    case "SWITCH_SESSION": {
      const accountKey = await resolveCurrentAccountKey();
      const sessionId = typeof message.sessionId === "string" ? message.sessionId : null;
      const res = await setActiveSession(accountKey, sessionId);
      return {
        ok: true,
        activeSessionId: res.activeSessionId,
        session: res.activeSession,
        sessions: res.summaries
      };
    }

    case "START_NEW_SESSION": {
      const accountKey = await resolveCurrentAccountKey();
      const res = await setActiveSession(accountKey, null);
      return {
        ok: true,
        activeSessionId: null,
        sessions: res.summaries
      };
    }

    case "RENAME_SESSION": {
      const accountKey = await resolveCurrentAccountKey();
      const res = await renameSession(
        accountKey,
        String(message.sessionId || ""),
        String(message.title || "")
      );
      return { ok: res.ok, sessions: res.summaries };
    }

    case "DELETE_SESSION": {
      const accountKey = await resolveCurrentAccountKey();
      const res = await deleteSession(accountKey, String(message.sessionId || ""));
      return {
        ok: res.ok,
        activeSessionId: res.activeSessionId,
        activeSession: res.activeSession,
        sessions: res.summaries
      };
    }

    case "SAVE_CHAT_HISTORY": {
      const accountKey = await resolveCurrentAccountKey();
      const entries = Array.isArray(message.entries) ? (message.entries as ChatMessageEntry[]) : [];
      const saved = await upsertSession(accountKey, {
        sessionId: typeof message.sessionId === "string" ? message.sessionId : null,
        messages: entries
      });
      return {
        ok: true,
        sessionId: saved.session.id,
        activeSessionId: saved.activeSessionId,
        sessions: saved.summaries
      };
    }

    case "CLEAR_CHAT_HISTORY": {
      const accountKey = await resolveCurrentAccountKey();
      const res = await setActiveSession(accountKey, null);
      return { ok: true, activeSessionId: null, sessions: res.summaries };
    }

    case "EXPORT_SANITIZED_SETTINGS": {
      const exported = await exportSanitizedSettings();
      return { ok: true, config: exported };
    }

    case "IMPORT_SANITIZED_SETTINGS": {
      const result = await importSanitizedSettings(message.config);
      const settings = await getPublicSettings();
      return { ...result, settings };
    }

    case "DISMISS_ONBOARDING": {
      await updateDisplayPreferences({ onboardingDismissed: true });
      return { ok: true };
    }

    case "DOWNLOAD_OFFICIAL_TEMPLATE": {
      if (!isTrustedPlatformSender(sender)) return { ok: false, code: "UNTRUSTED_SENDER" };
      const format = message.format === "json" ? "json" : "xlsx";
      const templateId = String(message.templateId || "").trim();
      const datasetId = message.datasetId ? String(message.datasetId).trim() : null;
      const templateName = typeof message.templateName === "string" ? message.templateName : undefined;
      return format === "json"
        ? platformApi.downloadJsonTemplate(templateId, datasetId, templateName)
        : platformApi.downloadExcelTemplate(templateId, datasetId, templateName);
    }

    case "GET_AUTO_TEMP_STORAGE": {
      if (!isTrustedPlatformSender(sender)) return { ok: false, code: "UNTRUSTED_SENDER" };
      return platformApi.getAutoSavedFormDraft();
    }

    case "WRITE_AUTO_TEMP_STORAGE": {
      if (!isTrustedPlatformSender(sender)) return { ok: false, code: "UNTRUSTED_SENDER" };
      const datasetId = String(message.datasetId || "").trim();
      const dataTempJson = message.dataTempJson as Record<string, unknown> | string;
      if (!datasetId || !dataTempJson) {
        return { ok: false, code: "INVALID_DRAFT_PAYLOAD", message: "缺少数据集 ID 或暂存草稿内容。" };
      }
      return platformApi.saveAutoFormDraft(datasetId, dataTempJson);
    }

    case "SAVE_MANUAL_FORM_DRAFT": {
      if (!isTrustedPlatformSender(sender)) return { ok: false, code: "UNTRUSTED_SENDER" };
      const datasetId = String(message.datasetId || "").trim();
      const content = message.content as Record<string, unknown> | undefined;
      const sample: "0" | "1" = message.sample === "1" ? "1" : "0";
      const recordId = typeof message.recordId === "string" && message.recordId.trim() ? message.recordId.trim() : null;
      if (!datasetId || !content || typeof content !== "object") {
        return { ok: false, code: "INVALID_FORM_PAYLOAD", message: "缺少数据集 ID 或表单 content 对象。" };
      }
      return platformApi.saveManualFormDraft({ datasetId, content, sample, recordId });
    }

    case "SUBMIT_ONLINE_FORM": {
      if (!isTrustedPlatformSender(sender)) return { ok: false, code: "UNTRUSTED_SENDER" };
      const datasetId = String(message.datasetId || "").trim();
      const content = message.content as Record<string, unknown> | undefined;
      const sample: "0" | "1" = message.sample === "1" ? "1" : "0";
      const recordId = typeof message.recordId === "string" && message.recordId.trim() ? message.recordId.trim() : null;
      if (!datasetId || !content || typeof content !== "object") {
        return { ok: false, code: "INVALID_FORM_PAYLOAD", message: "缺少数据集 ID 或表单 content 对象。" };
      }
      return platformApi.submitOnlineFormRecord({ datasetId, content, sample, recordId });
    }

    case "UPLOAD_FORM_ATTACHMENT": {
      if (!isTrustedPlatformSender(sender)) return { ok: false, code: "UNTRUSTED_SENDER" };
      const fileName = String(message.fileName || "").trim();
      const base64 = String(message.base64 || "");
      const mimeType = typeof message.mimeType === "string" ? message.mimeType : "application/octet-stream";
      const targetType = typeof message.targetType === "string" ? message.targetType : "dataset";
      const bussinessType = typeof message.bussinessType === "string" ? message.bussinessType : undefined;
      if (!fileName || !base64) {
        return { ok: false, code: "INVALID_ATTACHMENT", message: "缺少附件文件名或内容。" };
      }
      // ~32 MiB binary cap for single form attachment upload
      if (base64.length > 45_000_000) {
        return { ok: false, code: "ATTACHMENT_TOO_LARGE", message: "单条在线表单附件超过 32 MB 上限，请改用批量 ZIP 分片上传。" };
      }
      let bytes: Uint8Array;
      try {
        bytes = base64ToUint8Array(base64);
      } catch {
        return { ok: false, code: "ATTACHMENT_DECODE_ERROR", message: "附件 Base64 解码失败。" };
      }
      return platformApi.uploadFormAttachment({ fileName, mimeType, bytes, targetType, bussinessType });
    }

    case "LIST_DOWNLOAD_ARTIFACTS": {
      if (!isTrustedPlatformSender(sender)) return { ok: false, code: "UNTRUSTED_SENDER" };
      return { ok: true, artifacts: await listDownloadArtifacts() };
    }

    case "OPEN_OPTIONS_PAGE": {
      return new Promise((resolve) => {
        chrome.runtime.openOptionsPage(() => {
          resolve(
            chrome.runtime.lastError
              ? { ok: false, code: "OPTIONS_OPEN_FAILED" }
              : { ok: true }
          );
        });
      });
    }

    default:
      return { ok: false, code: "UNKNOWN_MESSAGE_TYPE" };
  }
}

if (typeof chrome !== "undefined" && chrome.runtime?.onMessage) {
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message && typeof message === "object" && (message as Record<string, unknown>).target === "offscreen") {
      return false;
    }
    handleMessage(message as Record<string, unknown>, sender)
      .then(sendResponse)
      .catch((err) => {
        sendResponse({
          ok: false,
          code: "BACKGROUND_INTERNAL_ERROR",
          message: err instanceof Error ? err.message : "未知后台错误"
        });
      });
    return true;
  });
}

// Persistent streaming ports for LangGraph orchestration & on-demand chunked upload (keeps MV3 SW alive)
if (typeof chrome !== "undefined" && chrome.runtime?.onConnect) {
  chrome.runtime.onConnect.addListener((port) => {
    if (!port.sender || !isTrustedPlatformSender(port.sender)) {
      try {
        port.disconnect();
      } catch {
        // ignore
      }
      return;
    }

    if (port.name === "mat-agents-upload") {
      let disconnected = false;
      const safePost = (packet: Record<string, unknown>) => {
        if (!disconnected) {
          try {
            port.postMessage(packet);
          } catch {
            disconnected = true;
          }
        }
      };

      const heartbeat = setInterval(() => {
        safePost({ type: "HEARTBEAT", ts: Date.now() });
      }, 8_000);

      const frameAssembler = new ChunkFrameAssembler();
      const FRAME_IDLE_TIMEOUT_MS = 45_000;

      const pendingChunks = new Map<
        string,
        {
          resolve: (bytes: Uint8Array) => void;
          reject: (err: Error) => void;
          resetTimer: () => void;
          clearTimer: () => void;
        }
      >();

      const rejectAllPending = (reason: string) => {
        frameAssembler.clear();
        for (const [key, entry] of pendingChunks.entries()) {
          entry.clearTimer();
          entry.reject(new Error(reason));
          pendingChunks.delete(key);
        }
      };

      port.onDisconnect.addListener(() => {
        disconnected = true;
        clearInterval(heartbeat);
        rejectAllPending("UPLOAD_PORT_DISCONNECTED");
      });

      const createPortChunkReader = (taskId: string, fileIdLocal: string): ChunkSliceReader => {
        return (chunkNumber, start, end, signal) =>
          new Promise<Uint8Array>((resolve, reject) => {
            if (disconnected) {
              reject(new Error("UPLOAD_PORT_DISCONNECTED"));
              return;
            }
            if (signal.aborted) {
              reject(new Error("CHUNK_READ_ABORTED"));
              return;
            }
            const key = `${taskId}:${chunkNumber}`;
            frameAssembler.delete(key);
            const prev = pendingChunks.get(key);
            if (prev) {
              prev.clearTimer();
              pendingChunks.delete(key);
            }

            let timer: ReturnType<typeof setTimeout> | null = null;
            const clearTimer = () => {
              if (timer !== null) {
                clearTimeout(timer);
                timer = null;
              }
            };

            const onAbort = () => {
              const p = pendingChunks.get(key);
              if (p) {
                p.clearTimer();
                pendingChunks.delete(key);
              }
              frameAssembler.delete(key);
              reject(new Error("CHUNK_READ_ABORTED"));
            };
            signal.addEventListener("abort", onAbort, { once: true });

            const resetTimer = () => {
              clearTimer();
              timer = setTimeout(() => {
                signal.removeEventListener("abort", onAbort);
                pendingChunks.delete(key);
                frameAssembler.delete(key);
                reject(new Error(`读取第 ${chunkNumber} 个本地分片超时（${FRAME_IDLE_TIMEOUT_MS / 1000}s 无子帧响应）`));
              }, FRAME_IDLE_TIMEOUT_MS);
            };
            resetTimer();

            pendingChunks.set(key, {
              resolve: (bytes) => {
                signal.removeEventListener("abort", onAbort);
                clearTimer();
                frameAssembler.delete(key);
                resolve(bytes);
              },
              reject: (err) => {
                signal.removeEventListener("abort", onAbort);
                clearTimer();
                frameAssembler.delete(key);
                reject(err);
              },
              resetTimer,
              clearTimer
            });

            safePost({
              type: "REQUEST_CHUNK",
              taskId,
              fileIdLocal,
              chunkNumber,
              start,
              end,
              frameSizeBytes: UPLOAD_CONFIG.ipcFrameSizeBytes
            });
            if (disconnected) {
              const p = pendingChunks.get(key);
              if (p) {
                pendingChunks.delete(key);
                p.reject(new Error("UPLOAD_PORT_DISCONNECTED"));
              }
            }
          });
      };

      const lastPersistedState = new Map<string, string>();
      const bindSnapshotEmitter = (accountKey: string) => (snapshot: UploadTaskSnapshot) => {
        safePost({ type: "UPLOAD_SNAPSHOT", snapshot });
        const sig = `${snapshot.status}:${snapshot.phase}:${snapshot.fileId || ""}:${snapshot.historyRecordId || ""}`;
        const prev = lastPersistedState.get(snapshot.taskId);
        if (prev !== sig || UPLOAD_TERMINAL_PHASES.has(snapshot.phase)) {
          lastPersistedState.set(snapshot.taskId, sig);
          void saveUploadTaskSnapshot(accountKey, snapshot).catch(() => {});
        }
      };

      port.onMessage.addListener(async (msg: Record<string, unknown>) => {
        const msgType = String(msg?.type || "");

        // Bidirectional MV3 keepalive (inbound message resets the 30s SW idle timer)
        if (msgType === "HEARTBEAT_ACK") {
          return;
        }
        if (msgType === "HEARTBEAT") {
          safePost({ type: "HEARTBEAT_ACK", ts: Date.now() });
          return;
        }

        if (msgType === "CHUNK_FRAME") {
          const key = `${String(msg.taskId || "")}:${Number(msg.chunkNumber || 0)}`;
          const entry = pendingChunks.get(key);
          if (!entry) return;
          try {
            const assembled = frameAssembler.push(key, {
              frameIndex: Number(msg.frameIndex),
              totalFrames: Number(msg.totalFrames),
              base64: String(msg.base64 || ""),
              totalBytes: typeof msg.totalBytes === "number" ? msg.totalBytes : undefined
            });
            if (assembled.done) {
              pendingChunks.delete(key);
              entry.resolve(assembled.bytes);
            } else {
              entry.resetTimer();
            }
          } catch (err) {
            pendingChunks.delete(key);
            entry.reject(err instanceof Error ? err : new Error("分片子帧组装失败"));
          }
          return;
        }

        if (msgType === "CHUNK_DATA") {
          const key = `${String(msg.taskId || "")}:${Number(msg.chunkNumber || 0)}`;
          const entry = pendingChunks.get(key);
          if (!entry) return;
          pendingChunks.delete(key);
          try {
            const bytes = base64ToUint8Array(String(msg.base64 || ""));
            entry.resolve(bytes);
          } catch {
            entry.reject(new Error("分片 Base64 解码失败"));
          }
          return;
        }

        if (msgType === "CHUNK_ERROR") {
          const key = `${String(msg.taskId || "")}:${Number(msg.chunkNumber || 0)}`;
          const entry = pendingChunks.get(key);
          if (!entry) return;
          pendingChunks.delete(key);
          entry.reject(new Error(String(msg.message || "本地文件分片读取失败")));
          return;
        }

        if (msgType === "REATTACH_UPLOAD") {
          const taskId = String(msg.taskId || "");
          const fileIdLocal = String(msg.fileIdLocal || "");
          if (!taskId) {
            safePost({ type: "REATTACH_RESULT", taskId: "", attached: false, running: false, snapshot: null });
            return;
          }
          const accountKey = await resolveCurrentAccountKey();
          const reader = createPortChunkReader(taskId, fileIdLocal);
          const result = uploadEngine.reattachTask(taskId, reader, bindSnapshotEmitter(accountKey), true);
          safePost({
            type: "REATTACH_RESULT",
            taskId,
            attached: result.attached,
            running: result.running,
            snapshot: result.snapshot
          });
          return;
        }

        if (msgType === "START_UPLOAD") {
          const req = msg.request as StartUploadRequest | undefined;
          if (!req || !req.fileName || !req.fileIdLocal) {
            safePost({ type: "UPLOAD_ERROR", taskId: req?.taskId || null, message: "缺少上传任务参数" });
            return;
          }
          const accountKey = await resolveCurrentAccountKey();
          const taskId = req.taskId || `upl_${Date.now()}`;
          const reader = createPortChunkReader(taskId, req.fileIdLocal);
          void uploadEngine
            .startUpload({ ...req, taskId }, reader, bindSnapshotEmitter(accountKey))
            .catch((err) => {
              safePost({
                type: "UPLOAD_ERROR",
                taskId,
                code: (err as { code?: string })?.code || "UPLOAD_START_FAILED",
                message: err instanceof Error ? err.message : "启动上传失败"
              });
            });
          return;
        }

        if (msgType === "PAUSE_UPLOAD") {
          const taskId = String(msg.taskId || "");
          const accountKey = await resolveCurrentAccountKey();
          const snap = await uploadEngine.pauseUpload(taskId);
          if (snap) {
            void saveUploadTaskSnapshot(accountKey, snap).catch(() => {});
            safePost({ type: "UPLOAD_SNAPSHOT", snapshot: snap });
          } else if (taskId) {
            const stored = await updateStoredUploadTaskSnapshot(accountKey, taskId, (existing) => {
              if (UPLOAD_TERMINAL_PHASES.has(existing.phase)) return existing;
              return {
                ...existing,
                status: "paused",
                phase: "9",
                inFlightChunks: 0,
                speedBytesPerSec: 0,
                etaSeconds: null,
                activityState: "idle",
                activityText: "已暂停上传，可随时断点续传",
                updatedAt: Date.now()
              };
            });
            const fileIdToPause =
              stored?.fileId || (typeof msg.fileId === "string" ? msg.fileId.trim() : "");
            if (fileIdToPause) {
              await platformApi.setUploadPaused(fileIdToPause, true).catch(() => {});
            }
            if (stored) {
              safePost({ type: "UPLOAD_SNAPSHOT", snapshot: stored });
            } else {
              safePost({
                type: "UPLOAD_ERROR",
                taskId,
                code: "TASK_NOT_FOUND",
                message: "后台任务已失效，请重新发起或刷新状态"
              });
            }
          }
          return;
        }

        if (msgType === "RESUME_UPLOAD") {
          const taskId = String(msg.taskId || "");
          const fileIdLocal = String(msg.fileIdLocal || "");
          const seed = msg.seed as UploadTaskSnapshot | undefined;
          const isAutoReconnect = Boolean(msg.isAutoReconnect);
          const reconnectCount =
            typeof msg.reconnectCount === "number" && Number.isFinite(msg.reconnectCount)
              ? Math.max(0, Math.floor(msg.reconnectCount))
              : seed?.diagnostics?.reconnectCount ?? 0;
          const accountKey = await resolveCurrentAccountKey();
          const reader = createPortChunkReader(taskId, fileIdLocal);
          const existing = uploadEngine.getSnapshot(taskId);
          if (existing) {
            void uploadEngine
              .resumeUpload(taskId, reader, bindSnapshotEmitter(accountKey), {
                isAutoReconnect,
                replaceListeners: true
              })
              .catch((err) => {
                safePost({
                  type: "UPLOAD_ERROR",
                  taskId,
                  code: (err as { code?: string })?.code || "UPLOAD_RESUME_FAILED",
                  message: err instanceof Error ? err.message : "恢复上传失败"
                });
              });
          } else if (seed) {
            void uploadEngine
              .startUpload(
                {
                  taskId: seed.taskId,
                  fileIdLocal,
                  fileName: seed.fileName,
                  fileSize: seed.fileSize,
                  fingerprintTimestamp: seed.fingerprintTimestamp,
                  datasetId: seed.datasetId,
                  datasetName: seed.datasetName,
                  templateId: seed.templateId,
                  templateName: seed.templateName,
                  sample: seed.sample,
                  existingFileId: seed.fileId,
                  existingIdentifier: seed.identifier,
                  initialReconnectCount: reconnectCount
                },
                reader,
                bindSnapshotEmitter(accountKey)
              )
              .catch((err) => {
                safePost({
                  type: "UPLOAD_ERROR",
                  taskId: seed.taskId,
                  code: (err as { code?: string })?.code || "UPLOAD_RESUME_FAILED",
                  message: err instanceof Error ? err.message : "恢复断点续传失败"
                });
              });
          } else {
            safePost({ type: "UPLOAD_ERROR", taskId, message: "未找到可恢复的上传任务元数据" });
          }
          return;
        }

        if (msgType === "CANCEL_UPLOAD") {
          const taskId = String(msg.taskId || "");
          const accountKey = await resolveCurrentAccountKey();
          const snap = await uploadEngine.cancelUpload(taskId);
          if (snap) {
            void saveUploadTaskSnapshot(accountKey, snap).catch(() => {});
            safePost({ type: "UPLOAD_SNAPSHOT", snapshot: snap });
          } else {
            const stored = taskId
              ? await updateStoredUploadTaskSnapshot(accountKey, taskId, (existing) => {
                  if (UPLOAD_TERMINAL_PHASES.has(existing.phase)) return existing;
                  return {
                    ...existing,
                    status: "cancelled",
                    phase: "7",
                    inFlightChunks: 0,
                    speedBytesPerSec: 0,
                    etaSeconds: null,
                    activityState: "idle",
                    activityText: "已取消上传",
                    updatedAt: Date.now()
                  };
                })
              : null;
            const fileIdToCancel =
              (typeof msg.fileId === "string" && msg.fileId.trim()) || stored?.fileId || "";
            if (fileIdToCancel) {
              await platformApi.cancelUpload(fileIdToCancel).catch(() => {});
            }
            if (stored) {
              safePost({ type: "UPLOAD_SNAPSHOT", snapshot: stored });
            } else if (taskId) {
              safePost({
                type: "UPLOAD_ERROR",
                taskId,
                code: "TASK_CANCELLED_OFFLINE",
                message: "已清理该离线上传任务"
              });
            }
          }
          return;
        }

        if (msgType === "POLL_EXISTING_UPLOAD") {
          const seed = msg.snapshot as UploadTaskSnapshot | undefined;
          if (!seed || !seed.taskId || !seed.fileId) return;
          const accountKey = await resolveCurrentAccountKey();
          void uploadEngine.pollExistingTask(seed, bindSnapshotEmitter(accountKey)).catch(() => {});
        }
      });
      return;
    }

    // Short-lived streaming port to fetch or store cached ZIP / draft JSON artifacts in <= 1 MiB sub-frames
    if (port.name === "mat-agents-download") {
      let dlDisconnected = false;
      const storeAssembler = new ChunkFrameAssembler();
      const pendingStoreMeta = new Map<
        string,
        { fileName: string; mimeType: string; summaryText: string; totalBytes: number }
      >();

      port.onDisconnect.addListener(() => {
        dlDisconnected = true;
        storeAssembler.clear();
        pendingStoreMeta.clear();
      });
      const safeDlPost = (packet: Record<string, unknown>): boolean => {
        if (dlDisconnected) return false;
        try {
          port.postMessage(packet);
          return true;
        } catch {
          dlDisconnected = true;
          return false;
        }
      };

      port.onMessage.addListener(async (msg: Record<string, unknown>) => {
        const pType = String(msg?.type || "");

        if (pType === "STORE_ARTIFACT_START") {
          const uploadId = String(msg.uploadId || "").trim();
          const fileName = String(msg.fileName || "draft.json").trim() || "draft.json";
          const mimeType =
            typeof msg.mimeType === "string" && msg.mimeType.trim()
              ? msg.mimeType.trim()
              : "application/json; charset=utf-8";
          const summaryText = typeof msg.summaryText === "string" ? msg.summaryText.slice(0, 200) : "";
          const totalBytes = Number(msg.totalBytes || 0);
          if (!uploadId) {
            safeDlPost({ type: "STORE_ARTIFACT_ERROR", uploadId: "", message: "缺少草稿上传 ID。" });
            return;
          }
          if (!Number.isFinite(totalBytes) || totalBytes < 0 || totalBytes > DOWNLOAD_BUNDLE_CONFIG.maxBundleBytes) {
            safeDlPost({
              type: "STORE_ARTIFACT_ERROR",
              uploadId,
              message: `草稿体积超过本地缓存上限（${Math.round(DOWNLOAD_BUNDLE_CONFIG.maxBundleBytes / (1024 * 1024))} MB），请拆分表格后分批转换。`
            });
            return;
          }
          storeAssembler.delete(uploadId);
          pendingStoreMeta.set(uploadId, { fileName, mimeType, summaryText, totalBytes });
          safeDlPost({ type: "STORE_ARTIFACT_READY", uploadId });
          return;
        }

        if (pType === "STORE_ARTIFACT_FRAME") {
          const uploadId = String(msg.uploadId || "").trim();
          const metaInfo = pendingStoreMeta.get(uploadId);
          if (!uploadId || !metaInfo) {
            safeDlPost({ type: "STORE_ARTIFACT_ERROR", uploadId, message: "未找到对应的草稿缓存会话。" });
            return;
          }
          try {
            const assembled = storeAssembler.push(uploadId, {
              frameIndex: Number(msg.frameIndex),
              totalFrames: Number(msg.totalFrames),
              base64: String(msg.base64 || ""),
              totalBytes: typeof msg.totalBytes === "number" ? msg.totalBytes : metaInfo.totalBytes
            });
            if (assembled.done) {
              pendingStoreMeta.delete(uploadId);
              if (assembled.bytes.byteLength > DOWNLOAD_BUNDLE_CONFIG.maxBundleBytes) {
                safeDlPost({
                  type: "STORE_ARTIFACT_ERROR",
                  uploadId,
                  message: "草稿字节大小超过本地缓存上限。"
                });
                return;
              }
              const saved = await saveDownloadArtifact(
                {
                  fileName: metaInfo.fileName,
                  mimeType: metaInfo.mimeType,
                  rawByteLength: assembled.bytes.byteLength,
                  fileCount: 1,
                  okCount: 1,
                  fallbackCount: 0,
                  failedCount: 0,
                  summaryText: metaInfo.summaryText,
                  items: [
                    {
                      fileName: metaInfo.fileName,
                      format: metaInfo.fileName.toLowerCase().endsWith(".json") ? "json" : "bin",
                      byteLength: assembled.bytes.byteLength,
                      status: "ok"
                    }
                  ]
                },
                assembled.bytes
              );
              safeDlPost({
                type: "STORE_ARTIFACT_DONE",
                uploadId,
                artifactId: saved.artifactId,
                byteLength: saved.byteLength
              });
            }
          } catch (err) {
            pendingStoreMeta.delete(uploadId);
            storeAssembler.delete(uploadId);
            safeDlPost({
              type: "STORE_ARTIFACT_ERROR",
              uploadId,
              message: err instanceof Error ? err.message : "写入草稿缓存失败"
            });
          }
          return;
        }

        if (pType !== "FETCH_ARTIFACT") return;
        const artifactId = String(msg.artifactId || "").trim();
        if (!artifactId) {
          safeDlPost({ type: "ARTIFACT_ERROR", code: "INVALID_ARTIFACT_ID", message: "缺少下载包 ID。" });
          return;
        }
        try {
          const found = await readDownloadArtifact(artifactId);
          if (!found) {
            safeDlPost({
              type: "ARTIFACT_ERROR",
              code: "ARTIFACT_EXPIRED",
              message: "该下载包的本地缓存已过期或被 LRU 清理，请直接回复我重新打包。"
            });
            return;
          }
          const frames = splitBytesToBase64Frames(found.bytes, UPLOAD_CONFIG.ipcFrameSizeBytes);
          if (
            !safeDlPost({
              type: "ARTIFACT_META",
              artifactId,
              fileName: found.meta.fileName,
              mimeType: found.meta.mimeType,
              totalBytes: found.bytes.byteLength,
              totalFrames: frames.length
            })
          ) {
            return;
          }
          for (const frame of frames) {
            if (dlDisconnected) return;
            const ok = safeDlPost({
              type: "ARTIFACT_FRAME",
              artifactId,
              frameIndex: frame.frameIndex,
              totalFrames: frame.totalFrames,
              totalBytes: frame.totalBytes,
              base64: frame.base64
            });
            if (!ok) return;
          }
          safeDlPost({ type: "ARTIFACT_DONE", artifactId });
        } catch (err) {
          safeDlPost({
            type: "ARTIFACT_ERROR",
            code: "ARTIFACT_READ_FAILED",
            message: err instanceof Error ? err.message : "读取缓存下载包失败"
          });
        }
      });
      return;
    }

    if (port.name !== "mat-agents-chat") {
      try {
        port.disconnect();
      } catch {
        // ignore
      }
      return;
    }

    const controller = new AbortController();
    let disconnected = false;
    let heartbeat: ReturnType<typeof setInterval> | null = null;

    const safePost = (packet: Record<string, unknown>) => {
      if (!disconnected) {
        try {
          port.postMessage(packet);
        } catch {
          disconnected = true;
        }
      }
    };

    port.onDisconnect.addListener(() => {
      disconnected = true;
      if (heartbeat) clearInterval(heartbeat);
      controller.abort("port-disconnected");
    });

    port.onMessage.addListener(async (msg: Record<string, unknown>) => {
      if (msg?.type === "ABORT") {
        controller.abort("user-aborted");
        return;
      }
      if (msg?.type !== "RUN_AGENT") return;

      heartbeat = setInterval(() => {
        safePost({ type: "HEARTBEAT", ts: Date.now() });
      }, 8_000);

      try {
        const intent = (msg.intent || "user_chat") as SupervisorIntent;
        const [provider, authStatus] = await Promise.all([
          getActiveProvider(),
          platformApi.getAuthStatus()
        ]);
        const accountKey = deriveAccountKeyFromAuth(authStatus);
        const sessionId = typeof msg.sessionId === "string" && msg.sessionId ? msg.sessionId : null;
        const existingSession = sessionId ? await getSessionById(accountKey, sessionId) : null;
        const storedWorkflow = existingSession?.workflow || createDefaultWorkflowSnapshot();

        const fileReport = (msg.fileReport as FileInspectionReport | null | undefined) ?? storedWorkflow.fileReport;
        const pageState = (msg.pageState as PageStateSnapshot | null) || null;
        const selectedCandidate =
          (msg.selectedCandidate as DatasetCandidate | null | undefined) ?? storedWorkflow.selectedCandidate;
        const sampleMode: "0" | "1" =
          msg.sampleMode === "1" || msg.sampleMode === "0"
            ? msg.sampleMode
            : storedWorkflow.selectedSampleMode;

        const rawHistoryEntries = Array.isArray(msg.history)
          ? (msg.history as Array<{ role: string; text: string }>)
          : [];
        const currentPromptText = typeof msg.prompt === "string" ? msg.prompt.trim() : "";
        const filteredHistory = rawHistoryEntries.filter(
          (h) => h && (h.role === "user" || h.role === "assistant") && h.text
        );
        // Strip the trailing user turn already appended to chatHistory before RUN_AGENT
        // so strict alternating-role models never see two consecutive HumanMessages.
        if (filteredHistory.length > 0 && filteredHistory[filteredHistory.length - 1].role === "user") {
          const lastText = filteredHistory[filteredHistory.length - 1].text.trim();
          if (
            !currentPromptText ||
            lastText === currentPromptText ||
            (currentPromptText.length >= 2 && lastText.endsWith(currentPromptText))
          ) {
            filteredHistory.pop();
          }
        }
        const lcMessages = filteredHistory
          .slice(-10)
          .map((h) => (h.role === "user" ? new HumanMessage(h.text) : new AIMessage(h.text)));

        const graph = buildUploadMultiAgentGraph({
          api: platformApi,
          provider,
          signal: controller.signal,
          onTrace: (entry) => safePost({ type: "TRACE", entry }),
          onEarlyCards: (cards) => safePost({ type: "CARDS_EARLY", cards }),
          onThinking: (delta) => safePost({ type: "THINKING", delta }),
          onToken: (delta) => safePost({ type: "TOKEN", delta }),
          onStreamReset: () => safePost({ type: "STREAM_RESET" })
        });

        const rawImages = Array.isArray(msg.images) ? (msg.images as ChatImageAttachment[]) : [];
        const userImages = rawImages
          .filter(
            (img) =>
              img &&
              typeof img === "object" &&
              isSafeImageDataUrl(img.dataUrl) &&
              img.dataUrl.length <= CHAT_IMAGE_CONFIG.maxDataUrlChars
          )
          .slice(0, CHAT_IMAGE_CONFIG.maxImagesPerMessage);

        const hasExplicitTemplateDraft = Object.prototype.hasOwnProperty.call(msg, "activeTemplateDraft");
        const incomingDraft = hasExplicitTemplateDraft
          ? ((msg.activeTemplateDraft as TemplateDesignDraftIR | null | undefined) ?? null)
          : ((storedWorkflow.activeTemplateDraft as TemplateDesignDraftIR | null | undefined) ?? null);
        const hasExplicitDatasetDraft = Object.prototype.hasOwnProperty.call(msg, "activeDatasetDraft");
        const incomingDatasetDraft = hasExplicitDatasetDraft
          ? ((msg.activeDatasetDraft as DatasetDesignDraftIR | null | undefined) ?? null)
          : ((storedWorkflow.activeDatasetDraft as DatasetDesignDraftIR | null | undefined) ?? null);

        const result = await graph.invoke({
          messages: lcMessages,
          intent,
          userPrompt: typeof msg.prompt === "string" ? msg.prompt : "",
          userImages,
          fileReport,
          pageState,
          authStatus,
          selectedCandidate,
          sampleMode,
          uploadTask: (msg.uploadTask as UploadTaskSnapshot | null | undefined) ?? null,
          transformSource: (msg.transformSource as TransformSourcePayload | null | undefined) ?? null,
          activeTemplateDraft: incomingDraft,
          activeDatasetDraft: incomingDatasetDraft,
          stage: storedWorkflow.stage
        });

        if (controller.signal.aborted) {
          safePost({ type: "ERROR", code: "AGENT_ABORTED", message: "已取消本次多 Agent 执行。" });
          return;
        }
        const resolvedTemplateDraft =
          result.activeTemplateDraft !== undefined ? result.activeTemplateDraft : incomingDraft;
        const resolvedDatasetDraft =
          result.activeDatasetDraft !== undefined ? result.activeDatasetDraft : incomingDatasetDraft;
        const nextWorkflow: SessionWorkflowSnapshot = {
          stage: result.stage,
          fileReport: result.fileReport ?? fileReport,
          selectedCandidate: selectedCandidate ?? null,
          selectedSampleMode: sampleMode,
          activeTemplateDraft: resolvedTemplateDraft ?? null,
          activeDatasetDraft: resolvedDatasetDraft ?? null
        };
        if (sessionId) {
          await upsertSession(accountKey, {
            sessionId,
            workflow: nextWorkflow,
            setAsActive: false
          });
        }

        safePost({
          type: "DONE",
          agentName: result.activeAgent,
          stage: result.stage,
          workflow: nextWorkflow,
          text: result.finalReply,
          thinking: result.thinking,
          thinkingDurationMs: result.thinkingDurationMs,
          cards: result.cards,
          trace: result.trace,
          candidates: result.candidates
        });
      } catch (error) {
        const code = (error as { code?: string })?.code || "AGENT_RUN_ERROR";
        const message =
          controller.signal.aborted
            ? "已取消本次多 Agent 执行。"
            : error instanceof Error
              ? error.message
              : "多 Agent 执行失败，请检查模型配置与网络连接。";
        safePost({ type: "ERROR", code, message });
      } finally {
        if (heartbeat) {
          clearInterval(heartbeat);
          heartbeat = null;
        }
      }
    });
  });
}

if (typeof chrome !== "undefined" && chrome.action?.onClicked) {
  chrome.action.onClicked.addListener(async (tab) => {
    const isPlatformTab = Boolean(
      tab?.id && tab.url && tab.url.startsWith(`${TARGET_ORIGIN}${TARGET_PATH}`)
    );
    if (isPlatformTab && tab.id) {
      try {
        await chrome.tabs.sendMessage(tab.id, { type: "TOGGLE_ASSISTANT" });
        return;
      } catch {
        // Fallback to options page if content script not ready
      }
    }
    chrome.runtime.openOptionsPage();
  });
}

void ensureTrustedStorage();
