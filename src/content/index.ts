import { createPrefixedId } from "../shared/id.js";
import { formatTracePreviewLine } from "../shared/trace-format.js";
import {
  CHAT_IMAGE_CONFIG,
  isSafeImageDataUrl,
  normalizeStreamSpeedMode,
  resolveUploadSampleMode,
  selectNextBatchQueueIndex,
  TARGET_ORIGIN,
  TARGET_PATH,
  TRANSFORM_CONFIG,
  UPLOAD_CONFIG,
  UPLOAD_PHASE_LABELS,
  UPLOAD_TERMINAL_PHASES,
  type AgentActionCard,
  type AuthStatusResult,
  type BatchMatchItemResult,
  type BatchUploadQueueItem,
  type BatchUploadQueueSnapshot,
  type ChatImageAttachment,
  type ChatMessageEntry,
  type ChatMessageReplayMeta,
  type ChatSessionRecord,
  type ChatSessionSummary,
  type DatasetCandidate,
  type DatasetExportCardData,
  type DatasetExportPartItem,
  type DatasetNextStepCardData,
  type DownloadArtifactMeta,
  type DraftRecoveryAction,
  type DraftRecoveryCardData,
  type FileInspectionReport,
  type PageStateSnapshot,
  type PlatformActionCardData,
  type PlatformNavCandidate,
  type ProviderPublicView,
  type ReasoningEffortLevel,
  type SessionWorkflowSnapshot,
  type StreamSpeedMode,
  type TemplateNextStepCardData,
  type TransformSourcePayload,
  type UploadTaskSnapshot,
  type UserClarificationAnswerRecord,
  type UserClarificationCardData,
  type ValidationIssue,
  type WorkflowStage
} from "../shared/constants.js";
import { formatClarificationAnswersForChat } from "../shared/clarification.js";
import {
  buildContextualQuickChips,
  formatPageContextBadgeText,
  hasCapturedPageEntity
} from "../shared/agent-control.js";
import {
  base64ToUint8Array,
  ChunkFrameAssembler,
  splitBytesToBase64Frames,
  uint8ArrayToBase64
} from "../shared/chunk-ipc.js";
import { computeUploadIdentifier } from "../shared/md5.js";
import {
  resolveModelReasoningCapability,
  type ModelReasoningCapability
} from "../shared/model-capabilities.js";
import {
  buildBatchJsonEnvelope,
  buildTemplateSkeleton,
  flatBlocksToBatchContent,
  mapTabularRowsToRecords,
  schemaIssuesToValidationIssues,
  validateRecordsAgainstTemplate
} from "../shared/template-schema.js";
import { localFileStore } from "./file-store.js";
import {
  clearStreamingMarkdownCache,
  renderSafeMarkdown,
  renderStreamingMarkdown
} from "./markdown.js";
import {
  canRegenerateAssistantEntry,
  findLegacyUserPromptForEntry,
  getCopyableAnswerText,
  isReplayableAgentIntent,
  isSidebarCopyShortcut,
  planRegenerationSlice
} from "../shared/message-actions.js";
import { AdaptiveStreamSmoother } from "../shared/stream-smoother.js";
import {
  buildDraftRecoverySignature,
  buildEditorDesignPromptFromMeta,
  countTemplateDesignIRFields,
  resolveEditorStepStage,
  summarizeTemplateAutoSaveRecord
} from "../shared/draft-recovery.js";
import {
  advanceTemplateStep1ToEditor,
  closeTemplateSuccessDialogIfOpen,
  consumeAssistantReopenAfterNav,
  consumePendingTemplateFlow,
  detectVisibleDraftRecoveryDialog,
  detectVisibleTemplateSuccessDialog,
  executeLiveCanvasEditBatch,
  fillDatasetCreateFormVisually,
  fillPageDatasetInPlace,
  hasEditorSaveDraftButton,
  hasUniqueTargetDomFingerprint,
  injectTemplateJsonIntoEditor,
  navigateInPlatform,
  readCurrentEditorDraftId,
  readDatasetCreatePageContext,
  readPageStateSnapshot,
  readTemplateEditorContext,
  readTemplateFlowBasicMeta,
  readTemplateRuleConfigContext,
  readTemplateStep1FormMeta,
  runTemplateDesignApplyFlow,
  setPageSampleMode,
  switchPageUploadMode,
  triggerDraftRecoveryDialogAction,
  triggerTemplateEditorAction,
  triggerTemplateRuleAction,
  waitForTemplateEditorSettled,
  type DetectedDraftRecoveryDialog
} from "./page-driver.js";
import { beginVisualAutomationTask, showVisualHudNotice } from "./page-visualizer.js";
import type { CanvasEditBatchCardData } from "../shared/canvas-ops.js";
import {
  buildDatasetCreateRoute,
  resolveActionResultRoute,
  resolveTemplateResultRoute,
  shouldAllowAutoVisualNav,
  VISUAL_NAV_ARRIVAL_SETTLE_MS,
  VISUAL_NAV_READY_TIMEOUT_MS,
  VISUAL_NAV_SETTLE_DELAY_MS
} from "../shared/visual-automation.js";
import {
  buildDatasetCompletedPaths,
  buildDatasetDesignPromptFromTemplate,
  DATASET_VISIBILITY_META,
  isExplicitDatasetDesignPrompt,
  normalizeDatasetDraftIR,
  type DatasetDesignDraftIR
} from "../shared/dataset-builder.js";
import {
  buildTemplateCompletedPaths,
  isExplicitTemplateDesignPrompt,
  type TemplateDesignDraftIR
} from "../shared/template-builder.js";
import { normalizeSubRoutePath, VERIFIED_PLATFORM_ROUTES } from "../shared/platform-routes.js";
import {
  populateBatchUploadProgressCard,
  populateUploadProgressCard,
  refreshNavCardCurrentBadges,
  refreshUploadCardElapsedTimers,
  renderActionCard,
  type CardCallbacks
} from "./ui/cards.js";
import { createInlineConfirmDock } from "./ui/confirm-dock.js";
import { brandLogoMarkup, createBrandLogo, createIcon, svgMarkup } from "./ui/icons.js";
import { mountModelConfigForm } from "./ui/model-modal.js";
import { SIDEBAR_STYLES } from "./ui/styles.js";

const ROOT_ID = "materials-agents-tool-root";

function isTargetPlatformRoute(): boolean {
  const path = window.location.pathname;
  return (
    window.location.origin === TARGET_ORIGIN &&
    (path === TARGET_PATH || path.startsWith(`${TARGET_PATH}/`))
  );
}

async function sendBg<T = Record<string, unknown>>(payload: Record<string, unknown>): Promise<T> {
  return chrome.runtime.sendMessage(payload) as Promise<T>;
}

function copyViaExecCommand(text: string, mountRoot: ShadowRoot | HTMLElement | null): boolean {
  if (!mountRoot) return false;
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.style.cssText =
    "position:fixed;top:0;left:0;width:2px;height:2px;padding:0;margin:0;border:0;" +
    "outline:none;background:transparent;font-size:16px;opacity:0.001;" +
    "user-select:text;-webkit-user-select:text;white-space:pre;pointer-events:auto;";
  const prevActive = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const sel = document.getSelection();
  const savedRanges: Range[] = [];
  if (sel) {
    for (let i = 0; i < sel.rangeCount; i++) {
      savedRanges.push(sel.getRangeAt(i).cloneRange());
    }
  }

  let intercepted = false;
  const onCopy = (event: ClipboardEvent) => {
    if (event.clipboardData) {
      event.clipboardData.setData("text/plain", text);
      event.preventDefault();
      event.stopImmediatePropagation();
      intercepted = true;
    }
  };

  window.addEventListener("copy", onCopy, { capture: true });
  mountRoot.appendChild(ta);
  let ok = false;
  try {
    ta.focus({ preventScroll: true });
    ta.select();
    ta.setSelectionRange(0, text.length);
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  } finally {
    window.removeEventListener("copy", onCopy, { capture: true });
    ta.remove();
    if (sel) {
      sel.removeAllRanges();
      for (const r of savedRanges) {
        try {
          sel.addRange(r);
        } catch {
          // ignore stale range
        }
      }
    }
    prevActive?.focus({ preventScroll: true });
  }
  return Boolean(ok && intercepted);
}

async function copyTextToClipboard(text: string, shadowRoot?: ShadowRoot | null): Promise<boolean> {
  if (!text) return false;

  // 1. Direct Async Clipboard API when running in a secure context (HTTPS / localhost)
  if (window.isSecureContext && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to offscreen / execCommand below
    }
  }

  // 2. Official MV3 offscreen document copy on chrome-extension:// origin (immune to http:// & host page scripts)
  try {
    const res = await sendBg<{ ok?: boolean }>({ type: "COPY_TO_CLIPBOARD", text });
    if (res?.ok) return true;
  } catch {
    // Fall through to in-page execCommand fallbacks
  }

  // 3. In-page fallback inside isolated Shadow DOM first, then documentElement (with capture-phase copy payload)
  if (copyViaExecCommand(text, shadowRoot ?? null)) return true;
  return copyViaExecCommand(text, document.documentElement);
}

interface MultiAgentTurnParams {
  intent:
    | "analyze_file"
    | "dataset_filled"
    | "batch_switched"
    | "diagnose_upload"
    | "transform_data"
    | "template_tools"
    | "design_template"
    | "design_dataset"
    | "manage_assets"
    | "user_chat";
  prompt?: string;
  images?: ChatImageAttachment[];
  fileReport?: FileInspectionReport | null;
  candidate?: DatasetCandidate | null;
  sampleMode?: "0" | "1";
  uploadTask?: UploadTaskSnapshot | null;
  transformSource?: TransformSourcePayload | null;
  fullTransformSource?: TransformSourcePayload | null;
  activeTemplateDraft?: TemplateDesignDraftIR | null;
  activeDatasetDraft?: DatasetDesignDraftIR | null;
}

function formatShortModelName(modelId: string): string {
  const raw = String(modelId || "").trim();
  if (!raw) return "选择模型";
  const idx = raw.lastIndexOf("/");
  const short = idx >= 0 && idx < raw.length - 1 ? raw.slice(idx + 1) : raw;
  return short || raw;
}

function formatEffortDisplay(value: ReasoningEffortLevel, forSubmenu = false): string {
  switch (value) {
    case "default":
      return forSubmenu ? "默认" : "";
    case "none":
      return "Off";
    case "minimal":
      return "Minimal";
    case "low":
      return "Low";
    case "medium":
      return "Medium";
    case "high":
      return "High";
    case "xhigh":
      return "Extra High";
    case "max":
      return "Max";
    default:
      return String(value);
  }
}

function getVendorIconClass(modelId: string): string {
  const lower = String(modelId || "").toLowerCase();
  if (lower.includes("deepseek")) return "deepseek";
  if (lower.includes("claude")) return "claude";
  if (lower.includes("gemini")) return "gemini";
  if (/(?:^|\/)(?:gpt|o[1-9]|codex)/.test(lower)) return "openai";
  if (lower.includes("qwen") || lower.includes("qwq")) return "qwen";
  if (lower.includes("kimi")) return "kimi";
  if (lower.includes("glm")) return "glm";
  return "";
}

let unmountActiveAssistant: (() => void) | null = null;

function mountAssistant(): void {
  if (!isTargetPlatformRoute()) return;
  if (document.getElementById(ROOT_ID)) return;
  const mountAbort = new AbortController();

  const host = document.createElement("div");
  host.id = ROOT_ID;
  host.classList.add("mode-floating", "is-collapsed");

  const shadow = host.attachShadow({ mode: "open" });
  const styleEl = document.createElement("style");
  styleEl.textContent = SIDEBAR_STYLES;
  shadow.appendChild(styleEl);

  const wrapper = document.createElement("div");
  wrapper.innerHTML = `
    <div class="split-resizer" id="split-resizer" title="拖动调节分屏宽度"></div>
    <section class="shell" aria-label="材料数据多 Agent 上传助手">
      <header class="header" id="drag-header">
        <div class="brand">
          <div class="brand-logo">${brandLogoMarkup(30)}</div>
          <div class="brand-meta">
            <h2 class="brand-title">材料数据助手</h2>
            <div class="brand-sub">
              <span class="dot" id="status-dot"></span>
              <span id="status-text">正在初始化…</span>
            </div>
          </div>
        </div>
        <div class="header-actions">
          <button type="button" class="icon-btn" id="clear-btn" title="开启新对话（保留当前会话到历史）">${svgMarkup("square-pen", 15)}</button>
          <button type="button" class="icon-btn" id="history-btn" title="历史会话管理" aria-haspopup="dialog" aria-expanded="false">${svgMarkup("history", 15)}</button>
          <button type="button" class="icon-btn" id="mode-toggle-btn" title="切换分屏 / 悬浮模式">${svgMarkup("panel-right", 15)}</button>
          <button type="button" class="icon-btn" id="theme-toggle-btn" title="切换浅色 / 深色主题">${svgMarkup("moon", 15)}</button>
          <button type="button" class="icon-btn" id="settings-btn" title="模型与思考等级配置">${svgMarkup("sliders", 15)}</button>
          <button type="button" class="icon-btn" id="collapse-btn" title="收起助手">${svgMarkup("x", 16)}</button>
        </div>
      </header>

      <section class="history-panel" id="history-panel" role="dialog" aria-label="历史会话列表" hidden>
        <div class="history-head">
          <div class="history-search-wrap">
            <span class="history-search-ico">${svgMarkup("search", 13)}</span>
            <input type="text" class="history-search" id="history-search" placeholder="搜索历史会话或文件名…" />
          </div>
          <button type="button" class="history-new-btn" id="history-new-btn">${svgMarkup("plus", 13)}<span>新建</span></button>
        </div>
        <div class="history-list" id="history-list"></div>
        <div class="history-foot">
          <span id="history-account-hint">按当前登录账号持久化保存</span>
          <span id="history-count-hint">0 / 50</span>
        </div>
      </section>

      <div class="drop-overlay" id="drop-overlay" hidden>
        <div class="drop-overlay-box">
          <div class="drop-overlay-ico">${svgMarkup("upload-cloud", 22)}</div>
          <div class="drop-overlay-title">释放以添加数据文件</div>
          <div class="drop-overlay-sub">支持 ZIP / JSON / Excel / CSV / RAR<br/>毫秒级切片预检，不占整包内存</div>
        </div>
      </div>

      <main class="messages" id="messages" role="log" aria-live="polite">
        <section class="welcome-hero" id="welcome-hero">
          <div class="welcome-emblem">${brandLogoMarkup(52)}</div>
          <h3 class="welcome-title" id="welcome-title">材料数据多 Agent 助手</h3>
          <p class="welcome-sub">选入或拖入数据文件并点击发送，即可完成附件预检、数据集匹配与原页分片上传（<strong>未配置模型也可直接上传</strong>）。</p>
          <div class="onboarding-card" id="onboarding-card" hidden>
            <div class="onboarding-head">
              <span class="onboarding-title">${svgMarkup("sparkles", 14)}<span>快速上手（支持零模型直接上传）</span></span>
              <button type="button" class="onboarding-dismiss" id="onboarding-dismiss">不再提示</button>
            </div>
            <ol class="onboarding-steps">
              <li>直接拖入 ZIP / JSON / Excel / CSV，即可自动预检、匹配数据集并分片上传</li>
              <li>（可选）点击「配置模型」填写 API Key 或导入脱敏配置，解锁 AI 字段映射、报错诊断与问答</li>
              <li>点击「先看数据集与模板」随时查看当前账号可写数据集并一键下载官方模板</li>
            </ol>
            <div class="onboarding-actions">
              <button type="button" class="btn primary" id="onboarding-config-btn">${svgMarkup("sliders", 13)}<span>配置模型 / 导入配置</span></button>
              <button type="button" class="btn" id="onboarding-demo-btn">${svgMarkup("download", 13)}<span>先看数据集与模板</span></button>
            </div>
          </div>
          <div class="quick-cards">
            <button type="button" class="quick-card" id="qa-upload">
              <span class="quick-card-ico">${svgMarkup("upload-cloud", 16)}</span>
              <span class="quick-card-body">
                <span class="quick-card-title">导入数据压缩包或表格</span>
                <span class="quick-card-desc">选择或拖入 ZIP / JSON / Excel / CSV，秒级校验附件完整性</span>
              </span>
              <span class="quick-card-arrow">${svgMarkup("chevron-right", 15)}</span>
            </button>
            <button type="button" class="quick-card" id="qa-transform">
              <span class="quick-card-ico">${svgMarkup("wand", 16)}</span>
              <span class="quick-card-body">
                <span class="quick-card-title">下载官方模板 / 数据转换与暂存</span>
                <span class="quick-card-desc">获取 .xlsx/.json 模板、表格转草稿或写入官网在线暂存</span>
              </span>
              <span class="quick-card-arrow">${svgMarkup("chevron-right", 15)}</span>
            </button>
            <button type="button" class="quick-card" id="qa-datasets">
              <span class="quick-card-ico">${svgMarkup("database", 16)}</span>
              <span class="quick-card-body">
                <span class="quick-card-title">查看当前账号可上传数据集</span>
                <span class="quick-card-desc">查询已授权的数据集分类、绑定模板与当前数据量</span>
              </span>
              <span class="quick-card-arrow">${svgMarkup("chevron-right", 15)}</span>
            </button>
            <button type="button" class="quick-card" id="qa-templates">
              <span class="quick-card-ico">${svgMarkup("layout-template", 16)}</span>
              <span class="quick-card-body">
                <span class="quick-card-title">检索全站公开模板库</span>
                <span class="quick-card-desc">按材料领域查找标准数据模板字段与必填结构</span>
              </span>
              <span class="quick-card-arrow">${svgMarkup("chevron-right", 15)}</span>
            </button>
          </div>
        </section>
      </main>

      <div class="popover-menu" id="model-popover" role="listbox" aria-label="选择对话模型" hidden></div>
      <div class="effort-submenu" id="effort-submenu" role="listbox" aria-label="选择思考深度" hidden></div>
      <div class="ask-dock" id="ask-dock" role="dialog" aria-modal="false" aria-label="操作确认" hidden></div>
      <div class="context-chip-bar" id="context-chip-bar" hidden></div>

      <form class="composer" id="chat-form">
        <div class="composer-card">
          <div class="attachment-strip" id="attachment-strip" hidden></div>
          <textarea id="chat-input" class="composer-input" rows="1" placeholder="输入问题、Ctrl+V 粘贴截图，或点 ＋ / 拖入文件后按发送…"></textarea>
          <div class="composer-toolbar">
            <div class="composer-tools-left">
              <button type="button" class="attach-btn" id="attach-btn" title="添加数据文件（支持多选，单批 ≤ 20 个 / 20 GB）" aria-label="添加数据文件">${svgMarkup("plus", 16)}</button>
              <input type="file" id="hidden-file-input" accept=".zip,.json,.xlsx,.xls,.csv,.rar" multiple hidden />
              <input type="file" id="relink-file-input" accept=".zip,.json,.xlsx,.xls,.csv,.rar" hidden />
              <input type="file" id="form-attachment-input" hidden />

              <button type="button" class="composer-config-pill" id="composer-config-pill" hidden>
                ${svgMarkup("sliders", 13)}
                <span>配置模型</span>
              </button>

              <button type="button" class="picker-trigger" id="model-picker-btn" aria-haspopup="listbox" aria-expanded="false" title="切换模型与思考深度" hidden>
                <span class="picker-ico" id="model-picker-ico">${svgMarkup("sparkles", 13, "svg-ico vendor-ico")}</span>
                <span class="picker-trigger-name" id="model-picker-name">选择模型</span>
                <span class="picker-trigger-effort" id="model-picker-effort"></span>
                <span class="picker-chev">${svgMarkup("chevron-down", 12)}</span>
              </button>
            </div>
            <div class="composer-tools-right">
              <button type="submit" class="send-circle" id="send-btn" title="发送（Enter）" aria-label="发送" disabled>${svgMarkup("arrow-up", 15)}</button>
            </div>
          </div>
        </div>
      </form>

      <div class="modal-backdrop" id="model-modal-backdrop" hidden>
        <div class="modal" role="dialog" aria-modal="true" aria-label="模型供应商配置">
          <div class="modal-head">
            <h3 class="modal-title">${svgMarkup("sliders", 15)}<span>模型配置（OpenAI 兼容）</span></h3>
            <button type="button" class="icon-btn" id="modal-close-btn" aria-label="关闭">${svgMarkup("x", 16)}</button>
          </div>
          <div class="modal-body" id="model-modal-body"></div>
        </div>
      </div>

      <div class="img-lightbox" id="img-lightbox" role="dialog" aria-modal="true" aria-label="图片预览" hidden>
        <div class="img-lightbox-inner">
          <button type="button" class="img-lightbox-close" id="img-lightbox-close" aria-label="关闭预览">${svgMarkup("x", 16)}</button>
          <img class="img-lightbox-img" id="img-lightbox-img" alt="粘贴图片预览" />
          <div class="img-lightbox-caption" id="img-lightbox-caption"></div>
        </div>
      </div>
    </section>

    <button type="button" class="launcher" id="launcher-btn" aria-label="打开材料数据多 Agent 助手">
      <span class="launcher-emblem">${brandLogoMarkup(28)}</span>
      <span>数据上传助手</span>
      <span class="launcher-dot"></span>
    </button>
  `;
  while (wrapper.firstChild) shadow.appendChild(wrapper.firstChild);
  document.documentElement.appendChild(host);

  // Elements
  const shellEl = shadow.querySelector(".shell") as HTMLElement;
  shellEl.tabIndex = -1;
  const confirmDock = createInlineConfirmDock(shadow.getElementById("ask-dock") as HTMLElement);
  const statusDot = shadow.getElementById("status-dot")!;
  const statusText = shadow.getElementById("status-text")!;
  const modeToggleBtn = shadow.getElementById("mode-toggle-btn") as HTMLButtonElement;
  const themeToggleBtn = shadow.getElementById("theme-toggle-btn") as HTMLButtonElement;
  const settingsBtn = shadow.getElementById("settings-btn") as HTMLButtonElement;
  const clearBtn = shadow.getElementById("clear-btn") as HTMLButtonElement;
  const historyBtn = shadow.getElementById("history-btn") as HTMLButtonElement;
  const historyPanel = shadow.getElementById("history-panel")!;
  const historySearch = shadow.getElementById("history-search") as HTMLInputElement;
  const historyNewBtn = shadow.getElementById("history-new-btn") as HTMLButtonElement;
  const historyListEl = shadow.getElementById("history-list")!;
  const historyAccountHint = shadow.getElementById("history-account-hint")!;
  const historyCountHint = shadow.getElementById("history-count-hint")!;
  const collapseBtn = shadow.getElementById("collapse-btn") as HTMLButtonElement;
        const shadowCopyTarget = shadow as ShadowRoot & { getSelection?: () => Selection | null };
        const isInsideSidebarHost = (ev: Event): boolean => {
          if (typeof ev.composedPath === "function" && ev.composedPath().includes(host)) {
            return true;
          }
          if (ev.target instanceof Node && (ev.target === host || host.contains(ev.target))) {
            return true;
          }
          const sel = shadowCopyTarget.getSelection?.();
          return Boolean(
            sel &&
              !sel.isCollapsed &&
              sel.anchorNode &&
              shadow.contains(sel.anchorNode)
          );
        };
        // Keep clipboard & contextmenu events strictly inside our own Shadow DOM host so host-page
        // document-level copy guards do not break copying user messages or editing the composer input,
        // while leaving the host platform page itself completely unchanged.
        for (const evtName of ["copy", "cut", "contextmenu"] as const) {
          host.addEventListener(evtName, (ev) => {
            ev.stopPropagation();
          });
        }
        window.addEventListener(
          "keydown",
          (ev) => {
            if (!isSidebarCopyShortcut(ev)) return;
            if (!isInsideSidebarHost(ev)) return;
            ev.stopPropagation();
          },
          { capture: true, signal: mountAbort.signal }
        );

        const launcherBtn = shadow.getElementById("launcher-btn") as HTMLButtonElement;
  const dragHeader = shadow.getElementById("drag-header")!;
  const splitResizer = shadow.getElementById("split-resizer")!;
  const dropOverlay = shadow.getElementById("drop-overlay")!;
  const messagesEl = shadow.getElementById("messages")!;
  const welcomeHero = shadow.getElementById("welcome-hero")!;
  const welcomeTitle = shadow.getElementById("welcome-title")!;
  const qaUploadBtn = shadow.getElementById("qa-upload") as HTMLButtonElement;
  const qaTransformBtn = shadow.getElementById("qa-transform") as HTMLButtonElement;
  const qaDatasetsBtn = shadow.getElementById("qa-datasets") as HTMLButtonElement;
  const qaTemplatesBtn = shadow.getElementById("qa-templates") as HTMLButtonElement;
  const onboardingCard = shadow.getElementById("onboarding-card") as HTMLElement;
  const onboardingDismissBtn = shadow.getElementById("onboarding-dismiss") as HTMLButtonElement;
  const onboardingConfigBtn = shadow.getElementById("onboarding-config-btn") as HTMLButtonElement;
  const onboardingDemoBtn = shadow.getElementById("onboarding-demo-btn") as HTMLButtonElement;
  const formAttachmentInput = shadow.getElementById("form-attachment-input") as HTMLInputElement;
  const attachmentStrip = shadow.getElementById("attachment-strip")!;
  const attachBtn = shadow.getElementById("attach-btn") as HTMLButtonElement;
  const composerConfigPill = shadow.getElementById("composer-config-pill") as HTMLButtonElement;
  const modelPickerBtn = shadow.getElementById("model-picker-btn") as HTMLButtonElement;
  const modelPickerIco = shadow.getElementById("model-picker-ico")!;
  const modelPickerName = shadow.getElementById("model-picker-name")!;
  const modelPickerEffort = shadow.getElementById("model-picker-effort")!;
  const modelPopover = shadow.getElementById("model-popover")!;
  const effortSubmenu = shadow.getElementById("effort-submenu")!;
  const contextChipBar = shadow.getElementById("context-chip-bar")!;
  const fileInput = shadow.getElementById("hidden-file-input") as HTMLInputElement;
  const relinkFileInput = shadow.getElementById("relink-file-input") as HTMLInputElement;
  const chatForm = shadow.getElementById("chat-form") as HTMLFormElement;
  const chatInput = shadow.getElementById("chat-input") as HTMLTextAreaElement;
  const sendBtn = shadow.getElementById("send-btn") as HTMLButtonElement;
  const modalBackdrop = shadow.getElementById("model-modal-backdrop")!;
  const modalBody = shadow.getElementById("model-modal-body")!;
  const modalCloseBtn = shadow.getElementById("modal-close-btn") as HTMLButtonElement;
  const imgLightbox = shadow.getElementById("img-lightbox")!;
  const imgLightboxImg = shadow.getElementById("img-lightbox-img") as HTMLImageElement;
  const imgLightboxCaption = shadow.getElementById("img-lightbox-caption")!;
  const imgLightboxClose = shadow.getElementById("img-lightbox-close") as HTMLButtonElement;

  // Live UI State
  let displayMode: "floating" | "split" = "floating";
  let themeMode: "light" | "dark" = "light";
  let streamSpeed: StreamSpeedMode = "standard";
  let ignoredContextUrl = "";
  let quickChipsExpanded = false;
  let lastContextUrlSeen = "";
  let lastQuickChipRenderKey = "";
  let splitWidth = 440;
  let collapsed = !consumeAssistantReopenAfterNav();
  if (!collapsed) {
    host.classList.remove("is-collapsed");
  }
  let busy = false;
  let inspectingFile = false;
  let transformInFlight = false;
  let pastingImages = false;
  let activePort: chrome.runtime.Port | null = null;
  let commitActiveStreamBeforeAction: (() => void) | null = null;
  let finalizeActiveDrainNow: (() => void) | null = null;
  let cancelActiveDrainOnly: (() => void) | null = null;
  let activeStreamSpeedSetter: ((mode: StreamSpeedMode) => void) | null = null;
  let activeTurnToken = 0;
  let sessionSwitchSeq = 0;
  const turnReplayStore = new Map<string, MultiAgentTurnParams>();
  const MAX_REPLAY_STORE_ENTRIES = 40;
  const rememberTurnReplay = (messageId: string, replayParams: MultiAgentTurnParams) => {
    turnReplayStore.delete(messageId);
    turnReplayStore.set(messageId, replayParams);
    while (turnReplayStore.size > MAX_REPLAY_STORE_ENTRIES) {
      const oldest = turnReplayStore.keys().next().value;
      if (oldest === undefined) break;
      turnReplayStore.delete(oldest);
    }
  };
  let uploadPort: chrome.runtime.Port | null = null;
  let pendingRelinkAction: ((file: File) => void) | null = null;
  let pendingRelinkCancel: (() => void) | null = null;
  const lastSavedUploadSig = new Map<string, string>();
  const activeUploadStarts = new Set<string>();
  const liveUploadSnapshots = new Map<string, UploadTaskSnapshot>();
  const liveBatchQueues = new Map<string, BatchUploadQueueSnapshot>();
  const taskIdToBatchRef = new Map<string, { batchId: string; queueItemId: string }>();
  const autoReconnectCounts = new Map<string, number>();
  const reconnectTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const pendingReattachSeeds = new Map<string, UploadTaskSnapshot>();
  let uploadLiveTimerId: ReturnType<typeof setInterval> | null = null;
  let providers: ProviderPublicView[] = [];
  let activeProviderId: string | null = null;
  let onboardingDismissed = false;
  let pendingFormAttachmentAction: ((file: File) => void) | null = null;
  let authState: AuthStatusResult | null = null;
  let currentFileReport: FileInspectionReport | null = null;
  let pendingAttachments: FileInspectionReport[] = [];
  let pendingImages: ChatImageAttachment[] = [];
  let pendingAttachmentForSend = false;
  let selectedCandidate: DatasetCandidate | null = null;
  let selectedSampleMode: "0" | "1" = "0";
  let activeTemplateDraft: TemplateDesignDraftIR | null = null;
  let activeDatasetDraft: DatasetDesignDraftIR | null = null;
  let lastAutoDatasetGuideKey = "";
  let datasetGuideCheckKey = "";
  let lastAutoEditorCardKey = "";
  let editorAutoCheckKey = "";
  let lastAutoRuleCardKey = "";
  let lastAutoCompletedKey = "";
  let lastAuthRefreshAt = 0;
  let authRefreshInFlight = false;
  let activeRecoveryDialogEl: HTMLElement | null = null;
  let emittedRecoverySig = "";
  let recoveryFetchInFlightSig = "";
  let handlingRecoveryAction = false;
  let templateApplyInFlight = false;
  const pendingConflictDraftMap = new Map<
    string,
    { ir: TemplateDesignDraftIR; statusEl?: HTMLElement; buttonEl?: HTMLButtonElement }
  >();
  const recoveryStorageCache = new Map<
    string,
    { template: Record<string, unknown> | null; fragment: Record<string, unknown> | null }
  >();
  let currentStage: WorkflowStage = "idle";
  let chatHistory: ChatMessageEntry[] = [];
  let activeSessionId: string | null = null;
  let sessionSummaries: ChatSessionSummary[] = [];
  let historyOpen = false;
  let renamingSessionId: string | null = null;
  let modelMenuOpen = false;
  let submenuTarget: { prov: ProviderPublicView; modelId: string; rowEl: HTMLElement } | null = null;
  let submenuCloseTimer: ReturnType<typeof setTimeout> | null = null;
  const capabilityCache = new Map<string, ModelReasoningCapability>();

  function applyTheme(): void {
    host.classList.toggle("theme-dark", themeMode === "dark");
    themeToggleBtn.replaceChildren(createIcon(themeMode === "dark" ? "sun" : "moon", 15));
    themeToggleBtn.title = themeMode === "dark" ? "切换为浅色主题" : "切换为深色主题";
  }

  function applyLayout(): void {
    host.classList.toggle("mode-split", displayMode === "split");
    host.classList.toggle("mode-floating", displayMode === "floating");
    host.classList.toggle("is-collapsed", collapsed);
    host.style.setProperty("--split-width", `${splitWidth}px`);

    modeToggleBtn.replaceChildren(createIcon(displayMode === "split" ? "pip" : "panel-right", 15));
    modeToggleBtn.title =
      displayMode === "split" ? "切换为悬浮窗口模式" : "切换为右侧分屏模式（不遮挡上传页）";

    if (displayMode === "split" && !collapsed) {
      document.documentElement.style.transition = "margin-right 0.18s ease";
      document.documentElement.style.marginRight = `${splitWidth}px`;
    } else {
      document.documentElement.style.marginRight = "";
    }
  }

  function syncWelcomeVisibility(): void {
    const hasMessages = chatHistory.length > 0 || Boolean(messagesEl.querySelector(".msg"));
    welcomeHero.hidden = hasMessages;
    if (!hasMessages) {
      const nick = authState?.authorized ? authState.user?.nickName || authState.user?.userName : "";
      welcomeTitle.textContent = nick ? `你好，${nick}` : "材料数据多 Agent 助手";
      const hasReadyKey = providers.some((p) => p.hasApiKey);
      onboardingCard.hidden = onboardingDismissed || hasReadyKey;
    }
    syncContextChipBar();
  }

  function clearSubmenuTimer(): void {
    if (submenuCloseTimer) {
      clearTimeout(submenuCloseTimer);
      submenuCloseTimer = null;
    }
  }

  function hideEffortSubmenu(): void {
    clearSubmenuTimer();
    if (submenuTarget) {
      submenuTarget.rowEl.classList.remove("submenu-open");
      submenuTarget = null;
    }
    effortSubmenu.hidden = true;
    if (modelMenuOpen) {
      positionModelPopover(false);
    }
  }

  function closeHistoryPanel(): void {
    historyOpen = false;
    renamingSessionId = null;
    historyPanel.hidden = true;
    historyBtn.classList.remove("is-active");
    historyBtn.setAttribute("aria-expanded", "false");
  }

  function closePopovers(): void {
    clearSubmenuTimer();
    modelMenuOpen = false;
    if (submenuTarget) {
      submenuTarget.rowEl.classList.remove("submenu-open");
      submenuTarget = null;
    }
    modelPopover.hidden = true;
    effortSubmenu.hidden = true;
    modelPickerBtn.setAttribute("aria-expanded", "false");
  }

  function readActivePageStateSnapshot(): PageStateSnapshot {
    const snap = readPageStateSnapshot();
    if (ignoredContextUrl && ignoredContextUrl !== snap.url) {
      ignoredContextUrl = "";
    }
    if (lastContextUrlSeen && lastContextUrlSeen !== snap.url) {
      quickChipsExpanded = false;
    }
    lastContextUrlSeen = snap.url;
    if (ignoredContextUrl && ignoredContextUrl === snap.url) {
      snap.contextIgnored = true;
    }
    return snap;
  }

  function syncContextChipBar(force = false): void {
    const snap = readActivePageStateSnapshot();
    const isEmptySession = chatHistory.length === 0 && !messagesEl.querySelector(".msg");
    const hasEntity = hasCapturedPageEntity(snap);
    const chips = buildContextualQuickChips(snap);
    const showChips = isEmptySession ? chips.length > 0 : hasEntity && quickChipsExpanded && chips.length > 0;
    const showToggle = !isEmptySession && hasEntity && chips.length > 0;
    const renderKey = [
      snap.routePath || "",
      snap.urlDatasetId || "",
      snap.urlDatasetName || "",
      snap.urlTemplateId || "",
      snap.urlRecordId || "",
      snap.contextIgnored ? "1" : "0",
      isEmptySession ? "empty" : "chat",
      showChips ? "open" : "fold",
      chips.map((c) => c.label).join("|")
    ].join("::");

    if (!force && renderKey === lastQuickChipRenderKey) return;
    lastQuickChipRenderKey = renderKey;

    contextChipBar.replaceChildren();
    if (!hasEntity && !showChips) {
      contextChipBar.hidden = true;
      return;
    }

    if (hasEntity) {
      const entityRow = document.createElement("div");
      entityRow.className = "ctx-entity-row";
      const pill = document.createElement("span");
      pill.className = `ctx-entity-pill ${showToggle ? "" : "is-full"}`.trim();
      pill.title = "助手已自动感知当前页面实体 ID，提问时无需手动复制 19 位 ID；点击右侧 × 可临时解绑";
      const txt = document.createElement("span");
      txt.className = "ctx-entity-text";
      txt.textContent = `当前页：${formatPageContextBadgeText(snap)}`;
      const detachBtn = document.createElement("button");
      detachBtn.type = "button";
      detachBtn.className = "ctx-entity-detach";
      detachBtn.title = "解绑当前页上下文，避免跨页串台";
      detachBtn.setAttribute("aria-label", "解绑当前页上下文");
      detachBtn.appendChild(createIcon("x", 11));
      detachBtn.addEventListener("click", () => {
        ignoredContextUrl = snap.url;
        quickChipsExpanded = false;
        syncContextChipBar(true);
      });
      pill.append(createIcon("compass", 11), txt, detachBtn);
      entityRow.appendChild(pill);

      if (showToggle) {
        const toggleBtn = document.createElement("button");
        toggleBtn.type = "button";
        toggleBtn.className = "ctx-quick-toggle";
        toggleBtn.setAttribute("aria-expanded", quickChipsExpanded ? "true" : "false");
        toggleBtn.title = quickChipsExpanded ? "收起当前页快捷指令" : "展开当前页快捷指令";
        toggleBtn.append(
          document.createTextNode(quickChipsExpanded ? "收起" : "快捷"),
          createIcon("chevron-down", 11)
        );
        toggleBtn.addEventListener("click", () => {
          quickChipsExpanded = !quickChipsExpanded;
          syncContextChipBar(true);
        });
        entityRow.appendChild(toggleBtn);
      }

      contextChipBar.appendChild(entityRow);
    }

    if (showChips) {
      const chipRow = document.createElement("div");
      chipRow.className = "ctx-chip-row";
      for (const chip of chips) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "ctx-chip-btn";
        btn.disabled = busy;
        btn.title = chip.sendImmediately ? `点击直接执行：${chip.prompt}` : `点击填入输入框：${chip.prompt}`;
        btn.textContent = chip.label;
        btn.addEventListener("click", () => {
          if (busy) return;
          closePopovers();
          quickChipsExpanded = false;
          if (chip.sendImmediately) {
            appendChatEntry({
              id: createPrefixedId("msg"),
              role: "user",
              text: chip.prompt,
              timestamp: Date.now()
            });
            runMultiAgentTurn({
              intent: "user_chat",
              prompt: chip.prompt
            });
          } else {
            syncContextChipBar(true);
            chatInput.value = chip.prompt;
            autoResizeTextarea();
            syncSendButtonState();
            chatInput.focus();
            chatInput.setSelectionRange(chatInput.value.length, chatInput.value.length);
          }
        });
        chipRow.appendChild(btn);
      }
      contextChipBar.appendChild(chipRow);
    }

    contextChipBar.hidden = false;
  }

  function positionModelPopover(withSubmenu: boolean): { mainLeft: number; mainWidth: number } {
    const shellRect = shellEl.getBoundingClientRect();
    const btnRect = modelPickerBtn.getBoundingClientRect();
    const bottomOffset = Math.max(44, Math.round(shellRect.bottom - btnRect.top + 6));
    const subWidth = withSubmenu ? effortSubmenu.getBoundingClientRect().width || 146 : 0;
    const maxMainWidth = withSubmenu
      ? Math.min(266, Math.max(176, Math.round(shellRect.width - subWidth - 26)))
      : Math.min(266, Math.max(200, Math.round(shellRect.width - 24)));
    modelPopover.style.maxWidth = `${maxMainWidth}px`;
    modelPopover.style.bottom = `${bottomOffset}px`;

    const mainWidth = Math.round(modelPopover.getBoundingClientRect().width);
    const desiredLeft = Math.round(btnRect.left - shellRect.left);
    const maxLeft = withSubmenu
      ? Math.max(10, Math.round(shellRect.width - mainWidth - subWidth - 16))
      : Math.max(10, Math.round(shellRect.width - mainWidth - 10));
    const mainLeft = Math.max(10, Math.min(desiredLeft, maxLeft));
    modelPopover.style.left = `${mainLeft}px`;
    return { mainLeft, mainWidth };
  }

  function syncSendButtonState(): void {
    if (busy) {
      sendBtn.disabled = false;
      sendBtn.className = "send-circle stop";
      sendBtn.type = "button";
      sendBtn.title = "停止生成";
      sendBtn.setAttribute("aria-label", "停止生成");
      sendBtn.replaceChildren(createIcon("square-stop", 13));
      return;
    }
    sendBtn.type = "submit";
    sendBtn.className = "send-circle";
    const hasPendingImages = pendingImages.length > 0;
    sendBtn.title =
      (pendingAttachmentForSend || hasPendingImages) && !chatInput.value.trim()
        ? pendingAttachments.length > 1
          ? `批量匹配 ${pendingAttachments.length} 个附件（Enter）`
          : pendingAttachmentForSend
            ? "识别附件数据集（Enter）"
            : `发送 ${pendingImages.length} 张图片给 AI 分析（Enter）`
        : "发送（Enter）";
    sendBtn.setAttribute("aria-label", "发送");
    sendBtn.replaceChildren(createIcon("arrow-up", 15));
    sendBtn.disabled =
      inspectingFile || (!chatInput.value.trim() && !pendingAttachmentForSend && !hasPendingImages);
  }

  function autoResizeTextarea(): void {
    chatInput.style.height = "auto";
    chatInput.style.height = `${Math.min(140, Math.max(32, chatInput.scrollHeight))}px`;
  }

  function getActiveProviderView(): ProviderPublicView | null {
    return providers.find((p) => p.id === activeProviderId) || providers[0] || null;
  }

  function getResolvedCapability(provider: ProviderPublicView, modelId: string): ModelReasoningCapability {
    const cacheKey = `${provider.id}::${modelId}`;
    const cached = capabilityCache.get(cacheKey);
    if (cached) return cached;
    return resolveModelReasoningCapability(modelId, provider.modelCatalog?.[modelId]);
  }

  function enrichCapabilityAsync(provider: ProviderPublicView, modelId: string): void {
    const cacheKey = `${provider.id}::${modelId}`;
    if (!modelId || capabilityCache.has(cacheKey)) return;
    void sendBg<{ ok: boolean; capability?: ModelReasoningCapability }>({
      type: "RESOLVE_MODEL_CAPABILITY",
      model: modelId,
      catalogEntry: provider.modelCatalog?.[modelId] || null
    })
      .then((res) => {
        if (res?.ok && res.capability) {
          capabilityCache.set(cacheKey, res.capability);
          syncQuickModelBar();
          if (modelMenuOpen && submenuTarget && submenuTarget.prov.id === provider.id && submenuTarget.modelId === modelId) {
            openEffortSubmenuFor(submenuTarget.prov, submenuTarget.modelId, submenuTarget.rowEl);
          }
        }
      })
      .catch(() => {});
  }

  function formatCompactFileSize(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
    if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
    if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${Math.round(bytes)} B`;
  }

  function openImageLightbox(src: string, caption: string): void {
    if (!isSafeImageDataUrl(src)) return;
    imgLightboxImg.src = src;
    imgLightboxCaption.textContent = caption;
    imgLightbox.hidden = false;
  }

  function closeImageLightbox(): void {
    imgLightbox.hidden = true;
    imgLightboxImg.removeAttribute("src");
  }

  function blobToDataUrl(blob: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
      reader.onerror = () => reject(new Error("读取图片失败"));
      reader.readAsDataURL(blob);
    });
  }

  async function loadImageSource(blob: Blob): Promise<{
    width: number;
    height: number;
    draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void;
    release: () => void;
  }> {
    if (typeof createImageBitmap === "function") {
      try {
        const bmp = await createImageBitmap(blob);
        return {
          width: bmp.width,
          height: bmp.height,
          draw: (ctx, w, h) => ctx.drawImage(bmp, 0, 0, w, h),
          release: () => bmp.close()
        };
      } catch {
        // Fallback to HTMLImageElement below
      }
    }
    const objUrl = URL.createObjectURL(blob);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error("图片解码失败"));
        el.src = objUrl;
      });
      return {
        width: img.naturalWidth || img.width,
        height: img.naturalHeight || img.height,
        draw: (ctx, w, h) => ctx.drawImage(img, 0, 0, w, h),
        release: () => URL.revokeObjectURL(objUrl)
      };
    } catch (err) {
      URL.revokeObjectURL(objUrl);
      throw err;
    }
  }

  /**
   * Decodes a pasted raster image (`png`/`jpeg`/`webp`/`gif`), downscales oversized screenshots
   * to `<= 1600px` for crisp OCR & safe payload sizes, and produces a compact `<= 24 KB` thumbnail
   * for persistent `chrome.storage.local` session history.
   */
  async function processClipboardImageBlob(blob: Blob, rawName?: string): Promise<ChatImageAttachment> {
    const mime = (blob.type || "image/png").toLowerCase();
    if (!/^image\/(?:png|jpe?g|webp|gif)$/.test(mime)) {
      throw new Error(`暂不支持该图片格式（${mime || "未知"}），请粘贴 PNG / JPG / WebP / GIF。`);
    }
    if (blob.size <= 0) {
      throw new Error("粘贴的图片为空。");
    }
    if (blob.size > CHAT_IMAGE_CONFIG.maxRawBytesPerImage) {
      throw new Error(
        `图片超过单张上限 ${Math.round(CHAT_IMAGE_CONFIG.maxRawBytesPerImage / (1024 * 1024))} MB。`
      );
    }

    const src = await loadImageSource(blob);
    try {
      const origW = Math.max(1, src.width);
      const origH = Math.max(1, src.height);
      const scale = Math.min(1, CHAT_IMAGE_CONFIG.maxDimensionPx / Math.max(origW, origH));
      const targetW = Math.max(1, Math.round(origW * scale));
      const targetH = Math.max(1, Math.round(origH * scale));

      const canvas = document.createElement("canvas");
      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("浏览器画布初始化失败");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, targetW, targetH);
      src.draw(ctx, targetW, targetH);

      let outMime = mime === "image/png" ? "image/png" : "image/jpeg";
      let dataUrl = "";
      // Preserve lossless PNG for compact UI screenshots so small error text stays razor-sharp
      if (mime === "image/png" && scale === 1 && blob.size <= 350 * 1024) {
        dataUrl = await blobToDataUrl(blob);
      }
      if (!dataUrl || dataUrl.length > CHAT_IMAGE_CONFIG.maxDataUrlChars) {
        if (outMime === "image/png") {
          const pngUrl = canvas.toDataURL("image/png");
          if (pngUrl.length <= 500_000) {
            dataUrl = pngUrl;
          }
        }
        if (!dataUrl || dataUrl.length > CHAT_IMAGE_CONFIG.maxDataUrlChars) {
          outMime = "image/jpeg";
          for (const q of [0.86, 0.74, 0.6, 0.45]) {
            const candidate = canvas.toDataURL("image/jpeg", q);
            dataUrl = candidate;
            if (candidate.length <= CHAT_IMAGE_CONFIG.maxDataUrlChars) break;
          }
        }
      }
      if (!isSafeImageDataUrl(dataUrl) || dataUrl.length > CHAT_IMAGE_CONFIG.maxDataUrlChars) {
        throw new Error("图片压缩后仍超出发送上限（~1 MB），请裁剪截图范围后重试。");
      }

      // Generate compact persistent thumbnail (<= 24 KB)
      const thumbScale = Math.min(1, 220 / Math.max(origW, origH));
      const tw = Math.max(1, Math.round(origW * thumbScale));
      const th = Math.max(1, Math.round(origH * thumbScale));
      const tCanvas = document.createElement("canvas");
      tCanvas.width = tw;
      tCanvas.height = th;
      const tCtx = tCanvas.getContext("2d");
      let thumbDataUrl: string | undefined;
      if (tCtx) {
        tCtx.fillStyle = "#ffffff";
        tCtx.fillRect(0, 0, tw, th);
        src.draw(tCtx, tw, th);
        const tUrl = tCanvas.toDataURL("image/jpeg", 0.66);
        if (isSafeImageDataUrl(tUrl) && tUrl.length <= CHAT_IMAGE_CONFIG.maxStoredThumbChars) {
          thumbDataUrl = tUrl;
        }
      }

      const ext = outMime === "image/png" ? "png" : "jpg";
      const nowD = new Date();
      const stamp = `${String(nowD.getHours()).padStart(2, "0")}${String(nowD.getMinutes()).padStart(2, "0")}${String(nowD.getSeconds()).padStart(2, "0")}`;
      const cleanName =
        rawName && rawName.trim() && rawName.toLowerCase() !== "image.png"
          ? rawName.trim().slice(0, 80)
          : `截图_${stamp}.${ext}`;
      const approxBytes = Math.round(((dataUrl.length - dataUrl.indexOf(",") - 1) * 3) / 4);

      return {
        id: createPrefixedId("img"),
        name: cleanName,
        mimeType: outMime,
        width: targetW,
        height: targetH,
        byteLength: Math.max(1, approxBytes),
        dataUrl,
        thumbDataUrl
      };
    } finally {
      src.release();
    }
  }

  async function handleClipboardImagesPasted(blobs: Array<{ blob: Blob; name?: string }>): Promise<void> {
    if (busy || inspectingFile || pastingImages || blobs.length === 0) return;
    pastingImages = true;
    try {
      if (collapsed) {
        collapsed = false;
        applyLayout();
      }
      const notices: string[] = [];
      for (const entry of blobs) {
        if (pendingImages.length >= CHAT_IMAGE_CONFIG.maxImagesPerMessage) {
          notices.push(`单条消息最多附带 ${CHAT_IMAGE_CONFIG.maxImagesPerMessage} 张粘贴图片，已忽略多余图片。`);
          break;
        }
        try {
          renderAttachmentChip("正在处理粘贴图片…");
          const att = await processClipboardImageBlob(entry.blob, entry.name);
          pendingImages.push(att);
        } catch (err) {
          notices.push(err instanceof Error ? err.message : "处理粘贴图片失败");
        }
      }
      renderAttachmentChip();
      syncSendButtonState();
      chatInput.focus();
      if (notices.length > 0) {
        appendChatEntry({
          id: createPrefixedId("msg"),
          role: "assistant",
          agentName: "材料数据助手",
          text: notices.join("；"),
          timestamp: Date.now()
        });
      }
    } finally {
      pastingImages = false;
      syncSendButtonState();
    }
  }

  function clearPendingAttachments(clearSingleCurrent = false): void {
    pendingAttachments = [];
    pendingImages = [];
    pendingAttachmentForSend = false;
    if (clearSingleCurrent) {
      currentFileReport = null;
      localFileStore.clearActiveSelection();
    }
    renderAttachmentChip();
    syncSendButtonState();
  }

  function renderAttachmentChip(loadingLabel?: string): void {
    attachmentStrip.replaceChildren();
    const totalCount = pendingAttachments.length + pendingImages.length;
    if (pendingAttachments.length >= 2 || (pendingImages.length >= 2 && totalCount >= 2) || (pendingAttachments.length >= 1 && pendingImages.length >= 1)) {
      const sumRow = document.createElement("div");
      sumRow.className = "attachment-summary-row";
      const parts: string[] = [];
      if (pendingAttachments.length > 0) {
        const totalBytes = pendingAttachments.reduce((s, r) => s + (r.size || 0), 0);
        parts.push(`${pendingAttachments.length} 个文件 (${formatCompactFileSize(totalBytes)})`);
      }
      if (pendingImages.length > 0) {
        parts.push(`${pendingImages.length} / ${CHAT_IMAGE_CONFIG.maxImagesPerMessage} 张截图`);
      }
      const sumTxt = document.createElement("span");
      sumTxt.textContent = `待发送：${parts.join(" · ")}`;
      const clearAll = document.createElement("button");
      clearAll.type = "button";
      clearAll.className = "attachment-clear-all";
      clearAll.textContent = "清空全部";
      clearAll.addEventListener("click", () => clearPendingAttachments(true));
      sumRow.append(sumTxt, clearAll);
      attachmentStrip.appendChild(sumRow);
    }

    for (const imgAtt of pendingImages) {
      const chip = document.createElement("div");
      chip.className = "image-attach-chip";
      chip.title = `${imgAtt.name} (${imgAtt.width}×${imgAtt.height} · ${formatCompactFileSize(imgAtt.byteLength)})\n点击查看大图`;
      if (isSafeImageDataUrl(imgAtt.dataUrl)) {
        const thumb = document.createElement("img");
        thumb.className = "image-attach-thumb";
        thumb.src = imgAtt.dataUrl;
        thumb.alt = imgAtt.name;
        thumb.addEventListener("click", () => {
          openImageLightbox(
            imgAtt.dataUrl,
            `${imgAtt.name} · ${imgAtt.width}×${imgAtt.height} · ${formatCompactFileSize(imgAtt.byteLength)}`
          );
        });
        chip.appendChild(thumb);
      }
      const rm = document.createElement("button");
      rm.type = "button";
      rm.className = "image-attach-rm";
      rm.title = `移除 ${imgAtt.name}`;
      rm.setAttribute("aria-label", `移除 ${imgAtt.name}`);
      rm.appendChild(createIcon("x", 10));
      rm.addEventListener("click", (ev) => {
        ev.stopPropagation();
        pendingImages = pendingImages.filter((it) => it.id !== imgAtt.id);
        renderAttachmentChip();
        syncSendButtonState();
      });
      chip.appendChild(rm);
      attachmentStrip.appendChild(chip);
    }

    for (const r of pendingAttachments) {
      const chip = document.createElement("div");
      chip.className = `attachment-chip ${!r.canUpload ? "err" : r.warningIssues.length > 0 ? "warn" : ""}`.trim();
      chip.title = `${r.filename}\n${formatCompactFileSize(r.size)} · ${r.totalChunks} 分片 · 耗时 ${r.inspectDurationMs}ms`;

      const ico = createIcon(r.extension === ".zip" || r.extension === ".rar" ? "file-archive" : "file-text", 14);
      const name = document.createElement("span");
      name.className = "attachment-name";
      name.textContent = r.filename;

      const meta = document.createElement("span");
      meta.className = "attachment-meta";
      const sizeStr = formatCompactFileSize(r.size);
      const imgStr = r.imageCount > 0 ? ` · ${r.imageCount}图` : "";
      const statusStr = !r.canUpload
        ? " · 阻断"
        : r.missingAttachments.length > 0
          ? ` · 缺${r.missingAttachments.length}图 · 待发送`
          : " · 待发送";
      meta.textContent = `${sizeStr}${imgStr}${statusStr}`;

      const rm = document.createElement("button");
      rm.type = "button";
      rm.className = "attachment-remove";
      rm.title = `移除 ${r.filename}`;
      rm.appendChild(createIcon("x", 12));
      rm.addEventListener("click", () => {
        localFileStore.removeFile(r.fileIdLocal);
        pendingAttachments = pendingAttachments.filter((item) => item.fileIdLocal !== r.fileIdLocal);
        pendingAttachmentForSend = pendingAttachments.length > 0;
        if (pendingAttachments.length === 0) {
          currentFileReport = null;
          localFileStore.clearActiveSelection();
        } else {
          currentFileReport = pendingAttachments[pendingAttachments.length - 1];
          localFileStore.setActiveFileId(currentFileReport.fileIdLocal);
        }
        renderAttachmentChip();
        syncSendButtonState();
      });

      chip.append(ico, name, meta, rm);
      attachmentStrip.appendChild(chip);
    }

    if (loadingLabel) {
      const chip = document.createElement("div");
      chip.className = "attachment-chip";
      const dot = document.createElement("span");
      dot.className = "pulse-dot";
      const label = document.createElement("span");
      label.textContent = loadingLabel;
      chip.append(dot, label);
      attachmentStrip.appendChild(chip);
    }

    attachmentStrip.hidden = attachmentStrip.childElementCount === 0;
  }

  function openEffortSubmenuFor(
    prov: ProviderPublicView,
    modelId: string,
    rowEl: HTMLElement
  ): void {
    clearSubmenuTimer();
    const cap = getResolvedCapability(prov, modelId);
    if (!cap.supported) {
      hideEffortSubmenu();
      return;
    }

    if (submenuTarget && submenuTarget.rowEl !== rowEl) {
      submenuTarget.rowEl.classList.remove("submenu-open");
    }
    submenuTarget = { prov, modelId, rowEl };
    rowEl.classList.add("submenu-open");

    const currentEffort: ReasoningEffortLevel =
      prov.modelReasoningEfforts?.[modelId] ??
      (prov.selectedModel === modelId ? prov.reasoningEffort : undefined) ??
      "default";
    const validEffort: ReasoningEffortLevel = cap.options.some((o) => o.value === currentEffort)
      ? currentEffort
      : "default";

    effortSubmenu.replaceChildren();

    const head = document.createElement("div");
    head.className = "popover-head";
    const hLeft = document.createElement("span");
    hLeft.textContent = "思考深度";
    const infoIco = document.createElement("span");
    infoIco.className = "popover-info-ico";
    infoIco.title = `${cap.upstreamVendor} · ${cap.note}`;
    infoIco.appendChild(createIcon("info", 13));
    head.append(hLeft, infoIco);
    effortSubmenu.appendChild(head);

    for (const opt of cap.options) {
      const isActive = opt.value === validEffort;
      const item = document.createElement("button");
      item.type = "button";
      item.className = `popover-item ${isActive ? "active" : ""}`;
      item.setAttribute("role", "option");
      item.setAttribute("aria-selected", String(isActive));

      const label = document.createElement("span");
      label.className = "popover-item-title";
      label.textContent = formatEffortDisplay(opt.value, true);
      item.appendChild(label);

      if (isActive) {
        const chk = document.createElement("span");
        chk.className = "popover-item-right popover-item-check";
        chk.appendChild(createIcon("check", 14));
        item.appendChild(chk);
      }

      item.addEventListener("click", async (ev) => {
        ev.stopPropagation();
        closePopovers();
        const res = await sendBg<{
          ok: boolean;
          settings?: { providers: ProviderPublicView[]; activeProviderId: string | null };
        }>({
          type: "SET_ACTIVE_PROVIDER",
          providerId: prov.id,
          selectedModel: modelId,
          reasoningEffort: opt.value
        });
        if (res?.settings) {
          providers = res.settings.providers;
          activeProviderId = res.settings.activeProviderId;
          updateHeaderStatus();
        }
      });
      effortSubmenu.appendChild(item);
    }

    effortSubmenu.hidden = false;
    const { mainLeft, mainWidth } = positionModelPopover(true);
    const shellRect = shellEl.getBoundingClientRect();
    const btnRect = modelPickerBtn.getBoundingClientRect();
    const rowRect = rowEl.getBoundingClientRect();
    const subRect = effortSubmenu.getBoundingClientRect();

    const subLeft = Math.min(
      Math.round(shellRect.width - subRect.width - 10),
      mainLeft + mainWidth + 6
    );
    const maxTop = Math.round(btnRect.top - shellRect.top - subRect.height - 6);
    const desiredTop = Math.round(rowRect.top - shellRect.top - 5);
    const subTop = Math.max(58, Math.min(desiredTop, maxTop));

    effortSubmenu.style.left = `${subLeft}px`;
    effortSubmenu.style.top = `${subTop}px`;
  }

  function renderModelPopover(): void {
    modelPopover.replaceChildren();
    const active = getActiveProviderView();

    const head = document.createElement("div");
    head.className = "popover-head";
    head.textContent = "模型";
    modelPopover.appendChild(head);

    for (const prov of providers) {
      if (!prov.models?.length) continue;
      if (providers.length > 1) {
        const grp = document.createElement("div");
        grp.className = "popover-group-label";
        grp.textContent = prov.name;
        modelPopover.appendChild(grp);
      }
      for (const modelId of prov.models) {
        const isActive = active?.id === prov.id && active?.selectedModel === modelId;
        const cap = getResolvedCapability(prov, modelId);
        enrichCapabilityAsync(prov, modelId);

        const modelEffort: ReasoningEffortLevel =
          prov.modelReasoningEfforts?.[modelId] ??
          (prov.selectedModel === modelId ? prov.reasoningEffort : undefined) ??
          "default";
        const validEffort: ReasoningEffortLevel = cap.options.some((o) => o.value === modelEffort)
          ? modelEffort
          : "default";
        const effortTagText = cap.supported ? formatEffortDisplay(validEffort, false) : "";

        const item = document.createElement("button");
        item.type = "button";
        item.className = `popover-item ${isActive ? "active" : ""}`;
        item.setAttribute("role", "option");
        item.setAttribute("aria-selected", String(isActive));
        item.title = `${prov.name} · ${modelId}`;

        const main = document.createElement("span");
        main.className = "popover-item-main";
        const vClass = getVendorIconClass(modelId);
        main.appendChild(createIcon("sparkles", 13, `svg-ico vendor-ico ${vClass}`.trim()));

        const title = document.createElement("span");
        title.className = "popover-item-title";
        title.textContent = formatShortModelName(modelId);
        main.appendChild(title);

        if (effortTagText) {
          const effSpan = document.createElement("span");
          effSpan.className = "popover-item-effort";
          effSpan.textContent = effortTagText;
          main.appendChild(effSpan);
        }
        item.appendChild(main);

        const right = document.createElement("span");
        right.className = `popover-item-right ${isActive ? "popover-item-check" : ""}`.trim();
        if (isActive && cap.supported) {
          const chk = createIcon("check", 14, "svg-ico icon-rest");
          const chev = createIcon("chevron-right", 13, "svg-ico icon-hover");
          right.append(chk, chev);
        } else if (cap.supported) {
          right.appendChild(createIcon("chevron-right", 13));
        } else if (isActive) {
          right.appendChild(createIcon("check", 14));
        }
        item.appendChild(right);

        item.addEventListener("mouseenter", () => {
          if (cap.supported) {
            openEffortSubmenuFor(prov, modelId, item);
          } else {
            hideEffortSubmenu();
          }
        });
        item.addEventListener("mouseleave", () => {
          clearSubmenuTimer();
          submenuCloseTimer = setTimeout(() => {
            if (!effortSubmenu.matches(":hover") && !item.matches(":hover")) {
              hideEffortSubmenu();
            }
          }, 180);
        });

        item.addEventListener("click", async (ev) => {
          ev.stopPropagation();
          if (isActive && cap.supported) {
            openEffortSubmenuFor(prov, modelId, item);
            return;
          }
          closePopovers();
          const res = await sendBg<{
            ok: boolean;
            settings?: { providers: ProviderPublicView[]; activeProviderId: string | null };
          }>({ type: "SET_ACTIVE_PROVIDER", providerId: prov.id, selectedModel: modelId });
          if (res?.settings) {
            providers = res.settings.providers;
            activeProviderId = res.settings.activeProviderId;
            updateHeaderStatus();
          }
        });
        modelPopover.appendChild(item);
      }
    }

    const divider = document.createElement("div");
    divider.className = "popover-divider";
    const manageBtn = document.createElement("button");
    manageBtn.type = "button";
    manageBtn.className = "popover-footer-btn";
    const manageLeft = document.createElement("span");
    manageLeft.className = "popover-footer-left";
    manageLeft.append(createIcon("sliders", 13), document.createTextNode("管理模型配置"));
    manageBtn.append(manageLeft, createIcon("chevron-right", 13));
    manageBtn.addEventListener("mouseenter", () => hideEffortSubmenu());
    manageBtn.addEventListener("click", () => {
      closePopovers();
      modalBackdrop.hidden = false;
      void modelForm.refresh();
    });
    modelPopover.append(divider, manageBtn);
  }

  function syncQuickModelBar(): void {
    const active = getActiveProviderView();
    const hasAnyModel = providers.some((p) => (p.models || []).length > 0);
    if (!active || !hasAnyModel) {
      composerConfigPill.hidden = false;
      modelPickerBtn.hidden = true;
      closePopovers();
      return;
    }

    composerConfigPill.hidden = true;
    modelPickerBtn.hidden = false;

    const selectedModel = active.selectedModel || active.models[0] || "";
    const cap = getResolvedCapability(active, selectedModel);
    enrichCapabilityAsync(active, selectedModel);

    const currentEffort: ReasoningEffortLevel =
      active.modelReasoningEfforts?.[selectedModel] ?? active.reasoningEffort ?? "default";
    const validEffort: ReasoningEffortLevel = cap.options.some((o) => o.value === currentEffort)
      ? currentEffort
      : "default";

    const vClass = getVendorIconClass(selectedModel);
    modelPickerIco.replaceChildren(createIcon("sparkles", 13, `svg-ico vendor-ico ${vClass}`.trim()));
    modelPickerName.textContent = formatShortModelName(selectedModel);
    const effDisplay = cap.supported ? formatEffortDisplay(validEffort, false) : "";
    modelPickerEffort.textContent = effDisplay;
    modelPickerBtn.title = `${active.name} · ${selectedModel}${effDisplay ? ` · ${effDisplay}` : ""}（${cap.upstreamVendor}）`;
  }

  function updateHeaderStatus(): void {
    const active = getActiveProviderView();
    const snap = readPageStateSnapshot();
    const userLabel =
      authState?.authorized && authState.user
        ? authState.user.nickName || authState.user.userName
        : "未登录";

    if (snap.hasSampleToggle) {
      selectedSampleMode = snap.sampleMode;
    }

    const parts: string[] = [userLabel];
    if (!snap.isUploadPage) {
      const subPath = normalizeSubRoutePath(window.location.pathname);
      const matchedRoute = subPath
        ? VERIFIED_PLATFORM_ROUTES.find((r) => r.routePath === subPath)
        : undefined;
      parts.push(matchedRoute ? matchedRoute.title : "非上传页");
    } else {
      parts.push(snap.selectedDatasetName || "未选数据集");
      parts.push(snap.uploadMode === "batch" ? "批量上传" : "在线填写");
      if (snap.hasSampleToggle) {
        parts.push(snap.sampleMode === "1" ? "样例数据" : "内容数据");
      }
    }

    statusDot.className = active ? "dot ok" : "dot warn";
    statusText.textContent = parts.join(" · ");
    statusText.title = parts.join(" · ");
    syncQuickModelBar();
    syncWelcomeVisibility();
  }

  async function refreshAuthStatusIfNeeded(force = false): Promise<void> {
    if (authState?.authorized && !force) return;
    const now = Date.now();
    if (authRefreshInFlight || (!force && now - lastAuthRefreshAt < 3000)) return;
    authRefreshInFlight = true;
    lastAuthRefreshAt = now;
    try {
      const latest = await sendBg<AuthStatusResult>({ type: "GET_AUTH_STATUS" });
      if (latest && typeof latest.authorized === "boolean") {
        authState = latest;
        updateHeaderStatus();
      }
    } catch {
      // Ignore transient auth check errors
    } finally {
      authRefreshInFlight = false;
    }
  }

  function refreshPageSyncBar(): void {
    updateHeaderStatus();
    if (!collapsed && !authState?.authorized) {
      void refreshAuthStatusIfNeeded();
    }
    refreshNavCardCurrentBadges(messagesEl);
    syncTemplateWizardStepCards();
    syncDraftRecoveryPrompt();
    syncContextChipBar();
  }

  function isMatchingLiveRecoverySig(cardSig: string, liveBaseSig: string): boolean {
    return cardSig === liveBaseSig || cardSig.startsWith(`${liveBaseSig}:new=`);
  }

  function updateLauncherRecoveryNotice(detected: DetectedDraftRecoveryDialog | null): void {
    if (detected && collapsed) {
      launcherBtn.classList.add("has-notice");
      launcherBtn.title =
        detected.kind === "upload_form_draft"
          ? "检测到未完成的在线填写暂存，点击打开助手选择是否恢复"
          : "检测到未完成的模板创建暂存，点击打开助手选择是否恢复";
    } else {
      launcherBtn.classList.remove("has-notice");
      launcherBtn.removeAttribute("title");
    }
  }

  function settlePendingDraftRecoveryCards(liveBaseSig: string | null, reasonNote: string): void {
    if (handlingRecoveryAction) return;
    let changed = false;
    for (const entry of chatHistory) {
      if (!Array.isArray(entry.cards) || entry.cards.length === 0) continue;
      for (const card of entry.cards) {
        if (card.kind !== "draft_recovery") continue;
        const rec = card.data as unknown as DraftRecoveryCardData;
        if (rec.status !== "pending") continue;
        if (liveBaseSig && isMatchingLiveRecoverySig(rec.signature || "", liveBaseSig)) continue;
        const nextRec: DraftRecoveryCardData = {
          ...rec,
          status: "closed_externally",
          statusNote: reasonNote
        };
        card.data = nextRec as unknown as Record<string, unknown>;
        pendingConflictDraftMap.delete(rec.signature);
        changed = true;
        const msgEl = messagesEl.querySelector<HTMLElement>(`.msg[data-msg-id="${CSS.escape(entry.id)}"]`);
        const oldCards = msgEl
          ? Array.from(msgEl.querySelectorAll<HTMLElement>('.card[data-recovery-status="pending"]'))
          : [];
        for (const oldEl of oldCards) {
          if ((oldEl.dataset.recoverySig || "") === (rec.signature || "")) {
            oldEl.replaceWith(renderActionCard(card, buildCardCallbacks()));
          }
        }
      }
    }
    if (changed) persistHistory();
  }

  function updateDraftRecoveryCardRecord(
    cardEl: HTMLElement,
    signature: string,
    updater: (prev: DraftRecoveryCardData) => DraftRecoveryCardData
  ): HTMLElement {
    const msgId = cardEl.closest<HTMLElement>(".msg")?.dataset.msgId || "";
    const entry = msgId ? chatHistory.find((m) => m.id === msgId) : undefined;
    const targetCard = entry?.cards?.find(
      (c) =>
        c.kind === "draft_recovery" &&
        ((c.data as unknown as DraftRecoveryCardData).signature || "") === signature
    );
    if (targetCard) {
      const prev = targetCard.data as unknown as DraftRecoveryCardData;
      const next = updater(prev);
      targetCard.data = next as unknown as Record<string, unknown>;
      if (next.status !== "pending") {
        pendingConflictDraftMap.delete(signature);
      }
      const nextEl = renderActionCard(targetCard, buildCardCallbacks());
      cardEl.replaceWith(nextEl);
      persistHistory();
      return nextEl;
    }
    return cardEl;
  }

  async function fetchTemplateAutoSaveForDialog(
    detected: DetectedDraftRecoveryDialog
  ): Promise<{ template: Record<string, unknown> | null; fragment: Record<string, unknown> | null }> {
    try {
      const resp = await sendBg<{
        ok?: boolean;
        template?: Record<string, unknown> | null;
        fragment?: Record<string, unknown> | null;
      }>({
        type: "GET_TEMPLATE_AUTOSAVE_STORAGE",
        submitType: detected.submitType,
        templateId: detected.editTemplateId
      });
      if (resp?.ok) {
        if ((resp.template || resp.fragment) && !authState?.authorized) {
          void refreshAuthStatusIfNeeded(true);
        }
        return {
          template: resp.template || null,
          fragment: resp.fragment || null
        };
      }
    } catch {
      // Gracefully degrade to native dialog DOM buttons without enriched preview
    }
    return { template: null, fragment: null };
  }

  async function emitDraftRecoveryCard(
    detected: DetectedDraftRecoveryDialog,
    conflict?: { ir: TemplateDesignDraftIR; statusEl?: HTMLElement; buttonEl?: HTMLButtonElement }
  ): Promise<void> {
    const signature = conflict
      ? buildDraftRecoverySignature({
          kind: detected.kind,
          pathname: window.location.pathname,
          hasTemplateOption: detected.hasTemplateOption,
          hasFragmentOption: detected.hasFragmentOption,
          editTemplateId: detected.editTemplateId,
          pendingNewTemplateName: conflict.ir.templateName
        })
      : detected.signature;

    if (
      (emittedRecoverySig === signature && activeRecoveryDialogEl === detected.dialogEl) ||
      recoveryFetchInFlightSig === signature
    ) {
      return;
    }

    // If a conflict card is about to take over the same native modal, retire any earlier plain pending card
    if (conflict) {
      settlePendingDraftRecoveryCards(signature, "已切换为下方冲突确认卡片。");
    }

    recoveryFetchInFlightSig = signature;
    let templatePreview = null;
    let fragmentPreview = null;
    try {
      if (detected.kind === "template_autosave") {
        const storage = await fetchTemplateAutoSaveForDialog(detected);
        const stillOpen = detectVisibleDraftRecoveryDialog();
        if (!stillOpen || stillOpen.dialogEl !== detected.dialogEl) return;
        if (storage.template || storage.fragment) {
          recoveryStorageCache.set(signature, storage);
        }
        templatePreview = detected.hasTemplateOption
          ? summarizeTemplateAutoSaveRecord(storage.template, "0")?.preview || null
          : null;
        fragmentPreview = detected.hasFragmentOption
          ? summarizeTemplateAutoSaveRecord(storage.fragment, "1")?.preview || null
          : null;
      }
    } finally {
      if (recoveryFetchInFlightSig === signature) {
        recoveryFetchInFlightSig = "";
      }
    }

    const latestDialog = detectVisibleDraftRecoveryDialog();
    if (!latestDialog || latestDialog.dialogEl !== detected.dialogEl) return;

    if (conflict) {
      pendingConflictDraftMap.set(signature, conflict);
    }
    activeRecoveryDialogEl = latestDialog.dialogEl;
    emittedRecoverySig = signature;

    const isUpload = detected.kind === "upload_form_draft";
    const recData: DraftRecoveryCardData = {
      kind: detected.kind,
      signature,
      status: "pending",
      ...(isUpload
        ? {
            datasetName: detected.datasetName,
            createTime: detected.createTime
          }
        : {
            hasTemplateOption: detected.hasTemplateOption,
            hasFragmentOption: detected.hasFragmentOption,
            templatePreview,
            fragmentPreview,
            ...(conflict
              ? {
                  pendingNewTemplateName: conflict.ir.templateName,
                  pendingNewTemplateType: conflict.ir.templateType
                }
              : {})
          })
    };

    const title = isUpload
      ? "检测到未完成的在线填写暂存"
      : conflict
        ? "检测到旧暂存 · 请选择如何继续"
        : "检测到未完成的模板创建暂存";
    const leadText = isUpload
      ? `检测到平台弹出 **「发现暂存数据」**（数据集：**${detected.datasetName || "未知数据集"}**），请先选择是否恢复：`
      : conflict
        ? `进入「模板创建」时遇到平台未完成暂存提示，已暂停自动填入 **「${conflict.ir.templateName}」**，请先确认处理方式：`
        : "检测到页面弹出上次未完成的模板创建提示，请直接选择如何继续：";

    appendChatEntry({
      id: createPrefixedId("msg"),
      role: "assistant",
      agentName: isUpload ? "数据上传助手" : "模板设计与生成 Agent",
      text: leadText,
      cards: [
        {
          kind: "draft_recovery",
          title,
          data: recData as unknown as Record<string, unknown>
        }
      ],
      timestamp: Date.now()
    });
  }

  function syncDraftRecoveryPrompt(): void {
    const detected = detectVisibleDraftRecoveryDialog();
    updateLauncherRecoveryNotice(detected);
    if (!detected) {
      activeRecoveryDialogEl = null;
      emittedRecoverySig = "";
      settlePendingDraftRecoveryCards(null, "已在原页面处理该弹窗。");
      return;
    }

    settlePendingDraftRecoveryCards(detected.signature, "历史提示（原页面弹窗已切换），请以当前卡片为准。");
    if (collapsed || templateApplyInFlight) return;

    if (activeRecoveryDialogEl && activeRecoveryDialogEl !== detected.dialogEl) {
      emittedRecoverySig = "";
    }

    const alreadyHasPendingInDom = Array.from(
      messagesEl.querySelectorAll<HTMLElement>('.card[data-recovery-status="pending"]')
    ).some((el) => isMatchingLiveRecoverySig(el.dataset.recoverySig || "", detected.signature));
    if (alreadyHasPendingInDom) {
      activeRecoveryDialogEl = detected.dialogEl;
      if (!isMatchingLiveRecoverySig(emittedRecoverySig, detected.signature)) {
        emittedRecoverySig = detected.signature;
      }
      return;
    }

    if (!isMatchingLiveRecoverySig(emittedRecoverySig, detected.signature)) {
      void emitDraftRecoveryCard(detected);
    }
  }

  async function handleDraftRecoveryAction(
    action: DraftRecoveryAction,
    rec: DraftRecoveryCardData,
    controls: { statusEl: HTMLElement; buttonEl: HTMLButtonElement; cardEl: HTMLElement }
  ): Promise<void> {
    const { statusEl, cardEl } = controls;
    const allBtns = Array.from(cardEl.querySelectorAll<HTMLButtonElement>("button"));
    const setDisabled = (disabled: boolean) => {
      for (const b of allBtns) b.disabled = disabled;
    };
    const setStatus = (kind: "" | "ok" | "warn" | "err", text: string) => {
      statusEl.hidden = false;
      statusEl.className = `nav-status-line ${kind}`.trim();
      statusEl.textContent = text;
    };

    if (action === "advance_step2") {
      setDisabled(true);
      const step1Form = readTemplateStep1FormMeta();
      setStatus("", "正在校验第 1 步基础设置并进入画布编辑器…");
      editorAutoCheckKey = "advancing";
      try {
        const res = await advanceTemplateStep1ToEditor();
        if (res.ok && res.advancedToEditor) {
          setStatus("", "已进入编辑器，正在检测画布控件状态…");
          const settled = await waitForTemplateEditorSettled(1200, 380);
          const flowMeta = readTemplateFlowBasicMeta(settled.flowDataKey);
          const isFrag = rec.status === "recovered_fragment";
          const fallbackPreview = isFrag ? rec.fragmentPreview : rec.templatePreview;
          const resolvedDesc =
            step1Form.templateDescription ||
            flowMeta?.templateDescription ||
            activeTemplateDraft?.templateDescription ||
            fallbackPreview?.templateDescription;
          const irForCard: TemplateDesignDraftIR =
            activeTemplateDraft ||
            (isFrag
              ? {
                  templateType: "1",
                  templateName:
                    step1Form.templateName || flowMeta?.templateName || fallbackPreview?.templateName || "未命名模板片段",
                  ...(resolvedDesc ? { templateDescription: resolvedDesc } : {}),
                  visibility: step1Form.visibility || flowMeta?.visibility || fallbackPreview?.visibility || "1",
                  isConsent: fallbackPreview?.isConsent || "1",
                  templatePart: { id: "templatePart", label: "模板片段", fields: [] }
                }
              : {
                  templateType: "0",
                  templateName:
                    step1Form.templateName || flowMeta?.templateName || fallbackPreview?.templateName || "未命名数据模板",
                  ...(resolvedDesc ? { templateDescription: resolvedDesc } : {}),
                  visibility: step1Form.visibility || flowMeta?.visibility || fallbackPreview?.visibility || "1",
                  isConsent: fallbackPreview?.isConsent || "1",
                  directoryId: flowMeta?.directoryId || fallbackPreview?.directoryId,
                  directoryName: step1Form.directoryName || undefined,
                  object: { id: "object", label: "对象", fields: [] },
                  operations: [],
                  results: []
                });
          if (step1Form.templateName) irForCard.templateName = step1Form.templateName;
          if (resolvedDesc) irForCard.templateDescription = resolvedDesc;
          if (flowMeta?.directoryId && irForCard.templateType === "0" && !irForCard.directoryId) {
            irForCard.directoryId = flowMeta.directoryId;
          }
          if (step1Form.directoryName && irForCard.templateType === "0") {
            irForCard.directoryName = step1Form.directoryName;
          }
          activeTemplateDraft = irForCard;
          persistHistory();
          const updatedEl = updateDraftRecoveryCardRecord(cardEl, rec.signature, (prev) => ({
            ...prev,
            statusNote: "已进入第 2 步画布编辑器，请使用下方卡片继续操作。"
          }));
          const updatedBtn = updatedEl.querySelector<HTMLButtonElement>("button");
          if (updatedBtn) updatedBtn.disabled = true;
          emitEditorStepCard(irForCard, "recovered", settled);
          refreshPageSyncBar();
        } else {
          setDisabled(false);
          setStatus("warn", res.note);
        }
      } catch (err) {
        setDisabled(false);
        setStatus("err", `进入第 2 步失败：${err instanceof Error ? err.message : "未知错误"}`);
      } finally {
        if (editorAutoCheckKey === "advancing") editorAutoCheckKey = "";
      }
      return;
    }

    setDisabled(true);
    handlingRecoveryAction = true;
    try {
      if (action === "continue_new_template") {
        const conflict = pendingConflictDraftMap.get(rec.signature);
        setStatus("", "正在暂闭旧暂存提示并准备填入新模板…");
        const dismissRes = await triggerDraftRecoveryDialogAction("dismiss");
        if (!dismissRes.ok && !dismissRes.alreadyClosed) {
          setDisabled(false);
          setStatus("err", dismissRes.note);
          return;
        }
        updateDraftRecoveryCardRecord(cardEl, rec.signature, (prev) => ({
          ...prev,
          status: "continued_new_template",
          statusNote: `已暂闭旧暂存提示（后端旧草稿未删除），正在继续填入「${conflict?.ir.templateName || prev.pendingNewTemplateName || "新模板"}」。`
        }));
        activeRecoveryDialogEl = null;
        emittedRecoverySig = "";
        handlingRecoveryAction = false;
        const targetIr = conflict?.ir || activeTemplateDraft;
        if (targetIr) {
          await executeApplyTemplateDesign(targetIr, {
            skipDraftRecoveryCheck: true,
            statusEl: conflict?.statusEl,
            buttonEl: conflict?.buttonEl
          });
        }
        return;
      }

      const detectedBefore = detectVisibleDraftRecoveryDialog();
      let cached = recoveryStorageCache.get(rec.signature);
      if (
        (action === "recover_template" || action === "recover_fragment") &&
        !cached &&
        detectedBefore?.kind === "template_autosave"
      ) {
        cached = await fetchTemplateAutoSaveForDialog(detectedBefore);
        if (cached.template || cached.fragment) {
          recoveryStorageCache.set(rec.signature, cached);
        }
      }

      setStatus("", action === "dismiss" ? "正在关闭原页面提示弹窗…" : "正在恢复上次未完成的暂存…");
      const res = await triggerDraftRecoveryDialogAction(action);
      if (res.alreadyClosed) {
        activeRecoveryDialogEl = null;
        emittedRecoverySig = "";
        updateDraftRecoveryCardRecord(cardEl, rec.signature, (prev) => ({
          ...prev,
          status: "closed_externally",
          statusNote: res.note
        }));
        return;
      }
      if (!res.ok) {
        setDisabled(false);
        setStatus("err", res.note);
        return;
      }

      activeRecoveryDialogEl = null;
      emittedRecoverySig = "";

      if (action === "dismiss") {
        updateDraftRecoveryCardRecord(cardEl, rec.signature, (prev) => ({
          ...prev,
          status: "dismissed",
          statusNote: res.note
        }));
        if (!chatInput.value.trim() && rec.kind === "template_autosave") {
          chatInput.placeholder = "描述你要新建的数据模板主题，或拖入 Excel / JSON / 粘贴截图…";
        }
        return;
      }

      if (action === "recover_upload_form") {
        updateDraftRecoveryCardRecord(cardEl, rec.signature, (prev) => ({
          ...prev,
          status: "recovered_upload_form",
          statusNote: `已恢复「${prev.datasetName || "暂存数据集"}」的在线填写数据，并已同步当前页面上下文。`
        }));
        window.setTimeout(() => refreshPageSyncBar(), 420);
        return;
      }

      const targetType: "0" | "1" = action === "recover_fragment" ? "1" : "0";
      const rawRecord = targetType === "1" ? cached?.fragment : cached?.template;
      const summarized = summarizeTemplateAutoSaveRecord(rawRecord, targetType);
      const formMeta = readTemplateStep1FormMeta();

      const restoredIr: TemplateDesignDraftIR = summarized
        ? {
            ...summarized.ir,
            templateName: summarized.ir.templateName || formMeta.templateName || (targetType === "1" ? "未命名模板片段" : "未命名数据模板"),
            ...(formMeta.directoryName && targetType === "0" ? { directoryName: formMeta.directoryName } : {})
          }
        : targetType === "1"
          ? {
              templateType: "1",
              templateName: formMeta.templateName || rec.fragmentPreview?.templateName || "未命名模板片段",
              ...(formMeta.templateDescription ? { templateDescription: formMeta.templateDescription } : {}),
              visibility: formMeta.visibility || rec.fragmentPreview?.visibility || "1",
              isConsent: rec.fragmentPreview?.isConsent || "1",
              templatePart: { id: "templatePart", label: "模板片段", fields: [] }
            }
          : {
              templateType: "0",
              templateName: formMeta.templateName || rec.templatePreview?.templateName || "未命名数据模板",
              ...(formMeta.templateDescription ? { templateDescription: formMeta.templateDescription } : {}),
              visibility: formMeta.visibility || rec.templatePreview?.visibility || "1",
              isConsent: rec.templatePreview?.isConsent || "1",
              ...(rec.templatePreview?.directoryId ? { directoryId: rec.templatePreview.directoryId } : {}),
              ...(formMeta.directoryName ? { directoryName: formMeta.directoryName } : {}),
              object: { id: "object", label: "对象", fields: [] },
              operations: [],
              results: []
            };

      const fieldCount = countTemplateDesignIRFields(restoredIr);
      activeTemplateDraft = restoredIr;
      persistHistory();
      if (!chatInput.value.trim()) {
        chatInput.placeholder = `当前已载入「${restoredIr.templateName}」，可直接回复要增删改的字段…`;
      }

      updateDraftRecoveryCardRecord(cardEl, rec.signature, (prev) => ({
        ...prev,
        status: targetType === "1" ? "recovered_fragment" : "recovered_template",
        ...(targetType === "1"
          ? { fragmentPreview: summarized?.preview || prev.fragmentPreview }
          : { templatePreview: summarized?.preview || prev.templatePreview }),
        statusNote:
          `已恢复「${restoredIr.templateName}」` +
          (fieldCount > 0 ? `（已载入 ${fieldCount} 个控件结构到助手上下文）` : "（已载入基础设置到助手上下文）") +
          "，可直接发消息继续修改，或点击上方进入第 2 步。"
      }));
    } catch (err) {
      setDisabled(false);
      setStatus("err", `处理暂存弹窗失败：${err instanceof Error ? err.message : "未知错误"}`);
    } finally {
      handlingRecoveryAction = false;
      recoveryStorageCache.delete(rec.signature);
      refreshPageSyncBar();
    }
  }

  function buildEditorAutoKey(flowDataKey: string | null, templateName: string): string {
    return `${flowDataKey || "noflow"}:${(templateName || "").trim()}`;
  }

  function appendTemplateNextStepCard(stepData: TemplateNextStepCardData, leadText: string): void {
    const isFrag = stepData.templateType === "1";
    const hasMissing =
      stepData.step === "editor_ready" &&
      Array.isArray(stepData.missingSections) &&
      stepData.missingSections.length > 0;
    const uninjected = typeof stepData.uninjectedFieldCount === "number" ? stepData.uninjectedFieldCount : 0;
    const title =
      stepData.step === "completed"
        ? isFrag
          ? "模板片段提交完成"
          : "数据模板创建完成"
        : stepData.step === "rule_config"
          ? "下一步：配置数据量规则"
          : stepData.step === "editor_empty"
            ? uninjected > 0
              ? "画布为空 · 检测到暂存字段待补注"
              : "第 2 步 · 画布待设计"
            : hasMissing
              ? "画布待补全 · 仍有必填区为空"
              : isFrag
                ? "画布已就绪 · 可预览或提交片段"
                : "画布已就绪 · 下一步操作";
    appendChatEntry({
      id: createPrefixedId("msg"),
      role: "assistant",
      agentName: "模板设计与生成 Agent",
      text: leadText,
      cards: [
        {
          kind: "template_next_step",
          title,
          data: stepData as unknown as Record<string, unknown>
        }
      ],
      timestamp: Date.now()
    });
  }

  function buildEditorStepCardPayload(
    ir: TemplateDesignDraftIR,
    source: "injected" | "recovered" | "detected",
    edCtx: ReturnType<typeof readTemplateEditorContext>
  ): { stepData: TemplateNextStepCardData; leadText: string } {
    const isFrag = ir.templateType === "1";
    const widgetCount = edCtx.widgetCount;
    const draftId = readCurrentEditorDraftId();
    const matchesActiveDraft =
      Boolean(activeTemplateDraft) &&
      (!ir.templateName.trim() ||
        activeTemplateDraft!.templateName.trim() === ir.templateName.trim());
    let uninjectedFieldCount =
      widgetCount === 0 && matchesActiveDraft
        ? countTemplateDesignIRFields(activeTemplateDraft!)
        : 0;
    if (widgetCount === 0 && uninjectedFieldCount === 0 && edCtx.savedTemplateJson) {
      const fromFlow = summarizeTemplateAutoSaveRecord(
        {
          templateType: ir.templateType,
          templateName: ir.templateName,
          templateDescription: ir.templateDescription,
          visibility: ir.visibility,
          directoryId: ir.directoryId,
          templateJson: edCtx.savedTemplateJson
        },
        ir.templateType
      );
      if (fromFlow && fromFlow.preview.fieldCount > 0) {
        activeTemplateDraft = {
          ...fromFlow.ir,
          ...(ir.directoryName && fromFlow.ir.templateType === "0" ? { directoryName: ir.directoryName } : {})
        };
        uninjectedFieldCount = fromFlow.preview.fieldCount;
      }
    }

    const stage = resolveEditorStepStage({ widgetCount, uninjectedFieldCount });
    const missingSections = stage.step === "editor_ready" ? [...edCtx.missingSections] : [];
    const stepData: TemplateNextStepCardData = {
      step: stage.step,
      templateType: ir.templateType,
      templateName: ir.templateName,
      ...(ir.templateDescription ? { templateDescription: ir.templateDescription } : {}),
      visibility: ir.visibility,
      directoryId: ir.directoryId,
      directoryName: ir.directoryName,
      widgetCount,
      ...(missingSections.length > 0 ? { missingSections } : {}),
      ...(stage.step === "editor_empty" && uninjectedFieldCount > 0 ? { uninjectedFieldCount } : {}),
      source,
      templateId: draftId,
      flowDataKey: edCtx.flowDataKey,
      hasSaveDraftButton: hasEditorSaveDraftButton()
    };

    let leadText: string;
    if (stage.step === "editor_empty") {
      leadText = stage.hasUninjectedDraftFields
        ? `已进入第 2 步「**${isFrag ? "片段设计" : "模板设计"}**」。当前画布显示 **0 个控件**，但检测到暂存草稿中有 **${uninjectedFieldCount}** 个字段，可直接点击下方补注到画布：`
        : `已进入第 2 步「**${isFrag ? "片段设计" : "模板设计"}**」，当前画布为空（**0 个控件**）。点击下方按钮即可基于当前名称与说明让 AI 先生成字段草案，或上传参考文件 / 粘贴截图设计：`;
    } else if (missingSections.length > 0) {
      leadText = `当前画布已有 **${widgetCount}** 个控件，但必填区域「**${missingSections.join("、")}**」仍为空，请先补齐后再${isFrag ? "提交" : "进入第 3 步"}：`;
    } else if (source === "injected") {
      leadText = isFrag
        ? `已将「**${ir.templateName}**」的 **${widgetCount}** 个原生控件铺入画布并滚回顶部。核对无误后可直接点击下方按钮预览、暂存或提交模板片段：`
        : `已将「**${ir.templateName}**」的 **${widgetCount}** 个原生控件铺入画布并滚回顶部。核对或微调完毕后，请从下方选择下一步：`;
    } else {
      leadText = isFrag
        ? `已进入「**${ir.templateName}**」的片段编辑器，当前共有 **${widgetCount}** 个控件。核对无误后可直接预览、暂存或提交：`
        : `已进入「**${ir.templateName}**」的画布编辑器，当前共有 **${widgetCount}** 个控件。核对或微调完毕后，请从下方选择下一步：`;
    }
    return { stepData, leadText };
  }

  function emitEditorStepCard(
    ir: TemplateDesignDraftIR,
    source: "injected" | "recovered" | "detected" = "injected",
    settledCtx?: ReturnType<typeof readTemplateEditorContext>
  ): void {
    const edCtx = settledCtx ?? readTemplateEditorContext();
    lastAutoEditorCardKey = buildEditorAutoKey(edCtx.flowDataKey, ir.templateName);
    lastAutoRuleCardKey = "";
    lastAutoCompletedKey = "";
    const { stepData, leadText } = buildEditorStepCardPayload(ir, source, edCtx);
    appendTemplateNextStepCard(stepData, leadText);
  }

  function emitRuleConfigStepCard(seed?: Partial<TemplateNextStepCardData>): void {
    const rCtx = readTemplateRuleConfigContext();
    if (!rCtx.isRulePage) return;
    const key = `${rCtx.flowDataKey || "noflow"}:${rCtx.templateName || activeTemplateDraft?.templateName || ""}`;
    lastAutoRuleCardKey = key;
    const tplName = seed?.templateName || rCtx.templateName || activeTemplateDraft?.templateName || "新建数据模板";
    const visibility = seed?.visibility || (rCtx.hasFlowMeta ? rCtx.visibility : activeTemplateDraft?.visibility) || "1";
    const directoryId = seed?.directoryId || rCtx.directoryId || activeTemplateDraft?.directoryId || "";
    const directoryName = seed?.directoryName || activeTemplateDraft?.directoryName || "";
    appendTemplateNextStepCard(
      {
        step: "rule_config",
        templateType: "0",
        templateName: tplName,
        visibility,
        directoryId,
        directoryName,
        templateId: seed?.templateId || rCtx.draftId,
        flowDataKey: rCtx.flowDataKey,
        isUpdateMode: rCtx.isUpdateMode,
        wholeTemplateChecked: rCtx.wholeTemplateChecked,
        checkedFieldRuleCount: rCtx.checkedFieldRuleCount
      },
      `已进入第 3 步 **数据量规则配置**。平台要求至少选择一种统计方式（通常勾选 **「按整个模板计入」** 即可），确认后点击下方按钮${rCtx.isUpdateMode ? "更新" : "创建"}：`
    );
  }

  async function emitCompletedStepCard(
    seed: {
      templateType: "0" | "1";
      templateName: string;
      visibility: "0" | "1";
      directoryId?: string;
      directoryName?: string;
      templateId?: string | null;
      modeNote?: string;
    },
    dedupeKey: string
  ): Promise<void> {
    if (lastAutoCompletedKey === dedupeKey) return;
    lastAutoCompletedKey = dedupeKey;
    let resolvedId = seed.templateId || null;
    if (!resolvedId && seed.templateName && seed.templateType === "0") {
      try {
        const lookup = await sendBg<{ ok?: boolean; templateId?: string | null }>({
          type: "LOOKUP_TEMPLATE_BY_NAME",
          templateName: seed.templateName,
          templateType: seed.templateType
        });
        if (lookup?.ok && lookup.templateId) {
          resolvedId = lookup.templateId;
        }
      } catch {
        // Keep null so we never fabricate an ID
      }
    }
    const isFrag = seed.templateType === "1";
    appendTemplateNextStepCard(
      {
        step: "completed",
        templateType: seed.templateType,
        templateName: seed.templateName,
        visibility: seed.visibility,
        directoryId: seed.directoryId,
        directoryName: seed.directoryName,
        templateId: resolvedId,
        modeNote: seed.modeNote
      },
      isFrag
        ? `🎉 模板片段「**${seed.templateName}**」${seed.modeNote || "已提交成功"}！`
        : `🎉 数据模板「**${seed.templateName}**」${seed.modeNote || "已提交成功"}！接下来你可以直接去创建绑定此模板的数据集：`
    );
  }

  function syncTemplateWizardStepCards(): void {
    if (collapsed) return;
    const ruleCtx = readTemplateRuleConfigContext();
    if (ruleCtx.isRulePage && (activeTemplateDraft || ruleCtx.hasFlowMeta)) {
      const ruleKey = `${ruleCtx.flowDataKey || "noflow"}:${ruleCtx.templateName || activeTemplateDraft?.templateName || ""}`;
      if (lastAutoRuleCardKey !== ruleKey) {
        emitRuleConfigStepCard();
      }
    }

    const edCtx = readTemplateEditorContext();
    if (edCtx.isEditor && !templateApplyInFlight) {
      const flowMeta = readTemplateFlowBasicMeta(edCtx.flowDataKey);
      const guessedName = flowMeta?.templateName || activeTemplateDraft?.templateName || "";
      const editorKey = buildEditorAutoKey(edCtx.flowDataKey, guessedName);
      if (edCtx.widgetCount > 0) {
        lastAutoEditorCardKey = editorKey;
      } else if (lastAutoEditorCardKey !== editorKey && editorAutoCheckKey !== editorKey && editorAutoCheckKey !== "advancing") {
        editorAutoCheckKey = editorKey;
        void (async () => {
          try {
            const settled = await waitForTemplateEditorSettled(1200, 420);
            if (collapsed || templateApplyInFlight || !settled.isEditor) return;
            const latestFlow = readTemplateFlowBasicMeta(settled.flowDataKey);
            const tplType: "0" | "1" = latestFlow?.templateType || settled.editorType || "0";
            const sameAsActive =
              Boolean(activeTemplateDraft) &&
              (!latestFlow?.templateName ||
                activeTemplateDraft!.templateName.trim() === latestFlow.templateName.trim());
            const tplName =
              latestFlow?.templateName ||
              (sameAsActive ? activeTemplateDraft?.templateName : "") ||
              (tplType === "1" ? "未命名模板片段" : "未命名数据模板");
            const finalKey = buildEditorAutoKey(settled.flowDataKey, tplName);
            if (settled.widgetCount > 0) {
              lastAutoEditorCardKey = finalKey;
              return;
            }
            if (lastAutoEditorCardKey === finalKey || lastAutoEditorCardKey === editorKey) return;
            const lastMsg = chatHistory[chatHistory.length - 1];
            const lastCard = lastMsg?.cards?.find((c) => c.kind === "template_next_step");
            if (lastCard) {
              const lcd = lastCard.data as unknown as TemplateNextStepCardData;
              if (
                lcd.step === "editor_empty" &&
                buildEditorAutoKey(lcd.flowDataKey || null, lcd.templateName || "") === finalKey
              ) {
                lastAutoEditorCardKey = finalKey;
                return;
              }
            }
            const desc = latestFlow?.templateDescription || (sameAsActive ? activeTemplateDraft?.templateDescription : "");
            const dirId = latestFlow?.directoryId || (sameAsActive ? activeTemplateDraft?.directoryId : "");
            const dirName = sameAsActive ? activeTemplateDraft?.directoryName : "";
            const vis: "0" | "1" = latestFlow?.visibility || (sameAsActive ? activeTemplateDraft?.visibility : undefined) || "1";
            const seedIr: TemplateDesignDraftIR =
              sameAsActive && activeTemplateDraft
                ? {
                    ...activeTemplateDraft,
                    templateType: tplType,
                    templateName: tplName,
                    visibility: vis,
                    ...(desc ? { templateDescription: desc } : {}),
                    ...(dirId && tplType === "0" ? { directoryId: dirId } : {})
                  }
                : tplType === "1"
                  ? {
                      templateType: "1",
                      templateName: tplName,
                      visibility: vis,
                      isConsent: "1",
                      ...(desc ? { templateDescription: desc } : {}),
                      templatePart: { id: "templatePart", label: "模板片段", fields: [] }
                    }
                  : {
                      templateType: "0",
                      templateName: tplName,
                      visibility: vis,
                      isConsent: "1",
                      ...(desc ? { templateDescription: desc } : {}),
                      ...(dirId ? { directoryId: dirId } : {}),
                      ...(dirName ? { directoryName: dirName } : {}),
                      object: { id: "object", label: "对象", fields: [] },
                      operations: [],
                      results: []
                    };
            activeTemplateDraft = seedIr;
            emitEditorStepCard(seedIr, "detected", settled);
          } finally {
            if (editorAutoCheckKey === editorKey) editorAutoCheckKey = "";
          }
        })();
      }
    }
    if ((ruleCtx.isRulePage || edCtx.isEditor) && activeTemplateDraft) {
      const succ = detectVisibleTemplateSuccessDialog();
      if (succ.open) {
        const doneKey = `${edCtx.flowDataKey || ruleCtx.flowDataKey || "done"}:${activeTemplateDraft.templateName}:${succ.message}`;
        if (lastAutoCompletedKey !== doneKey) {
          void emitCompletedStepCard(
            {
              templateType: activeTemplateDraft.templateType,
              templateName: activeTemplateDraft.templateName,
              visibility: activeTemplateDraft.visibility,
              directoryId: activeTemplateDraft.directoryId,
              directoryName: activeTemplateDraft.directoryName,
              templateId: ruleCtx.draftId || readCurrentEditorDraftId(),
              modeNote: succ.message
            },
            doneKey
          );
        }
      }
    }
    syncDatasetCreatePrompt();
  }

  function startDatasetDesignFromMeta(meta: {
    templateId?: string | null;
    templateName?: string;
    directoryId?: string;
    directoryName?: string;
    templateDescription?: string;
    fileName?: string;
  }): void {
    if (busy && commitActiveStreamBeforeAction) commitActiveStreamBeforeAction();
    if (busy) return;
    const prompt = buildDatasetDesignPromptFromTemplate(meta);
    activeDatasetDraft = null;
    appendChatEntry({
      id: createPrefixedId("msg"),
      role: "user",
      text: prompt,
      timestamp: Date.now()
    });
    runMultiAgentTurn({
      intent: "design_dataset",
      prompt,
      fileReport: currentFileReport,
      activeTemplateDraft,
      activeDatasetDraft: null
    });
  }

  function syncDatasetCreatePrompt(): void {
    if (collapsed) return;
    const dsCtx = readDatasetCreatePageContext();
    if (!dsCtx.isCreateDatasetPage) return;
    const hasTplContext = Boolean(dsCtx.templateId || activeTemplateDraft?.templateType === "0");
    if (!hasTplContext) return;
    const baseKey = dsCtx.templateId || `draft:${activeTemplateDraft?.templateName || ""}`;
    if (lastAutoDatasetGuideKey === baseKey || datasetGuideCheckKey === baseKey) return;

    const emitGuide = (ctx: ReturnType<typeof readDatasetCreatePageContext>) => {
      if (collapsed || !ctx.isCreateDatasetPage) return;
      if (lastAutoDatasetGuideKey === baseKey) return;
      const lastMsg = chatHistory[chatHistory.length - 1];
      const existingCard = lastMsg?.cards?.find(
        (c) => c.kind === "dataset_next_step" || c.kind === "dataset_design_draft"
      );
      if (existingCard) {
        const ed = existingCard.data as Record<string, unknown>;
        const prevTplId =
          existingCard.kind === "dataset_design_draft"
            ? String((ed.ir as DatasetDesignDraftIR | undefined)?.templateId || "")
            : String(ed.templateId || "");
        if (ctx.templateId && prevTplId === ctx.templateId) {
          lastAutoDatasetGuideKey = baseKey;
          return;
        }
      }
      lastAutoDatasetGuideKey = baseKey;
      const matchActiveTpl = activeTemplateDraft?.templateType === "0" ? activeTemplateDraft : null;
      const tplName = ctx.templateName || matchActiveTpl?.templateName || "";
      const dirId = ctx.directoryId || matchActiveTpl?.directoryId || "";
      const dirName = ctx.directoryName || matchActiveTpl?.directoryName || "";
      const guideData: DatasetNextStepCardData = {
        step: "ready_to_design",
        templateId: ctx.templateId || null,
        templateName: tplName,
        directoryId: dirId,
        directoryName: dirName,
        templateDescription: matchActiveTpl?.templateDescription,
        pendingFileName: pendingAttachments[0]?.filename || currentFileReport?.filename
      };
      appendChatEntry({
        id: createPrefixedId("msg"),
        role: "assistant",
        agentName: "模板与数据集创建 Agent",
        text: `已进入「**创建数据集**」页${tplName ? `（模板：**${tplName}**）` : ""}。可以点下方按钮让我自动检索科学/产品分类与标签并起草数据集信息：`,
        cards: [
          {
            kind: "dataset_next_step",
            title: "AI 辅助创建数据集",
            data: guideData as unknown as Record<string, unknown>
          }
        ],
        timestamp: Date.now()
      });
    };

    if (dsCtx.templateId && !dsCtx.templateName && activeTemplateDraft?.templateType !== "0") {
      datasetGuideCheckKey = baseKey;
      window.setTimeout(() => {
        if (datasetGuideCheckKey === baseKey) datasetGuideCheckKey = "";
        emitGuide(readDatasetCreatePageContext());
      }, 520);
      return;
    }
    emitGuide(dsCtx);
  }

  async function handleSavePlatformTemplate(
    ir: TemplateDesignDraftIR,
    controls: { statusEl: HTMLElement; buttonEl: HTMLButtonElement; cardEl: HTMLElement }
  ): Promise<void> {
    const { statusEl, buttonEl, cardEl } = controls;
    const setStatus = (kind: "" | "ok" | "warn" | "err", text: string) => {
      statusEl.hidden = false;
      statusEl.className = `nav-status-line ${kind}`.trim();
      statusEl.textContent = text;
    };

    const isFrag = ir.templateType === "1";
    const isEdit = Boolean(ir.templateId);
    const isPublic = ir.visibility === "0";
    const kindLabel = isFrag ? "模板片段" : "数据模板";

    if (!ir.templateName.trim()) {
      setStatus("warn", `请先填写${kindLabel}名称。`);
      return;
    }
    if (!isFrag && !ir.directoryId) {
      setStatus("warn", "请先选择一个一级「模板标签」后再直建。");
      return;
    }

    // Built-in tiered confirmation gate:
    // - L1 (single-click): creating a brand-new private template/fragment from the visible draft card
    // - L2 (#ask-dock): creating a public template (enters review queue) OR updating an existing template
    if (isEdit || isPublic) {
      const details: Array<{ label: string; value: string }> = [
        { label: `${kindLabel}名称`, value: ir.templateName.trim() },
        ...(isEdit && ir.templateId ? [{ label: "原模板 ID", value: ir.templateId }] : []),
        { label: "可见范围", value: isPublic ? "公开（提交后进入平台审核流）" : "私有（仅本人立即可用）" },
        ...(!isFrag && (ir.directoryName || ir.directoryId)
          ? [{ label: "模板标签", value: ir.directoryName || ir.directoryId || "" }]
          : []),
        ...(!isFrag ? [{ label: "数据量规则", value: "默认按整个模板计入（statisticScope=1）" }] : [])
      ];
      const confirmed = await confirmDock.ask<boolean>({
        title: isEdit ? `确认保存${kindLabel}修改？` : `确认直建公开${kindLabel}并提审？`,
        badge: isEdit ? "修改保存" : "公开 · 提审",
        tone: "warn",
        details,
        footnote: isEdit
          ? "提交后将直接更新原模板结构与元信息；如需拖拽微调可改点「填入页面编辑器微调」。"
          : "公开模板提交后将进入平台审核队列；如只想自己先测试，可在卡片上切回「私有」后一键直建。",
        options: [
          {
            value: true,
            label: isEdit ? `确认保存${kindLabel}修改` : `确认创建公开${kindLabel}并提审`,
            description: isEdit ? "调用 POST /dynamics/template/update 保存修改" : "调用 POST /dynamics/template/add 立即提交",
            recommended: true,
            tone: "primary"
          },
          {
            value: false,
            label: "返回继续修改",
            description: "不提交，留在草案卡片中调整"
          }
        ],
        cancelValue: false
      });
      if (!confirmed) return;
    }

    buttonEl.disabled = true;
    setStatus("", isEdit ? `正在保存${kindLabel}修改…` : `正在前往页面展示自动填充并直建${kindLabel}…`);
    const vis = beginVisualAutomationTask(
      isEdit ? `Agent 正在更新${kindLabel}…` : `Agent 正在前往「模板创建」自动填充…`,
      ir.templateName.trim()
    );
    try {
      // Visually jump to /create-template-manage and animate Step 1 -> Editor canvas injection
      // before reliable official API save (only when safe to SPA-navigate without disturbing uploads).
      if (!isEdit && shouldAllowAutoVisualNav({ hasActiveTransfer: hasActiveLocalTransferOrBatch() })) {
        let visualIr = structuredClone(ir);
        if (visualIr.templateType === "0" && (visualIr.directoryId || visualIr.directoryName)) {
          const resolved = await sendBg<{
            ok?: boolean;
            tag?: { id: string; name: string; label: string } | null;
          }>({
            type: "RESOLVE_TEMPLATE_TAG",
            directoryId: visualIr.directoryId,
            directoryName: visualIr.directoryName
          }).catch(() => null);
          if (resolved?.ok && resolved.tag) {
            visualIr = { ...visualIr, directoryId: resolved.tag.id, directoryName: resolved.tag.name };
          }
        }
        templateApplyInFlight = true;
        try {
          const tourRes = await runTemplateDesignApplyFlow(visualIr, {
            visual: vis,
            spaOnly: true,
            waitForRecoveryMs: 420,
            onProgress: (msg) => setStatus("", msg)
          });
          if (tourRes.aborted || vis.aborted) {
            buttonEl.disabled = false;
            setStatus("warn", "已手动停止页面自动操作，未向服务器提交模板。");
            return;
          }
          if (!tourRes.ok) {
            vis.clearSpotlight();
            vis.step(
              tourRes.note.includes("超时")
                ? "页面加载较慢，已切换为官方接口稳妥直建…"
                : "页面展示遇到提示，改用官方接口稳妥直建…"
            );
          } else {
            vis.clearSpotlight();
            vis.step("页面控件已展示就绪，正在调用官方接口正式入库…");
          }
        } finally {
          templateApplyInFlight = false;
          refreshPageSyncBar();
        }
      } else {
        vis.step(isEdit ? `正在调用官方接口保存${kindLabel}修改…` : `正在调用官方接口创建${kindLabel}…`);
      }

      if (vis.aborted) {
        buttonEl.disabled = false;
        setStatus("warn", "已手动停止，未向服务器提交模板。");
        return;
      }

      setStatus("", isEdit ? `正在保存${kindLabel}修改…` : `正在提交${kindLabel}入库…`);
      const res = await sendBg<{
        ok: boolean;
        isUpdate?: boolean;
        templateId?: string | null;
        templateName?: string;
        templateType?: "0" | "1";
        visibility?: "0" | "1";
        directoryId?: string;
        directoryName?: string;
        message?: string;
      }>({
        type: "SAVE_PLATFORM_TEMPLATE",
        draft: ir,
        statisticScope: "1"
      });
      if (!res?.ok) {
        buttonEl.disabled = false;
        const errText = res?.message || `${isEdit ? "修改" : "创建"}${kindLabel}失败，请稍后重试。`;
        vis.finish("warn", errText.slice(0, 64), 3200);
        setStatus("err", errText);
        return;
      }

      const finalId = res.templateId || ir.templateId || null;
      const msgId = cardEl.closest<HTMLElement>(".msg")?.dataset.msgId || "";
      const entry = msgId ? chatHistory.find((m) => m.id === msgId) : undefined;
      const targetCard = entry?.cards?.find((c) => c.kind === "template_design_draft");
      if (targetCard) {
        targetCard.data = {
          ...targetCard.data,
          ir: { ...ir, ...(finalId ? { templateId: finalId } : {}) },
          savedTemplateId: finalId || "saved"
        };
        cardEl.replaceWith(renderActionCard(targetCard, buildCardCallbacks()));
      } else {
        setStatus("ok", res.message || `${kindLabel}${isEdit ? "修改" : "创建"}成功！`);
      }

      activeTemplateDraft = null;
      const nextStep: TemplateNextStepCardData = {
        step: "completed",
        templateType: res.templateType || ir.templateType,
        templateName: res.templateName || ir.templateName,
        templateDescription: ir.templateDescription,
        visibility: res.visibility || ir.visibility,
        directoryId: res.directoryId || ir.directoryId,
        directoryName: res.directoryName || ir.directoryName,
        templateId: finalId,
        isUpdateMode: Boolean(res.isUpdate || isEdit)
      };

      if (shouldAllowAutoVisualNav({ hasActiveTransfer: hasActiveLocalTransferOrBatch() })) {
        const dest = resolveTemplateResultRoute(ir);
        vis.step(`${kindLabel}已入库，正在跳转至「${dest.title}」查看…`);
        await navigateInPlatform(dest.routePath, {
          spaOnly: true,
          waitForReady: true,
          visual: vis,
          readyTimeoutMs: 4000,
          arrivalSettleMs: 0
        }).catch(() => null);
        refreshPageSyncBar();
        window.setTimeout(() => refreshPageSyncBar(), VISUAL_NAV_SETTLE_DELAY_MS);
        vis.finish("ok", `${kindLabel}「${nextStep.templateName}」已生效，已跳转至「${dest.title}」`);
      } else {
        vis.finish("ok", `${kindLabel}「${nextStep.templateName}」已生效`);
      }

      appendChatEntry({
        id: createPrefixedId("msg"),
        role: "assistant",
        agentName: "模板设计与生成 Agent",
        text: isEdit
          ? `✅ ${kindLabel}「**${nextStep.templateName}**」${finalId ? `（ID: \`${finalId}\`）` : ""}修改已保存！`
          : `🎉 ${kindLabel}「**${nextStep.templateName}**」${finalId ? `（ID: \`${finalId}\`）` : ""}已一键创建${
              nextStep.visibility === "0" ? "并提交审核" : "并立即生效"
            }！接下来可以直接绑定该模板创建数据集：`,
        cards: [
          {
            kind: "template_next_step",
            title: isEdit ? `${kindLabel}修改完成` : `${kindLabel}创建完成`,
            data: nextStep as unknown as Record<string, unknown>
          }
        ],
        timestamp: Date.now()
      });
      persistHistory();
    } catch (err) {
      buttonEl.disabled = false;
      const errText = `${isEdit ? "修改" : "创建"}${kindLabel}异常：${err instanceof Error ? err.message : "未知错误"}`;
      vis.finish("warn", errText.slice(0, 64), 3200);
      setStatus("err", errText);
    }
  }

  async function handleExecutePlatformAction(
    action: PlatformActionCardData,
    controls: { statusEl: HTMLElement; buttonEl: HTMLButtonElement; cardEl: HTMLElement }
  ): Promise<void> {
    const { statusEl, buttonEl, cardEl } = controls;
    const setStatus = (kind: "" | "ok" | "warn" | "err", text: string) => {
      statusEl.hidden = false;
      statusEl.className = `nav-status-line ${kind}`.trim();
      statusEl.textContent = text;
    };

    if (action.riskLevel !== "L1") {
      const isDanger = action.riskLevel === "L2_danger";
      const confirmed = await confirmDock.ask<boolean>({
        title: `二次确认：${action.title}`,
        badge: isDanger ? "高危操作" : "受控操作",
        tone: isDanger ? "danger" : "warn",
        description: action.summary,
        details: action.details,
        footnote: action.warningNote || "请再次核对目标名称与完整 19 位 ID 后确认执行。",
        options: [
          {
            value: true,
            label: `确认${action.confirmButtonLabel}`,
            description: isDanger ? "立即向平台发送不可逆/高风险状态变更请求" : "立即向平台发送状态变更请求",
            tone: isDanger ? "danger" : "primary"
          },
          {
            value: false,
            label: "取消，暂不执行",
            description: "保持当前平台状态不变",
            recommended: true
          }
        ],
        cancelValue: false
      });
      if (!confirmed) return;
    }

    buttonEl.disabled = true;
    setStatus("", `正在执行「${action.title}」…`);
    try {
      const res = await sendBg<{ ok: boolean; message?: string; code?: string }>({
        type: "EXECUTE_PLATFORM_ACTION",
        action
      });
      const msgId = cardEl.closest<HTMLElement>(".msg")?.dataset.msgId || "";
      const entry = msgId ? chatHistory.find((m) => m.id === msgId) : undefined;
      const targetCard = entry?.cards?.find(
        (c) => c.kind === "platform_action" && (c.data as { actionId?: string }).actionId === action.actionId
      );

      if (!res?.ok) {
        buttonEl.disabled = false;
        const errMsg = res?.message || `执行「${action.title}」失败，请稍后重试。`;
        if (targetCard) {
          targetCard.data = { ...targetCard.data, status: "failed", statusMessage: errMsg };
          persistHistory();
        }
        setStatus("err", errMsg);
        return;
      }

      const okMsg = res.message || `「${action.title}」已执行成功。`;
      if (targetCard) {
        targetCard.data = { ...targetCard.data, status: "executed", statusMessage: okMsg };
        cardEl.replaceWith(renderActionCard(targetCard, buildCardCallbacks()));
      } else {
        setStatus("ok", okMsg);
      }
      persistHistory();

      // Automatically navigate SPA to the affected management view so the user sees the change live
      const dest = resolveActionResultRoute(action);
      if (dest && shouldAllowAutoVisualNav({ hasActiveTransfer: hasActiveLocalTransferOrBatch() })) {
        const navRes = await navigateInPlatform(dest.routePath, {
          spaOnly: true,
          waitForReady: true,
          readyTimeoutMs: 4000,
          arrivalSettleMs: 0
        }).catch(() => null);
        refreshPageSyncBar();
        window.setTimeout(() => refreshPageSyncBar(), VISUAL_NAV_SETTLE_DELAY_MS);
        showVisualHudNotice(
          "ok",
          navRes?.ok
            ? `${action.title}已完成，已定位至「${dest.title}」`
            : okMsg.slice(0, 58)
        );
      } else {
        showVisualHudNotice("ok", okMsg.slice(0, 58));
      }
    } catch (err) {
      buttonEl.disabled = false;
      setStatus("err", `执行异常：${err instanceof Error ? err.message : "未知错误"}`);
    }
  }

  async function handleUploadPrepublishFile(
    file: File,
    action: PlatformActionCardData,
    controls: { statusEl: HTMLElement; buttonEl: HTMLButtonElement; cardEl: HTMLElement }
  ): Promise<void> {
    const { statusEl, buttonEl, cardEl } = controls;
    const setStatus = (kind: "" | "ok" | "warn" | "err", text: string) => {
      statusEl.hidden = false;
      statusEl.className = `nav-status-line ${kind}`.trim();
      statusEl.textContent = text;
    };
    if (file.size > 30 * 1024 * 1024) {
      setStatus("err", "评价表附件不能超过 30 MB。");
      return;
    }
    buttonEl.disabled = true;
    setStatus("", `正在上传「${file.name}」…`);
    try {
      const buf = new Uint8Array(await file.arrayBuffer());
      const res = await sendBg<{
        ok: boolean;
        fileName?: string | null;
        url?: string | null;
        originalFilename?: string | null;
        message?: string;
      }>({
        type: "UPLOAD_FORM_ATTACHMENT",
        fileName: file.name,
        mimeType: file.type || "application/octet-stream",
        base64: uint8ArrayToBase64(buf),
        targetType: "template"
      });
      if (!res?.ok || !(res.url || res.fileName)) {
        buttonEl.disabled = false;
        setStatus("err", res?.message || "上传专家评价表失败，请重试。");
        return;
      }
      const nextFiles = [
        ...(Array.isArray(action.uploadedFiles) ? action.uploadedFiles : []),
        {
          fileName: res.originalFilename || file.name,
          fileUrl: res.url || res.fileName || ""
        }
      ];
      const msgId = cardEl.closest<HTMLElement>(".msg")?.dataset.msgId || "";
      const entry = msgId ? chatHistory.find((m) => m.id === msgId) : undefined;
      const targetCard = entry?.cards?.find(
        (c) => c.kind === "platform_action" && (c.data as { actionId?: string }).actionId === action.actionId
      );
      if (targetCard) {
        targetCard.data = {
          ...targetCard.data,
          uploadedFiles: nextFiles,
          statusMessage: `已上传评价表「${file.name}」，现在可以点击下方按钮提交模板预发布。`
        };
        cardEl.replaceWith(renderActionCard(targetCard, buildCardCallbacks()));
      } else {
        buttonEl.disabled = false;
        setStatus("ok", `已上传评价表「${file.name}」。`);
      }
      persistHistory();
    } catch (err) {
      buttonEl.disabled = false;
      setStatus("err", `上传评价表异常：${err instanceof Error ? err.message : "未知错误"}`);
    }
  }

  async function handleDatasetExportAction(
    op: "start" | "refresh_parts" | "pause" | "resume" | "cancel" | "download_part",
    exportData: DatasetExportCardData,
    controls: {
      statusEl: HTMLElement;
      buttonEl: HTMLButtonElement;
      cardEl: HTMLElement;
      partNo?: number;
      fileName?: string;
    }
  ): Promise<void> {
    const { statusEl, buttonEl, cardEl } = controls;
    const ownerSessionId = activeSessionId;
    const initialMsgId = cardEl.closest<HTMLElement>(".msg")?.dataset.msgId || "";
    const setStatus = (kind: "" | "ok" | "warn" | "err", text: string) => {
      if (!statusEl.isConnected) return;
      statusEl.hidden = false;
      statusEl.className = `nav-status-line ${kind}`.trim();
      statusEl.textContent = text;
    };

    const resolveExportCardTarget = (): {
      msgId: string;
      targetCard: AgentActionCard | undefined;
    } => {
      const findMatchingCard = (entry: ChatMessageEntry | undefined): AgentActionCard | undefined =>
        entry?.cards?.find(
          (c) =>
            c.kind === "dataset_export" &&
            (c.data as { exportId?: string }).exportId === exportData.exportId
        );
      if (initialMsgId) {
        const entry = chatHistory.find((m) => m.id === initialMsgId);
        const found = findMatchingCard(entry);
        if (found) return { msgId: initialMsgId, targetCard: found };
      }
      for (const entry of chatHistory) {
        const found = findMatchingCard(entry);
        if (found) return { msgId: entry.id, targetCard: found };
      }
      return { msgId: initialMsgId, targetCard: undefined };
    };

    const updateExportCard = (patch: Partial<DatasetExportCardData>) => {
      if (ownerSessionId !== activeSessionId) return;
      const { msgId, targetCard } = resolveExportCardTarget();
      if (targetCard) {
        targetCard.data = { ...targetCard.data, ...patch };
        const liveCard =
          (msgId && exportData.exportId
            ? messagesEl.querySelector<HTMLElement>(
                `.msg[data-msg-id="${CSS.escape(msgId)}"] .exp-card[data-export-id="${CSS.escape(exportData.exportId)}"]`
              )
            : null) ||
          (msgId
            ? messagesEl.querySelector<HTMLElement>(
                `.msg[data-msg-id="${CSS.escape(msgId)}"] .exp-card`
              )
            : null);
        const nextEl = renderActionCard(targetCard, buildCardCallbacks());
        if (liveCard) liveCard.replaceWith(nextEl);
        else if (cardEl.isConnected) cardEl.replaceWith(nextEl);
        persistHistory();
      } else if (patch.statusMessage) {
        setStatus(patch.status === "failed" ? "err" : "ok", patch.statusMessage);
      }
    };

    if (op === "start") {
      if (!exportData.includeData) {
        const ok = await confirmDock.ask<boolean>({
          title: "确认仅导出附件？",
          badge: "官方导出提醒",
          tone: "warn",
          description: "未勾选「包含数据内容」，仅导出附件的压缩包无法重新导入平台，是否继续？",
          options: [
            { value: true, label: "继续仅导出附件", tone: "primary" },
            { value: false, label: "返回勾选数据内容", recommended: true }
          ],
          cancelValue: false
        });
        if (!ok) return;
      }
      buttonEl.disabled = true;
      setStatus("", "正在提交官方异步分卷导出任务…");
      try {
        const res = await sendBg<{
          ok: boolean;
          taskId?: string;
          estimatedPartCount?: number | null;
          message?: string;
        }>({
          type: "START_DATASET_EXPORT",
          datasetId: exportData.datasetId,
          format: exportData.format,
          templateType: exportData.templateType,
          includeData: exportData.includeData,
          includeAttachments: exportData.includeAttachments
        });
        if (!res?.ok || !res.taskId) {
          buttonEl.disabled = false;
          setStatus("err", res?.message || "启动官方导出任务失败。");
          return;
        }
        const taskId = res.taskId;
        updateExportCard({
          taskId,
          status: "running",
          ...(res.estimatedPartCount != null
            ? { precheck: { ...exportData.precheck, estimatedPartCount: res.estimatedPartCount } }
            : {}),
          statusMessage: `导出任务 ${taskId} 已启动，正在自动拉取分卷进度…`
        });
        // Gently poll initial sealing status (up to 6 ticks × 2.5s) so small/medium exports show volumes immediately
        const pollInitial = async (attempt: number) => {
          if (ownerSessionId !== activeSessionId) return;
          const pRes = await sendBg<{
            ok: boolean;
            taskStatus?: string | null;
            parts?: DatasetExportPartItem[];
            message?: string;
          }>({ type: "GET_DATASET_EXPORT_PARTS", taskId }).catch(() => null);
          if (ownerSessionId !== activeSessionId) return;
          if (!pRes?.ok) return;
          const st = String(pRes.taskStatus || "").toUpperCase();
          const parts = Array.isArray(pRes.parts) ? pRes.parts : [];
          const nextStatus: DatasetExportCardData["status"] =
            st === "COMPLETED" || st === "5" || st === "SUCCESS"
              ? "completed"
              : st === "FAILED" || st === "6" || st === "8"
                ? "failed"
                : st === "CANCELLED" || st === "7"
                  ? "cancelled"
                  : st === "PAUSED" || st === "9"
                    ? "paused"
                    : "running";
          updateExportCard({
            taskId,
            status: nextStatus,
            parts,
            statusMessage:
              nextStatus === "completed"
                ? `打包完成，共 ${parts.length} 个分卷可下载。`
                : parts.length > 0
                  ? `已封卷 ${parts.length} 个（任务状态：${pRes.taskStatus || "打包中"}），可边打包边下载。`
                  : `服务端正在分卷打包（任务 ${taskId}），可稍后点击「刷新分卷列表」。`
          });
          if (nextStatus === "running" && attempt < 6) {
            window.setTimeout(() => void pollInitial(attempt + 1), 2500);
          }
        };
        window.setTimeout(() => void pollInitial(1), 1500);
      } catch (err) {
        buttonEl.disabled = false;
        setStatus("err", `创建导出任务异常：${err instanceof Error ? err.message : "未知错误"}`);
      }
      return;
    }

    if (op === "refresh_parts" && exportData.taskId) {
      buttonEl.disabled = true;
      setStatus("", "正在刷新分卷列表…");
      try {
        const res = await sendBg<{
          ok: boolean;
          taskStatus?: string | null;
          parts?: DatasetExportPartItem[];
          message?: string;
        }>({ type: "GET_DATASET_EXPORT_PARTS", taskId: exportData.taskId });
        if (!res?.ok) {
          buttonEl.disabled = false;
          setStatus("err", res?.message || "刷新分卷列表失败。");
          return;
        }
        const st = String(res.taskStatus || "").toUpperCase();
        const parts = Array.isArray(res.parts) ? res.parts : [];
        const nextStatus: DatasetExportCardData["status"] =
          st === "COMPLETED" || st === "5" || st === "SUCCESS"
            ? "completed"
            : st === "FAILED" || st === "6" || st === "8"
              ? "failed"
              : st === "CANCELLED" || st === "7"
                ? "cancelled"
                : st === "PAUSED" || st === "9"
                  ? "paused"
                  : parts.length > 0 && exportData.precheck?.estimatedPartCount === parts.length
                    ? "completed"
                    : "running";
        updateExportCard({
          status: nextStatus,
          parts,
          statusMessage:
            parts.length > 0
              ? `已获取 ${parts.length} 个可下载分卷${res.taskStatus ? `（状态：${res.taskStatus}）` : ""}。`
              : `暂无已封卷分卷（状态：${res.taskStatus || "排队/打包中"}），请稍后再点刷新。`
        });
      } catch (err) {
        buttonEl.disabled = false;
        setStatus("err", `刷新分卷异常：${err instanceof Error ? err.message : "未知错误"}`);
      }
      return;
    }

    if ((op === "pause" || op === "resume") && exportData.taskId) {
      buttonEl.disabled = true;
      const paused = op === "pause";
      try {
        const res = await sendBg<{ ok: boolean; message?: string }>({
          type: "PAUSE_DATASET_EXPORT",
          taskId: exportData.taskId,
          paused
        });
        if (!res?.ok) {
          buttonEl.disabled = false;
          setStatus("err", res?.message || "操作失败。");
          return;
        }
        updateExportCard({
          status: paused ? "paused" : "running",
          statusMessage: res.message || (paused ? "已暂停导出任务。" : "已恢复导出任务。")
        });
      } catch (err) {
        buttonEl.disabled = false;
        setStatus("err", `导出控制异常：${err instanceof Error ? err.message : "未知错误"}`);
      }
      return;
    }

    if (op === "cancel" && exportData.taskId) {
      const ok = await confirmDock.ask<boolean>({
        title: "确认取消官方导出任务？",
        badge: `任务 ${exportData.taskId}`,
        tone: "danger",
        description: `取消后服务端将停止打包「${exportData.datasetName}」的剩余分卷。`,
        options: [
          { value: true, label: "确认取消导出任务", tone: "danger" },
          { value: false, label: "保留当前导出任务", recommended: true }
        ],
        cancelValue: false
      });
      if (!ok) return;
      buttonEl.disabled = true;
      try {
        const res = await sendBg<{ ok: boolean; message?: string }>({
          type: "CANCEL_DATASET_EXPORT",
          taskId: exportData.taskId
        });
        if (!res?.ok) {
          buttonEl.disabled = false;
          setStatus("err", res?.message || "取消任务失败。");
          return;
        }
        updateExportCard({
          status: "cancelled",
          statusMessage: res.message || "官方导出任务已取消。"
        });
      } catch (err) {
        buttonEl.disabled = false;
        setStatus("err", `取消导出任务异常：${err instanceof Error ? err.message : "未知错误"}`);
      }
      return;
    }

    if (op === "download_part" && exportData.taskId && controls.partNo) {
      buttonEl.disabled = true;
      setStatus("", `正在下载第 ${controls.partNo} 卷…`);
      try {
        const res = await sendBg<{
          ok: boolean;
          fileName?: string;
          mimeType?: string;
          base64?: string;
          byteLength?: number;
          cachedArtifact?: DownloadArtifactMeta;
          message?: string;
        }>({
          type: "DOWNLOAD_DATASET_EXPORT_PART",
          taskId: exportData.taskId,
          partNo: controls.partNo,
          fileName: controls.fileName
        });
        if (res?.ok && res.cachedArtifact) {
          handleDownloadCachedArtifact(res.cachedArtifact, statusEl, buttonEl);
          return;
        }
        buttonEl.disabled = false;
        if (!res?.ok || !res.base64) {
          setStatus("err", res?.message || `第 ${controls.partNo} 卷下载失败。`);
          return;
        }
        const raw = base64ToUint8Array(res.base64);
        const safeBytes = new Uint8Array(raw.byteLength);
        safeBytes.set(raw);
        const blob = new Blob([safeBytes.buffer], { type: res.mimeType || "application/octet-stream" });
        const fname = res.fileName || controls.fileName || `export_${exportData.taskId}_part${controls.partNo}.zip`;
        triggerBrowserBlobDownload(blob, fname);
        setStatus("ok", `已开始保存「${fname}」（${((res.byteLength || blob.size) / 1024).toFixed(1)} KB）。`);
      } catch (err) {
        buttonEl.disabled = false;
        setStatus("err", `下载分卷异常：${err instanceof Error ? err.message : "未知错误"}`);
      }
    }
  }

  async function handleCreatePlatformDataset(
    ir: DatasetDesignDraftIR,
    controls: { statusEl: HTMLElement; buttonEl: HTMLButtonElement; cardEl: HTMLElement }
  ): Promise<void> {
    const { statusEl, buttonEl, cardEl } = controls;
    const setStatus = (kind: "" | "ok" | "warn" | "err", text: string) => {
      statusEl.hidden = false;
      statusEl.className = `nav-status-line ${kind}`.trim();
      statusEl.textContent = text;
    };

    const checked = normalizeDatasetDraftIR(ir);
    if (!checked.ok) {
      setStatus("warn", checked.errors.join(" "));
      return;
    }
    const d = checked.normalized;
    const isEdit = Boolean(d.datasetId);
    const visLabel = DATASET_VISIBILITY_META[d.dataVisibility]?.label || d.dataVisibility;
    const details = [
      ...(isEdit && d.datasetId ? [{ label: "数据集 ID", value: d.datasetId }] : []),
      { label: "数据集名称", value: d.datasetName },
      { label: "数据级别", value: `${visLabel}（${DATASET_VISIBILITY_META[d.dataVisibility]?.shortDesc || ""}）` },
      ...(d.dataVisibility === "2"
        ? [{ label: "审核员权限", value: d.isConsent === "1" ? "不同意查看全部数据" : "同意查看样例及全部数据" }]
        : []),
      { label: "绑定模板", value: `${d.templateName} (${d.templateId})` },
      { label: "科学分类", value: d.catalogItems.map((c) => c.fullPath).join("；") },
      { label: "产品分类", value: d.industryClassificationItems.map((p) => p.fullPath).join("；") },
      ...(d.selectedTagsData.length > 0
        ? [{ label: "数据集标签", value: d.selectedTagsData.map((t) => t.tagName).join("、") }]
        : [])
    ];
    const confirmed = await confirmDock.ask<boolean>({
      title: isEdit ? "确认保存数据集修改？" : "确认创建数据集？",
      badge: isEdit ? `修改 · ${visLabel}` : visLabel,
      tone: isEdit || d.dataVisibility === "2" ? "warn" : "primary",
      details,
      footnote: isEdit
        ? "提交后将直接调用平台接口更新该数据集元信息（原有封面与已入库数据不受影响）。"
        : "封面留空使用平台默认封面；提交后立即在平台生效（无需审核）。",
      options: [
        {
          value: true,
          label: isEdit ? "确认保存数据集修改" : "确认创建数据集",
          description: isEdit
            ? "立即调用 POST /dynamics/dataset/update 保存修改"
            : "立即调用平台官方接口保存并生成 datasetId",
          recommended: true,
          tone: "primary"
        },
        {
          value: false,
          label: "返回继续修改",
          description: "不提交，留在当前草案卡片核对或对话调整"
        }
      ],
      cancelValue: false
    });
    if (!confirmed) return;

    buttonEl.disabled = true;
    setStatus("", isEdit ? "正在前往页面展示数据集修改…" : "正在前往「创建数据集」页自动填充表单…");
    const vis = beginVisualAutomationTask(
      isEdit ? "Agent 正在前往页面展示修改数据集…" : "Agent 正在前往「创建数据集」页自动填表…",
      d.datasetName
    );
    try {
      const targetRoute = buildDatasetCreateRoute(d);
      const alreadyOnCreate =
        readDatasetCreatePageContext().isCreateDatasetPage &&
        hasUniqueTargetDomFingerprint("/create/create-data-set");
      if (shouldAllowAutoVisualNav({ hasActiveTransfer: hasActiveLocalTransferOrBatch(), isAlreadyOnTarget: alreadyOnCreate })) {
        let canVisuallyFill = alreadyOnCreate;
        if (!alreadyOnCreate) {
          const nav = await navigateInPlatform(targetRoute, {
            spaOnly: true,
            waitForReady: true,
            visual: vis,
            readyTimeoutMs: VISUAL_NAV_READY_TIMEOUT_MS,
            arrivalSettleMs: VISUAL_NAV_ARRIVAL_SETTLE_MS
          }).catch(() => null);
          if (nav?.aborted || vis.aborted) {
            buttonEl.disabled = false;
            setStatus("warn", "已手动停止页面自动操作，未向服务器提交数据集。");
            return;
          }
          refreshPageSyncBar();
          if (nav?.ok && nav.domReady !== false && !nav.redirectedToLogin) {
            canVisuallyFill = true;
          } else if (nav?.redirectedToLogin) {
            buttonEl.disabled = false;
            vis.finish("warn", "平台登录已失效，请重新登录后再创建数据集", 3200);
            setStatus("warn", "平台登录已失效，请重新登录后再试。");
            return;
          } else {
            vis.clearSpotlight();
            const fallbackDecision = await confirmDock.ask<"api" | "cancel">({
              title: "「创建数据集」表单加载较慢",
              badge: "暂停确认",
              tone: "warn",
              description: "页面表单尚未完全渲染，为避免看着空白表单却完成创建，请选择下一步：",
              options: [
                {
                  value: "api",
                  label: "直接按草案调用官方接口创建并跳转至「我的数据集」",
                  recommended: true,
                  tone: "primary"
                },
                {
                  value: "cancel",
                  label: "暂不提交，待页面加载后重试"
                }
              ],
              cancelValue: "cancel"
            });
            if (fallbackDecision !== "api") {
              buttonEl.disabled = false;
              vis.finish("warn", "已暂停提交，待页面加载完毕后可重试", 2800);
              setStatus("warn", "表单加载较慢，已按你的选择暂停提交。");
              return;
            }
          }
        }
        if (vis.aborted) {
          buttonEl.disabled = false;
          setStatus("warn", "已手动停止页面自动操作，未向服务器提交数据集。");
          return;
        }
        if (canVisuallyFill && hasUniqueTargetDomFingerprint("/create/create-data-set")) {
          let proceedToApiSubmit = false;
          for (let attempt = 0; attempt < 3; attempt++) {
            const fillRes = await fillDatasetCreateFormVisually(d, { visual: vis });
            if (fillRes.aborted || vis.aborted) {
              buttonEl.disabled = false;
              setStatus("warn", "已手动停止页面自动操作，未向服务器提交数据集。");
              return;
            }
            setStatus(fillRes.verification.allRequiredOk ? "" : "warn", fillRes.note);
            if (fillRes.verification.allRequiredOk) {
              proceedToApiSubmit = true;
              break;
            }

            const missingItems = fillRes.verification.missingRequired;
            const missingNames = missingItems.map((m) => m.label).join("、");
            vis.step(`发现 ${missingItems.length} 项必填字段未在页面显示，已暂停提交`, missingNames, "delete");
            const decision = await confirmDock.ask<"retry" | "manual" | "api">({
              title: "部分字段未在页面显示，已暂停提交",
              badge: `缺 ${missingItems.length} 项`,
              tone: "warn",
              description:
                "为避免出现「页面看着没填却已创建成功」的错觉，助手已暂停自动提交。请选择处理方式：",
              details: missingItems.map((m) => ({
                label: m.label,
                value: `预期「${m.expected || "已选"}」 · 当前页面显示「${m.displayed || "空"}」`
              })),
              footnote:
                "常见原因：页面弹窗/下拉加载较慢，或所选模板为刚新建的私有模板尚未出现在当前页下拉列表中。",
              options: [
                {
                  value: "retry",
                  label: "重试自动补填缺失字段",
                  description: "仅补填上述未显示项，已填好的字段保持不变",
                  recommended: true,
                  tone: "primary"
                },
                {
                  value: "manual",
                  label: "留在当前页，由我手动补填后提交",
                  description: "取消本次自动提交，保留页面上已填好的全部内容"
                },
                {
                  value: "api",
                  label: "忽略页面显示差异，直接按草案调用官方接口创建",
                  description: "确认由官方接口按草案精准提交并立即跳转至「我的数据集」"
                }
              ],
              cancelValue: "manual"
            });

            if (decision === "retry") {
              vis.setAccent("edit");
              setStatus("", `正在重试补填缺失字段（${missingNames}）…`);
              continue;
            }
            if (decision === "api") {
              proceedToApiSubmit = true;
              break;
            }
            buttonEl.disabled = false;
            vis.finish("warn", `已暂停提交：请手动补填「${missingNames}」后提交`, 3600);
            setStatus(
              "warn",
              `已暂停自动提交（未显示项：${missingNames}）。你可以在左侧页面补选后自行提交，或再次点击按钮重试。`
            );
            return;
          }

          if (!proceedToApiSubmit) {
            buttonEl.disabled = false;
            vis.finish("warn", "多次重试后仍有必填字段未在页面显示，已暂停自动提交。", 3600);
            setStatus(
              "warn",
              "多次重试后仍有必填字段未显示在页面上，已暂停提交以防误导。请在左侧页面手动补选或重新点击按钮决定是否直调接口。"
            );
            return;
          }
        }
      }

      if (vis.aborted) {
        buttonEl.disabled = false;
        setStatus("warn", "已手动停止，未向服务器提交数据集。");
        return;
      }

      vis.step(isEdit ? "正在调用官方接口保存数据集修改…" : "填表展示完成，正在调用官方接口正式创建数据集…");
      setStatus("", isEdit ? "正在通过平台官方接口保存数据集修改…" : "正在通过平台官方接口创建数据集…");
      const res = await sendBg<{
        ok: boolean;
        isUpdate?: boolean;
        datasetId?: string | null;
        datasetName?: string;
        templateName?: string;
        dataVisibility?: "0" | "1" | "2";
        message?: string;
      }>({
        type: "CREATE_PLATFORM_DATASET",
        draft: d
      });
      if (!res?.ok) {
        buttonEl.disabled = false;
        const errText = res?.message || `${isEdit ? "修改" : "创建"}数据集失败，请稍后重试。`;
        vis.finish("warn", errText.slice(0, 64), 3200);
        setStatus("err", errText);
        return;
      }

      const newId = res.datasetId || d.datasetId || null;
      const msgId = cardEl.closest<HTMLElement>(".msg")?.dataset.msgId || "";
      const entry = msgId ? chatHistory.find((m) => m.id === msgId) : undefined;
      const targetCard = entry?.cards?.find((c) => c.kind === "dataset_design_draft");
      if (targetCard) {
        targetCard.data = {
          ...targetCard.data,
          ir: d,
          createdDatasetId: newId || (isEdit ? "updated" : "created")
        };
        cardEl.replaceWith(renderActionCard(targetCard, buildCardCallbacks()));
      } else {
        setStatus("ok", res.message || `数据集${isEdit ? "修改" : "创建"}成功！`);
      }

      activeDatasetDraft = null;
      const stagedReport = pendingAttachments[0] || currentFileReport;
      const activeLocal = localFileStore.getActiveFile();
      const pendingFileName = stagedReport?.filename || activeLocal?.file.name;
      const pendingFileIdLocal = stagedReport?.fileIdLocal || activeLocal?.id || null;
      const pendingFileKind = stagedReport?.kind || null;
      const doneData: DatasetNextStepCardData = {
        step: "completed",
        datasetId: newId,
        datasetName: res.datasetName || d.datasetName,
        dataVisibility: res.dataVisibility || d.dataVisibility,
        templateId: d.templateId,
        templateName: res.templateName || d.templateName,
        directoryId: d.directoryId,
        directoryName: d.directoryName,
        pendingFileName,
        pendingFileIdLocal,
        pendingFileKind
      };

      if (shouldAllowAutoVisualNav({ hasActiveTransfer: hasActiveLocalTransferOrBatch() })) {
        vis.step("数据集已生效，正在跳转至「我的数据集」查看…");
        await navigateInPlatform("/user-info/data-set", {
          spaOnly: true,
          waitForReady: true,
          visual: vis,
          readyTimeoutMs: 4000,
          arrivalSettleMs: 0
        }).catch(() => null);
        refreshPageSyncBar();
        window.setTimeout(() => refreshPageSyncBar(), VISUAL_NAV_SETTLE_DELAY_MS);
        vis.finish("ok", `数据集「${doneData.datasetName}」已生效，已跳转至「我的数据集」`);
      } else {
        vis.finish("ok", `数据集「${doneData.datasetName}」已生效`);
      }

      appendChatEntry({
        id: createPrefixedId("msg"),
        role: "assistant",
        agentName: "模板与数据集创建 Agent",
        text: isEdit
          ? `✅ 数据集「**${doneData.datasetName}**」${newId ? `（ID: \`${newId}\`）` : ""}修改已保存！`
          : newId
            ? `🎉 数据集「**${doneData.datasetName}**」（ID: \`${newId}\`）已创建并生效！现在可以直接前往上传页上传数据：`
            : `🎉 数据集「**${doneData.datasetName}**」已创建并生效！`,
        cards: [
          {
            kind: "dataset_next_step",
            title: isEdit ? "数据集修改完成" : "数据集创建完成",
            data: doneData as unknown as Record<string, unknown>
          }
        ],
        timestamp: Date.now()
      });
      persistHistory();
    } catch (err) {
      buttonEl.disabled = false;
      const errText = `${isEdit ? "修改" : "创建"}数据集异常：${err instanceof Error ? err.message : "未知错误"}`;
      vis.finish("warn", errText.slice(0, 64), 3200);
      setStatus("err", errText);
    }
  }

  async function handleDatasetNextStepAction(
    action: Parameters<NonNullable<CardCallbacks["onDatasetNextStepAction"]>>[0],
    dsData: DatasetNextStepCardData,
    controls: { statusEl: HTMLElement; buttonEl: HTMLButtonElement; cardEl: HTMLElement }
  ): Promise<void> {
    const { statusEl, buttonEl } = controls;
    const setStatus = (kind: "" | "ok" | "warn" | "err", text: string) => {
      statusEl.hidden = false;
      statusEl.className = `nav-status-line ${kind}`.trim();
      statusEl.textContent = text;
    };
    if (action === "start_ai_design") {
      setStatus("ok", "正在启动模板与数据集创建 Agent（数据集模式）检索分类与标签…");
      startDatasetDesignFromMeta({
        templateId: dsData.templateId,
        templateName: dsData.templateName,
        directoryId: dsData.directoryId,
        directoryName: dsData.directoryName,
        templateDescription: dsData.templateDescription,
        fileName: dsData.pendingFileName || pendingAttachments[0]?.filename || currentFileReport?.filename
      });
      return;
    }
    if (action === "upload_staged_file") {
      if (!dsData.datasetId) {
        setStatus("warn", "缺少新数据集 ID，请点击「去上传数据页」手动选择数据集上传。");
        return;
      }
      const syntheticCandidate: DatasetCandidate = {
        datasetId: dsData.datasetId,
        datasetName: dsData.datasetName || dsData.datasetId,
        templateId: dsData.templateId || null,
        templateName: dsData.templateName || null,
        catalogIds: [],
        catalogName: null,
        catalogPathNames: [],
        dataVisibility: dsData.dataVisibility || "1",
        dataCount: 0,
        reviewStatus: "已生效",
        deptName: null,
        writable: true,
        matchType: "exact-dataset-id",
        score: 100,
        reason: "刚新建并立即生效的目标数据集"
      };
      const prevNodes = [...buttonEl.childNodes].map((n) => n.cloneNode(true));
      buttonEl.disabled = true;
      buttonEl.textContent = "请在下方面板确认…";
      void handleSelectDataset(syntheticCandidate, {
        sampleMode: "0",
        fileIdLocal: dsData.pendingFileIdLocal || null,
        buttonEl,
        restoreButton: () => {
          buttonEl.disabled = false;
          buttonEl.replaceChildren(...prevNodes);
        }
      });
      return;
    }
    if (action === "transform_staged_file") {
      setStatus("ok", "正在对照新建模板转换本地表格为合规 JSON 草稿…");
      void handleRequestTransformFile({
        fileIdLocal: dsData.pendingFileIdLocal || null,
        templateId: dsData.templateId || null,
        datasetId: dsData.datasetId || null
      });
      return;
    }
    if (action === "design_another_dataset") {
      activeDatasetDraft = null;
      persistHistory();
      chatInput.focus();
      chatInput.placeholder = "描述你要新建的数据集名称、用途或想绑定的模板…";
      setStatus("ok", "已重置当前数据集草案，可直接发消息开始创建下一个数据集。");
      return;
    }
    const paths = buildDatasetCompletedPaths(dsData.datasetId);
    const targetPath = action === "goto_upload_data" ? paths.uploadDataPath : paths.myDatasetsPath;
    const destTitle = action === "goto_upload_data" ? "上传数据" : "我的数据集";
    const willAutoFillUpload = Boolean(action === "goto_upload_data" && dsData.datasetId && dsData.datasetName);
    buttonEl.disabled = true;
    const vis = willAutoFillUpload
      ? beginVisualAutomationTask("正在跳转并等待「上传数据」页加载完成…", dsData.datasetName || "")
      : null;
    try {
      const nav = await navigateInPlatform(targetPath, {
        waitForReady: true,
        visual: vis || undefined,
        readyTimeoutMs: willAutoFillUpload ? VISUAL_NAV_READY_TIMEOUT_MS : 4000,
        arrivalSettleMs: willAutoFillUpload ? VISUAL_NAV_ARRIVAL_SETTLE_MS : 0,
        onBeforeFullReload: promptFullReloadGuard
      });
      if (nav.aborted || vis?.aborted) {
        setStatus("warn", "已手动停止页面自动操作。");
        return;
      }
      setStatus(nav.ok ? "ok" : "warn", nav.note);
      refreshPageSyncBar();
      window.setTimeout(() => refreshPageSyncBar(), 280);
      if (nav.ok && (nav.mode === "spa" || nav.mode === "already_here")) {
        if (willAutoFillUpload && vis && dsData.datasetId && dsData.datasetName) {
          if (nav.domReady === false || nav.redirectedToLogin) {
            vis.finish("warn", `已跳转至「${destTitle}」，页面加载较慢请手动核对数据集`, 3000);
          } else {
            const syntheticCand: DatasetCandidate = {
              datasetId: dsData.datasetId,
              datasetName: dsData.datasetName,
              templateId: dsData.templateId || null,
              templateName: dsData.templateName || null,
              catalogIds: [],
              catalogName: null,
              catalogPathNames: [],
              dataVisibility: dsData.dataVisibility || "1",
              dataCount: 0,
              reviewStatus: "已生效",
              deptName: null,
              writable: true,
              matchType: "exact-dataset-id",
              score: 100,
              reason: "新建数据集自动关联"
            };
            const fill = await fillPageDatasetInPlace(syntheticCand, { visual: vis }).catch(() => null);
            if (fill?.aborted || vis.aborted) {
              setStatus("warn", "已手动停止页面自动操作。");
              return;
            }
            if (fill?.ok && !vis.aborted) {
              const sw = await switchPageUploadMode("batch", { visual: vis }).catch(() => null);
              if (sw?.aborted || vis.aborted) {
                setStatus("warn", "已手动停止页面自动操作。");
                return;
              }
              refreshPageSyncBar();
              vis.finish("ok", `已自动选定「${dsData.datasetName}」并切至批量上传`);
            } else if (!vis.aborted) {
              vis.finish("ok", `已跳转至「${destTitle}」`);
            }
          }
        } else {
          showVisualHudNotice("ok", `已自动跳转至「${destTitle}」`);
        }
      } else if (vis && !vis.aborted) {
        vis.finish(nav.ok ? "ok" : "warn", nav.note.slice(0, 58));
      }
    } finally {
      buttonEl.disabled = false;
    }
  }

  async function handleTemplateNextStepAction(
    action: Parameters<NonNullable<CardCallbacks["onTemplateNextStepAction"]>>[0],
    stepData: TemplateNextStepCardData,
    controls: { statusEl: HTMLElement; buttonEl: HTMLButtonElement; cardEl: HTMLElement }
  ): Promise<void> {
    const { statusEl, buttonEl, cardEl } = controls;
    const setStatus = (kind: "" | "ok" | "warn" | "err", text: string) => {
      statusEl.hidden = false;
      statusEl.className = `nav-status-line ${kind}`.trim();
      statusEl.textContent = text;
    };

    if (action === "design_from_meta") {
      if (busy && commitActiveStreamBeforeAction) commitActiveStreamBeforeAction();
      if (busy) return;
      const edCtx = readTemplateEditorContext();
      const flowMeta = readTemplateFlowBasicMeta(edCtx.flowDataKey);
      const tplType: "0" | "1" = flowMeta?.templateType || stepData.templateType || "0";
      const tplName = flowMeta?.templateName || stepData.templateName || activeTemplateDraft?.templateName || "";
      const visibility: "0" | "1" = flowMeta?.visibility || stepData.visibility || "1";
      const directoryId = flowMeta?.directoryId || stepData.directoryId || activeTemplateDraft?.directoryId;
      const directoryName = stepData.directoryName || activeTemplateDraft?.directoryName;
      const templateDescription =
        flowMeta?.templateDescription ||
        stepData.templateDescription ||
        activeTemplateDraft?.templateDescription;
      const prompt = buildEditorDesignPromptFromMeta({
        templateType: tplType,
        templateName: tplName,
        visibility,
        directoryId,
        directoryName,
        templateDescription,
        existingWidgetCount: edCtx.widgetCount,
        missingSections: edCtx.missingSections
      });
      const reusableDraft =
        edCtx.widgetCount > 0 && activeTemplateDraft && countTemplateDesignIRFields(activeTemplateDraft) > 0
          ? activeTemplateDraft
          : null;
      setStatus("ok", "已将当前模板名称与说明提交给模板设计 Agent，正在生成字段草案预览卡…");
      appendChatEntry({
        id: createPrefixedId("msg"),
        role: "user",
        text: prompt,
        timestamp: Date.now()
      });
      runMultiAgentTurn({
        intent: "design_template",
        prompt,
        activeTemplateDraft: reusableDraft
      });
      return;
    }

    if (action === "inject_saved_draft") {
      const edCtx = readTemplateEditorContext();
      if (!edCtx.isEditor) {
        setStatus("warn", "当前不在第 2 步「模板设计」编辑器页面。");
        return;
      }
      let draftToInject =
        activeTemplateDraft && countTemplateDesignIRFields(activeTemplateDraft) > 0
          ? activeTemplateDraft
          : null;
      if (!draftToInject && edCtx.savedTemplateJson) {
        const fromFlow = summarizeTemplateAutoSaveRecord(
          {
            templateType: stepData.templateType,
            templateName: stepData.templateName,
            templateDescription: stepData.templateDescription,
            visibility: stepData.visibility,
            directoryId: stepData.directoryId,
            templateJson: edCtx.savedTemplateJson
          },
          stepData.templateType
        );
        if (fromFlow && fromFlow.preview.fieldCount > 0) {
          draftToInject = fromFlow.ir;
        }
      }
      if (!draftToInject) {
        setStatus("warn", "未找到可补注的暂存字段，请点击「按当前名称与说明，让 AI 设计字段」。");
        return;
      }
      buttonEl.disabled = true;
      setStatus("", "正在通过编辑器原生「JSON解析」补注暂存控件…");
      try {
        const res = await injectTemplateJsonIntoEditor(draftToInject, {
          onNonEmptyCanvas: promptNonEmptyCanvasChoice
        });
        if (res.ok) {
          activeTemplateDraft = draftToInject;
          const settled = await waitForTemplateEditorSettled(800, 150);
          setStatus("ok", res.note);
          emitEditorStepCard(draftToInject, "injected", settled);
          refreshPageSyncBar();
        } else {
          setStatus("warn", res.note);
        }
      } catch (err) {
        setStatus("err", `补注失败：${err instanceof Error ? err.message : "未知错误"}`);
      } finally {
        buttonEl.disabled = false;
      }
      return;
    }

    if (action === "upload_ref_for_template") {
      if (!chatInput.value.trim()) {
        chatInput.placeholder = "选好参考 JSON / Excel / CSV 后点发送，或直接 Ctrl+V 粘贴截图让我设计模板…";
      }
      setStatus("ok", "请选择参考 JSON / Excel / CSV 文件并点击发送；也可直接按 Ctrl+V 粘贴表格或界面截图。");
      fileInput.value = "";
      fileInput.click();
      return;
    }

    if (action === "refresh_editor_state") {
      const edCtx = readTemplateEditorContext();
      if (!edCtx.isEditor) {
        setStatus("warn", "当前已离开第 2 步「模板设计」编辑器页面。");
        return;
      }
      const flowMeta = readTemplateFlowBasicMeta(edCtx.flowDataKey);
      const baseIr: TemplateDesignDraftIR =
        activeTemplateDraft ||
        (stepData.templateType === "1"
          ? {
              templateType: "1",
              templateName: flowMeta?.templateName || stepData.templateName || "未命名模板片段",
              ...(flowMeta?.templateDescription || stepData.templateDescription
                ? { templateDescription: flowMeta?.templateDescription || stepData.templateDescription }
                : {}),
              visibility: flowMeta?.visibility || stepData.visibility || "1",
              isConsent: "1",
              templatePart: { id: "templatePart", label: "模板片段", fields: [] }
            }
          : {
              templateType: "0",
              templateName: flowMeta?.templateName || stepData.templateName || "未命名数据模板",
              ...(flowMeta?.templateDescription || stepData.templateDescription
                ? { templateDescription: flowMeta?.templateDescription || stepData.templateDescription }
                : {}),
              visibility: flowMeta?.visibility || stepData.visibility || "1",
              isConsent: "1",
              directoryId: flowMeta?.directoryId || stepData.directoryId,
              directoryName: stepData.directoryName,
              object: { id: "object", label: "对象", fields: [] },
              operations: [],
              results: []
            });
      const { stepData: nextData } = buildEditorStepCardPayload(baseIr, "detected", edCtx);
      const msgId = cardEl.closest<HTMLElement>(".msg")?.dataset.msgId || "";
      const entry = msgId ? chatHistory.find((m) => m.id === msgId) : undefined;
      const targetCard = entry?.cards?.find((c) => c.kind === "template_next_step");
      if (targetCard) {
        const isFrag = nextData.templateType === "1";
        targetCard.title =
          nextData.step === "editor_empty"
            ? (nextData.uninjectedFieldCount || 0) > 0
              ? "画布为空 · 检测到暂存字段待补注"
              : "第 2 步 · 画布待设计"
            : nextData.missingSections?.length
              ? "画布待补全 · 仍有必填区为空"
              : isFrag
                ? "画布已就绪 · 可预览或提交片段"
                : "画布已就绪 · 下一步操作";
        targetCard.data = nextData as unknown as Record<string, unknown>;
        const nextEl = renderActionCard(targetCard, buildCardCallbacks());
        const nextStatus = nextEl.querySelector<HTMLElement>(".nav-status-line");
        if (nextStatus) {
          nextStatus.hidden = false;
          nextStatus.className = `nav-status-line ${
            nextData.step === "editor_ready" && !nextData.missingSections?.length ? "ok" : "warn"
          }`;
          nextStatus.textContent =
            nextData.step === "editor_empty"
              ? "已刷新：当前画布仍为 0 个控件，请先让 AI 生成字段或在左侧拖入控件。"
              : nextData.missingSections?.length
                ? `已刷新：当前已有 ${nextData.widgetCount} 个控件，但仍缺少「${nextData.missingSections.join("、")}」。`
                : `已刷新：当前画布共有 ${nextData.widgetCount} 个控件，可以继续下一步。`;
        }
        cardEl.replaceWith(nextEl);
        persistHistory();
      } else {
        setStatus("ok", `当前画布共有 ${edCtx.widgetCount} 个控件。`);
      }
      return;
    }

    if (action === "continue_refine") {
      chatInput.focus();
      if (!chatInput.value.trim()) {
        chatInput.placeholder = "例如：把屈服强度改必填，或在结果区加一个多图电镜字段…";
      }
      setStatus("ok", "请直接在下方输入框回复想增删改的字段，改完后再次点击「一键填入」即可更新画布。");
      return;
    }

    if (action === "ai_design_dataset") {
      closeTemplateSuccessDialogIfOpen();
      setStatus("ok", "已启动数据集草案生成，正在检索科学/产品分类与标签…");
      startDatasetDesignFromMeta({
        templateId: stepData.templateId,
        templateName: stepData.templateName,
        directoryId: stepData.directoryId,
        directoryName: stepData.directoryName,
        templateDescription: activeTemplateDraft?.templateDescription,
        fileName: pendingAttachments[0]?.filename || currentFileReport?.filename
      });
      return;
    }

    if (action === "goto_create_dataset" || action === "goto_my_templates" || action === "design_another") {
      closeTemplateSuccessDialogIfOpen();
      const paths = buildTemplateCompletedPaths({
        templateType: stepData.templateType,
        templateId: stepData.templateId,
        directoryId: stepData.directoryId
      });
      if (action === "design_another") {
        activeTemplateDraft = null;
        persistHistory();
        chatInput.focus();
        chatInput.placeholder = "描述你要新建的数据模板主题，或拖入 Excel / JSON / 粘贴截图…";
        setStatus("ok", "已重置当前模板草案，可直接输入新模板需求开始设计。");
        return;
      }
      const targetPath = action === "goto_create_dataset" ? paths.createDatasetPath : paths.myTemplatesPath;
      const destTitle = action === "goto_create_dataset" ? "创建数据集" : "我的模板";
      buttonEl.disabled = true;
      try {
        const nav = await navigateInPlatform(targetPath, {
          waitForReady: true,
          readyTimeoutMs: 4000,
          arrivalSettleMs: 0,
          onBeforeFullReload: promptFullReloadGuard
        });
        setStatus(nav.ok ? "ok" : "warn", nav.note);
        refreshPageSyncBar();
        if (nav.ok && (nav.mode === "spa" || nav.mode === "already_here")) {
          showVisualHudNotice("ok", `已自动跳转至「${destTitle}」`);
        }
      } finally {
        buttonEl.disabled = false;
      }
      return;
    }

    const isPublic = stepData.visibility === "0";
    if (action === "submit_fragment" || action === "submit_template") {
      const label = action === "submit_fragment" ? "模板片段" : stepData.isUpdateMode ? "模板修改" : "数据模板";
      const scopeHint = isPublic
        ? "提交后将进入平台审核队列，审核通过后可供使用。"
        : "无需审核，提交后立即仅对当前账号生效。";
      const confirmed = await confirmDock.ask<boolean>({
        title: `确认提交${label}？`,
        badge: isPublic ? "公开 · 待审核" : "私有 · 立即生效",
        tone: isPublic ? "warn" : "primary",
        details: [
          { label: "目标名称", value: stepData.templateName || "未命名" },
          { label: "可见范围", value: isPublic ? "公开" : "私有" }
        ],
        footnote: scopeHint,
        options: [
          {
            value: true,
            label: `确认提交${label}`,
            description: scopeHint,
            recommended: true,
            tone: "primary"
          },
          {
            value: false,
            label: "暂不提交，返回核对"
          }
        ],
        cancelValue: false
      });
      if (!confirmed) return;
    }

    buttonEl.disabled = true;
    try {
      if (action === "preview" || action === "save_draft" || action === "next_to_rules" || action === "submit_fragment") {
        const drvAction = action === "next_to_rules" ? "next" : action;
        setStatus("", "正在联动原页面执行…");
        const res = await triggerTemplateEditorAction(drvAction);
        if (res.draftId) stepData.templateId = res.draftId;
        setStatus(res.ok ? "ok" : "warn", res.note);
        if (res.ok && res.enteredRulePage) {
          emitRuleConfigStepCard(stepData);
        } else if (res.ok && res.submitted) {
          const doneKey = `${stepData.flowDataKey || "frag"}:${stepData.templateName}:submit`;
          await emitCompletedStepCard(
            {
              templateType: "1",
              templateName: stepData.templateName,
              visibility: stepData.visibility,
              templateId: res.draftId || stepData.templateId,
              modeNote: res.note.replace(/！$/, "")
            },
            doneKey
          );
        }
        return;
      }

      const ruleActionMap = {
        check_whole_rule: "check_whole",
        simulate_rule: "simulate",
        back_to_editor: "back",
        submit_template: "submit"
      } as const;
      const simVis =
        action === "simulate_rule"
          ? beginVisualAutomationTask("Agent 正在打开「数据模拟」并自动生成样例数据…", stepData.templateName || "")
          : null;
      setStatus(
        "",
        action === "simulate_rule"
          ? "正在打开「数据模拟」并自动填入 2 条模拟样例…"
          : "正在联动规则配置页…"
      );
      const res = await triggerTemplateRuleAction(
        ruleActionMap[action],
        simVis ? { visual: simVis } : undefined
      );
      setStatus(res.aborted ? "warn" : res.ok ? (res.tone || "ok") : "warn", res.note);
      if (simVis) {
        if (res.aborted || simVis.aborted) {
          simVis.finish("aborted", "已停止自动填入模拟数据", 2400);
        } else if (res.tone === "warn") {
          simVis.finish(
            "warn",
            res.simulatedCount === 0
              ? "已填模拟数据，但尚未勾选统计规则（当前计数为 0）"
              : res.note.slice(0, 56),
            3600
          );
        } else if (res.ok) {
          simVis.finish(
            "ok",
            res.simulatedCount !== null && res.simulatedCount !== undefined
              ? `模拟数据已填好：当前算出数据量为 ${res.simulatedCount}`
              : "模拟数据已自动填充完成",
            3200
          );
        } else {
          simVis.finish("warn", res.note.slice(0, 56), 3000);
        }
      }
      if (action === "check_whole_rule" && res.wholeTemplateChecked) {
        stepData.wholeTemplateChecked = true;
        buttonEl.replaceChildren(createIcon("check", 13), document.createTextNode("已按整个模板计入"));
        const stateEl = cardEl.querySelector<HTMLElement>(".tpl-rule-state");
        if (stateEl) {
          stateEl.textContent = "当前规则：已勾选「按整个模板计入」（每条记录计为 1 条数据量）。";
        }
      } else if (action === "back_to_editor" && res.returnedToEditor) {
        lastAutoRuleCardKey = "";
        refreshPageSyncBar();
      } else if (action === "submit_template" && res.submitted) {
        const doneKey = `${stepData.flowDataKey || "tpl"}:${stepData.templateName}:submit`;
        await emitCompletedStepCard(
          {
            templateType: "0",
            templateName: stepData.templateName,
            visibility: stepData.visibility,
            directoryId: stepData.directoryId,
            directoryName: stepData.directoryName,
            templateId: res.draftId || stepData.templateId,
            modeNote: res.note.replace(/！$/, "")
          },
          doneKey
        );
      }
    } catch (err) {
      setStatus("err", `操作失败：${err instanceof Error ? err.message : "未知错误"}`);
    } finally {
      buttonEl.disabled = false;
    }
  }

  function hasActiveLocalTransferOrBatch(): boolean {
    return (
      Array.from(liveUploadSnapshots.values()).some(
        (s) => s.status === "prechecking" || s.status === "uploading" || s.status === "merging"
      ) ||
      Array.from(liveBatchQueues.values()).some(
        (q) => !q.queuePaused && q.items.some((it) => it.state === "running" || it.state === "queued")
      )
    );
  }

  async function promptFullReloadGuard(): Promise<"reload" | "new_tab" | "cancel"> {
    const uploading = hasActiveLocalTransferOrBatch();
    const pendingCount = pendingAttachments.length;
    if (!uploading && pendingCount === 0) return "reload";
    const reasons: string[] = [];
    if (uploading) reasons.push("正在进行的分片上传 / 批量队列");
    if (pendingCount > 0) reasons.push(`${pendingCount} 个待发送本地文件`);
    return confirmDock.ask<"new_tab" | "cancel">({
      title: "需要整页跳转，请选择打开方式",
      badge: "保护当前任务",
      tone: "warn",
      description: `当前存在${reasons.join("与")}，目标页面无法无刷新切换，直接整页跳转将中断传输或清空待发送文件。`,
      options: [
        {
          value: "new_tab",
          label: "在新标签页打开",
          description: "保留当前页的上传任务与待发送文件",
          recommended: true,
          tone: "primary"
        },
        {
          value: "cancel",
          label: "留在当前页",
          description: "取消本次跳转"
        }
      ],
      cancelValue: "cancel"
    });
  }

  async function promptNonEmptyCanvasChoice(info: {
    widgetCount: number;
    hasAutoSaveSnapshot: boolean;
  }): Promise<"merge" | "replace" | "cancel"> {
    if (info.hasAutoSaveSnapshot) {
      return confirmDock.ask<"merge" | "replace" | "cancel">({
        title: "当前画布已有控件，请选择注入方式",
        badge: `${info.widgetCount} 个控件`,
        tone: "warn",
        description: "已读取到平台最近一次自动暂存快照，你可以选择追加合并或整份覆盖。",
        options: [
          {
            value: "merge",
            label: "追加 / 合并新字段",
            description: "保留已有快照内容，在末尾追加新字段（重名自动顺延）",
            recommended: true,
            tone: "primary"
          },
          {
            value: "replace",
            label: "清空并整份覆盖",
            description: "使用新生成的模板完整替换当前画布",
            tone: "danger"
          },
          {
            value: "cancel",
            label: "取消注入，保留现有控件"
          }
        ],
        cancelValue: "cancel"
      });
    }
    return confirmDock.ask<"replace" | "cancel">({
      title: "确认覆盖当前画布控件？",
      badge: `${info.widgetCount} 个控件`,
      tone: "warn",
      description:
        "尚未触发平台 30 秒自动暂存，无法读取合并；原生「JSON解析」将清空并替换为 AI 生成的新模板。",
      options: [
        {
          value: "replace",
          label: "清空并覆盖当前画布",
          tone: "danger"
        },
        {
          value: "cancel",
          label: "取消，保留现有控件",
          recommended: true,
          tone: "primary"
        }
      ],
      cancelValue: "cancel"
    });
  }

  async function executeApplyTemplateDesign(
    ir: TemplateDesignDraftIR,
    opts?: {
      statusEl?: HTMLElement;
      buttonEl?: HTMLButtonElement;
      skipDraftRecoveryCheck?: boolean;
      waitForRecoveryMs?: number;
      appendFallbackNoteOnFailure?: boolean;
    }
  ): Promise<void> {
    const statusEl = opts?.statusEl;
    const buttonEl = opts?.buttonEl;
    let effectiveIr = structuredClone(ir);
    let tagMappingNote = "";
    if (
      effectiveIr.templateType === "0" &&
      !readTemplateEditorContext().isEditor &&
      (effectiveIr.directoryId || effectiveIr.directoryName)
    ) {
      try {
        const resolved = await sendBg<{
          ok?: boolean;
          tag?: { id: string; name: string; label: string } | null;
          mappedFrom?: { id?: string; name: string } | null;
        }>({
          type: "RESOLVE_TEMPLATE_TAG",
          directoryId: effectiveIr.directoryId,
          directoryName: effectiveIr.directoryName
        });
        if (resolved?.ok && resolved.tag) {
          effectiveIr = {
            ...effectiveIr,
            directoryId: resolved.tag.id,
            directoryName: resolved.tag.name
          };
          if (resolved.mappedFrom) {
            tagMappingNote = `已由子分类「${resolved.mappedFrom.name}」自动映射为平台一级标签「${resolved.tag.label}」。`;
          }
        }
      } catch {
        // Proceed with original tag metadata if read-only tag resolution fails
      }
    }
    activeTemplateDraft = structuredClone(effectiveIr);
    persistHistory();
    if (buttonEl) buttonEl.disabled = true;
    if (statusEl) {
      statusEl.hidden = false;
      statusEl.className = "nav-status-line";
      statusEl.textContent = tagMappingNote
        ? `${tagMappingNote}正在准备填入平台模板编辑器…`
        : "正在准备填入平台模板编辑器…";
    }
    templateApplyInFlight = true;
    const vis = beginVisualAutomationTask("Agent 正在自动填入模板编辑器…", effectiveIr.templateName);
    let blockedDialog: DetectedDraftRecoveryDialog | null = null;
    try {
      const res = await runTemplateDesignApplyFlow(effectiveIr, {
        visual: vis,
        onBeforeFullReload: promptFullReloadGuard,
        onNonEmptyCanvas: promptNonEmptyCanvasChoice,
        skipDraftRecoveryCheck: opts?.skipDraftRecoveryCheck,
        waitForRecoveryMs: opts?.waitForRecoveryMs,
        tagMappingNote: tagMappingNote || undefined,
        onProgress: (msg) => {
          vis.step(msg);
          if (!statusEl) return;
          statusEl.hidden = false;
          statusEl.className = "nav-status-line";
          statusEl.textContent = msg;
        }
      });
      if (statusEl) {
        statusEl.hidden = false;
        statusEl.className = `nav-status-line ${res.ok ? "ok" : "warn"}`;
        statusEl.textContent = res.note;
      }
      if (res.aborted || vis.aborted) {
        vis.finish("aborted", "已停止自动填入编辑器", 2200);
      } else if (res.blockedByDraftRecovery) {
        blockedDialog = res.blockedByDraftRecovery;
        vis.finish("warn", "检测到旧暂存弹窗，请在侧栏选择如何继续", 2800);
      } else if (res.ok && !res.pendingReload && readTemplateEditorContext().isEditor) {
        vis.finish("ok", "已填入模板画布，可直接微调或进入下一步", 2600);
        emitEditorStepCard(effectiveIr, "injected");
      } else if (res.ok) {
        vis.finish("ok", res.note.slice(0, 56), 2400);
      } else {
        vis.finish("warn", res.note.slice(0, 56), 2800);
        if (opts?.appendFallbackNoteOnFailure || !statusEl) {
          appendChatEntry({
            id: createPrefixedId("msg"),
            role: "assistant",
            agentName: "模板设计与生成 Agent",
            text: res.note,
            timestamp: Date.now()
          });
        }
      }
    } catch (err) {
      const msg = `自动填入失败：${err instanceof Error ? err.message : "未知错误"}`;
      vis.finish("warn", msg.slice(0, 56), 2800);
      if (statusEl) {
        statusEl.hidden = false;
        statusEl.className = "nav-status-line err";
        statusEl.textContent = msg;
      } else {
        appendChatEntry({
          id: createPrefixedId("msg"),
          role: "assistant",
          agentName: "模板设计与生成 Agent",
          text: msg,
          timestamp: Date.now()
        });
      }
    } finally {
      if (buttonEl) buttonEl.disabled = false;
      if (blockedDialog) {
        if (collapsed) {
          collapsed = false;
          applyLayout();
        }
        await emitDraftRecoveryCard(blockedDialog, { ir: effectiveIr, statusEl, buttonEl });
      }
      templateApplyInFlight = false;
      refreshPageSyncBar();
    }
  }

  async function handleApplyTemplateDesign(
    ir: TemplateDesignDraftIR,
    statusEl: HTMLElement,
    buttonEl: HTMLButtonElement
  ): Promise<void> {
    await executeApplyTemplateDesign(ir, { statusEl, buttonEl });
  }

  async function handleDesignTemplateFromFile(
    reportOrId: FileInspectionReport | string | null | undefined,
    userNote = "",
    attachedImages: ChatImageAttachment[] = []
  ): Promise<void> {
    if (busy && commitActiveStreamBeforeAction) commitActiveStreamBeforeAction();
    if (busy) return;
    const report =
      typeof reportOrId === "object" && reportOrId !== null
        ? reportOrId
        : currentFileReport;
    const fid =
      typeof reportOrId === "string"
        ? reportOrId
        : report?.fileIdLocal || localFileStore.getActiveFile()?.id || null;
    const file = fid ? localFileStore.getFileById(fid) : null;

    let transformSource: TransformSourcePayload | null = null;
    if (file) {
      try {
        if (/\.json$/i.test(file.name) && file.size <= 4 * 1024 * 1024) {
          const rawJsonText = await file.text();
          transformSource = {
            sourceKind: "json",
            fileIdLocal: fid,
            fileName: file.name,
            headers: [],
            rows: [],
            totalRows: 0,
            truncated: false,
            rawJsonText
          };
        } else if (/\.(?:xlsx|csv|zip)$/i.test(file.name) && fid) {
          const extracted = await localFileStore.extractTransformSource(fid, 10);
          if (extracted) {
            transformSource = {
              ...extracted,
              rows: extracted.rows.slice(0, 8),
              isSampleOnly: true
            };
          }
        }
      } catch {
        // Fall back gracefully to fileReport field summary
      }
    }

    pendingAttachments = [];
    pendingImages = [];
    pendingAttachmentForSend = false;
    chatInput.value = "";
    autoResizeTextarea();
    renderAttachmentChip();
    syncSendButtonState();

    const fname = file?.name || report?.filename || "当前文件";
    const prompt = userNote.trim() || `请基于文件「${fname}」的字段结构为我设计一个规范的数据模板草案。`;
    appendChatEntry({
      id: createPrefixedId("msg"),
      role: "user",
      text: file || report ? `参考文件：${fname}\n${prompt}` : prompt,
      ...(attachedImages.length > 0 ? { images: attachedImages } : {}),
      timestamp: Date.now()
    });
    runMultiAgentTurn({
      intent: "design_template",
      prompt,
      images: attachedImages,
      fileReport: report,
      transformSource,
      activeTemplateDraft
    });
  }

  async function handleNavigatePlatform(
    candidate: PlatformNavCandidate,
    options: { openInNewTab: boolean; statusEl: HTMLElement; buttonEl: HTMLButtonElement }
  ): Promise<void> {
    const { openInNewTab, statusEl, buttonEl } = options;
    buttonEl.disabled = true;
    statusEl.hidden = false;
    statusEl.className = "nav-status-line";
    statusEl.textContent = openInNewTab
      ? `正在新标签页打开「${candidate.title}」…`
      : `正在前往「${candidate.title}」…`;

    try {
      const res = await navigateInPlatform(candidate.url, {
        openInNewTab,
        waitForReady: !openInNewTab,
        readyTimeoutMs: 4000,
        arrivalSettleMs: 0,
        onBeforeFullReload: promptFullReloadGuard
      });

      statusEl.hidden = false;
      if (res.mode === "spa") {
        statusEl.className = `nav-status-line ${res.redirectedToLogin ? "warn" : "ok"}`;
        statusEl.textContent = res.redirectedToLogin
          ? res.note
          : `已无刷新切换至「${candidate.title}」`;
        showVisualHudNotice(
          res.redirectedToLogin ? "warn" : "ok",
          res.redirectedToLogin ? res.note : `已自动跳转至「${candidate.title}」`
        );
        refreshPageSyncBar();
        // Re-sync after async Vue route component mount
        window.setTimeout(() => refreshPageSyncBar(), 260);
      } else if (res.mode === "new_tab") {
        statusEl.className = "nav-status-line ok";
        statusEl.textContent = `已在新标签页打开「${candidate.title}」`;
      } else if (res.mode === "already_here") {
        statusEl.className = "nav-status-line ok";
        statusEl.textContent = `当前已在「${candidate.title}」`;
        refreshPageSyncBar();
      } else if (res.mode === "reload") {
        statusEl.className = "nav-status-line";
        statusEl.textContent = res.note;
      } else if (res.mode === "cancelled") {
        statusEl.className = "nav-status-line warn";
        statusEl.textContent = res.note;
      } else {
        statusEl.className = "nav-status-line err";
        statusEl.textContent = res.note;
      }
    } catch (err) {
      statusEl.hidden = false;
      statusEl.className = "nav-status-line err";
      statusEl.textContent = `跳转失败：${err instanceof Error ? err.message : "未知错误"}`;
    } finally {
      buttonEl.disabled = false;
    }
  }

  function isNearBottom(threshold = 90): boolean {
    return messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight < threshold;
  }

  function scrollBottom(force = true): void {
    if (force || isNearBottom()) {
      messagesEl.scrollTop = messagesEl.scrollHeight;
    }
  }

  function getCurrentWorkflowSnapshot(): SessionWorkflowSnapshot {
    return {
      stage: currentStage,
      fileReport: currentFileReport,
      selectedCandidate,
      selectedSampleMode,
      activeTemplateDraft: activeTemplateDraft ?? null,
      activeDatasetDraft: activeDatasetDraft ?? null
    };
  }

  let draftPersistTimer: ReturnType<typeof setTimeout> | null = null;
  function scheduleDebouncedPersistHistory(delayMs = 350): void {
    if (draftPersistTimer !== null) clearTimeout(draftPersistTimer);
    draftPersistTimer = setTimeout(() => {
      draftPersistTimer = null;
      persistHistory();
    }, delayMs);
  }

  function persistHistory(): void {
    if (draftPersistTimer !== null) {
      clearTimeout(draftPersistTimer);
      draftPersistTimer = null;
    }
    if (chatHistory.length === 0) return;
    if (!activeSessionId) {
      activeSessionId = createPrefixedId("sess");
    }
    const targetSessionId = activeSessionId;
    void sendBg<{
      ok: boolean;
      sessionId?: string;
      sessions?: ChatSessionSummary[];
    }>({
      type: "SAVE_SESSION",
      sessionId: targetSessionId,
      entries: chatHistory.slice(-80),
      workflow: getCurrentWorkflowSnapshot()
    })
      .then((res) => {
        if (res?.ok && Array.isArray(res.sessions)) {
          sessionSummaries = res.sessions;
          if (historyOpen) renderHistoryList();
        }
      })
      .catch(() => {});
  }

  function abortActiveStream(options?: { discardDrain?: boolean }): void {
    activeTurnToken += 1;
    commitActiveStreamBeforeAction = null;
    activeStreamSpeedSetter = null;
    if (options?.discardDrain) {
      finalizeActiveDrainNow = null;
      if (cancelActiveDrainOnly) {
        const cancelDrain = cancelActiveDrainOnly;
        cancelActiveDrainOnly = null;
        cancelDrain();
      }
    } else if (finalizeActiveDrainNow) {
      const drainFinish = finalizeActiveDrainNow;
      finalizeActiveDrainNow = null;
      cancelActiveDrainOnly = null;
      drainFinish();
    } else if (cancelActiveDrainOnly) {
      const cancelDrain = cancelActiveDrainOnly;
      cancelActiveDrainOnly = null;
      cancelDrain();
    }
    if (activePort) {
      try {
        activePort.postMessage({ type: "ABORT" });
        activePort.disconnect();
      } catch {
        // ignore
      }
      activePort = null;
    }
    setBusy(false);
  }

  function clearMessagesDom(): void {
    for (const node of Array.from(messagesEl.querySelectorAll(".msg"))) {
      node.remove();
    }
  }

  function loadSessionIntoUI(session: ChatSessionRecord | null): void {
    abortActiveStream({ discardDrain: true });
    clearMessagesDom();
    pendingAttachments = [];
    pendingImages = [];
    pendingAttachmentForSend = false;
    localFileStore.clearActiveSelection();
    renderAttachmentChip();
    activeRecoveryDialogEl = null;
    emittedRecoverySig = "";
    lastAutoEditorCardKey = "";
    confirmDock.dismiss();

    if (!session) {
      activeSessionId = null;
      chatHistory = [];
      currentFileReport = null;
      selectedCandidate = null;
      selectedSampleMode = "0";
      activeTemplateDraft = null;
      activeDatasetDraft = null;
      quickChipsExpanded = false;
      lastAutoDatasetGuideKey = "";
      currentStage = "idle";
      syncWelcomeVisibility();
      syncSendButtonState();
      return;
    }

    activeSessionId = session.id;
    chatHistory = Array.isArray(session.messages) ? [...session.messages] : [];
    currentFileReport = session.workflow?.fileReport ?? null;
    selectedCandidate = session.workflow?.selectedCandidate ?? null;
    selectedSampleMode = session.workflow?.selectedSampleMode === "1" ? "1" : "0";
    quickChipsExpanded = false;
    activeTemplateDraft = (session.workflow?.activeTemplateDraft as TemplateDesignDraftIR | null | undefined) ?? null;
    activeDatasetDraft = (session.workflow?.activeDatasetDraft as DatasetDesignDraftIR | null | undefined) ?? null;
    lastAutoDatasetGuideKey = "";
    currentStage = session.workflow?.stage || "idle";

    // Settle stale pending draft_recovery cards before rendering historical session messages
    const liveRecSig = detectVisibleDraftRecoveryDialog()?.signature || null;
    for (const entry of chatHistory) {
      if (!Array.isArray(entry.cards)) continue;
      for (const card of entry.cards) {
        if (card.kind !== "draft_recovery") continue;
        const rec = card.data as unknown as DraftRecoveryCardData;
        if (rec.status === "pending" && (!liveRecSig || !isMatchingLiveRecoverySig(rec.signature || "", liveRecSig))) {
          card.data = {
            ...rec,
            status: "closed_externally",
            statusNote: "历史提示（原页面弹窗已关闭），请以当前页面实际提示为准。"
          } as unknown as Record<string, unknown>;
        }
      }
    }

    syncWelcomeVisibility();
    let normalizedInterruptedOnLoad = false;
    const toReloadInterruptedSnapshot = (snap: UploadTaskSnapshot): UploadTaskSnapshot => {
      const now = Date.now();
      return {
        ...snap,
        status: "upload_failed",
        phase: "10",
        phaseLabel: UPLOAD_PHASE_LABELS["10"],
        failureReason: "页面刷新导致分片传输中断，点击「重选原文件并续传」可从断点继续。",
        inFlightChunks: 0,
        speedBytesPerSec: 0,
        etaSeconds: null,
        canPause: false,
        canResume: true,
        canCancel: true,
        canDiagnose: false,
        updatedAt: now,
        diagnostics: snap.diagnostics
          ? {
              ...snap.diagnostics,
              activeChunkNumbers: [],
              activeStage: "idle",
              activityLabel: "上传中断，支持断点续传",
              activitySince: now
            }
          : undefined
      };
    };

    for (const entry of chatHistory) {
      // Normalize stale prechecking/uploading (phase="0") cards left over from a page reload
      // before rendering so buttons are immediately actionable (resumable / cancellable).
      if (entry.cards) {
        for (const card of entry.cards) {
          if (card.kind === "upload_progress" && card.data?.snapshot) {
            const snap = card.data.snapshot as UploadTaskSnapshot;
            const liveSnap = liveUploadSnapshots.get(snap.taskId);
            if (liveSnap) {
              card.data.snapshot = liveSnap;
              continue;
            }
            const ph = String(snap.phase || "");
            const isStaleActiveChunkPhase =
              ph === "0" ||
              ((snap.status === "prechecking" || snap.status === "uploading") &&
                !UPLOAD_TERMINAL_PHASES.has(ph) &&
                ph !== "9" &&
                ph !== "10") ||
              (["1", "2", "3", "4"].includes(ph) && !snap.fileId);
            if (isStaleActiveChunkPhase) {
              card.data.snapshot = toReloadInterruptedSnapshot(snap);
              normalizedInterruptedOnLoad = true;
            }
          } else if (card.kind === "batch_upload_progress" && card.data?.queue) {
            const q = card.data.queue as BatchUploadQueueSnapshot;
            const existingLiveQueue = liveBatchQueues.get(q.batchId);
            if (
              existingLiveQueue &&
              (existingLiveQueue.updatedAt >= (q.updatedAt || 0) ||
                existingLiveQueue.items.some(
                  (x) => x.state === "running" || x.state === "polling" || x.state === "queued"
                ))
            ) {
              // Keep live in-memory batch queue intact instead of clobbering it with stale storage
              card.data.queue = existingLiveQueue;
              continue;
            }
            for (const it of q.items || []) {
              const snap = it.snapshot;
              if (!snap) continue;
              const liveSnap = liveUploadSnapshots.get(snap.taskId);
              if (liveSnap) {
                it.snapshot = liveSnap;
                continue;
              }
              const ph = String(snap.phase || "");
              const isStaleActiveChunkPhase =
                ph === "0" ||
                ((snap.status === "prechecking" || snap.status === "uploading") &&
                  !UPLOAD_TERMINAL_PHASES.has(ph) &&
                  ph !== "9" &&
                  ph !== "10") ||
                (["1", "2", "3", "4"].includes(ph) && !snap.fileId);
              if (isStaleActiveChunkPhase) {
                it.snapshot = toReloadInterruptedSnapshot(snap);
                it.state = "failed";
                it.errorMessage = it.snapshot.failureReason;
                q.queuePaused = true;
                normalizedInterruptedOnLoad = true;
              }
            }
          }
        }
      }

      messagesEl.appendChild(renderMessageNode(entry));
      // Auto re-attach server-side phase 1..4 polling when reloading a session mid-merge/parse
      if (entry.cards) {
        for (const card of entry.cards) {
          if (card.kind === "upload_progress" && card.data?.snapshot) {
            const snap = card.data.snapshot as UploadTaskSnapshot;
            if (snap.fileId && ["1", "2", "3", "4"].includes(String(snap.phase))) {
              try {
                ensureUploadPort().postMessage({ type: "POLL_EXISTING_UPLOAD", snapshot: snap });
              } catch {
                // ignore if SW disconnected during load
              }
            }
          }
          if (card.kind === "batch_upload_progress" && card.data?.queue) {
            const q = card.data.queue as BatchUploadQueueSnapshot;
            const currentLive = liveBatchQueues.get(q.batchId);
            if (!currentLive || currentLive === q) {
              liveBatchQueues.set(q.batchId, q);
            }
            for (const it of q.items || []) {
              if (it.taskId) {
                taskIdToBatchRef.set(it.taskId, { batchId: q.batchId, queueItemId: it.queueItemId });
              }
              const snap = it.snapshot;
              if (snap?.fileId && ["1", "2", "3", "4"].includes(String(snap.phase))) {
                try {
                  ensureUploadPort().postMessage({ type: "POLL_EXISTING_UPLOAD", snapshot: snap });
                } catch {
                  // ignore if SW disconnected during load
                }
              }
            }
          }
        }
      }
    }
    if (normalizedInterruptedOnLoad) {
      persistHistory();
    }
    syncSendButtonState();
    scrollBottom(true);
  }

  function formatSessionTimeLabel(ts: number): string {
    const d = new Date(ts);
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const startOfYesterday = startOfToday - 86_400_000;
    const hh = String(d.getHours()).padStart(2, "0");
    const mm = String(d.getMinutes()).padStart(2, "0");
    if (ts >= startOfToday) return `${hh}:${mm}`;
    if (ts >= startOfYesterday) return `昨天 ${hh}:${mm}`;
    return `${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(2, "0")}`;
  }

  function getSessionTimeBucket(ts: number): "今天" | "昨天" | "最近 7 天" | "更早" {
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    if (ts >= startOfToday) return "今天";
    if (ts >= startOfToday - 86_400_000) return "昨天";
    if (ts >= startOfToday - 7 * 86_400_000) return "最近 7 天";
    return "更早";
  }

  function renderHistoryList(): void {
    historyListEl.replaceChildren();
    const userLabel =
      authState?.authorized && authState.user
        ? `账号：${authState.user.nickName || authState.user.userName}`
        : "访客本地会话";
    historyAccountHint.textContent = userLabel;
    historyCountHint.textContent = `${sessionSummaries.length} / 50`;

    const kw = historySearch.value.trim().toLowerCase();
    const filtered = sessionSummaries.filter((s) => {
      if (!kw) return true;
      return (
        s.title.toLowerCase().includes(kw) ||
        s.preview.toLowerCase().includes(kw) ||
        (s.filename || "").toLowerCase().includes(kw)
      );
    });

    if (filtered.length === 0) {
      const empty = document.createElement("div");
      empty.className = "history-empty";
      empty.appendChild(createIcon("message-square", 20));
      const p = document.createElement("span");
      p.textContent = kw ? `未找到包含「${kw}」的历史会话` : "暂无历史会话，开始对话后将自动永久保存";
      empty.appendChild(p);
      historyListEl.appendChild(empty);
      return;
    }

    const groups = new Map<string, ChatSessionSummary[]>();
    for (const s of filtered) {
      const b = getSessionTimeBucket(s.updatedAt);
      const arr = groups.get(b) || [];
      arr.push(s);
      groups.set(b, arr);
    }

    for (const [label, items] of groups.entries()) {
      const grpLabel = document.createElement("div");
      grpLabel.className = "history-group-label";
      grpLabel.textContent = label;
      historyListEl.appendChild(grpLabel);

      for (const s of items) {
        const isActive = s.id === activeSessionId;
        const row = document.createElement("div");
        row.className = `session-row ${isActive ? "active" : ""}`.trim();

        const main = document.createElement("div");
        main.className = "session-main";

        if (renamingSessionId === s.id) {
          const input = document.createElement("input");
          input.type = "text";
          input.className = "session-rename-input";
          input.value = s.title;
          input.maxLength = 60;
          let committed = false;
          const commitRename = async () => {
            if (committed) return;
            committed = true;
            const nextTitle = input.value.trim();
            renamingSessionId = null;
            if (nextTitle && nextTitle !== s.title) {
              const res = await sendBg<{ ok: boolean; sessions?: ChatSessionSummary[] }>({
                type: "RENAME_SESSION",
                sessionId: s.id,
                title: nextTitle
              });
              if (res?.sessions) sessionSummaries = res.sessions;
            }
            renderHistoryList();
          };
          input.addEventListener("click", (ev) => ev.stopPropagation());
          input.addEventListener("keydown", (ev) => {
            ev.stopPropagation();
            if (ev.key === "Enter") void commitRename();
            if (ev.key === "Escape") {
              committed = true;
              renamingSessionId = null;
              renderHistoryList();
            }
          });
          input.addEventListener("blur", () => void commitRename());
          main.appendChild(input);
          row.appendChild(main);
          historyListEl.appendChild(row);
          setTimeout(() => {
            input.focus();
            input.select();
          }, 0);
          continue;
        }

        const titleRow = document.createElement("div");
        titleRow.className = "session-title-row";
        const titleEl = document.createElement("span");
        titleEl.className = "session-title";
        titleEl.textContent = s.title;
        titleEl.title = s.title;
        titleRow.appendChild(titleEl);

        const metaRow = document.createElement("div");
        metaRow.className = "session-meta";
        const timeSpan = document.createElement("span");
        timeSpan.textContent = `${formatSessionTimeLabel(s.updatedAt)} · ${s.messageCount} 条`;
        metaRow.appendChild(timeSpan);
        if (s.filename) {
          const fTag = document.createElement("span");
          fTag.className = "session-file-tag";
          fTag.title = s.filename;
          fTag.append(createIcon("file-archive", 10), document.createTextNode(s.filename));
          metaRow.appendChild(fTag);
        }

        main.append(titleRow, metaRow);

        const acts = document.createElement("div");
        acts.className = "session-actions";

        const renameBtn = document.createElement("button");
        renameBtn.type = "button";
        renameBtn.className = "session-act-btn";
        renameBtn.title = "重命名会话";
        renameBtn.appendChild(createIcon("pencil", 12));
        renameBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          renamingSessionId = s.id;
          renderHistoryList();
        });

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "session-act-btn danger";
        delBtn.title = "删除会话";
        delBtn.appendChild(createIcon("trash", 12));
        delBtn.addEventListener("click", async (ev) => {
          ev.stopPropagation();
          const wasActive = s.id === activeSessionId;
          const switchSeq = wasActive ? ++sessionSwitchSeq : sessionSwitchSeq;
          if (wasActive) {
            // Cancel any pending tail-drain BEFORE deleting so persistHistory cannot resurrect the deleted session
            abortActiveStream({ discardDrain: true });
          }
          const res = await sendBg<{
            ok: boolean;
            activeSessionId: string | null;
            activeSession: ChatSessionRecord | null;
            sessions?: ChatSessionSummary[];
          }>({ type: "DELETE_SESSION", sessionId: s.id });
          if (res?.ok) {
            sessionSummaries = res.sessions || [];
            if (wasActive && switchSeq === sessionSwitchSeq) {
              loadSessionIntoUI(res.activeSession || null);
            }
            renderHistoryList();
          }
        });

        acts.append(renameBtn, delBtn);
        row.append(main, acts);

        row.addEventListener("click", async () => {
          if (s.id === activeSessionId) {
            closeHistoryPanel();
            return;
          }
          const switchSeq = ++sessionSwitchSeq;
          // Flush any completed answer tail BEFORE switching, or abort active stream so no late SAVE_SESSION reverts activeSessionId
          if (finalizeActiveDrainNow) {
            const drainFinish = finalizeActiveDrainNow;
            finalizeActiveDrainNow = null;
            cancelActiveDrainOnly = null;
            drainFinish();
          } else {
            abortActiveStream({ discardDrain: true });
          }
          const res = await sendBg<{
            ok: boolean;
            session: ChatSessionRecord | null;
            sessions?: ChatSessionSummary[];
          }>({ type: "SWITCH_SESSION", sessionId: s.id });
          if (switchSeq !== sessionSwitchSeq) return;
          if (res?.ok) {
            if (res.sessions) sessionSummaries = res.sessions;
            loadSessionIntoUI(res.session || null);
            closeHistoryPanel();
          }
        });

        historyListEl.appendChild(row);
      }
    }
  }

  async function startFreshSession(): Promise<void> {
    const switchSeq = ++sessionSwitchSeq;
    closePopovers();
    closeHistoryPanel();
    loadSessionIntoUI(null);
    const res = await sendBg<{ ok: boolean; sessions?: ChatSessionSummary[] }>({
      type: "START_NEW_SESSION"
    }).catch(() => null);
    if (switchSeq === sessionSwitchSeq && res?.sessions) sessionSummaries = res.sessions;
  }

  function formatDurationSeconds(ms: number): string {
    const sec = Math.max(0.1, ms / 1000);
    return `${sec < 10 ? sec.toFixed(1) : Math.round(sec)}s`;
  }

  function buildProcessSummaryLabel(opts: {
    hasThinking: boolean;
    thinkingMs: number;
    traceCount: number;
    live: boolean;
    phase: "connecting" | "thinking" | "tooling" | "answering";
  }): string {
    if (opts.live) {
      if (opts.phase === "thinking") {
        const dur = opts.thinkingMs > 0 ? ` ${formatDurationSeconds(opts.thinkingMs)}` : "";
        const steps = opts.traceCount > 0 ? ` · ${opts.traceCount} 步协作` : "";
        return `深度思考中…${dur}${steps}`;
      }
      if (opts.phase === "tooling") {
        const thinkPart = opts.hasThinking ? `已思考 ${formatDurationSeconds(opts.thinkingMs)} · ` : "";
        return `${thinkPart}正在协作执行 · ${opts.traceCount} 步`;
      }
      if (opts.phase === "connecting") {
        return "多 Agent 实时调度中…";
      }
    }
    const parts: string[] = [];
    if (opts.hasThinking) {
      parts.push(`已思考 ${formatDurationSeconds(opts.thinkingMs)}`);
    }
    if (opts.traceCount > 0) {
      parts.push(`${opts.traceCount} 步协作`);
    }
    return parts.length > 0 ? parts.join(" · ") : "思考与工具协作";
  }

  function createProcessElement(opts: {
    lines: string[];
    thinking?: string;
    thinkingDurationMs?: number;
    live?: boolean;
    defaultOpen?: boolean;
    defaultTraceOpen?: boolean;
  }): {
    details: HTMLDetailsElement;
    summary: HTMLElement;
    statusSlot: HTMLSpanElement;
    summaryText: HTMLSpanElement;
    thinkingBlock: HTMLDivElement;
    thinkingTextEl: HTMLDivElement;
    traceSubDetails: HTMLDetailsElement;
    traceSubSummary: HTMLElement;
    traceScroll: HTMLDivElement;
    ul: HTMLUListElement;
    syncTraceSubSummary: (lines: readonly string[]) => void;
  } {
    const live = Boolean(opts.live);
    const details = document.createElement("details");
    details.className = "trace-box";
    if (opts.defaultOpen ?? live) details.open = true;

    const summary = document.createElement("summary");
    summary.appendChild(createIcon("chevron-right", 13, "svg-ico trace-chevron"));

    const statusSlot = document.createElement("span");
    statusSlot.style.display = "inline-flex";
    statusSlot.style.alignItems = "center";
    if (live) {
      const dot = document.createElement("span");
      dot.className = "pulse-dot";
      statusSlot.appendChild(dot);
    } else {
      statusSlot.appendChild(createIcon(opts.thinking ? "sparkles" : "git-branch", 12));
    }
    summary.appendChild(statusSlot);

    const summaryText = document.createElement("span");
    summaryText.textContent = buildProcessSummaryLabel({
      hasThinking: Boolean(opts.thinking),
      thinkingMs: opts.thinkingDurationMs || 0,
      traceCount: opts.lines.length,
      live,
      phase: live ? "connecting" : "answering"
    });
    summary.appendChild(summaryText);

    const thinkingBlock = document.createElement("div");
    thinkingBlock.className = "thinking-block";
    thinkingBlock.hidden = !opts.thinking;
    const thinkingTextEl = document.createElement("div");
    thinkingTextEl.className = "thinking-text";
    thinkingTextEl.textContent = opts.thinking || "";
    thinkingBlock.appendChild(thinkingTextEl);

    const traceSubDetails = document.createElement("details");
    traceSubDetails.className = "trace-sub";
    traceSubDetails.hidden = opts.lines.length === 0;
    if (opts.defaultTraceOpen) traceSubDetails.open = true;

    const traceSubSummary = document.createElement("summary");
    traceSubSummary.className = "trace-sub-summary";
    traceSubSummary.appendChild(createIcon("chevron-right", 11, "svg-ico trace-sub-chevron"));
    const traceSubLabel = document.createElement("span");
    traceSubLabel.className = "trace-sub-label";
    const traceSubSep = document.createElement("span");
    traceSubSep.className = "trace-sub-sep";
    traceSubSep.setAttribute("aria-hidden", "true");
    traceSubSep.textContent = "｜";
    const traceSubPreview = document.createElement("span");
    traceSubPreview.className = "trace-sub-preview";
    traceSubSummary.append(traceSubLabel, traceSubSep, traceSubPreview);

    const syncTraceSubSummary = (lines: readonly string[]) => {
      traceSubDetails.hidden = lines.length === 0;
      if (lines.length === 0) {
        traceSubLabel.textContent = "";
        traceSubPreview.textContent = "";
        traceSubSep.hidden = true;
        traceSubPreview.hidden = true;
        traceSubSummary.removeAttribute("title");
        return;
      }
      const latestRaw = lines[lines.length - 1] || "";
      const preview = formatTracePreviewLine(latestRaw);
      traceSubLabel.textContent = `协作日志 · ${lines.length} 步`;
      traceSubPreview.textContent = preview;
      traceSubSep.hidden = !preview;
      traceSubPreview.hidden = !preview;
      if (latestRaw.trim()) {
        traceSubSummary.title = latestRaw.trim();
      } else {
        traceSubSummary.removeAttribute("title");
      }
    };

    const traceScroll = document.createElement("div");
    traceScroll.className = "trace-list-scroll";
    const ul = document.createElement("ul");
    ul.className = "trace-list";
    for (const line of opts.lines) {
      const li = document.createElement("li");
      li.textContent = line;
      ul.appendChild(li);
    }
    traceScroll.appendChild(ul);
    syncTraceSubSummary(opts.lines);
    traceSubDetails.append(traceSubSummary, traceScroll);

    details.append(summary, thinkingBlock, traceSubDetails);
    return {
      details,
      summary,
      statusSlot,
      summaryText,
      thinkingBlock,
      thinkingTextEl,
      traceSubDetails,
      traceSubSummary,
      traceScroll,
      ul,
      syncTraceSubSummary
    };
  }

  function renderMessageNode(
    entry: ChatMessageEntry,
    defaultProcessOpen = false,
    defaultTraceOpen = false
  ): HTMLElement {
    const msg = document.createElement("div");
    msg.className = `msg ${entry.role}`;
    msg.dataset.msgId = entry.id;

    if (entry.role === "assistant") {
      const head = document.createElement("div");
      head.className = "msg-head";
      const avatar = document.createElement("span");
      avatar.className = "msg-avatar";
      avatar.appendChild(createBrandLogo(20));
      head.appendChild(avatar);
      if (entry.agentName) {
        const tag = document.createElement("span");
        tag.className = "agent-tag";
        tag.textContent = entry.agentName;
        head.appendChild(tag);
      }
      msg.appendChild(head);
    }

    const hasProcess =
      entry.role === "assistant" &&
      (Boolean(entry.thinking && entry.thinking.trim()) || (entry.trace && entry.trace.length > 0));
    if (hasProcess) {
      const { details } = createProcessElement({
        lines: entry.trace || [],
        thinking: entry.thinking,
        thinkingDurationMs: entry.thinkingDurationMs,
        live: false,
        defaultOpen: defaultProcessOpen,
        defaultTraceOpen
      });
      msg.appendChild(details);
    }

    if (Array.isArray(entry.images) && entry.images.length > 0) {
      const grid = document.createElement("div");
      grid.className = "msg-images";
      for (const imgAtt of entry.images) {
        const previewSrc = isSafeImageDataUrl(imgAtt.dataUrl)
          ? imgAtt.dataUrl
          : isSafeImageDataUrl(imgAtt.thumbDataUrl)
            ? imgAtt.thumbDataUrl
            : "";
        if (previewSrc) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "msg-img-btn";
          btn.title = `${imgAtt.name} (${imgAtt.width}×${imgAtt.height}) — 点击查看大图`;
          const el = document.createElement("img");
          el.className = "msg-img-thumb";
          el.src = previewSrc;
          el.alt = imgAtt.name || "粘贴图片";
          btn.appendChild(el);
          btn.addEventListener("click", () => {
            openImageLightbox(
              previewSrc,
              `${imgAtt.name} · ${imgAtt.width}×${imgAtt.height}${imgAtt.byteLength ? ` · ${formatCompactFileSize(imgAtt.byteLength)}` : ""}`
            );
          });
          grid.appendChild(btn);
        } else {
          const ph = document.createElement("span");
          ph.className = "msg-img-placeholder";
          ph.textContent = `图片：${imgAtt.name || "截图"}${imgAtt.width && imgAtt.height ? ` (${imgAtt.width}×${imgAtt.height})` : ""}`;
          grid.appendChild(ph);
        }
      }
      msg.appendChild(grid);
    }

    if (entry.text) {
      const bubble = document.createElement("div");
      bubble.className = "bubble";
      if (entry.role === "assistant") {
        renderSafeMarkdown(bubble, entry.text);
      } else {
        bubble.textContent = entry.text;
      }
      msg.appendChild(bubble);
    }

    if (entry.cards && entry.cards.length > 0) {
      const cbs = buildCardCallbacks();
      for (const card of entry.cards) {
        msg.appendChild(renderActionCard(card, cbs));
      }
    }

    const appendCopyButton = (
      actionsBar: HTMLElement,
      textToCopy: string,
      labels: { idle: string; copied: string; tipBeforeIcon?: boolean }
    ) => {
      const copyBtn = document.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "msg-action-btn copy";
      copyBtn.title = labels.idle;
      copyBtn.setAttribute("aria-label", labels.idle);
      copyBtn.appendChild(createIcon("copy", 14));
      const copyTip = document.createElement("span");
      copyTip.className = "msg-copy-tip";
      copyTip.setAttribute("aria-live", "polite");
      copyTip.hidden = true;
      let resetTimer: ReturnType<typeof setTimeout> | null = null;
      copyBtn.addEventListener("click", async () => {
        if (copyBtn.dataset.copying === "1") return;
        copyBtn.dataset.copying = "1";
        let ok = false;
        try {
          ok = await copyTextToClipboard(textToCopy, shadow);
        } finally {
          delete copyBtn.dataset.copying;
        }
        if (resetTimer !== null) clearTimeout(resetTimer);
        copyBtn.classList.remove("copied", "copy-err");
        copyTip.classList.remove("ok", "err");
        copyTip.hidden = false;
        actionsBar.classList.add("is-feedback");
        if (ok) {
          copyBtn.classList.add("copied");
          copyBtn.title = labels.copied;
          copyBtn.replaceChildren(createIcon("check", 14));
          copyTip.classList.add("ok");
          copyTip.textContent = "已复制";
        } else {
          copyBtn.classList.add("copy-err");
          copyBtn.title = "复制失败，请手动选中复制";
          copyBtn.replaceChildren(createIcon("x", 14));
          copyTip.classList.add("err");
          copyTip.textContent = "复制失败";
        }
        resetTimer = setTimeout(() => {
          resetTimer = null;
          copyBtn.classList.remove("copied", "copy-err");
          copyBtn.title = labels.idle;
          copyBtn.replaceChildren(createIcon("copy", 14));
          copyTip.hidden = true;
          copyTip.textContent = "";
          actionsBar.classList.remove("is-feedback");
        }, 1600);
      });
      if (labels.tipBeforeIcon) {
        actionsBar.append(copyTip, copyBtn);
      } else {
        actionsBar.append(copyBtn, copyTip);
      }
    };

    if (entry.role === "assistant") {
      const copyableText = getCopyableAnswerText(entry);
      const showCopy = copyableText.trim().length > 0;
      const showRedo = canRegenerateAssistantEntry(entry, chatHistory, turnReplayStore.has(entry.id));

      if (showRedo || showCopy) {
        const actionsBar = document.createElement("div");
        actionsBar.className = "msg-actions";

        if (showRedo) {
          const redoBtn = document.createElement("button");
          redoBtn.type = "button";
          redoBtn.className = "msg-action-btn redo";
          redoBtn.title = busy ? "当前有回答正在生成，请稍候" : "重新生成回答";
          redoBtn.setAttribute("aria-label", "重新生成回答");
          redoBtn.disabled = busy;
          redoBtn.appendChild(createIcon("rotate-cw", 14));
          redoBtn.addEventListener("click", () => {
            void handleRegenerateAssistantMessage(entry.id);
          });
          actionsBar.appendChild(redoBtn);
        }

        if (showCopy) {
          appendCopyButton(actionsBar, copyableText, {
            idle: "复制回答（不含思考内容）",
            copied: "已复制回答"
          });
        }

        msg.appendChild(actionsBar);
      }
    } else if (entry.text && entry.text.trim().length > 0) {
      const actionsBar = document.createElement("div");
      actionsBar.className = "msg-actions user-msg-actions";
      appendCopyButton(actionsBar, entry.text, {
        idle: "复制消息",
        copied: "已复制消息",
        tipBeforeIcon: true
      });
      msg.appendChild(actionsBar);
    }

    return msg;
  }

  async function handleRegenerateAssistantMessage(entryId: string): Promise<void> {
    if (busy || inspectingFile) return;
    const startSessionId = activeSessionId;
    const plan = planRegenerationSlice(chatHistory, entryId);
    if (!plan) return;
    const target = chatHistory[plan.targetIndex];
    const memReplay = turnReplayStore.get(entryId);
    if (!canRegenerateAssistantEntry(target, chatHistory, Boolean(memReplay))) return;

    let replayParams: MultiAgentTurnParams | null = null;
    if (memReplay) {
      replayParams = {
        ...memReplay,
        images: memReplay.images ? [...memReplay.images] : undefined
      };
    } else if (target.replay && isReplayableAgentIntent(target.replay.intent)) {
      if (target.replay.requiresMemoryPayload) {
        await confirmDock.notice({
          title: "无法直接重做该条回答",
          tone: "info",
          description:
            "页面刷新后，该条回答依赖的本地文件预检 / 表格 / 诊断原始上下文已释放，请重新发送文件或重新点击对应卡片按钮后再试。"
        });
        return;
      }
      const promptText = String(target.replay.prompt || "").trim();
      if (target.replay.hasImages) {
        if (!promptText) {
          await confirmDock.notice({
            title: "无法直接重做纯图片提问",
            tone: "info",
            description:
              "页面刷新后，该条纯图片提问的原图已不在内存中（仅保留预览缩略图），请重新 Ctrl+V 粘贴图片后发送。"
          });
          return;
        }
        const proceedTextOnly = await confirmDock.ask<boolean>({
          title: "原图已释放，是否仅按文字重做？",
          tone: "warn",
          description: "页面刷新后，该条提问附带的高清原图已不在内存中（仅保留预览缩略图）。",
          options: [
            {
              value: true,
              label: "仅按文字重新生成",
              description: "忽略已释放的原图附件",
              tone: "primary"
            },
            {
              value: false,
              label: "取消，保留当前回答",
              description: "可自行重新粘贴图片后再发送",
              recommended: true
            }
          ],
          cancelValue: false
        });
        if (!proceedTextOnly) return;
      }
      replayParams = {
        intent: target.replay.intent,
        prompt: target.replay.prompt || "",
        sampleMode: target.replay.sampleMode
      };
    } else {
      const legacyPrompt = findLegacyUserPromptForEntry(target, chatHistory);
      if (!legacyPrompt) return;
      replayParams = {
        intent: "user_chat",
        prompt: legacyPrompt
      };
    }

    if (plan.removedHasUploadCard && hasActiveLocalTransferOrBatch()) {
      await confirmDock.notice({
        title: "存在进行中的上传任务",
        tone: "warn",
        description: "该回答之后包含正在进行的分片上传或批量队列，请等待本地传输完成或暂停后再重做历史回答。"
      });
      return;
    }

    if (plan.trailingMessageCount > 0) {
      const confirmed = await confirmDock.ask<boolean>({
        title: "确认重做该条历史回答？",
        badge: `将清除后续 ${plan.trailingMessageCount} 条`,
        tone: "warn",
        description: `重做将移除其后的 ${plan.trailingMessageCount} 条对话记录，并从此处上下文用当前模型重新生成。`,
        footnote: plan.removedHasUploadCard
          ? "仅移除聊天区里的上传记录卡片显示，不会撤销已提交到服务端的任务。"
          : undefined,
        options: [
          {
            value: true,
            label: "确认清除并重新生成",
            tone: "danger"
          },
          {
            value: false,
            label: "取消，保留现有对话",
            recommended: true,
            tone: "primary"
          }
        ],
        cancelValue: false
      });
      if (!confirmed) return;
    }

    // Re-validate state and recompute slice indices after awaiting inline confirmation dialogs
    if (busy || inspectingFile || activeSessionId !== startSessionId) return;
    const latestPlan = planRegenerationSlice(chatHistory, entryId);
    if (!latestPlan) return;
    if (latestPlan.removedHasUploadCard && hasActiveLocalTransferOrBatch()) {
      await confirmDock.notice({
        title: "存在进行中的上传任务",
        tone: "warn",
        description: "该回答之后包含正在进行的分片上传或批量队列，请等待本地传输完成或暂停后再重做历史回答。"
      });
      return;
    }

    // Remove the targeted assistant node and every newer sibling message node
    const removedIds = new Set(latestPlan.removedMessages.map((m) => m.id));
    for (const node of Array.from(messagesEl.querySelectorAll<HTMLElement>(".msg[data-msg-id]"))) {
      const nid = node.dataset.msgId;
      if (nid && removedIds.has(nid)) {
        node.remove();
      }
    }
    chatHistory = latestPlan.keptMessages;
    if (chatHistory.length > 0) {
      persistHistory();
    }
    runMultiAgentTurn(replayParams);
  }

  function appendChatEntry(entry: ChatMessageEntry, persist = true): HTMLElement {
    chatHistory.push(entry);
    syncWelcomeVisibility();
    const node = renderMessageNode(entry);
    messagesEl.appendChild(node);
    scrollBottom(true);
    if (persist) persistHistory();
    return node;
  }

  function setBusy(nextBusy: boolean): void {
    busy = nextBusy;
    syncSendButtonState();
    for (const btn of Array.from(messagesEl.querySelectorAll<HTMLButtonElement>(".msg-action-btn.redo"))) {
      btn.disabled = nextBusy;
      btn.title = nextBusy ? "当前有回答正在生成，请稍候" : "重新生成回答";
    }
    for (const chipBtn of Array.from(contextChipBar.querySelectorAll<HTMLButtonElement>(".ctx-chip-btn"))) {
      chipBtn.disabled = nextBusy;
    }
  }

  function buildCardCallbacks(): CardCallbacks {
    return {
      confirmAction: (spec) => confirmDock.ask(spec),
      onSelectDataset: (cand, options) => void handleSelectDataset(cand, options),
      onChangeSampleMode: (mode) => void handleSampleModeChange(mode),
      onConfirmSwitchBatch: (mode, options) => void handleSwitchBatch(mode, options),
      onSkipPageLinkToConfirm: (cand, sampleMode, btnEl) =>
        handleSkipPageLinkToConfirm(cand, sampleMode, btnEl),
      onContinueNextUpload: () => handleContinueNextUpload(),
      onConfirmUpload: (cardData, btnEl) => void handleStartChunkedUpload(cardData, btnEl),
      onPauseUpload: (snap) => handlePauseUpload(snap),
      onResumeUpload: (snap) => handleResumeUpload(snap),
      onCancelUpload: (snap) => handleCancelUpload(snap),
      onDiagnoseUpload: (snap, options) => handleDiagnoseUpload(snap, options),
      hasLocalFile: (fileIdLocal) => Boolean(localFileStore.getFileById(fileIdLocal)),
      onDownloadTemplate: (params, btnEl) => void handleDownloadOfficialTemplate(params, btnEl),
      onRequestTransformFile: (params) => void handleRequestTransformFile(params),
      onExportDraftJson: (cardData, statusEl, btnEl) => void handleExportDraftJson(cardData, statusEl, btnEl),
      onExportDraftZip: (cardData, btnEl, statusEl) => void handleExportDraftZip(cardData, btnEl, statusEl),
      onStageDraftForUpload: (cardData, btnEl, statusEl) => void handleStageDraftForUpload(cardData, btnEl, statusEl),
      onSaveAutoTempDraft: (cardData, statusEl, btnEl) => void handleSaveAutoTempDraft(cardData, statusEl, btnEl),
      onSaveManualFormDraft: (cardData, sample, statusEl, btnEl) =>
        void handleSaveManualFormDraft(cardData, sample, statusEl, btnEl),
      onSubmitOnlineForm: (cardData, sample, statusEl, btnEl) =>
        void handleSubmitOnlineForm(cardData, sample, statusEl, btnEl),
      onUploadFormAttachment: (cardData, statusEl, btnEl) =>
        handleUploadFormAttachment(cardData, statusEl, btnEl),
      onDownloadCachedArtifact: (artifact, statusEl, btnEl) =>
        handleDownloadCachedArtifact(artifact, statusEl, btnEl),
      onDiscardCurrentFile: (btnEl) => handleDiscardCurrentFile(btnEl),
      onRepickFile: () => {
        if (busy && commitActiveStreamBeforeAction) commitActiveStreamBeforeAction();
        fileInput.value = "";
        fileInput.click();
      },
      onStartBatchUpload: (picked, cardData, btnEl) =>
        void handleStartBatchUpload(picked, cardData, btnEl),
      onPauseBatchQueue: (batchId) => handlePauseBatchQueue(batchId),
      onResumeBatchQueue: (batchId) => handleResumeBatchQueue(batchId),
      onCancelBatchQueue: (batchId) => handleCancelBatchQueue(batchId),
      onBatchItemPause: (batchId, qid) => handleBatchItemPause(batchId, qid),
      onBatchItemResume: (batchId, qid) => handleBatchItemResume(batchId, qid),
      onBatchItemRetry: (batchId, qid) => handleBatchItemRetry(batchId, qid),
      onBatchItemCancel: (batchId, qid) => handleBatchItemCancel(batchId, qid),
      onBatchItemDiagnose: (item) => handleBatchItemDiagnose(item),
      onNavigatePlatform: (cand, opts) => void handleNavigatePlatform(cand, opts),
      onApplyTemplateDesign: (ir, statusEl, btnEl) => void handleApplyTemplateDesign(ir, statusEl, btnEl),
      onSavePlatformTemplate: (ir, controls) => void handleSavePlatformTemplate(ir, controls),
      onUpdateTemplateDraftMeta: (ir) => {
        activeTemplateDraft = ir;
        scheduleDebouncedPersistHistory();
      },
      onCopyTemplateDesignJson: async (jsonText, btnEl, statusEl) => {
        const ok = await copyTextToClipboard(jsonText, shadow);
        statusEl.hidden = false;
        statusEl.className = `nav-status-line ${ok ? "ok" : "err"}`;
        statusEl.textContent = ok
          ? "已复制标准模板 JSON（可在编辑器点击「JSON解析」导入）。"
          : "复制失败，请点击「下载 JSON」。";
        if (ok) {
          btnEl.textContent = "已复制";
          window.setTimeout(() => {
            btnEl.replaceChildren(createIcon("copy", 12), document.createTextNode("复制 JSON"));
          }, 1500);
        }
      },
      onDownloadTemplateDesignJson: (jsonText, fileName, statusEl) => {
        const blob = new Blob([jsonText], { type: "application/json; charset=utf-8" });
        triggerBrowserBlobDownload(blob, fileName);
        statusEl.hidden = false;
        statusEl.className = "nav-status-line ok";
        statusEl.textContent = `已下载 ${fileName}（${(blob.size / 1024).toFixed(1)} KB），可在编辑器点击「JSON解析」导入。`;
      },
      onDesignTemplateFromFile: (fileIdLocal) => void handleDesignTemplateFromFile(fileIdLocal),
      onTemplateNextStepAction: (action, stepData, controls) =>
        void handleTemplateNextStepAction(action, stepData, controls),
      onUpdateDatasetDraftMeta: (ir) => {
        activeDatasetDraft = ir;
        scheduleDebouncedPersistHistory();
      },
      onCreatePlatformDataset: (ir, controls) =>
        void handleCreatePlatformDataset(ir, controls),
      onDatasetNextStepAction: (action, dsData, controls) =>
        void handleDatasetNextStepAction(action, dsData, controls),
      onDraftRecoveryAction: (action, recoveryData, controls) =>
        void handleDraftRecoveryAction(action, recoveryData, controls),
      onExecutePlatformAction: (action, controls) =>
        void handleExecutePlatformAction(action, controls),
      onUploadPrepublishFile: (file, action, controls) =>
        void handleUploadPrepublishFile(file, action, controls),
      onDatasetExportAction: (op, exportData, controls) =>
        void handleDatasetExportAction(op, exportData, controls),
      onRetryCanvasEditBatch: (batch, controls) => {
        const msgId = controls.cardEl.closest<HTMLElement>(".msg")?.dataset.msgId || "";
        void runCanvasEditBatchOnPage(msgId, batch, true);
      },
      onCanvasQuickAction: (action, controls) => {
        const edCtx = readTemplateEditorContext();
        const flowMeta = readTemplateFlowBasicMeta(edCtx.flowDataKey);
        const stepData: TemplateNextStepCardData = {
          step: edCtx.widgetCount > 0 ? "editor_ready" : "editor_empty",
          templateType: (edCtx.editorType || flowMeta?.templateType || activeTemplateDraft?.templateType || "0") === "1" ? "1" : "0",
          templateName: flowMeta?.templateName || activeTemplateDraft?.templateName || "当前模板",
          templateDescription: flowMeta?.templateDescription || activeTemplateDraft?.templateDescription,
          visibility: flowMeta?.visibility || activeTemplateDraft?.visibility || "1",
          directoryId: flowMeta?.directoryId || activeTemplateDraft?.directoryId,
          directoryName: activeTemplateDraft?.directoryName,
          templateId: readCurrentEditorDraftId() || activeTemplateDraft?.templateId || null,
          widgetCount: edCtx.widgetCount,
          missingSections: edCtx.missingSections
        };
        void handleTemplateNextStepAction(action, stepData, controls);
      },
      onOpenClarificationDock: (clarifyData, controls) => {
        const msgId = controls.cardEl.closest<HTMLElement>(".msg")?.dataset.msgId || "";
        void openClarificationDock(msgId, clarifyData);
      }
    };
  }

  const clarificationDraftCache = new Map<string, UserClarificationAnswerRecord[]>();

  function updateClarificationCard(
    entryId: string,
    promptId: string,
    patch: Partial<UserClarificationCardData>
  ): void {
    const entry =
      (entryId ? chatHistory.find((m) => m.id === entryId) : undefined) ||
      chatHistory.find((m) =>
        m.cards?.some(
          (c) =>
            c.kind === "user_clarification" &&
            (c.data as unknown as UserClarificationCardData)?.promptId === promptId
        )
      );
    const targetCard = entry?.cards?.find(
      (c) =>
        c.kind === "user_clarification" &&
        (c.data as unknown as UserClarificationCardData)?.promptId === promptId
    );
    if (targetCard) {
      targetCard.data = {
        ...(targetCard.data as Record<string, unknown>),
        ...patch
      };
    }
    const domCard = messagesEl.querySelector<HTMLElement>(
      `.card[data-clarify-prompt-id="${CSS.escape(promptId)}"]`
    );
    if (domCard && targetCard) {
      domCard.replaceWith(renderActionCard(targetCard, buildCardCallbacks()));
    }
    if (targetCard) {
      persistHistory();
    }
  }

  async function openClarificationDock(
    entryId: string,
    clarifyData: UserClarificationCardData
  ): Promise<void> {
    if (!clarifyData?.promptId || !Array.isArray(clarifyData.questions) || clarifyData.questions.length === 0) {
      return;
    }
    if (busy || inspectingFile) return;

    const ownerSessionId = activeSessionId;
    const cachedDrafts = clarificationDraftCache.get(clarifyData.promptId);

    const outcome = await confirmDock.askQuestions({
      promptId: clarifyData.promptId,
      title: clarifyData.title || "请确认以下需求",
      questions: clarifyData.questions,
      initialAnswers: cachedDrafts ?? clarifyData.answers
    });

    if (activeSessionId !== ownerSessionId) {
      return;
    }

    if (outcome.status === "dismissed") {
      if (outcome.draftAnswers.length > 0) {
        clarificationDraftCache.set(clarifyData.promptId, outcome.draftAnswers);
        if (clarificationDraftCache.size > 24) {
          const oldestKey = clarificationDraftCache.keys().next().value;
          if (oldestKey) clarificationDraftCache.delete(oldestKey);
        }
      }
      if (clarifyData.status !== "answered") {
        updateClarificationCard(entryId, clarifyData.promptId, { status: "dismissed" });
      }
      return;
    }

    const submittedText = formatClarificationAnswersForChat(clarifyData, outcome.answers);
    if (!submittedText) {
      updateClarificationCard(entryId, clarifyData.promptId, { status: "dismissed" });
      return;
    }

    clarificationDraftCache.delete(clarifyData.promptId);
    updateClarificationCard(entryId, clarifyData.promptId, {
      status: "answered",
      answers: outcome.answers,
      submittedText,
      answeredAt: Date.now()
    });

    if (busy || inspectingFile) return;

    appendChatEntry({
      id: createPrefixedId("msg"),
      role: "user",
      text: submittedText,
      timestamp: Date.now()
    });
    runMultiAgentTurn({
      intent: clarifyData.sourceIntent || "user_chat",
      prompt: submittedText,
      activeTemplateDraft,
      activeDatasetDraft
    });
  }

  const executedCanvasBatchIds = new Set<string>();

  async function runCanvasEditBatchOnPage(
    entryId: string,
    batch: CanvasEditBatchCardData,
    isRetry = false
  ): Promise<void> {
    if (!batch?.batchId || !Array.isArray(batch.operations) || batch.operations.length === 0) return;
    if (!isRetry && executedCanvasBatchIds.has(batch.batchId)) return;
    executedCanvasBatchIds.add(batch.batchId);

    const updateBatchCard = (patch: Partial<CanvasEditBatchCardData>) => {
      const entry = entryId ? chatHistory.find((m) => m.id === entryId) : undefined;
      const targetCard = entry?.cards?.find(
        (c) =>
          c.kind === "canvas_edit_batch" &&
          (c.data as unknown as CanvasEditBatchCardData).batchId === batch.batchId
      );
      if (targetCard) {
        targetCard.data = {
          ...(targetCard.data as Record<string, unknown>),
          ...patch
        };
      }
      const domCard = messagesEl.querySelector<HTMLElement>(
        `.card[data-canvas-batch-id="${CSS.escape(batch.batchId)}"]`
      );
      if (domCard && targetCard) {
        domCard.replaceWith(renderActionCard(targetCard, buildCardCallbacks()));
      }
      persistHistory();
    };

    const priorResults = Array.isArray(batch.results) ? [...batch.results] : [];
    const failedIndices =
      isRetry && priorResults.length > 0
        ? batch.operations
            .map((_, idx) => idx)
            .filter((idx) => !priorResults[idx]?.ok)
        : batch.operations.map((_, idx) => idx);
    if (isRetry && priorResults.length > 0 && failedIndices.length === 0) {
      updateBatchCard({
        status: "done",
        statusNote: "全部画布修改项均已成功，无需重复执行。"
      });
      return;
    }
    const opsToExecute = failedIndices.map((idx) => batch.operations[idx]);
    const isPartialSubsetRetry = isRetry && opsToExecute.length < batch.operations.length;

    updateBatchCard({
      status: "running",
      statusNote: isPartialSubsetRetry
        ? `正在重试失败的 ${opsToExecute.length} 项画布修改（已跳过 ${batch.operations.length - opsToExecute.length} 项已成功项）…`
        : "正在模板画布上原地执行修改…"
    });
    const vis = beginVisualAutomationTask(
      `Agent 正在画布原地修改：${batch.summary.slice(0, 26)}`,
      isPartialSubsetRetry ? `重试 ${opsToExecute.length} / ${batch.operations.length} 项` : `共 ${batch.operations.length} 项`
    );

    try {
      const res = await executeLiveCanvasEditBatch(opsToExecute, {
        visual: vis,
        activeDraftIr: activeTemplateDraft
      });
      if (res.updatedDraftIr) {
        activeTemplateDraft = res.updatedDraftIr;
      }
      const mergedResults = isPartialSubsetRetry
        ? batch.operations.map((op, idx) => {
            const retrySlot = failedIndices.indexOf(idx);
            if (retrySlot >= 0 && res.results[retrySlot]) {
              return res.results[retrySlot];
            }
            return (
              priorResults[idx] || {
                op,
                ok: false,
                method: "failed" as const,
                detail: "尚未执行该项修改"
              }
            );
          })
        : res.results;
      const okCount = mergedResults.filter((r) => r.ok).length;
      const nextStatus: CanvasEditBatchCardData["status"] = res.aborted
        ? "aborted"
        : okCount === batch.operations.length
          ? "done"
          : okCount > 0
            ? "partial"
            : "failed";
      const edCtxAfter = readTemplateEditorContext();
      const mergedNote = isPartialSubsetRetry
        ? nextStatus === "done"
          ? `重试成功，全部 ${okCount} 项画布修改已完成。`
          : `已重试 ${opsToExecute.length} 项失败项，当前累计完成 ${okCount}/${batch.operations.length} 项。${res.note}`
        : res.note;
      updateBatchCard({
        status: nextStatus,
        editorType: edCtxAfter.editorType || batch.editorType || "0",
        canSaveDraft: hasEditorSaveDraftButton(),
        results: mergedResults,
        durationMs: res.durationMs,
        statusNote: mergedNote
      });
      refreshPageSyncBar();
      if (res.aborted) {
        vis.finish("aborted", "已手动停止画布原地修改", 2400);
      } else if (nextStatus === "done") {
        vis.finish("ok", `画布修改已完成（${okCount} 项，${(res.durationMs / 1000).toFixed(1)}s）`, 2800);
      } else {
        vis.finish("warn", mergedNote.slice(0, 58), 3200);
      }
    } catch (err) {
      const errMsg = `画布原地修改异常：${err instanceof Error ? err.message : "未知错误"}`;
      updateBatchCard({
        status: priorResults.some((r) => r.ok) ? "partial" : "failed",
        ...(priorResults.length > 0 ? { results: priorResults } : {}),
        statusNote: errMsg
      });
      vis.finish("warn", errMsg.slice(0, 58), 3200);
    }
  }

  function isActiveUploadStatus(status: UploadTaskSnapshot["status"]): boolean {
    return status === "prechecking" || status === "uploading" || status === "merging" || status === "polling";
  }

  function clearUploadReconnectTimer(taskId: string): void {
    const t = reconnectTimers.get(taskId);
    if (t !== undefined) {
      clearTimeout(t);
      reconnectTimers.delete(taskId);
    }
  }

  function ensureUploadLiveTimer(): void {
    if (uploadLiveTimerId !== null) return;
    if (!refreshUploadCardElapsedTimers(messagesEl)) return;
    uploadLiveTimerId = setInterval(() => {
      const hasAny = refreshUploadCardElapsedTimers(messagesEl);
      if (!hasAny && uploadLiveTimerId !== null) {
        clearInterval(uploadLiveTimerId);
        uploadLiveTimerId = null;
      }
    }, 1000);
  }

  function markUploadInterrupted(snap: UploadTaskSnapshot, reason: string): void {
    clearUploadReconnectTimer(snap.taskId);
    pendingReattachSeeds.delete(snap.taskId);
    liveUploadSnapshots.delete(snap.taskId);
    activeUploadStarts.delete(snap.datasetId);
    const now = Date.now();
    applyUploadSnapshotToUI({
      ...snap,
      status: "upload_failed",
      phase: "10",
      phaseLabel: UPLOAD_PHASE_LABELS["10"],
      failureReason: reason,
      inFlightChunks: 0,
      speedBytesPerSec: 0,
      etaSeconds: null,
      canPause: false,
      canResume: true,
      canCancel: false,
      canDiagnose: true,
      updatedAt: now,
      diagnostics: snap.diagnostics
        ? {
            ...snap.diagnostics,
            activeChunkNumbers: [],
            activeStage: "idle",
            activityLabel: "上传中断，支持断点续传",
            activitySince: now
          }
        : undefined
    });
  }

  function setUploadReconnectingBanner(snap: UploadTaskSnapshot, label: string, reconnectCount?: number): void {
    const now = Date.now();
    const baseDiag = snap.diagnostics ?? {
      targetConcurrency: UPLOAD_CONFIG.initialInFlightChunksPerFile,
      minConcurrency: UPLOAD_CONFIG.minInFlightChunksPerFile,
      maxConcurrency: UPLOAD_CONFIG.maxInFlightChunksPerFile,
      currentTimeoutMs: UPLOAD_CONFIG.chunkTimeoutMs,
      avgSpeedBytesPerSec: snap.speedBytesPerSec || 0,
      recentSpeedBytesPerSec: snap.speedBytesPerSec || 0,
      retryCount: 0,
      timeoutCount: 0,
      reconnectCount: 0,
      prefetchHits: 0,
      activeChunkNumbers: [],
      activeStage: "reconnecting" as const,
      activityLabel: label,
      activitySince: now,
      lastAdjustReason: null,
      recentChunks: []
    };
    const updated: UploadTaskSnapshot = {
      ...snap,
      inFlightChunks: 0,
      updatedAt: now,
      diagnostics: {
        ...baseDiag,
        reconnectCount: reconnectCount ?? baseDiag.reconnectCount,
        activeChunkNumbers: [],
        activeStage: "reconnecting",
        activityLabel: label,
        activitySince: now
      }
    };
    liveUploadSnapshots.set(updated.taskId, updated);
    applyUploadSnapshotToUI(updated);
  }

  function applyUploadSnapshotToUI(snapshot: UploadTaskSnapshot): void {
    if (isActiveUploadStatus(snapshot.status)) {
      liveUploadSnapshots.set(snapshot.taskId, snapshot);
    } else {
      liveUploadSnapshots.delete(snapshot.taskId);
      pendingReattachSeeds.delete(snapshot.taskId);
      if (UPLOAD_TERMINAL_PHASES.has(snapshot.phase)) {
        autoReconnectCounts.delete(snapshot.taskId);
        clearUploadReconnectTimer(snapshot.taskId);
      }
    }

    // 1. Update matching single progress card OR batch upload queue inside current chatHistory
    let updatedHistory = false;
    let touchedBatchId: string | null = null;
    let shouldPumpBatch = false;

    const mapSnapshotToBatchState = (
      st: UploadTaskSnapshot["status"]
    ): BatchUploadQueueItem["state"] => {
      if (st === "prechecking" || st === "uploading" || st === "merging") return "running";
      if (st === "polling") return "polling";
      if (st === "completed") return "completed";
      if (st === "paused") return "paused";
      if (st === "cancelled") return "cancelled";
      return "failed";
    };

    const batchRef = taskIdToBatchRef.get(snapshot.taskId);
    if (batchRef) {
      const q = liveBatchQueues.get(batchRef.batchId);
      const item = q?.items.find((it) => it.queueItemId === batchRef.queueItemId);
      if (q && item) {
        const prevState = item.state;
        const nextState = mapSnapshotToBatchState(snapshot.status);
        item.snapshot = snapshot;
        item.state = nextState;
        if (nextState === "failed") {
          item.errorMessage = snapshot.failureReason || item.errorMessage || "上传或解析失败";
        } else if (nextState === "running" || nextState === "polling" || nextState === "completed") {
          item.errorMessage = null;
        }
        q.updatedAt = Date.now();
        touchedBatchId = q.batchId;
        updatedHistory = true;
        if (prevState === "running" && nextState !== "running") {
          shouldPumpBatch = true;
        }
      }
    }

    for (const entry of chatHistory) {
      if (!entry.cards) continue;
      for (const card of entry.cards) {
        if (card.kind === "upload_progress") {
          const existing = card.data?.snapshot as UploadTaskSnapshot | undefined;
          if (existing?.taskId === snapshot.taskId) {
            card.data.snapshot = snapshot;
            updatedHistory = true;
          }
        } else if (card.kind === "batch_upload_progress" && card.data?.queue) {
          const q = card.data.queue as BatchUploadQueueSnapshot;
          const it = q.items?.find((x) => x.taskId === snapshot.taskId);
          if (it) {
            if (!touchedBatchId) {
              const prevState = it.state;
              const nextState = mapSnapshotToBatchState(snapshot.status);
              it.snapshot = snapshot;
              it.state = nextState;
              if (nextState === "failed") {
                it.errorMessage = snapshot.failureReason || it.errorMessage || "上传或解析失败";
              }
              q.updatedAt = Date.now();
              touchedBatchId = q.batchId;
              liveBatchQueues.set(q.batchId, q);
              if (prevState === "running" && nextState !== "running") {
                shouldPumpBatch = true;
              }
            }
            updatedHistory = true;
          }
        }
      }
    }

    // 2. Smoothly update live DOM element in place without flickering (preserves diagnostics open state)
    const liveCardEl = messagesEl.querySelector(
      `.card[data-upload-task-id="${CSS.escape(snapshot.taskId)}"]`
    ) as HTMLElement | null;
    if (liveCardEl) {
      populateUploadProgressCard(liveCardEl, snapshot, buildCardCallbacks());
    }
    if (touchedBatchId) {
      renderBatchQueueCardInPlace(touchedBatchId);
    }
    ensureUploadLiveTimer();

    // 3. Sync workflow stage and persist only on milestone state/phase changes
    if (snapshot.status === "completed") currentStage = "completed";
    else if (snapshot.status === "parse_failed" || snapshot.status === "upload_failed") currentStage = "failed";
    else if (snapshot.status === "uploading" || snapshot.status === "merging" || snapshot.status === "polling") {
      currentStage = "uploading";
    }

    if (
      UPLOAD_TERMINAL_PHASES.has(snapshot.phase) ||
      snapshot.status === "paused" ||
      snapshot.status === "polling"
    ) {
      activeUploadStarts.delete(snapshot.datasetId);
    }

    const sig = `${snapshot.status}:${snapshot.phase}:${snapshot.fileId || ""}:${snapshot.historyRecordId || ""}`;
    if (updatedHistory && (lastSavedUploadSig.get(snapshot.taskId) !== sig || UPLOAD_TERMINAL_PHASES.has(snapshot.phase))) {
      lastSavedUploadSig.set(snapshot.taskId, sig);
      persistHistory();
    }

    if (shouldPumpBatch && touchedBatchId) {
      pumpBatchQueue(touchedBatchId);
    }
  }

  function handleReattachOutcome(
    taskId: string,
    attached: boolean,
    remoteSnapshot: UploadTaskSnapshot | null
  ): void {
    const seed = pendingReattachSeeds.get(taskId) || liveUploadSnapshots.get(taskId);
    pendingReattachSeeds.delete(taskId);
    if (!seed) {
      if (remoteSnapshot) applyUploadSnapshotToUI(remoteSnapshot);
      return;
    }

    if (attached) {
      if (remoteSnapshot) applyUploadSnapshotToUI(remoteSnapshot);
      return;
    }

    if (
      remoteSnapshot &&
      (UPLOAD_TERMINAL_PHASES.has(remoteSnapshot.phase) || remoteSnapshot.status === "paused")
    ) {
      applyUploadSnapshotToUI(remoteSnapshot);
      return;
    }

    const latest = remoteSnapshot && remoteSnapshot.uploadedChunks >= seed.uploadedChunks ? remoteSnapshot : seed;

    // Post-upload server merge / parse polling only needs fileId
    if ((latest.status === "merging" || latest.status === "polling" || ["1", "2", "3", "4"].includes(latest.phase)) && latest.fileId) {
      try {
        ensureUploadPort().postMessage({ type: "POLL_EXISTING_UPLOAD", snapshot: latest });
      } catch (err) {
        console.warn("[mat-agents] Re-attach poll failed:", err);
        markUploadInterrupted(latest, "后台连接恢复失败，请刷新页面查看平台「上传下载记录」。");
      }
      return;
    }

    // Never auto-restart before chunk 1 obtained a fileId (prevents duplicate tasks on server)
    if (!latest.fileId) {
      markUploadInterrupted(
        latest,
        "首片注册阶段后台连接断开，为避免重复创建上传任务已停止。请点击「继续上传」重新发起。"
      );
      return;
    }

    // Require live browser File handle for automatic chunk resumption
    if (!localFileStore.getFileById(latest.fileIdLocal)) {
      markUploadInterrupted(
        latest,
        "后台连接断开且本地文件句柄已释放，请点击「重选原文件并续传」。"
      );
      return;
    }

    const maxAttempts = UPLOAD_CONFIG.maxAutoReconnectAttempts;
    const used = autoReconnectCounts.get(taskId) ?? 0;
    if (used >= maxAttempts) {
      markUploadInterrupted(
        latest,
        `后台连接多次断开（已自动断点续传 ${maxAttempts} 次），已停止自动重试。请检查网络后点击「继续上传（断点续传）」。`
      );
      return;
    }

    const nextCount = used + 1;
    autoReconnectCounts.set(taskId, nextCount);
    const backoffMs = 1500 * Math.pow(2, used); // 1.5s -> 3s -> 6s
    const delayLabel = (backoffMs / 1000).toFixed(backoffMs % 1000 === 0 ? 0 : 1);
    setUploadReconnectingBanner(
      latest,
      `后台已重启，${delayLabel}s 后自动断点续传（第 ${nextCount}/${maxAttempts} 次）…`,
      nextCount
    );

    clearUploadReconnectTimer(taskId);
    const timer = setTimeout(() => {
      reconnectTimers.delete(taskId);
      const current = liveUploadSnapshots.get(taskId);
      if (!current || !isActiveUploadStatus(current.status)) return;
      if (!localFileStore.getFileById(current.fileIdLocal)) {
        markUploadInterrupted(current, "本地文件句柄已释放，请点击「重选原文件并续传」。");
        return;
      }
      try {
        activeUploadStarts.add(current.datasetId);
        ensureUploadPort().postMessage({
          type: "RESUME_UPLOAD",
          taskId: current.taskId,
          fileIdLocal: current.fileIdLocal,
          seed: current,
          isAutoReconnect: true,
          reconnectCount: nextCount
        });
      } catch (err) {
        console.warn("[mat-agents] Auto-resume postMessage failed:", err);
        markUploadInterrupted(current, "扩展后台连接已失效，请刷新页面后点击「重选原文件并续传」。");
      }
    }, backoffMs);
    reconnectTimers.set(taskId, timer);
  }

  function handleUploadPortDisconnect(): void {
    const activeTasks = [...liveUploadSnapshots.values()].filter((s) => isActiveUploadStatus(s.status));
    if (activeTasks.length === 0) return;

    console.warn(
      `[mat-agents] Upload port disconnected with ${activeTasks.length} active task(s); attempting reconnect.`
    );

    for (const snap of activeTasks) {
      pendingReattachSeeds.set(snap.taskId, snap);
      setUploadReconnectingBanner(snap, "检测到后台连接断开，正在尝试无感重连…");
      clearUploadReconnectTimer(snap.taskId);
      const timer = setTimeout(() => {
        reconnectTimers.delete(snap.taskId);
        const seed = pendingReattachSeeds.get(snap.taskId);
        if (!seed) return;
        try {
          const nextPort = ensureUploadPort();
          nextPort.postMessage({
            type: "REATTACH_UPLOAD",
            taskId: seed.taskId,
            fileIdLocal: seed.fileIdLocal
          });
        } catch (err) {
          console.warn("[mat-agents] Failed to reopen upload port:", err);
          markUploadInterrupted(
            seed,
            "扩展后台连接已失效（可能刚重新加载过扩展），请刷新页面后点击「重选原文件并续传」。"
          );
        }
      }, 350);
      reconnectTimers.set(snap.taskId, timer);
    }
  }

  function ensureUploadPort(): chrome.runtime.Port {
    if (uploadPort) return uploadPort;
    const port = chrome.runtime.connect({ name: "mat-agents-upload" });
    uploadPort = port;
    let portDisconnected = false;

    port.onMessage.addListener((packet: Record<string, unknown>) => {
      const pType = String(packet?.type || "");

      // Bidirectional MV3 keepalive: reply with HEARTBEAT_ACK to reset SW 30s idle timer
      if (pType === "HEARTBEAT") {
        if (!portDisconnected) {
          try {
            port.postMessage({ type: "HEARTBEAT_ACK", ts: Date.now() });
          } catch (err) {
            portDisconnected = true;
            console.warn("[mat-agents] HEARTBEAT_ACK failed:", err);
          }
        }
        return;
      }
      if (pType === "HEARTBEAT_ACK") return;

      if (pType === "REQUEST_CHUNK") {
        const taskId = String(packet.taskId || "");
        const fileIdLocal = String(packet.fileIdLocal || "");
        const chunkNumber = Number(packet.chunkNumber || 0);
        const start = Number(packet.start || 0);
        const end = Number(packet.end || 0);
        const frameSizeBytes =
          typeof packet.frameSizeBytes === "number" && packet.frameSizeBytes >= 1024
            ? packet.frameSizeBytes
            : UPLOAD_CONFIG.ipcFrameSizeBytes;

        void localFileStore
          .readChunkFrames(
            fileIdLocal,
            start,
            end,
            (frame) => {
              if (portDisconnected) {
                throw new Error("UPLOAD_PORT_DISCONNECTED");
              }
              try {
                port.postMessage({
                  type: "CHUNK_FRAME",
                  taskId,
                  chunkNumber,
                  frameIndex: frame.frameIndex,
                  totalFrames: frame.totalFrames,
                  totalBytes: frame.totalBytes,
                  base64: frame.base64
                });
              } catch (postErr) {
                portDisconnected = true;
                console.warn(
                  `[mat-agents] CHUNK_FRAME postMessage failed (task=${taskId}, chunk=${chunkNumber}, frame=${frame.frameIndex + 1}/${frame.totalFrames}):`,
                  postErr
                );
                throw Object.assign(new Error("UPLOAD_PORT_POST_FAILED"), { cause: postErr });
              }
            },
            frameSizeBytes
          )
          .catch((err) => {
            const rawMsg = err instanceof Error ? err.message : "读取本地分片失败";
            if (rawMsg === "UPLOAD_PORT_DISCONNECTED" || rawMsg === "UPLOAD_PORT_POST_FAILED") {
              if (uploadPort === port) {
                uploadPort = null;
                handleUploadPortDisconnect();
              }
              return;
            }
            const friendlyMsg =
              rawMsg === "STAGED_FILE_NOT_FOUND"
                ? "本地文件句柄已释放（可能刷新过页面），请点击「重选原文件并续传」。"
                : rawMsg;
            console.warn(`[mat-agents] Chunk ${chunkNumber} read error:`, friendlyMsg);
            try {
              port.postMessage({
                type: "CHUNK_ERROR",
                taskId,
                chunkNumber,
                message: friendlyMsg
              });
            } catch (postErr) {
              portDisconnected = true;
              console.warn("[mat-agents] CHUNK_ERROR postMessage failed:", postErr);
              const snap = liveUploadSnapshots.get(taskId);
              if (snap) {
                markUploadInterrupted(snap, `读取第 ${chunkNumber} 片失败且通道已断开：${friendlyMsg}`);
              }
            }
          });
        return;
      }

      if (pType === "REATTACH_RESULT") {
        const taskId = String(packet.taskId || "");
        const attached = Boolean(packet.attached);
        const remoteSnap =
          packet.snapshot && typeof packet.snapshot === "object"
            ? (packet.snapshot as UploadTaskSnapshot)
            : null;
        handleReattachOutcome(taskId, attached, remoteSnap);
        return;
      }

      if (pType === "UPLOAD_SNAPSHOT" && packet.snapshot && typeof packet.snapshot === "object") {
        applyUploadSnapshotToUI(packet.snapshot as UploadTaskSnapshot);
        return;
      }

      if (pType === "UPLOAD_ERROR") {
        const taskId = typeof packet.taskId === "string" ? packet.taskId : "";
        const errCode = typeof packet.code === "string" ? packet.code : "";
        const errMsg = String(packet.message || "分片上传启动失败");
        let patched = false;
        const buildErrorPatch = (s: UploadTaskSnapshot): UploadTaskSnapshot => {
          if (errCode === "TASK_CANCELLED_OFFLINE") {
            return {
              ...s,
              status: "cancelled",
              phase: "7",
              phaseLabel: UPLOAD_PHASE_LABELS["7"],
              inFlightChunks: 0,
              speedBytesPerSec: 0,
              etaSeconds: null,
              canPause: false,
              canResume: false,
              canCancel: false,
              canDiagnose: false,
              finishedAt: Date.now(),
              updatedAt: Date.now()
            };
          }
          if (errCode === "TASK_NOT_FOUND") {
            return {
              ...s,
              status: "paused",
              phase: "9",
              phaseLabel: UPLOAD_PHASE_LABELS["9"],
              failureReason: errMsg,
              inFlightChunks: 0,
              speedBytesPerSec: 0,
              etaSeconds: null,
              canPause: false,
              canResume: true,
              canCancel: true,
              canDiagnose: false,
              updatedAt: Date.now()
            };
          }
          return {
            ...s,
            status: "upload_failed",
            phase: "8",
            phaseLabel: UPLOAD_PHASE_LABELS["8"],
            failureReason: errMsg,
            inFlightChunks: 0,
            speedBytesPerSec: 0,
            etaSeconds: null,
            canPause: false,
            canResume: Boolean(s.fileId),
            canCancel: false,
            canDiagnose: true,
            updatedAt: Date.now()
          };
        };
        if (taskId) {
          const prevLiveSnap = liveUploadSnapshots.get(taskId);
          clearUploadReconnectTimer(taskId);
          pendingReattachSeeds.delete(taskId);
          liveUploadSnapshots.delete(taskId);
          if (prevLiveSnap?.datasetId) {
            activeUploadStarts.delete(prevLiveSnap.datasetId);
          }
          for (const entry of chatHistory) {
            for (const card of entry.cards || []) {
              if (card.kind === "upload_progress") {
                const s = card.data?.snapshot as UploadTaskSnapshot | undefined;
                if (s?.taskId === taskId) {
                  activeUploadStarts.delete(s.datasetId);
                  applyUploadSnapshotToUI(buildErrorPatch(s));
                  patched = true;
                }
              } else if (card.kind === "batch_upload_progress" && card.data?.queue) {
                const q = card.data.queue as BatchUploadQueueSnapshot;
                const it = q.items?.find((x) => x.taskId === taskId);
                if (it?.snapshot) {
                  activeUploadStarts.delete(it.snapshot.datasetId);
                  applyUploadSnapshotToUI(buildErrorPatch(it.snapshot));
                  patched = true;
                }
              }
            }
          }
          if (!patched) {
            const batchRef = taskIdToBatchRef.get(taskId);
            const liveQueueItem = batchRef
              ? liveBatchQueues
                  .get(batchRef.batchId)
                  ?.items.find((x) => x.queueItemId === batchRef.queueItemId)
              : undefined;
            const fallbackSnap = liveQueueItem?.snapshot || prevLiveSnap;
            if (fallbackSnap) {
              activeUploadStarts.delete(fallbackSnap.datasetId);
              applyUploadSnapshotToUI(buildErrorPatch(fallbackSnap));
              patched = true;
            }
          }
        }
        if (!patched) {
          appendChatEntry({
            id: createPrefixedId("msg"),
            role: "assistant",
            agentName: "分片上传引擎",
            text: `上传启动失败：${errMsg}`,
            timestamp: Date.now()
          });
        }
      }
    });

    port.onDisconnect.addListener(() => {
      portDisconnected = true;
      if (uploadPort === port) {
        uploadPort = null;
        handleUploadPortDisconnect();
      }
    });

    return port;
  }

  function promptFileRelink(
    expectedName: string,
    expectedSize: number | null,
    onMatched: (file: File) => void,
    onCancelled?: () => void
  ): void {
    pendingRelinkCancel = onCancelled || null;
    pendingRelinkAction = (file: File) => {
      pendingRelinkCancel = null;
      if (expectedName && file.name !== expectedName) {
        appendChatEntry({
          id: createPrefixedId("msg"),
          role: "assistant",
          agentName: "分片上传引擎",
          text: `重新选择的文件名（\`${file.name}\`）与原任务文件（\`${expectedName}\`）不一致，为防止续传校验冲突已取消，请重新选择原文件。`,
          timestamp: Date.now()
        });
        onCancelled?.();
        return;
      }
      if (expectedSize != null && expectedSize > 0 && file.size !== expectedSize) {
        appendChatEntry({
          id: createPrefixedId("msg"),
          role: "assistant",
          agentName: "分片上传引擎",
          text: `重新选择的文件体积（${file.size} 字节）与原任务（${expectedSize} 字节）不一致，请确认选择了同一份未改动的文件。`,
          timestamp: Date.now()
        });
        onCancelled?.();
        return;
      }
      onMatched(file);
    };
    relinkFileInput.value = "";
    relinkFileInput.click();
  }

  function runMultiAgentTurn(params: MultiAgentTurnParams): void {
    if (busy) return;
    confirmDock.dismissClarification("composer");
    const turnToken = ++activeTurnToken;
    const turnReplayMeta: ChatMessageReplayMeta | undefined = isReplayableAgentIntent(params.intent)
      ? {
          intent: params.intent,
          ...(params.prompt ? { prompt: params.prompt } : {}),
          ...(params.sampleMode ? { sampleMode: params.sampleMode } : {}),
          ...(params.images && params.images.length > 0 ? { hasImages: true } : {}),
          ...(params.intent !== "user_chat" &&
          Boolean(
            params.fileReport ||
              params.uploadTask ||
              params.transformSource ||
              params.fullTransformSource
          )
            ? { requiresMemoryPayload: true }
            : {})
        }
      : undefined;
    const turnReplaySnapshot: MultiAgentTurnParams | null = turnReplayMeta
      ? {
          ...params,
          images: params.images && params.images.length > 0 ? [...params.images] : undefined,
          fileReport:
            params.intent === "user_chat"
              ? params.fileReport
              : (params.fileReport ?? currentFileReport),
          candidate:
            params.intent === "user_chat"
              ? params.candidate
              : (params.candidate ?? selectedCandidate),
          sampleMode: params.sampleMode ?? selectedSampleMode
        }
      : null;
    setBusy(true);
    syncWelcomeVisibility();

    const liveMsg = document.createElement("div");
    liveMsg.className = "msg assistant";

    const head = document.createElement("div");
    head.className = "msg-head";
    const avatar = document.createElement("span");
    avatar.className = "msg-avatar";
    avatar.appendChild(createBrandLogo(20));
    const tag = document.createElement("span");
    tag.className = "agent-tag";
    tag.textContent = "Supervisor 调度中";
    head.append(avatar, tag);

    const {
      details: traceDetails,
      summary: traceSummary,
      statusSlot: traceStatusSlot,
      summaryText: traceSumText,
      thinkingBlock,
      thinkingTextEl,
      traceSubDetails,
      traceSubSummary,
      traceScroll,
      ul: traceUl,
      syncTraceSubSummary
    } = createProcessElement({ lines: [], live: true, defaultOpen: true, defaultTraceOpen: false });

    let userToggledProcess = false;
    traceSummary.addEventListener("click", () => {
      userToggledProcess = true;
    });

    let userToggledTrace = false;
    traceSubSummary.addEventListener("click", () => {
      userToggledTrace = true;
    });

    const bubble = document.createElement("div");
    bubble.className = "bubble";
    const setBubbleWaiting = (label = "正在协同分析与核对平台真实信息…") => {
      clearStreamingMarkdownCache(bubble);
      bubble.classList.remove("is-streaming", "md-body");
      const waiting = document.createElement("span");
      waiting.className = "live-thinking-text";
      const dot = document.createElement("span");
      dot.className = "pulse-dot";
      waiting.append(dot, document.createTextNode(label));
      bubble.replaceChildren(waiting);
    };
    setBubbleWaiting();

    const earlyCardsEl = document.createElement("div");
    earlyCardsEl.className = "live-early-cards";
    earlyCardsEl.hidden = true;
    const earlyCards: AgentActionCard[] = [];

    liveMsg.append(head, traceDetails, bubble, earlyCardsEl);
    messagesEl.appendChild(liveMsg);
    scrollBottom(true);

    const traces: string[] = [];
    const smoother = new AdaptiveStreamSmoother(streamSpeed);
    const THINKING_THROTTLE_MS = 50;
    let streamedText = "";
    let hadStreamedTokens = false;
    let streamedThinking = "";
    let thinkingDirty = false;
    let lastThinkingFlushAt = 0;
    let thinkingStartAt: number | null = null;
    let thinkingElapsedMs = 0;
    let livePhase: "connecting" | "thinking" | "tooling" | "answering" = "connecting";
    let renderRafId: number | null = null;
    let lastFrameTs: number | null = null;
    let thinkTimerId: ReturnType<typeof setInterval> | null = null;
    let pendingDoneFinalize: (() => void) | null = null;

    // Intent-based sticky scroll: only pauses when the user actively scrolls upward,
    // preventing sudden tall Markdown blocks (e.g. tables) from dropping the bottom lock.
    let userScrolledUp = false;
    let lastProgrammaticScrollTop = messagesEl.scrollTop;
    const scrollStreamBottom = (force = false) => {
      if (!force && userScrolledUp) return;
      messagesEl.scrollTop = messagesEl.scrollHeight;
      lastProgrammaticScrollTop = messagesEl.scrollTop;
    };
    const onMessagesWheel = (ev: WheelEvent) => {
      if (ev.deltaY < 0 && !isNearBottom(48)) {
        userScrolledUp = true;
      }
    };
    const onMessagesScroll = () => {
      if (isNearBottom(48)) {
        userScrolledUp = false;
        lastProgrammaticScrollTop = messagesEl.scrollTop;
      } else if (messagesEl.scrollTop < lastProgrammaticScrollTop - 8) {
        userScrolledUp = true;
      }
    };
    const onVisibilityChange = () => {
      if (document.hidden && pendingDoneFinalize) {
        finalizeActiveDrainNow?.();
      }
    };
    messagesEl.addEventListener("wheel", onMessagesWheel, { passive: true });
    messagesEl.addEventListener("scroll", onMessagesScroll, { passive: true });
    document.addEventListener("visibilitychange", onVisibilityChange);
    lastProgrammaticScrollTop = messagesEl.scrollTop;

    const refreshSummary = () => {
      const currentMs =
        livePhase === "thinking" && thinkingStartAt !== null
          ? thinkingElapsedMs + (Date.now() - thinkingStartAt)
          : thinkingElapsedMs;
      traceSumText.textContent = buildProcessSummaryLabel({
        hasThinking: streamedThinking.length > 0,
        thinkingMs: currentMs,
        traceCount: traces.length,
        live: true,
        phase: livePhase
      });
    };

    const stopThinkingClock = () => {
      if (thinkingStartAt !== null) {
        thinkingElapsedMs += Date.now() - thinkingStartAt;
        thinkingStartAt = null;
      }
      if (thinkTimerId !== null) {
        clearInterval(thinkTimerId);
        thinkTimerId = null;
      }
    };

    const flushThinkingDom = () => {
      if (!streamedThinking) return;
      const thinkSticky =
        thinkingBlock.hidden ||
        thinkingBlock.scrollHeight - thinkingBlock.scrollTop - thinkingBlock.clientHeight < 48;
      thinkingBlock.hidden = false;
      thinkingTextEl.textContent = streamedThinking;
      if (thinkSticky) {
        thinkingBlock.scrollTop = thinkingBlock.scrollHeight;
      }
      thinkingDirty = false;
    };

    const scheduleStreamRender = () => {
      if (renderRafId === null) {
        renderRafId = requestAnimationFrame(flushStreamRender);
      }
    };

    const flushStreamRender = (frameTs: number) => {
      renderRafId = null;
      const dtMs = lastFrameTs === null ? 16 : frameTs - lastFrameTs;
      lastFrameTs = frameTs;

      let domUpdated = false;
      if (
        thinkingDirty &&
        (frameTs - lastThinkingFlushAt >= THINKING_THROTTLE_MS || smoother.isDone() || streamedText.length > 0)
      ) {
        flushThinkingDom();
        lastThinkingFlushAt = frameTs;
        domUpdated = true;
      }

      const stepped = smoother.step(dtMs);
      if (stepped.changed && stepped.text) {
        bubble.classList.add("is-streaming");
        renderStreamingMarkdown(bubble, stepped.text);
        domUpdated = true;
      }

      if (domUpdated) {
        scrollStreamBottom(false);
      }

      if (stepped.finished && pendingDoneFinalize) {
        const doneFn = pendingDoneFinalize;
        pendingDoneFinalize = null;
        cleanupLiveTimers();
        doneFn();
        return;
      }

      if (stepped.pending || thinkingDirty || (pendingDoneFinalize && !stepped.finished)) {
        scheduleStreamRender();
      } else {
        lastFrameTs = null;
      }
    };

    const speedSetter = (mode: StreamSpeedMode) => {
      smoother.setMode(mode);
      if (smoother.hasPending() || pendingDoneFinalize) {
        scheduleStreamRender();
      }
    };
    activeStreamSpeedSetter = speedSetter;

    const cleanupLiveTimers = () => {
      stopThinkingClock();
      if (renderRafId !== null) {
        cancelAnimationFrame(renderRafId);
        renderRafId = null;
      }
      lastFrameTs = null;
      messagesEl.removeEventListener("wheel", onMessagesWheel);
      messagesEl.removeEventListener("scroll", onMessagesScroll);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      if (activeStreamSpeedSetter === speedSetter) {
        activeStreamSpeedSetter = null;
      }
    };

    const failTurnOnPortError = (err: unknown, customText?: string) => {
      cleanupLiveTimers();
      if (turnToken !== activeTurnToken) {
        if (liveMsg.isConnected) liveMsg.remove();
        return;
      }
      if (activePort === port) activePort = null;
      commitActiveStreamBeforeAction = null;
      finalizeActiveDrainNow = null;
      cancelActiveDrainOnly = null;
      const errDetail = err instanceof Error ? err.message : "";
      const errText =
        customText ||
        (errDetail.includes("Extension context invalidated")
          ? "扩展刚刚被重新加载或更新，后台通道已失效，请刷新当前页面后重试。"
          : `扩展后台连接异常（${errDetail || "连接已断开"}），请刷新页面或重试。`);
      if (runSessionId === activeSessionId) {
        const entry: ChatMessageEntry = {
          id: createPrefixedId("msg"),
          role: "assistant",
          text: streamedText ? `${streamedText}\n\n---\n${errText}` : errText,
          agentName: "系统提示",
          thinking: streamedThinking.trim() || undefined,
          thinkingDurationMs: streamedThinking.trim() ? thinkingElapsedMs : undefined,
          trace: traces,
          ...(turnReplayMeta ? { replay: turnReplayMeta } : {}),
          timestamp: Date.now()
        };
        if (turnReplaySnapshot) rememberTurnReplay(entry.id, turnReplaySnapshot);
        if (liveMsg.isConnected) {
          liveMsg.replaceWith(renderMessageNode(entry));
        }
        chatHistory.push(entry);
        persistHistory();
      } else if (liveMsg.isConnected) {
        liveMsg.remove();
      }
      setBusy(false);
    };

    let port: chrome.runtime.Port;
    try {
      port = chrome.runtime.connect({ name: "mat-agents-chat" });
    } catch (err) {
      failTurnOnPortError(err);
      return;
    }
    activePort = port;
    if (!activeSessionId) {
      activeSessionId = createPrefixedId("sess");
    }
    const runSessionId = activeSessionId;
    let committedEarly = false;

    commitActiveStreamBeforeAction = () => {
      if (committedEarly || turnToken !== activeTurnToken) return;
      if (pendingDoneFinalize && finalizeActiveDrainNow) {
        finalizeActiveDrainNow();
        return;
      }
      committedEarly = true;
      commitActiveStreamBeforeAction = null;
      finalizeActiveDrainNow = null;
      cancelActiveDrainOnly = null;
      cleanupLiveTimers();
      if (activePort === port) {
        activePort = null;
      }
      try {
        port.postMessage({ type: "ABORT" });
        port.disconnect();
      } catch {
        // ignore
      }
      if (runSessionId === activeSessionId) {
        const entry: ChatMessageEntry = {
          id: createPrefixedId("msg"),
          role: "assistant",
          text: streamedText.trim()
            ? `${streamedText.trim()}\n\n_（已提前操作下方卡片，跳过剩余 AI 文字解读）_`
            : "已输出确定性预检与匹配结果（已提前操作下方卡片，跳过剩余 AI 文字解读）。",
          agentName: "数据集匹配推荐 Agent",
          thinking: streamedThinking.trim() || undefined,
          thinkingDurationMs: streamedThinking.trim() ? thinkingElapsedMs : undefined,
          trace: [...traces],
          cards: earlyCards.length > 0 ? [...earlyCards] : undefined,
          ...(turnReplayMeta ? { replay: turnReplayMeta } : {}),
          timestamp: Date.now()
        };
        if (turnReplaySnapshot) rememberTurnReplay(entry.id, turnReplaySnapshot);
        liveMsg.replaceWith(renderMessageNode(entry, false));
        chatHistory.push(entry);
        persistHistory();
      }
      setBusy(false);
    };

    port.onMessage.addListener((packet: Record<string, unknown>) => {
      if (committedEarly || turnToken !== activeTurnToken) return;
      if (packet.type === "CARDS_EARLY" && Array.isArray(packet.cards)) {
        const sticky = isNearBottom();
        const incoming = packet.cards as AgentActionCard[];
        const cbs = buildCardCallbacks();
        for (const c of incoming) {
          if (!c || typeof c !== "object") continue;
          if (earlyCards.some((ex) => ex.kind === c.kind && ex.title === c.title)) continue;
          earlyCards.push(c);
          earlyCardsEl.appendChild(renderActionCard(c, cbs));
          earlyCardsEl.hidden = false;
        }
        scrollBottom(sticky);
        return;
      }
      if (packet.type === "TRACE" && typeof packet.entry === "string") {
        const sticky = isNearBottom();
        const traceNearBottom =
          traceSubDetails.open &&
          traceScroll.scrollHeight - traceScroll.scrollTop - traceScroll.clientHeight <= 24;
        stopThinkingClock();
        traces.push(packet.entry);
        const li = document.createElement("li");
        li.textContent = packet.entry;
        traceUl.appendChild(li);
        syncTraceSubSummary(traces);
        if (traceNearBottom) {
          traceScroll.scrollTop = traceScroll.scrollHeight;
        }
        if (livePhase !== "answering") {
          livePhase = "tooling";
        }
        refreshSummary();
        scrollBottom(sticky);
        return;
      }
      if (packet.type === "THINKING" && typeof packet.delta === "string") {
        if (!packet.delta) return;
        if (thinkingStartAt === null) {
          thinkingStartAt = Date.now();
          if (thinkTimerId === null) {
            thinkTimerId = setInterval(refreshSummary, 200);
          }
        }
        livePhase = "thinking";
        if (streamedThinking && !streamedThinking.endsWith("\n") && traces.length > 0 && thinkingBlock.hidden) {
          streamedThinking += "\n";
        }
        streamedThinking += packet.delta;
        thinkingDirty = true;
        if (!streamedText) {
          setBubbleWaiting("模型深度思考中…");
        }
        refreshSummary();
        scheduleStreamRender();
        return;
      }
      if (packet.type === "STREAM_RESET") {
        streamedText = "";
        hadStreamedTokens = false;
        smoother.reset();
        lastFrameTs = null;
        livePhase = "tooling";
        setBubbleWaiting("正在调用平台接口并汇总结果…");
        if (!userToggledProcess) {
          traceDetails.open = true;
        }
        traceStatusSlot.replaceChildren(Object.assign(document.createElement("span"), { className: "pulse-dot" }));
        refreshSummary();
        return;
      }
      if (packet.type === "TOKEN" && typeof packet.delta === "string") {
        if (!packet.delta) return;
        const isFirstToken = streamedText.length === 0;
        hadStreamedTokens = true;
        streamedText += packet.delta;
        smoother.push(packet.delta);
        if (isFirstToken) {
          stopThinkingClock();
          if (thinkingDirty) {
            flushThinkingDom();
          }
          livePhase = "answering";
          traceStatusSlot.replaceChildren(
            createIcon(streamedThinking ? "sparkles" : "git-branch", 12)
          );
          refreshSummary();
          // Smoothly auto-collapse thinking/tool panel once answer begins streaming
          if (!userToggledProcess) {
            traceDetails.open = false;
          }
        }
        scheduleStreamRender();
        return;
      }
      if (packet.type === "DONE") {
        stopThinkingClock();
        if (runSessionId !== activeSessionId) {
          cleanupLiveTimers();
          try {
            port.disconnect();
          } catch {
            // ignore
          }
          return;
        }
        if (thinkingDirty) {
          flushThinkingDom();
        }
        if (typeof packet.stage === "string") {
          currentStage = packet.stage as WorkflowStage;
        }
        const pktWf = packet.workflow as SessionWorkflowSnapshot | undefined;
        if (pktWf && "activeTemplateDraft" in pktWf) {
          activeTemplateDraft = (pktWf.activeTemplateDraft as TemplateDesignDraftIR | null) ?? null;
        }
        if (pktWf && "activeDatasetDraft" in pktWf) {
          activeDatasetDraft = (pktWf.activeDatasetDraft as DatasetDesignDraftIR | null) ?? null;
        }
        const finalText = typeof packet.text === "string" ? packet.text : streamedText;
        const finalThinking =
          typeof packet.thinking === "string" && packet.thinking.trim()
            ? packet.thinking.trim()
            : streamedThinking.trim();
        const finalThinkingMs =
          typeof packet.thinkingDurationMs === "number" && packet.thinkingDurationMs > 0
            ? packet.thinkingDurationMs
            : thinkingElapsedMs;
        const cards = (Array.isArray(packet.cards) ? packet.cards : []) as AgentActionCard[];
        const finalTraces = Array.isArray(packet.trace) ? [...(packet.trace as string[])] : [...traces];
        const fullSrc = params.fullTransformSource ?? null;

        let finalized = false;
        const finishDoneTurn = (resolvedCards: AgentActionCard[], resolvedTraces: string[]) => {
          if (finalized) return;
          finalized = true;
          const keepSticky = !userScrolledUp;
          cleanupLiveTimers();
          clearStreamingMarkdownCache(bubble);
          pendingDoneFinalize = null;
          if (turnToken !== activeTurnToken || runSessionId !== activeSessionId) {
            if (liveMsg.isConnected) liveMsg.remove();
            if (turnToken === activeTurnToken) {
              commitActiveStreamBeforeAction = null;
              finalizeActiveDrainNow = null;
              cancelActiveDrainOnly = null;
              if (activePort === port) activePort = null;
              setBusy(false);
            }
            return;
          }
          commitActiveStreamBeforeAction = null;
          finalizeActiveDrainNow = null;
          cancelActiveDrainOnly = null;
          const entry: ChatMessageEntry = {
            id: createPrefixedId("msg"),
            role: "assistant",
            text: finalText,
            agentName: typeof packet.agentName === "string" ? packet.agentName : "多 Agent 助手",
            thinking: finalThinking || undefined,
            thinkingDurationMs: finalThinking ? finalThinkingMs : undefined,
            trace: resolvedTraces,
            cards: resolvedCards,
            ...(turnReplayMeta ? { replay: turnReplayMeta } : {}),
            timestamp: Date.now()
          };
          if (turnReplaySnapshot) rememberTurnReplay(entry.id, turnReplaySnapshot);
          const keepOpen = userToggledProcess && traceDetails.open;
          const keepTraceOpen = keepOpen && userToggledTrace && traceSubDetails.open;
          liveMsg.replaceWith(renderMessageNode(entry, keepOpen, keepTraceOpen));
          chatHistory.push(entry);
          persistHistory();
          scrollBottom(keepSticky);
          setBusy(false);
          if (activePort === port) activePort = null;

          // Immediately execute any direct local-canvas edit batch on /create-template-manage/editor
          let pendingClarify: UserClarificationCardData | null = null;
          for (const c of resolvedCards) {
            if (c.kind === "canvas_edit_batch") {
              const batch = c.data as unknown as CanvasEditBatchCardData;
              if (batch && batch.status === "pending_auto" && Array.isArray(batch.operations) && batch.operations.length > 0) {
                void runCanvasEditBatchOnPage(entry.id, structuredClone(batch), false);
              }
            } else if (c.kind === "user_clarification" && !pendingClarify) {
              const clarify = c.data as unknown as UserClarificationCardData;
              if (clarify && clarify.status === "pending" && Array.isArray(clarify.questions) && clarify.questions.length > 0) {
                pendingClarify = structuredClone(clarify);
              }
            }
          }
          if (pendingClarify) {
            void openClarificationDock(entry.id, pendingClarify);
          }
        };

        if (activePort === port) activePort = null;
        try {
          port.disconnect();
        } catch {
          // ignore
        }

        const needsLocalCompile =
          Boolean(fullSrc) &&
          cards.some((c) => c.kind === "draft_preview" && c.data?.needsLocalFullBuild === true);
        if (needsLocalCompile && fullSrc) {
          cleanupLiveTimers();
          setBubbleWaiting(
            `正在浏览器本地全量生成并缓存 ${fullSrc.rows.length.toLocaleString()} 条合规 JSON…`
          );
          void (async () => {
            try {
              const nextCards: AgentActionCard[] = [];
              for (const c of cards) {
                if (committedEarly || finalized || turnToken !== activeTurnToken || runSessionId !== activeSessionId) {
                  return;
                }
                if (c.kind === "draft_preview" && c.data?.needsLocalFullBuild === true) {
                  const compiled = await finalizeLocalFullDraftCard(c, fullSrc);
                  nextCards.push(compiled.card);
                  finalTraces.push(compiled.trace);
                } else {
                  nextCards.push(c);
                }
              }
              if (committedEarly || finalized || turnToken !== activeTurnToken || runSessionId !== activeSessionId) {
                return;
              }
              finishDoneTurn(nextCards, finalTraces);
            } catch (err) {
              if (committedEarly || finalized || turnToken !== activeTurnToken || runSessionId !== activeSessionId) {
                return;
              }
              const safeCards = cards.map((c) => {
                if (c.kind !== "draft_preview") return c;
                const rest = { ...c.data };
                delete rest.rawTemplateJson;
                delete rest.needsLocalFullBuild;
                return {
                  ...c,
                  data: {
                    ...rest,
                    batchJsonTruncated: true,
                    blockingIssues: [
                      ...((Array.isArray(rest.blockingIssues) ? rest.blockingIssues : []) as ValidationIssue[]),
                      {
                        code: "LOCAL_FULL_BUILD_FAILED",
                        severity: "blocking",
                        message: `浏览器本地全量生成草稿失败：${err instanceof Error ? err.message : "未知错误"}`
                      }
                    ]
                  }
                };
              });
              finalTraces.push(
                `[本地全量编译] 失败：${err instanceof Error ? err.message : "未知错误"}`
              );
              finishDoneTurn(safeCards, finalTraces);
            }
          })();
          return;
        }

        // Smoothly finish any buffered streamed tail in the foreground; non-streamed fast-path
        // replies, instant mode, and hidden tabs commit immediately with zero artificial delay.
        if (hadStreamedTokens && !document.hidden) {
          smoother.markDone(finalText);
          if (!smoother.isFinished()) {
            const completeNow = () => finishDoneTurn(cards, finalTraces);
            pendingDoneFinalize = completeNow;
            cancelActiveDrainOnly = () => {
              finalized = true;
              pendingDoneFinalize = null;
              finalizeActiveDrainNow = null;
              cleanupLiveTimers();
              clearStreamingMarkdownCache(bubble);
              if (liveMsg.isConnected) liveMsg.remove();
            };
            finalizeActiveDrainNow = () => {
              if (!pendingDoneFinalize) return;
              const fn = pendingDoneFinalize;
              pendingDoneFinalize = null;
              cancelActiveDrainOnly = null;
              smoother.flushAll();
              fn();
            };
            scheduleStreamRender();
            return;
          }
        }

        finishDoneTurn(cards, finalTraces);
        return;
      }
      if (packet.type === "ERROR") {
        cleanupLiveTimers();
        if (turnToken !== activeTurnToken || runSessionId !== activeSessionId) {
          try {
            port.disconnect();
          } catch {
            // ignore
          }
          return;
        }
        const errText = `执行中断：${String(packet.message || packet.code || "未知错误")}`;
        const entry: ChatMessageEntry = {
          id: createPrefixedId("msg"),
          role: "assistant",
          text: streamedText ? `${streamedText}\n\n---\n${errText}` : errText,
          agentName: "系统提示",
          thinking: streamedThinking.trim() || undefined,
          thinkingDurationMs: streamedThinking.trim() ? thinkingElapsedMs : undefined,
          trace: traces,
          ...(turnReplayMeta ? { replay: turnReplayMeta } : {}),
          timestamp: Date.now()
        };
        if (turnReplaySnapshot) rememberTurnReplay(entry.id, turnReplaySnapshot);
        liveMsg.replaceWith(renderMessageNode(entry));
        chatHistory.push(entry);
        persistHistory();
        setBusy(false);
        if (activePort === port) activePort = null;
        commitActiveStreamBeforeAction = null;
        finalizeActiveDrainNow = null;
        cancelActiveDrainOnly = null;
        try {
          port.disconnect();
        } catch {
          // ignore
        }
      }
    });

    port.onDisconnect.addListener(() => {
      if (pendingDoneFinalize) return;
      cleanupLiveTimers();
      if (turnToken !== activeTurnToken) {
        if (liveMsg.isConnected) liveMsg.remove();
        return;
      }
      if (activePort === port) {
        if (!committedEarly && liveMsg.isConnected) {
          failTurnOnPortError(null, "与扩展后台的连接意外中断，请重试或刷新当前页面。");
          return;
        }
        activePort = null;
        commitActiveStreamBeforeAction = null;
        finalizeActiveDrainNow = null;
        cancelActiveDrainOnly = null;
        setBusy(false);
      }
    });

    try {
      port.postMessage({
        type: "RUN_AGENT",
        sessionId: runSessionId,
        intent: params.intent,
        prompt: params.prompt || "",
        images: params.images && params.images.length > 0 ? params.images : undefined,
        fileReport: params.fileReport ?? currentFileReport,
        pageState: readActivePageStateSnapshot(),
        selectedCandidate: params.candidate ?? selectedCandidate,
        sampleMode: params.sampleMode ?? selectedSampleMode,
        uploadTask: params.uploadTask ?? null,
        transformSource: params.transformSource ?? null,
        activeTemplateDraft:
          params.activeTemplateDraft !== undefined ? params.activeTemplateDraft : activeTemplateDraft,
        activeDatasetDraft:
          params.activeDatasetDraft !== undefined ? params.activeDatasetDraft : activeDatasetDraft,
        history: chatHistory.slice(-10).map((m) => ({ role: m.role, text: m.text }))
      });
    } catch (err) {
      try {
        port.disconnect();
      } catch {
        // ignore
      }
      failTurnOnPortError(err);
    }
  }

  function triggerAnalyzeFileTurn(
    report: FileInspectionReport,
    userNote: string,
    attachedImages: ChatImageAttachment[] = []
  ): void {
    pendingAttachments = [];
    pendingImages = [];
    pendingAttachmentForSend = false;
    currentFileReport = report;
    chatInput.value = "";
    autoResizeTextarea();
    renderAttachmentChip();
    syncSendButtonState();

    appendChatEntry({
      id: createPrefixedId("msg"),
      role: "user",
      text: userNote
        ? `附件：${report.filename}\n${userNote}`
        : `已发送数据文件：${report.filename}（自动预检并匹配数据集）`,
      ...(attachedImages.length > 0 ? { images: attachedImages } : {}),
      timestamp: Date.now()
    });
    runMultiAgentTurn({
      intent: "analyze_file",
      prompt: userNote,
      images: attachedImages,
      fileReport: report
    });
  }

  async function triggerBatchAnalyzeFiles(
    reports: FileInspectionReport[],
    userNote: string,
    attachedImages: ChatImageAttachment[] = []
  ): Promise<void> {
    if (busy || reports.length === 0) return;
    pendingAttachments = [];
    pendingImages = [];
    pendingAttachmentForSend = false;
    chatInput.value = "";
    autoResizeTextarea();
    renderAttachmentChip();
    syncSendButtonState();

    const totalBytes = reports.reduce((s, r) => s + (r.size || 0), 0);
    const previewNames = reports
      .slice(0, 4)
      .map((r) => r.filename)
      .join("、");
    const extraSuffix = reports.length > 4 ? ` 等 ${reports.length} 个文件` : "";
    appendChatEntry({
      id: createPrefixedId("msg"),
      role: "user",
      text:
        `已发送 ${reports.length} 个数据文件（共 ${formatCompactFileSize(totalBytes)}）：${previewNames}${extraSuffix}` +
        (userNote ? `\n${userNote}` : ""),
      ...(attachedImages.length > 0 ? { images: attachedImages } : {}),
      timestamp: Date.now()
    });

    setBusy(true);
    let handedOffToAgent = false;
    try {
      const res = await sendBg<{
        ok: boolean;
        code?: string;
        totalFiles?: number;
        totalBytes?: number;
        totalWritableCount?: number;
        inspectedTemplateLimit?: number;
        skippedTemplateInspectCount?: number;
        counts?: {
          strong: number;
          weak: number;
          unmatched: number;
          blocked: number;
          defaultChecked: number;
        };
        items?: BatchMatchItemResult[];
      }>({
        type: "BATCH_MATCH_FILES",
        reports,
        defaultSampleMode: selectedSampleMode
      });

      if (!res?.ok) {
        appendChatEntry({
          id: createPrefixedId("msg"),
          role: "assistant",
          agentName: "批量匹配 Agent",
          text:
            res?.code === "AUTH_REQUIRED"
              ? "未检测到平台登录态，请先登录材料数据库系统并刷新页面后再试。"
              : `批量数据集匹配失败（${res?.code || "UNKNOWN"}），请稍后重试。`,
          timestamp: Date.now()
        });
        return;
      }

      const items = Array.isArray(res.items) ? res.items : [];
      const counts = res.counts || {
        strong: 0,
        weak: 0,
        unmatched: 0,
        blocked: 0,
        defaultChecked: 0
      };
      const parts: string[] = [];
      if (counts.strong > 0) parts.push(`强匹配 **${counts.strong}** 个`);
      if (counts.weak > 0) parts.push(`弱匹配 **${counts.weak}** 个`);
      if (counts.unmatched > 0) parts.push(`未匹配 **${counts.unmatched}** 个`);
      if (counts.blocked > 0) parts.push(`预检阻断 **${counts.blocked}** 个`);

      const summaryText =
        `已完成 **${items.length} 个文件**（共 ${formatCompactFileSize(res.totalBytes || totalBytes)}）的批量离线预检与数据集匹配：` +
        `${parts.join(" · ") || "0 个有效文件"}。\n\n` +
        `已默认勾选 **${counts.defaultChecked}** 个「强匹配且 0 阻断 0 警告」的文件；弱匹配或有警告的文件需在下方清单手动确认勾选，确认后点击 **「确认并开始批量上传」** 即可按队列逐个串行上传。`;

      appendChatEntry({
        id: createPrefixedId("msg"),
        role: "assistant",
        agentName: "批量匹配 Agent",
        text: summaryText,
        cards: [
          {
            kind: "batch_match_manifest",
            title: `批量匹配与上传清单（共 ${items.length} 个）`,
            data: {
              totalFiles: items.length,
              totalBytes: res.totalBytes || totalBytes,
              totalWritableCount: res.totalWritableCount ?? 0,
              inspectedTemplateLimit: res.inspectedTemplateLimit ?? 15,
              skippedTemplateInspectCount: res.skippedTemplateInspectCount ?? 0,
              counts,
              items
            }
          }
        ],
        timestamp: Date.now()
      });

      // If user also wrote a question/note or pasted images alongside the batch files, run ReAct agent
      if ((userNote || attachedImages.length > 0) && getActiveProviderView()?.hasApiKey) {
        handedOffToAgent = true;
        setBusy(false);
        runMultiAgentTurn({
          intent: "user_chat",
          prompt: `用户刚刚批量提交了 ${items.length} 个文件（${items.map((i) => `${i.filename}[${i.matchTier}:${i.topScore}分]`).join("；")}）${userNote ? `，并附带提问：${userNote}` : "，并附带了截图，请结合截图解答。"}`,
          images: attachedImages
        });
        return;
      }
    } finally {
      if (!handedOffToAgent) {
        setBusy(false);
      }
    }
  }

  function renderBatchQueueCardInPlace(batchId: string): void {
    const q = liveBatchQueues.get(batchId);
    if (!q) return;
    const cardEl = messagesEl.querySelector(
      `.card[data-batch-upload-id="${CSS.escape(batchId)}"]`
    ) as HTMLElement | null;
    if (cardEl) {
      populateBatchUploadProgressCard(cardEl, q, buildCardCallbacks());
    }
  }

  function startBatchQueueItem(batchId: string, item: BatchUploadQueueItem, relinkedFile?: File): void {
    const q = liveBatchQueues.get(batchId);
    if (!q) return;
    const file = relinkedFile || localFileStore.getFileById(item.fileIdLocal);
    if (!file) {
      item.state = "failed";
      item.errorMessage = "本地文件句柄已释放（可能刷新过页面），请点击「重试/重选续传」。";
      q.updatedAt = Date.now();
      renderBatchQueueCardInPlace(batchId);
      persistHistory();
      pumpBatchQueue(batchId);
      return;
    }

    const taskId = createPrefixedId("upl");
    const now = Date.now();
    const fingerprintTimestamp = file.lastModified || now;
    const identifier = computeUploadIdentifier(file.name, file.size, fingerprintTimestamp);
    const chunkSize = UPLOAD_CONFIG.chunkSizeBytes;
    const totalChunks = Math.max(1, Math.ceil(file.size / chunkSize));

    const initialSnapshot: UploadTaskSnapshot = {
      taskId,
      fileIdLocal: item.fileIdLocal,
      fileId: null,
      identifier,
      fingerprintTimestamp,
      fileName: file.name,
      fileSize: file.size,
      chunkSize,
      totalChunks,
      datasetId: item.datasetId,
      datasetName: item.datasetName,
      templateId: item.templateId,
      templateName: item.templateName,
      sample: item.sample,
      taskType: "dataset",
      status: "prechecking",
      phase: "0",
      phaseLabel: UPLOAD_PHASE_LABELS["0"],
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
      canDiagnose: false,
      diagnostics: {
        targetConcurrency: UPLOAD_CONFIG.initialInFlightChunksPerFile,
        minConcurrency: UPLOAD_CONFIG.minInFlightChunksPerFile,
        maxConcurrency: UPLOAD_CONFIG.maxInFlightChunksPerFile,
        currentTimeoutMs: UPLOAD_CONFIG.chunkTimeoutMs,
        avgSpeedBytesPerSec: 0,
        recentSpeedBytesPerSec: 0,
        retryCount: 0,
        timeoutCount: 0,
        reconnectCount: 0,
        prefetchHits: 0,
        activeChunkNumbers: [],
        activeStage: "prechecking",
        activityLabel: "正在执行上传预检…",
        activitySince: now,
        lastAdjustReason: null,
        recentChunks: []
      }
    };

    item.taskId = taskId;
    item.state = "running";
    item.errorMessage = null;
    item.snapshot = initialSnapshot;
    q.updatedAt = now;

    activeUploadStarts.add(item.datasetId);
    liveUploadSnapshots.set(taskId, initialSnapshot);
    taskIdToBatchRef.set(taskId, { batchId, queueItemId: item.queueItemId });
    autoReconnectCounts.delete(taskId);
    currentStage = "uploading";
    renderBatchQueueCardInPlace(batchId);
    persistHistory();

    try {
      ensureUploadPort().postMessage({
        type: "START_UPLOAD",
        request: {
          taskId,
          fileIdLocal: item.fileIdLocal,
          fileName: file.name,
          fileSize: file.size,
          lastModified: file.lastModified,
          fingerprintTimestamp,
          datasetId: item.datasetId,
          datasetName: item.datasetName,
          templateId: item.templateId,
          templateName: item.templateName,
          sample: item.sample
        }
      });
    } catch (err) {
      console.warn("[mat-agents] batch START_UPLOAD failed:", err);
      markUploadInterrupted(initialSnapshot, "无法连接扩展后台，请刷新页面后重试。");
    }
  }

  function pumpBatchQueue(batchId: string): void {
    const q = liveBatchQueues.get(batchId);
    if (!q) return;
    const nextIdx = selectNextBatchQueueIndex(q);
    if (nextIdx < 0) return;
    const nextItem = q.items[nextIdx];
    if (!nextItem) return;
    startBatchQueueItem(batchId, nextItem);
  }

  async function handleStartBatchUpload(
    picked: Array<{
      item: BatchMatchItemResult;
      candidate: DatasetCandidate;
      sampleMode: "0" | "1";
    }>,
    cardData: Record<string, unknown>,
    buttonEl: HTMLButtonElement
  ): Promise<void> {
    if (picked.length === 0) return;
    const batchId = createPrefixedId("bat");
    cardData.submittedBatchId = batchId;
    buttonEl.disabled = true;
    buttonEl.replaceChildren(
      createIcon("check-circle", 13),
      document.createTextNode("已启动批量上传队列")
    );

    // Visual SPA navigation + animated in-place form fill when all selected files target the same dataset
    const uniqueDatasets = new Set(picked.map((p) => p.candidate.datasetId));
    const snap = readPageStateSnapshot();
    let syncedPageNote = "";
    try {
      if (
        uniqueDatasets.size === 1 &&
        shouldAllowAutoVisualNav({ hasActiveTransfer: hasActiveLocalTransferOrBatch(), isAlreadyOnTarget: snap.isUploadPage })
      ) {
        const first = picked[0];
        const alreadyOnUpload = snap.isUploadPage && hasUniqueTargetDomFingerprint("/create/upload-data");
        const vis = beginVisualAutomationTask(
          alreadyOnUpload ? "Agent 正在自动同步目标数据集与批量界面…" : "正在跳转并等待「上传数据」页加载完成…",
          first.candidate.datasetName
        );
        let canVisuallyFill = alreadyOnUpload;
        if (!alreadyOnUpload) {
          const nav = await navigateInPlatform("/create/upload-data", {
            spaOnly: true,
            waitForReady: true,
            visual: vis,
            readyTimeoutMs: VISUAL_NAV_READY_TIMEOUT_MS,
            arrivalSettleMs: VISUAL_NAV_ARRIVAL_SETTLE_MS
          }).catch(() => null);
          if (nav?.aborted || vis.aborted) {
            delete cardData.submittedBatchId;
            buttonEl.disabled = false;
            buttonEl.replaceChildren(createIcon("upload-cloud", 13), document.createTextNode("开始批量分片上传"));
            return;
          }
          refreshPageSyncBar();
          if (nav?.ok && nav.domReady !== false && !nav.redirectedToLogin) {
            canVisuallyFill = true;
          } else {
            vis.clearSpotlight();
            vis.step("「上传数据」页加载较慢，已直接启动后台批量分片上传…");
          }
        }
        if (canVisuallyFill && hasUniqueTargetDomFingerprint("/create/upload-data") && !vis.aborted) {
          const fill = await fillPageDatasetInPlace(first.candidate, { visual: vis }).catch(() => null);
          if (fill?.aborted || vis.aborted) {
            delete cardData.submittedBatchId;
            buttonEl.disabled = false;
            buttonEl.replaceChildren(createIcon("upload-cloud", 13), document.createTextNode("开始批量分片上传"));
            return;
          }
          if (fill?.ok) {
            if (first.candidate.dataVisibility === "2" || fill.snapshot.hasSampleToggle) {
              await setPageSampleMode(first.sampleMode, { visual: vis }).catch(() => {});
            }
            if (!vis.aborted && (fill.snapshot.uploadMode !== "batch" || !fill.snapshot.batchMounted)) {
              await switchPageUploadMode("batch", { visual: vis }).catch(() => {});
            }
            refreshPageSyncBar();
            syncedPageNote = `（已同步联动原页至「${first.candidate.datasetName}」批量上传）`;
          }
        }
        if (vis.aborted) {
          delete cardData.submittedBatchId;
          buttonEl.disabled = false;
          buttonEl.replaceChildren(createIcon("upload-cloud", 13), document.createTextNode("开始批量分片上传"));
          return;
        }
        vis.finish("ok", syncedPageNote ? "页面联动完成，已启动批量上传队列" : "已启动批量上传队列");
      }
    } catch (err) {
      delete cardData.submittedBatchId;
      buttonEl.disabled = false;
      buttonEl.replaceChildren(createIcon("upload-cloud", 13), document.createTextNode("开始批量分片上传"));
      appendChatEntry({
        id: createPrefixedId("msg"),
        role: "assistant",
        agentName: "分片上传引擎",
        text: `启动批量上传队列异常：${err instanceof Error ? err.message : "未知错误"}（按钮已恢复可重试）。`,
        timestamp: Date.now()
      });
      return;
    }

    const now = Date.now();
    const queueItems: BatchUploadQueueItem[] = picked.map((p) => ({
      queueItemId: createPrefixedId("qi"),
      taskId: null,
      fileIdLocal: p.item.fileIdLocal,
      fileName: p.item.filename,
      fileSize: p.item.size,
      totalChunks: p.item.totalChunks,
      datasetId: p.candidate.datasetId,
      datasetName: p.candidate.datasetName,
      templateId: p.candidate.templateId || "",
      templateName: p.candidate.templateName || p.candidate.templateId || "",
      sample: p.sampleMode,
      state: "queued",
      snapshot: null,
      errorMessage: null
    }));

    const queue: BatchUploadQueueSnapshot = {
      batchId,
      createdAt: now,
      updatedAt: now,
      queuePaused: false,
      items: queueItems
    };
    liveBatchQueues.set(batchId, queue);

    appendChatEntry({
      id: createPrefixedId("msg"),
      role: "assistant",
      agentName: "批量分片上传引擎",
      text: `已启动 **${queueItems.length} 个文件** 的串行批量上传队列${syncedPageNote}（前一个文件完成合并进入服务端解析后自动启动下一个；单文件失败自动跳过并支持重试/诊断）：`,
      cards: [
        {
          kind: "batch_upload_progress",
          title: `批量上传队列（共 ${queueItems.length} 个文件）`,
          data: { queue }
        }
      ],
      timestamp: now
    });

    pumpBatchQueue(batchId);
  }

  function handlePauseBatchQueue(batchId: string): void {
    const q = liveBatchQueues.get(batchId);
    if (!q) return;
    q.queuePaused = true;
    q.updatedAt = Date.now();
    const running = q.items.find((it) => it.state === "running" && it.snapshot);
    if (running?.snapshot) {
      handlePauseUpload(running.snapshot);
    }
    renderBatchQueueCardInPlace(batchId);
    persistHistory();
  }

  function handleResumeBatchQueue(batchId: string): void {
    const q = liveBatchQueues.get(batchId);
    if (!q) return;
    q.queuePaused = false;
    q.updatedAt = Date.now();
    const pausedItem = q.items.find((it) => it.state === "paused" && it.snapshot);
    if (pausedItem?.snapshot) {
      handleResumeUpload(pausedItem.snapshot);
    } else {
      pumpBatchQueue(batchId);
    }
    renderBatchQueueCardInPlace(batchId);
    persistHistory();
  }

  function handleCancelBatchQueue(batchId: string): void {
    const q = liveBatchQueues.get(batchId);
    if (!q) return;
    q.queuePaused = true;
    q.updatedAt = Date.now();
    for (const it of q.items) {
      if (it.state === "queued") {
        it.state = "cancelled";
      } else if ((it.state === "running" || it.state === "paused") && it.snapshot) {
        handleCancelUpload(it.snapshot);
      }
    }
    renderBatchQueueCardInPlace(batchId);
    persistHistory();
  }

  function handleBatchItemPause(batchId: string, queueItemId: string): void {
    const q = liveBatchQueues.get(batchId);
    const it = q?.items.find((x) => x.queueItemId === queueItemId);
    if (!it?.snapshot) return;
    handlePauseUpload(it.snapshot);
  }

  function handleBatchItemResume(batchId: string, queueItemId: string): void {
    const q = liveBatchQueues.get(batchId);
    const it = q?.items.find((x) => x.queueItemId === queueItemId);
    if (!q || !it?.snapshot) return;
    if (q.items.some((x) => x.state === "running" && x.queueItemId !== queueItemId)) {
      appendChatEntry({
        id: createPrefixedId("msg"),
        role: "assistant",
        agentName: "批量分片上传引擎",
        text: `当前队列正有文件在传输中，请等当前文件完成合并或先暂停当前文件后再续传「${it.fileName}」。`,
        timestamp: Date.now()
      });
      return;
    }
    handleResumeUpload(it.snapshot, {
      onBeforeSend: () => {
        q.queuePaused = false;
        it.state = "running";
        it.errorMessage = null;
        q.updatedAt = Date.now();
        renderBatchQueueCardInPlace(batchId);
      },
      onCancelled: () => {
        renderBatchQueueCardInPlace(batchId);
      }
    });
  }

  function handleBatchItemRetry(batchId: string, queueItemId: string): void {
    const q = liveBatchQueues.get(batchId);
    const it = q?.items.find((x) => x.queueItemId === queueItemId);
    if (!q || !it) return;
    const startRetry = (fid: string, file?: File) => {
      it.fileIdLocal = fid;
      it.taskId = null;
      it.snapshot = null;
      it.errorMessage = null;
      it.state = "queued";
      q.queuePaused = false;
      q.updatedAt = Date.now();
      renderBatchQueueCardInPlace(batchId);
      if (!q.items.some((x) => x.state === "running")) {
        startBatchQueueItem(batchId, it, file);
      }
    };
    const existing = localFileStore.getFileById(it.fileIdLocal);
    if (existing) {
      startRetry(it.fileIdLocal, existing);
      return;
    }
    promptFileRelink(it.fileName, it.fileSize, (file) => {
      const fid = localFileStore.relinkFile(file, it.fileIdLocal);
      startRetry(fid, file);
    });
  }

  function handleBatchItemCancel(batchId: string, queueItemId: string): void {
    const q = liveBatchQueues.get(batchId);
    const it = q?.items.find((x) => x.queueItemId === queueItemId);
    if (!q || !it) return;
    if (it.state === "queued") {
      it.state = "cancelled";
      q.updatedAt = Date.now();
      renderBatchQueueCardInPlace(batchId);
      persistHistory();
      return;
    }
    if (it.snapshot) {
      handleCancelUpload(it.snapshot);
    }
  }

  function handleBatchItemDiagnose(item: BatchUploadQueueItem): void {
    if (!item.snapshot) return;
    handleDiagnoseUpload(item.snapshot);
  }

  async function handleFilesSelected(files: File[]): Promise<void> {
    if (busy || inspectingFile || files.length === 0) return;
    if (collapsed) {
      collapsed = false;
      applyLayout();
    }

    const toProcess: File[] = [];
    const notices: string[] = [];
    let runningCount = pendingAttachments.length;
    let runningBytes = pendingAttachments.reduce((s, r) => s + (r.size || 0), 0);

    for (const file of files) {
      const isDup =
        pendingAttachments.some(
          (r) =>
            r.filename === file.name &&
            r.size === file.size &&
            r.lastModified === (file.lastModified || r.lastModified)
        ) ||
        toProcess.some(
          (f) => f.name === file.name && f.size === file.size && f.lastModified === file.lastModified
        );
      if (isDup) {
        notices.push(`已跳过重复文件「${file.name}」`);
        continue;
      }
      if (runningCount >= UPLOAD_CONFIG.maxFilesPerBatch) {
        notices.push(`超过单批上限 ${UPLOAD_CONFIG.maxFilesPerBatch} 个文件，已忽略「${file.name}」及后续文件`);
        break;
      }
      if (runningBytes + file.size > UPLOAD_CONFIG.maxBatchSizeBytes) {
        notices.push(`超过单批总大小上限 20 GB，已忽略「${file.name}」`);
        continue;
      }
      toProcess.push(file);
      runningCount++;
      runningBytes += file.size;
    }

    if (toProcess.length > 0) {
      inspectingFile = true;
      syncSendButtonState();
      try {
        for (let i = 0; i < toProcess.length; i++) {
          const f = toProcess[i];
          const progressTag = toProcess.length > 1 ? `(${i + 1}/${toProcess.length}) ` : "";
          renderAttachmentChip(`正在切片预检 ${progressTag}：${f.name}…`);
          try {
            const report = await localFileStore.stageAndInspect(f);
            pendingAttachments.push(report);
            currentFileReport = report;
            selectedCandidate = null;
          } catch (error) {
            notices.push(
              `「${f.name}」读取失败：${error instanceof Error ? error.message : "未知错误"}`
            );
          }
        }
      } finally {
        inspectingFile = false;
        pendingAttachmentForSend = pendingAttachments.length > 0;
        renderAttachmentChip();
        syncSendButtonState();
        chatInput.focus();
      }
    }

    if (notices.length > 0) {
      appendChatEntry({
        id: createPrefixedId("msg"),
        role: "assistant",
        agentName: "文件解析 Agent",
        text: notices.slice(0, 6).join("；") + (notices.length > 6 ? `…（共 ${notices.length} 条提示）` : ""),
        timestamp: Date.now()
      });
    }
  }

  function handleDiscardCurrentFile(buttonEl: HTMLButtonElement): void {
    if (busy && commitActiveStreamBeforeAction) commitActiveStreamBeforeAction();
    const removedName = currentFileReport?.filename || "";
    localFileStore.clearActiveSelection();
    currentFileReport = null;
    pendingAttachments = [];
    pendingAttachmentForSend = false;
    selectedCandidate = null;
    currentStage = "idle";
    fileInput.value = "";
    renderAttachmentChip();
    syncSendButtonState();
    updateHeaderStatus();
    buttonEl.disabled = true;
    buttonEl.textContent = "已移除文件";
    appendChatEntry({
      id: createPrefixedId("msg"),
      role: "assistant",
      text: removedName
        ? `已移除待上传文件 **${removedName}**，本次上传流程已取消。如需继续，可点击左下角 \`+\` 或直接拖入新的文件。`
        : "已清空当前待上传文件状态。如需继续，可点击左下角 `+` 或直接拖入新的文件。",
      agentName: "材料数据助手",
      timestamp: Date.now()
    });
  }

  function handleContinueNextUpload(): void {
    if (busy && commitActiveStreamBeforeAction) commitActiveStreamBeforeAction();
    localFileStore.clearActiveSelection();
    currentFileReport = null;
    pendingAttachments = [];
    pendingAttachmentForSend = false;
    selectedCandidate = null;
    currentStage = "idle";
    renderAttachmentChip();
    syncSendButtonState();
    updateHeaderStatus();
    fileInput.value = "";
    fileInput.click();
  }

  function appendPageLinkFallbackCard(params: {
    isOffUploadPage: boolean;
    title: string;
    reason: string;
    candidate: DatasetCandidate;
    sampleMode: "0" | "1";
  }): void {
    appendChatEntry({
      id: createPrefixedId("msg"),
      role: "assistant",
      agentName: "页面联动 Agent",
      text: params.isOffUploadPage
        ? "检测到当前不在平台「上传数据」页面。你可以直接跳过原页联动进入最终确认卡（保留已选本地文件），或先跳转至上传页："
        : "原页面自动联动未完全成功，上方按钮已恢复可重试；你也可以直接跳过原页联动进入最终确认卡：",
      cards: [
        {
          kind: "page_link_fallback",
          title: params.title,
          data: {
            isOffUploadPage: params.isOffUploadPage,
            reason: params.reason,
            candidate: params.candidate,
            sampleMode: params.sampleMode
          }
        }
      ],
      timestamp: Date.now()
    });
  }

  function handleSkipPageLinkToConfirm(
    candidate: DatasetCandidate,
    sampleMode: "0" | "1",
    buttonEl: HTMLButtonElement
  ): void {
    if (busy && commitActiveStreamBeforeAction) commitActiveStreamBeforeAction();
    if (busy) {
      buttonEl.disabled = false;
      buttonEl.textContent = "跳过原页联动，直接确认上传";
      return;
    }
    selectedCandidate = candidate;
    selectedSampleMode = sampleMode;
    buttonEl.disabled = true;
    buttonEl.textContent = "已进入最终确认";
    appendChatEntry({
      id: createPrefixedId("msg"),
      role: "user",
      text: `跳过原页联动，直接确认上传至：${candidate.datasetName}（${sampleMode === "1" ? "样例数据" : "内容数据"}）`,
      timestamp: Date.now()
    });
    runMultiAgentTurn({
      intent: "batch_switched",
      prompt: "skip_page_link",
      candidate,
      sampleMode
    });
  }

  async function handleSelectDataset(
    candidate: DatasetCandidate,
    options?: {
      sampleMode?: "0" | "1";
      fileIdLocal?: string | null;
      buttonEl?: HTMLButtonElement;
      restoreButton?: () => void;
    }
  ): Promise<void> {
    if (busy && commitActiveStreamBeforeAction) {
      commitActiveStreamBeforeAction();
    }

    const targetSample: "0" | "1" =
      options?.sampleMode === "1"
        ? "1"
        : options?.sampleMode === "0"
          ? "0"
          : selectedSampleMode;

    selectedCandidate = candidate;
    selectedSampleMode = targetSample;

    const initialSnap = readActivePageStateSnapshot();
    const hasExplicitFileId = Boolean(options?.fileIdLocal);
    const explicitFile = options?.fileIdLocal ? localFileStore.getFileById(options.fileIdLocal) : null;
    const reportFileId = currentFileReport?.fileIdLocal || null;
    const reportFile = reportFileId ? localFileStore.getFileById(reportFileId) : null;
    const activeLocal = !hasExplicitFileId && !reportFileId ? localFileStore.getActiveFile() : null;
    const resolvedFileIdLocal = hasExplicitFileId
      ? explicitFile
        ? options!.fileIdLocal!
        : null
      : reportFile && reportFileId
        ? reportFileId
        : activeLocal
          ? activeLocal.id
          : null;
    const resolvedFile = hasExplicitFileId ? explicitFile : reportFile || activeLocal?.file || null;
    const stagedName = resolvedFile?.name || currentFileReport?.filename || "";
    const stagedSizeText = resolvedFile
      ? formatCompactFileSize(resolvedFile.size)
      : currentFileReport
        ? formatCompactFileSize(currentFileReport.size)
        : "";
    const stagedRecordSuffix =
      currentFileReport?.recordCount != null ? ` · ${currentFileReport.recordCount.toLocaleString()} 条记录` : "";

    const sampleLabel = targetSample === "1" ? "样例数据（sample=1）" : "内容数据（sample=0）";
    const isLargeProd = (candidate.dataCount ?? 0) >= 1000 && targetSample !== "1";

    const confirmed = await confirmDock.ask<boolean>({
      title: "确认立即分片上传？",
      badge: candidate.dataVisibility === "2" ? (targetSample === "1" ? "样例数据" : "内容数据") : "后台分片直传",
      tone: isLargeProd ? "warn" : "primary",
      description:
        "确认后将自动无刷新切换至「上传数据」页并逐项高亮选定数据集与批量上传模式，同时由扩展后台分片引擎（5 MiB/片 · 自适应并发 · 断点续传）直传并追踪解析。",
      details: [
        { label: "目标数据集", value: `${candidate.datasetName}（ID: ${candidate.datasetId}）` },
        { label: "绑定模板", value: candidate.templateName || candidate.templateId || "—" },
        {
          label: "待上传文件",
          value: stagedName
            ? `${stagedName}${stagedSizeText ? `（${stagedSizeText}${stagedRecordSuffix}）` : ""}`
            : "确认后将弹出文件选择器重选本地文件"
        },
        ...(candidate.dataVisibility === "2" ? [{ label: "上传位置", value: sampleLabel }] : []),
        {
          label: "页面联动",
          value: hasActiveLocalTransferOrBatch()
            ? "当前有进行中的传输任务，将保持当前页面后台直传不打断"
            : initialSnap.isUploadPage
              ? "当前在「上传数据」页，将高亮演示自动选定数据集并切至批量上传"
              : "将自动无刷新跳转至「上传数据」页并高亮演示选定数据集与批量上传"
        }
      ],
      footnote: isLargeProd
        ? `提示：该数据集已有 ${Number(candidate.dataCount).toLocaleString()} 条正式数据，请确认目标数据集无误后再写入。`
        : "上传过程中可随时在进度卡内暂停、断点续传或取消。",
      options: [
        {
          value: true,
          label: "确认并自动演示联动上传",
          description: "无刷新跳转上传页、高亮选定目标数据集并启动后台分片上传",
          recommended: true,
          tone: "primary"
        },
        {
          value: false,
          label: "取消，返回重新选择"
        }
      ],
      cancelValue: false
    });

    if (!confirmed) {
      options?.restoreButton?.();
      return;
    }

    appendChatEntry({
      id: createPrefixedId("msg"),
      role: "user",
      text: `确认上传至数据集：${candidate.datasetName}（ID: ${candidate.datasetId}${candidate.dataVisibility === "2" ? ` · ${targetSample === "1" ? "样例数据" : "内容数据"}` : ""}）`,
      timestamp: Date.now()
    });

    try {
      // Visual SPA navigation + animated step-by-step upload page selection (never reloads page, never loses File handle)
      if (shouldAllowAutoVisualNav({ hasActiveTransfer: hasActiveLocalTransferOrBatch(), isAlreadyOnTarget: initialSnap.isUploadPage })) {
        const alreadyOnUpload = initialSnap.isUploadPage && hasUniqueTargetDomFingerprint("/create/upload-data");
        const vis = beginVisualAutomationTask(
          alreadyOnUpload ? "Agent 正在自动选定目标数据集…" : "正在跳转并等待「上传数据」页加载完成…",
          candidate.datasetName
        );
        let canVisuallyFill = alreadyOnUpload;
        if (!alreadyOnUpload) {
          const nav = await navigateInPlatform("/create/upload-data", {
            spaOnly: true,
            waitForReady: true,
            visual: vis,
            readyTimeoutMs: VISUAL_NAV_READY_TIMEOUT_MS,
            arrivalSettleMs: VISUAL_NAV_ARRIVAL_SETTLE_MS
          }).catch(() => null);
          if (nav?.aborted || vis.aborted) {
            options?.restoreButton?.();
            return;
          }
          refreshPageSyncBar();
          if (nav?.ok && nav.domReady !== false && !nav.redirectedToLogin) {
            canVisuallyFill = true;
          } else {
            vis.clearSpotlight();
            vis.step("「上传数据」页加载较慢，已直接启动后台分片上传…");
          }
        }
        if (canVisuallyFill && hasUniqueTargetDomFingerprint("/create/upload-data") && !vis.aborted) {
          const fillResult = await fillPageDatasetInPlace(candidate, { visual: vis }).catch(() => null);
          if (fillResult?.aborted || vis.aborted) {
            options?.restoreButton?.();
            return;
          }
          if (fillResult?.ok) {
            if (candidate.dataVisibility === "2" || fillResult.snapshot.hasSampleToggle) {
              const sampleRes = await setPageSampleMode(targetSample, { visual: vis }).catch(() => null);
              if (sampleRes?.aborted || vis.aborted) {
                options?.restoreButton?.();
                return;
              }
            }
            if (fillResult.snapshot.uploadMode !== "batch" || !fillResult.snapshot.batchMounted) {
              const swRes = await switchPageUploadMode("batch", { visual: vis }).catch(() => null);
              if (swRes?.aborted || vis.aborted) {
                options?.restoreButton?.();
                return;
              }
            }
          }
          refreshPageSyncBar();
        }
        if (vis.aborted) {
          options?.restoreButton?.();
          return;
        }
        vis.finish("ok", `已就绪「${candidate.datasetName}」，正在后台分片上传`);
      }

      if (options?.buttonEl) {
        options.buttonEl.disabled = true;
        options.buttonEl.replaceChildren(
          createIcon("check-circle", 13),
          document.createTextNode("已启动分片上传")
        );
      }

      await handleStartChunkedUpload(
        {
          datasetId: candidate.datasetId,
          datasetName: candidate.datasetName,
          templateId: candidate.templateId || currentFileReport?.templateId || "",
          templateName: candidate.templateName || candidate.templateId || "",
          sampleMode: targetSample,
          filename: stagedName,
          ...(resolvedFileIdLocal ? { fileIdLocal: resolvedFileIdLocal } : {})
        },
        options?.buttonEl
      );
    } catch (err) {
      options?.restoreButton?.();
      appendChatEntry({
        id: createPrefixedId("msg"),
        role: "assistant",
        agentName: "分片上传引擎",
        text: `选定数据集并发起上传异常：${err instanceof Error ? err.message : "未知错误"}（按钮已恢复可重试）。`,
        timestamp: Date.now()
      });
    }
  }

  async function handleSampleModeChange(mode: "0" | "1"): Promise<void> {
    selectedSampleMode = mode;
    await setPageSampleMode(mode);
    refreshPageSyncBar();
    persistHistory();
  }

  async function handleSwitchBatch(
    sampleMode: "0" | "1",
    options?: {
      buttonEl?: HTMLButtonElement;
      restoreButton?: () => void;
    }
  ): Promise<void> {
    if (busy) {
      options?.restoreButton?.();
      showVisualHudNotice("warn", "当前有回答正在生成，请等待完成后再切换「批量上传」。", 2600);
      return;
    }
    selectedSampleMode = sampleMode;
    await setPageSampleMode(sampleMode);
    appendChatEntry({
      id: createPrefixedId("msg"),
      role: "user",
      text: `同意使用批量上传（上传位置：${sampleMode === "1" ? "样例数据" : "内容数据"}）`,
      timestamp: Date.now()
    });

    const sw = await switchPageUploadMode("batch");
    refreshPageSyncBar();

    if (!sw.ok) {
      options?.restoreButton?.();
      if (selectedCandidate) {
        appendPageLinkFallbackCard({
          isOffUploadPage: !sw.snapshot.isUploadPage,
          title: "自动切换「批量上传」失败",
          reason: `${sw.note} 上方按钮已恢复可重试，或直接跳过原页联动进入最终确认卡。`,
          candidate: selectedCandidate,
          sampleMode
        });
      } else {
        appendChatEntry({
          id: createPrefixedId("msg"),
          role: "assistant",
          text: `切换失败：${sw.note}（按钮已恢复，可点击重试）`,
          agentName: "页面联动 Agent",
          timestamp: Date.now()
        });
      }
      return;
    }

    if (busy) {
      options?.restoreButton?.();
      showVisualHudNotice("warn", "当前已有进行中的对话，请稍后再发起批量上传确认。", 2600);
      return;
    }

    if (options?.buttonEl) {
      options.buttonEl.disabled = true;
      options.buttonEl.replaceChildren(
        createIcon("check-circle", 13),
        document.createTextNode("已切换至批量上传")
      );
    }

    runMultiAgentTurn({
      intent: "batch_switched",
      candidate: selectedCandidate,
      sampleMode
    });
  }

  function launchUploadWithHandle(params: {
    fileIdLocal: string;
    file: File;
    datasetId: string;
    datasetName: string;
    templateId: string;
    templateName: string;
    sample: "0" | "1";
    cardData?: Record<string, unknown>;
    buttonEl?: HTMLButtonElement;
  }): void {
    if (activeUploadStarts.has(params.datasetId)) {
      appendChatEntry({
        id: createPrefixedId("msg"),
        role: "assistant",
        agentName: "分片上传引擎",
        text: "当前数据集已有正在进行的上传任务，请等待其完成、暂停或取消后再发起新任务。",
        timestamp: Date.now()
      });
      if (params.buttonEl) params.buttonEl.disabled = false;
      return;
    }

    const taskId = createPrefixedId("upl");
    const now = Date.now();
    const fingerprintTimestamp = params.file.lastModified || now;
    const identifier = computeUploadIdentifier(params.file.name, params.file.size, fingerprintTimestamp);
    const chunkSize = UPLOAD_CONFIG.chunkSizeBytes;
    const totalChunks = Math.max(1, Math.ceil(params.file.size / chunkSize));

    activeUploadStarts.add(params.datasetId);
    if (params.cardData) {
      params.cardData.submittedTaskId = taskId;
    }
    if (params.buttonEl) {
      params.buttonEl.disabled = true;
      params.buttonEl.replaceChildren(
        createIcon("check-circle", 14),
        document.createTextNode("已发起分片上传")
      );
    }

    const initialSnapshot: UploadTaskSnapshot = {
      taskId,
      fileIdLocal: params.fileIdLocal,
      fileId: null,
      identifier,
      fingerprintTimestamp,
      fileName: params.file.name,
      fileSize: params.file.size,
      chunkSize,
      totalChunks,
      datasetId: params.datasetId,
      datasetName: params.datasetName,
      templateId: params.templateId,
      templateName: params.templateName,
      sample: params.sample,
      taskType: "dataset",
      status: "prechecking",
      phase: "0",
      phaseLabel: UPLOAD_PHASE_LABELS["0"],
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
      canDiagnose: false,
      diagnostics: {
        targetConcurrency: UPLOAD_CONFIG.initialInFlightChunksPerFile,
        minConcurrency: UPLOAD_CONFIG.minInFlightChunksPerFile,
        maxConcurrency: UPLOAD_CONFIG.maxInFlightChunksPerFile,
        currentTimeoutMs: UPLOAD_CONFIG.chunkTimeoutMs,
        avgSpeedBytesPerSec: 0,
        recentSpeedBytesPerSec: 0,
        retryCount: 0,
        timeoutCount: 0,
        reconnectCount: 0,
        prefetchHits: 0,
        activeChunkNumbers: [],
        activeStage: "prechecking",
        activityLabel: "正在执行上传预检…",
        activitySince: now,
        lastAdjustReason: null,
        recentChunks: []
      }
    };

    liveUploadSnapshots.set(taskId, initialSnapshot);
    autoReconnectCounts.delete(taskId);
    currentStage = "uploading";
    appendChatEntry({
      id: createPrefixedId("msg"),
      role: "assistant",
      agentName: "分片上传引擎",
      text: `已启动官方分片上传协议（5 MiB/片 · 首片串行注册 · 自适应并发 1~5 · 动态超时 · URL Query Merge），正在执行上传预检与分帧切片传输：`,
      cards: [
        {
          kind: "upload_progress",
          title: "官方分片上传与解析进度",
          data: { snapshot: initialSnapshot }
        }
      ],
      timestamp: now
    });
    ensureUploadLiveTimer();

    try {
      ensureUploadPort().postMessage({
        type: "START_UPLOAD",
        request: {
          taskId,
          fileIdLocal: params.fileIdLocal,
          fileName: params.file.name,
          fileSize: params.file.size,
          lastModified: params.file.lastModified,
          fingerprintTimestamp,
          datasetId: params.datasetId,
          datasetName: params.datasetName,
          templateId: params.templateId,
          templateName: params.templateName,
          sample: params.sample
        }
      });
    } catch (err) {
      console.warn("[mat-agents] START_UPLOAD postMessage failed:", err);
      markUploadInterrupted(initialSnapshot, "无法连接扩展后台（可能刚更新扩展），请刷新页面后重试。");
    }
  }

  async function handleStartChunkedUpload(
    cardData?: Record<string, unknown>,
    buttonEl?: HTMLButtonElement
  ): Promise<void> {
    const datasetId = String(cardData?.datasetId || selectedCandidate?.datasetId || "").trim();
    const datasetName = String(cardData?.datasetName || selectedCandidate?.datasetName || datasetId);
    const templateId = String(cardData?.templateId || selectedCandidate?.templateId || currentFileReport?.templateId || "").trim();
    const templateName = String(cardData?.templateName || selectedCandidate?.templateName || currentFileReport?.templateNameHint || templateId);
    const sample: "0" | "1" = resolveUploadSampleMode(cardData?.sampleMode, selectedSampleMode);
    const expectedName = String(cardData?.filename || currentFileReport?.filename || "");
    const expectedSize = currentFileReport?.size ?? null;

    if (!datasetId || !templateId) {
      appendChatEntry({
        id: createPrefixedId("msg"),
        role: "assistant",
        agentName: "分片上传引擎",
        text: "缺少目标数据集 ID 或绑定模板 ID，请先重新选择推荐数据集后再上传。",
        timestamp: Date.now()
      });
      if (buttonEl) buttonEl.disabled = false;
      return;
    }

    const explicitId = typeof cardData?.fileIdLocal === "string" ? cardData.fileIdLocal.trim() : "";
    const explicitFile = explicitId ? localFileStore.getFileById(explicitId) : null;
    const active = localFileStore.getActiveFile();
    const stagedFile = explicitFile
      ? { id: explicitId, file: explicitFile }
      : active && (!expectedName || active.file.name === expectedName)
        ? active
        : currentFileReport && localFileStore.getFileById(currentFileReport.fileIdLocal)
          ? {
              id: currentFileReport.fileIdLocal,
              file: localFileStore.getFileById(currentFileReport.fileIdLocal)!
            }
          : null;

    if (!stagedFile) {
      if (buttonEl) buttonEl.disabled = false;
      promptFileRelink(expectedName, expectedSize, (file) => {
        const fid = localFileStore.relinkFile(file, currentFileReport?.fileIdLocal);
        launchUploadWithHandle({
          fileIdLocal: fid,
          file,
          datasetId,
          datasetName,
          templateId,
          templateName,
          sample,
          cardData,
          buttonEl
        });
      });
      return;
    }

    launchUploadWithHandle({
      fileIdLocal: stagedFile.id,
      file: stagedFile.file,
      datasetId,
      datasetName,
      templateId,
      templateName,
      sample,
      cardData,
      buttonEl
    });
  }

  function handlePauseUpload(snapshot: UploadTaskSnapshot): void {
    clearUploadReconnectTimer(snapshot.taskId);
    pendingReattachSeeds.delete(snapshot.taskId);
    liveUploadSnapshots.delete(snapshot.taskId);
    try {
      ensureUploadPort().postMessage({
        type: "PAUSE_UPLOAD",
        taskId: snapshot.taskId,
        fileId: snapshot.fileId
      });
    } catch (err) {
      console.warn("[mat-agents] PAUSE_UPLOAD failed:", err);
      applyUploadSnapshotToUI({
        ...snapshot,
        status: "paused",
        phase: "9",
        phaseLabel: UPLOAD_PHASE_LABELS["9"],
        inFlightChunks: 0,
        speedBytesPerSec: 0,
        etaSeconds: null,
        canPause: false,
        canResume: true,
        canCancel: true,
        updatedAt: Date.now()
      });
    }
  }

  function handleResumeUpload(
    snapshot: UploadTaskSnapshot,
    callbacks?: { onBeforeSend?: () => void; onCancelled?: () => void }
  ): void {
    clearUploadReconnectTimer(snapshot.taskId);
    pendingReattachSeeds.delete(snapshot.taskId);
    autoReconnectCounts.delete(snapshot.taskId);
    const sendResume = (fid: string, seedSnap: UploadTaskSnapshot) => {
      callbacks?.onBeforeSend?.();
      activeUploadStarts.add(seedSnap.datasetId);
      liveUploadSnapshots.set(seedSnap.taskId, {
        ...seedSnap,
        status: "prechecking",
        phase: "0",
        failureReason: null
      });
      try {
        ensureUploadPort().postMessage({
          type: "RESUME_UPLOAD",
          taskId: seedSnap.taskId,
          fileIdLocal: fid,
          seed: seedSnap
        });
      } catch (err) {
        console.warn("[mat-agents] RESUME_UPLOAD failed:", err);
        markUploadInterrupted(seedSnap, "无法连接扩展后台，请刷新页面后重试续传。");
      }
    };

    const existing = localFileStore.getFileById(snapshot.fileIdLocal);
    if (existing) {
      sendResume(snapshot.fileIdLocal, snapshot);
      return;
    }
    promptFileRelink(
      snapshot.fileName,
      snapshot.fileSize,
      (file) => {
        const fid = localFileStore.relinkFile(file, snapshot.fileIdLocal);
        sendResume(fid, { ...snapshot, fileIdLocal: fid });
      },
      callbacks?.onCancelled
    );
  }

  function handleCancelUpload(snapshot: UploadTaskSnapshot): void {
    clearUploadReconnectTimer(snapshot.taskId);
    pendingReattachSeeds.delete(snapshot.taskId);
    liveUploadSnapshots.delete(snapshot.taskId);
    autoReconnectCounts.delete(snapshot.taskId);
    activeUploadStarts.delete(snapshot.datasetId);
    try {
      ensureUploadPort().postMessage({
        type: "CANCEL_UPLOAD",
        taskId: snapshot.taskId,
        fileId: snapshot.fileId
      });
    } catch (err) {
      console.warn("[mat-agents] CANCEL_UPLOAD failed:", err);
      applyUploadSnapshotToUI({
        ...snapshot,
        status: "cancelled",
        phase: "7",
        phaseLabel: UPLOAD_PHASE_LABELS["7"],
        inFlightChunks: 0,
        speedBytesPerSec: 0,
        etaSeconds: null,
        canPause: false,
        canResume: false,
        canCancel: false,
        finishedAt: Date.now(),
        updatedAt: Date.now()
      });
    }
  }

  function handleDiagnoseUpload(
    snapshot: UploadTaskSnapshot,
    options?: {
      buttonEl?: HTMLButtonElement;
      restoreButton?: () => void;
    }
  ): void {
    if (busy) {
      options?.restoreButton?.();
      showVisualHudNotice("warn", "当前有回答正在生成，请稍后再点击「查看报错 & AI 诊断」。", 2600);
      return;
    }
    appendChatEntry({
      id: createPrefixedId("msg"),
      role: "user",
      text: `请拉取服务端报错明细与解析日志，诊断「${snapshot.fileName}」的失败原因（fileId: ${snapshot.fileId || "无"}）。`,
      timestamp: Date.now()
    });
    runMultiAgentTurn({
      intent: "diagnose_upload",
      uploadTask: snapshot,
      fileReport: currentFileReport,
      candidate: selectedCandidate,
      sampleMode: snapshot.sample
    });
  }

  function triggerBrowserBlobDownload(blob: Blob, fileName: string): void {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  function showDraftStatus(
    statusEl: HTMLElement,
    tone: "ok" | "err" | "info",
    text: string,
    extraButton?: { label: string; onClick: () => void }
  ): void {
    statusEl.hidden = false;
    statusEl.className = `draft-action-status ${tone === "info" ? "" : tone}`.trim();
    statusEl.replaceChildren();
    const span = document.createElement("span");
    span.textContent = text;
    statusEl.appendChild(span);
    if (extraButton) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn";
      btn.style.minHeight = "26px";
      btn.style.padding = "2px 9px";
      btn.style.fontSize = "11px";
      btn.textContent = extraButton.label;
      btn.addEventListener("click", extraButton.onClick);
      statusEl.appendChild(btn);
    }
  }

  async function handleDownloadOfficialTemplate(
    params: { format: "xlsx" | "json"; templateId: string; datasetId?: string | null; templateName?: string },
    buttonEl: HTMLButtonElement
  ): Promise<void> {
    const prevNodes = [...buttonEl.childNodes].map((n) => n.cloneNode(true));
    buttonEl.disabled = true;
    buttonEl.textContent = "下载中…";
    try {
      const res = await sendBg<{
        ok: boolean;
        fileName?: string;
        mimeType?: string;
        base64?: string;
        message?: string;
        code?: string;
      }>({
        type: "DOWNLOAD_OFFICIAL_TEMPLATE",
        format: params.format,
        templateId: params.templateId,
        datasetId: params.datasetId ?? selectedCandidate?.datasetId ?? null,
        templateName: params.templateName
      });
      if (res?.ok && res.base64) {
        const bytes = base64ToUint8Array(res.base64);
        const copy = new Uint8Array(bytes.byteLength);
        copy.set(bytes);
        const blob = new Blob([copy.buffer], {
          type: res.mimeType || "application/octet-stream"
        });
        const fname = res.fileName || `template_${params.templateId}.${params.format}`;
        triggerBrowserBlobDownload(blob, fname);
        appendChatEntry({
          id: createPrefixedId("msg"),
          role: "assistant",
          agentName: "数据转换与在线填报 Agent",
          text: `已下载官方模板：\`${fname}\`（${(bytes.byteLength / 1024).toFixed(1)} KB）。\n> 提示：请勿删除文件名中的模板名；如含图片/附件，请将填好的模板放在 ZIP 根目录且路径使用 \`/\`。`,
          timestamp: Date.now()
        });
      } else {
        appendChatEntry({
          id: createPrefixedId("msg"),
          role: "assistant",
          agentName: "数据转换与在线填报 Agent",
          text: `下载官方 ${params.format.toUpperCase()} 模板失败：${res?.message || res?.code || "未知错误"}。`,
          timestamp: Date.now()
        });
      }
    } finally {
      buttonEl.disabled = false;
      buttonEl.replaceChildren(...prevNodes);
    }
  }

  function storeDraftJsonInCache(
    fileName: string,
    jsonText: string,
    summaryText: string
  ): Promise<{ artifactId: string; byteLength: number }> {
    return new Promise((resolve, reject) => {
      let port: chrome.runtime.Port;
      try {
        port = chrome.runtime.connect({ name: "mat-agents-download" });
      } catch (err) {
        reject(err instanceof Error ? err : new Error("无法连接扩展后台缓存服务"));
        return;
      }
      const bytes = new TextEncoder().encode(jsonText);
      const frames = splitBytesToBase64Frames(bytes, UPLOAD_CONFIG.ipcFrameSizeBytes);
      const uploadId = createPrefixedId("drf");
      let settled = false;

      const done = (fn: () => void) => {
        if (settled) return;
        settled = true;
        try {
          port.disconnect();
        } catch {
          // ignore
        }
        fn();
      };

      port.onMessage.addListener((packet: Record<string, unknown>) => {
        const pType = String(packet?.type || "");
        if (pType === "STORE_ARTIFACT_READY" && packet.uploadId === uploadId) {
          try {
            for (const f of frames) {
              port.postMessage({
                type: "STORE_ARTIFACT_FRAME",
                uploadId,
                frameIndex: f.frameIndex,
                totalFrames: f.totalFrames,
                totalBytes: f.totalBytes,
                base64: f.base64
              });
            }
          } catch (err) {
            done(() => reject(err instanceof Error ? err : new Error("发送草稿缓存分帧失败")));
          }
          return;
        }
        if (pType === "STORE_ARTIFACT_DONE" && packet.uploadId === uploadId) {
          done(() =>
            resolve({
              artifactId: String(packet.artifactId || ""),
              byteLength: Number(packet.byteLength || bytes.byteLength)
            })
          );
          return;
        }
        if (pType === "STORE_ARTIFACT_ERROR") {
          done(() => reject(new Error(String(packet.message || "写入草稿缓存失败"))));
        }
      });

      port.onDisconnect.addListener(() => {
        if (!settled) {
          done(() => reject(new Error("写入本地缓存时后台连接中断")));
        }
      });

      try {
        port.postMessage({
          type: "STORE_ARTIFACT_START",
          uploadId,
          fileName,
          mimeType: "application/json; charset=utf-8",
          summaryText,
          totalBytes: bytes.byteLength
        });
      } catch (err) {
        done(() => reject(err instanceof Error ? err : new Error("启动草稿缓存写入失败")));
      }
    });
  }

  function fetchCachedArtifactText(artifactId: string): Promise<string> {
    return new Promise((resolve, reject) => {
      let port: chrome.runtime.Port;
      try {
        port = chrome.runtime.connect({ name: "mat-agents-download" });
      } catch (err) {
        reject(err instanceof Error ? err : new Error("无法连接扩展后台缓存服务"));
        return;
      }
      const assembler = new ChunkFrameAssembler();
      let assembledBytes: Uint8Array | null = null;
      let settled = false;

      const done = (fn: () => void) => {
        if (settled) return;
        settled = true;
        assembler.clear();
        try {
          port.disconnect();
        } catch {
          // ignore
        }
        fn();
      };

      port.onMessage.addListener((packet: Record<string, unknown>) => {
        const pType = String(packet?.type || "");
        if (pType === "ARTIFACT_FRAME") {
          try {
            const res = assembler.push(artifactId, {
              frameIndex: Number(packet.frameIndex),
              totalFrames: Number(packet.totalFrames),
              base64: String(packet.base64 || ""),
              totalBytes: typeof packet.totalBytes === "number" ? packet.totalBytes : undefined
            });
            if (res.done) assembledBytes = res.bytes;
          } catch (err) {
            done(() => reject(err instanceof Error ? err : new Error("草稿分帧组装失败")));
          }
          return;
        }
        if (pType === "ARTIFACT_DONE") {
          const out = assembledBytes ?? new Uint8Array(0);
          done(() => resolve(new TextDecoder("utf-8").decode(out)));
          return;
        }
        if (pType === "ARTIFACT_ERROR") {
          done(() => reject(new Error(String(packet.message || "本地草稿缓存已过期或被清理"))));
        }
      });

      port.onDisconnect.addListener(() => {
        if (!settled) {
          done(() => reject(new Error("读取草稿缓存时后台连接中断")));
        }
      });

      try {
        port.postMessage({ type: "FETCH_ARTIFACT", artifactId });
      } catch (err) {
        done(() => reject(err instanceof Error ? err : new Error("发起草稿缓存读取失败")));
      }
    });
  }

  async function resolveFullDraftJsonText(
    cardData: Record<string, unknown>
  ): Promise<{ ok: true; jsonText: string } | { ok: false; message: string }> {
    if (cardData.batchJsonTruncated === true) {
      return {
        ok: false,
        message: "该草稿因超出上限且缓存写入失败已被截断，为避免产生残缺 JSON 已禁止导出/上传，请拆分表格后重新转换。"
      };
    }
    const artifactId =
      typeof cardData.draftArtifactId === "string" ? cardData.draftArtifactId.trim() : "";
    const isPreviewOnly = cardData.batchJsonPreviewOnly === true;
    const inlineText = typeof cardData.batchJsonText === "string" ? cardData.batchJsonText : "";

    if (isPreviewOnly || !inlineText.trim()) {
      if (!artifactId) {
        return {
          ok: false,
          message: "当前会话仅保留了草稿预览片段（无完整本地缓存），请重新转换源文件后再导出或上传。"
        };
      }
      try {
        const fullText = await fetchCachedArtifactText(artifactId);
        if (!fullText.trim()) {
          return { ok: false, message: "本地缓存中的草稿内容为空，请重新转换源文件。" };
        }
        return { ok: true, jsonText: fullText };
      } catch (err) {
        return {
          ok: false,
          message: `${err instanceof Error ? err.message : "完整草稿缓存已过期"}，请重新转换源文件（绝不导出残缺预览）。`
        };
      }
    }

    // Legacy safety guard against cards saved by earlier builds that appended a truncation comment
    if (inlineText.includes("/* …超出预览上限，已截断… */")) {
      return {
        ok: false,
        message: "检测到旧版历史会话中保存的截断草稿，为避免导出/上传非法 JSON 已阻断，请重新转换源文件。"
      };
    }

    return { ok: true, jsonText: inlineText };
  }

  async function finalizeLocalFullDraftCard(
    card: AgentActionCard,
    fullSource: TransformSourcePayload
  ): Promise<{ card: AgentActionCard; trace: string }> {
    const d = { ...card.data };
    const rawTemplateJson = d.rawTemplateJson ?? null;
    delete d.rawTemplateJson;
    delete d.needsLocalFullBuild;

    const appliedMapping =
      d.appliedMapping && typeof d.appliedMapping === "object"
        ? (d.appliedMapping as Record<string, string>)
        : {};
    const templateId = String(d.templateId || "");
    const templateName = String(d.templateName || templateId || "模板");
    const datasetId = d.datasetId ? String(d.datasetId) : null;
    const effectiveRowLimit = fullSource.rowLimit ?? TRANSFORM_CONFIG.maxRows;
    const isRowTruncated = Boolean(
      fullSource.truncated ||
        fullSource.totalRows > fullSource.rows.length ||
        fullSource.totalRows > effectiveRowLimit
    );
    const skippedSheets = Array.isArray(fullSource.skippedSheetNames)
      ? fullSource.skippedSheetNames
      : [];

    const fullMap = mapTabularRowsToRecords(
      fullSource.headers,
      fullSource.rows,
      rawTemplateJson,
      appliedMapping
    );
    const fullVal = validateRecordsAgainstTemplate(
      fullMap.records.map((r) => r.flat),
      rawTemplateJson,
      { availableAttachments: fullSource.zipAttachmentPaths }
    );
    const built = buildBatchJsonEnvelope({
      datasetId: datasetId || "0",
      templateId,
      templateName,
      templateJson: rawTemplateJson,
      records: fullMap.records.map((r) => r.content)
    });

    const firstFlat = fullMap.records[0]?.flat || buildTemplateSkeleton(rawTemplateJson).flat;
    const firstContent =
      fullMap.records[0]?.content || flatBlocksToBatchContent(firstFlat, rawTemplateJson);

    const allIssues: ValidationIssue[] = schemaIssuesToValidationIssues(fullVal.issues);
    for (const mw of fullMap.warnings) {
      allIssues.push({ code: "COLUMN_MAPPING_AMBIGUOUS", severity: "warning", message: mw });
    }
    if (fullMap.unmappedHeaders.length > 0) {
      allIssues.push({
        code: "UNMAPPED_SOURCE_COLUMNS",
        severity: "warning",
        message: `有 ${fullMap.unmappedHeaders.length} 个源列未映射到模板字段（${fullMap.unmappedHeaders.slice(0, 6).join("、")}${fullMap.unmappedHeaders.length > 6 ? "…" : ""}）。`
      });
    }
    if (fullSource.byteTruncated) {
      allIssues.push({
        code: "TRANSFORM_FILE_BYTES_EXCEEDED",
        severity: "blocking",
        message: `源文件体积超过浏览器端单次全量解析上限（${Math.round(TRANSFORM_CONFIG.maxCsvReadBytes / (1024 * 1024))} MB），部分尾部数据未读入，已阻断直接上传。`
      });
    }
    if (isRowTruncated) {
      allIssues.push({
        code: "TRANSFORM_ROWS_EXCEEDED_LIMIT",
        severity: "blocking",
        message: `源表真实共 ${fullSource.totalRows.toLocaleString()} 行，超过单次安全转换上限（${effectiveRowLimit.toLocaleString()} 行）。为避免静默漏行，已阻断「转入分片上传」，请按 ≤ ${effectiveRowLimit.toLocaleString()} 行拆分后分批转换上传。`
      });
    }
    if (skippedSheets.length > 0) {
      const totalSheets = fullSource.sheetNames?.length || skippedSheets.length + 1;
      allIssues.push({
        code: "XLSX_MULTIPLE_SHEETS",
        severity: "warning",
        message: `工作簿共含 ${totalSheets} 个工作表，当前仅转换主表「${fullSource.sheetName || "Sheet1"}」，其余 ${skippedSheets.length} 个工作表（${skippedSheets.slice(0, 6).join("、")}${skippedSheets.length > 6 ? "…" : ""}）未包含在草稿中。`
      });
    }
    if (!datasetId) {
      allIssues.push({
        code: "MISSING_TARGET_DATASET",
        severity: "blocking",
        message: "尚未选定目标数据集，请先在原页选择数据集后再执行上传或写入暂存（仍可先导出 JSON 预览）。"
      });
    }

    let draftArtifactId: string | null = null;
    let batchJsonByteLength = new TextEncoder().encode(built.jsonText).byteLength;
    let batchJsonTruncated = false;
    let batchJsonPreviewOnly = false;
    let batchJsonText = built.jsonText;

    try {
      const stored = await storeDraftJsonInCache(
        built.suggestedFileName,
        built.jsonText,
        `全量合规 JSON 草稿（${fullMap.records.length.toLocaleString()} 条 · ${templateName}）`
      );
      draftArtifactId = stored.artifactId || null;
      batchJsonByteLength = stored.byteLength;
    } catch {
      draftArtifactId = null;
    }

    if (built.jsonText.length > TRANSFORM_CONFIG.maxInlineCardJsonChars) {
      batchJsonText = built.jsonText.slice(0, TRANSFORM_CONFIG.maxStoredPreviewChars);
      batchJsonPreviewOnly = true;
      if (!draftArtifactId) {
        batchJsonTruncated = true;
        allIssues.push({
          code: "DRAFT_CACHE_WRITE_FAILED",
          severity: "blocking",
          message: "全量草稿体积较大且写入本地 CacheStorage 失败，为避免导出残缺 JSON 已阻断操作，请拆分表格后重试。"
        });
      }
    }

    const blockingIssues = allIssues.filter((i) => i.severity === "blocking");
    const warningIssues = allIssues.filter((i) => i.severity === "warning");

    d.recordCount = fullMap.records.length;
    d.totalSourceRows = fullSource.totalRows;
    d.rowsTruncated = isRowTruncated;
    d.rowLimit = effectiveRowLimit;
    d.skippedSheetNames = skippedSheets.length > 0 ? skippedSheets : undefined;
    d.suggestedFileName = built.suggestedFileName;
    d.appliedMapping = fullMap.appliedMapping;
    d.unmappedHeaders = fullMap.unmappedHeaders;
    d.referencedAttachments = fullVal.referencedAttachments.slice(0, 50);
    d.missingAttachments = fullVal.missingAttachments.slice(0, 50);
    d.blockingIssues = blockingIssues;
    d.warningIssues = warningIssues;
    d.draftArtifactId = draftArtifactId;
    d.batchJsonByteLength = batchJsonByteLength;
    d.batchJsonPreviewOnly = batchJsonPreviewOnly;
    d.batchJsonTruncated = batchJsonTruncated;
    d.batchJsonText = batchJsonText;
    d.firstFlatDataTempJson = firstFlat;
    d.firstContent = firstContent;

    return {
      card: {
        ...card,
        title: `合规草稿预览（${fullMap.records.length.toLocaleString()} 条 · ${templateName}）`,
        data: d
      },
      trace: `[本地全量编译] 已完成 ${fullMap.records.length.toLocaleString()}/${fullSource.totalRows.toLocaleString()} 行映射与校验（${(batchJsonByteLength / 1024).toFixed(1)} KB，缓存=${draftArtifactId ? "已入 CacheStorage" : "仅内存"}，阻断=${blockingIssues.length}，警告=${warningIssues.length}）。`
    };
  }

  async function runTransformForLocalFile(
    fileIdLocal: string,
    overrideMeta?: { templateId?: string | null; datasetId?: string | null }
  ): Promise<void> {
    if (busy || transformInFlight) return;
    transformInFlight = true;
    try {
      const source = await localFileStore.extractTransformSource(fileIdLocal, TRANSFORM_CONFIG.maxRows);
      if (!source || source.rows.length === 0) {
        appendChatEntry({
          id: createPrefixedId("msg"),
          role: "assistant",
          agentName: "数据转换与在线填报 Agent",
          text: "未在该文件中读取到可转换的表格或 JSON 记录（旧版二进制 `.xls` 请先另存为 `.xlsx` 或 `.csv`）。",
          timestamp: Date.now()
        });
        return;
      }
      const useLocalFullBuild = source.rows.length > TRANSFORM_CONFIG.swInlineMaxRows;
      const sourceForSw: TransformSourcePayload = useLocalFullBuild
        ? {
            ...source,
            isSampleOnly: true,
            rows: source.rows.slice(0, TRANSFORM_CONFIG.sampleRowsForMapping)
          }
        : source;
      const rowDesc = source.truncated
        ? `真实共 ${source.totalRows.toLocaleString()} 行，已超单次上限 ${TRANSFORM_CONFIG.maxRows.toLocaleString()} 行`
        : `${source.totalRows.toLocaleString()} 行`;
      const prompt = `请对照官方模板转换「${source.fileName || "本地表格"}」（${rowDesc} × ${source.headers.length} 列）为合规 JSON 草稿并执行 apiType 1~10 校验。`;
      appendChatEntry({
        id: createPrefixedId("msg"),
        role: "user",
        text: prompt,
        timestamp: Date.now()
      });
      const candidateOverride: DatasetCandidate | null =
        selectedCandidate ||
        (overrideMeta?.templateId
          ? {
              datasetId: overrideMeta.datasetId || "",
              datasetName: overrideMeta.datasetId || "待选数据集",
              templateId: overrideMeta.templateId,
              templateName: null,
              catalogIds: [],
              catalogName: null,
              catalogPathNames: [],
              dataVisibility: null,
              dataCount: null,
              reviewStatus: null,
              deptName: null,
              writable: true,
              matchType: "exact-template-id",
              score: 50,
              reason: "模板转换上下文"
            }
          : null);
      runMultiAgentTurn({
        intent: "transform_data",
        prompt,
        candidate: candidateOverride,
        transformSource: sourceForSw,
        fullTransformSource: useLocalFullBuild ? source : null
      });
    } catch (err) {
      appendChatEntry({
        id: createPrefixedId("msg"),
        role: "assistant",
        agentName: "数据转换与在线填报 Agent",
        text: `解析待转换文件失败：${err instanceof Error ? err.message : "未知错误"}。`,
        timestamp: Date.now()
      });
    } finally {
      transformInFlight = false;
    }
  }

  async function handleRequestTransformFile(params: {
    fileIdLocal?: string | null;
    templateId?: string | null;
    datasetId?: string | null;
  }): Promise<void> {
    if (busy && commitActiveStreamBeforeAction) commitActiveStreamBeforeAction();
    if (busy) return;
    const fid = params.fileIdLocal || currentFileReport?.fileIdLocal || localFileStore.getActiveFile()?.id || null;
    if (fid && localFileStore.getFileById(fid)) {
      const f = localFileStore.getFileById(fid)!;
      if (/\.(?:xlsx|csv|json|zip)$/i.test(f.name)) {
        await runTransformForLocalFile(fid, params);
        return;
      }
    }
    pendingRelinkAction = (file: File) => {
      const newId = localFileStore.relinkFile(file);
      void runTransformForLocalFile(newId, params);
    };
    relinkFileInput.value = "";
    relinkFileInput.click();
  }

  async function handleExportDraftJson(
    cardData: Record<string, unknown>,
    statusEl?: HTMLElement,
    buttonEl?: HTMLButtonElement
  ): Promise<void> {
    const prevNodes = buttonEl ? [...buttonEl.childNodes].map((n) => n.cloneNode(true)) : null;
    if (buttonEl) {
      buttonEl.disabled = true;
      buttonEl.textContent = "读取中…";
    }
    try {
      const resolved = await resolveFullDraftJsonText(cardData);
      if (!resolved.ok) {
        if (statusEl) {
          showDraftStatus(statusEl, "err", resolved.message);
        } else {
          appendChatEntry({
            id: createPrefixedId("msg"),
            role: "assistant",
            agentName: "数据转换与在线填报 Agent",
            text: `导出 JSON 已阻断：${resolved.message}`,
            timestamp: Date.now()
          });
        }
        return;
      }
      const fileName = String(cardData.suggestedFileName || "draft.json");
      const blob = new Blob([resolved.jsonText], { type: "application/json; charset=utf-8" });
      triggerBrowserBlobDownload(blob, fileName);
      if (statusEl) {
        showDraftStatus(
          statusEl,
          "ok",
          `已导出完整草稿 ${fileName}（${(blob.size / 1024).toFixed(1)} KB）。`
        );
      }
    } finally {
      if (buttonEl && prevNodes) {
        buttonEl.disabled = Boolean(cardData.batchJsonTruncated);
        buttonEl.replaceChildren(...prevNodes);
      }
    }
  }

  async function handleExportDraftZip(
    cardData: Record<string, unknown>,
    buttonEl: HTMLButtonElement,
    statusEl?: HTMLElement
  ): Promise<void> {
    const prevNodes = [...buttonEl.childNodes].map((n) => n.cloneNode(true));
    buttonEl.disabled = true;
    buttonEl.textContent = "打包中…";
    try {
      const resolved = await resolveFullDraftJsonText(cardData);
      if (!resolved.ok) {
        if (statusEl) showDraftStatus(statusEl, "err", resolved.message);
        else {
          appendChatEntry({
            id: createPrefixedId("msg"),
            role: "assistant",
            agentName: "数据转换与在线填报 Agent",
            text: `打包 ZIP 已阻断：${resolved.message}`,
            timestamp: Date.now()
          });
        }
        return;
      }
      const zipFile = await localFileStore.buildDraftZipFile({
        sourceFileIdLocal: typeof cardData.sourceFileIdLocal === "string" ? cardData.sourceFileIdLocal : null,
        jsonFileName: String(cardData.suggestedFileName || "draft.json"),
        jsonText: resolved.jsonText
      });
      triggerBrowserBlobDownload(zipFile, zipFile.name);
      if (statusEl) {
        showDraftStatus(
          statusEl,
          "ok",
          `已打包导出 ${zipFile.name}（${(zipFile.size / 1024).toFixed(1)} KB）。`
        );
      }
    } catch (err) {
      const msg = `打包 ZIP 失败：${err instanceof Error ? err.message : "未知错误"}。`;
      if (statusEl) showDraftStatus(statusEl, "err", msg);
      else {
        appendChatEntry({
          id: createPrefixedId("msg"),
          role: "assistant",
          agentName: "数据转换与在线填报 Agent",
          text: msg,
          timestamp: Date.now()
        });
      }
    } finally {
      buttonEl.disabled = Boolean(cardData.batchJsonTruncated);
      buttonEl.replaceChildren(...prevNodes);
    }
  }

  async function handleStageDraftForUpload(
    cardData: Record<string, unknown>,
    buttonEl: HTMLButtonElement,
    statusEl?: HTMLElement
  ): Promise<void> {
    const prevNodes = [...buttonEl.childNodes].map((n) => n.cloneNode(true));
    buttonEl.disabled = true;
    buttonEl.textContent = "生成并预检…";
    try {
      const resolved = await resolveFullDraftJsonText(cardData);
      if (!resolved.ok) {
        if (statusEl) showDraftStatus(statusEl, "err", resolved.message);
        else {
          appendChatEntry({
            id: createPrefixedId("msg"),
            role: "assistant",
            agentName: "数据转换与在线填报 Agent",
            text: `转入分片上传已阻断：${resolved.message}`,
            timestamp: Date.now()
          });
        }
        return;
      }
      const jsonName = String(cardData.suggestedFileName || "draft.json");
      const jsonText = resolved.jsonText;
      const shouldZip = Boolean(cardData.hasZipAttachments);
      const generatedFile = shouldZip
        ? await localFileStore.buildDraftZipFile({
            sourceFileIdLocal: typeof cardData.sourceFileIdLocal === "string" ? cardData.sourceFileIdLocal : null,
            jsonFileName: jsonName,
            jsonText
          })
        : new File([jsonText], jsonName, { type: "application/json", lastModified: Date.now() });

      const report = await localFileStore.stageAndInspect(generatedFile);
      currentFileReport = report;
      pendingAttachmentForSend = false;
      const sample: "0" | "1" = cardData.sampleMode === "1" ? "1" : "0";
      selectedSampleMode = sample;
      const dsId = String(cardData.datasetId || selectedCandidate?.datasetId || "");
      const dsName = String(cardData.datasetName || selectedCandidate?.datasetName || dsId);
      const tplId = String(cardData.templateId || selectedCandidate?.templateId || "");
      const tplName = String(cardData.templateName || selectedCandidate?.templateName || tplId);

      appendChatEntry({
        id: createPrefixedId("msg"),
        role: "assistant",
        agentName: "数据转换与在线填报 Agent",
        text: `已将合规草稿打包并暂存为 \`${generatedFile.name}\`（${(generatedFile.size / 1024).toFixed(1)} KB）。核对下方最终上传确认卡片后点击 **「确认并开始上传」** 即可走官方 5 MiB 分片通道：`,
        cards: [
          {
            kind: "upload_confirm",
            title: "步骤 3：草稿分片上传确认",
            data: {
              datasetId: dsId,
              datasetName: dsName,
              templateId: tplId,
              templateName: tplName,
              sampleMode: sample,
              sampleLabel: sample === "1" ? "样例数据" : "内容数据",
              filename: generatedFile.name,
              sizeText:
                generatedFile.size >= 1024 * 1024
                  ? `${(generatedFile.size / (1024 * 1024)).toFixed(2)} MB`
                  : `${(generatedFile.size / 1024).toFixed(1)} KB`,
              totalChunks: report.totalChunks,
              recordCount: report.recordCount ?? Number(cardData.recordCount || 1),
              imageCount: report.imageCount,
              referencedAttachmentCount: report.referencedAttachmentCount,
              missingAttachmentCount: report.missingAttachments.length,
              blockingIssues: report.blockingIssues,
              warningIssues: report.warningIssues,
              canUpload: report.canUpload
            }
          }
        ],
        timestamp: Date.now()
      });
    } catch (err) {
      appendChatEntry({
        id: createPrefixedId("msg"),
        role: "assistant",
        agentName: "数据转换与在线填报 Agent",
        text: `转入分片上传失败：${err instanceof Error ? err.message : "未知错误"}。`,
        timestamp: Date.now()
      });
    } finally {
      buttonEl.disabled = false;
      buttonEl.replaceChildren(...prevNodes);
    }
  }

  async function handleSaveAutoTempDraft(
    cardData: Record<string, unknown>,
    statusEl: HTMLElement,
    buttonEl: HTMLButtonElement
  ): Promise<void> {
    const datasetId = String(cardData.datasetId || "").trim();
    const flat = cardData.firstFlatDataTempJson as Record<string, unknown> | undefined;
    if (!datasetId || !flat) {
      showDraftStatus(statusEl, "err", "缺少目标数据集 ID 或扁平 dataTempJson 内容。");
      return;
    }
    buttonEl.disabled = true;
    showDraftStatus(statusEl, "info", "正在写入官网自动暂存（POST /dynamics/dataTempStorage）…");
    try {
      const res = await sendBg<{ ok: boolean; message?: string; code?: string }>({
        type: "WRITE_AUTO_TEMP_STORAGE",
        datasetId,
        dataTempJson: flat
      });
      if (res?.ok) {
        showDraftStatus(
          statusEl,
          "ok",
          "已写入官网自动暂存！刷新当前页面后点击「继续填写」即可无损回填表单。",
          { label: "刷新页面回填", onClick: () => window.location.reload() }
        );
      } else {
        showDraftStatus(statusEl, "err", `自动暂存失败：${res?.message || res?.code || "未知错误"}`);
      }
    } catch (err) {
      showDraftStatus(statusEl, "err", `自动暂存异常：${err instanceof Error ? err.message : "后台未响应"}`);
    } finally {
      buttonEl.disabled = false;
    }
  }

  async function handleSaveManualFormDraft(
    cardData: Record<string, unknown>,
    sample: "0" | "1",
    statusEl: HTMLElement,
    buttonEl: HTMLButtonElement
  ): Promise<void> {
    const datasetId = String(cardData.datasetId || "").trim();
    const content = cardData.firstContent as Record<string, unknown> | undefined;
    if (!datasetId || !content) {
      showDraftStatus(statusEl, "err", "缺少目标数据集 ID 或表单 content 对象。");
      return;
    }
    buttonEl.disabled = true;
    showDraftStatus(statusEl, "info", `正在手动暂存（${sample === "1" ? "样例数据" : "内容数据"}）…`);
    try {
      const res = await sendBg<{ ok: boolean; recordId?: string | null; message?: string; code?: string }>({
        type: "SAVE_MANUAL_FORM_DRAFT",
        datasetId,
        content,
        sample
      });
      if (res?.ok) {
        showDraftStatus(
          statusEl,
          "ok",
          `手动暂存成功${res.recordId ? `（记录 ID: ${res.recordId}）` : ""}！`
        );
      } else {
        showDraftStatus(statusEl, "err", `手动暂存失败：${res?.message || res?.code || "未知错误"}`);
      }
    } catch (err) {
      showDraftStatus(statusEl, "err", `手动暂存异常：${err instanceof Error ? err.message : "后台未响应"}`);
    } finally {
      buttonEl.disabled = false;
    }
  }

  async function handleSubmitOnlineForm(
    cardData: Record<string, unknown>,
    sample: "0" | "1",
    statusEl: HTMLElement,
    buttonEl: HTMLButtonElement
  ): Promise<void> {
    const datasetId = String(cardData.datasetId || "").trim();
    const content = cardData.firstContent as Record<string, unknown> | undefined;
    if (!datasetId || !content) {
      showDraftStatus(statusEl, "err", "缺少目标数据集 ID 或表单 content 对象。");
      return;
    }
    const label = sample === "1" ? "样例数据" : "内容数据";
    const confirmed = await confirmDock.ask<boolean>({
      title: "确认直接提交在线表单记录？",
      badge: label,
      tone: "primary",
      details: [
        { label: "目标数据集", value: String(cardData.datasetName || datasetId) },
        { label: "数据归类", value: label },
        { label: "提交范围", value: "第 1 条记录" }
      ],
      options: [
        {
          value: true,
          label: "确认提交第 1 条记录",
          description: `写入「${String(cardData.datasetName || datasetId)}」（${label}）`,
          recommended: true,
          tone: "primary"
        },
        {
          value: false,
          label: "取消"
        }
      ],
      cancelValue: false
    });
    if (!confirmed) return;

    buttonEl.disabled = true;
    showDraftStatus(statusEl, "info", `正在提交单条记录至平台（${label}）…`);
    try {
      const res = await sendBg<{ ok: boolean; recordId?: string | null; message?: string; code?: string }>({
        type: "SUBMIT_ONLINE_FORM",
        datasetId,
        content,
        sample
      });
      if (res?.ok) {
        showDraftStatus(
          statusEl,
          "ok",
          `单条记录提交成功${res.recordId ? `（记录 ID: ${res.recordId}）` : ""}！`
        );
      } else {
        showDraftStatus(statusEl, "err", `提交失败：${res?.message || res?.code || "未知错误"}`);
      }
    } catch (err) {
      showDraftStatus(statusEl, "err", `提交在线表单异常：${err instanceof Error ? err.message : "后台未响应"}`);
    } finally {
      buttonEl.disabled = false;
    }
  }

  function handleUploadFormAttachment(
    _cardData: Record<string, unknown>,
    statusEl: HTMLElement,
    buttonEl: HTMLButtonElement
  ): void {
    pendingFormAttachmentAction = async (file: File) => {
      if (file.size > 32 * 1024 * 1024) {
        showDraftStatus(statusEl, "err", "单个表单附件超过 32 MB，请改用批量 ZIP 分片上传。");
        return;
      }
      buttonEl.disabled = true;
      showDraftStatus(statusEl, "info", `正在上传附件「${file.name}」至 /common/upload…`);
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const res = await sendBg<{
          ok: boolean;
          fileName?: string | null;
          url?: string | null;
          message?: string;
          code?: string;
        }>({
          type: "UPLOAD_FORM_ATTACHMENT",
          fileName: file.name,
          mimeType: file.type || "application/octet-stream",
          base64: uint8ArrayToBase64(bytes),
          targetType: "dataset"
        });
        if (res?.ok && (res.fileName || res.url)) {
          const refVal = res.fileName || res.url || file.name;
          showDraftStatus(statusEl, "ok", `附件已上传！服务端 fileName：${refVal}`, {
            label: "复制路径",
            onClick: () => {
              void copyTextToClipboard(refVal, shadow);
            }
          });
        } else {
          showDraftStatus(statusEl, "err", `附件上传失败：${res?.message || res?.code || "未知错误"}`);
        }
      } catch (err) {
        showDraftStatus(statusEl, "err", `附件上传异常：${err instanceof Error ? err.message : "后台未响应"}`);
      } finally {
        buttonEl.disabled = false;
      }
    };
    formAttachmentInput.value = "";
    formAttachmentInput.click();
  }

  function handleDownloadCachedArtifact(
    artifact: DownloadArtifactMeta,
    statusEl: HTMLElement,
    buttonEl: HTMLButtonElement
  ): void {
    const prevNodes = [...buttonEl.childNodes].map((n) => n.cloneNode(true));
    buttonEl.disabled = true;
    buttonEl.textContent = "准备中…";
    statusEl.hidden = true;

    let port: chrome.runtime.Port;
    try {
      port = chrome.runtime.connect({ name: "mat-agents-download" });
    } catch (err) {
      buttonEl.disabled = false;
      buttonEl.replaceChildren(...prevNodes);
      showDraftStatus(
        statusEl,
        "err",
        `无法连接扩展后台（${err instanceof Error ? err.message : "请刷新页面后重试"}）。`
      );
      return;
    }

    const assembler = new ChunkFrameAssembler();
    let expectedFileName = artifact.fileName;
    let expectedMime = artifact.mimeType || "application/zip";
    let settled = false;
    let assembledBytes: Uint8Array | null = null;

    const finish = () => {
      if (settled) return;
      settled = true;
      assembler.clear();
      buttonEl.disabled = false;
      buttonEl.replaceChildren(...prevNodes);
      try {
        port.disconnect();
      } catch {
        // ignore
      }
    };

    port.onMessage.addListener((packet: Record<string, unknown>) => {
      if (settled) return;
      const pType = String(packet?.type || "");

      if (pType === "ARTIFACT_META") {
        if (typeof packet.fileName === "string" && packet.fileName) expectedFileName = packet.fileName;
        if (typeof packet.mimeType === "string" && packet.mimeType) expectedMime = packet.mimeType;
        return;
      }

      if (pType === "ARTIFACT_FRAME") {
        try {
          const totalFrames = Number(packet.totalFrames || 1);
          const frameIndex = Number(packet.frameIndex || 0);
          if (totalFrames > 1) {
            const pct = Math.min(99, Math.round(((frameIndex + 1) / totalFrames) * 100));
            buttonEl.textContent = `读取 ${pct}%`;
          }
          const res = assembler.push(artifact.artifactId, {
            frameIndex,
            totalFrames,
            base64: String(packet.base64 || ""),
            totalBytes: typeof packet.totalBytes === "number" ? packet.totalBytes : undefined
          });
          if (res.done) {
            assembledBytes = res.bytes;
          }
        } catch (err) {
          showDraftStatus(
            statusEl,
            "err",
            `读取下载包分帧失败：${err instanceof Error ? err.message : "数据校验错误"}`
          );
          finish();
        }
        return;
      }

      if (pType === "ARTIFACT_DONE") {
        if (!assembledBytes) {
          showDraftStatus(statusEl, "err", "下载包传输不完整，请重试。");
          finish();
          return;
        }
        const safeCopy = new Uint8Array(assembledBytes.byteLength);
        safeCopy.set(assembledBytes);
        const blob = new Blob([safeCopy.buffer], { type: expectedMime });
        triggerBrowserBlobDownload(blob, expectedFileName);
        showDraftStatus(statusEl, "ok", `已开始保存 ${expectedFileName}（本地缓存支持重复下载）。`);
        finish();
        return;
      }

      if (pType === "ARTIFACT_ERROR") {
        showDraftStatus(statusEl, "err", String(packet.message || "下载包已过期，请回复我重新打包。"));
        finish();
      }
    });

    port.onDisconnect.addListener(() => {
      if (!settled) {
        showDraftStatus(statusEl, "err", "读取下载包时后台连接中断，请重试。");
        finish();
      }
    });

    try {
      port.postMessage({ type: "FETCH_ARTIFACT", artifactId: artifact.artifactId });
    } catch {
      showDraftStatus(statusEl, "err", "发送下载请求失败，请重试。");
      finish();
    }
  }

  formAttachmentInput.addEventListener("change", () => {
    const f = formAttachmentInput.files?.[0];
    const fn = pendingFormAttachmentAction;
    pendingFormAttachmentAction = null;
    if (f && fn) fn(f);
  });

  // Model Configuration Modal (Simplified Image 4)
  const modelForm = mountModelConfigForm(modalBody, {
    getSettings: async () => {
      const res = await sendBg<{
        settings: {
          providers: ProviderPublicView[];
          activeProviderId: string | null;
          streamSpeed?: StreamSpeedMode;
        };
      }>({
        type: "GET_SETTINGS"
      });
      if (res.settings?.streamSpeed) {
        streamSpeed = normalizeStreamSpeedMode(res.settings.streamSpeed);
      }
      return res.settings;
    },
    setStreamSpeed: async (mode) => {
      const res = await sendBg<{ ok: boolean; settings?: { streamSpeed?: StreamSpeedMode } }>({
        type: "UPDATE_DISPLAY_PREFS",
        streamSpeed: mode
      });
      if (res?.ok) {
        streamSpeed = normalizeStreamSpeedMode(res.settings?.streamSpeed ?? mode);
        activeStreamSpeedSetter?.(streamSpeed);
      }
      return { ok: Boolean(res?.ok), streamSpeed };
    },
    upsertProvider: async (payload) => {
      const res = await sendBg<{
        ok: boolean;
        code?: string;
        settings?: { providers: ProviderPublicView[]; activeProviderId: string | null };
      }>({ type: "UPSERT_PROVIDER", payload });
      if (res.settings) {
        providers = res.settings.providers;
        activeProviderId = res.settings.activeProviderId;
        capabilityCache.clear();
        updateHeaderStatus();
      }
      return { ok: res.ok, code: res.code };
    },
    deleteProvider: async (providerId) => {
      const res = await sendBg<{
        ok: boolean;
        settings?: { providers: ProviderPublicView[]; activeProviderId: string | null };
      }>({ type: "DELETE_PROVIDER", providerId });
      if (res.settings) {
        providers = res.settings.providers;
        activeProviderId = res.settings.activeProviderId;
        capabilityCache.clear();
        updateHeaderStatus();
      }
      return { ok: res.ok };
    },
    setActiveProvider: async (providerId) => {
      const res = await sendBg<{
        ok: boolean;
        settings?: { providers: ProviderPublicView[]; activeProviderId: string | null };
      }>({ type: "SET_ACTIVE_PROVIDER", providerId });
      if (res.settings) {
        providers = res.settings.providers;
        activeProviderId = res.settings.activeProviderId;
        updateHeaderStatus();
      }
      return { ok: Boolean(res?.ok) };
    },
    fetchModels: (params) => sendBg({ type: "FETCH_MODELS", ...params }),
    probeModels: (params) => sendBg({ type: "PROBE_MODELS", ...params }),
    resolveCapability: (params) => sendBg({ type: "RESOLVE_MODEL_CAPABILITY", ...params }),
    exportSanitizedSettings: () => sendBg({ type: "EXPORT_SANITIZED_SETTINGS" }),
    importSanitizedSettings: async (config) => {
      const res = await sendBg<{
        ok: boolean;
        importedCount?: number;
        updatedCount?: number;
        needsApiKeyNames?: string[];
        message?: string;
        settings?: {
          providers: ProviderPublicView[];
          activeProviderId: string | null;
          streamSpeed?: StreamSpeedMode;
        };
      }>({ type: "IMPORT_SANITIZED_SETTINGS", config });
      if (res.settings) {
        providers = res.settings.providers;
        activeProviderId = res.settings.activeProviderId;
        if (res.settings.streamSpeed) {
          streamSpeed = normalizeStreamSpeedMode(res.settings.streamSpeed);
          activeStreamSpeedSetter?.(streamSpeed);
        }
        capabilityCache.clear();
        updateHeaderStatus();
        syncWelcomeVisibility();
      }
      return res;
    },
    onSaved: () => {
      updateHeaderStatus();
      syncWelcomeVisibility();
    },
    onClose: () => {
      modalBackdrop.hidden = true;
    }
  });

  // Unified Antigravity-style Model + Cascading Thinking Depth Popover
  modelPickerBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    closeHistoryPanel();
    if (modelMenuOpen) {
      closePopovers();
      return;
    }
    renderModelPopover();
    modelMenuOpen = true;
    modelPopover.hidden = false;
    effortSubmenu.hidden = true;
    modelPickerBtn.setAttribute("aria-expanded", "true");
    positionModelPopover(false);
  });

  effortSubmenu.addEventListener("mouseenter", () => {
    clearSubmenuTimer();
  });
  effortSubmenu.addEventListener("mouseleave", () => {
    clearSubmenuTimer();
    submenuCloseTimer = setTimeout(() => {
      if (!effortSubmenu.matches(":hover") && !(submenuTarget && submenuTarget.rowEl.matches(":hover"))) {
        hideEffortSubmenu();
      }
    }, 180);
  });

  shadow.addEventListener("click", (e) => {
    const target = e.target as Node | null;
    if (modelMenuOpen) {
      if (
        !target ||
        (!modelPopover.contains(target) &&
          !effortSubmenu.contains(target) &&
          !modelPickerBtn.contains(target))
      ) {
        closePopovers();
      }
    }
    if (historyOpen) {
      if (!target || (!historyPanel.contains(target) && !historyBtn.contains(target))) {
        closeHistoryPanel();
      }
    }
  });

  document.addEventListener(
    "click",
    (e) => {
      const path = e.composedPath();
      if (modelMenuOpen) {
        if (
          !path.includes(modelPopover) &&
          !path.includes(effortSubmenu) &&
          !path.includes(modelPickerBtn)
        ) {
          closePopovers();
        }
      }
      if (historyOpen) {
        if (!path.includes(historyPanel) && !path.includes(historyBtn)) {
          closeHistoryPanel();
        }
      }
    },
    { signal: mountAbort.signal }
  );

  document.addEventListener(
    "keydown",
    (e) => {
      if (e.key === "Escape") {
        if (confirmDock.dismiss()) {
          return;
        }
        if (!imgLightbox.hidden) {
          closeImageLightbox();
          return;
        }
        if (renamingSessionId) return;
        if (modelMenuOpen) closePopovers();
        else if (historyOpen) closeHistoryPanel();
        else if (!modalBackdrop.hidden) modalBackdrop.hidden = true;
      }
    },
    { signal: mountAbort.signal }
  );

  // Welcome Hero Quick Action Cards & First-Run Onboarding Guide
  onboardingDismissBtn.addEventListener("click", () => {
    onboardingDismissed = true;
    onboardingCard.hidden = true;
    void sendBg({ type: "DISMISS_ONBOARDING" }).catch(() => {});
  });
  onboardingConfigBtn.addEventListener("click", () => {
    modalBackdrop.hidden = false;
    void modelForm.refresh();
  });
  async function handleQueryWritableDatasets(): Promise<void> {
    if (busy) return;
    const text = "请查询我当前登录账号下可上传的数据集列表及绑定模板。";
    const active = getActiveProviderView();
    const hasConfiguredLlm = Boolean(active && active.hasApiKey && (active.models || []).length > 0);
    appendChatEntry({ id: createPrefixedId("msg"), role: "user", text, timestamp: Date.now() });

    if (hasConfiguredLlm) {
      runMultiAgentTurn({ intent: "user_chat", prompt: text });
      return;
    }

    // Zero-LLM deterministic dataset catalog lookup (works with no API key configured)
    setBusy(true);
    try {
      const res = await sendBg<{
        ok: boolean;
        code?: string;
        auth?: AuthStatusResult;
        totalCount?: number;
        enrichedCount?: number;
        datasets?: Array<Record<string, unknown>>;
      }>({ type: "GET_WRITABLE_DATASETS_ENRICHED" });

      if (!res?.ok) {
        const msg =
          res?.code === "AUTH_REQUIRED"
            ? "未检测到平台登录态，请先登录材料数据库系统并刷新页面后再试。"
            : `查询可上传数据集失败（${res?.code || "UNKNOWN"}），请稍后重试。`;
        appendChatEntry({
          id: createPrefixedId("msg"),
          role: "assistant",
          agentName: "数据集查询（零模型模式）",
          text: msg,
          timestamp: Date.now()
        });
        return;
      }

      const list = Array.isArray(res.datasets) ? res.datasets : [];
      const total = typeof res.totalCount === "number" ? res.totalCount : list.length;
      const who =
        res.auth?.authorized && res.auth.user
          ? `${res.auth.user.nickName || res.auth.user.userName}${res.auth.user.deptName ? `（${res.auth.user.deptName}）` : ""}`
          : "当前账号";
      appendChatEntry({
        id: createPrefixedId("msg"),
        role: "assistant",
        agentName: "数据集查询（零模型模式）",
        text:
          list.length > 0
            ? `已免模型直查 **${who}** 的可上传数据集，共 **${total}** 个。你可以直接在下方下载官方 **Excel / JSON 模板**，或直接拖入数据文件完成预检、匹配与分片上传。`
            : `已免模型直查 **${who}**，当前账号下暂无可上传数据集。请先在平台新建数据集，或切换有写入权限的账号。`,
        cards: [
          {
            kind: "writable_datasets",
            title: "当前账号可上传数据集与官方模板",
            data: {
              totalCount: total,
              enrichedCount: res.enrichedCount ?? list.length,
              datasets: list
            }
          }
        ],
        timestamp: Date.now()
      });
    } finally {
      setBusy(false);
    }
  }

  onboardingDemoBtn.addEventListener("click", () => {
    void handleQueryWritableDatasets();
  });

  qaUploadBtn.addEventListener("click", () => fileInput.click());
  qaTransformBtn.addEventListener("click", () => {
    if (busy) return;
    const pageSnap = readPageStateSnapshot();
    if (selectedCandidate?.templateId || currentFileReport?.templateId || pageSnap.selectedDatasetName) {
      const text = "请加载当前目标数据集的官方模板下载卡与字段结构说明。";
      appendChatEntry({ id: createPrefixedId("msg"), role: "user", text, timestamp: Date.now() });
      runMultiAgentTurn({ intent: "template_tools", prompt: text });
    } else {
      chatInput.value = "帮我下载「」官方模板，或把下面记录整理成在线填报草稿：";
      autoResizeTextarea();
      syncSendButtonState();
      chatInput.focus();
      chatInput.setSelectionRange(5, 5);
    }
  });
  qaDatasetsBtn.addEventListener("click", () => {
    void handleQueryWritableDatasets();
  });
  qaTemplatesBtn.addEventListener("click", () => {
    chatInput.value = "帮我在公开模板库检索「」相关的数据模板结构";
    autoResizeTextarea();
    syncSendButtonState();
    chatInput.focus();
    chatInput.setSelectionRange(11, 11);
  });

  // Header & Window Events
  launcherBtn.addEventListener("click", () => {
    collapsed = false;
    applyLayout();
    void refreshAuthStatusIfNeeded();
    refreshPageSyncBar();
  });

  collapseBtn.addEventListener("click", () => {
    closePopovers();
    closeHistoryPanel();
    collapsed = true;
    applyLayout();
  });

  historyBtn.addEventListener("click", async (e) => {
    e.stopPropagation();
    closePopovers();
    if (historyOpen) {
      closeHistoryPanel();
      return;
    }
    historyOpen = true;
    historyPanel.hidden = false;
    historyBtn.classList.add("is-active");
    historyBtn.setAttribute("aria-expanded", "true");
    historySearch.value = "";
    renderHistoryList();
    historySearch.focus();
    const res = await sendBg<{
      ok: boolean;
      activeSessionId: string | null;
      sessions?: ChatSessionSummary[];
    }>({ type: "LIST_SESSIONS" }).catch(() => null);
    if (res?.ok && Array.isArray(res.sessions)) {
      sessionSummaries = res.sessions;
      if (historyOpen) renderHistoryList();
    }
  });

  historySearch.addEventListener("input", () => renderHistoryList());
  historyNewBtn.addEventListener("click", () => void startFreshSession());

  modeToggleBtn.addEventListener("click", () => {
    displayMode = displayMode === "split" ? "floating" : "split";
    applyLayout();
    void sendBg({ type: "UPDATE_DISPLAY_PREFS", displayMode }).catch(() => {});
  });

  themeToggleBtn.addEventListener("click", () => {
    themeMode = themeMode === "dark" ? "light" : "dark";
    applyTheme();
    void sendBg({ type: "UPDATE_DISPLAY_PREFS", theme: themeMode }).catch(() => {});
  });

  settingsBtn.addEventListener("click", () => {
    closePopovers();
    closeHistoryPanel();
    modalBackdrop.hidden = false;
    void modelForm.refresh();
  });

  modalCloseBtn.addEventListener("click", () => {
    modalBackdrop.hidden = true;
  });

  modalBackdrop.addEventListener("click", (e) => {
    if (e.target === modalBackdrop) modalBackdrop.hidden = true;
  });

  composerConfigPill.addEventListener("click", () => {
    modalBackdrop.hidden = false;
    void modelForm.refresh();
  });

  clearBtn.addEventListener("click", () => {
    void startFreshSession();
  });

  // Left-side '+' attach button (multi-select) + relink file picker + full-panel drag-and-drop overlay
  attachBtn.addEventListener("click", () => fileInput.click());
  fileInput.addEventListener("change", () => {
    const picked = fileInput.files ? Array.from(fileInput.files) : [];
    fileInput.value = "";
    if (picked.length > 0) void handleFilesSelected(picked);
  });
  relinkFileInput.addEventListener("change", () => {
    const file = relinkFileInput.files?.[0];
    relinkFileInput.value = "";
    const cb = pendingRelinkAction;
    const cancelCb = pendingRelinkCancel;
    pendingRelinkAction = null;
    pendingRelinkCancel = null;
    if (file && cb) {
      cb(file);
    } else if (cancelCb) {
      cancelCb();
    }
  });
  relinkFileInput.addEventListener("cancel", () => {
    relinkFileInput.value = "";
    const cancelCb = pendingRelinkCancel;
    pendingRelinkAction = null;
    pendingRelinkCancel = null;
    cancelCb?.();
  });

  let dragDepth = 0;
  shellEl.addEventListener("dragenter", (e) => {
    if (!e.dataTransfer?.types?.includes("Files")) return;
    e.preventDefault();
    dragDepth++;
    dropOverlay.hidden = false;
  });
  shellEl.addEventListener("dragover", (e) => {
    if (!e.dataTransfer?.types?.includes("Files")) return;
    e.preventDefault();
  });
  shellEl.addEventListener("dragleave", () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) dropOverlay.hidden = true;
  });
  shellEl.addEventListener("drop", (e) => {
    e.preventDefault();
    dragDepth = 0;
    dropOverlay.hidden = true;
    const dropped = e.dataTransfer?.files ? Array.from(e.dataTransfer.files) : [];
    if (dropped.length > 0) void handleFilesSelected(dropped);
  });

  // Split-screen resizer dragging (always cleans up on pointerup / pointercancel / lostpointercapture)
  splitResizer.addEventListener("pointerdown", (startEvent) => {
    if (displayMode !== "split") return;
    try {
      splitResizer.setPointerCapture(startEvent.pointerId);
    } catch {
      // ignore synthetic events without active pointer capture
    }
    let ended = false;
    const onMove = (ev: PointerEvent) => {
      const next = Math.max(360, Math.min(Math.floor(window.innerWidth * 0.65), window.innerWidth - ev.clientX));
      splitWidth = Math.round(next);
      applyLayout();
    };
    const onEnd = () => {
      if (ended) return;
      ended = true;
      splitResizer.removeEventListener("pointermove", onMove);
      splitResizer.removeEventListener("pointerup", onEnd);
      splitResizer.removeEventListener("pointercancel", onEnd);
      splitResizer.removeEventListener("lostpointercapture", onEnd);
      void sendBg({ type: "UPDATE_DISPLAY_PREFS", splitWidth }).catch(() => {});
    };
    splitResizer.addEventListener("pointermove", onMove);
    splitResizer.addEventListener("pointerup", onEnd);
    splitResizer.addEventListener("pointercancel", onEnd);
    splitResizer.addEventListener("lostpointercapture", onEnd);
  });

  // Floating window drag by header (always cleans up on pointerup / pointercancel / lostpointercapture)
  dragHeader.addEventListener("pointerdown", (startEvent) => {
    if (displayMode !== "floating") return;
    if ((startEvent.target as HTMLElement)?.closest("button")) return;
    const rect = host.getBoundingClientRect();
    const startX = startEvent.clientX;
    const startY = startEvent.clientY;
    const initRight = window.innerWidth - rect.right;
    const initBottom = window.innerHeight - rect.bottom;
    try {
      dragHeader.setPointerCapture(startEvent.pointerId);
    } catch {
      // ignore
    }

    let ended = false;
    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      const nextRight = Math.max(8, Math.min(window.innerWidth - rect.width - 8, initRight - dx));
      const nextBottom = Math.max(8, Math.min(window.innerHeight - rect.height - 8, initBottom - dy));
      host.style.setProperty("--float-right", `${Math.round(nextRight)}px`);
      host.style.setProperty("--float-bottom", `${Math.round(nextBottom)}px`);
    };
    const onEnd = () => {
      if (ended) return;
      ended = true;
      dragHeader.removeEventListener("pointermove", onMove);
      dragHeader.removeEventListener("pointerup", onEnd);
      dragHeader.removeEventListener("pointercancel", onEnd);
      dragHeader.removeEventListener("lostpointercapture", onEnd);
    };
    dragHeader.addEventListener("pointermove", onMove);
    dragHeader.addEventListener("pointerup", onEnd);
    dragHeader.addEventListener("pointercancel", onEnd);
    dragHeader.addEventListener("lostpointercapture", onEnd);
  });

  imgLightboxClose.addEventListener("click", closeImageLightbox);
  imgLightbox.addEventListener("click", (e) => {
    if (e.target === imgLightbox) closeImageLightbox();
  });

  // Ctrl+V clipboard image paste (supports screenshots from Windows Snipping Tool / WeChat / browser "Copy Image")
  const handlePasteEvent = (e: ClipboardEvent) => {
    if (collapsed || !modalBackdrop.hidden) return;
    const activeTarget = e.target as HTMLElement | null;
    if (activeTarget && (historyPanel.contains(activeTarget) || modalBackdrop.contains(activeTarget))) {
      return;
    }
    const cd = e.clipboardData;
    if (!cd) return;

    const extracted: Array<{ blob: Blob; name?: string }> = [];
    if (cd.items && cd.items.length > 0) {
      for (const item of Array.from(cd.items)) {
        if (item.kind === "file" && item.type.startsWith("image/")) {
          const f = item.getAsFile();
          if (f) extracted.push({ blob: f, name: f.name });
        }
      }
    }
    if (extracted.length === 0 && cd.files && cd.files.length > 0) {
      for (const f of Array.from(cd.files)) {
        if (f.type.startsWith("image/")) {
          extracted.push({ blob: f, name: f.name });
        }
      }
    }
    if (extracted.length === 0) return;

    const plainText = cd.getData("text/plain");
    if (!plainText || !plainText.trim()) {
      e.preventDefault();
    }
    void handleClipboardImagesPasted(extracted);
  };
  chatInput.addEventListener("paste", handlePasteEvent);
  shellEl.addEventListener("paste", (e) => {
    if (e.target === chatInput) return;
    handlePasteEvent(e);
  });

  // Chat composer (supports Stop while busy, attachment-only send, image-only send, or combined prompt)
  chatInput.addEventListener("input", () => {
    autoResizeTextarea();
    syncSendButtonState();
  });
  chatInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      if (!busy) chatForm.requestSubmit();
    }
  });
  sendBtn.addEventListener("click", () => {
    if (!busy) return;
    if (activePort) {
      try {
        activePort.postMessage({ type: "ABORT" });
      } catch {
        if (commitActiveStreamBeforeAction) {
          commitActiveStreamBeforeAction();
        } else {
          activePort = null;
          setBusy(false);
        }
      }
    } else if (finalizeActiveDrainNow) {
      finalizeActiveDrainNow();
    } else {
      setBusy(false);
    }
  });
  chatForm.addEventListener("submit", (e) => {
    e.preventDefault();
    if (busy || inspectingFile) return;
    closePopovers();
    confirmDock.dismissClarification("composer");
    const text = chatInput.value.trim();

    const imgsToSend = [...pendingImages];
    if (pendingAttachmentForSend && pendingAttachments.length > 1) {
      void triggerBatchAnalyzeFiles([...pendingAttachments], text, imgsToSend);
      return;
    }

    if (pendingAttachmentForSend && (pendingAttachments[0] || currentFileReport)) {
      const targetReport = pendingAttachments[0] || currentFileReport!;
      if (isExplicitDatasetDesignPrompt(text)) {
        pendingAttachmentForSend = false;
        pendingAttachments = [];
        pendingImages = [];
        chatInput.value = "";
        autoResizeTextarea();
        renderAttachmentChip();
        syncSendButtonState();
        appendChatEntry({
          id: createPrefixedId("msg"),
          role: "user",
          text,
          ...(imgsToSend.length > 0 ? { images: imgsToSend } : {}),
          timestamp: Date.now()
        });
        runMultiAgentTurn({
          intent: "design_dataset",
          prompt: text,
          images: imgsToSend,
          fileReport: targetReport,
          activeTemplateDraft,
          activeDatasetDraft
        });
        return;
      }
      if (isExplicitTemplateDesignPrompt(text)) {
        void handleDesignTemplateFromFile(targetReport, text, imgsToSend);
        return;
      }
      triggerAnalyzeFileTurn(targetReport, text, imgsToSend);
      return;
    }

    if (!text && imgsToSend.length === 0) return;
    pendingImages = [];
    chatInput.value = "";
    autoResizeTextarea();
    renderAttachmentChip();
    syncSendButtonState();
    const promptForModel =
      text ||
      (imgsToSend.length > 1
        ? `请分析我粘贴的这 ${imgsToSend.length} 张图片，并结合当前页面与上传流程给出解答或建议。`
        : "请分析我粘贴的这张图片，并结合当前页面与上传流程给出解答或建议。");
    appendChatEntry({
      id: createPrefixedId("msg"),
      role: "user",
      text: text || `（已粘贴 ${imgsToSend.length} 张图片）`,
      ...(imgsToSend.length > 0 ? { images: imgsToSend } : {}),
      timestamp: Date.now()
    });
    runMultiAgentTurn({
      intent: "user_chat",
      prompt: promptForModel,
      images: imgsToSend
    });
  });

  // Guard against accidentally closing/refreshing the tab during active local chunk transfer or queued batch
  window.addEventListener(
    "beforeunload",
    (e) => {
      if (!hasActiveLocalTransferOrBatch()) return;
      e.preventDefault();
      e.returnValue = "";
    },
    { signal: mountAbort.signal }
  );

  // Observe host page DOM changes (debounced 150ms) to keep sync status fresh without layout thrashing
  let syncRefreshTimer: ReturnType<typeof setTimeout> | null = null;
  const schedulePageSyncBarRefresh = () => {
    if (syncRefreshTimer !== null) return;
    syncRefreshTimer = setTimeout(() => {
      syncRefreshTimer = null;
      refreshPageSyncBar();
    }, 150);
  };
  // Also refresh header status & navigation card 「当前页」 badges on browser back/forward
  window.addEventListener("popstate", schedulePageSyncBarRefresh, { signal: mountAbort.signal });
  const syncObserver = new MutationObserver(schedulePageSyncBarRefresh);
  const appNode = document.getElementById("app");
  if (appNode) {
    syncObserver.observe(appNode, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });
  }
  // Element Plus teleports <el-dialog> overlays straight under document.body (outside #app)
  const observedOverlays = new WeakSet<Element>();
  const overlayAttrObserver = new MutationObserver(schedulePageSyncBarRefresh);
  const attachOverlayObserver = (node: Node) => {
    if (!(node instanceof HTMLElement) || node === host) return;
    if (node.classList.contains("el-overlay") && !observedOverlays.has(node)) {
      observedOverlays.add(node);
      overlayAttrObserver.observe(node, { attributes: true, attributeFilter: ["style", "class"] });
    }
  };
  for (const child of Array.from(document.body.children)) {
    attachOverlayObserver(child);
  }
  const bodyOverlayObserver = new MutationObserver((records) => {
    let relevant = false;
    for (const rec of records) {
      for (const added of Array.from(rec.addedNodes)) {
        if (added === host) continue;
        if (added instanceof HTMLElement && (added.classList.contains("el-overlay") || added.querySelector(".el-dialog"))) {
          attachOverlayObserver(added);
          relevant = true;
        }
      }
      for (const removed of Array.from(rec.removedNodes)) {
        if (removed === host) continue;
        if (removed instanceof HTMLElement && (removed.classList.contains("el-overlay") || removed.querySelector(".el-dialog"))) {
          relevant = true;
        }
      }
    }
    if (relevant) schedulePageSyncBarRefresh();
  });
  bodyOverlayObserver.observe(document.body, { childList: true });

  // Allow clicking the Chrome toolbar icon to toggle the assistant on platform pages
  const onRuntimeMessage = (msg: Record<string, unknown>) => {
    if (msg?.type === "TOGGLE_ASSISTANT") {
      collapsed = !collapsed;
      if (collapsed) {
        closePopovers();
        closeHistoryPanel();
      }
      applyLayout();
      if (!collapsed) {
        void refreshAuthStatusIfNeeded();
        refreshPageSyncBar();
      }
    }
  };
  chrome.runtime.onMessage.addListener(onRuntimeMessage);

  unmountActiveAssistant = () => {
    mountAbort.abort();
    syncObserver.disconnect();
    overlayAttrObserver.disconnect();
    bodyOverlayObserver.disconnect();
    if (syncRefreshTimer !== null) {
      clearTimeout(syncRefreshTimer);
      syncRefreshTimer = null;
    }
    if (draftPersistTimer !== null) {
      clearTimeout(draftPersistTimer);
      draftPersistTimer = null;
    }
    if (uploadLiveTimerId !== null) {
      clearInterval(uploadLiveTimerId);
      uploadLiveTimerId = null;
    }
    for (const timer of reconnectTimers.values()) {
      clearTimeout(timer);
    }
    reconnectTimers.clear();
    try {
      chrome.runtime.onMessage.removeListener(onRuntimeMessage);
    } catch {
      // ignore if extension context invalidated
    }
    abortActiveStream({ discardDrain: true });
    if (uploadPort) {
      try {
        uploadPort.disconnect();
      } catch {
        // ignore
      }
      uploadPort = null;
    }
    host.remove();
    document.documentElement.style.marginRight = "";
  };

  // Bootstrap state from Service Worker
  void (async () => {
    try {
      const boot = await sendBg<{
        ok: boolean;
        settings: {
          providers: ProviderPublicView[];
          activeProviderId: string | null;
          displayMode: "floating" | "split";
          theme?: "light" | "dark";
          streamSpeed?: StreamSpeedMode;
          onboardingDismissed?: boolean;
          splitWidth: number;
        };
        auth: AuthStatusResult;
        activeSessionId?: string | null;
        activeSession?: ChatSessionRecord | null;
        sessions?: ChatSessionSummary[];
        chatHistory: ChatMessageEntry[];
      }>({ type: "GET_BOOTSTRAP_STATE" });

      if (boot?.ok) {
        providers = boot.settings.providers || [];
        activeProviderId = boot.settings.activeProviderId;
        displayMode = boot.settings.displayMode || "floating";
        themeMode = boot.settings.theme === "dark" ? "dark" : "light";
        streamSpeed = normalizeStreamSpeedMode(boot.settings.streamSpeed);
        onboardingDismissed = Boolean(boot.settings.onboardingDismissed);
        splitWidth = boot.settings.splitWidth || 440;
        authState = boot.auth;
        sessionSummaries = Array.isArray(boot.sessions) ? boot.sessions : [];
        applyTheme();
        applyLayout();
        syncContextChipBar(true);
        updateHeaderStatus();

        if (boot.activeSession && Array.isArray(boot.activeSession.messages) && boot.activeSession.messages.length > 0) {
          loadSessionIntoUI(boot.activeSession);
        } else if (Array.isArray(boot.chatHistory) && boot.chatHistory.length > 0) {
          activeSessionId = boot.activeSessionId || createPrefixedId("sess");
          chatHistory = boot.chatHistory;
          syncWelcomeVisibility();
          for (const entry of chatHistory) {
            messagesEl.appendChild(renderMessageNode(entry));
          }
          scrollBottom(true);
        } else {
          syncWelcomeVisibility();
        }

        // Resume cross-reload template auto-fill / JSON解析 injection if triggered right before navigation
        const pendingTpl = consumePendingTemplateFlow();
        if (pendingTpl) {
          collapsed = false;
          applyLayout();
          void (async () => {
            if (pendingTpl.mode === "inject_only") {
              const res = await injectTemplateJsonIntoEditor(pendingTpl.ir, {
                onNonEmptyCanvas: promptNonEmptyCanvasChoice
              });
              if (res.ok && readTemplateEditorContext().isEditor) {
                activeTemplateDraft = pendingTpl.ir;
                emitEditorStepCard(pendingTpl.ir, "injected");
              } else {
                appendChatEntry({
                  id: createPrefixedId("msg"),
                  role: "assistant",
                  agentName: "模板设计与生成 Agent",
                  text: res.note,
                  timestamp: Date.now()
                });
              }
              refreshPageSyncBar();
            } else {
              await executeApplyTemplateDesign(pendingTpl.ir, {
                waitForRecoveryMs: 850,
                appendFallbackNoteOnFailure: true
              });
            }
          })();
        } else {
          refreshPageSyncBar();
          window.setTimeout(() => refreshPageSyncBar(), 450);
        }
      } else {
        statusDot.className = "dot warn";
        statusText.textContent = `后台返回异常（${String((boot as { code?: string })?.code || "UNKNOWN")}）`;
      }
    } catch (err) {
      console.error("[materials-agents-tool] bootstrap failed:", err);
      statusDot.className = "dot warn";
      const detail = err instanceof Error ? err.message : "无法连接到扩展 Service Worker";
      statusText.textContent = `初始化失败：${detail.slice(0, 48)}`;
    }
  })();
}

function syncMount(): void {
  if (isTargetPlatformRoute()) {
    mountAssistant();
  } else {
    if (unmountActiveAssistant) {
      const cleanup = unmountActiveAssistant;
      unmountActiveAssistant = null;
      cleanup();
    } else {
      document.getElementById(ROOT_ID)?.remove();
      document.documentElement.style.marginRight = "";
    }
  }
}

syncMount();
window.addEventListener("popstate", syncMount);
window.addEventListener("hashchange", syncMount);
const routeObserver = new MutationObserver(syncMount);
if (document.documentElement) {
  routeObserver.observe(document.documentElement, { childList: true });
}
