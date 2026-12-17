import {
  UPLOAD_PAGE_PATH,
  type DatasetCandidate,
  type DraftRecoveryKind,
  type PageStateSnapshot
} from "../shared/constants.js";
import { parsePlatformUrlContext } from "../shared/agent-control.js";
import { buildDraftRecoverySignature, parseUploadDraftDialogMeta } from "../shared/draft-recovery.js";
import { isSamePlatformLocation, validatePlatformNavUrl } from "../shared/platform-routes.js";
import {
  describeVisualRouteTitle,
  evaluateRouteDomReadiness,
  getDatasetVisibilityOptionLabel,
  getVisualRouteKind,
  normalizeVisualRoutePath,
  VISUAL_AFTER_FILL_DELAY_MS,
  VISUAL_FOCUS_PRE_DELAY_MS,
  VISUAL_NAV_ARRIVAL_SETTLE_MS,
  VISUAL_NAV_READY_TIMEOUT_MS,
  VISUAL_PRE_SUBMIT_DELAY_MS,
  VISUAL_STEP_DELAY_MS
} from "../shared/visual-automation.js";
import type { DatasetDesignDraftIR } from "../shared/dataset-builder.js";
import type { VisualActionAccent, VisualTaskHandle } from "./page-visualizer.js";
import {
  formatSimulationOutcomeSummary,
  generateMockValueForField,
  parseSimulationStatsHeader,
  SIMULATION_ADD_ROW_DELAY_MS,
  SIMULATION_DEFAULT_ROWS,
  SIMULATION_FIELD_HOLD_MS,
  type MockFieldInputKind
} from "../shared/mock-data-generator.js";
import {
  applyCanvasSurgicalPatchToIr,
  buildFallbackIrFromLiveCanvas,
  countFieldTreeNodes,
  describeCanvasOperation,
  getCanvasOpAccent,
  hasUnsupportedNativeDragProps,
  reconcileIrWithLiveCanvas,
  resolveInsertionIndex,
  resolveTargetWidgetDetailed,
  resolveTargetWidgetFromSnapshot,
  TYPE_CODE_TO_WIDGET_KEY,
  type CanvasEditOpExecutionResult,
  type CanvasEditOperation,
  type CanvasWidgetPropsPatch,
  type LiveEditorCanvasSnapshot,
  type LiveEditorSectionInfo,
  type LiveEditorWidgetNode
} from "../shared/canvas-ops.js";
import {
  buildTemplateTagMatchTargets,
  compileTemplateDesignIR,
  decompilePlatformTemplateToIR,
  mergeBackendTemplateEnvelopes,
  stripTemplateTagSuffix,
  TEMPLATE_WIDGET_LABELS,
  type TemplateDesignDraftIR,
  type TemplateDesignFieldIR,
  type TemplateWidgetType
} from "../shared/template-builder.js";

const REOPEN_AFTER_NAV_KEY = "matAgents.reopenAfterNav.v1";
const REOPEN_TTL_MS = 15_000;

/**
 * Persists a short-lived same-tab flag so that when a same-window navigation must fall back
 * to a full page reload (`location.assign`), the assistant automatically re-expands on arrival.
 */
export function markAssistantReopenAfterNav(): void {
  try {
    window.sessionStorage.setItem(REOPEN_AFTER_NAV_KEY, String(Date.now()));
  } catch {
    // Ignore storage-disabled contexts
  }
}

export function consumeAssistantReopenAfterNav(): boolean {
  try {
    const raw = window.sessionStorage.getItem(REOPEN_AFTER_NAV_KEY);
    if (!raw) return false;
    window.sessionStorage.removeItem(REOPEN_AFTER_NAV_KEY);
    const ts = Number(raw);
    return Number.isFinite(ts) && Date.now() - ts >= 0 && Date.now() - ts <= REOPEN_TTL_MS;
  } catch {
    return false;
  }
}

export interface PlatformNavigateResult {
  ok: boolean;
  mode: "spa" | "reload" | "new_tab" | "already_here" | "cancelled" | "blocked";
  url: string;
  redirectedToLogin?: boolean;
  /** True when `waitForReady` verified the target route's unique DOM has mounted and painted. */
  domReady?: boolean;
  /** True when the user clicked the HUD "停止操作" button while waiting for the route to render. */
  aborted?: boolean;
  /** True when `waitForReady` exceeded `readyTimeoutMs` before target DOM became visible. */
  timedOut?: boolean;
  note: string;
}

export interface RouteReadyResult {
  ready: boolean;
  aborted?: boolean;
  redirected?: boolean;
  timedOut?: boolean;
  note: string;
}

interface ViewRootSnapshot {
  routePath: string;
  layoutChild: Element | null;
  fallbackChild: Element | null;
  innerViewChild: Element | null;
}

function captureCurrentViewSnapshot(): ViewRootSnapshot {
  const qs = typeof document?.querySelector === "function" ? document.querySelector.bind(document) : () => null;
  const center = qs(".layoutCenterSection");
  return {
    routePath: normalizeVisualRoutePath(window.location.pathname),
    layoutChild: center?.firstElementChild || null,
    fallbackChild: qs(".editor_center_form_drag") || qs(".create-data-set") || qs(".tips-all") || null,
    innerViewChild:
      (center
        ? center.querySelector(
            ".editor_center_form_drag, .tips-all, .editor_center_center_content, .create-data-set, .el-table, .el-form"
          )
        : null) || null
  };
}

function isPreviousViewDetached(prev: ViewRootSnapshot | null | undefined, targetRoutePath: string): boolean {
  if (!prev) return true;
  const targetNorm = normalizeVisualRoutePath(targetRoutePath);
  if (prev.routePath && prev.routePath === targetNorm) return true;
  if (prev.layoutChild) {
    const center = document.querySelector(".layoutCenterSection");
    if (!prev.layoutChild.isConnected || center?.firstElementChild !== prev.layoutChild) {
      return true;
    }
  }
  // Nested sibling routes often share `.layoutCenterSection.firstElementChild` (e.g. personal-center
  // or template wizard steps): check inner view unmount and distinct target DOM fingerprint!
  if (prev.fallbackChild && !prev.fallbackChild.isConnected) {
    return true;
  }
  if (prev.innerViewChild && !prev.innerViewChild.isConnected) {
    return true;
  }
  const prevKind = getVisualRouteKind(prev.routePath);
  const targetKind = getVisualRouteKind(targetNorm);
  if (prevKind !== targetKind && targetKind !== "other") {
    const targetMounted = hasUniqueTargetDomFingerprint(targetRoutePath);
    if (targetMounted && (prevKind === "other" || !hasUniqueTargetDomFingerprint(prev.routePath))) {
      return true;
    }
  }
  if (!prev.layoutChild && !prev.fallbackChild && !prev.innerViewChild) {
    return true;
  }
  return false;
}

function isNProgressRunning(): boolean {
  const el = document.getElementById("nprogress");
  if (!el) return false;
  const style = window.getComputedStyle(el);
  return style.display !== "none" && style.visibility !== "hidden" && Number(style.opacity || "1") > 0.05;
}

function hasBlockingLoadingMask(): boolean {
  const masks = Array.from(document.querySelectorAll<HTMLElement>(".el-loading-mask"));
  return masks.some((m) => {
    if (!isElementVisible(m)) return false;
    const rect = m.getBoundingClientRect();
    return rect.width >= 160 && rect.height >= 100;
  });
}

function abortableSleepMs(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false);
  if (ms <= 0) return Promise.resolve(true);
  return new Promise<boolean>((resolve) => {
    const timer = window.setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve(true);
    }, ms);
    const onAbort = () => {
      window.clearTimeout(timer);
      resolve(false);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function waitForAnimationFrames(count: number, signal?: AbortSignal): Promise<boolean> {
  for (let i = 0; i < count; i++) {
    if (signal?.aborted) return false;
    const isHidden = typeof document !== "undefined" && Boolean(document.hidden);
    if (isHidden || typeof window.requestAnimationFrame !== "function") {
      if (!(await abortableSleepMs(16, signal))) return false;
      continue;
    }
    const ok = await new Promise<boolean>((resolve) => {
      let settled = false;
      let rafId: number | null = null;
      const done = (val: boolean) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(fallbackTimer);
        if (rafId !== null && typeof window.cancelAnimationFrame === "function") {
          window.cancelAnimationFrame(rafId);
        }
        signal?.removeEventListener("abort", onAbort);
        resolve(val);
      };
      const onAbort = () => done(false);
      // Fallback timer prevents hanging forever if tab is throttled/backgrounded mid-frame
      const fallbackTimer = window.setTimeout(() => done(!signal?.aborted), 120);
      signal?.addEventListener("abort", onAbort, { once: true });
      rafId = window.requestAnimationFrame(() => done(!signal?.aborted));
    });
    if (!ok) return false;
  }
  return !signal?.aborted;
}

/**
 * Verifies unambiguous, page-specific visible DOM markers so an in-flight SPA route
 * transition NEVER false-matches identically labeled search filters on the previous page
 * (e.g., 「模板名称」 on 我的模板, 「数据集名称」 on 我的数据集, or 「科学分类」 on 创建数据集).
 */
export function hasUniqueTargetDomFingerprint(routePathOrUrl: string): boolean {
  const kind = getVisualRouteKind(routePathOrUrl);
  switch (kind) {
    case "template_step1": {
      if (detectVisibleDraftRecoveryDialog()?.kind === "template_autosave") return true;
      const hasName = isElementVisible(findFormItemByLabel("模板名称"));
      const hasDescOrType =
        isElementVisible(findFormItemByLabel("模板说明")) ||
        isElementVisible(findFormItemByLabel("选择创建模板类型"));
      return hasName && hasDescOrType;
    }
    case "template_editor": {
      const parseBtn = findButtonInContainer(document, "JSON解析");
      const hasCanvas = Boolean(
        document.querySelector(
          '.editor_center_form_drag, [data-section-id="object"], [data-section-id="templatePart"]'
        )
      );
      return Boolean(parseBtn && isElementVisible(parseBtn) && hasCanvas);
    }
    case "template_rule": {
      const node = document.querySelector<HTMLElement>(".tips-all, .editor_center_center_content");
      return Boolean(node && isElementVisible(node));
    }
    case "dataset_create": {
      const hasName = isElementVisible(findFormItemByLabel("数据集名称"));
      const hasSummary = isElementVisible(findFormItemByLabel("数据集摘要"));
      const titleEl = document.querySelector<HTMLElement>(".create-data-set-title");
      const hasTitleOrTpl =
        Boolean(titleEl && isElementVisible(titleEl)) ||
        isElementVisible(findFormItemByLabel("选择模板"));
      return hasName && hasSummary && hasTitleOrTpl;
    }
    case "upload_data": {
      const hasDatasetSelect = isElementVisible(findFormItemByLabel("选择数据集"));
      const hasUploadMode = isElementVisible(findFormItemByLabel("上传方式"));
      return hasDatasetSelect && hasUploadMode;
    }
    case "my_templates":
    case "my_fragments":
    case "my_datasets":
    case "other": {
      const center = document.querySelector<HTMLElement>(".layoutCenterSection");
      const hostEl = (center?.firstElementChild as HTMLElement | null) || center || document.getElementById("app");
      if (!hostEl || !isElementVisible(hostEl)) return false;
      const rect = hostEl.getBoundingClientRect();
      return rect.height >= 60;
    }
  }
}

/**
 * Strictly waits until a target SPA route has genuinely replaced the previous view,
 * rendered its unique page-specific DOM without blocking loading masks, painted 2 frames,
 * and settled for visual arrival clarity (respecting AbortSignal and timeout).
 */
export async function waitForPlatformRouteReady(
  targetRoutePath: string,
  options?: {
    prevView?: ViewRootSnapshot | null;
    visual?: VisualTaskHandle;
    timeoutMs?: number;
    settleMs?: number;
    arrivalHudLabel?: string;
  }
): Promise<RouteReadyResult> {
  const vis = options?.visual;
  const signal = vis?.signal;
  const timeoutMs = options?.timeoutMs ?? VISUAL_NAV_READY_TIMEOUT_MS;
  const settleMs = options?.settleMs ?? VISUAL_NAV_ARRIVAL_SETTLE_MS;
  const routeTitle = describeVisualRouteTitle(targetRoutePath);

  vis?.clearSpotlight();
  const deadline = Date.now() + Math.max(0, timeoutMs);

  while (Date.now() <= deadline) {
    if (signal?.aborted) {
      return { ready: false, aborted: true, note: "已手动停止页面自动操作。" };
    }

    const evalRes = evaluateRouteDomReadiness({
      expectedRoutePath: targetRoutePath,
      currentPathname: window.location.pathname,
      currentSearch: window.location.search,
      oldViewDetached: isPreviousViewDetached(options?.prevView, targetRoutePath),
      hasUniqueDomFingerprint: hasUniqueTargetDomFingerprint(targetRoutePath),
      hasActiveNProgress: isNProgressRunning(),
      hasBlockingLoadingMask: hasBlockingLoadingMask()
    });

    if (evalRes.status === "redirected") {
      return { ready: false, redirected: true, note: evalRes.reason };
    }

    if (evalRes.status === "ready") {
      const painted = await waitForAnimationFrames(2, signal);
      if (!painted) {
        return { ready: false, aborted: true, note: "已手动停止页面自动操作。" };
      }
      if (!hasUniqueTargetDomFingerprint(targetRoutePath)) {
        if (!(await abortableSleepMs(90, signal))) {
          return { ready: false, aborted: true, note: "已手动停止页面自动操作。" };
        }
        continue;
      }
      if (settleMs > 0) {
        if (vis) {
          vis.step(options?.arrivalHudLabel || `已进入「${routeTitle}」页面，准备自动填充…`);
        }
        if (!(await abortableSleepMs(settleMs, signal))) {
          return { ready: false, aborted: true, note: "已手动停止页面自动操作。" };
        }
      }
      return { ready: true, note: `「${routeTitle}」页面已渲染就绪。` };
    }

    if (!(await abortableSleepMs(90, signal))) {
      return { ready: false, aborted: true, note: "已手动停止页面自动操作。" };
    }
  }

  return {
    ready: false,
    timedOut: true,
    note: `等待「${routeTitle}」页面渲染超时（${Math.max(1, Math.round(timeoutMs / 1000))} 秒），已跳过页面展示。`
  };
}

/**
 * Navigates safely within `http://171.221.175.91:50003/database-code/*`:
 * 1. Strictly validates same-origin `/database-code/*` via `validatePlatformNavUrl`.
 * 2. When same-tab (`!openInNewTab`), attempts lossless Vue Router 4 SPA navigation first
 *    (`history.pushState(null, "", fullPath)` + `PopStateEvent("popstate", { state: null })`)
 *    and verifies that Vue Router 4 intercepted it (normalizing `history.state.current`,
 *    running a `beforeEach` redirect, mutating `#app`, or updating `document.title`).
 * 3. When `waitForReady` is true, blocks until the previous view unmounts, target route's
 *    unique DOM fingerprint renders without loading masks, 2 paint frames complete, and
 *    the arrival settle delay elapses.
 * 4. Only if SPA routing did NOT handle the event, restores the previous URL, consults
 *    `onBeforeFullReload` (so active uploads / pending local files are protected), writes
 *    the one-shot `sessionStorage` reopen marker, and falls back to `location.assign`.
 */
export async function navigateInPlatform(
  rawUrl: string,
  options?: {
    openInNewTab?: boolean;
    /** When true, never fall back to full page reload (protects in-memory local File handles). */
    spaOnly?: boolean;
    /** When true, wait until the target route's unique DOM has genuinely mounted & painted. */
    waitForReady?: boolean;
    /** Optional visual handle for HUD progress & AbortSignal cancellation during navigation. */
    visual?: VisualTaskHandle;
    /** Max ms to wait for lazy route DOM mount (defaults to 6000ms). */
    readyTimeoutMs?: number;
    /** Visual settle pause after target DOM paints (defaults to 400ms). */
    arrivalSettleMs?: number;
    onBeforeFullReload?: () => "reload" | "new_tab" | "cancel" | Promise<"reload" | "new_tab" | "cancel">;
  }
): Promise<PlatformNavigateResult> {
  const checked = validatePlatformNavUrl(rawUrl);
  if (!checked.ok) {
    return {
      ok: false,
      mode: "blocked",
      url: "",
      domReady: false,
      note: "已拦截非平台同源链接（仅支持当前材料平台 /database-code/* 页面跳转）。"
    };
  }

  if (options?.openInNewTab) {
    window.open(checked.url, "_blank", "noopener,noreferrer");
    return {
      ok: true,
      mode: "new_tab",
      url: checked.url,
      note: "已在新标签页打开目标页面。"
    };
  }

  if (isSamePlatformLocation(window.location.href, checked.url)) {
    if (options?.waitForReady) {
      const readyRes = await waitForPlatformRouteReady(checked.routePath, {
        prevView: null,
        visual: options.visual,
        timeoutMs: options.readyTimeoutMs ?? VISUAL_NAV_READY_TIMEOUT_MS,
        settleMs: 0
      });
      if (readyRes.aborted) {
        return {
          ok: false,
          mode: "cancelled",
          url: checked.url,
          domReady: false,
          aborted: true,
          note: readyRes.note
        };
      }
      return {
        ok: true,
        mode: "already_here",
        url: checked.url,
        domReady: readyRes.ready,
        timedOut: readyRes.timedOut,
        note: readyRes.ready ? "当前已在该页面。" : readyRes.note
      };
    }
    return {
      ok: true,
      mode: "already_here",
      url: checked.url,
      domReady: true,
      note: "当前已在该页面。"
    };
  }

  const prevFullPath = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  const prevState = window.history.state;
  const prevTitle = document.title;
  const prevView = captureCurrentViewSnapshot();

  if (options?.waitForReady && options.visual) {
    options.visual.clearSpotlight();
    options.visual.step(`正在跳转并等待「${describeVisualRouteTitle(checked.routePath)}」页面加载完成…`);
  }

  let appMutated = false;
  const appEl = document.getElementById("app");
  let obs: MutationObserver | null = null;
  if (appEl && typeof MutationObserver !== "undefined") {
    obs = new MutationObserver(() => {
      appMutated = true;
    });
    obs.observe(appEl, { childList: true, subtree: true });
  }

  let spaHandled = false;
  try {
    // Passing `state: null` makes Vue Router 4's `createWebHistory` popstate listener
    // synchronously normalize `history.state` via `replaceState({ back, current, ... })`.
    window.history.pushState(null, "", checked.fullPath);
    window.dispatchEvent(new PopStateEvent("popstate", { state: null }));

    const isRouterStateNormalized = () => {
      const st = window.history.state;
      return Boolean(st && typeof st === "object" && "current" in (st as Record<string, unknown>));
    };

    if (isRouterStateNormalized()) {
      spaHandled = true;
    } else {
      await sleep(180);
      const nowPath = `${window.location.pathname}${window.location.search}`;
      spaHandled =
        isRouterStateNormalized() ||
        nowPath !== checked.fullPath ||
        appMutated ||
        document.title !== prevTitle;
    }
  } catch {
    spaHandled = false;
  } finally {
    obs?.disconnect();
  }

  if (spaHandled) {
    // Give async beforeEach auth guard a brief tick to report login redirect if triggered
    await sleep(60);
    const curPath = window.location.pathname;
    const curSearch = window.location.search;
    const redirectedToLogin =
      curPath.endsWith("/home") && curSearch.includes("redirect=") && !checked.routePath.endsWith("/home");
    if (redirectedToLogin) {
      return {
        ok: true,
        mode: "spa",
        url: window.location.href,
        redirectedToLogin: true,
        domReady: false,
        note: "该页面需先登录，平台已跳转至首页登录引导。"
      };
    }

    if (options?.waitForReady) {
      const readyRes = await waitForPlatformRouteReady(checked.routePath, {
        prevView,
        visual: options.visual,
        timeoutMs: options.readyTimeoutMs ?? VISUAL_NAV_READY_TIMEOUT_MS,
        settleMs: options.arrivalSettleMs ?? VISUAL_NAV_ARRIVAL_SETTLE_MS
      });
      if (readyRes.aborted) {
        return {
          ok: false,
          mode: "cancelled",
          url: window.location.href,
          domReady: false,
          aborted: true,
          note: readyRes.note
        };
      }
      if (readyRes.redirected) {
        const nowLogin =
          window.location.pathname.endsWith("/home") && window.location.search.includes("redirect=");
        return {
          ok: true,
          mode: "spa",
          url: window.location.href,
          redirectedToLogin: nowLogin,
          domReady: false,
          note: readyRes.note
        };
      }
      return {
        ok: true,
        mode: "spa",
        url: window.location.href,
        redirectedToLogin: false,
        domReady: readyRes.ready,
        timedOut: readyRes.timedOut,
        note: readyRes.ready ? "已无刷新切换并完成页面渲染。" : readyRes.note
      };
    }

    return {
      ok: true,
      mode: "spa",
      url: window.location.href,
      redirectedToLogin: false,
      domReady: true,
      note: "已无刷新切换至目标页面。"
    };
  }

  // SPA did not pick up the synthetic popstate — revert URL before deciding on full reload
  try {
    window.history.replaceState(prevState, "", prevFullPath);
  } catch {
    // Ignore history restore errors
  }

  if (options?.spaOnly) {
    return {
      ok: false,
      mode: "cancelled",
      url: checked.url,
      domReady: false,
      note: "当前页面无法无刷新路由切换，已取消跳转以保护本地文件与任务状态。"
    };
  }

  const decision = options?.onBeforeFullReload ? await options.onBeforeFullReload() : "reload";
  if (decision === "cancel") {
    return {
      ok: false,
      mode: "cancelled",
      url: checked.url,
      note: "已取消整页跳转，当前上传与待发送文件已保留。"
    };
  }
  if (decision === "new_tab") {
    window.open(checked.url, "_blank", "noopener,noreferrer");
    return {
      ok: true,
      mode: "new_tab",
      url: checked.url,
      note: "已改为在新标签页打开，当前页面任务不受影响。"
    };
  }

  markAssistantReopenAfterNav();
  window.location.assign(checked.url);
  return {
    ok: true,
    mode: "reload",
    url: checked.url,
    note: "正在当前窗口跳转，到达后将自动恢复助手展开状态…"
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function normalizeText(text: string | null | undefined): string {
  return String(text || "").replace(/\s+/g, " ").trim();
}

function isElementVisible(el: Element | null): el is HTMLElement {
  if (!el || !(el instanceof HTMLElement) || !el.isConnected) return false;
  let cur: HTMLElement | null = el;
  while (cur && cur !== document.documentElement) {
    if (cur.hasAttribute("hidden")) return false;
    const style = window.getComputedStyle(cur);
    if (style.display === "none" || style.visibility === "hidden") {
      return false;
    }
    const isEnteringOverlay = Boolean(
      cur.classList?.contains("el-overlay") && !cur.classList?.contains("v-leave-active")
    );
    if (!isEnteringOverlay && style.opacity !== "" && Number(style.opacity) === 0) {
      return false;
    }
    cur = cur.parentElement;
  }
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function findFormItemByLabel(keyword: string, visibleOnly = true): HTMLElement | null {
  const items = document.querySelectorAll<HTMLElement>(".el-form-item");
  let hiddenFallback: HTMLElement | null = null;
  for (const item of items) {
    const label = item.querySelector(".el-form-item__label, label");
    if (label && normalizeText(label.textContent).includes(keyword)) {
      if (isElementVisible(item)) return item;
      if (!visibleOnly && !hiddenFallback) hiddenFallback = item;
    }
  }
  return visibleOnly ? null : hiddenFallback;
}

function findButtonInContainer(
  container: ParentNode | null,
  text: string,
  visibleOnly = true
): HTMLButtonElement | null {
  if (!container) return null;
  const buttons = container.querySelectorAll<HTMLButtonElement>("button");
  let hiddenFallback: HTMLButtonElement | null = null;
  for (const btn of buttons) {
    if (normalizeText(btn.textContent) === text) {
      if (isElementVisible(btn)) return btn;
      if (!visibleOnly && !hiddenFallback) hiddenFallback = btn;
    }
  }
  return visibleOnly ? null : hiddenFallback;
}

function readElSelectDisplayedText(formItem: HTMLElement | null): string {
  if (!formItem) return "";
  const selectedSpan = formItem.querySelector<HTMLElement>(
    ".el-select__selected-item:not(.is-transparent):not(.el-select__input-wrapper), .el-select__placeholder:not(.is-transparent)"
  );
  const spanText = normalizeText(selectedSpan?.textContent);
  if (spanText) return spanText;
  const input = formItem.querySelector<HTMLInputElement>("input");
  return normalizeText(input?.value || "");
}

function getVisiblePoppers(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>(".el-popper, .el-select-dropdown")).filter((el) => {
    if (el.getAttribute("aria-hidden") === "true") return false;
    if (el.getAttribute("role") === "tooltip" || el.classList.contains("el-tooltip__popper")) return false;
    if (/\b(?:el-zoom-in-top-leave|v-leave|fade-leave)/.test(el.className)) return false;
    return isElementVisible(el);
  });
}

/**
 * Reads the live UI state of /database-code/create/upload-data without mutating the page.
 */
export function readPageStateSnapshot(): PageStateSnapshot {
  const pathname = window.location.pathname;
  const isUploadPage = pathname === UPLOAD_PAGE_PATH || pathname.startsWith(`${UPLOAD_PAGE_PATH}/`);

  const catalogItem = findFormItemByLabel("科学分类");
  const selectedCatalogTags = catalogItem
    ? Array.from(catalogItem.querySelectorAll(".el-tag"))
        .map((tag) => normalizeText(tag.textContent))
        .filter(Boolean)
    : [];

  const datasetItem = findFormItemByLabel("选择数据集");
  let selectedDatasetName = "";
  if (datasetItem) {
    const selectedSpan = datasetItem.querySelector(
      ".el-select__selected-item.el-select__placeholder:not(.is-transparent), .el-select__selected-item:not(.el-select__input-wrapper)"
    );
    const candidateText = normalizeText(selectedSpan?.textContent);
    if (candidateText && candidateText !== "请选择数据集") {
      selectedDatasetName = candidateText;
    } else {
      const input = datasetItem.querySelector<HTMLInputElement>("input");
      if (input?.value && input.value !== "请选择数据集") {
        selectedDatasetName = normalizeText(input.value);
      }
    }
  }

  const sampleItem = findFormItemByLabel("上传位置");
  const hasSampleToggle = Boolean(sampleItem && isElementVisible(sampleItem));
  const sampleContentBtn = findButtonInContainer(sampleItem, "内容数据");
  const sampleDemoBtn = findButtonInContainer(sampleItem, "样例数据");
  const sampleMode: "0" | "1" =
    sampleDemoBtn?.classList.contains("el-button--primary") &&
    !sampleContentBtn?.classList.contains("el-button--primary")
      ? "1"
      : "0";

  const modeItem = findFormItemByLabel("上传方式");
  const batchBtn = findButtonInContainer(modeItem, "批量上传");
  const uploadMode: "inline" | "batch" = batchBtn?.classList.contains("el-button--primary")
    ? "batch"
    : "inline";

  const dialogs = Array.from(document.querySelectorAll<HTMLElement>(".el-dialog, .el-message-box"));
  const hasDraftModal = dialogs.some(
    (d) => isElementVisible(d) && normalizeText(d.textContent).includes("发现暂存数据")
  );

  const pageText = normalizeText(document.querySelector(".create-data-set")?.textContent);
  const batchMounted = pageText.includes("上传写好的数据文件") || pageText.includes("固定模板导入");

  const urlCtx = parsePlatformUrlContext(window.location.href);
  const editorCanvas = readLiveEditorWidgetTree();

  return {
    url: window.location.href,
    isUploadPage,
    selectedCatalogTags,
    selectedDatasetName,
    hasSampleToggle,
    sampleMode,
    uploadMode,
    hasDraftModal,
    batchMounted,
    routePath: urlCtx.routePath,
    routeTitle: urlCtx.routeTitle,
    urlDatasetId: urlCtx.urlDatasetId,
    urlDatasetName: urlCtx.urlDatasetName,
    urlTemplateId: urlCtx.urlTemplateId,
    urlRecordId: urlCtx.urlRecordId,
    urlDirectoryId: urlCtx.urlDirectoryId,
    ...(editorCanvas ? { editorCanvas } : {})
  };
}

async function openSelectDropdown(formItem: HTMLElement, signal?: AbortSignal): Promise<HTMLElement | null> {
  if (signal?.aborted) return null;
  const trigger =
    formItem.querySelector<HTMLElement>(".el-select__wrapper") ||
    formItem.querySelector<HTMLElement>(".el-select") ||
    formItem.querySelector<HTMLElement>("input");
  if (!trigger) return null;

  trigger.click();
  for (let attempt = 0; attempt < 12; attempt++) {
    if (!(await abortableSleepMs(80, signal))) return null;
    const poppers = getVisiblePoppers();
    if (poppers.length > 0) {
      return poppers[poppers.length - 1];
    }
  }
  return null;
}

async function selectCatalogTreePath(pathNames: string[], signal?: AbortSignal): Promise<boolean> {
  if (!pathNames.length || signal?.aborted) return false;
  const catalogItem = findFormItemByLabel("科学分类");
  if (!catalogItem) return false;

  const existingTags = Array.from(catalogItem.querySelectorAll(".el-tag")).map((t) =>
    normalizeText(t.textContent)
  );
  const leafName = pathNames[pathNames.length - 1];
  if (existingTags.some((t) => t.includes(leafName))) {
    return true;
  }

  const popper = await openSelectDropdown(catalogItem, signal);
  if (!popper) return false;

  let closed = false;
  try {
    for (let idx = 0; idx < pathNames.length; idx++) {
      if (signal?.aborted) return false;
      const targetName = normalizeText(pathNames[idx]);
      const isLeaf = idx === pathNames.length - 1;

      let matchedNode: HTMLElement | null = null;
      for (let retry = 0; retry < 8; retry++) {
        if (signal?.aborted) return false;
        const nodes = Array.from(popper.querySelectorAll<HTMLElement>(".el-tree-node"));
        matchedNode =
          nodes.find((node) => {
            const labelEl = node.querySelector(":scope > .el-tree-node__content .el-tree-node__label, :scope > .el-tree-node__content");
            return normalizeText(labelEl?.textContent) === targetName;
          }) || null;
        if (matchedNode) break;
        if (!(await abortableSleepMs(90, signal))) return false;
      }

      if (!matchedNode) {
        return false;
      }

      const contentEl = matchedNode.querySelector<HTMLElement>(":scope > .el-tree-node__content");
      if (!isLeaf) {
        if (!matchedNode.classList.contains("is-expanded")) {
          const expandIcon = contentEl?.querySelector<HTMLElement>(".el-tree-node__expand-icon");
          (expandIcon || contentEl)?.click();
          if (!(await abortableSleepMs(140, signal))) return false;
        }
      } else {
        contentEl?.click();
        if (!(await abortableSleepMs(180, signal))) return false;
      }
    }

    document.body.click();
    closed = true;
    await abortableSleepMs(150, signal);
    return true;
  } catch {
    return false;
  } finally {
    if (!closed) {
      try {
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        document.body.click();
      } catch {
        // ignore cleanup errors
      }
    }
  }
}

async function clearCatalogSelection(): Promise<void> {
  const catalogItem = findFormItemByLabel("科学分类");
  if (!catalogItem) return;
  const tagCloseBtns = catalogItem.querySelectorAll<HTMLElement>(".el-tag__close");
  tagCloseBtns.forEach((btn) => btn.click());
  await sleep(200);
}

async function selectDatasetDropdownOption(datasetName: string): Promise<boolean> {
  const datasetItem = findFormItemByLabel("选择数据集");
  if (!datasetItem) return false;

  const targetName = normalizeText(datasetName);
  const popper = await openSelectDropdown(datasetItem);
  if (!popper) return false;

  // Type into filterable input if present to bring target option into view
  const input = datasetItem.querySelector<HTMLInputElement>("input.el-select__input");
  if (input) {
    input.focus();
    input.value = targetName;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await sleep(150);
  }

  for (let attempt = 0; attempt < 10; attempt++) {
    const visiblePoppers = getVisiblePoppers();
    for (let p = visiblePoppers.length - 1; p >= 0; p--) {
      const options = Array.from(
        visiblePoppers[p].querySelectorAll<HTMLElement>(".el-select-dropdown__item")
      );
      const exact = options.find((opt) => normalizeText(opt.textContent) === targetName);
      const partial = exact || options.find((opt) => normalizeText(opt.textContent).includes(targetName));
      if (partial && !partial.classList.contains("is-disabled")) {
        partial.click();
        await sleep(250);
        return true;
      }
    }
    await sleep(120);
  }

  document.body.click();
  return false;
}

/**
 * Transitions the live upload page from Image 1 -> Image 2 in-place without reloading:
 * 1. Auto-fills 科学分类 (if catalogPathNames available)
 * 2. Auto-selects 选择数据集 (retrying with cleared catalog if catalog filter hid it)
 * 3. Waits for the dataset form / 上传位置 to hydrate on screen.
 */
export async function fillPageDatasetInPlace(
  candidate: DatasetCandidate,
  options?: { visual?: VisualTaskHandle }
): Promise<{
  ok: boolean;
  aborted?: boolean;
  catalogFilled: boolean;
  datasetFilled: boolean;
  snapshot: PageStateSnapshot;
  note: string;
}> {
  const vis = options?.visual;
  const initial = readPageStateSnapshot();
  if (!initial.isUploadPage) {
    return {
      ok: false,
      catalogFilled: false,
      datasetFilled: false,
      snapshot: initial,
      note: "当前不在「上传数据」页面，请先前往 /database-code/create/upload-data。"
    };
  }

  // Strictly wait for /create/upload-data unique DOM fingerprint (选择数据集 + 上传方式)
  let uploadReady = hasUniqueTargetDomFingerprint("/create/upload-data");
  for (let i = 0; i < 36 && !uploadReady; i++) {
    if (vis?.aborted) {
      return { ok: false, aborted: true, catalogFilled: false, datasetFilled: false, snapshot: readPageStateSnapshot(), note: "已手动停止页面自动操作。" };
    }
    await sleep(140);
    uploadReady = hasUniqueTargetDomFingerprint("/create/upload-data");
  }
  if (!uploadReady) {
    return {
      ok: false,
      catalogFilled: false,
      datasetFilled: false,
      snapshot: readPageStateSnapshot(),
      note: "「上传数据」页表单尚未加载就绪，已跳过页面填表。"
    };
  }

  let catalogFilled = false;
  if (candidate.catalogPathNames.length > 0) {
    const catItem = findFormItemByLabel("科学分类");
    const leafCat = candidate.catalogPathNames.slice(-1)[0] || "";
    if (vis && !(await vis.spotlight(catItem, `正在选择科学分类：${leafCat}`, VISUAL_FOCUS_PRE_DELAY_MS))) {
      return { ok: false, aborted: true, catalogFilled: false, datasetFilled: false, snapshot: readPageStateSnapshot(), note: "已手动停止页面自动操作。" };
    }
    catalogFilled = await selectCatalogTreePath(candidate.catalogPathNames, vis?.signal);
    if (catalogFilled) {
      if (vis && !(await vis.hold(catItem, `已选择科学分类：${leafCat}`, VISUAL_AFTER_FILL_DELAY_MS))) {
        return { ok: false, aborted: true, catalogFilled: true, datasetFilled: false, snapshot: readPageStateSnapshot(), note: "已手动停止页面自动操作。" };
      }
      // Wait briefly for GET /dynamics/dataset/getDatasetListBy?catalogId[0]=... to finish
      if (!(await abortableSleepMs(220, vis?.signal))) {
        return { ok: false, aborted: true, catalogFilled: true, datasetFilled: false, snapshot: readPageStateSnapshot(), note: "已手动停止页面自动操作。" };
      }
    }
  }

  if (vis?.aborted) {
    return { ok: false, aborted: true, catalogFilled, datasetFilled: false, snapshot: readPageStateSnapshot(), note: "已手动停止页面自动操作。" };
  }

  const dsItem = findFormItemByLabel("选择数据集");
  if (vis && !(await vis.spotlight(dsItem, `正在选定目标数据集：${candidate.datasetName}`, VISUAL_FOCUS_PRE_DELAY_MS))) {
    return { ok: false, aborted: true, catalogFilled, datasetFilled: false, snapshot: readPageStateSnapshot(), note: "已手动停止页面自动操作。" };
  }

  let datasetFilled = await selectDatasetDropdownOption(candidate.datasetName);

  // Fallback: if either newly set OR pre-existing catalog filtering hid the dataset, clear catalog and retry
  // (the host page's own dataset selection handler automatically populates 科学分类 as well!)
  if (!datasetFilled && !vis?.aborted && (catalogFilled || readPageStateSnapshot().selectedCatalogTags.length > 0)) {
    await clearCatalogSelection();
    if (!(await abortableSleepMs(350, vis?.signal))) {
      return { ok: false, aborted: true, catalogFilled, datasetFilled: false, snapshot: readPageStateSnapshot(), note: "已手动停止页面自动操作。" };
    }
    datasetFilled = await selectDatasetDropdownOption(candidate.datasetName);
  }

  if (vis?.aborted) {
    return { ok: false, aborted: true, catalogFilled, datasetFilled, snapshot: readPageStateSnapshot(), note: "已手动停止页面自动操作。" };
  }

  // Wait up to 3 seconds for host page Vue reactive update (Image 2 state: 科学分类 tag / 上传位置 / 表单)
  let snapshot = readPageStateSnapshot();
  for (let i = 0; i < 15; i++) {
    if (vis?.aborted) {
      return { ok: false, aborted: true, catalogFilled, datasetFilled, snapshot, note: "已手动停止页面自动操作。" };
    }
    snapshot = readPageStateSnapshot();
    const matchedName = snapshot.selectedDatasetName.includes(candidate.datasetName);
    if (matchedName && (snapshot.selectedCatalogTags.length > 0 || i >= 4)) {
      break;
    }
    await sleep(200);
  }

  const ok = datasetFilled || snapshot.selectedDatasetName.includes(candidate.datasetName);
  if (ok && vis) {
    if (!(await vis.hold(findFormItemByLabel("选择数据集"), `已选定数据集：${candidate.datasetName}`, VISUAL_AFTER_FILL_DELAY_MS))) {
      return { ok: false, aborted: true, catalogFilled, datasetFilled: ok, snapshot, note: "已手动停止页面自动操作。" };
    }
  }
  return {
    ok,
    catalogFilled: catalogFilled || snapshot.selectedCatalogTags.length > 0,
    datasetFilled: ok,
    snapshot,
    note: ok
      ? `已自动在原页面填充「科学分类」与「选择数据集：${candidate.datasetName}」。`
      : `未能自动点中下拉选项「${candidate.datasetName}」，请确认当前账号有该数据集权限，或手动在下拉框中点击确认。`
  };
}

/**
 * Sets 上传位置 (内容数据 = "0", 样例数据 = "1") when dataVisibility === "2".
 */
export async function setPageSampleMode(
  sampleMode: "0" | "1",
  options?: { visual?: VisualTaskHandle }
): Promise<{
  ok: boolean;
  aborted?: boolean;
  snapshot: PageStateSnapshot;
}> {
  const vis = options?.visual;
  const sampleItem = findFormItemByLabel("上传位置");
  const label = sampleMode === "1" ? "样例数据" : "内容数据";
  const btn = findButtonInContainer(sampleItem, label);
  if (btn && !btn.disabled) {
    if (vis && !(await vis.spotlight(btn, `正在设置上传位置：${label}`, VISUAL_FOCUS_PRE_DELAY_MS))) {
      return { ok: false, aborted: true, snapshot: readPageStateSnapshot() };
    }
    btn.click();
    await sleep(120);
    if (vis && !(await vis.hold(btn, `已设置上传位置：${label}`, VISUAL_AFTER_FILL_DELAY_MS))) {
      return { ok: false, aborted: true, snapshot: readPageStateSnapshot() };
    }
  }
  const snapshot = readPageStateSnapshot();
  return {
    ok: !snapshot.hasSampleToggle || snapshot.sampleMode === sampleMode,
    snapshot
  };
}

/**
 * Transitions the live upload page from Image 2 -> Image 3 in-place by clicking 批量上传.
 */
export async function switchPageUploadMode(
  mode: "batch" | "inline",
  options?: { visual?: VisualTaskHandle }
): Promise<{
  ok: boolean;
  aborted?: boolean;
  snapshot: PageStateSnapshot;
  note: string;
}> {
  const vis = options?.visual;
  const modeItem = findFormItemByLabel("上传方式");
  const targetLabel = mode === "batch" ? "批量上传" : "在线填写";
  const btn = findButtonInContainer(modeItem, targetLabel);
  if (!btn) {
    return {
      ok: false,
      snapshot: readPageStateSnapshot(),
      note: `未在原页面找到「${targetLabel}」按钮。`
    };
  }

  if (vis && !(await vis.spotlight(btn, `正在切换上传方式：${targetLabel}`, VISUAL_FOCUS_PRE_DELAY_MS))) {
    return { ok: false, aborted: true, snapshot: readPageStateSnapshot(), note: "已手动停止页面自动操作。" };
  }

  btn.click();
  let snapshot = readPageStateSnapshot();
  for (let i = 0; i < 14; i++) {
    if (vis?.aborted) {
      return { ok: false, aborted: true, snapshot, note: "已手动停止页面自动操作。" };
    }
    await sleep(150);
    snapshot = readPageStateSnapshot();
    if (snapshot.uploadMode === mode && (mode !== "batch" || snapshot.batchMounted)) {
      break;
    }
  }

  if (mode === "batch") {
    const dataInfoSection = document.querySelector(".create-data-set");
    if (vis && dataInfoSection) {
      if (!(await vis.spotlight(dataInfoSection, "已就绪：批量上传区域", VISUAL_PRE_SUBMIT_DELAY_MS))) {
        return { ok: false, aborted: true, snapshot, note: "已手动停止页面自动操作。" };
      }
    } else {
      dataInfoSection?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }

  const ok = snapshot.uploadMode === mode;
  return {
    ok,
    snapshot,
    note: ok
      ? `已将原页面切换至「${targetLabel}」界面。`
      : `点击「${targetLabel}」后页面状态未及时刷新，请确认已选定数据集。`
  };
}

/* ==================== Template Creation Step 1 & Editor JSON解析 Injection ==================== */

const PENDING_TEMPLATE_FLOW_KEY = "matAgents.pendingTemplateFlow.v1";
const PENDING_TEMPLATE_FLOW_TTL_MS = 60_000;
const TEMPLATE_STEP1_PATH = "/database-code/create-template-manage";
const TEMPLATE_EDITOR_PATH = "/database-code/create-template-manage/editor";

export interface PendingTemplateFlowPayload {
  mode: "step1_then_inject" | "inject_only";
  ir: TemplateDesignDraftIR;
  createdAt: number;
}

export function savePendingTemplateFlow(payload: Omit<PendingTemplateFlowPayload, "createdAt">): void {
  try {
    const wrapped: PendingTemplateFlowPayload = { ...payload, createdAt: Date.now() };
    window.sessionStorage.setItem(PENDING_TEMPLATE_FLOW_KEY, JSON.stringify(wrapped));
  } catch {
    // ignore storage errors
  }
}

export function consumePendingTemplateFlow(): PendingTemplateFlowPayload | null {
  try {
    const raw = window.sessionStorage.getItem(PENDING_TEMPLATE_FLOW_KEY);
    if (!raw) return null;
    window.sessionStorage.removeItem(PENDING_TEMPLATE_FLOW_KEY);
    const parsed = JSON.parse(raw) as PendingTemplateFlowPayload;
    if (
      !parsed ||
      typeof parsed !== "object" ||
      !parsed.ir ||
      !Number.isFinite(parsed.createdAt) ||
      Date.now() - parsed.createdAt > PENDING_TEMPLATE_FLOW_TTL_MS
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function readTemplateEditorContext(): {
  isStep1: boolean;
  isEditor: boolean;
  editorType: "0" | "1" | null;
  widgetCount: number;
  missingSections: string[];
  canvasMounted: boolean;
  flowDataKey: string | null;
  savedTemplateJson: Record<string, unknown> | null;
} {
  const path = window.location.pathname.replace(/\/+$/, "");
  const isEditor = path === TEMPLATE_EDITOR_PATH;
  const isStep1 = path === TEMPLATE_STEP1_PATH;
  const params = new URLSearchParams(window.location.search);
  const flowDataKey = params.get("flowDataKey");

  let editorType: "0" | "1" | null = null;
  if (isEditor) {
    if (document.querySelector('[data-section-id="templatePart"]')) {
      editorType = "1";
    } else if (document.querySelector('[data-section-id="object"]')) {
      editorType = "0";
    } else if (params.get("templateType") === "is_template") {
      editorType = "0";
    } else if (params.get("templateType") === "is_fragment" || params.get("editorType") === "1") {
      editorType = "1";
    } else {
      editorType = "0";
    }
  }

  const canvasMounted = isEditor
    ? Boolean(
        document.querySelector(
          ".editor_center_form_drag, [data-section-id=\"object\"], [data-section-id=\"templatePart\"]"
        )
      )
    : false;

  const widgetCount = isEditor
    ? document.querySelectorAll(".editor_center_form_drag .editor-bock").length
    : 0;

  const missingSections: string[] = [];
  if (isEditor) {
    if (widgetCount === 0) {
      missingSections.push(...(editorType === "1" ? ["模板片段"] : ["对象", "操作", "结果"]));
    } else {
      // Only inspect elements wrapping or matching `.editor_center_form_drag` so the left outline panel cannot cause false positives
      const canvasSections = Array.from(document.querySelectorAll<HTMLElement>("[data-section-id]")).filter(
        (el) => Boolean(el.matches(".editor_center_form_drag") || el.querySelector(".editor_center_form_drag"))
      );
      if (canvasSections.length > 0) {
        if (editorType === "1") {
          const part = canvasSections.find((el) => el.dataset.sectionId === "templatePart");
          if (part && part.querySelectorAll(".editor-bock").length === 0) {
            missingSections.push("模板片段");
          }
        } else {
          const obj = canvasSections.find((el) => el.dataset.sectionId === "object");
          if (obj && obj.querySelectorAll(".editor-bock").length === 0) {
            missingSections.push("对象");
          }
          const ops = canvasSections.filter((el) => (el.dataset.sectionId || "").startsWith("operation"));
          if (ops.length > 0 && ops.some((el) => el.querySelectorAll(".editor-bock").length === 0)) {
            missingSections.push("操作");
          }
          const res = canvasSections.filter((el) => (el.dataset.sectionId || "").startsWith("result"));
          if (res.length > 0 && res.some((el) => el.querySelectorAll(".editor-bock").length === 0)) {
            missingSections.push("结果");
          }
        }
      }
    }
  }

  let savedTemplateJson: Record<string, unknown> | null = null;
  if (isEditor && flowDataKey) {
    try {
      const raw = window.sessionStorage.getItem(`template-flow-data:${flowDataKey}`);
      if (raw) {
        const obj = JSON.parse(raw) as { templateJson?: unknown };
        if (obj?.templateJson && typeof obj.templateJson === "object" && !Array.isArray(obj.templateJson)) {
          const tj = obj.templateJson as Record<string, unknown>;
          const hasContent =
            editorType === "1"
              ? Boolean(tj.templatePart && typeof tj.templatePart === "object")
              : Boolean(tj.object || (Array.isArray(tj.operations) && tj.operations.length > 0));
          if (hasContent) savedTemplateJson = tj;
        }
      }
    } catch {
      savedTemplateJson = null;
    }
  }

  return { isStep1, isEditor, editorType, widgetCount, missingSections, canvasMounted, flowDataKey, savedTemplateJson };
}

/**
 * Waits for the Step 2 Vue editor canvas to mount and gives auto-hydrated widgets a brief settle window
 * so freshly routed pages are not falsely misclassified as 0-widget empty canvases on the first frame.
 */
export async function waitForTemplateEditorSettled(
  timeoutMs = 1200,
  postMountGraceMs = 360
): Promise<ReturnType<typeof readTemplateEditorContext>> {
  const deadline = Date.now() + Math.max(0, timeoutMs);
  let mountedAt: number | null = null;
  while (Date.now() < deadline) {
    const ctx = readTemplateEditorContext();
    if (!ctx.isEditor || ctx.widgetCount > 0) return ctx;
    if (ctx.canvasMounted) {
      if (mountedAt === null) mountedAt = Date.now();
      if (Date.now() - mountedAt >= postMountGraceMs) return ctx;
    }
    await sleep(100);
  }
  return readTemplateEditorContext();
}

function setVueReactiveTextValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  if (setter) {
    setter.call(el, value);
  } else {
    el.value = value;
  }
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
  el.dispatchEvent(new Event("blur", { bubbles: true }));
}

/**
 * Writes text reactively into either standard `<input>/<textarea>` elements OR the platform's
 * custom `MathSegmentField` rich-text control (`.math-segment-field__content[contenteditable="true"]`).
 */
function setEditableControlValue(el: HTMLElement, value: string): void {
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    setVueReactiveTextValue(el, value);
    return;
  }
  el.focus();
  el.textContent = value;
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
  el.dispatchEvent(new Event("blur", { bubbles: true }));
}

function readEditableControlValue(el: HTMLElement): string {
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    return el.value || "";
  }
  return el.textContent || "";
}

/**
 * Updates a filterable Element Plus `<el-select>` search input WITHOUT dispatching `blur` or `change`,
 * so the teleported dropdown popper stays open while filtering options.
 */
function setVueReactiveFilterValue(el: HTMLInputElement, value: string): void {
  el.focus();
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  if (setter) {
    setter.call(el, value);
  } else {
    el.value = value;
  }
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

async function pickElSelectOption(
  formItem: HTMLElement,
  targets: string[],
  options?: {
    waitForOptionsMs?: number;
    waitForMatch?: boolean;
    filterKeyword?: string;
    stripTagSuffix?: boolean;
    signal?: AbortSignal;
  }
): Promise<{ ok: boolean; reason?: "no_popper" | "empty_options" | "not_found" | "aborted"; matchedLabel?: string }> {
  const signal = options?.signal;
  if (signal?.aborted) return { ok: false, reason: "aborted" };
  const cleaned = targets.map((t) => normalizeText(t)).filter(Boolean);
  if (cleaned.length === 0) return { ok: false, reason: "not_found" };

  const readActiveItems = (): HTMLElement[] => {
    const visiblePoppers = getVisiblePoppers();
    for (let p = visiblePoppers.length - 1; p >= 0; p--) {
      const items = Array.from(
        visiblePoppers[p].querySelectorAll<HTMLElement>(".el-select-dropdown__item")
      ).filter((it) => !it.classList.contains("is-disabled") && isElementVisible(it));
      if (items.length > 0) return items;
    }
    return [];
  };

  const matchAndClick = async (
    items: HTMLElement[]
  ): Promise<{ ok: true; matchedLabel: string } | null> => {
    for (const want of cleaned) {
      const wantBase = options?.stripTagSuffix ? normalizeText(stripTemplateTagSuffix(want)) : want;
      const exact = items.find((it) => {
        const txt = normalizeText(it.textContent);
        if (txt === want) return true;
        if (options?.stripTagSuffix && wantBase) {
          return normalizeText(stripTemplateTagSuffix(txt)) === wantBase;
        }
        return false;
      });
      if (exact) {
        const matchedLabel = normalizeText(exact.textContent);
        exact.scrollIntoView?.({ block: "nearest" });
        exact.click();
        await abortableSleepMs(180, signal);
        return { ok: true, matchedLabel };
      }
    }
    for (const want of cleaned) {
      const partial = items.find((it) => normalizeText(it.textContent).includes(want));
      if (partial) {
        const matchedLabel = normalizeText(partial.textContent);
        partial.scrollIntoView?.({ block: "nearest" });
        partial.click();
        await abortableSleepMs(180, signal);
        return { ok: true, matchedLabel };
      }
    }
    return null;
  };

  const popper = await openSelectDropdown(formItem, signal);
  if (signal?.aborted) return { ok: false, reason: "aborted" };
  if (!popper) return { ok: false, reason: "no_popper" };

  // Wait for async remote option loading (e.g. GET /dynamics/catalogtable/getParent or POST /template/getTemplateByDirectory)
  let sawAnyOption = false;
  const waitDeadline = Date.now() + (options?.waitForOptionsMs ?? 1200);
  while (Date.now() < waitDeadline) {
    if (signal?.aborted) return { ok: false, reason: "aborted" };
    const items = readActiveItems();
    if (items.length > 0) {
      sawAnyOption = true;
      const hit = await matchAndClick(items);
      if (hit) return hit;
      if (!options?.waitForMatch) break;
    }
    if (!(await abortableSleepMs(120, signal))) return { ok: false, reason: "aborted" };
  }

  // Only type into a filterable input (strictly without blur) when the full visible list did not already match
  const filterInput = formItem.querySelector<HTMLInputElement>("input");
  if (filterInput && !filterInput.readOnly) {
    if (getVisiblePoppers().length === 0) {
      await openSelectDropdown(formItem);
    }
    const keyword = normalizeText(
      options?.filterKeyword || (options?.stripTagSuffix ? stripTemplateTagSuffix(cleaned[0]) : cleaned[0])
    );
    if (keyword) {
      setVueReactiveFilterValue(filterInput, keyword);
      for (let attempt = 0; attempt < 6; attempt++) {
        await sleep(120);
        const items = readActiveItems();
        if (items.length > 0) {
          sawAnyOption = true;
          const hit = await matchAndClick(items);
          if (hit) return hit;
        }
      }
      setVueReactiveFilterValue(filterInput, "");
    }
  }

  document.body.click();
  await sleep(100);
  return { ok: false, reason: sawAnyOption ? "not_found" : "empty_options" };
}

export async function fillTemplateStep1AndAdvance(
  ir: TemplateDesignDraftIR,
  options?: { tagMappingNote?: string; visual?: VisualTaskHandle }
): Promise<{
  ok: boolean;
  aborted?: boolean;
  advancedToEditor: boolean;
  note: string;
}> {
  const vis = options?.visual;
  let step1Ready = hasUniqueTargetDomFingerprint(TEMPLATE_STEP1_PATH);
  for (let i = 0; i < 32 && !step1Ready; i++) {
    if (vis?.aborted) {
      return { ok: false, aborted: true, advancedToEditor: false, note: "已手动停止页面自动操作。" };
    }
    await sleep(150);
    step1Ready = hasUniqueTargetDomFingerprint(TEMPLATE_STEP1_PATH);
  }
  const nameItem = step1Ready ? findFormItemByLabel("模板名称") : null;
  if (!nameItem || !isElementVisible(nameItem)) {
    return {
      ok: false,
      advancedToEditor: false,
      note: "未检测到「模板创建」基础设置表单（可能尚未登录或页面仍在加载）。"
    };
  }

  // 1. Choose template type button: 数据模板 / 模板片段
  const desiredTypeLabel = ir.templateType === "1" ? "模板片段" : "数据模板";
  const typeBtn = findButtonInContainer(document, desiredTypeLabel);
  if (typeBtn && !typeBtn.disabled) {
    if (vis && !(await vis.spotlight(typeBtn, `[1/6] 选择创建类型：${desiredTypeLabel}`, VISUAL_FOCUS_PRE_DELAY_MS))) {
      return { ok: false, aborted: true, advancedToEditor: false, note: "已手动停止页面自动操作。" };
    }
    typeBtn.click();
    await sleep(120);
    if (vis && !(await vis.hold(typeBtn, `[1/6] 已选类型：${desiredTypeLabel}`, VISUAL_AFTER_FILL_DELAY_MS))) {
      return { ok: false, aborted: true, advancedToEditor: false, note: "已手动停止页面自动操作。" };
    }
  }

  // 2. Fill 模板名称 (triggers platform's 500ms-debounced checkTemplateName)
  const nameInput = nameItem.querySelector<HTMLInputElement>("input");
  if (nameInput) {
    const shortName = ir.templateName.trim().slice(0, 24);
    if (vis && !(await vis.spotlight(nameInput, `[2/6] 填入模板名称：${shortName}`, VISUAL_FOCUS_PRE_DELAY_MS))) {
      return { ok: false, aborted: true, advancedToEditor: false, note: "已手动停止页面自动操作。" };
    }
    setVueReactiveTextValue(nameInput, ir.templateName.trim().slice(0, 50));
    if (vis && !(await vis.hold(nameInput, `[2/6] 已填入模板名称：${shortName}`, VISUAL_AFTER_FILL_DELAY_MS))) {
      return { ok: false, aborted: true, advancedToEditor: false, note: "已手动停止页面自动操作。" };
    }
  }

  // 3. Pick 模板标签 (only rendered for 数据模板; options come from GET /dynamics/catalogtable/getParent as "${name}-通用")
  let tagFailureReason = "";
  if (ir.templateType === "0") {
    const tagItem = findFormItemByLabel("模板标签");
    if (tagItem) {
      const baseTagName = stripTemplateTagSuffix(ir.directoryName || "");
      const targets = buildTemplateTagMatchTargets(baseTagName);
      if (vis && !(await vis.spotlight(tagItem, `[3/6] 选择模板标签：${baseTagName || "默认"}`, VISUAL_FOCUS_PRE_DELAY_MS))) {
        return { ok: false, aborted: true, advancedToEditor: false, note: "已手动停止页面自动操作。" };
      }
      if (targets.length > 0) {
        const picked = await pickElSelectOption(tagItem, targets, {
          waitForOptionsMs: 3200,
          waitForMatch: true,
          filterKeyword: baseTagName,
          stripTagSuffix: true,
          signal: vis?.signal
        });
        if (picked.reason === "aborted") {
          return { ok: false, aborted: true, advancedToEditor: false, note: "已手动停止页面自动操作。" };
        }
        if (!picked.ok) {
          tagFailureReason =
            picked.reason === "no_popper"
              ? "未能展开「模板标签」下拉框"
              : picked.reason === "empty_options"
                ? "平台「模板标签」选项仍在加载或为空"
                : `未在平台一级「模板标签」列表中找到「${baseTagName}-通用」`;
        } else if (vis && !(await vis.hold(tagItem, `[3/6] 已选模板标签：${picked.matchedLabel || baseTagName}`, VISUAL_AFTER_FILL_DELAY_MS))) {
          return { ok: false, aborted: true, advancedToEditor: false, note: "已手动停止页面自动操作。" };
        }
      } else {
        tagFailureReason = "草案尚未选择「模板标签」";
      }
    }
  }

  // 4. Fill 模板说明
  if (ir.templateDescription) {
    const descItem = findFormItemByLabel("模板说明");
    const descArea = descItem?.querySelector<HTMLTextAreaElement>("textarea");
    if (descArea) {
      if (vis && !(await vis.spotlight(descArea, "[4/6] 填入模板说明", VISUAL_FOCUS_PRE_DELAY_MS))) {
        return { ok: false, aborted: true, advancedToEditor: false, note: "已手动停止页面自动操作。" };
      }
      setVueReactiveTextValue(descArea, ir.templateDescription.trim().slice(0, 200));
      if (vis && !(await vis.hold(descArea, "[4/6] 已填入模板说明", VISUAL_AFTER_FILL_DELAY_MS))) {
        return { ok: false, aborted: true, advancedToEditor: false, note: "已手动停止页面自动操作。" };
      }
    }
  }

  // 5. Pick 可见范围 ("0" = 公开, "1" = 私有)
  const visItem = findFormItemByLabel("可见范围");
  if (visItem) {
    const visLabel = ir.visibility === "0" ? "公开" : "私有";
    if (vis && !(await vis.spotlight(visItem, `[5/6] 设置可见范围：${visLabel}`, VISUAL_FOCUS_PRE_DELAY_MS))) {
      return { ok: false, aborted: true, advancedToEditor: false, note: "已手动停止页面自动操作。" };
    }
    const visPicked = await pickElSelectOption(visItem, [visLabel], {
      waitForOptionsMs: 1800,
      waitForMatch: true,
      signal: vis?.signal
    });
    if (visPicked.reason === "aborted") {
      return { ok: false, aborted: true, advancedToEditor: false, note: "已手动停止页面自动操作。" };
    }
    if (visPicked.ok && vis && !(await vis.hold(visItem, `[5/6] 已设可见范围：${visLabel}`, VISUAL_AFTER_FILL_DELAY_MS))) {
      return { ok: false, aborted: true, advancedToEditor: false, note: "已手动停止页面自动操作。" };
    }
  }

  // 6. Pick 是否同意发布至新材料大数据中心 ("1" = 同意, "0" = 不同意)
  const consentItem = findFormItemByLabel("是否同意发布");
  if (consentItem) {
    const wantConsent = ir.isConsent === "0" ? "不同意" : "同意";
    if (vis && !(await vis.spotlight(consentItem, `[6/6] 勾选发布协议：${wantConsent}`, VISUAL_FOCUS_PRE_DELAY_MS))) {
      return { ok: false, aborted: true, advancedToEditor: false, note: "已手动停止页面自动操作。" };
    }
    const radios = Array.from(consentItem.querySelectorAll<HTMLElement>(".el-radio"));
    const matchRadio = radios.find((r) => normalizeText(r.textContent) === wantConsent);
    matchRadio?.click();
    if (vis && !(await vis.hold(consentItem, `[6/6] 已勾选发布协议：${wantConsent}`, VISUAL_AFTER_FILL_DELAY_MS))) {
      return { ok: false, aborted: true, advancedToEditor: false, note: "已手动停止页面自动操作。" };
    }
  }

  if (tagFailureReason) {
    savePendingTemplateFlow({ mode: "inject_only", ir });
    const mapPrefix = options?.tagMappingNote ? `${options.tagMappingNote}` : "";
    return {
      ok: true,
      advancedToEditor: false,
      note: `${mapPrefix}已填充「模板名称 / 说明 / 可见范围」，但${tagFailureReason}。请在原页补选「模板标签」后点击「下一步」，进入画布即可一键补注全部控件。`
    };
  }

  // Wait for 500ms-debounced GET /dynamics/template/checkTemplateName
  if (vis) {
    vis.step("等待平台核验模板名称可用性…");
    if (!(await vis.pause(680))) {
      return { ok: false, aborted: true, advancedToEditor: false, note: "已手动停止页面自动操作。" };
    }
  } else {
    await sleep(680);
  }

  const nextBtn = findButtonInContainer(document, "下一步");
  if (!nextBtn || nextBtn.disabled) {
    return {
      ok: false,
      advancedToEditor: false,
      note: "已填充基础设置，但未找到可点击的「下一步」按钮，请检查表单后手动点击。"
    };
  }

  if (vis && !(await vis.spotlight(nextBtn, "点击「下一步」进入画布设计…", VISUAL_STEP_DELAY_MS))) {
    return { ok: false, aborted: true, advancedToEditor: false, note: "已手动停止页面自动操作。" };
  }

  savePendingTemplateFlow({ mode: "inject_only", ir });
  nextBtn.click();
  return waitForStep1NextTransition({ clearPendingOnError: true, signal: vis?.signal });
}

export async function injectTemplateJsonIntoEditor(
  ir: TemplateDesignDraftIR,
  options?: {
    visual?: VisualTaskHandle;
    onNonEmptyCanvas?: (info: {
      widgetCount: number;
      hasAutoSaveSnapshot: boolean;
    }) => "merge" | "replace" | "cancel" | Promise<"merge" | "replace" | "cancel">;
  }
): Promise<{
  ok: boolean;
  mode: "replaced" | "merged" | "cancelled" | "mismatch" | "validation_failed" | "error";
  widgetCount?: number;
  note: string;
}> {
  const vis = options?.visual;
  const compiled = compileTemplateDesignIR(ir);
  if (!compiled.ok || !compiled.backendEnvelope) {
    return {
      ok: false,
      mode: "validation_failed",
      note: `模板草案校验未通过：${compiled.errors.slice(0, 3).join("；")}`
    };
  }

  // Wait for native toolbar "JSON解析" button to render
  let parseBtn: HTMLButtonElement | null = null;
  for (let i = 0; i < 28; i++) {
    if (vis?.aborted) {
      return { ok: false, mode: "cancelled", note: "已手动停止页面自动操作。" };
    }
    parseBtn = findButtonInContainer(document, "JSON解析");
    if (parseBtn && isElementVisible(parseBtn)) break;
    await sleep(150);
  }
  if (!parseBtn) {
    return {
      ok: false,
      mode: "error",
      note: "未在当前页面找到编辑器「JSON解析」按钮，请确认已打开第 2 步「模板设计」页。"
    };
  }

  const ctx = readTemplateEditorContext();
  if (ctx.editorType && ctx.editorType !== ir.templateType) {
    const curLabel = ctx.editorType === "1" ? "模板片段" : "数据模板";
    const draftLabel = ir.templateType === "1" ? "模板片段" : "数据模板";
    return {
      ok: false,
      mode: "mismatch",
      note: `当前编辑器为「${curLabel}」模式，与草案类型「${draftLabel}」不一致。请返回第 1 步切换类型，或先下载 JSON 备用。`
    };
  }

  let envelopeToInject = compiled.backendEnvelope;
  let usedMerge = false;
  let mergeRenamed: string[] = [];

  if (ctx.widgetCount > 0) {
    const decision = options?.onNonEmptyCanvas
      ? await options.onNonEmptyCanvas({
          widgetCount: ctx.widgetCount,
          hasAutoSaveSnapshot: Boolean(ctx.savedTemplateJson)
        })
      : "cancel";
    if (decision === "cancel") {
      return {
        ok: false,
        mode: "cancelled",
        note: "已取消注入，当前画布控件保持不变。"
      };
    }
    if (decision === "merge" && ctx.savedTemplateJson) {
      const mergedRes = mergeBackendTemplateEnvelopes(ctx.savedTemplateJson, compiled.backendEnvelope, ir.templateType);
      if (!mergedRes) {
        return {
          ok: false,
          mode: "error",
          note: "读取到的自动暂存快照结构不兼容，无法安全合并；请改选「覆盖当前画布」或先下载 JSON。"
        };
      }
      envelopeToInject = mergedRes.merged;
      usedMerge = true;
      mergeRenamed = mergedRes.renamed;
    }
  }

  // Open native "JSON模板解析" modal
  if (vis && !(await vis.spotlight(parseBtn, "打开编辑器「JSON解析」批量铺入控件…", VISUAL_STEP_DELAY_MS))) {
    return { ok: false, mode: "cancelled", note: "已手动停止页面自动操作。" };
  }
  parseBtn.click();
  let dialog: HTMLElement | null = null;
  for (let i = 0; i < 22; i++) {
    if (vis?.aborted) {
      return { ok: false, mode: "cancelled", note: "已手动停止页面自动操作。" };
    }
    await sleep(120);
    const dialogs = Array.from(document.querySelectorAll<HTMLElement>(".el-dialog")).filter(isElementVisible);
    dialog =
      dialogs.find((d) => normalizeText(d.querySelector(".el-dialog__title, .el-dialog__header")?.textContent).includes("JSON模板解析")) ||
      dialogs.find((d) => normalizeText(d.textContent).includes("选择JSON文件")) ||
      null;
    if (dialog) break;
  }
  if (!dialog) {
    return {
      ok: false,
      mode: "error",
      note: "点击「JSON解析」后未弹出「JSON模板解析」窗口，请手动点「JSON解析」导入下载的 JSON 文件。"
    };
  }

  const fileInput = dialog.querySelector<HTMLInputElement>('input[type="file"]');
  if (!fileInput) {
    return {
      ok: false,
      mode: "error",
      note: "未在「JSON模板解析」弹窗中找到文件选择控件，请折叠展开下方 JSON 下载后手动导入。"
    };
  }

  const finalJsonText = JSON.stringify(envelopeToInject, null, 2);
  const safeFileName = `${ir.templateName.replace(/[\\/:*?"<>|]/g, "_") || "ai-template"}.json`;
  const virtualFile = new File([finalJsonText], safeFileName, { type: "application/json" });
  const dt = new DataTransfer();
  dt.items.add(virtualFile);
  fileInput.files = dt.files;
  fileInput.dispatchEvent(new Event("change", { bubbles: true }));

  // Wait for native FileReader + client-side schema validation
  for (let i = 0; i < 28; i++) {
    if (vis?.aborted) {
      return { ok: false, mode: "cancelled", note: "已手动停止页面自动操作。" };
    }
    await sleep(130);
    const confirmBtn = findButtonInContainer(dialog, "确认导入");
    if (confirmBtn && !confirmBtn.disabled && isElementVisible(confirmBtn)) {
      if (vis && !(await vis.spotlight(confirmBtn, "校验通过，正在导入全部原生控件…", 260))) {
        return { ok: false, mode: "cancelled", note: "已手动停止页面自动操作。" };
      }
      confirmBtn.click();
      await sleep(340);
      scrollTemplatePageToTop();
      const placed = document.querySelectorAll(".editor_center_form_drag .editor-bock").length;
      if (vis && !vis.aborted) {
        const canvasEl = document.querySelector(".editor_center_form_drag");
        // Use hold() instead of spotlight() so scrollTemplatePageToTop() is not overridden,
        // and never falsely report cancelled once confirmBtn.click() has already committed the import.
        await vis.hold(canvasEl, `已铺入画布：共 ${placed} 个原生控件`, VISUAL_PRE_SUBMIT_DELAY_MS);
      }
      const renameHint = mergeRenamed.length > 0 ? `（重名已顺延：${mergeRenamed.slice(0, 3).join("、")}）` : "";
      return {
        ok: true,
        mode: usedMerge ? "merged" : "replaced",
        widgetCount: placed,
        note: usedMerge
          ? `已合并追加至画布（当前共渲染 ${placed} 个控件${renameHint}），请可视化核对后自行点击「暂存」或「下一步」。`
          : `已一次性铺入画布（共渲染 ${placed} 个原生可拖拽控件，尚未提交服务器），请微调预览后自行点击「暂存」或「下一步」。`
      };
    }
    const textNow = normalizeText(dialog.textContent);
    if (textNow.includes("JSON校验失败")) {
      const errDetail = normalizeText(dialog.querySelector(".el-alert, .error-list")?.textContent).slice(0, 260);
      return {
        ok: false,
        mode: "validation_failed",
        note: `平台「JSON模板解析」校验未通过：${errDetail || "请查看原页弹窗错误明细并告诉助手修正。"}`
      };
    }
  }

  return {
    ok: false,
    mode: "error",
    note: "等待「确认导入」按钮超时，请在原页弹窗中核对解析预览并手动点击「确认导入」。"
  };
}

export async function runTemplateDesignApplyFlow(
  ir: TemplateDesignDraftIR,
  options?: {
    visual?: VisualTaskHandle;
    spaOnly?: boolean;
    onBeforeFullReload?: () => "reload" | "new_tab" | "cancel" | Promise<"reload" | "new_tab" | "cancel">;
    onNonEmptyCanvas?: (info: {
      widgetCount: number;
      hasAutoSaveSnapshot: boolean;
    }) => "merge" | "replace" | "cancel" | Promise<"merge" | "replace" | "cancel">;
    onProgress?: (msg: string) => void;
    skipDraftRecoveryCheck?: boolean;
    waitForRecoveryMs?: number;
    tagMappingNote?: string;
  }
): Promise<{
  ok: boolean;
  aborted?: boolean;
  note: string;
  pendingReload?: boolean;
  blockedByDraftRecovery?: DetectedDraftRecoveryDialog;
}> {
  const vis = options?.visual;
  const ctx = readTemplateEditorContext();
  if (ctx.isEditor) {
    options?.onProgress?.("正在通过编辑器原生「JSON解析」注入控件…");
    const res = await injectTemplateJsonIntoEditor(ir, {
      visual: vis,
      onNonEmptyCanvas: options?.onNonEmptyCanvas
    });
    return { ok: res.ok, aborted: res.mode === "cancelled" && Boolean(vis?.aborted), note: res.note };
  }

  let freshlyEnteredStep1 = false;
  if (!ctx.isStep1) {
    options?.onProgress?.("正在跳转并等待「模板创建」基础设置页加载完成…");
    if (!options?.spaOnly) {
      savePendingTemplateFlow({ mode: "step1_then_inject", ir });
    }
    const nav = await navigateInPlatform(TEMPLATE_STEP1_PATH, {
      spaOnly: options?.spaOnly,
      waitForReady: true,
      visual: vis,
      readyTimeoutMs: VISUAL_NAV_READY_TIMEOUT_MS,
      arrivalSettleMs: VISUAL_NAV_ARRIVAL_SETTLE_MS,
      onBeforeFullReload: options?.onBeforeFullReload
    });
    if (nav.aborted || vis?.aborted) {
      consumePendingTemplateFlow();
      return { ok: false, aborted: true, note: nav.note || "已手动停止页面自动操作。" };
    }
    if (!nav.ok) {
      consumePendingTemplateFlow();
      return { ok: false, note: nav.note };
    }
    if (nav.mode === "reload") {
      return {
        ok: true,
        pendingReload: true,
        note: "正在跳转至「模板创建」页，加载完成后将自动填充基础设置并注入画布…"
      };
    }
    if (nav.mode === "new_tab") {
      consumePendingTemplateFlow();
      return {
        ok: true,
        note: "已在新标签页打开「模板创建」，请在新标签页中打开助手并点击「一键填入平台编辑器」。"
      };
    }
    if (nav.redirectedToLogin) {
      consumePendingTemplateFlow();
      return { ok: false, note: "创建模板需先登录平台，已跳转至首页登录引导。" };
    }
    if (nav.domReady === false) {
      consumePendingTemplateFlow();
      return { ok: false, note: nav.note };
    }
    // SPA navigated without reloading — consume flag so bootstrap never double-runs it
    consumePendingTemplateFlow();
    freshlyEnteredStep1 = true;
  }

  if (!options?.skipDraftRecoveryCheck) {
    for (let i = 0; i < 24; i++) {
      if (vis?.aborted) return { ok: false, aborted: true, note: "已手动停止页面自动操作。" };
      if (detectVisibleDraftRecoveryDialog()?.kind === "template_autosave") break;
      if (hasUniqueTargetDomFingerprint(TEMPLATE_STEP1_PATH)) break;
      await sleep(140);
    }
    const recoveryWait =
      typeof options?.waitForRecoveryMs === "number"
        ? options.waitForRecoveryMs
        : freshlyEnteredStep1
          ? 650
          : 220;
    const recovery = await waitForTemplateDraftRecoveryDialog(recoveryWait);
    if (recovery) {
      return {
        ok: false,
        blockedByDraftRecovery: recovery,
        note: "检测到平台弹出未完成暂存提示，已暂停自动填入，请在下方恢复卡片中选择继续旧暂存或填入新模板。"
      };
    }
  }

  options?.onProgress?.(
    options?.tagMappingNote
      ? `${options.tagMappingNote}正在自动填充第 1 步「基础设置」…`
      : "正在自动填充第 1 步「基础设置」…"
  );
  const step1 = await fillTemplateStep1AndAdvance(ir, {
    tagMappingNote: options?.tagMappingNote,
    visual: vis
  });
  if (step1.aborted) {
    return { ok: false, aborted: true, note: step1.note };
  }
  if (!step1.advancedToEditor) {
    return { ok: step1.ok, note: step1.note };
  }

  // Wait for Step 2 editor canvas + toolbar to paint cleanly before opening JSON解析
  vis?.clearSpotlight();
  vis?.step("正在等待第 2 步「模板设计画布」渲染完成…");
  const editorReady = await waitForPlatformRouteReady(TEMPLATE_EDITOR_PATH, {
    visual: vis,
    timeoutMs: VISUAL_NAV_READY_TIMEOUT_MS,
    settleMs: VISUAL_NAV_ARRIVAL_SETTLE_MS,
    arrivalHudLabel: "已进入「模板设计画布」，准备注入全部控件…"
  });
  if (editorReady.aborted) {
    consumePendingTemplateFlow();
    return { ok: false, aborted: true, note: editorReady.note };
  }
  if (!editorReady.ready) {
    consumePendingTemplateFlow();
    return { ok: false, note: editorReady.note };
  }

  // Consuming pending flag before direct injection avoids duplicate handling
  consumePendingTemplateFlow();
  options?.onProgress?.("已进入编辑器，正在通过原生「JSON解析」铺入全部控件…");
  const step2 = await injectTemplateJsonIntoEditor(ir, {
    visual: vis,
    onNonEmptyCanvas: options?.onNonEmptyCanvas
  });
  const mapPrefix = options?.tagMappingNote ? `${options.tagMappingNote}` : "";
  return {
    ok: step2.ok,
    aborted: step2.mode === "cancelled" && Boolean(vis?.aborted),
    note: `${mapPrefix}${step2.note}`
  };
}

async function waitForStep1NextTransition(options?: {
  clearPendingOnError?: boolean;
  signal?: AbortSignal;
}): Promise<{ ok: boolean; aborted?: boolean; advancedToEditor: boolean; note: string }> {
  for (let i = 0; i < 30; i++) {
    if (!(await abortableSleepMs(160, options?.signal))) {
      if (options?.clearPendingOnError) consumePendingTemplateFlow();
      return { ok: false, aborted: true, advancedToEditor: false, note: "已手动停止页面自动操作。" };
    }
    if (readTemplateEditorContext().isEditor) {
      return { ok: true, advancedToEditor: true, note: "基础设置校验通过，已进入「模板设计」编辑器。" };
    }
    const errNode = Array.from(document.querySelectorAll<HTMLElement>(".el-form-item__error")).find(
      (el) => isElementVisible(el) && normalizeText(el.textContent)
    );
    if (errNode && i >= 4) {
      if (options?.clearPendingOnError) consumePendingTemplateFlow();
      return {
        ok: false,
        advancedToEditor: false,
        note: `基础设置未通过平台校验：${normalizeText(errNode.textContent)}（已保留已填内容，修改后可重试）。`
      };
    }
  }

  if (options?.clearPendingOnError) consumePendingTemplateFlow();
  return {
    ok: false,
    advancedToEditor: false,
    note: "已点击「下一步」，但暂未跳转至编辑器（可能正在校验名称或存在必填提示），请留意原页提示。"
  };
}

export function readTemplateStep1FormMeta(): {
  templateName: string;
  templateType: "0" | "1";
  visibility: "0" | "1";
  directoryName: string;
  templateDescription: string;
} {
  const nameItem = findFormItemByLabel("模板名称");
  const templateName = (nameItem?.querySelector<HTMLInputElement>("input")?.value || "").trim();
  const fragBtn = findButtonInContainer(document, "模板片段");
  const templateType: "0" | "1" =
    fragBtn && fragBtn.classList.contains("el-button--primary") ? "1" : "0";
  const visItem = findFormItemByLabel("可见范围");
  const visText = readElSelectDisplayedText(visItem);
  const visibility: "0" | "1" = visText.includes("公开") ? "0" : "1";
  const tagItem = findFormItemByLabel("模板标签");
  const rawTag = readElSelectDisplayedText(tagItem);
  const directoryName = rawTag.replace(/-通用$/, "").trim();
  const descItem = findFormItemByLabel("模板说明");
  const templateDescription = (descItem?.querySelector<HTMLTextAreaElement>("textarea")?.value || "").trim();
  return { templateName, templateType, visibility, directoryName, templateDescription };
}

export async function advanceTemplateStep1ToEditor(): Promise<{
  ok: boolean;
  advancedToEditor: boolean;
  note: string;
}> {
  if (readTemplateEditorContext().isEditor) {
    return { ok: true, advancedToEditor: true, note: "当前已处于「模板设计」编辑器。" };
  }
  if (detectVisibleDraftRecoveryDialog()?.kind === "template_autosave") {
    return {
      ok: false,
      advancedToEditor: false,
      note: "请先选择恢复旧暂存或关闭提示弹窗，再进入第 2 步。"
    };
  }
  const nextBtn = findButtonInContainer(document, "下一步");
  if (!nextBtn || nextBtn.disabled) {
    return {
      ok: false,
      advancedToEditor: false,
      note: "未找到可点击的「下一步」按钮，请检查第 1 步基础设置。"
    };
  }
  nextBtn.click();
  return waitForStep1NextTransition({ clearPendingOnError: false });
}

export interface DetectedDraftRecoveryDialog {
  kind: DraftRecoveryKind;
  signature: string;
  dialogEl: HTMLElement;
  hasTemplateOption: boolean;
  hasFragmentOption: boolean;
  submitType: 0 | 1;
  editTemplateId: string | null;
  datasetName: string;
  createTime: string;
}

function isElDialogTrulyVisible(dialog: HTMLElement): boolean {
  if (!isElementVisible(dialog)) return false;
  const overlay = dialog.closest<HTMLElement>(".el-overlay");
  if (overlay) {
    const cs = window.getComputedStyle(overlay);
    if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) === 0) {
      return false;
    }
  }
  return true;
}

/**
 * Read-only detection for the platform's two Element Plus auto-save recovery modals:
 * 1. `/database-code/create-template-manage` (`autoSaveRecoveryDialog.vue`)
 * 2. `/database-code/create/upload-data` (`发现暂存数据`)
 */
export function detectVisibleDraftRecoveryDialog(): DetectedDraftRecoveryDialog | null {
  const pathname = window.location.pathname;
  const isTplStep1 = readTemplateEditorContext().isStep1;
  const isUploadPage = pathname.includes("/create/upload-data");
  if (!isTplStep1 && !isUploadPage) return null;

  const dialogs = Array.from(document.querySelectorAll<HTMLElement>(".el-dialog"));
  for (const dialog of dialogs) {
    if (!isElDialogTrulyVisible(dialog)) continue;
    const titleText = normalizeText(dialog.querySelector(".el-dialog__title")?.textContent);
    const bodyEl = dialog.querySelector<HTMLElement>(".el-dialog__body") || dialog;
    const rawBody = (bodyEl.innerText || bodyEl.textContent || "").trim();
    const normBody = normalizeText(rawBody);

    if (
      isTplStep1 &&
      (normBody.includes("是否继续创建上次未创建完毕的数据") ||
        Boolean(dialog.querySelector(".recovery-content.simple")))
    ) {
      const hasTemplateOption = Boolean(findButtonInContainer(dialog, "继续创建模板"));
      const hasFragmentOption = Boolean(findButtonInContainer(dialog, "继续创建片段"));
      if (!hasTemplateOption && !hasFragmentOption) continue;
      const params = new URLSearchParams(window.location.search);
      const rawId = (params.get("id") || "").trim();
      const editTemplateId = /^\d{6,30}$/.test(rawId) ? rawId : null;
      const submitType: 0 | 1 = editTemplateId ? 1 : 0;
      return {
        kind: "template_autosave",
        signature: buildDraftRecoverySignature({
          kind: "template_autosave",
          pathname,
          hasTemplateOption,
          hasFragmentOption,
          editTemplateId
        }),
        dialogEl: dialog,
        hasTemplateOption,
        hasFragmentOption,
        submitType,
        editTemplateId,
        datasetName: "",
        createTime: ""
      };
    }

    if (
      isUploadPage &&
      (titleText.includes("发现暂存数据") || normBody.includes("检测到您有未完成的数据填写"))
    ) {
      const hasResume = Boolean(findButtonInContainer(dialog, "继续填写"));
      if (!hasResume) continue;
      const { datasetName, createTime } = parseUploadDraftDialogMeta(rawBody);
      return {
        kind: "upload_form_draft",
        signature: buildDraftRecoverySignature({
          kind: "upload_form_draft",
          pathname,
          datasetName,
          createTime
        }),
        dialogEl: dialog,
        hasTemplateOption: false,
        hasFragmentOption: false,
        submitType: 0,
        editTemplateId: null,
        datasetName,
        createTime
      };
    }
  }

  return null;
}

export async function waitForTemplateDraftRecoveryDialog(
  timeoutMs = 550
): Promise<DetectedDraftRecoveryDialog | null> {
  const existing = detectVisibleDraftRecoveryDialog();
  if (existing?.kind === "template_autosave") return existing;
  const ctx = readTemplateEditorContext();
  if (!ctx.isStep1 || ctx.flowDataKey) return null;
  const params = new URLSearchParams(window.location.search);
  if (params.get("templateId")) return null;

  const deadline = Date.now() + Math.max(0, timeoutMs);
  while (Date.now() < deadline) {
    await sleep(100);
    const hit = detectVisibleDraftRecoveryDialog();
    if (hit?.kind === "template_autosave") return hit;
  }
  return null;
}

export async function triggerDraftRecoveryDialogAction(
  action: "recover_template" | "recover_fragment" | "recover_upload_form" | "dismiss"
): Promise<{
  ok: boolean;
  alreadyClosed?: boolean;
  kind?: DraftRecoveryKind;
  note: string;
}> {
  const detected = detectVisibleDraftRecoveryDialog();
  if (!detected) {
    return {
      ok: false,
      alreadyClosed: true,
      note: "原页面的暂存恢复弹窗已关闭，无需重复操作。"
    };
  }

  const labelMap: Record<typeof action, string> = {
    recover_template: "继续创建模板",
    recover_fragment: "继续创建片段",
    recover_upload_form: "继续填写",
    dismiss: "取消"
  };
  const targetLabel = labelMap[action];
  const btn =
    findButtonInContainer(detected.dialogEl, targetLabel) ||
    (action === "dismiss"
      ? detected.dialogEl.querySelector<HTMLButtonElement>(".el-dialog__headerbtn")
      : null);

  if (!btn || btn.disabled) {
    return {
      ok: false,
      kind: detected.kind,
      note: `未在原弹窗中找到可点击的「${targetLabel}」按钮。`
    };
  }

  btn.click();

  for (let i = 0; i < 22; i++) {
    await sleep(140);
    const stillOpen = detectVisibleDraftRecoveryDialog();
    if (!stillOpen || stillOpen.dialogEl !== detected.dialogEl) {
      await sleep(action === "recover_upload_form" ? 360 : 160);
      if (action === "dismiss") {
        return {
          ok: true,
          kind: detected.kind,
          note: "已关闭暂存提示弹窗（注意：平台不会删除后端暂存记录，下次重新进入本页仍会提示）。"
        };
      }
      if (action === "recover_template") {
        return { ok: true, kind: detected.kind, note: "已触发恢复上次未完成的数据模板暂存。" };
      }
      if (action === "recover_fragment") {
        return { ok: true, kind: detected.kind, note: "已触发恢复上次未完成的模板片段暂存。" };
      }
      return { ok: true, kind: detected.kind, note: "已恢复上次未完成的在线填写暂存数据。" };
    }
  }

  return {
    ok: false,
    kind: detected.kind,
    note: `点击「${targetLabel}」后弹窗仍未关闭，请在原页面确认。`
  };
}

/* ==================== Step 2 Toolbar & Step 3 (/template-rule-config) Continuation ==================== */

const TEMPLATE_RULE_PATH = "/database-code/template-rule-config";

export function scrollTemplatePageToTop(): void {
  try {
    window.scrollTo({ top: 0, behavior: "smooth" });
    for (const sel of [".editor_center_form", ".editor_center", ".editor_center_center_content", ".el-main"]) {
      const el = document.querySelector<HTMLElement>(sel);
      if (el && el.scrollTop > 0) {
        el.scrollTo({ top: 0, behavior: "smooth" });
      }
    }
  } catch {
    // ignore scroll errors
  }
}

function readFlowDraftId(flowDataKey: string | null): string | null {
  const params = new URLSearchParams(window.location.search);
  const fromQuery = (params.get("id") || "").trim();
  if (/^\d{6,30}$/.test(fromQuery)) return fromQuery;
  if (!flowDataKey) return null;
  try {
    const raw = window.sessionStorage.getItem(`template-flow-draft-id:${flowDataKey}`);
    const clean = String(raw || "").replace(/^"+|"+$/g, "").trim();
    return /^\d{6,30}$/.test(clean) ? clean : null;
  } catch {
    return null;
  }
}

export function readTemplateFlowBasicMeta(flowDataKey: string | null): {
  templateName: string;
  templateDescription: string;
  templateType: "0" | "1";
  visibility: "0" | "1";
  directoryId: string;
} | null {
  if (!flowDataKey) return null;
  try {
    const raw = window.sessionStorage.getItem(`template-flow-data:${flowDataKey}`);
    if (!raw) return null;
    const obj = JSON.parse(raw) as Record<string, unknown>;
    if (!obj || typeof obj !== "object") return null;
    const dirIds = Array.isArray(obj.directoryIds) ? obj.directoryIds : [];
    const dirId = String(obj.directoryId || dirIds[0] || "").trim();
    return {
      templateName: typeof obj.templateName === "string" ? obj.templateName.trim() : "",
      templateDescription: typeof obj.templateDescription === "string" ? obj.templateDescription.trim() : "",
      templateType: String(obj.templateType || "0") === "1" ? "1" : "0",
      visibility: String(obj.visibility || "1") === "0" ? "0" : "1",
      directoryId: dirId
    };
  } catch {
    return null;
  }
}

const readFlowBasicMeta = readTemplateFlowBasicMeta;

function extractVisibleValidationError(): string | null {
  const errBox = document.querySelector<HTMLElement>(".el-message-box.error-dialog");
  if (errBox && isElementVisible(errBox)) {
    const title = normalizeText(errBox.querySelector(".el-message-box__title")?.textContent);
    const body = normalizeText(errBox.querySelector(".el-message-box__message")?.textContent).slice(0, 220);
    return [title, body].filter(Boolean).join("：") || "存在表单验证错误，请查看原页弹窗并定位修正。";
  }
  const toasts = Array.from(
    document.querySelectorAll<HTMLElement>(".el-message--error, .el-message--warning")
  ).filter(isElementVisible);
  if (toasts.length > 0) {
    const lastText = normalizeText(toasts[toasts.length - 1].textContent);
    if (lastText) return lastText.slice(0, 220);
  }
  return null;
}

export function detectVisibleTemplateSuccessDialog(): { open: boolean; message: string } {
  const dialogs = Array.from(document.querySelectorAll<HTMLElement>(".el-dialog")).filter(isElementVisible);
  for (const d of dialogs) {
    const text = normalizeText(d.textContent);
    if (
      text.includes("再次创建") &&
      text.includes("去查看") &&
      (text.includes("模板提交成功") ||
        text.includes("模板修改成功") ||
        text.includes("提交成功") ||
        text.includes("编辑成功"))
    ) {
      const msg = text.includes("模板修改成功")
        ? "模板修改成功"
        : text.includes("模板提交成功")
          ? "模板提交成功"
          : text.includes("编辑成功")
            ? "模板片段编辑成功"
            : "模板片段提交成功";
      return { open: true, message: msg };
    }
  }
  return { open: false, message: "" };
}

export function closeTemplateSuccessDialogIfOpen(): void {
  const dialogs = Array.from(document.querySelectorAll<HTMLElement>(".el-dialog")).filter(isElementVisible);
  for (const d of dialogs) {
    const text = normalizeText(d.textContent);
    if (text.includes("再次创建") && text.includes("去查看")) {
      const closeBtn = d.querySelector<HTMLButtonElement>(".el-dialog__headerbtn");
      closeBtn?.click();
    }
  }
}

export function readTemplateRuleConfigContext(): {
  isRulePage: boolean;
  flowDataKey: string | null;
  wholeTemplateChecked: boolean;
  checkedFieldRuleCount: number;
  isUpdateMode: boolean;
  draftId: string | null;
  hasFlowMeta: boolean;
  templateName: string;
  visibility: "0" | "1";
  directoryId: string;
} {
  const path = window.location.pathname.replace(/\/+$/, "");
  const isRulePage = path === TEMPLATE_RULE_PATH;
  const params = new URLSearchParams(window.location.search);
  const flowDataKey = params.get("flowDataKey");
  if (!isRulePage) {
    return {
      isRulePage: false,
      flowDataKey,
      wholeTemplateChecked: false,
      checkedFieldRuleCount: 0,
      isUpdateMode: false,
      draftId: null,
      hasFlowMeta: false,
      templateName: "",
      visibility: "1",
      directoryId: ""
    };
  }
  const wholeChecked = Boolean(document.querySelector(".tips-all .el-checkbox.is-checked"));
  const fieldChecked = document.querySelectorAll(
    ".editor_center_center_content .el-checkbox.is-checked"
  ).length;
  const isUpdateMode = Boolean(
    (params.get("id") || "").trim() || findButtonInContainer(document, "更新")
  );
  const meta = readFlowBasicMeta(flowDataKey);
  return {
    isRulePage: true,
    flowDataKey,
    wholeTemplateChecked: wholeChecked,
    checkedFieldRuleCount: fieldChecked,
    isUpdateMode,
    draftId: readFlowDraftId(flowDataKey),
    hasFlowMeta: Boolean(meta),
    templateName: meta?.templateName || "",
    visibility: meta?.visibility || "1",
    directoryId: meta?.directoryId || ""
  };
}

export function hasEditorSaveDraftButton(): boolean {
  const btn = findButtonInContainer(document, "暂存");
  return Boolean(btn && isElementVisible(btn));
}

export function readCurrentEditorDraftId(): string | null {
  const flowDataKey = new URLSearchParams(window.location.search).get("flowDataKey");
  return readFlowDraftId(flowDataKey);
}

export async function triggerTemplateEditorAction(
  action: "preview" | "save_draft" | "next" | "submit_fragment"
): Promise<{
  ok: boolean;
  enteredRulePage?: boolean;
  submitted?: boolean;
  draftId?: string | null;
  flowDataKey?: string | null;
  note: string;
}> {
  const ctx = readTemplateEditorContext();
  if (!ctx.isEditor) {
    return { ok: false, note: "当前不在第 2 步「模板设计」编辑器页面。" };
  }

  if (action === "next" || action === "submit_fragment") {
    if (ctx.widgetCount === 0) {
      return {
        ok: false,
        note: "当前画布尚无任何控件，无法继续。请先让 AI 设计并填入字段，或在左侧拖入控件后再试。"
      };
    }
    if (ctx.missingSections.length > 0) {
      return {
        ok: false,
        note: `以下必填区域尚无控件：${ctx.missingSections.join("、")}。请先补齐后再${action === "submit_fragment" ? "提交" : "进入第 3 步"}。`
      };
    }
  }

  const labelMap = {
    preview: "预览",
    save_draft: "暂存",
    next: "下一步",
    submit_fragment: "提交"
  } as const;
  const targetLabel = labelMap[action];
  const btn = findButtonInContainer(document, targetLabel);
  if (!btn || !isElementVisible(btn)) {
    return {
      ok: false,
      note:
        action === "save_draft"
          ? "当前处于已有模板的编辑模式，平台工具栏未提供「暂存」按钮。"
          : `未在编辑器顶部工具栏找到「${targetLabel}」按钮。`
    };
  }
  if (btn.disabled) {
    return { ok: false, note: `「${targetLabel}」正在处理中，请稍候。` };
  }

  const preDraftId = readFlowDraftId(ctx.flowDataKey);
  scrollTemplatePageToTop();
  btn.click();

  if (action === "preview") {
    for (let i = 0; i < 18; i++) {
      await sleep(120);
      const opened = Array.from(document.querySelectorAll<HTMLElement>(".el-dialog")).some(
        (d) => isElementVisible(d) && normalizeText(d.querySelector(".el-dialog__title")?.textContent).includes("模板预览")
      );
      if (opened) {
        return { ok: true, note: "已打开「模板预览」弹窗，查看完毕点弹窗右上角或「关闭」即可。" };
      }
      const err = extractVisibleValidationError();
      if (err) return { ok: false, note: err };
    }
    return { ok: true, note: "已触发「预览」，请留意原页弹窗。" };
  }

  if (action === "save_draft") {
    for (let i = 0; i < 38; i++) {
      await sleep(150);
      const okToast = Array.from(document.querySelectorAll<HTMLElement>(".el-message--success")).find(
        (el) => isElementVisible(el) && normalizeText(el.textContent).includes("暂存成功")
      );
      if (okToast) {
        const savedId = readFlowDraftId(ctx.flowDataKey) || preDraftId;
        return {
          ok: true,
          draftId: savedId,
          flowDataKey: ctx.flowDataKey,
          note: savedId
            ? `已暂存为云端草稿（templateId: ${savedId}），可在「我的模板 / 模板片段」中随时继续编辑。`
            : "已暂存为云端草稿，可在个人中心随时继续编辑。"
        };
      }
      const err = extractVisibleValidationError();
      if (err) return { ok: false, note: err };
    }
    return { ok: false, note: "等待「暂存」响应超时，请查看原页顶部提示或网络状态。" };
  }

  if (action === "next") {
    for (let i = 0; i < 32; i++) {
      await sleep(150);
      const ruleCtx = readTemplateRuleConfigContext();
      if (ruleCtx.isRulePage) {
        scrollTemplatePageToTop();
        return {
          ok: true,
          enteredRulePage: true,
          draftId: ruleCtx.draftId || preDraftId,
          flowDataKey: ruleCtx.flowDataKey || ctx.flowDataKey,
          note: "已进入第 3 步「数据量规则配置」。"
        };
      }
      const err = extractVisibleValidationError();
      if (err) return { ok: false, note: err };
    }
    return { ok: false, note: "点击「下一步」后暂未跳转到规则配置页，请查看原页提示。" };
  }

  // submit_fragment (editorType === "1" submits straight from Step 2)
  for (let i = 0; i < 48; i++) {
    await sleep(160);
    const succ = detectVisibleTemplateSuccessDialog();
    if (succ.open) {
      return {
        ok: true,
        submitted: true,
        draftId: readFlowDraftId(ctx.flowDataKey) || preDraftId,
        note: `${succ.message}！`
      };
    }
    const err = extractVisibleValidationError();
    if (err) return { ok: false, note: err };
  }
  return { ok: false, note: "等待「提交」结果超时，请查看原页弹窗或前往「我的模板片段」核实。" };
}

function findVisibleDataSimulationDialog(): HTMLElement | null {
  const dialogs = Array.from(document.querySelectorAll<HTMLElement>(".el-dialog")).filter(isElDialogTrulyVisible);
  for (let i = dialogs.length - 1; i >= 0; i--) {
    const d = dialogs[i];
    const title = normalizeText(d.querySelector(".el-dialog__title")?.textContent);
    if (title.includes("数据模拟") || Boolean(d.querySelector(".preview_stats"))) {
      return d;
    }
  }
  return null;
}

function resolveSimulationControlMeta(
  el: HTMLElement,
  dialogEl: HTMLElement
): { label: string; rowIndex: number } {
  // 1. Inside an Element Plus table cell (TableRender)
  const td = el.closest<HTMLTableCellElement>("td");
  const tr = td?.closest<HTMLTableRowElement>("tr");
  const table = tr?.closest<HTMLElement>(".el-table");
  if (td && tr && table && dialogEl.contains(table)) {
    const tbody = tr.parentElement;
    const rows = tbody ? Array.from(tbody.querySelectorAll<HTMLTableRowElement>(":scope > tr")) : [];
    const rowIndex = Math.max(0, rows.indexOf(tr));
    const cells = Array.from(tr.children);
    const colIndex = cells.indexOf(td);
    let label = "";
    if (colIndex >= 0) {
      const headers = Array.from(table.querySelectorAll<HTMLElement>("thead th"));
      label = normalizeText(headers[colIndex]?.textContent);
    }
    return { label, rowIndex };
  }

  // 2. Non-table control (ArrayRender / containerRender / top-level widget)
  let rowIndex = 0;
  const arrayHost = el.closest<HTMLElement>(".array-render");
  if (arrayHost && dialogEl.contains(arrayHost)) {
    const contentBox = arrayHost.querySelector<HTMLElement>(":scope > .array-render-content");
    if (contentBox) {
      const directKids = Array.from(contentBox.children);
      const itemIdx = directKids.findIndex((kid) => kid.contains(el));
      if (itemIdx >= 0) rowIndex = itemIdx;
    }
  }

  const formItem = el.closest<HTMLElement>(".el-form-item");
  let label = normalizeText(formItem?.querySelector(".el-form-item__label, label")?.textContent);
  if (!label) {
    // Platform ReaderBock renders field titles inside `.stats-form > .editor-name`
    const statsForm = el.closest<HTMLElement>(".stats-form");
    label = normalizeText(
      statsForm?.querySelector(":scope > .editor-name, .editor-name")?.textContent
    );
  }
  if (!label) {
    const blockWrap = el.closest<HTMLElement>(".reader-bock, .render-item, .form-item, .el-col");
    label = normalizeText(
      blockWrap?.querySelector(".editor-name, .reader-label, .field-label, .label, .title, label")?.textContent
    );
  }
  return { label: label.replace(/^\*+\s*/, "").trim(), rowIndex };
}

/**
 * Automatically populates the Step 3「数据模拟」dialog with realistic local semantic mock data:
 * - Expands every visible array/table「添加一项」footer to 2 rows (handling nested containers up to 3 passes)
 * - Walks all visible controls in natural top-to-bottom visual order at ~240ms/field with blue spotlight:
 *   MathSegmentField (`contenteditable="true"`), RangeType, NumberType, el-select, el-radio-group, input/textarea
 * - Strictly skips `<input type="file">` controls so zero dummy uploads ever hit `/common/upload`
 * - Scrolls back to top, reads live `本条数据的数据量为: N`, and spotlights the stats header bar.
 */
async function populateDataSimulationDialog(
  dialogEl: HTMLElement,
  options: {
    hasAnyRuleChecked: boolean;
    visual?: VisualTaskHandle;
  }
): Promise<{
  ok: boolean;
  aborted?: boolean;
  tone: "ok" | "warn";
  count: number | null;
  addedItems: number;
  filledControls: number;
  skippedUploadControls: number;
  note: string;
}> {
  const vis = options.visual;
  const footerClicks = new WeakMap<HTMLElement, number>();
  let addedItems = 0;
  const MAX_TOTAL_ADDS = 24;

  // Phase A: Expand every visible `.array-render-footer` ("添加一项") to SIMULATION_DEFAULT_ROWS (2 items)
  vis?.step("正在自动添加模拟记录（每个数组/表格 2 条）…");
  for (let pass = 0; pass < 3 && addedItems < MAX_TOTAL_ADDS; pass++) {
    if (vis?.aborted) {
      return { ok: false, aborted: true, tone: "warn", count: null, addedItems, filledControls: 0, skippedUploadControls: 0, note: "已手动停止数据模拟填数。" };
    }
    const footers = Array.from(dialogEl.querySelectorAll<HTMLElement>(".array-render-footer")).filter(
      (el) => isElementVisible(el) && normalizeText(el.textContent).includes("添加一项")
    );
    let clickedAnyInPass = false;
    for (const footer of footers) {
      if (vis?.aborted) {
        return { ok: false, aborted: true, tone: "warn", count: null, addedItems, filledControls: 0, skippedUploadControls: 0, note: "已手动停止数据模拟填数。" };
      }
      const already = footerClicks.get(footer) || 0;
      const needed = Math.min(SIMULATION_DEFAULT_ROWS - already, MAX_TOTAL_ADDS - addedItems);
      for (let k = 0; k < needed; k++) {
        if (vis && !(await vis.spotlight(footer, `正在添加第 ${already + k + 1} 条模拟记录…`, 30))) {
          return { ok: false, aborted: true, tone: "warn", count: null, addedItems, filledControls: 0, skippedUploadControls: 0, note: "已手动停止数据模拟填数。" };
        }
        footer.click();
        footerClicks.set(footer, (footerClicks.get(footer) || 0) + 1);
        addedItems++;
        clickedAnyInPass = true;
        if (vis) {
          if (!(await vis.pause(SIMULATION_ADD_ROW_DELAY_MS))) {
            return { ok: false, aborted: true, tone: "warn", count: null, addedItems, filledControls: 0, skippedUploadControls: 0, note: "已手动停止数据模拟填数。" };
          }
        } else {
          await sleep(SIMULATION_ADD_ROW_DELAY_MS);
        }
      }
    }
    if (!clickedAnyInPass) break;
    await sleep(110);
  }

  if (vis?.aborted) {
    return { ok: false, aborted: true, tone: "warn", count: null, addedItems, filledControls: 0, skippedUploadControls: 0, note: "已手动停止数据模拟填数。" };
  }

  // Phase B: Fill all visible local controls in natural top-to-bottom document order (~240ms/field)
  const skippedUploadControls = Array.from(dialogEl.querySelectorAll<HTMLInputElement>('input[type="file"]')).filter(
    (inp) => {
      const host = inp.closest<HTMLElement>(".el-upload, .RangeType, .reader-bock") || inp.parentElement;
      return Boolean(host && isElementVisible(host));
    }
  ).length;

  const handled = new WeakSet<Element>();
  let filledControls = 0;

  const scrollSimulationContainerToElement = (targetEl: Element) => {
    try {
      const overlayScroller = dialogEl.closest<HTMLElement>(".el-overlay-dialog");
      const bodyScroller = dialogEl.querySelector<HTMLElement>(".el-dialog__body");
      const scroller =
        overlayScroller && overlayScroller.scrollHeight > overlayScroller.clientHeight + 8
          ? overlayScroller
          : bodyScroller && bodyScroller.scrollHeight > bodyScroller.clientHeight + 8
            ? bodyScroller
            : null;
      if (scroller) {
        const sRect = scroller.getBoundingClientRect();
        const eRect = targetEl.getBoundingClientRect();
        if (eRect.top < sRect.top + 48 || eRect.bottom > sRect.bottom - 48) {
          const delta = eRect.top - sRect.top - Math.max(80, sRect.height * 0.35);
          scroller.scrollTo({ top: Math.max(0, scroller.scrollTop + delta), behavior: "smooth" });
        }
      }
    } catch {
      // ignore scroll fallback failure
    }
  };

  // Bounded outer convergence loop (up to 3 passes): selecting a Generator (t=10) or Array -> Generator -> Table
  // branch mounts nested `.array-render-footer` ("添加一项") buttons & child controls that later passes pick up.
  for (let sweep = 0; sweep < 3; sweep++) {
    const addedBeforeSweep = addedItems;
    if (sweep > 0) {
      // Expand any newly mounted nested `.array-render-footer` buttons unlocked by Generator branches
      const newFooters = Array.from(dialogEl.querySelectorAll<HTMLElement>(".array-render-footer")).filter(
        (el) => isElementVisible(el) && normalizeText(el.textContent).includes("添加一项") && (footerClicks.get(el) || 0) === 0
      );
      for (const footer of newFooters) {
        if (addedItems >= MAX_TOTAL_ADDS) break;
        if (vis?.aborted) {
          return { ok: false, aborted: true, tone: "warn", count: null, addedItems, filledControls, skippedUploadControls, note: "已手动停止数据模拟填数。" };
        }
        const needed = Math.min(SIMULATION_DEFAULT_ROWS, MAX_TOTAL_ADDS - addedItems);
        for (let k = 0; k < needed; k++) {
          if (vis && !(await vis.spotlight(footer, `正在展开分支模拟记录第 ${k + 1} 条…`, 30))) {
            return { ok: false, aborted: true, tone: "warn", count: null, addedItems, filledControls, skippedUploadControls, note: "已手动停止数据模拟填数。" };
          }
          footer.click();
          footerClicks.set(footer, (footerClicks.get(footer) || 0) + 1);
          addedItems++;
          if (!(await abortableSleepMs(SIMULATION_ADD_ROW_DELAY_MS, vis?.signal))) {
            return { ok: false, aborted: true, tone: "warn", count: null, addedItems, filledControls, skippedUploadControls, note: "已手动停止数据模拟填数。" };
          }
        }
      }
    }

    const candidates = Array.from(
      dialogEl.querySelectorAll<HTMLElement>(
        '.RangeType, .el-select, .el-radio-group, .math-segment-field__content[contenteditable="true"], input, textarea'
      )
    );
    const filledBeforeSweep = filledControls;

    for (const el of candidates) {
      if (vis?.aborted) {
        return { ok: false, aborted: true, tone: "warn", count: null, addedItems, filledControls, skippedUploadControls, note: "已手动停止数据模拟填数。" };
      }
      if (handled.has(el) || !isElementVisible(el)) continue;
      scrollSimulationContainerToElement(el);

      // 1) `.RangeType` (covers UploadFileRender [skip!], RangeType [2 inputs], and NumberType [1 ElInputNumber])
      if (el.classList.contains("RangeType")) {
        handled.add(el);
        el.querySelectorAll("input, textarea, .el-select, .math-segment-field__content").forEach((c) => handled.add(c));
        if (el.querySelector('input[type="file"]')) continue;
        const inputs = Array.from(el.querySelectorAll<HTMLInputElement>("input")).filter(
          (inp) => inp.type !== "file" && !inp.disabled && isElementVisible(inp)
        );
        if (inputs.length === 0) continue;

        const { label, rowIndex } = resolveSimulationControlMeta(el, dialogEl);
        const displayName = label || (inputs.length >= 2 ? "范围" : "数值");
        if (vis && !(await vis.spotlight(el, `填入「${displayName}」…`, 20))) {
          return { ok: false, aborted: true, tone: "warn", count: null, addedItems, filledControls, skippedUploadControls, note: "已手动停止数据模拟填数。" };
        }

        if (inputs.length >= 2) {
          const isErr = normalizeText(el.textContent).includes("±");
          const v0 = generateMockValueForField({
            label,
            placeholder: inputs[0].placeholder,
            inputKind: "range",
            rowIndex,
            rangeSlot: isErr ? "val" : "low"
          });
          const v1 = generateMockValueForField({
            label,
            placeholder: inputs[1].placeholder,
            inputKind: "range",
            rowIndex,
            rangeSlot: isErr ? "err" : "high"
          });
          setVueReactiveTextValue(inputs[0], v0);
          setVueReactiveTextValue(inputs[1], v1);
          filledControls += 2;
          if (vis && !(await vis.hold(el, `已填入「${displayName}」：${v0} ${isErr ? "±" : "~"} ${v1}`, SIMULATION_FIELD_HOLD_MS))) {
            return { ok: false, aborted: true, tone: "warn", count: null, addedItems, filledControls, skippedUploadControls, note: "已手动停止数据模拟填数。" };
          }
        } else {
          const numVal = generateMockValueForField({
            label,
            placeholder: inputs[0].placeholder,
            inputKind: "number",
            rowIndex
          });
          setVueReactiveTextValue(inputs[0], numVal);
          filledControls++;
          if (vis && !(await vis.hold(el, `已填入「${displayName}」：${numVal}`, SIMULATION_FIELD_HOLD_MS))) {
            return { ok: false, aborted: true, tone: "warn", count: null, addedItems, filledControls, skippedUploadControls, note: "已手动停止数据模拟填数。" };
          }
        }
        continue;
      }

      // 2) `.el-select` dropdown
      if (el.classList.contains("el-select")) {
        handled.add(el);
        el.querySelectorAll("input").forEach((inp) => handled.add(inp));
        if (el.classList.contains("is-disabled")) continue;
        const { label, rowIndex } = resolveSimulationControlMeta(el, dialogEl);
        const displayName = label || "候选项";
        if (vis && !(await vis.spotlight(el, `选择「${displayName}」…`, 20))) {
          return { ok: false, aborted: true, tone: "warn", count: null, addedItems, filledControls, skippedUploadControls, note: "已手动停止数据模拟填数。" };
        }

        const trigger = el.querySelector<HTMLElement>(".el-select__wrapper") || el;
        trigger.click();
        let pickedLabel = "";
        for (let attempt = 0; attempt < 6; attempt++) {
          if (!(await abortableSleepMs(55, vis?.signal))) {
            return { ok: false, aborted: true, tone: "warn", count: null, addedItems, filledControls, skippedUploadControls, note: "已手动停止数据模拟填数。" };
          }
          const poppers = getVisiblePoppers();
          for (let p = poppers.length - 1; p >= 0; p--) {
            const items = Array.from(poppers[p].querySelectorAll<HTMLElement>(".el-select-dropdown__item")).filter(
              (it) => !it.classList.contains("is-disabled") && isElementVisible(it)
            );
            if (items.length > 0) {
              const target = items[rowIndex % Math.min(items.length, 3)] || items[0];
              pickedLabel = normalizeText(target.textContent);
              target.click();
              filledControls++;
              break;
            }
          }
          if (pickedLabel) break;
        }
        if (!pickedLabel) {
          dialogEl.click();
        } else if (vis && !(await vis.hold(el, `已选「${displayName}」：${pickedLabel.slice(0, 18)}`, SIMULATION_FIELD_HOLD_MS))) {
          return { ok: false, aborted: true, tone: "warn", count: null, addedItems, filledControls, skippedUploadControls, note: "已手动停止数据模拟填数。" };
        }
        continue;
      }

      // 3) `.el-radio-group`
      if (el.classList.contains("el-radio-group")) {
        handled.add(el);
        el.querySelectorAll("input").forEach((inp) => handled.add(inp));
        if (el.querySelector(".el-radio.is-checked")) continue;
        const firstRadio = Array.from(el.querySelectorAll<HTMLElement>(".el-radio")).find(
          (r) => !r.classList.contains("is-disabled") && isElementVisible(r)
        );
        if (!firstRadio) continue;
        const { label } = resolveSimulationControlMeta(el, dialogEl);
        if (vis && !(await vis.spotlight(firstRadio, `选择「${label || "单选项"}」…`, 20))) {
          return { ok: false, aborted: true, tone: "warn", count: null, addedItems, filledControls, skippedUploadControls, note: "已手动停止数据模拟填数。" };
        }
        firstRadio.click();
        filledControls++;
        if (vis && !(await vis.hold(firstRadio, `已选「${label || "单选项"}」：${normalizeText(firstRadio.textContent).slice(0, 16)}`, SIMULATION_FIELD_HOLD_MS))) {
          return { ok: false, aborted: true, tone: "warn", count: null, addedItems, filledControls, skippedUploadControls, note: "已手动停止数据模拟填数。" };
        }
        continue;
      }

      // 4) Platform `MathSegmentField` rich-text string control (`.math-segment-field__content[contenteditable="true"]`)
      if (el.classList.contains("math-segment-field__content")) {
        const rootWrap = el.closest<HTMLElement>(".math-segment-field");
        if (rootWrap?.classList.contains("math-segment-field--disabled")) continue;
        const { label, rowIndex } = resolveSimulationControlMeta(el, dialogEl);
        const displayName = label || "文本字段";
        const ringEl = rootWrap || el;
        const mockVal = generateMockValueForField({
          label,
          placeholder: el.getAttribute("data-placeholder") || "",
          inputKind: "text",
          rowIndex
        });
        if (vis && !(await vis.spotlight(ringEl, `填入「${displayName}」…`, 20))) {
          return { ok: false, aborted: true, tone: "warn", count: null, addedItems, filledControls, skippedUploadControls, note: "已手动停止数据模拟填数。" };
        }
        setEditableControlValue(el, mockVal);
        handled.add(el);
        filledControls++;
        if (vis && !(await vis.hold(ringEl, `已填入「${displayName}」：${mockVal.slice(0, 20)}`, SIMULATION_FIELD_HOLD_MS))) {
          return { ok: false, aborted: true, tone: "warn", count: null, addedItems, filledControls, skippedUploadControls, note: "已手动停止数据模拟填数。" };
        }
        continue;
      }

      // 5) Standard `<input>` / `<textarea>` (strictly skipping file/hidden/checkbox/radio/select inputs)
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
        if (el.disabled) continue;
        if (el instanceof HTMLInputElement) {
          const t = (el.type || "text").toLowerCase();
          if (t === "file" || t === "hidden" || t === "checkbox" || t === "radio" || t === "button" || t === "submit") {
            continue;
          }
        }
        if (el.closest(".el-select")) continue;
        if (el.readOnly && !el.closest(".el-date-editor")) continue;

        const { label, rowIndex } = resolveSimulationControlMeta(el, dialogEl);
        const displayName = label || "字段";
        const inputKind: MockFieldInputKind =
          el instanceof HTMLTextAreaElement
            ? "textarea"
            : el.closest(".el-date-editor")
              ? "date"
              : (el instanceof HTMLInputElement && el.type === "number") || Boolean(el.closest(".el-input-number"))
                ? "number"
                : "text";
        const mockVal = generateMockValueForField({
          label,
          placeholder: el.placeholder,
          inputKind,
          rowIndex
        });
        if (vis && !(await vis.spotlight(el, `填入「${displayName}」…`, 20))) {
          return { ok: false, aborted: true, tone: "warn", count: null, addedItems, filledControls, skippedUploadControls, note: "已手动停止数据模拟填数。" };
        }
        setVueReactiveTextValue(el, mockVal);
        handled.add(el);
        filledControls++;
        if (vis && !(await vis.hold(el, `已填入「${displayName}」：${mockVal.slice(0, 20)}`, SIMULATION_FIELD_HOLD_MS))) {
          return { ok: false, aborted: true, tone: "warn", count: null, addedItems, filledControls, skippedUploadControls, note: "已手动停止数据模拟填数。" };
        }
      }
    }

    if (filledControls === filledBeforeSweep && addedItems === addedBeforeSweep) break;
    if (!(await abortableSleepMs(120, vis?.signal))) {
      return { ok: false, aborted: true, tone: "warn", count: null, addedItems, filledControls, skippedUploadControls, note: "已手动停止数据模拟填数。" };
    }
  }

  // Phase C: Scroll dialog back to top, let Vue deep-watch recompute `N.value`, and spotlight stats header
  const scrollHost = dialogEl.querySelector<HTMLElement>(".el-dialog__body") || dialogEl;
  scrollHost.scrollTo?.({ top: 0, behavior: "smooth" });
  if (!(await abortableSleepMs(240, vis?.signal))) {
    return { ok: false, aborted: true, tone: "warn", count: null, addedItems, filledControls, skippedUploadControls, note: "已手动停止数据模拟填数。" };
  }
  const statsBox = dialogEl.querySelector<HTMLElement>(".preview_stats");
  const titleText = normalizeText(dialogEl.querySelector(".preview_stats_item_title")?.textContent);
  const modeText = normalizeText(dialogEl.querySelector(".preview_stats_item_detail .stats-mode")?.textContent);
  const { count, modeLabel } = parseSimulationStatsHeader(titleText, modeText);
  const summary = formatSimulationOutcomeSummary({
    addedItems,
    filledControls,
    skippedUploadControls,
    count,
    modeLabel,
    hasAnyRuleChecked: options.hasAnyRuleChecked
  });

  if (statsBox && vis) {
    await vis.spotlight(
      statsBox,
      count !== null
        ? `模拟验算结果：本条数据的数据量为 ${count}`
        : "模拟数据已填充完成",
      VISUAL_PRE_SUBMIT_DELAY_MS
    );
  }

  return {
    ok: true,
    tone: summary.tone,
    count,
    addedItems,
    filledControls,
    skippedUploadControls,
    note: summary.message
  };
}

export async function triggerTemplateRuleAction(
  action: "check_whole" | "simulate" | "back" | "submit",
  options?: { visual?: VisualTaskHandle }
): Promise<{
  ok: boolean;
  aborted?: boolean;
  tone?: "ok" | "warn";
  wholeTemplateChecked?: boolean;
  returnedToEditor?: boolean;
  submitted?: boolean;
  simulatedCount?: number | null;
  draftId?: string | null;
  note: string;
}> {
  const ctx = readTemplateRuleConfigContext();
  if (!ctx.isRulePage) {
    return { ok: false, note: "当前不在第 3 步「数据量规则配置」页面。" };
  }

  if (action === "check_whole") {
    const box = document.querySelector<HTMLElement>(".tips-all .el-checkbox");
    if (!box) {
      return { ok: false, note: "未在原页找到「按整个模板计入」复选框，请在页面中央手动勾选。" };
    }
    const already = box.classList.contains("is-checked");
    if (!already) {
      const clickTarget = box.querySelector<HTMLElement>(".el-checkbox__input, input") || box;
      clickTarget.click();
      await sleep(160);
    }
    const nowChecked = box.classList.contains("is-checked");
    return {
      ok: nowChecked,
      wholeTemplateChecked: nowChecked,
      note: nowChecked
        ? "已勾选「按整个模板计入」（每条数据记录计为 1 条数据量），现在可以点击「创建并提交模板」。"
        : "未能切换「按整个模板计入」复选框，请在原页手动勾选。"
    };
  }

  if (action === "simulate") {
    const vis = options?.visual;
    const btn = findButtonInContainer(document, "模拟");
    if (!btn) return { ok: false, note: "未在工具栏找到「模拟」按钮。" };
    const hasAnyRuleChecked = ctx.wholeTemplateChecked || ctx.checkedFieldRuleCount > 0;
    scrollTemplatePageToTop();
    if (vis && !(await vis.spotlight(btn, "正在打开「数据模拟」弹窗…", VISUAL_FOCUS_PRE_DELAY_MS))) {
      return { ok: false, aborted: true, note: "已手动停止数据模拟。" };
    }
    btn.click();

    let simDialog: HTMLElement | null = null;
    for (let i = 0; i < 30; i++) {
      if (vis?.aborted) {
        return { ok: false, aborted: true, note: "已手动停止数据模拟。" };
      }
      await sleep(100);
      simDialog = findVisibleDataSimulationDialog();
      if (simDialog) break;
    }
    if (!simDialog) {
      return { ok: true, tone: "warn", note: "已触发「数据模拟」，但暂未检测到弹窗渲染，请在原页面核验。" };
    }
    await sleep(140);
    const simRes = await populateDataSimulationDialog(simDialog, {
      hasAnyRuleChecked,
      visual: vis
    });
    return {
      ok: simRes.ok,
      aborted: simRes.aborted,
      tone: simRes.tone,
      simulatedCount: simRes.count,
      note: simRes.note
    };
  }

  if (action === "back") {
    const btn = findButtonInContainer(document, "返回");
    if (!btn) return { ok: false, note: "未在工具栏找到「返回」按钮。" };
    btn.click();
    for (let i = 0; i < 24; i++) {
      await sleep(150);
      if (readTemplateEditorContext().isEditor) {
        return { ok: true, returnedToEditor: true, note: "已返回第 2 步「模板设计」画布，原有控件已保留。" };
      }
    }
    return { ok: false, note: "点击「返回」后暂未回到编辑器，请检查原页状态。" };
  }

  // submit ("创建" or "更新") — capture pre-submit draftId because platform clears sessionStorage on success
  const preDraftId = ctx.draftId;
  const submitBtn = findButtonInContainer(document, ctx.isUpdateMode ? "更新" : "创建") ||
    findButtonInContainer(document, "创建") ||
    findButtonInContainer(document, "更新");
  if (!submitBtn) {
    return { ok: false, note: "未在工具栏找到「创建 / 更新」提交按钮。" };
  }
  if (submitBtn.disabled) {
    return { ok: false, note: "正在提交中，请稍候。" };
  }
  scrollTemplatePageToTop();
  submitBtn.click();

  for (let i = 0; i < 52; i++) {
    await sleep(160);
    const succ = detectVisibleTemplateSuccessDialog();
    if (succ.open) {
      return {
        ok: true,
        submitted: true,
        draftId: preDraftId,
        note: `${succ.message}！`
      };
    }
    const err = extractVisibleValidationError();
    if (err) {
      return { ok: false, note: err };
    }
  }
  return { ok: false, note: "等待提交响应超时，请查看原页弹窗或前往「我的模板」确认是否已创建成功。" };
}

/**
 * Reads URL query and currently rendered labels from `/database-code/create/create-data-set`.
 */
export function readDatasetCreatePageContext(): {
  isCreateDatasetPage: boolean;
  templateId: string;
  directoryId: string;
  templateName: string;
  directoryName: string;
} {
  const path = window.location.pathname.replace(/\/+$/, "");
  const isCreateDatasetPage = path === "/database-code/create/create-data-set";
  if (!isCreateDatasetPage) {
    return {
      isCreateDatasetPage: false,
      templateId: "",
      directoryId: "",
      templateName: "",
      directoryName: ""
    };
  }
  const params = new URLSearchParams(window.location.search);
  const rawTpl = (params.get("templateId") || "").trim();
  const templateId = /^\d{6,30}$/.test(rawTpl) ? rawTpl : "";
  const rawDir = (params.get("directoryIds") || params.get("directoryId") || "").split(",")[0]?.trim() || "";
  const directoryId = /^\d{1,30}$/.test(rawDir) ? rawDir : "";
  const readSelectedLabel = (label: string): string => {
    const item = findFormItemByLabel(label);
    if (!item) return "";
    const txt = readElSelectDisplayedText(item);
    return txt.startsWith("请选择") ? "" : txt;
  };
  return {
    isCreateDatasetPage: true,
    templateId,
    directoryId,
    templateName: readSelectedLabel("选择模板"),
    directoryName: stripTemplateTagSuffix(readSelectedLabel("模板标签"))
  };
}

export interface DatasetFormFieldCheck {
  key: string;
  label: string;
  required: boolean;
  ok: boolean;
  displayed: string;
  expected: string;
}

export interface DatasetFormVerificationResult {
  allRequiredOk: boolean;
  allOk: boolean;
  checks: DatasetFormFieldCheck[];
  missingRequired: DatasetFormFieldCheck[];
  missingOptional: DatasetFormFieldCheck[];
}

function readFormItemTagLabels(formItem: HTMLElement | null): string[] {
  if (!formItem) return [];
  return Array.from(formItem.querySelectorAll<HTMLElement>(".el-tag"))
    .map((t) => normalizeText(t.textContent))
    .filter(Boolean);
}

/**
 * Reads the live `/database-code/create/create-data-set` DOM and verifies every field
 * in `ir` is visibly populated on screen (preventing the "blank on screen yet created via API" illusion).
 */
export function verifyDatasetCreateFormDomState(ir: DatasetDesignDraftIR): DatasetFormVerificationResult {
  const checks: DatasetFormFieldCheck[] = [];

  const nameItem = findFormItemByLabel("数据集名称");
  const nameVal = normalizeText(nameItem?.querySelector<HTMLInputElement>("input")?.value || "");
  const expectedName = normalizeText(ir.datasetName).slice(0, 200);
  checks.push({
    key: "datasetName",
    label: "数据集名称",
    required: true,
    ok: Boolean(nameVal && (!expectedName || nameVal === expectedName)),
    displayed: nameVal,
    expected: expectedName
  });

  const sumItem = findFormItemByLabel("数据集摘要");
  const sumVal = normalizeText(
    sumItem?.querySelector<HTMLTextAreaElement | HTMLInputElement>("textarea, input")?.value || ""
  );
  const expectedSum = normalizeText(ir.datasetSummary).slice(0, 500);
  checks.push({
    key: "datasetSummary",
    label: "数据集摘要",
    required: true,
    ok: Boolean(sumVal && (!expectedSum || sumVal.slice(0, 40) === expectedSum.slice(0, 40))),
    displayed: sumVal.slice(0, 32),
    expected: expectedSum.slice(0, 32)
  });

  const sciItem = findFormItemByLabel("科学分类");
  const sciTags = readFormItemTagLabels(sciItem);
  const expectedSciCount = ir.catalogItems.length;
  checks.push({
    key: "catalogId",
    label: "科学分类",
    required: true,
    ok: expectedSciCount > 0 ? sciTags.length >= expectedSciCount : sciTags.length > 0,
    displayed: sciTags.join("、"),
    expected: ir.catalogItems.map((c) => c.name).join("、")
  });

  const prodItem = findFormItemByLabel("产品分类");
  const prodTags = readFormItemTagLabels(prodItem);
  const expectedProdCount = ir.industryClassificationItems.length;
  checks.push({
    key: "industryClassificationId",
    label: "产品分类",
    required: true,
    ok: expectedProdCount > 0 ? prodTags.length >= expectedProdCount : prodTags.length > 0,
    displayed: prodTags.join("、"),
    expected: ir.industryClassificationItems.map((p) => p.code || p.name).join("、")
  });

  const visItem = findFormItemByLabel("数据级别");
  const visDisplayed = readElSelectDisplayedText(visItem);
  const expectedVis = getDatasetVisibilityOptionLabel(ir.dataVisibility);
  checks.push({
    key: "dataVisibility",
    label: "数据级别",
    required: true,
    ok: Boolean(visDisplayed && !visDisplayed.startsWith("请选择") && visDisplayed.includes(expectedVis)),
    displayed: visDisplayed.startsWith("请选择") ? "" : visDisplayed,
    expected: expectedVis
  });

  if (ir.dataVisibility === "2") {
    const consentItem = findFormItemByLabel("审核员可查看");
    const checkedRadio = consentItem?.querySelector<HTMLElement>(".el-radio.is-checked");
    const consentDisplayed = normalizeText(checkedRadio?.textContent);
    const expectedConsent = ir.isConsent === "1" ? "不同意" : "同意";
    checks.push({
      key: "isConsent",
      label: "审核员可查看",
      required: true,
      ok: consentDisplayed === expectedConsent,
      displayed: consentDisplayed,
      expected: expectedConsent
    });
  }

  const sourceItem = findFormItemByLabel("数据类别");
  const sourceDisplayed = readElSelectDisplayedText(sourceItem);
  checks.push({
    key: "dataSource",
    label: "数据类别",
    required: true,
    ok: Boolean(sourceDisplayed && !sourceDisplayed.startsWith("请选择")),
    displayed: sourceDisplayed.startsWith("请选择") ? "" : sourceDisplayed,
    expected: "数据集"
  });

  const dirItem = findFormItemByLabel("模板标签");
  const dirDisplayed = readElSelectDisplayedText(dirItem);
  const expectedDir = stripTemplateTagSuffix(ir.directoryName || "");
  checks.push({
    key: "directoryId",
    label: "模板标签",
    required: true,
    ok: Boolean(
      dirDisplayed &&
        !dirDisplayed.startsWith("请选择") &&
        (!expectedDir || dirDisplayed.includes(expectedDir))
    ),
    displayed: dirDisplayed.startsWith("请选择") ? "" : dirDisplayed,
    expected: expectedDir || ir.directoryId || "模板标签"
  });

  const tplItem = findFormItemByLabel("选择模板");
  const tplDisplayed = readElSelectDisplayedText(tplItem);
  const expectedTpl = normalizeText(ir.templateName);
  checks.push({
    key: "templateId",
    label: "选择模板",
    required: true,
    ok: Boolean(
      tplDisplayed &&
        !tplDisplayed.startsWith("请选择") &&
        (!expectedTpl || tplDisplayed === expectedTpl || tplDisplayed.includes(expectedTpl))
    ),
    displayed: tplDisplayed.startsWith("请选择") ? "" : tplDisplayed,
    expected: expectedTpl
  });

  if (ir.selectedTagsData.length > 0) {
    const tagItem = findFormItemByLabel("数据集标签");
    const tagLabels = readFormItemTagLabels(tagItem);
    checks.push({
      key: "tagIds",
      label: "数据集标签",
      required: false,
      ok: tagLabels.length >= ir.selectedTagsData.length,
      displayed: tagLabels.join("、"),
      expected: ir.selectedTagsData.map((t) => t.tagName).join("、")
    });
  }

  const missingRequired = checks.filter((c) => c.required && !c.ok);
  const missingOptional = checks.filter((c) => !c.required && !c.ok);
  return {
    allRequiredOk: missingRequired.length === 0,
    allOk: missingRequired.length === 0 && missingOptional.length === 0,
    checks,
    missingRequired,
    missingOptional
  };
}

function findVisibleDialogMatching(predicate: (dialog: HTMLElement) => boolean): HTMLElement | null {
  const dialogs = Array.from(document.querySelectorAll<HTMLElement>(".el-dialog"));
  for (let i = dialogs.length - 1; i >= 0; i--) {
    const dlg = dialogs[i];
    if (isElementVisible(dlg) && predicate(dlg)) {
      return dlg;
    }
  }
  return null;
}

async function waitForDialogLoadingSettled(dialog: HTMLElement, signal?: AbortSignal, timeoutMs = 3600): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (signal?.aborted) return false;
    const loading = dialog.querySelector<HTMLElement>(".el-loading-mask");
    if (!loading || !isElementVisible(loading)) {
      return true;
    }
    if (!(await abortableSleepMs(100, signal))) return false;
  }
  return !signal?.aborted;
}

async function closeDialogGracefully(dialog: HTMLElement, signal?: AbortSignal): Promise<void> {
  const cancelBtn =
    findButtonInContainer(dialog, "取消") ||
    dialog.querySelector<HTMLButtonElement>(".el-dialog__headerbtn");
  if (cancelBtn) {
    cancelBtn.click();
    await abortableSleepMs(160, signal);
  }
}

function findRowCheckboxInTr(tr: HTMLElement): { box: HTMLElement; checked: boolean } | null {
  const cb = tr.querySelector<HTMLElement>(".el-checkbox");
  if (!cb) return null;
  if (cb.classList.contains("is-disabled")) return null;
  const inp = cb.querySelector<HTMLInputElement>('input[type="checkbox"]');
  if (inp?.disabled) return null;
  const checked = cb.classList.contains("is-checked") || Boolean(inp?.checked);
  return { box: cb, checked };
}

async function expandAndFindTableRow(
  dialog: HTMLElement,
  matcher: (cells: string[], tr: HTMLElement) => boolean,
  signal?: AbortSignal
): Promise<{ tr: HTMLElement; box: HTMLElement; checked: boolean } | null> {
  for (let pass = 0; pass < 4; pass++) {
    if (signal?.aborted) return null;
    const rows = Array.from(dialog.querySelectorAll<HTMLElement>("tbody tr.el-table__row, tr.el-table__row"));
    for (const tr of rows) {
      if (!isElementVisible(tr)) continue;
      const cells = Array.from(tr.querySelectorAll<HTMLElement>("td .cell, td"))
        .map((c) => normalizeText(c.textContent))
        .filter(Boolean);
      if (matcher(cells, tr)) {
        const cb = findRowCheckboxInTr(tr);
        if (cb) return { tr, ...cb };
      }
    }
    // Expand collapsed tree rows if the target leaf hasn't been revealed yet
    const expandIcons = Array.from(
      dialog.querySelectorAll<HTMLElement>(".el-table__expand-icon:not(.el-table__expand-icon--expanded)")
    ).filter((ic) => isElementVisible(ic));
    if (expandIcons.length === 0) break;
    for (const icon of expandIcons.slice(0, 12)) {
      icon.click();
    }
    if (!(await abortableSleepMs(160, signal))) return null;
  }
  return null;
}

/**
 * Opens `.scientific-classification-dialog`, searches each leaf catalog item by name,
 * checks its enabled tree-table row checkbox, and clicks「提交」so real Vue `<el-tag>` chips render.
 */
export async function fillScientificClassificationViaDialog(
  sciItem: HTMLElement,
  catalogItems: DatasetDesignDraftIR["catalogItems"],
  vis?: VisualTaskHandle
): Promise<{ ok: boolean; aborted?: boolean; selectedCount: number }> {
  if (catalogItems.length === 0) return { ok: true, selectedCount: 0 };
  const existing = readFormItemTagLabels(sciItem);
  if (existing.length >= catalogItems.length && catalogItems.every((c) => existing.some((t) => t.includes(c.name)))) {
    return { ok: true, selectedCount: existing.length };
  }

  const trigger =
    findButtonInContainer(sciItem, "选择") ||
    sciItem.querySelector<HTMLElement>(".scientific-classification-input");
  if (!trigger) return { ok: false, selectedCount: existing.length };

  trigger.click();
  let dialog: HTMLElement | null = null;
  for (let w = 0; w < 28; w++) {
    if (!(await abortableSleepMs(120, vis?.signal))) return { ok: false, aborted: true, selectedCount: existing.length };
    dialog = findVisibleDialogMatching(
      (d) =>
        d.classList.contains("scientific-classification-dialog") ||
        Boolean(d.querySelector('input[placeholder="请输入科学分类"]'))
    );
    if (dialog) break;
  }
  if (!dialog) return { ok: false, selectedCount: existing.length };
  if (!(await waitForDialogLoadingSettled(dialog, vis?.signal))) {
    await closeDialogGracefully(dialog);
    return { ok: false, aborted: true, selectedCount: existing.length };
  }

  let matchedAny = false;
  for (const item of catalogItems) {
    if (vis?.aborted) {
      await closeDialogGracefully(dialog);
      return { ok: false, aborted: true, selectedCount: 0 };
    }
    const alreadyPicked = Array.from(dialog.querySelectorAll<HTMLElement>(".selected-tags .el-tag")).some((t) =>
      normalizeText(t.textContent).includes(item.name)
    );
    if (alreadyPicked) {
      matchedAny = true;
      continue;
    }

    const searchInput = dialog.querySelector<HTMLInputElement>('input[placeholder="请输入科学分类"]');
    const queryBtn = findButtonInContainer(dialog, "查询");
    if (searchInput && queryBtn) {
      setVueReactiveTextValue(searchInput, item.name);
      if (!(await abortableSleepMs(80, vis?.signal))) {
        await closeDialogGracefully(dialog);
        return { ok: false, aborted: true, selectedCount: 0 };
      }
      queryBtn.click();
      if (!(await abortableSleepMs(140, vis?.signal))) {
        await closeDialogGracefully(dialog);
        return { ok: false, aborted: true, selectedCount: 0 };
      }
      if (!(await waitForDialogLoadingSettled(dialog, vis?.signal))) {
        await closeDialogGracefully(dialog);
        return { ok: false, aborted: true, selectedCount: 0 };
      }
    }

    const want = normalizeText(item.name);
    let hit = await expandAndFindTableRow(dialog, (cells) => cells.some((c) => c === want), vis?.signal);
    if (!hit) {
      hit = await expandAndFindTableRow(dialog, (cells) => cells.some((c) => c.includes(want)), vis?.signal);
    }
    if (vis?.aborted) {
      await closeDialogGracefully(dialog);
      return { ok: false, aborted: true, selectedCount: 0 };
    }
    if (hit) {
      if (!hit.checked) {
        hit.box.scrollIntoView?.({ block: "nearest" });
        hit.box.click();
        if (!(await abortableSleepMs(150, vis?.signal))) {
          await closeDialogGracefully(dialog);
          return { ok: false, aborted: true, selectedCount: 0 };
        }
      }
      matchedAny = true;
    }
  }

  const submitBtn = findButtonInContainer(dialog, "提交") || findButtonInContainer(dialog, "确定");
  if (matchedAny && submitBtn) {
    submitBtn.click();
    for (let w = 0; w < 14; w++) {
      if (!(await abortableSleepMs(90, vis?.signal))) return { ok: false, aborted: true, selectedCount: 0 };
      if (!isElementVisible(dialog)) break;
    }
  } else {
    await closeDialogGracefully(dialog, vis?.signal);
  }

  const finalTags = readFormItemTagLabels(sciItem);
  return {
    ok: finalTags.length >= catalogItems.length,
    selectedCount: finalTags.length
  };
}

/**
 * Opens `.product-classification-dialog`, searches each ≥3-level product/industry classification
 * by name/code, checks its enabled checkbox, and clicks「提交」so real Vue `<el-tag>` chips render.
 */
export async function fillProductClassificationViaDialog(
  prodItem: HTMLElement,
  industryItems: DatasetDesignDraftIR["industryClassificationItems"],
  vis?: VisualTaskHandle
): Promise<{ ok: boolean; aborted?: boolean; selectedCount: number }> {
  if (industryItems.length === 0) return { ok: true, selectedCount: 0 };
  const existing = readFormItemTagLabels(prodItem);
  if (existing.length >= industryItems.length) {
    return { ok: true, selectedCount: existing.length };
  }

  const trigger =
    findButtonInContainer(prodItem, "选择") ||
    prodItem.querySelector<HTMLElement>(".product-classification-input");
  if (!trigger) return { ok: false, selectedCount: existing.length };

  trigger.click();
  let dialog: HTMLElement | null = null;
  for (let w = 0; w < 28; w++) {
    if (!(await abortableSleepMs(120, vis?.signal))) return { ok: false, aborted: true, selectedCount: existing.length };
    dialog = findVisibleDialogMatching(
      (d) =>
        d.classList.contains("product-classification-dialog") ||
        Boolean(d.querySelector('input[placeholder="请输入产品分类"]'))
    );
    if (dialog) break;
  }
  if (!dialog) return { ok: false, selectedCount: existing.length };
  if (!(await waitForDialogLoadingSettled(dialog, vis?.signal))) {
    await closeDialogGracefully(dialog);
    return { ok: false, aborted: true, selectedCount: existing.length };
  }

  const prodNameInput = dialog.querySelector<HTMLInputElement>('input[placeholder="请输入产品分类"]');
  const indClsInput = dialog.querySelector<HTMLInputElement>('input[placeholder="请输入产业分类"]');
  const indNameInput = dialog.querySelector<HTMLInputElement>('input[placeholder="请输入行业分类"]');
  const queryBtn = findButtonInContainer(dialog, "查询");

  const clearProductInputs = () => {
    if (prodNameInput && prodNameInput.value) setVueReactiveTextValue(prodNameInput, "");
    if (indClsInput && indClsInput.value) setVueReactiveTextValue(indClsInput, "");
    if (indNameInput && indNameInput.value) setVueReactiveTextValue(indNameInput, "");
  };

  let matchedAny = false;
  for (const item of industryItems) {
    if (vis?.aborted) {
      await closeDialogGracefully(dialog);
      return { ok: false, aborted: true, selectedCount: 0 };
    }
    const wantCode = normalizeText(item.code || "");
    const wantName = normalizeText(item.name || "");
    const alreadyPicked = Array.from(dialog.querySelectorAll<HTMLElement>(".selected-tags .el-tag")).some((t) => {
      const txt = normalizeText(t.textContent);
      return (wantCode && txt === wantCode) || (wantName && txt.includes(wantName));
    });
    if (alreadyPicked) {
      matchedAny = true;
      continue;
    }

    const searchCandidates: Array<{ input: HTMLInputElement | null; kw: string }> = [];
    // Level-4 items (code with >=3 dots like 3.6.5.1) usually live in 产品分类; level-3 (3.6.5) live in 产业分类
    const dotCount = (wantCode.match(/\./g) || []).length;
    const shortName = wantName.split(/[（(]/)[0]?.trim() || "";
    const addAttempt = (input: HTMLInputElement | null, kw: string) => {
      if (!input || !kw) return;
      if (!searchCandidates.some((c) => c.input === input && c.kw === kw)) {
        searchCandidates.push({ input, kw });
      }
    };
    if (dotCount >= 3) {
      addAttempt(prodNameInput, wantName);
      if (shortName && shortName !== wantName) addAttempt(prodNameInput, shortName);
      addAttempt(indClsInput, wantName);
      addAttempt(indNameInput, wantName);
    } else {
      addAttempt(indClsInput, wantName);
      if (shortName && shortName !== wantName) addAttempt(indClsInput, shortName);
      addAttempt(prodNameInput, wantName);
      addAttempt(indNameInput, wantName);
    }

    let hit: { tr: HTMLElement; box: HTMLElement; checked: boolean } | null = null;
    for (const attempt of searchCandidates) {
      if (!attempt.input || !attempt.kw || !queryBtn) continue;
      clearProductInputs();
      setVueReactiveTextValue(attempt.input, attempt.kw.slice(0, 40));
      if (!(await abortableSleepMs(80, vis?.signal))) {
        await closeDialogGracefully(dialog);
        return { ok: false, aborted: true, selectedCount: 0 };
      }
      queryBtn.click();
      if (!(await abortableSleepMs(140, vis?.signal))) {
        await closeDialogGracefully(dialog);
        return { ok: false, aborted: true, selectedCount: 0 };
      }
      if (!(await waitForDialogLoadingSettled(dialog, vis?.signal))) {
        await closeDialogGracefully(dialog);
        return { ok: false, aborted: true, selectedCount: 0 };
      }

      if (wantCode) {
        hit = await expandAndFindTableRow(dialog, (cells) => cells.some((c) => c === wantCode), vis?.signal);
      }
      if (!hit && wantName) {
        hit = await expandAndFindTableRow(dialog, (cells) => cells.some((c) => c === wantName), vis?.signal);
      }
      if (!hit && wantName) {
        hit = await expandAndFindTableRow(dialog, (cells) => cells.some((c) => c.includes(wantName)), vis?.signal);
      }
      if (hit || vis?.aborted) break;
    }

    if (vis?.aborted) {
      await closeDialogGracefully(dialog);
      return { ok: false, aborted: true, selectedCount: 0 };
    }
    if (hit) {
      if (!hit.checked) {
        hit.box.scrollIntoView?.({ block: "nearest" });
        hit.box.click();
        if (!(await abortableSleepMs(150, vis?.signal))) {
          await closeDialogGracefully(dialog);
          return { ok: false, aborted: true, selectedCount: 0 };
        }
      }
      matchedAny = true;
    }
  }

  const submitBtn = findButtonInContainer(dialog, "提交") || findButtonInContainer(dialog, "确定");
  if (matchedAny && submitBtn) {
    submitBtn.click();
    for (let w = 0; w < 14; w++) {
      if (!(await abortableSleepMs(90, vis?.signal))) return { ok: false, aborted: true, selectedCount: 0 };
      if (!isElementVisible(dialog)) break;
    }
  } else {
    await closeDialogGracefully(dialog, vis?.signal);
  }

  const finalTags = readFormItemTagLabels(prodItem);
  return {
    ok: finalTags.length >= industryItems.length,
    selectedCount: finalTags.length
  };
}

/**
 * Opens `.tag-selection-dialog`, selects each tag under its tag-type multi-select dropdown,
 * and clicks「确定」so real Vue `<el-tag>` chips render inside 数据集标签.
 */
export async function fillDatasetTagsViaDialog(
  tagItem: HTMLElement,
  selectedTagsData: DatasetDesignDraftIR["selectedTagsData"],
  vis?: VisualTaskHandle
): Promise<{ ok: boolean; aborted?: boolean; selectedCount: number }> {
  if (selectedTagsData.length === 0) return { ok: true, selectedCount: 0 };
  const existing = readFormItemTagLabels(tagItem);
  if (existing.length >= selectedTagsData.length) {
    return { ok: true, selectedCount: existing.length };
  }

  const trigger =
    findButtonInContainer(tagItem, "选择") ||
    tagItem.querySelector<HTMLElement>(".tag-selection-tags");
  if (!trigger) return { ok: false, selectedCount: existing.length };

  trigger.click();
  let dialog: HTMLElement | null = null;
  for (let w = 0; w < 24; w++) {
    if (!(await abortableSleepMs(120, vis?.signal))) return { ok: false, aborted: true, selectedCount: existing.length };
    dialog = findVisibleDialogMatching(
      (d) => Boolean(d.querySelector(".tag-selection-dialog, .tag-form"))
    );
    if (dialog) break;
  }
  if (!dialog) return { ok: false, selectedCount: existing.length };

  const formItems = Array.from(dialog.querySelectorAll<HTMLElement>(".el-form-item"));
  let pickedAny = false;
  for (const tag of selectedTagsData) {
    if (vis?.aborted) {
      await closeDialogGracefully(dialog);
      return { ok: false, aborted: true, selectedCount: 0 };
    }
    const wantType = normalizeText(tag.typeName || "");
    const wantTag = normalizeText(tag.tagName || "");
    if (!wantTag) continue;

    const candidates = wantType
      ? formItems.filter((fi) => {
          const lbl = normalizeText(fi.querySelector(".el-form-item__label, label")?.textContent);
          return lbl === wantType || lbl.includes(wantType);
        })
      : formItems;
    const searchOrder = candidates.length > 0 ? candidates : formItems;

    for (const fi of searchOrder) {
      const curTags = readFormItemTagLabels(fi);
      if (curTags.some((t) => t === wantTag)) {
        pickedAny = true;
        break;
      }
      const picked = await pickElSelectOption(fi, [wantTag], {
        waitForOptionsMs: 1400,
        filterKeyword: wantTag,
        signal: vis?.signal
      });
      if (picked.reason === "aborted") {
        await closeDialogGracefully(dialog);
        return { ok: false, aborted: true, selectedCount: 0 };
      }
      // Collapse multi-select popper gently so next dropdown opens cleanly
      dialog.querySelector<HTMLElement>(".el-dialog__header")?.click();
      await abortableSleepMs(90, vis?.signal);
      if (picked.ok) {
        pickedAny = true;
        break;
      }
    }
  }

  const confirmBtn = findButtonInContainer(dialog, "确定") || findButtonInContainer(dialog, "提交");
  if (pickedAny && confirmBtn) {
    confirmBtn.click();
    for (let w = 0; w < 14; w++) {
      if (!(await abortableSleepMs(90, vis?.signal))) return { ok: false, aborted: true, selectedCount: 0 };
      if (!isElementVisible(dialog)) break;
    }
  } else {
    await closeDialogGracefully(dialog, vis?.signal);
  }

  const finalTags = readFormItemTagLabels(tagItem);
  return {
    ok: finalTags.length >= selectedTagsData.length,
    selectedCount: finalTags.length
  };
}

async function clearElSelectValue(formItem: HTMLElement, signal?: AbortSignal): Promise<boolean> {
  const wrapper = formItem.querySelector<HTMLElement>(".el-select__wrapper, .el-select") || formItem;
  wrapper.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
  if (!(await abortableSleepMs(100, signal))) return false;
  const clearBtn = formItem.querySelector<HTMLElement>(".el-select__clear, .el-input__clear");
  if (clearBtn) {
    clearBtn.click();
    await abortableSleepMs(260, signal);
    return true;
  }
  return false;
}

/**
 * Visually walks through `/database-code/create/create-data-set`, really filling EVERY field
 * (including opening the native 科学分类 / 产品分类 / 数据集标签 dialogs, cascading 模板标签 → 选择模板,
 * and 高值 审核员可查看 radios) and returns a strict live-DOM read-back verification report.
 * Idempotent: re-running skips fields already verified on screen and only fills missing ones.
 */
export async function fillDatasetCreateFormVisually(
  ir: DatasetDesignDraftIR,
  options?: { visual?: VisualTaskHandle }
): Promise<{
  ok: boolean;
  aborted?: boolean;
  filledCount: number;
  verification: DatasetFormVerificationResult;
  note: string;
}> {
  const vis = options?.visual;
  let createFormReady = hasUniqueTargetDomFingerprint("/create/create-data-set");
  for (let i = 0; i < 32 && !createFormReady; i++) {
    if (vis?.aborted) {
      return {
        ok: false,
        aborted: true,
        filledCount: 0,
        verification: verifyDatasetCreateFormDomState(ir),
        note: "已手动停止页面自动操作。"
      };
    }
    await sleep(140);
    createFormReady = hasUniqueTargetDomFingerprint("/create/create-data-set");
  }
  const nameItem = createFormReady ? findFormItemByLabel("数据集名称") : null;
  if (!nameItem || !isElementVisible(nameItem)) {
    return {
      ok: false,
      filledCount: 0,
      verification: verifyDatasetCreateFormDomState(ir),
      note: "未检测到「创建数据集」表单。"
    };
  }

  let filledCount = 0;
  const hasHighValConsent = ir.dataVisibility === "2";
  const hasTags = ir.selectedTagsData.length > 0;
  const totalSteps = 7 + (hasHighValConsent ? 1 : 0) + (hasTags ? 1 : 0);
  let stepNo = 0;

  const abortedResult = () => ({
    ok: false,
    aborted: true,
    filledCount,
    verification: verifyDatasetCreateFormDomState(ir),
    note: "已手动停止页面自动操作。"
  });

  // 1. 数据集名称
  stepNo++;
  const nameInput = nameItem.querySelector<HTMLInputElement>("input");
  if (nameInput) {
    const targetName = ir.datasetName.trim().slice(0, 200);
    const shortName = targetName.slice(0, 22);
    if (normalizeText(nameInput.value) !== normalizeText(targetName)) {
      if (vis && !(await vis.spotlight(nameInput, `[${stepNo}/${totalSteps}] 填入数据集名称：${shortName}`, VISUAL_FOCUS_PRE_DELAY_MS))) {
        return abortedResult();
      }
      setVueReactiveTextValue(nameInput, targetName);
      if (vis && !(await vis.hold(nameInput, `[${stepNo}/${totalSteps}] 已填入数据集名称：${shortName}`, VISUAL_AFTER_FILL_DELAY_MS))) {
        return abortedResult();
      }
    }
    filledCount++;
  }

  // 2. 数据集摘要
  stepNo++;
  const sumItem = findFormItemByLabel("数据集摘要");
  const sumInput = sumItem?.querySelector<HTMLTextAreaElement | HTMLInputElement>("textarea, input");
  if (sumInput && ir.datasetSummary) {
    const targetSum = ir.datasetSummary.trim().slice(0, 500);
    if (normalizeText(sumInput.value) !== normalizeText(targetSum)) {
      if (vis && !(await vis.spotlight(sumInput, `[${stepNo}/${totalSteps}] 填入数据集摘要`, VISUAL_FOCUS_PRE_DELAY_MS))) {
        return abortedResult();
      }
      setVueReactiveTextValue(sumInput, targetSum);
      if (vis && !(await vis.hold(sumInput, `[${stepNo}/${totalSteps}] 已填入数据集摘要`, VISUAL_AFTER_FILL_DELAY_MS))) {
        return abortedResult();
      }
    }
    filledCount++;
  }

  // 3. 科学分类 (real native dialog selection -> renders real blue <el-tag> chips)
  stepNo++;
  const sciItem = findFormItemByLabel("科学分类");
  if (sciItem && ir.catalogItems.length > 0) {
    const sciSummary = ir.catalogItems.map((c) => c.name).slice(0, 2).join("、");
    if (vis && !(await vis.spotlight(sciItem, `[${stepNo}/${totalSteps}] 打开科学分类弹窗选择：${sciSummary}`, VISUAL_FOCUS_PRE_DELAY_MS))) {
      return abortedResult();
    }
    const sciRes = await fillScientificClassificationViaDialog(sciItem, ir.catalogItems, vis);
    if (sciRes.aborted) return abortedResult();
    if (sciRes.ok) {
      filledCount++;
      if (vis && !(await vis.hold(sciItem, `[${stepNo}/${totalSteps}] 已选科学分类（${sciRes.selectedCount} 项）`, VISUAL_AFTER_FILL_DELAY_MS))) {
        return abortedResult();
      }
    }
  }

  // 4. 产品分类 (real native dialog selection -> renders real <el-tag> chips)
  stepNo++;
  const prodItem = findFormItemByLabel("产品分类");
  if (prodItem && ir.industryClassificationItems.length > 0) {
    const prodSummary = ir.industryClassificationItems.map((p) => p.code || p.name).slice(0, 2).join("、");
    if (vis && !(await vis.spotlight(prodItem, `[${stepNo}/${totalSteps}] 打开产品分类弹窗选择：${prodSummary}`, VISUAL_FOCUS_PRE_DELAY_MS))) {
      return abortedResult();
    }
    const prodRes = await fillProductClassificationViaDialog(prodItem, ir.industryClassificationItems, vis);
    if (prodRes.aborted) return abortedResult();
    if (prodRes.ok) {
      filledCount++;
      if (vis && !(await vis.hold(prodItem, `[${stepNo}/${totalSteps}] 已选产品分类（${prodRes.selectedCount} 项）`, VISUAL_AFTER_FILL_DELAY_MS))) {
        return abortedResult();
      }
    }
  }

  // 5. 数据级别
  stepNo++;
  const visItem = findFormItemByLabel("数据级别");
  if (visItem) {
    const visLabel = getDatasetVisibilityOptionLabel(ir.dataVisibility);
    const curVis = readElSelectDisplayedText(visItem);
    if (!curVis || curVis.startsWith("请选择") || !curVis.includes(visLabel)) {
      if (vis && !(await vis.spotlight(visItem, `[${stepNo}/${totalSteps}] 选择数据级别：${visLabel}`, VISUAL_FOCUS_PRE_DELAY_MS))) {
        return abortedResult();
      }
      const picked = await pickElSelectOption(visItem, [visLabel], {
        waitForOptionsMs: 2600,
        waitForMatch: true,
        signal: vis?.signal
      });
      if (picked.reason === "aborted") return abortedResult();
      if (picked.ok) {
        filledCount++;
        if (vis && !(await vis.hold(visItem, `[${stepNo}/${totalSteps}] 已选数据级别：${visLabel}`, VISUAL_AFTER_FILL_DELAY_MS))) {
          return abortedResult();
        }
      }
    } else {
      filledCount++;
    }
  }

  // 5b. 高值数据级别动态字段：审核员可查看
  if (hasHighValConsent) {
    stepNo++;
    const wantConsent = ir.isConsent === "1" ? "不同意" : "同意";
    let consentItem: HTMLElement | null = null;
    for (let w = 0; w < 12; w++) {
      consentItem = findFormItemByLabel("审核员可查看");
      if (consentItem) break;
      if (!(await abortableSleepMs(100, vis?.signal))) return abortedResult();
    }
    if (consentItem) {
      const targetRadio = Array.from(consentItem.querySelectorAll<HTMLElement>(".el-radio")).find(
        (r) => normalizeText(r.textContent) === wantConsent
      );
      if (targetRadio) {
        if (!targetRadio.classList.contains("is-checked")) {
          if (vis && !(await vis.spotlight(targetRadio, `[${stepNo}/${totalSteps}] 设置审核员可查看：${wantConsent}`, VISUAL_FOCUS_PRE_DELAY_MS))) {
            return abortedResult();
          }
          targetRadio.click();
          if (!(await abortableSleepMs(120, vis?.signal))) return abortedResult();
          if (vis && !(await vis.hold(targetRadio, `[${stepNo}/${totalSteps}] 已设审核员可查看：${wantConsent}`, VISUAL_AFTER_FILL_DELAY_MS))) {
            return abortedResult();
          }
        }
        filledCount++;
      }
    }
  }

  // 6 & 7. 模板标签 → 级联异步选择模板 (handles ye() reset + async /template/getTemplateByDirectory + clear-and-backfill fallback)
  const dirItem = findFormItemByLabel("模板标签");
  const tplItem = findFormItemByLabel("选择模板");
  const curTplBefore = readElSelectDisplayedText(tplItem);
  const curDirBefore = readElSelectDisplayedText(dirItem);
  const tplAlreadyExact = Boolean(
    ir.templateName &&
      curTplBefore &&
      !curTplBefore.startsWith("请选择") &&
      (curTplBefore === normalizeText(ir.templateName) || curTplBefore.includes(normalizeText(ir.templateName)))
  );
  const dirAlreadySet = Boolean(curDirBefore && !curDirBefore.startsWith("请选择"));

  stepNo++;
  let dirChangedNow = false;
  if (dirItem && ir.directoryName && !(tplAlreadyExact && dirAlreadySet)) {
    const baseTag = stripTemplateTagSuffix(ir.directoryName);
    if (!curDirBefore || curDirBefore.startsWith("请选择") || !curDirBefore.includes(baseTag)) {
      if (vis && !(await vis.spotlight(dirItem, `[${stepNo}/${totalSteps}] 选择模板标签：${baseTag}`, VISUAL_FOCUS_PRE_DELAY_MS))) {
        return abortedResult();
      }
      const picked = await pickElSelectOption(dirItem, buildTemplateTagMatchTargets(baseTag), {
        waitForOptionsMs: 3200,
        waitForMatch: true,
        filterKeyword: baseTag,
        stripTagSuffix: true,
        signal: vis?.signal
      });
      if (picked.reason === "aborted") return abortedResult();
      if (picked.ok) {
        dirChangedNow = true;
        filledCount++;
        if (vis && !(await vis.hold(dirItem, `[${stepNo}/${totalSteps}] 已选模板标签：${picked.matchedLabel || baseTag}`, VISUAL_AFTER_FILL_DELAY_MS))) {
          return abortedResult();
        }
      }
    } else {
      filledCount++;
    }
  } else if (dirAlreadySet) {
    filledCount++;
  }

  // Wait for ye() async POST /template/getTemplateByDirectory to return after changing 模板标签
  if (dirChangedNow) {
    if (!(await abortableSleepMs(480, vis?.signal))) return abortedResult();
  }

  stepNo++;
  if (tplItem && ir.templateName) {
    const shortTpl = ir.templateName.slice(0, 22);
    const curTpl = readElSelectDisplayedText(tplItem);
    const matchesTarget = Boolean(
      curTpl &&
        !curTpl.startsWith("请选择") &&
        (curTpl === normalizeText(ir.templateName) || curTpl.includes(normalizeText(ir.templateName)))
    );
    if (!matchesTarget) {
      if (vis && !(await vis.spotlight(tplItem, `[${stepNo}/${totalSteps}] 绑定数据模板：${shortTpl}`, VISUAL_FOCUS_PRE_DELAY_MS))) {
        return abortedResult();
      }
      let picked = await pickElSelectOption(tplItem, [ir.templateName], {
        waitForOptionsMs: 4200,
        waitForMatch: true,
        filterKeyword: ir.templateName.slice(0, 18),
        signal: vis?.signal
      });
      if (picked.reason === "aborted") return abortedResult();

      // Recovery: if directory filter hid the template, clear 模板标签 so J([]) loads ALL templates,
      // pick the template directly, and let platform's watch(templateId) auto-backfill 模板标签!
      if (!picked.ok && dirItem) {
        const cleared = await clearElSelectValue(dirItem, vis?.signal);
        if (vis?.aborted) return abortedResult();
        if (cleared) {
          if (!(await abortableSleepMs(480, vis?.signal))) return abortedResult();
          picked = await pickElSelectOption(tplItem, [ir.templateName], {
            waitForOptionsMs: 4200,
            waitForMatch: true,
            filterKeyword: ir.templateName.slice(0, 18),
            signal: vis?.signal
          });
          if (picked.reason === "aborted") return abortedResult();
        }
      }

      if (picked.ok) {
        await abortableSleepMs(180, vis?.signal);
        filledCount++;
        if (vis && !(await vis.hold(tplItem, `[${stepNo}/${totalSteps}] 已绑定模板：${shortTpl}`, VISUAL_AFTER_FILL_DELAY_MS))) {
          return abortedResult();
        }
      }
    } else {
      filledCount++;
    }
  }

  // 8. 数据集标签 (real native dialog selection)
  if (hasTags) {
    stepNo++;
    const tagItem = findFormItemByLabel("数据集标签");
    if (tagItem) {
      const tagSummary = ir.selectedTagsData.map((t) => t.tagName).slice(0, 3).join("、");
      if (vis && !(await vis.spotlight(tagItem, `[${stepNo}/${totalSteps}] 打开标签弹窗选择：${tagSummary}`, VISUAL_FOCUS_PRE_DELAY_MS))) {
        return abortedResult();
      }
      const tagRes = await fillDatasetTagsViaDialog(tagItem, ir.selectedTagsData, vis);
      if (tagRes.aborted) return abortedResult();
      if (tagRes.ok) {
        filledCount++;
        if (vis && !(await vis.hold(tagItem, `[${stepNo}/${totalSteps}] 已选数据集标签（${tagRes.selectedCount} 个）`, VISUAL_AFTER_FILL_DELAY_MS))) {
          return abortedResult();
        }
      }
    }
  }

  // Final DOM read-back verification so the UI NEVER misleads the user
  const verification = verifyDatasetCreateFormDomState(ir);
  if (vis) {
    if (verification.allRequiredOk) {
      vis.clearSpotlight();
      vis.step(`全部 ${verification.checks.filter((c) => c.ok).length} 项字段均已在页面核验显示，准备提交…`, "", "add");
      if (!(await vis.pause(VISUAL_PRE_SUBMIT_DELAY_MS))) {
        return abortedResult();
      }
    } else {
      const firstMissing = verification.missingRequired[0];
      const missingEl = firstMissing ? findFormItemByLabel(firstMissing.label) : null;
      if (missingEl) {
        await vis.spotlight(
          missingEl,
          `字段「${firstMissing.label}」未在页面显示，已暂停提交等待你确认`,
          VISUAL_AFTER_FILL_DELAY_MS,
          "delete"
        );
      } else {
        vis.clearSpotlight();
      }
    }
  }

  return {
    ok: verification.allRequiredOk,
    filledCount,
    verification,
    note: verification.allRequiredOk
      ? `已在页面完整填出并核验全部必填字段（共 ${verification.checks.filter((c) => c.ok).length} 项），准备提交保存…`
      : `页面仍有 ${verification.missingRequired.length} 项必填字段未显示填写结果（${verification.missingRequired.map((m) => m.label).join("、")}），已暂停自动提交等待你决定。`
  };
}

/* ==================== Live Template Editor Canvas Tree & Surgical Direct Operations ==================== */

function findWidgetHeaderButton(blockEl: HTMLElement, action: "copy" | "delete"): HTMLElement | null {
  const headerRight = blockEl.querySelector<HTMLElement>(
    ":scope > .editor-bock-header > .editor-bock-header-right"
  );
  if (!headerRight) return null;
  const buttons = Array.from(headerRight.querySelectorAll<HTMLElement>(":scope > p"));
  if (buttons.length === 0) return null;

  const byIcon = buttons.find((p) => {
    const useEl = p.querySelector("use");
    const href = (
      useEl?.getAttribute("href") ||
      useEl?.getAttribute("xlink:href") ||
      p.innerHTML ||
      ""
    ).toLowerCase();
    return href.includes(action);
  });
  if (byIcon) return byIcon;
  if (action === "copy") return buttons[0] || null;
  // In platform EditorBock, delete button is only rendered when !has_data and is the 2nd <p>
  return buttons.length >= 2 ? buttons[1] : null;
}

function readBlockHeaderMeta(blockEl: HTMLElement): { typeLabel: string; fieldName: string } {
  const left = blockEl.querySelector<HTMLElement>(":scope > .editor-bock-header > .editor-bock-header-left");
  if (!left) return { typeLabel: "", fieldName: "" };
  const ps = Array.from(left.querySelectorAll<HTMLElement>(":scope > p"));
  const typeLabel = normalizeText(ps[0]?.textContent);
  const fieldName = normalizeText(ps[1]?.textContent);
  return { typeLabel, fieldName };
}

function classifyCanvasSection(
  sectionId: string,
  opCounter: { value: number },
  resCounter: { value: number }
): LiveEditorSectionInfo {
  if (sectionId === "object") {
    return { id: sectionId, label: "对象", kind: "object", index: 0 };
  }
  if (sectionId === "templatePart") {
    return { id: sectionId, label: "模板片段", kind: "templatePart", index: 0 };
  }
  if (sectionId.startsWith("operation")) {
    const idx = opCounter.value++;
    return { id: sectionId, label: idx === 0 ? "操作" : `操作${idx + 1}`, kind: "operation", index: idx };
  }
  if (sectionId.startsWith("result")) {
    const idx = resCounter.value++;
    return { id: sectionId, label: idx === 0 ? "结果" : `结果${idx + 1}`, kind: "result", index: idx };
  }
  const idx = resCounter.value++;
  return { id: sectionId, label: sectionId || "结果", kind: "result", index: idx };
}

/**
 * Reads the live hierarchical widget tree straight from `/create-template-manage/editor` DOM,
 * returning exact `data-block-id` handles, nesting paths (e.g. `结果/体液检测/提示`),
 * widget keys/labels, and whether each block can be deleted (`!has_data`).
 */
export function readLiveEditorWidgetTree(): LiveEditorCanvasSnapshot | null {
  if (typeof document === "undefined" || typeof document.querySelectorAll !== "function") return null;
  const path = window.location.pathname.replace(/\/+$/, "");
  if (path !== TEMPLATE_EDITOR_PATH) return null;

  const ctx = readTemplateEditorContext();
  const canvasSections = Array.from(document.querySelectorAll<HTMLElement>("[data-section-id]")).filter(
    (el) => Boolean(el.matches(".editor_center_form_drag") || el.querySelector(".editor_center_form_drag"))
  );

  const opCounter = { value: 0 };
  const resCounter = { value: 0 };
  const sections: LiveEditorSectionInfo[] = [];
  const widgets: LiveEditorWidgetNode[] = [];
  const childBasePathByBlockId = new Map<string, string>();
  const nameByBlockId = new Map<string, string>();
  const keyByBlockId = new Map<string, string>();

  for (const secEl of canvasSections) {
    const sectionId = secEl.dataset.sectionId || "";
    if (!sectionId) continue;
    const secInfo = classifyCanvasSection(sectionId, opCounter, resCounter);
    sections.push(secInfo);

    const blocks = Array.from(secEl.querySelectorAll<HTMLElement>(".editor-bock[data-block-id]"));
    for (const blockEl of blocks) {
      const blockId = (blockEl.getAttribute("data-block-id") || "").trim();
      if (!blockId) continue;
      const widgetKey = (blockEl.getAttribute("data-key") || "").trim();
      const { typeLabel, fieldName } = readBlockHeaderMeta(blockEl);
      const parentEl = blockEl.parentElement?.closest<HTMLElement>(".editor-bock[data-block-id]") || null;
      const parentBlockId = parentEl ? (parentEl.getAttribute("data-block-id") || "").trim() || null : null;
      const parentBasePath = parentBlockId ? childBasePathByBlockId.get(parentBlockId) : undefined;
      const parentName = parentBlockId ? nameByBlockId.get(parentBlockId) || null : null;
      const parentWidgetKey = parentBlockId ? keyByBlockId.get(parentBlockId) || "" : "";
      const isArrayChild = parentWidgetKey === "array";
      const isAnonArrayItemWrapper = isArrayChild && !fieldName;
      const displayLabel = fieldName || typeLabel || blockId.slice(0, 6);
      const fullPath = parentBasePath ? `${parentBasePath}/${displayLabel}` : `${secInfo.label}/${displayLabel}`;

      // Collapse anonymous t=7 array-item wrapper segment for descendant paths so child paths
      // align 1:1 with `applyTemplateDesignPatches` (e.g. `结果/影像检查/检查时间`).
      childBasePathByBlockId.set(
        blockId,
        isAnonArrayItemWrapper && parentBasePath ? parentBasePath : fullPath
      );
      nameByBlockId.set(blockId, isAnonArrayItemWrapper && parentName ? parentName : displayLabel);
      keyByBlockId.set(blockId, widgetKey);

      widgets.push({
        blockId,
        sectionId: secInfo.id,
        sectionLabel: secInfo.label,
        path: fullPath,
        parentBlockId,
        parentName,
        widgetKey,
        typeLabel: typeLabel || widgetKey,
        fieldName: fieldName || "",
        deletable: Boolean(findWidgetHeaderButton(blockEl, "delete")),
        ...(isArrayChild ? { isArrayChild: true } : {})
      });
    }
  }

  const flowMeta = readTemplateFlowBasicMeta(ctx.flowDataKey);
  const titleFromHeader = normalizeText(
    document.querySelector(".editor_header_title, .template-name")?.textContent
  ).replace(/^[（(]|[）)]$/g, "");

  return {
    editorType: ctx.editorType === "1" ? "1" : "0",
    templateName: flowMeta?.templateName || titleFromHeader || undefined,
    flowDataKey: ctx.flowDataKey,
    widgetCount: widgets.length,
    sections,
    widgets
  };
}

function findBlockElementById(blockId: string): HTMLElement | null {
  if (!blockId) return null;
  return document.querySelector<HTMLElement>(`.editor-bock[data-block-id="${CSS.escape(blockId)}"]`);
}

function findPanelFormItem(panel: HTMLElement, labelKeyword: string): HTMLElement | null {
  const items = Array.from(panel.querySelectorAll<HTMLElement>(".el-form-item"));
  for (const item of items) {
    const label = item.querySelector(".el-form-item__label, label");
    if (label && normalizeText(label.textContent).includes(labelKeyword)) {
      return item;
    }
  }
  return null;
}

async function ensureRightFieldSettingsPanelVisible(): Promise<HTMLElement | null> {
  const existing = document.querySelector<HTMLElement>(".EditorLeftSet");
  if (existing && isElementVisible(existing)) return existing;

  // If the right-side "字段设置" panel is collapsed, click its header toggle icon
  const rightPane = document.getElementById("centerRight");
  const expandIcon = rightPane?.querySelector<HTMLElement>(".header_left .icon, .icon");
  if (expandIcon) {
    expandIcon.click();
    for (let i = 0; i < 10; i++) {
      await sleep(70);
      const panel = document.querySelector<HTMLElement>(".EditorLeftSet");
      if (panel && isElementVisible(panel)) return panel;
    }
  }

  for (let i = 0; i < 10; i++) {
    await sleep(70);
    const panel = document.querySelector<HTMLElement>(".EditorLeftSet");
    if (panel && isElementVisible(panel)) return panel;
  }
  return document.querySelector<HTMLElement>(".EditorLeftSet");
}

async function setElSwitchInItem(
  formItem: HTMLElement,
  desired: boolean,
  label: string,
  vis?: VisualTaskHandle
): Promise<{ ok: boolean; aborted?: boolean }> {
  const sw = formItem.querySelector<HTMLElement>(".el-switch");
  if (!sw) return { ok: false };
  const isChecked = sw.classList.contains("is-checked");
  if (vis && !(await vis.spotlight(sw, label, VISUAL_FOCUS_PRE_DELAY_MS))) {
    return { ok: false, aborted: true };
  }
  if (isChecked !== desired) {
    const core = sw.querySelector<HTMLElement>(".el-switch__core, input") || sw;
    core.click();
    await sleep(100);
  }
  if (vis && !(await vis.hold(sw, `已${label}`, VISUAL_AFTER_FILL_DELAY_MS))) {
    return { ok: false, aborted: true };
  }
  return { ok: true };
}

const ARRAY_SELECTOR_PLATFORM_LABELS: Readonly<Record<TemplateWidgetType, string>> = Object.freeze({
  1: "字符串型",
  2: "数值型",
  3: "范围型",
  4: "图片型",
  5: "文件型",
  6: "候选型",
  7: "数组型",
  8: "表格型",
  9: "容器型",
  10: "生成器型"
});

/**
 * Selects an `array` (t=7) widget's element type inside the right-hand「字段设置」panel's
 *「选择器」dropdown (`EditorLeftSet`: `m(l).key == "array"`), which natively mounts the
 * `isArray: true` child block inside `ArrayLayout` (since `ArrayLayout` has no drop zone).
 */
export async function selectArrayItemTypeInRightPanel(
  panel: HTMLElement,
  itemType: TemplateWidgetType,
  vis?: VisualTaskHandle,
  compact = false
): Promise<{ ok: boolean; aborted?: boolean; label: string; note: string }> {
  const label = ARRAY_SELECTOR_PLATFORM_LABELS[itemType] || TEMPLATE_WIDGET_LABELS[itemType] || "";
  if (!label || itemType === 7) {
    return { ok: false, label, note: "数组型内部禁止嵌套数组型组件，且目标元素类型必须有效。" };
  }
  const selectorItem = findPanelFormItem(panel, "选择器");
  if (!selectorItem) {
    return { ok: false, label, note: "未在右侧「字段设置」面板中找到数组的「选择器」下拉框。" };
  }
  const preDelay = compact ? 60 : VISUAL_FOCUS_PRE_DELAY_MS;
  const afterDelay = compact ? 75 : VISUAL_AFTER_FILL_DELAY_MS;
  if (vis && !(await vis.spotlight(selectorItem, `在数组「选择器」中选择：${label}`, preDelay))) {
    return { ok: false, aborted: true, label, note: "已手动停止页面自动操作。" };
  }
  const shortLabel = TEMPLATE_WIDGET_LABELS[itemType] || label;
  const targets = label === shortLabel ? [label] : [label, shortLabel];
  const picked = await pickElSelectOption(selectorItem, targets, {
    waitForOptionsMs: 2200,
    waitForMatch: true,
    filterKeyword: label,
    signal: vis?.signal
  });
  if (picked.reason === "aborted") {
    return { ok: false, aborted: true, label, note: "已手动停止页面自动操作。" };
  }
  if (!picked.ok) {
    return {
      ok: false,
      label,
      note: `未能在数组「选择器」下拉中选中「${label}」（${picked.reason || "not_found"}）。`
    };
  }
  if (vis && !(await vis.hold(selectorItem, `已为数组选定元素类型：${picked.matchedLabel || label}`, afterDelay))) {
    return { ok: false, aborted: true, label, note: "已手动停止页面自动操作。" };
  }
  return { ok: true, label: picked.matchedLabel || label, note: `已选中数组选择器「${picked.matchedLabel || label}」` };
}

async function applyWidgetPropsInRightPanel(
  blockEl: HTMLElement,
  props: CanvasWidgetPropsPatch,
  vis?: VisualTaskHandle,
  options?: { isArrayChild?: boolean; compact?: boolean; expectedTypeLabel?: string }
): Promise<{ ok: boolean; aborted?: boolean; appliedFields: string[]; panel?: HTMLElement | null; note: string }> {
  const compact = Boolean(options?.compact);
  const preDelay = compact ? 60 : VISUAL_FOCUS_PRE_DELAY_MS;
  const afterDelay = compact ? 75 : VISUAL_AFTER_FILL_DELAY_MS;
  const isArrayChild = Boolean(options?.isArrayChild);

  if (vis && !(await vis.spotlight(blockEl, "正在选中目标组件以编辑属性…", preDelay))) {
    return { ok: false, aborted: true, appliedFields: [], note: "已手动停止页面自动操作。" };
  }
  blockEl.click();

  const expectedType = normalizeText(options?.expectedTypeLabel || readBlockHeaderMeta(blockEl).typeLabel);
  let panel: HTMLElement | null = null;
  for (let w = 0; w < 8; w++) {
    if (!(await abortableSleepMs(w === 0 ? 120 : 70, vis?.signal))) {
      return { ok: false, aborted: true, appliedFields: [], note: "已手动停止页面自动操作。" };
    }
    panel = await ensureRightFieldSettingsPanelVisible();
    if (!panel || !isElementVisible(panel)) continue;
    const isActiveBlock = blockEl.classList?.contains("active");
    const typeItem = findPanelFormItem(panel, "字段类型");
    const typeInputVal = normalizeText(typeItem?.querySelector<HTMLInputElement>("input")?.value || "");
    const typeMatches =
      !expectedType ||
      !typeInputVal ||
      typeInputVal === expectedType ||
      typeInputVal.includes(expectedType) ||
      expectedType.includes(typeInputVal);
    if ((isActiveBlock || w >= 2) && typeMatches) {
      break;
    }
    if (w === 3) {
      // Retry click once if initial click raced with a closing popper/scroll
      blockEl.click();
    }
  }

  if (!panel || !isElementVisible(panel)) {
    return { ok: false, appliedFields: [], note: "未打开右侧「字段设置」面板（可能该控件已存在数据并被锁定）。" };
  }

  // Verify the right panel actually switched to this block's widget type (never overwrite a previously selected block)
  if (expectedType) {
    const typeItem = findPanelFormItem(panel, "字段类型");
    const typeInputVal = normalizeText(typeItem?.querySelector<HTMLInputElement>("input")?.value || "");
    if (
      typeInputVal &&
      typeInputVal !== expectedType &&
      !typeInputVal.includes(expectedType) &&
      !expectedType.includes(typeInputVal)
    ) {
      return {
        ok: false,
        appliedFields: [],
        panel,
        note: `右侧面板仍停留在「${typeInputVal}」，未能切换到目标控件「${expectedType}」。`
      };
    }
  }

  const appliedFields: string[] = [];

  // 1. 字段名称 (hidden by platform EditorLeftSet when isArray === true)
  if (!isArrayChild && typeof props.name === "string" && props.name.trim()) {
    const nameItem = findPanelFormItem(panel, "字段名称");
    const nameInput =
      nameItem?.querySelector<HTMLElement>('.math-segment-field__content[contenteditable="true"], input, textarea') ||
      panel.querySelector<HTMLElement>(
        '.field-name-container .math-segment-field__content[contenteditable="true"], .field-name-container input, .field-name-container textarea'
      );
    if (nameInput) {
      const val = props.name.trim();
      const ringEl = nameInput.closest<HTMLElement>(".math-segment-field") || nameInput;
      if (vis && !(await vis.spotlight(ringEl, `修改字段名称：${val}`, preDelay))) {
        return { ok: false, aborted: true, appliedFields, panel, note: "已手动停止页面自动操作。" };
      }
      setEditableControlValue(nameInput, val);
      appliedFields.push(`名称=${val}`);
      if (vis && !(await vis.hold(ringEl, `已修改字段名称：${val}`, afterDelay))) {
        return { ok: false, aborted: true, appliedFields, panel, note: "已手动停止页面自动操作。" };
      }
    }
  }

  // 2. 字段描述 (hidden by platform EditorLeftSet when isArray === true)
  if (!isArrayChild && typeof props.description === "string") {
    const descItem = findPanelFormItem(panel, "字段描述");
    const descInput =
      descItem?.querySelector<HTMLElement>('.math-segment-field__content[contenteditable="true"], textarea, input') ||
      panel.querySelector<HTMLElement>(
        '.math-segment-field__content[data-placeholder*="字段描述"], input[placeholder*="字段描述"], textarea[placeholder*="字段描述"]'
      );
    if (descInput) {
      const val = props.description.trim();
      const ringEl = descInput.closest<HTMLElement>(".math-segment-field") || descInput;
      if (vis && !(await vis.spotlight(ringEl, "修改字段描述", preDelay))) {
        return { ok: false, aborted: true, appliedFields, panel, note: "已手动停止页面自动操作。" };
      }
      setEditableControlValue(descInput, val);
      appliedFields.push("描述");
      if (vis && !(await vis.hold(ringEl, "已更新字段描述", afterDelay))) {
        return { ok: false, aborted: true, appliedFields, panel, note: "已手动停止页面自动操作。" };
      }
    }
  }

  // 3. 单位 (number / range)
  if (typeof props.unit === "string") {
    const unitItem = findPanelFormItem(panel, "单位");
    const unitInput =
      unitItem?.querySelector<HTMLElement>('.math-segment-field__content[contenteditable="true"], input') ||
      panel.querySelector<HTMLElement>(
        '.unit-container .math-segment-field__content[contenteditable="true"], .range-unit-container .math-segment-field__content[contenteditable="true"], .unit-container input, .range-unit-container input'
      );
    if (unitInput) {
      const val = props.unit.trim();
      const ringEl = unitInput.closest<HTMLElement>(".math-segment-field") || unitInput;
      if (vis && !(await vis.spotlight(ringEl, `设置单位：${val || "（清空）"}`, preDelay))) {
        return { ok: false, aborted: true, appliedFields, panel, note: "已手动停止页面自动操作。" };
      }
      setEditableControlValue(unitInput, val);
      appliedFields.push(`单位=${val || "空"}`);
      if (vis && !(await vis.hold(ringEl, `已设置单位：${val || "（空）"}`, afterDelay))) {
        return { ok: false, aborted: true, appliedFields, panel, note: "已手动停止页面自动操作。" };
      }
    }
  }

  // 4. 小数位数 (number / range)
  if (props.precision !== undefined) {
    const precItem = findPanelFormItem(panel, "小数位数");
    const precInput = precItem?.querySelector<HTMLInputElement>("input");
    if (precInput) {
      const val = props.precision === null ? "" : String(Math.max(0, Math.min(99, Math.floor(props.precision))));
      if (vis && !(await vis.spotlight(precInput, `设置小数位数：${val || "不限"}`, preDelay))) {
        return { ok: false, aborted: true, appliedFields, panel, note: "已手动停止页面自动操作。" };
      }
      setVueReactiveTextValue(precInput, val);
      appliedFields.push(`精度=${val || "不限"}`);
      if (vis && !(await vis.hold(precInput, `已设置小数位数：${val || "不限"}`, afterDelay))) {
        return { ok: false, aborted: true, appliedFields, panel, note: "已手动停止页面自动操作。" };
      }
    }
  }

  // 5. 范围 / 误差类型 (range)
  if (props.rangeMode === 0 || props.rangeMode === 1) {
    const modeItem = findPanelFormItem(panel, "类型");
    if (modeItem) {
      const wantLabel = props.rangeMode === 1 ? "误差" : "范围";
      const radio = Array.from(modeItem.querySelectorAll<HTMLElement>(".el-radio")).find(
        (r) => normalizeText(r.textContent) === wantLabel
      );
      if (radio) {
        if (vis && !(await vis.spotlight(radio, `切换为${wantLabel}模式`, preDelay))) {
          return { ok: false, aborted: true, appliedFields, panel, note: "已手动停止页面自动操作。" };
        }
        radio.click();
        appliedFields.push(wantLabel);
        if (vis && !(await vis.hold(radio, `已切换为${wantLabel}模式`, afterDelay))) {
          return { ok: false, aborted: true, appliedFields, panel, note: "已手动停止页面自动操作。" };
        }
      }
    }
  }

  // 6. 多图 / 多文件开关
  if (typeof props.multi === "boolean") {
    const multiItem = findPanelFormItem(panel, "允许多张图片") || findPanelFormItem(panel, "允许多份文件");
    if (multiItem) {
      const res = await setElSwitchInItem(
        multiItem,
        props.multi,
        props.multi ? "开启多选上传" : "关闭多选上传",
        vis
      );
      if (res.aborted) return { ok: false, aborted: true, appliedFields, panel, note: "已手动停止页面自动操作。" };
      if (res.ok) appliedFields.push(props.multi ? "多选=开" : "多选=关");
    }
  }

  // 7. 候选项（select）增 / 删 / 替换 (fixes option-group delete icon selection: 1st icon is delete, 2nd blue icon is add-sub-item)
  const hasOptionEdits =
    Array.isArray(props.options) ||
    (Array.isArray(props.addOptions) && props.addOptions.length > 0) ||
    (Array.isArray(props.removeOptions) && props.removeOptions.length > 0);
  if (hasOptionEdits) {
    const optContainer = panel.querySelector<HTMLElement>(".form-item-class");
    if (optContainer) {
      if (vis && !(await vis.spotlight(optContainer, "正在更新候选项列表…", preDelay))) {
        return { ok: false, aborted: true, appliedFields, panel, note: "已手动停止页面自动操作。" };
      }

      const getOptionRows = (): Array<{ row: HTMLElement; input: HTMLElement; delIcon: HTMLElement | null }> => {
        const inputs = Array.from(
          optContainer.querySelectorAll<HTMLElement>(
            '.math-segment-field__content[data-placeholder="选项名称"], input[placeholder="选项名称"]'
          )
        );
        return inputs.map((input) => {
          const row = input.closest<HTMLElement>(".flex") || input.parentElement || optContainer;
          // In EditorLeftSet, the 1st `.el-icon` (color #999999) is delete; the 2nd `.el-icon` (color #358de3, visible on option groups) is add-sub-item.
          const directIcons = Array.from(
            row.querySelectorAll<HTMLElement>(":scope > .el-icon, :scope > button, [class*='delete'], [class*='remove']")
          ).filter((el) => !el.closest(".math-segment-field") && isElementVisible(el));
          const fallbackIcons =
            directIcons.length > 0
              ? directIcons
              : Array.from(row.querySelectorAll<HTMLElement>(".el-icon, button, i, svg")).filter(
                  (el) => !el.closest(".math-segment-field") && isElementVisible(el)
                );
          const explicitDel = fallbackIcons.find((el) => {
            const cls = String(el.className || "").toLowerCase();
            return cls.includes("delete") || cls.includes("remove");
          });
          const nonAddIcons = fallbackIcons.filter((el) => {
            const styleStr = String(el.getAttribute("style") || "").toLowerCase();
            return !styleStr.includes("#358de3") && !styleStr.includes("53, 141, 227");
          });
          const delIcon = explicitDel || nonAddIcons[0] || fallbackIcons[0] || null;
          return { row, input, delIcon };
        });
      };

      const addOptionRow = async (label: string): Promise<boolean> => {
        if (vis?.aborted) return false;
        const addBtn = findButtonInContainer(optContainer, "添加选项");
        if (!addBtn) return false;
        const beforeCount = getOptionRows().length;
        addBtn.click();
        if (!(await abortableSleepMs(90, vis?.signal))) return false;
        const rows = getOptionRows();
        if (rows.length <= beforeCount) return false;
        const last = rows[rows.length - 1];
        if (!last) return false;
        setEditableControlValue(last.input, label);
        await abortableSleepMs(60, vis?.signal);
        return true;
      };

      let optionMutatedCount = 0;
      if (Array.isArray(props.options)) {
        // Clear existing rows from back to front with progress guard, then add requested options
        for (let guard = 0; guard < 40; guard++) {
          if (vis?.aborted) return { ok: false, aborted: true, appliedFields, panel, note: "已手动停止页面自动操作。" };
          const rows = getOptionRows();
          if (rows.length === 0) break;
          const last = rows[rows.length - 1];
          if (!last.delIcon) break;
          const beforeLen = rows.length;
          last.delIcon.click();
          if (!(await abortableSleepMs(60, vis?.signal))) {
            return { ok: false, aborted: true, appliedFields, panel, note: "已手动停止页面自动操作。" };
          }
          if (getOptionRows().length >= beforeLen) break;
        }
        let addedNow = 0;
        for (const opt of props.options) {
          if (vis?.aborted) return { ok: false, aborted: true, appliedFields, panel, note: "已手动停止页面自动操作。" };
          const clean = String(opt || "").trim();
          if (clean && (await addOptionRow(clean))) {
            addedNow++;
            optionMutatedCount++;
          }
        }
        if (addedNow > 0) appliedFields.push(`候选项=${addedNow}个`);
      } else {
        if (Array.isArray(props.removeOptions) && props.removeOptions.length > 0) {
          const removeSet = new Set(props.removeOptions.map((x) => normalizeText(x)).filter(Boolean));
          let removedNow = 0;
          for (let guard = 0; guard < 30; guard++) {
            if (vis?.aborted) return { ok: false, aborted: true, appliedFields, panel, note: "已手动停止页面自动操作。" };
            const rows = getOptionRows();
            const match = rows.find((r) => removeSet.has(normalizeText(readEditableControlValue(r.input))));
            if (!match || !match.delIcon) break;
            const beforeLen = rows.length;
            match.delIcon.click();
            if (!(await abortableSleepMs(70, vis?.signal))) {
              return { ok: false, aborted: true, appliedFields, panel, note: "已手动停止页面自动操作。" };
            }
            if (getOptionRows().length >= beforeLen) break;
            removedNow++;
            optionMutatedCount++;
          }
          if (removedNow > 0) appliedFields.push(`移除${removedNow}个候选项`);
        }
        if (Array.isArray(props.addOptions) && props.addOptions.length > 0) {
          const existingLabels = new Set(getOptionRows().map((r) => normalizeText(readEditableControlValue(r.input))));
          let addedNow = 0;
          for (const opt of props.addOptions) {
            if (vis?.aborted) return { ok: false, aborted: true, appliedFields, panel, note: "已手动停止页面自动操作。" };
            const clean = String(opt || "").trim();
            if (clean && !existingLabels.has(clean) && (await addOptionRow(clean))) {
              existingLabels.add(clean);
              addedNow++;
              optionMutatedCount++;
            }
          }
          if (addedNow > 0) appliedFields.push(`新增${addedNow}个候选项`);
        }
      }

      if (optionMutatedCount > 0 && vis && !(await vis.hold(optContainer, "已更新候选项列表", afterDelay))) {
        return { ok: false, aborted: true, appliedFields, panel, note: "已手动停止页面自动操作。" };
      }
    }
  }

  // 7b. 数组型（array）右侧「选择器」元素类型切换
  if (props.arrayItemType !== undefined && props.arrayItemType !== 7) {
    const selRes = await selectArrayItemTypeInRightPanel(panel, props.arrayItemType, vis, compact);
    if (selRes.aborted) {
      return { ok: false, aborted: true, appliedFields, panel, note: selRes.note };
    }
    if (!selRes.ok) {
      return { ok: false, appliedFields, panel, note: selRes.note };
    }
    appliedFields.push(`选择器=${selRes.label}`);
  }

  // 8. 是否必填
  if (typeof props.required === "boolean") {
    const reqItem = findPanelFormItem(panel, "是否必填");
    if (reqItem) {
      const res = await setElSwitchInItem(
        reqItem,
        props.required,
        props.required ? "设为必填" : "设为选填",
        vis
      );
      if (res.aborted) return { ok: false, aborted: true, appliedFields, panel, note: "已手动停止页面自动操作。" };
      if (res.ok) appliedFields.push(props.required ? "必填" : "选填");
    }
  }

  const ok = appliedFields.length > 0 || isArrayChild;
  return {
    ok,
    appliedFields,
    panel,
    note:
      appliedFields.length > 0
        ? `已原地更新属性：${appliedFields.join("、")}`
        : isArrayChild
          ? "数组内部元素属性已就绪"
          : "未在右侧「字段设置」面板中匹配到可修改的属性项。"
  };
}

function findParentContainerElementForAdd(
  parentPath: string,
  parentBlockId: string | undefined,
  snapshot: LiveEditorCanvasSnapshot
): {
  containerEl: HTMLElement | null;
  directSiblingBlocks: HTMLElement[];
  effectiveParentBlockId?: string;
  targetSectionId?: string;
} {
  const getDirectBlocks = (root: HTMLElement, isBlockRoot: boolean): HTMLElement[] => {
    const all = Array.from(root.querySelectorAll<HTMLElement>(".editor-bock[data-block-id]"));
    return all.filter((el) => {
      const parentBlock = el.parentElement?.closest<HTMLElement>(".editor-bock[data-block-id]");
      return isBlockRoot ? parentBlock === root : parentBlock === null;
    });
  };

  // If the resolved container is an `array` block (which has NO drop zone of its own),
  // automatically unwrap to its inner composite child block (table/container/shengcheng)
  // so adding branches/columns/children into an existing array lands natively inside it.
  const resolveBlockContainer = (
    blockEl: HTMLElement
  ): {
    containerEl: HTMLElement;
    directSiblingBlocks: HTMLElement[];
    effectiveParentBlockId: string;
    targetSectionId?: string;
  } => {
    const bid = (blockEl.getAttribute("data-block-id") || "").trim();
    const wKey = (blockEl.getAttribute("data-key") || "").trim();
    const secId = snapshot.widgets.find((w) => w.blockId === bid)?.sectionId;
    if (wKey === "array") {
      const innerDirect = getDirectBlocks(blockEl, true);
      const innerComposite = innerDirect.find((k) =>
        ["table", "container", "shengcheng"].includes((k.getAttribute("data-key") || "").trim())
      );
      if (innerComposite) {
        const innerBid = (innerComposite.getAttribute("data-block-id") || "").trim();
        return {
          containerEl: innerComposite,
          directSiblingBlocks: getDirectBlocks(innerComposite, true),
          effectiveParentBlockId: innerBid,
          targetSectionId: secId
        };
      }
    }
    return {
      containerEl: blockEl,
      directSiblingBlocks: getDirectBlocks(blockEl, true),
      effectiveParentBlockId: bid,
      targetSectionId: secId
    };
  };

  if (parentBlockId) {
    const parentEl = findBlockElementById(parentBlockId);
    if (parentEl) {
      return resolveBlockContainer(parentEl);
    }
  }

  // First check whether parentPath directly names a top-level section (e.g. "对象", "操作", "结果",
  // "results[0]") so a leaf widget that happens to be named "结果" NEVER hijacks the section!
  const clean = parentPath.trim().replace(/\s*[>→]\s*/g, "/").replace(/\./g, "/");
  const cleanSegs = clean.split("/").filter(Boolean);
  const isSingleSectionRef = cleanSegs.length === 1;
  if (!isSingleSectionRef) {
    const targetWidget = resolveTargetWidgetFromSnapshot(snapshot, { path: parentPath });
    if (targetWidget && ["array", "table", "container", "shengcheng"].includes(targetWidget.widgetKey)) {
      const el = findBlockElementById(targetWidget.blockId);
      if (el) {
        return resolveBlockContainer(el);
      }
    }
  }

  const head = cleanSegs[0] || "";
  let secInfo = snapshot.sections.find((s) => s.label === head || s.id === head);
  if (!secInfo) {
    if (/^object$/i.test(head) || head === "对象") secInfo = snapshot.sections.find((s) => s.kind === "object");
    else if (/^templatePart$/i.test(head) || head === "模板片段") secInfo = snapshot.sections.find((s) => s.kind === "templatePart");
    else if (/^operations?(\[\d+\])?$/i.test(head) || head.startsWith("操作")) {
      const m = head.match(/\[(\d+)\]/);
      const idx = m ? Number(m[1]) : 0;
      secInfo = snapshot.sections.find((s) => s.kind === "operation" && s.index === idx) || snapshot.sections.find((s) => s.kind === "operation");
    } else if (/^results?(\[\d+\])?$/i.test(head) || head.startsWith("结果")) {
      const m = head.match(/\[(\d+)\]/);
      const idx = m ? Number(m[1]) : 0;
      secInfo = snapshot.sections.find((s) => s.kind === "result" && s.index === idx) || snapshot.sections.find((s) => s.kind === "result");
    }
  }

  if (secInfo) {
    const secEl = Array.from(document.querySelectorAll<HTMLElement>(`[data-section-id="${CSS.escape(secInfo.id)}"]`)).find(
      (el) => Boolean(el.matches(".editor_center_form_drag") || el.querySelector(".editor_center_form_drag"))
    );
    if (secEl) {
      return {
        containerEl: secEl,
        directSiblingBlocks: getDirectBlocks(secEl, false),
        effectiveParentBlockId: undefined,
        targetSectionId: secInfo.id
      };
    }
  }

  // Fallback for single-segment container widget name (e.g. "体液检测")
  if (isSingleSectionRef) {
    const targetWidget = resolveTargetWidgetFromSnapshot(snapshot, { fieldName: head });
    if (targetWidget && ["array", "table", "container", "shengcheng"].includes(targetWidget.widgetKey)) {
      const el = findBlockElementById(targetWidget.blockId);
      if (el) {
        return resolveBlockContainer(el);
      }
    }
  }

  return { containerEl: null, directSiblingBlocks: [] };
}

/* ==================== Human-Like Native SortableJS Drag-and-Drop Engine ==================== */

export function findPaletteWidgetItem(widgetKey: string): HTMLElement | null {
  const safeKey = String(widgetKey || "").trim();
  if (!safeKey) return null;
  const escaped = typeof CSS !== "undefined" && CSS.escape ? CSS.escape(safeKey) : safeKey;
  const exact = document.querySelector<HTMLElement>(`.componentTypeMap [data-key="${escaped}"]`);
  if (exact && isElementVisible(exact)) return exact;
  const fallback = Array.from(
    document.querySelectorAll<HTMLElement>(".componentTypeMap > div, .componentTypeMap-item [data-key]")
  ).find((el) => (el.getAttribute("data-key") || "").trim() === safeKey && isElementVisible(el));
  return fallback || exact || null;
}

export function findDropZoneForParent(
  containerEl: HTMLElement | null,
  parentBlockId?: string
): { dropZoneEl: HTMLElement | null; activateEl: HTMLElement | null; isNested: boolean } {
  if (!containerEl) return { dropZoneEl: null, activateEl: null, isNested: false };

  const isBlockRoot = containerEl.matches?.(".editor-bock[data-block-id]") || Boolean(parentBlockId);
  if (isBlockRoot) {
    let targetRoot = containerEl;
    let bid = parentBlockId || (containerEl.getAttribute("data-block-id") || "").trim();
    // ArrayLayout never renders a `.editor_center_form_drag` directly — auto-unwrap to its inner composite child if present
    if ((containerEl.getAttribute("data-key") || "").trim() === "array") {
      const innerComposite = Array.from(containerEl.querySelectorAll<HTMLElement>(".editor-bock[data-block-id]")).find(
        (el) =>
          el.parentElement?.closest<HTMLElement>(".editor-bock[data-block-id]") === containerEl &&
          ["table", "container", "shengcheng"].includes((el.getAttribute("data-key") || "").trim())
      );
      if (innerComposite) {
        targetRoot = innerComposite;
        bid = (innerComposite.getAttribute("data-block-id") || "").trim();
      }
    }
    const escapedBid = bid && typeof CSS !== "undefined" && CSS.escape ? CSS.escape(bid) : bid;
    const directZone =
      (escapedBid
        ? targetRoot.querySelector<HTMLElement>(`.editor_center_form_drag[data-block-id="${escapedBid}"]`)
        : null) ||
      Array.from(targetRoot.querySelectorAll<HTMLElement>(".editor_center_form_drag")).find(
        (z) => z.closest<HTMLElement>(".editor-bock[data-block-id]") === targetRoot
      ) ||
      null;
    const activateEl =
      directZone?.closest<HTMLElement>(".ArrayLayout") ||
      targetRoot.querySelector<HTMLElement>(".ArrayLayout") ||
      directZone;
    return { dropZoneEl: directZone, activateEl, isNested: true };
  }

  // Top-level section (`[data-section-id="..."]`)
  const directZone = containerEl.matches?.(".editor_center_form_drag")
    ? containerEl
    : Array.from(containerEl.querySelectorAll<HTMLElement>(".editor_center_form_drag")).find(
        (z) => !z.closest(".editor-bock[data-block-id]")
      ) || null;
  const activateEl =
    containerEl.closest<HTMLElement>(".editor_center_form") ||
    document.querySelector<HTMLElement>(".editor_center_form") ||
    directZone;
  return { dropZoneEl: directZone, activateEl, isNested: false };
}

function createSyntheticDataTransfer(): DataTransfer | null {
  try {
    if (typeof DataTransfer === "function") {
      return new DataTransfer();
    }
  } catch {
    // ignore in restricted environments
  }
  return null;
}

function dispatchDragPointerEvent(
  target: EventTarget,
  type: "pointerdown" | "mousedown" | "mouseup",
  x: number,
  y: number
): void {
  const init: MouseEventInit = {
    bubbles: true,
    cancelable: true,
    button: 0,
    buttons: type === "mouseup" ? 0 : 1,
    clientX: Math.round(x),
    clientY: Math.round(y),
    view: typeof window !== "undefined" ? window : undefined
  };
  try {
    if (type === "pointerdown" && typeof PointerEvent === "function") {
      target.dispatchEvent(
        new PointerEvent(type, {
          ...init,
          pointerId: 1,
          pointerType: "mouse",
          isPrimary: true
        })
      );
      return;
    }
  } catch {
    // fallback to MouseEvent
  }
  try {
    if (typeof MouseEvent === "function") {
      target.dispatchEvent(new MouseEvent(type, init));
      return;
    }
  } catch {
    // fallback to basic Event
  }
  const ev = new Event(type, { bubbles: true, cancelable: true }) as Event & {
    clientX?: number;
    clientY?: number;
    button?: number;
  };
  ev.clientX = Math.round(x);
  ev.clientY = Math.round(y);
  ev.button = 0;
  target.dispatchEvent(ev);
}

function dispatchSyntheticDragEvent(
  target: EventTarget,
  type: "dragstart" | "dragenter" | "dragover" | "drop" | "dragend",
  x: number,
  y: number,
  dataTransfer: DataTransfer | null
): void {
  const init: DragEventInit = {
    bubbles: true,
    cancelable: true,
    clientX: Math.round(x),
    clientY: Math.round(y),
    ...(dataTransfer ? { dataTransfer } : {})
  };
  try {
    if (typeof DragEvent === "function") {
      target.dispatchEvent(new DragEvent(type, init));
      return;
    }
  } catch {
    // fallback to Event when running in synthetic DOM tests
  }
  const ev = new Event(type, { bubbles: true, cancelable: true }) as Event & {
    clientX?: number;
    clientY?: number;
    dataTransfer?: DataTransfer | null;
  };
  ev.clientX = Math.round(x);
  ev.clientY = Math.round(y);
  ev.dataTransfer = dataTransfer;
  target.dispatchEvent(ev);
}

export interface NativeSortableDragParams {
  sourceEl: HTMLElement;
  dropZoneEl: HTMLElement;
  activateEl?: HTMLElement | null;
  isNestedTarget?: boolean;
  referenceSiblingEl?: HTMLElement | null;
  insertPosition: "before" | "after" | "inside";
  ghostLabel: string;
  hudLabel: string;
  accent?: VisualActionAccent;
  compact?: boolean;
  visual?: VisualTaskHandle;
}

/**
 * Resolves the actual SortableJS direct-child item element inside `.editor_center_form_drag`
 * (in platform `EditorBock`, each draggable item is a wrapper `<div>` containing `.editor-bock[data-block-id]`).
 */
function resolveSortableDragItemElement(sourceEl: HTMLElement): HTMLElement {
  const fromZone = sourceEl.closest<HTMLElement>(".editor_center_form_drag, .componentTypeMap");
  if (!fromZone) return sourceEl;
  let cur: HTMLElement | null = sourceEl;
  let guard = 0;
  while (cur && cur.parentElement && cur.parentElement !== fromZone && guard++ < 8) {
    cur = cur.parentElement;
  }
  return cur && cur.parentElement === fromZone ? cur : sourceEl;
}

/**
 * Executes a real human-like SortableJS / vuedraggable HTML5 drag-and-drop sequence:
 * - Resolves the true SortableJS direct-child wrapper `dragItemEl` (avoiding double pointerdown/mousedown lockouts)
 * - Activates top-level `.editor_center_form` early and waits out the platform's 200ms `mt(true, true)` timer
 * - Targets `.editor-bock-header` for `before` and parent `dropZoneEl` bottom for container `after` so nested
 *   `.ArrayLayout` `@dragenter.stop="Gs"` (`closeDraggable(false)`) is NEVER accidentally triggered.
 */
export async function performNativeSortableDrag(
  params: NativeSortableDragParams
): Promise<{ ok: boolean; aborted?: boolean; note?: string }> {
  const {
    sourceEl,
    dropZoneEl,
    activateEl,
    isNestedTarget = false,
    referenceSiblingEl,
    insertPosition,
    ghostLabel,
    hudLabel,
    accent,
    compact = false,
    visual
  } = params;

  if (visual?.aborted) {
    return { ok: false, aborted: true, note: "已手动停止页面自动操作。" };
  }
  if (accent) {
    visual?.setAccent(accent);
  }

  // 1. Scroll the destination slot into view FIRST while the sticky top palette stays anchored at top
  const scrollAnchor = referenceSiblingEl || dropZoneEl;
  try {
    scrollAnchor.scrollIntoView?.({ behavior: "smooth", block: "center", inline: "nearest" });
  } catch {
    // ignore scroll failure
  }
  if (!(await abortableSleepMs(compact ? 70 : 140, visual?.signal))) {
    return { ok: false, aborted: true, note: "已手动停止页面自动操作。" };
  }

  // Ensure source element is visible (e.g. when moving an existing block scrolled out of view)
  const preSrcRect = sourceEl.getBoundingClientRect();
  if (preSrcRect.bottom < 0 || preSrcRect.top > (window.innerHeight || 800)) {
    try {
      sourceEl.scrollIntoView?.({ behavior: "smooth", block: "nearest", inline: "nearest" });
    } catch {
      // ignore
    }
    if (!(await abortableSleepMs(compact ? 60 : 120, visual?.signal))) {
      return { ok: false, aborted: true, note: "已手动停止页面自动操作。" };
    }
  }

  // 2. Highlight source item briefly so the user sees what is being picked up
  if (visual && !(await visual.spotlight(sourceEl, hudLabel, compact ? 95 : 210, accent))) {
    return { ok: false, aborted: true, note: "已手动停止页面自动操作。" };
  }

  const dragItemEl = resolveSortableDragItemElement(sourceEl);
  const srcRect = sourceEl.getBoundingClientRect();
  const startX = srcRect.left + Math.max(8, srcRect.width / 2);
  const startY = srcRect.top + Math.max(8, srcRect.height / 2);

  // Compute live drop target & coordinates (called BOTH pre-flight for cursor animation
  // AND freshly post-flight right before dispatching dragover/drop so layout/scroll shifts never desync!).
  const measureDropGeometry = () => {
    const zoneRect = dropZoneEl.getBoundingClientRect();
    const refHeaderEl = referenceSiblingEl?.querySelector<HTMLElement>(":scope > .editor-bock-header") || null;
    const refRect = referenceSiblingEl ? referenceSiblingEl.getBoundingClientRect() : null;
    const refWrapperRect = referenceSiblingEl
      ? resolveSortableDragItemElement(referenceSiblingEl).getBoundingClientRect()
      : null;
    const refHeaderRect = refHeaderEl ? refHeaderEl.getBoundingClientRect() : null;
    const refBottomEdge = refRect ? Math.max(refRect.bottom, refWrapperRect?.bottom ?? refRect.bottom) : zoneRect.bottom;
    const refTopEdge = refRect ? Math.min(refRect.top, refWrapperRect?.top ?? refRect.top) : zoneRect.top;

    let dropX = zoneRect.left + Math.max(16, zoneRect.width / 2);
    let dropY = zoneRect.top + Math.min(44, Math.max(12, zoneRect.height / 2));
    let dropGuideRect: { top: number; left: number; width: number; height: number; mode: "line" | "box" } = {
      top: zoneRect.top,
      left: zoneRect.left,
      width: Math.max(40, zoneRect.width),
      height: Math.max(48, Math.min(140, zoneRect.height || 80)),
      mode: "box"
    };
    let hoverTarget: HTMLElement = dropZoneEl;

    if (refRect && insertPosition === "before") {
      // Aim at `.editor-bock-header` upper edge (sibling of `.render > .ArrayLayout`, never triggers closeDraggable)
      const safeTopRect = refHeaderRect && refHeaderRect.height > 0 ? refHeaderRect : refRect;
      hoverTarget = refHeaderEl || referenceSiblingEl || dropZoneEl;
      dropX = safeTopRect.left + Math.max(16, safeTopRect.width / 2);
      dropY = safeTopRect.top + Math.min(6, Math.max(2, safeTopRect.height * 0.2));
      dropGuideRect = {
        top: refTopEdge - 2,
        left: refRect.left,
        width: Math.max(40, refRect.width),
        height: 3,
        mode: "line"
      };
    } else if (refRect && insertPosition === "after") {
      // For ALL end-of-container appends (both leaves AND nested containers/tables), dispatch directly onto
      // `dropZoneEl` with `clientY > lastChild.bottom + 10` so SortableJS `_ghostIsLast` ALWAYS appends at the end
      // (both vertical & horizontal `ie=10`) without ever triggering midpoint flip-before or `.ArrayLayout` `closeDraggable(false)`.
      hoverTarget = dropZoneEl;
      dropX = refRect.left + Math.max(16, refRect.width / 2);
      dropY = refBottomEdge + 12;
      dropGuideRect = {
        top: refBottomEdge + 2,
        left: refRect.left,
        width: Math.max(40, refRect.width),
        height: 3,
        mode: "line"
      };
    }

    return { hoverTarget, dropX, dropY, dropGuideRect };
  };

  let geom = measureDropGeometry();
  const dataTransfer = createSyntheticDataTransfer();
  let dragStarted = false;

  const cleanupSortableDrag = () => {
    if (!dragStarted) return;
    dragStarted = false;
    try {
      dispatchSyntheticDragEvent(dragItemEl, "dragend", geom.dropX, geom.dropY, dataTransfer);
      if (dragItemEl !== sourceEl) {
        dispatchSyntheticDragEvent(sourceEl, "dragend", geom.dropX, geom.dropY, dataTransfer);
      }
    } catch {
      // ignore cleanup error
    }
    try {
      dispatchDragPointerEvent(document, "mouseup", geom.dropX, geom.dropY);
    } catch {
      // ignore cleanup error
    }
  };

  try {
    // 3. Initiate SortableJS tap + native dragstart on the true draggable item
    const wasItemDraggable = dragItemEl.draggable === true;
    const wasSrcDraggable = sourceEl.draggable === true;
    dispatchDragPointerEvent(sourceEl, "pointerdown", startX, startY);
    const armedByPointer =
      (!wasItemDraggable && dragItemEl.draggable === true) ||
      (!wasSrcDraggable && sourceEl.draggable === true) ||
      Boolean(dragItemEl.classList?.contains("sortable-chosen")) ||
      Boolean(dragItemEl.classList?.contains("chosenClass")) ||
      Boolean(sourceEl.classList?.contains("sortable-chosen")) ||
      Boolean(sourceEl.classList?.contains("chosenClass"));
    if (!armedByPointer) {
      dispatchDragPointerEvent(sourceEl, "mousedown", startX, startY);
    }

    dispatchSyntheticDragEvent(dragItemEl, "dragstart", startX, startY, dataTransfer);
    dragStarted = true;
    // Allow SortableJS `_nextTick(_dragStarted)` to finish registering drag state
    if (!(await abortableSleepMs(20, visual?.signal))) {
      cleanupSortableDrag();
      return { ok: false, aborted: true, note: "已手动停止页面自动操作。" };
    }

    // For top-level sections, platform `.editor_center_form` `@dragenter.stop="mt(true, true)"` has a 200ms setTimeout
    // before unlocking `X.put = true`. Trigger it immediately so the timer finishes during the cursor flight!
    let topActivateStartedAt = 0;
    const needsTopSectionUnlock = !isNestedTarget && Boolean(activateEl && activateEl !== dropZoneEl);
    if (needsTopSectionUnlock && activateEl) {
      dispatchSyntheticDragEvent(activateEl, "dragenter", geom.dropX, geom.dropY, dataTransfer);
      topActivateStartedAt = Date.now();
    }

    // 4. Fly the virtual pointer + dragged widget pill smoothly WITHOUT dispatching premature mid-flight
    // `dragover` events (which previously hit above-target Y coords at 72% flight and reversed sibling order!).
    if (visual) {
      const okFly = await visual.drag({
        from: { x: startX, y: startY },
        to: { x: geom.dropX, y: geom.dropY },
        ghostLabel,
        hudLabel,
        accent,
        dropGuideRect: geom.dropGuideRect,
        durationMs: compact ? 270 : 520
      });
      if (!okFly) {
        cleanupSortableDrag();
        return { ok: false, aborted: true, note: "已手动停止页面自动操作。" };
      }
    }

    // Guarantee platform 200ms `mt(true, true)` timer has elapsed before final hover & drop on top-level sections
    if (needsTopSectionUnlock && topActivateStartedAt > 0) {
      const remaining = 245 - (Date.now() - topActivateStartedAt);
      if (remaining > 0 && !(await abortableSleepMs(remaining, visual?.signal))) {
        cleanupSortableDrag();
        return { ok: false, aborted: true, note: "已手动停止页面自动操作。" };
      }
    }

    // 5. Re-measure fresh post-flight DOM coordinates (immune to smooth-scroll or layout shifts) & hover ONCE
    geom = measureDropGeometry();
    const { hoverTarget, dropX, dropY } = geom;
    if (activateEl && activateEl !== hoverTarget && !needsTopSectionUnlock) {
      dispatchSyntheticDragEvent(activateEl, "dragenter", dropX, dropY, dataTransfer);
    }
    dispatchSyntheticDragEvent(dropZoneEl, "dragenter", dropX, dropY, dataTransfer);
    if (hoverTarget !== dropZoneEl) {
      dispatchSyntheticDragEvent(hoverTarget, "dragenter", dropX, dropY, dataTransfer);
    }
    dispatchSyntheticDragEvent(hoverTarget, "dragover", dropX, dropY, dataTransfer);
    if (insertPosition === "inside") {
      dispatchSyntheticDragEvent(document, "dragover", dropX, dropY, dataTransfer);
    }

    if (!(await abortableSleepMs(compact ? 45 : 70, visual?.signal))) {
      cleanupSortableDrag();
      return { ok: false, aborted: true, note: "已手动停止页面自动操作。" };
    }

    // 6. Commit drop + dragend -> triggers vuedraggable `onAdd` / `onUpdate` / `clone` natively
    dispatchSyntheticDragEvent(hoverTarget, "drop", dropX, dropY, dataTransfer);
    cleanupSortableDrag();
    return { ok: true };
  } catch (err) {
    cleanupSortableDrag();
    return {
      ok: false,
      note: `原生拖拽执行异常：${err instanceof Error ? err.message : "DRAG_ERROR"}`
    };
  }
}

function buildPropsPatchForDraggedField(field: TemplateDesignFieldIR, isArrayChild = false): CanvasWidgetPropsPatch {
  return {
    ...(!isArrayChild ? { name: field.name, description: field.description ?? "" } : {}),
    required: Boolean(field.r),
    ...(field.t === 2 || field.t === 3
      ? {
          unit: field.unit ?? "",
          precision: field.precision ?? null
        }
      : {}),
    ...(field.t === 3 ? { rangeMode: field.rangeMode ?? 0 } : {}),
    ...(field.t === 4 || field.t === 5 ? { multi: Boolean(field.multi) } : {}),
    ...(field.t === 6 && field.options?.length ? { options: field.options } : {})
  };
}

function extractDirectChildFields(field: TemplateDesignFieldIR): TemplateDesignFieldIR[] {
  if (field.t === 7 && field.item) return [field.item];
  if (field.t === 8 && Array.isArray(field.columns)) return field.columns;
  if (field.t === 9 && Array.isArray(field.children)) return field.children;
  if (field.t === 10 && Array.isArray(field.choices)) return field.choices;
  return [];
}

/**
 * Resolves the exact target sibling block and insert mode ("before" | "after" | "inside")
 * for an insertion anchor (`index`, `position`, `beforeField`, `afterField`).
 */
function resolveDropSlotFromSiblings(
  directSiblingBlocks: HTMLElement[],
  snapshot: LiveEditorCanvasSnapshot,
  anchor: {
    index?: number;
    position?: "start" | "end";
    beforeField?: string;
    afterField?: string;
  },
  excludeBlockId?: string
): { referenceSiblingEl: HTMLElement | null; insertPosition: "before" | "after" | "inside" } {
  const filteredBlocks = excludeBlockId
    ? directSiblingBlocks.filter((el) => (el.getAttribute("data-block-id") || "").trim() !== excludeBlockId)
    : directSiblingBlocks;
  if (filteredBlocks.length === 0) {
    return { referenceSiblingEl: null, insertPosition: "inside" };
  }
  const byId = new Map(snapshot.widgets.map((w) => [w.blockId, w.fieldName]));
  const siblingNames = filteredBlocks.map((el) => {
    const bid = (el.getAttribute("data-block-id") || "").trim();
    return byId.get(bid) || "";
  });
  const targetIdx = resolveInsertionIndex(siblingNames, anchor);
  if (targetIdx === undefined || targetIdx >= filteredBlocks.length) {
    return { referenceSiblingEl: filteredBlocks[filteredBlocks.length - 1], insertPosition: "after" };
  }
  return { referenceSiblingEl: filteredBlocks[targetIdx], insertPosition: "before" };
}

/**
 * Waits for Vue to mount the direct `isArray: true` child `.editor-bock[data-block-id]`
 * inside an `ArrayLayout` after selecting its element type in the right-panel「选择器」.
 */
async function waitForArrayInnerChildBlock(
  arrayBlockEl: HTMLElement,
  expectedWidgetKey: string,
  prevChildIds: ReadonlySet<string>,
  signal?: AbortSignal
): Promise<{ el: HTMLElement; blockId: string } | null> {
  for (let w = 0; w < 18; w++) {
    if (!(await abortableSleepMs(75, signal))) return null;
    const directKids = Array.from(arrayBlockEl.querySelectorAll<HTMLElement>(".editor-bock[data-block-id]")).filter(
      (el) => el.parentElement?.closest<HTMLElement>(".editor-bock[data-block-id]") === arrayBlockEl
    );
    const fresh = directKids.find((el) => {
      const bid = (el.getAttribute("data-block-id") || "").trim();
      if (!bid) return false;
      if (!prevChildIds.has(bid)) return true;
      return Boolean(expectedWidgetKey && (el.getAttribute("data-key") || "").trim() === expectedWidgetKey);
    });
    if (fresh) {
      const bid = (fresh.getAttribute("data-block-id") || "").trim();
      if (bid) return { el: fresh, blockId: bid };
    }
  }
  return null;
}

/**
 * Populates an `array` (t=7) block's element natively via right-panel「选择器」→ waits for the
 * platform `isArray: true` inner block → fills its applicable properties → recursively drags any
 * nested children (e.g. `数组 → 生成器 → 表格 → 多列`) directly inside that inner composite block.
 */
async function configureArrayElementTreeNatively(params: {
  arrayBlockEl: HTMLElement;
  arrayBlockId: string;
  arrayPath: string;
  itemField: TemplateDesignFieldIR;
  panel?: HTMLElement | null;
  accent: VisualActionAccent;
  compact: boolean;
  stepPrefix: string;
  visual?: VisualTaskHandle;
}): Promise<{ ok: boolean; aborted?: boolean; innerBlockId?: string; addedCount: number; note?: string }> {
  const { arrayBlockEl, arrayBlockId, arrayPath, itemField, accent, compact, stepPrefix, visual } = params;
  if (itemField.t === 7) {
    return { ok: false, addedCount: 0, note: "数组型内部禁止嵌套数组型组件。" };
  }
  const innerWidgetKey = TYPE_CODE_TO_WIDGET_KEY[itemField.t];
  const innerTypeLabel = ARRAY_SELECTOR_PLATFORM_LABELS[itemField.t] || TEMPLATE_WIDGET_LABELS[itemField.t] || `类型${itemField.t}`;
  if (!innerWidgetKey) {
    return { ok: false, addedCount: 0, note: `未知数组元素控件类型 t=${itemField.t}` };
  }

  let panel = params.panel && isElementVisible(params.panel) ? params.panel : null;
  if (!panel || !findPanelFormItem(panel, "选择器")) {
    arrayBlockEl.click();
    if (!(await abortableSleepMs(140, visual?.signal))) {
      return { ok: false, aborted: true, addedCount: 0, note: "已手动停止页面自动操作。" };
    }
    panel = await ensureRightFieldSettingsPanelVisible();
  }
  if (!panel || !isElementVisible(panel)) {
    return { ok: false, addedCount: 0, note: "未打开数组的右侧「字段设置」面板以选择数组元素类型。" };
  }

  const prevChildIds = new Set(
    Array.from(arrayBlockEl.querySelectorAll<HTMLElement>(".editor-bock[data-block-id]")).map((el) =>
      (el.getAttribute("data-block-id") || "").trim()
    )
  );
  const selRes = await selectArrayItemTypeInRightPanel(panel, itemField.t, visual, compact);
  if (selRes.aborted) return { ok: false, aborted: true, addedCount: 0, note: selRes.note };
  if (!selRes.ok) return { ok: false, addedCount: 0, note: selRes.note };

  const refreshedArrayEl = findBlockElementById(arrayBlockId) || arrayBlockEl;
  const innerMounted = await waitForArrayInnerChildBlock(
    refreshedArrayEl,
    innerWidgetKey,
    prevChildIds,
    visual?.signal
  );
  if (visual?.aborted) {
    return { ok: false, aborted: true, addedCount: 0, note: "已手动停止页面自动操作。" };
  }
  if (!innerMounted) {
    return {
      ok: false,
      addedCount: 0,
      note: `已在数组「选择器」选定「${innerTypeLabel}」，但画布未挂载对应的内部子控件。`
    };
  }

  // Apply right-panel props for the `isArray: true` inner block (skipping hidden 字段名称 / 字段描述)
  visual?.setAccent(accent);
  const innerProps = buildPropsPatchForDraggedField(itemField, true);
  const innerEdit = await applyWidgetPropsInRightPanel(innerMounted.el, innerProps, visual, {
    isArrayChild: true,
    compact,
    expectedTypeLabel: innerTypeLabel
  });
  if (innerEdit.aborted) {
    return { ok: false, aborted: true, innerBlockId: innerMounted.blockId, addedCount: 1, note: innerEdit.note };
  }
  if (!innerEdit.ok) {
    return {
      ok: false,
      innerBlockId: innerMounted.blockId,
      addedCount: 1,
      note: `数组元素「${innerTypeLabel}」属性设置失败：${innerEdit.note}`
    };
  }

  // Recursively drag any composite children (e.g. Generator choices -> Table -> Columns) into the inner block
  let totalAdded = 1;
  const grandChildren = extractDirectChildFields(itemField);
  const innerDisplay = itemField.name && itemField.name !== "元素" ? `${arrayPath}/${itemField.name}` : arrayPath;
  for (let gi = 0; gi < grandChildren.length; gi++) {
    const gc = grandChildren[gi];
    const gcRes = await dragAddFieldTreeNatively({
      parentPath: innerDisplay,
      parentBlockId: innerMounted.blockId,
      field: gc,
      accent,
      compact,
      stepPrefix: `${stepPrefix}(子项 ${gi + 1}/${grandChildren.length}) `,
      visual
    });
    if (gcRes.aborted) {
      return {
        ok: false,
        aborted: true,
        innerBlockId: innerMounted.blockId,
        addedCount: totalAdded + gcRes.addedCount,
        note: gcRes.note
      };
    }
    if (!gcRes.ok) {
      return {
        ok: false,
        innerBlockId: innerMounted.blockId,
        addedCount: totalAdded + gcRes.addedCount,
        note: gcRes.note
      };
    }
    totalAdded += gcRes.addedCount;
  }

  return { ok: true, innerBlockId: innerMounted.blockId, addedCount: totalAdded };
}

/**
 * Recursively drags a field (and any nested child fields for containers/tables/arrays/generators)
 * from the top palette bar directly into the live canvas and fills all right-hand panel properties.
 * For `array` (t=7), selects `field.item.t` in the right-panel「选择器」instead of dropping into `ArrayLayout`.
 */
async function dragAddFieldTreeNatively(params: {
  parentPath: string;
  parentBlockId?: string;
  field: TemplateDesignFieldIR;
  anchor?: {
    index?: number;
    position?: "start" | "end";
    beforeField?: string;
    afterField?: string;
  };
  accent?: VisualActionAccent;
  compact?: boolean;
  stepPrefix: string;
  visual?: VisualTaskHandle;
}): Promise<{ ok: boolean; aborted?: boolean; blockId?: string; addedCount: number; note?: string }> {
  const { parentPath, parentBlockId, field, anchor, accent = "add", stepPrefix, visual } = params;
  const compact = params.compact ?? countFieldTreeNodes(field) > 12;
  const widgetKey = TYPE_CODE_TO_WIDGET_KEY[field.t];
  const typeLabel = TEMPLATE_WIDGET_LABELS[field.t] || `类型${field.t}`;
  const fullTypeLabel = ARRAY_SELECTOR_PLATFORM_LABELS[field.t] || typeLabel;
  if (!widgetKey) {
    return { ok: false, addedCount: 0, note: `未知控件类型 t=${field.t}` };
  }

  const paletteEl = findPaletteWidgetItem(widgetKey);
  if (!paletteEl) {
    return { ok: false, addedCount: 0, note: `未在顶部组件栏找到「${typeLabel}」(${widgetKey})` };
  }

  const snapshot = readLiveEditorWidgetTree();
  if (!snapshot) {
    return { ok: false, addedCount: 0, note: "当前页面未检测到模板编辑器画布。" };
  }
  const { containerEl, directSiblingBlocks, effectiveParentBlockId, targetSectionId } =
    findParentContainerElementForAdd(parentPath, parentBlockId, snapshot);
  const resolvedParentBid = effectiveParentBlockId || parentBlockId;
  const { dropZoneEl, activateEl, isNested } = findDropZoneForParent(containerEl, resolvedParentBid);
  if (!dropZoneEl) {
    return { ok: false, addedCount: 0, note: `未在画布中找到目标拖放区域「${parentPath}」` };
  }

  const { referenceSiblingEl, insertPosition } = resolveDropSlotFromSiblings(
    directSiblingBlocks,
    snapshot,
    anchor || {}
  );
  const byIdBefore = new Map(snapshot.widgets.map((w) => [w.blockId, w.fieldName]));
  const siblingNamesBefore = directSiblingBlocks.map(
    (el) => byIdBefore.get((el.getAttribute("data-block-id") || "").trim()) || ""
  );
  const resolvedExpectedIdx = resolveInsertionIndex(siblingNamesBefore, anchor || {});
  const expectedSiblingIdx =
    resolvedExpectedIdx === undefined ? directSiblingBlocks.length : resolvedExpectedIdx;

  const prevIds = new Set(
    Array.from(document.querySelectorAll<HTMLElement>(".editor-bock[data-block-id]")).map((el) =>
      (el.getAttribute("data-block-id") || "").trim()
    )
  );

  const dragRes = await performNativeSortableDrag({
    sourceEl: paletteEl,
    dropZoneEl,
    activateEl,
    isNestedTarget: isNested,
    referenceSiblingEl,
    insertPosition,
    ghostLabel: `${typeLabel} · ${field.name}`,
    hudLabel: `${stepPrefix}正在拖拽「${typeLabel}」到「${parentPath}」并设为「${field.name}」`,
    accent,
    compact,
    visual
  });
  if (dragRes.aborted) return { ok: false, aborted: true, addedCount: 0, note: dragRes.note };
  if (!dragRes.ok) return { ok: false, addedCount: 0, note: dragRes.note };

  // Wait up to ~1.2s for Vue reactive render to mount the new `.editor-bock[data-block-id]`
  let newEl: HTMLElement | null = null;
  let newBlockId = "";
  for (let w = 0; w < 15; w++) {
    if (!(await abortableSleepMs(compact ? 55 : 80, visual?.signal))) {
      return { ok: false, aborted: true, addedCount: 0, note: "已手动停止页面自动操作。" };
    }
    const allNow = Array.from(document.querySelectorAll<HTMLElement>(".editor-bock[data-block-id]"));
    const candidate = allNow.find((el) => {
      const bid = (el.getAttribute("data-block-id") || "").trim();
      return Boolean(bid && !prevIds.has(bid));
    });
    if (candidate) {
      newEl = candidate;
      newBlockId = (candidate.getAttribute("data-block-id") || "").trim();
      break;
    }
  }

  if (!newEl || !newBlockId) {
    return {
      ok: false,
      addedCount: 0,
      note: `拖放「${typeLabel}」后画布未挂载新控件（可能触发平台嵌套规则限制）。`
    };
  }

  // Verify the newly mounted block landed inside the expected parent container & section
  const actualParentEl = newEl.parentElement?.closest<HTMLElement>(".editor-bock[data-block-id]") || null;
  const actualParentBid = actualParentEl ? (actualParentEl.getAttribute("data-block-id") || "").trim() || null : null;
  const expectedParentBid = isNested ? resolvedParentBid || null : null;
  if (actualParentBid !== expectedParentBid) {
    return {
      ok: false,
      blockId: newBlockId,
      addedCount: 1,
      note: `拖入「${field.name}」后落点层级与预期「${parentPath}」不一致，将自动回退精确补丁。`
    };
  }
  if (targetSectionId) {
    const actualSecEl = newEl.closest<HTMLElement>("[data-section-id]");
    const actualSecId = (actualSecEl?.getAttribute("data-section-id") || "").trim();
    if (actualSecId && actualSecId !== targetSectionId) {
      return {
        ok: false,
        blockId: newBlockId,
        addedCount: 1,
        note: `拖入「${field.name}」后落在大区「${actualSecId}」而非目标区「${targetSectionId}」，将自动回退精确补丁。`
      };
    }
  }

  // Fast sibling-order verification: if layout shift or SortableJS invertSwap placed the newly added block
  // at the wrong sibling index (e.g. before the previous column instead of after it), perform ONE quick
  // in-place native reorder drag before continuing (preserving zero re-import & pull:true).
  const readDirectSiblingIdsInContainer = (): HTMLElement[] => {
    const root = isNested
      ? findBlockElementById(resolvedParentBid || "") || containerEl
      : containerEl;
    if (!root) return [];
    const all = Array.from(root.querySelectorAll<HTMLElement>(".editor-bock[data-block-id]"));
    return all.filter((el) => {
      const p = el.parentElement?.closest<HTMLElement>(".editor-bock[data-block-id]") || null;
      return isNested ? p === root : p === null;
    });
  };
  const siblingsAfterMount = readDirectSiblingIdsInContainer();
  const actualIdxAfterMount = siblingsAfterMount.findIndex(
    (el) => (el.getAttribute("data-block-id") || "").trim() === newBlockId
  );
  if (
    actualIdxAfterMount >= 0 &&
    siblingsAfterMount.length > 1 &&
    actualIdxAfterMount !== Math.min(expectedSiblingIdx, siblingsAfterMount.length - 1)
  ) {
    const clampedTargetIdx = Math.max(0, Math.min(expectedSiblingIdx, siblingsAfterMount.length - 1));
    const otherSiblings = siblingsAfterMount.filter(
      (el) => (el.getAttribute("data-block-id") || "").trim() !== newBlockId
    );
    let fixRefEl: HTMLElement | null = null;
    let fixPos: "before" | "after" | "inside" = "after";
    if (clampedTargetIdx >= otherSiblings.length) {
      fixRefEl = otherSiblings[otherSiblings.length - 1] || null;
      fixPos = fixRefEl ? "after" : "inside";
    } else if (clampedTargetIdx > actualIdxAfterMount) {
      // Compensate SortableJS same-container downward `_getInsertDirection` (+1 inserts after target)
      fixRefEl = otherSiblings[clampedTargetIdx - 1] || otherSiblings[clampedTargetIdx] || null;
      fixPos = "before";
    } else {
      fixRefEl = otherSiblings[clampedTargetIdx] || null;
      fixPos = "before";
    }
    const freshElForFix = findBlockElementById(newBlockId) || newEl;
    const freshZoneInfo = findDropZoneForParent(
      isNested ? findBlockElementById(resolvedParentBid || "") || containerEl : containerEl,
      resolvedParentBid
    );
    if (freshZoneInfo.dropZoneEl) {
      const fixRes = await performNativeSortableDrag({
        sourceEl: freshElForFix,
        dropZoneEl: freshZoneInfo.dropZoneEl,
        activateEl: freshZoneInfo.activateEl,
        isNestedTarget: freshZoneInfo.isNested,
        referenceSiblingEl: fixRefEl,
        insertPosition: fixPos,
        ghostLabel: `纠位 · ${field.name}`,
        hudLabel: `${stepPrefix}校验到「${field.name}」顺序偏移，正在原地微调到位…`,
        accent,
        compact: true,
        visual
      });
      if (fixRes.aborted) {
        return { ok: false, aborted: true, blockId: newBlockId, addedCount: 1, note: fixRes.note };
      }
      await abortableSleepMs(100, visual?.signal);
      const siblingsAfterFix = readDirectSiblingIdsInContainer();
      const actualIdxAfterFix = siblingsAfterFix.findIndex(
        (el) => (el.getAttribute("data-block-id") || "").trim() === newBlockId
      );
      if (actualIdxAfterFix !== clampedTargetIdx) {
        return {
          ok: false,
          blockId: newBlockId,
          addedCount: 1,
          note: `拖入「${field.name}」后顺序校验仍不匹配（期望第 ${clampedTargetIdx + 1} 位，实际第 ${actualIdxAfterFix + 1} 位），将回退精准补丁。`
        };
      }
      newEl = findBlockElementById(newBlockId) || newEl;
    }
  }

  // Click the new block & populate its name/description/required/unit/options in the right-hand panel
  visual?.setAccent(accent);
  const propsPatch = buildPropsPatchForDraggedField(field, false);
  const editRes = await applyWidgetPropsInRightPanel(newEl, propsPatch, visual, {
    compact,
    expectedTypeLabel: fullTypeLabel
  });
  if (editRes.aborted) {
    return { ok: false, aborted: true, blockId: newBlockId, addedCount: 1, note: editRes.note };
  }
  if (!editRes.ok) {
    return {
      ok: false,
      blockId: newBlockId,
      addedCount: 1,
      note: `已拖入「${typeLabel}」，但右侧面板写入属性失败：${editRes.note}`
    };
  }

  // Special native path for `array` (t=7): platform `ArrayLayout` has NO drop zone;
  // its element MUST be chosen via the right-panel「选择器」dropdown, then nested children dragged inside it.
  if (field.t === 7) {
    if (!field.item) {
      return { ok: true, blockId: newBlockId, addedCount: 1 };
    }
    const arrRes = await configureArrayElementTreeNatively({
      arrayBlockEl: newEl,
      arrayBlockId: newBlockId,
      arrayPath: `${parentPath}/${field.name}`,
      itemField: field.item,
      panel: editRes.panel,
      accent,
      compact,
      stepPrefix,
      visual
    });
    if (arrRes.aborted) {
      return { ok: false, aborted: true, blockId: newBlockId, addedCount: 1 + arrRes.addedCount, note: arrRes.note };
    }
    if (!arrRes.ok) {
      return { ok: false, blockId: newBlockId, addedCount: 1 + arrRes.addedCount, note: arrRes.note };
    }
    return { ok: true, blockId: newBlockId, addedCount: 1 + arrRes.addedCount };
  }

  let totalAdded = 1;
  const childFields = extractDirectChildFields(field);
  for (let ci = 0; ci < childFields.length; ci++) {
    const child = childFields[ci];
    const childRes = await dragAddFieldTreeNatively({
      parentPath: `${parentPath}/${field.name}`,
      parentBlockId: newBlockId,
      field: child,
      accent,
      compact,
      stepPrefix: `${stepPrefix}(子项 ${ci + 1}/${childFields.length}) `,
      visual
    });
    if (childRes.aborted) {
      return { ok: false, aborted: true, blockId: newBlockId, addedCount: totalAdded + childRes.addedCount, note: childRes.note };
    }
    if (!childRes.ok) {
      return { ok: false, blockId: newBlockId, addedCount: totalAdded + childRes.addedCount, note: childRes.note };
    }
    totalAdded += childRes.addedCount;
  }

  return { ok: true, blockId: newBlockId, addedCount: totalAdded };
}

/**
 * Executes a batch of human-like template-editor canvas operations directly on the live
 * `/create-template-manage/editor` page with virtual cursor drag visuals & AbortSignal control:
 * - `add_widget` (all 10 widget types, positioned inserts, nested children) -> real native SortableJS drag + right-panel edit (zero re-import)
 * - `move_widget` -> real native SortableJS drag to reorder or move across sections/containers
 * - `change_widget_type` -> real native drag-new-at-same-slot + fill preserved props + native delete old (zero re-import)
 * - `delete_widget` / `duplicate_widget` / `update_widget_props` -> pure native DOM
 * - Transparent local `surgical_patch` fallback ONLY for unsupported right-panel attrs or unexpected DOM blocks
 */
export async function executeLiveCanvasEditBatch(
  operations: readonly CanvasEditOperation[],
  options?: {
    visual?: VisualTaskHandle;
    activeDraftIr?: TemplateDesignDraftIR | null;
  }
): Promise<{
  ok: boolean;
  aborted?: boolean;
  results: CanvasEditOpExecutionResult[];
  updatedDraftIr?: TemplateDesignDraftIR | null;
  durationMs: number;
  note: string;
}> {
  const startedAt = Date.now();
  const vis = options?.visual;
  const results: CanvasEditOpExecutionResult[] = [];
  let latestDraftIr: TemplateDesignDraftIR | null = options?.activeDraftIr
    ? structuredClone(options.activeDraftIr)
    : null;

  const ctx = readTemplateEditorContext();
  if (!ctx.isEditor) {
    return {
      ok: false,
      results: operations.map((op, i) => ({
        index: i,
        op: op.op,
        targetLabel: describeCanvasOperation(op, null),
        ok: false,
        mode: "failed",
        message: "当前不在第 2 步「模板设计」编辑器页面。"
      })),
      durationMs: Date.now() - startedAt,
      note: "当前不在「模板设计」编辑器页面，无法执行画布原地修改。"
    };
  }

  const initialFlowMeta = readTemplateFlowBasicMeta(ctx.flowDataKey);
  const initialTemplateId = readCurrentEditorDraftId() || latestDraftIr?.templateId || undefined;
  const mergePreservedMeta = (ir: TemplateDesignDraftIR): TemplateDesignDraftIR => ({
    ...ir,
    ...(initialTemplateId ? { templateId: ir.templateId || initialTemplateId } : {}),
    ...(initialFlowMeta?.templateName && !ir.templateName ? { templateName: initialFlowMeta.templateName } : {}),
    ...(initialFlowMeta?.templateDescription && !ir.templateDescription
      ? { templateDescription: initialFlowMeta.templateDescription }
      : {}),
    ...(initialFlowMeta?.directoryId && !ir.directoryId ? { directoryId: initialFlowMeta.directoryId } : {}),
    ...(options?.activeDraftIr?.directoryName && !ir.directoryName
      ? { directoryName: options.activeDraftIr.directoryName }
      : {}),
    visibility: options?.activeDraftIr?.visibility || initialFlowMeta?.visibility || ir.visibility || "1",
    isConsent: options?.activeDraftIr?.isConsent || ir.isConsent || "1"
  });

  // Seed a single evolving in-memory IR and ALWAYS reconcile against live DOM topology so
  // stale cross-template drafts or prior manual drags NEVER cause missing-path errors.
  const ensureBatchDraftIr = (snapshot: LiveEditorCanvasSnapshot): TemplateDesignDraftIR => {
    if (latestDraftIr && latestDraftIr.templateType === snapshot.editorType) {
      return latestDraftIr;
    }
    const liveCtx = readTemplateEditorContext();
    const fromSession = liveCtx.savedTemplateJson
      ? decompilePlatformTemplateToIR(liveCtx.savedTemplateJson, {
          templateId: initialTemplateId,
          templateName: snapshot.templateName || initialFlowMeta?.templateName || "当前模板",
          templateDescription: initialFlowMeta?.templateDescription,
          directoryId: initialFlowMeta?.directoryId,
          visibility: initialFlowMeta?.visibility,
          isConsent: options?.activeDraftIr?.isConsent
        })
      : null;
    const matchedSession = fromSession && fromSession.templateType === snapshot.editorType ? fromSession : null;
    latestDraftIr = mergePreservedMeta(matchedSession || buildFallbackIrFromLiveCanvas(snapshot));
    return latestDraftIr;
  };

  const syncNativeOpToDraftIr = (op: CanvasEditOperation, preOpSnapshot: LiveEditorCanvasSnapshot): void => {
    const seed = ensureBatchDraftIr(preOpSnapshot);
    const synced = applyCanvasSurgicalPatchToIr(seed, op, preOpSnapshot, { skipReconcile: false });
    const postSnap = readLiveEditorWidgetTree();
    if (synced.ok && synced.nextIr) {
      latestDraftIr = mergePreservedMeta(
        postSnap ? reconcileIrWithLiveCanvas(synced.nextIr, postSnap) : synced.nextIr
      );
    } else if (postSnap) {
      latestDraftIr = mergePreservedMeta(reconcileIrWithLiveCanvas(seed, postSnap));
    }
  };

  for (let i = 0; i < operations.length; i++) {
    const op = operations[i];
    const snapshot = readLiveEditorWidgetTree();
    const targetLabel = describeCanvasOperation(op, snapshot);
    const stepPrefix = operations.length > 1 ? `[${i + 1}/${operations.length}] ` : "";
    vis?.setAccent(getCanvasOpAccent(op.op));

    if (vis?.aborted) {
      results.push({
        index: i,
        op: op.op,
        targetLabel,
        ok: false,
        mode: "aborted",
        message: "已手动停止后续画布操作。"
      });
      return {
        ok: false,
        aborted: true,
        results,
        updatedDraftIr: latestDraftIr,
        durationMs: Date.now() - startedAt,
        note: "已手动停止画布原地修改。"
      };
    }

    if (!snapshot) {
      results.push({
        index: i,
        op: op.op,
        targetLabel,
        ok: false,
        mode: "failed",
        message: "无法读取当前画布 DOM 树。"
      });
      continue;
    }

    // 1. Native DOM DELETE
    if (op.op === "delete_widget") {
      const targetLookup = resolveTargetWidgetDetailed(snapshot, op);
      if (targetLookup.ambiguous.length > 1) {
        results.push({
          index: i,
          op: op.op,
          targetLabel,
          ok: false,
          mode: "failed",
          message: `画布存在多个同名组件「${op.fieldName || op.path || ""}」：${targetLookup.ambiguous.map((w) => w.path).join("、")}，为防误删请明确指定大区路径或 blockId。`
        });
        continue;
      }
      const target = targetLookup.node;
      const blockEl = target ? findBlockElementById(target.blockId) : null;
      if (!target || !blockEl) {
        results.push({
          index: i,
          op: op.op,
          targetLabel,
          ok: false,
          mode: "failed",
          message: `未在画布上找到组件「${op.path || op.fieldName || op.blockId || ""}」。`
        });
        continue;
      }
      const delBtn = findWidgetHeaderButton(blockEl, "delete");
      if (!delBtn) {
        results.push({
          index: i,
          op: op.op,
          targetLabel,
          ok: false,
          mode: "skipped",
          message: `组件「${target.path}」已存在历史数据，平台已锁定不可删除。`
        });
        continue;
      }

      if (vis && !(await vis.spotlight(blockEl, `${stepPrefix}定位待删组件：${target.path}`, VISUAL_FOCUS_PRE_DELAY_MS))) {
        return { ok: false, aborted: true, results, updatedDraftIr: latestDraftIr, durationMs: Date.now() - startedAt, note: "已手动停止画布操作。" };
      }
      if (vis && !(await vis.spotlight(delBtn, `${stepPrefix}点击删除「${target.fieldName || target.path}」`, VISUAL_FOCUS_PRE_DELAY_MS))) {
        return { ok: false, aborted: true, results, updatedDraftIr: latestDraftIr, durationMs: Date.now() - startedAt, note: "已手动停止画布操作。" };
      }
      delBtn.click();

      let removed = false;
      for (let w = 0; w < 14; w++) {
        await sleep(70);
        if (!findBlockElementById(target.blockId)) {
          removed = true;
          break;
        }
      }
      if (removed) {
        syncNativeOpToDraftIr(
          { op: "delete_widget", blockId: target.blockId, path: target.path, fieldName: target.fieldName },
          snapshot
        );
        vis?.clearSpotlight();
        vis?.step(`${stepPrefix}已删除「${target.path}」`);
        if (vis && !(await vis.pause(VISUAL_AFTER_FILL_DELAY_MS))) {
          return { ok: false, aborted: true, results, updatedDraftIr: latestDraftIr, durationMs: Date.now() - startedAt, note: "已手动停止画布操作。" };
        }
        results.push({
          index: i,
          op: op.op,
          targetLabel,
          ok: true,
          mode: "native_dom",
          message: `已原生点击删除「${target.path}」`
        });
      } else {
        results.push({
          index: i,
          op: op.op,
          targetLabel,
          ok: false,
          mode: "failed",
          message: `点击删除按钮后「${target.path}」仍存在，请确认是否被平台锁定。`
        });
      }
      continue;
    }

    // 2. Native DOM DUPLICATE (+ optional rename / props)
    if (op.op === "duplicate_widget") {
      const targetLookup = resolveTargetWidgetDetailed(snapshot, op);
      if (targetLookup.ambiguous.length > 1) {
        results.push({
          index: i,
          op: op.op,
          targetLabel,
          ok: false,
          mode: "failed",
          message: `画布存在多个同名组件「${op.fieldName || op.path || ""}」：${targetLookup.ambiguous.map((w) => w.path).join("、")}，请明确指定大区路径或 blockId。`
        });
        continue;
      }
      const target = targetLookup.node;
      const blockEl = target ? findBlockElementById(target.blockId) : null;
      if (!target || !blockEl) {
        results.push({
          index: i,
          op: op.op,
          targetLabel,
          ok: false,
          mode: "failed",
          message: `未在画布上找到待复制组件「${op.path || op.fieldName || op.blockId || ""}」。`
        });
        continue;
      }
      const copyBtn = findWidgetHeaderButton(blockEl, "copy");
      if (!copyBtn) {
        results.push({
          index: i,
          op: op.op,
          targetLabel,
          ok: false,
          mode: "failed",
          message: `组件「${target.path}」未找到原生复制图标。`
        });
        continue;
      }

      const prevIds = new Set(snapshot.widgets.map((w) => w.blockId));
      if (vis && !(await vis.spotlight(copyBtn, `${stepPrefix}复制组件「${target.fieldName || target.path}」`, VISUAL_FOCUS_PRE_DELAY_MS))) {
        return { ok: false, aborted: true, results, updatedDraftIr: latestDraftIr, durationMs: Date.now() - startedAt, note: "已手动停止画布操作。" };
      }
      copyBtn.click();

      let newEl: HTMLElement | null = null;
      const expectedParentBid = target.parentBlockId || null;
      for (let w = 0; w < 15; w++) {
        await sleep(80);
        const allNow = Array.from(document.querySelectorAll<HTMLElement>(".editor-bock[data-block-id]"));
        const freshBlocks = allNow.filter((el) => {
          const bid = (el.getAttribute("data-block-id") || "").trim();
          return Boolean(bid && !prevIds.has(bid));
        });
        // Prefer the outermost cloned block inside the same parent container (critical when duplicating composites)
        newEl =
          freshBlocks.find((el) => {
            const pEl = el.parentElement?.closest<HTMLElement>(".editor-bock[data-block-id]") || null;
            const pBid = pEl ? (pEl.getAttribute("data-block-id") || "").trim() || null : null;
            return pBid === expectedParentBid;
          }) ||
          freshBlocks[0] ||
          null;
        if (newEl) break;
      }

      if (!newEl) {
        results.push({
          index: i,
          op: op.op,
          targetLabel,
          ok: false,
          mode: "failed",
          message: `点击复制后未检测到新增副本组件。`
        });
        continue;
      }

      const mergedProps: CanvasWidgetPropsPatch | null =
        op.newName || op.props ? { ...(op.props || {}), ...(op.newName ? { name: op.newName } : {}) } : null;
      if (mergedProps) {
        const editRes = await applyWidgetPropsInRightPanel(newEl, mergedProps, vis);
        if (editRes.aborted) {
          return { ok: false, aborted: true, results, updatedDraftIr: latestDraftIr, durationMs: Date.now() - startedAt, note: "已手动停止画布操作。" };
        }
        syncNativeOpToDraftIr(
          { op: "duplicate_widget", blockId: target.blockId, path: target.path, fieldName: target.fieldName, newName: op.newName, props: op.props },
          snapshot
        );
        results.push({
          index: i,
          op: op.op,
          targetLabel,
          ok: true,
          mode: "native_clone",
          message: `已复制「${target.path}」${editRes.appliedFields.length ? `并设置（${editRes.appliedFields.join("、")}）` : ""}`
        });
      } else {
        syncNativeOpToDraftIr(
          { op: "duplicate_widget", blockId: target.blockId, path: target.path, fieldName: target.fieldName },
          snapshot
        );
        if (vis && !(await vis.spotlight(newEl, `${stepPrefix}已复制生成新组件`, VISUAL_AFTER_FILL_DELAY_MS))) {
          return { ok: false, aborted: true, results, updatedDraftIr: latestDraftIr, durationMs: Date.now() - startedAt, note: "已手动停止画布操作。" };
        }
        results.push({
          index: i,
          op: op.op,
          targetLabel,
          ok: true,
          mode: "native_dom",
          message: `已原地复制「${target.path}」`
        });
      }
      continue;
    }

    // 3. Native DOM UPDATE PROPERTIES via right-side .EditorLeftSet
    if (op.op === "update_widget_props") {
      const targetLookup = resolveTargetWidgetDetailed(snapshot, op);
      if (targetLookup.ambiguous.length > 1) {
        results.push({
          index: i,
          op: op.op,
          targetLabel,
          ok: false,
          mode: "failed",
          message: `画布存在多个同名组件「${op.fieldName || op.path || ""}」：${targetLookup.ambiguous.map((w) => w.path).join("、")}，请明确指定大区路径或 blockId。`
        });
        continue;
      }
      const target = targetLookup.node;
      const blockEl = target ? findBlockElementById(target.blockId) : null;
      if (!target || !blockEl) {
        results.push({
          index: i,
          op: op.op,
          targetLabel,
          ok: false,
          mode: "failed",
          message: `未在画布上找到组件「${op.path || op.fieldName || op.blockId || ""}」。`
        });
        continue;
      }
      const editRes = await applyWidgetPropsInRightPanel(blockEl, op.props, vis, {
        isArrayChild: target.isArrayChild,
        expectedTypeLabel: target.typeLabel
      });
      if (editRes.aborted) {
        return { ok: false, aborted: true, results, updatedDraftIr: latestDraftIr, durationMs: Date.now() - startedAt, note: "已手动停止画布操作。" };
      }
      if (editRes.ok) {
        syncNativeOpToDraftIr(
          { op: "update_widget_props", blockId: target.blockId, path: target.path, fieldName: target.fieldName, props: op.props },
          snapshot
        );
      }
      results.push({
        index: i,
        op: op.op,
        targetLabel,
        ok: editRes.ok,
        mode: editRes.ok ? "native_dom" : "failed",
        message: editRes.note
      });
      continue;
    }

    // 4. ADD WIDGET: Human-like native SortableJS palette drag FIRST (all 10 types + nested children) -> transparent local surgical IR patch fallback
    if (op.op === "add_widget") {
      const canUseNativeDrag = !hasUnsupportedNativeDragProps(op.field);
      let nativeDragFallbackReason = "";

      if (canUseNativeDrag) {
        const dragAdd = await dragAddFieldTreeNatively({
          parentPath: op.parentPath,
          parentBlockId: op.parentBlockId,
          field: op.field,
          anchor: {
            index: op.index,
            position: op.position,
            beforeField: op.beforeField,
            afterField: op.afterField
          },
          stepPrefix,
          visual: vis
        });
        if (dragAdd.aborted) {
          return {
            ok: false,
            aborted: true,
            results,
            updatedDraftIr: latestDraftIr,
            durationMs: Date.now() - startedAt,
            note: "已手动停止画布操作。"
          };
        }
        if (dragAdd.ok) {
          syncNativeOpToDraftIr(op, snapshot);
          const typeLabel = TEMPLATE_WIDGET_LABELS[op.field.t] || `类型${op.field.t}`;
          const childNote = dragAdd.addedCount > 1 ? `（含 ${dragAdd.addedCount - 1} 个子控件）` : "";
          results.push({
            index: i,
            op: op.op,
            targetLabel,
            ok: true,
            mode: "native_drag",
            message: `已拟人化从顶部拖入${typeLabel}「${op.field.name}」并填好属性${childNote}`
          });
          continue;
        }
        // If a partial composite drag mounted a block before a child failed, remove the incomplete block before fallback
        if (dragAdd.blockId) {
          const orphanEl = findBlockElementById(dragAdd.blockId);
          const delBtn = orphanEl ? findWidgetHeaderButton(orphanEl, "delete") : null;
          if (delBtn) {
            delBtn.click();
            await abortableSleepMs(140, vis?.signal);
          }
        }
        nativeDragFallbackReason = dragAdd.note || "原生拖放未命中目标区";
      } else {
        nativeDragFallbackReason = "包含右侧面板暂不支持的高级属性（如多分组候选项/格式白名单）";
      }

      // Transparent Fallback: Deterministic local surgical IR patch reconciled against LIVE DOM
      const freshSnapForAdd = readLiveEditorWidgetTree() || snapshot;
      const baseIr = ensureBatchDraftIr(freshSnapForAdd);
      vis?.step(`${stepPrefix}正在自动回退精准补丁新增「${op.field.name}」…`);
      const patched = applyCanvasSurgicalPatchToIr(baseIr, op, freshSnapForAdd);
      if (!patched.ok || !patched.nextIr) {
        results.push({
          index: i,
          op: op.op,
          targetLabel,
          ok: false,
          mode: "failed",
          message: `新增失败（${nativeDragFallbackReason}；局部补丁：${patched.errors.join("；")}）`
        });
        continue;
      }
      const inj = await injectTemplateJsonIntoEditor(patched.nextIr, {
        visual: vis,
        onNonEmptyCanvas: () => "replace"
      });
      if (inj.mode === "cancelled" && vis?.aborted) {
        return { ok: false, aborted: true, results, updatedDraftIr: latestDraftIr, durationMs: Date.now() - startedAt, note: "已手动停止画布操作。" };
      }
      if (inj.ok) {
        latestDraftIr = mergePreservedMeta(patched.nextIr);
        const afterSnap = readLiveEditorWidgetTree();
        const addedNode = resolveTargetWidgetFromSnapshot(afterSnap, { fieldName: op.field.name });
        const addedEl = addedNode ? findBlockElementById(addedNode.blockId) : null;
        if (addedEl) {
          // Select newly mounted block so the right-hand「字段设置」panel syncs instead of showing a stale field
          addedEl.click();
          if (vis) {
            await vis.spotlight(addedEl, `${stepPrefix}已新增「${addedNode?.path || op.field.name}」`, VISUAL_AFTER_FILL_DELAY_MS);
          }
        }
        results.push({
          index: i,
          op: op.op,
          targetLabel,
          ok: true,
          mode: "surgical_patch",
          message: `已通过局部补丁兜底新增「${op.field.name}」（原因：${nativeDragFallbackReason}）`
        });
      } else {
        results.push({
          index: i,
          op: op.op,
          targetLabel,
          ok: false,
          mode: "failed",
          message: inj.note
        });
      }
      continue;
    }

    // 5. MOVE WIDGET: Human-like native SortableJS drag of existing widget block -> transparent fallback
    if (op.op === "move_widget") {
      const targetLookup = resolveTargetWidgetDetailed(snapshot, op);
      if (targetLookup.ambiguous.length > 1) {
        results.push({
          index: i,
          op: op.op,
          targetLabel,
          ok: false,
          mode: "failed",
          message: `画布存在多个同名组件「${op.fieldName || op.path || ""}」：${targetLookup.ambiguous.map((w) => w.path).join("、")}，请明确指定大区路径或 blockId。`
        });
        continue;
      }
      const sourceNode = targetLookup.node;
      const sourceEl = sourceNode ? findBlockElementById(sourceNode.blockId) : null;
      if (!sourceNode || !sourceEl) {
        results.push({
          index: i,
          op: op.op,
          targetLabel,
          ok: false,
          mode: "failed",
          message: `未在画布中找到待移动组件「${op.path || op.fieldName || op.blockId || ""}」。`
        });
        continue;
      }

      const { containerEl, directSiblingBlocks, effectiveParentBlockId, targetSectionId } =
        findParentContainerElementForAdd(op.targetParentPath, op.targetParentBlockId, snapshot);
      const resolvedTargetParentBid = effectiveParentBlockId || op.targetParentBlockId || undefined;
      const { dropZoneEl, activateEl, isNested } = findDropZoneForParent(containerEl, resolvedTargetParentBid);
      const beforeSameParentIds = snapshot.widgets
        .filter((w) => w.sectionId === sourceNode.sectionId && (w.parentBlockId || null) === (sourceNode.parentBlockId || null))
        .map((w) => w.blockId);
      const beforeSiblingIdx = beforeSameParentIds.indexOf(sourceNode.blockId);
      const targetParentBlockIdNorm = isNested
        ? resolvedTargetParentBid || (containerEl?.getAttribute("data-block-id") || "").trim() || null
        : null;
      const targetSectionIdNorm = targetSectionId ||
        (targetParentBlockIdNorm
          ? snapshot.widgets.find((w) => w.blockId === targetParentBlockIdNorm)?.sectionId || null
          : (containerEl?.getAttribute("data-section-id") || "").trim() || null);
      const isCrossContainer =
        (targetParentBlockIdNorm !== (sourceNode.parentBlockId || null)) ||
        (Boolean(targetSectionIdNorm) && targetSectionIdNorm !== sourceNode.sectionId);

      // Compute expected destination sibling index (excluding the moved block itself) for strict post-drop verification
      const targetSiblingNamesBefore = snapshot.widgets
        .filter(
          (w) =>
            w.blockId !== sourceNode.blockId &&
            (!targetSectionIdNorm || w.sectionId === targetSectionIdNorm) &&
            (w.parentBlockId || null) === targetParentBlockIdNorm
        )
        .map((w) => w.fieldName);
      const hasExplicitSlotAnchor =
        op.index !== undefined || Boolean(op.position || op.beforeField || op.afterField);
      const expectedTargetIdx = hasExplicitSlotAnchor
        ? resolveInsertionIndex(targetSiblingNamesBefore, {
            index: op.index,
            position: op.position,
            beforeField: op.beforeField,
            afterField: op.afterField
          })
        : undefined;

      let moveFallbackReason = "";
      if (dropZoneEl) {
        const slot = resolveDropSlotFromSiblings(
          directSiblingBlocks,
          snapshot,
          {
            index: op.index,
            position: op.position,
            beforeField: op.beforeField,
            afterField: op.afterField
          },
          sourceNode.blockId
        );
        let referenceSiblingEl = slot.referenceSiblingEl;
        const insertPosition = slot.insertPosition;
        // For same-container downward moves (`beforeSiblingIdx < expectedTargetIdx`), SortableJS `_getInsertDirection`
        // inserts AFTER the hovered target (`index(dragEl) < index(target) ? +1 : -1`), so target the preceding sibling.
        if (
          !isCrossContainer &&
          insertPosition === "before" &&
          beforeSiblingIdx >= 0 &&
          typeof expectedTargetIdx === "number" &&
          expectedTargetIdx > beforeSiblingIdx
        ) {
          const filteredSiblings = directSiblingBlocks.filter(
            (el) => (el.getAttribute("data-block-id") || "").trim() !== sourceNode.blockId
          );
          const compensated = filteredSiblings[expectedTargetIdx - 1];
          if (compensated) {
            referenceSiblingEl = compensated;
          }
        }
        const dragMove = await performNativeSortableDrag({
          sourceEl,
          dropZoneEl,
          activateEl,
          isNestedTarget: isNested,
          referenceSiblingEl,
          insertPosition,
          ghostLabel: `移动 · ${sourceNode.fieldName || sourceNode.typeLabel}`,
          hudLabel: `${stepPrefix}正在拖拽移动「${sourceNode.fieldName}」到「${op.targetParentPath}」`,
          accent: "transform",
          visual: vis
        });
        if (dragMove.aborted) {
          return {
            ok: false,
            aborted: true,
            results,
            updatedDraftIr: latestDraftIr,
            durationMs: Date.now() - startedAt,
            note: "已手动停止画布操作。"
          };
        }
        if (dragMove.ok) {
          await abortableSleepMs(140, vis?.signal);
          const afterSnap = readLiveEditorWidgetTree();
          const movedNode = afterSnap?.widgets.find((w) => w.blockId === sourceNode.blockId);
          const movedEl = findBlockElementById(sourceNode.blockId);
          const afterSameParentIds =
            movedNode && afterSnap
              ? afterSnap.widgets
                  .filter((w) => w.sectionId === movedNode.sectionId && (w.parentBlockId || null) === (movedNode.parentBlockId || null))
                  .map((w) => w.blockId)
              : [];
          const afterSiblingIdx = movedNode ? afterSameParentIds.indexOf(movedNode.blockId) : -1;

          // Strict target verification: verify section, exact parent container, AND requested sibling slot!
          const parentMatches = Boolean(
            movedNode && (movedNode.parentBlockId || null) === targetParentBlockIdNorm
          );
          const sectionMatches = Boolean(
            movedNode && (!targetSectionIdNorm || movedNode.sectionId === targetSectionIdNorm)
          );
          const slotMatches =
            expectedTargetIdx === undefined
              ? true
              : afterSiblingIdx === expectedTargetIdx;
          const actuallyMoved = Boolean(
            movedNode &&
              parentMatches &&
              sectionMatches &&
              slotMatches &&
              (isCrossContainer ||
                afterSiblingIdx !== beforeSiblingIdx ||
                (expectedTargetIdx !== undefined && afterSiblingIdx === expectedTargetIdx) ||
                !hasExplicitSlotAnchor)
          );

          if (movedNode && movedEl && actuallyMoved) {
            if (vis && !(await vis.spotlight(movedEl, `${stepPrefix}已移至「${movedNode.path}」`, VISUAL_AFTER_FILL_DELAY_MS))) {
              return {
                ok: false,
                aborted: true,
                results,
                updatedDraftIr: latestDraftIr,
                durationMs: Date.now() - startedAt,
                note: "已手动停止画布操作。"
              };
            }
            syncNativeOpToDraftIr(op, snapshot);
            results.push({
              index: i,
              op: op.op,
              targetLabel,
              ok: true,
              mode: "native_drag",
              message: `已拟人化拖拽移至「${movedNode.path}」`
            });
            continue;
          }
          const unchangedInPlace = Boolean(
            movedNode &&
              movedNode.sectionId === sourceNode.sectionId &&
              (movedNode.parentBlockId || null) === (sourceNode.parentBlockId || null) &&
              afterSiblingIdx === beforeSiblingIdx
          );
          if (unchangedInPlace) {
            moveFallbackReason = sourceNode.parentBlockId
              ? "原容器处于平台 pull:false 锁定状态未能拖出（已自动补丁精准移出）"
              : "拖拽后未检测到节点位置变更";
          } else if (movedNode && (!parentMatches || !sectionMatches)) {
            moveFallbackReason = `原生拖拽落点偏差（实际落在「${movedNode.path}」而非「${op.targetParentPath}」）`;
          } else if (movedNode && !slotMatches) {
            moveFallbackReason = `原生拖拽顺序未命中目标槽位（已自动纠偏）`;
          } else {
            moveFallbackReason = "拖拽后未检测到节点位置变更";
          }
        } else {
          moveFallbackReason = dragMove.note || "原生拖拽移动失败";
        }
      } else {
        moveFallbackReason = `未找到目标容器「${op.targetParentPath}」`;
      }

      // Transparent fallback: ALWAYS reconcile against the LIVE post-drag DOM snapshot so even if
      // native drag dropped into a different container or hit pull:false, we locate & place it 100% accurately!
      const freshSnapForMove = readLiveEditorWidgetTree() || snapshot;
      const liveSourceAfterDrag =
        freshSnapForMove.widgets.find((w) => w.blockId === sourceNode.blockId) || sourceNode;
      const moveOpForPatch: CanvasEditOperation = {
        ...op,
        blockId: liveSourceAfterDrag.blockId,
        path: liveSourceAfterDrag.path,
        fieldName: liveSourceAfterDrag.fieldName
      };
      const baseIr = ensureBatchDraftIr(freshSnapForMove);
      vis?.step(`${stepPrefix}正在通过实时拓扑精准补丁移动「${sourceNode.fieldName}」…`);
      const patched = applyCanvasSurgicalPatchToIr(baseIr, moveOpForPatch, freshSnapForMove);
      if (!patched.ok || !patched.nextIr) {
        results.push({
          index: i,
          op: op.op,
          targetLabel,
          ok: false,
          mode: "failed",
          message: `移动失败（${moveFallbackReason}；局部补丁：${patched.errors.join("；")}）`
        });
        continue;
      }
      const inj = await injectTemplateJsonIntoEditor(patched.nextIr, {
        visual: vis,
        onNonEmptyCanvas: () => "replace"
      });
      if (inj.mode === "cancelled" && vis?.aborted) {
        return { ok: false, aborted: true, results, updatedDraftIr: latestDraftIr, durationMs: Date.now() - startedAt, note: "已手动停止画布操作。" };
      }
      if (inj.ok) {
        latestDraftIr = mergePreservedMeta(patched.nextIr);
        const afterPatchSnap = readLiveEditorWidgetTree();
        const patchedMovedNode = resolveTargetWidgetFromSnapshot(afterPatchSnap, {
          path: `${op.targetParentPath}/${sourceNode.fieldName}`,
          fieldName: sourceNode.fieldName
        });
        const patchedMovedEl = patchedMovedNode ? findBlockElementById(patchedMovedNode.blockId) : null;
        if (patchedMovedEl) {
          patchedMovedEl.click();
          if (vis) {
            await vis.spotlight(
              patchedMovedEl,
              `${stepPrefix}已精准移至「${patchedMovedNode?.path || op.targetParentPath}」`,
              VISUAL_AFTER_FILL_DELAY_MS,
              "transform"
            );
          }
        }
        results.push({
          index: i,
          op: op.op,
          targetLabel,
          ok: true,
          mode: "surgical_patch",
          message: `已通过局部补丁精准移至「${patchedMovedNode?.path || op.targetParentPath}」（原因：${moveFallbackReason}）`
        });
      } else {
        results.push({ index: i, op: op.op, targetLabel, ok: false, mode: "failed", message: inj.note });
      }
      continue;
    }

    // 6. CHANGE WIDGET TYPE: Native array「选择器」swap for array children OR drag-new + verify + delete-old -> transparent fallback
    if (op.op === "change_widget_type") {
      const targetLookup = resolveTargetWidgetDetailed(snapshot, op);
      if (targetLookup.ambiguous.length > 1) {
        results.push({
          index: i,
          op: op.op,
          targetLabel,
          ok: false,
          mode: "failed",
          message: `画布存在多个同名组件「${op.fieldName || op.path || ""}」：${targetLookup.ambiguous.map((w) => w.path).join("、")}，请明确指定大区路径或 blockId。`
        });
        continue;
      }
      const target = targetLookup.node;
      const parentArrayNode =
        target?.parentBlockId
          ? snapshot.widgets.find((w) => w.blockId === target.parentBlockId && w.widgetKey === "array") || null
          : null;
      const isArrayItemTarget = Boolean(target && (target.isArrayChild || parentArrayNode));
      if (target && !target.deletable && !isArrayItemTarget) {
        results.push({
          index: i,
          op: op.op,
          targetLabel,
          ok: false,
          mode: "skipped",
          message: `组件「${target.path}」已存在数据并被平台锁定，无法更换类型。`
        });
        continue;
      }

      let swapFallbackReason = "";
      if (isArrayItemTarget && parentArrayNode && !hasUnsupportedNativeDragProps(op.newField)) {
        const arrayEl = findBlockElementById(parentArrayNode.blockId);
        if (arrayEl) {
          const compact = countFieldTreeNodes(op.newField) > 12;
          const arrSwap = await configureArrayElementTreeNatively({
            arrayBlockEl: arrayEl,
            arrayBlockId: parentArrayNode.blockId,
            arrayPath: parentArrayNode.path,
            itemField: op.newField,
            accent: "transform",
            compact,
            stepPrefix,
            visual: vis
          });
          if (arrSwap.aborted) {
            return {
              ok: false,
              aborted: true,
              results,
              updatedDraftIr: latestDraftIr,
              durationMs: Date.now() - startedAt,
              note: "已手动停止画布操作。"
            };
          }
          if (arrSwap.ok) {
            syncNativeOpToDraftIr(op, snapshot);
            const newLabel = TEMPLATE_WIDGET_LABELS[op.newField.t] || `类型${op.newField.t}`;
            results.push({
              index: i,
              op: op.op,
              targetLabel,
              ok: true,
              mode: "native_drag",
              message: `已通过数组「选择器」原地更换元素类型为${newLabel}（零重导）`
            });
            continue;
          }
          swapFallbackReason = arrSwap.note || "通过数组「选择器」切换元素类型失败";
        } else {
          swapFallbackReason = "未找到父数组元素节点";
        }
      } else if (target && !hasUnsupportedNativeDragProps(op.newField)) {
        const oldEl = findBlockElementById(target.blockId);
        const oldDelBtn = oldEl ? findWidgetHeaderButton(oldEl, "delete") : null;
        if (oldEl && oldDelBtn) {
          // Preserve omitted r / description from existing IR when switching type natively
          const existingDraft = ensureBatchDraftIr(snapshot);
          const patchedPreview = applyCanvasSurgicalPatchToIr(existingDraft, op, snapshot, { skipReconcile: false });
          const preservedField = structuredClone(op.newField);
          if (preservedField.r === undefined || preservedField.description === undefined) {
            if (patchedPreview.ok && patchedPreview.nextIr) {
              const findFieldByName = (list: TemplateDesignFieldIR[]): TemplateDesignFieldIR | null => {
                for (const f of list) {
                  if (f.name === preservedField.name) return f;
                  const kids = extractDirectChildFields(f);
                  if (kids.length > 0) {
                    const hit = findFieldByName(kids);
                    if (hit) return hit;
                  }
                }
                return null;
              };
              const allIrFields: TemplateDesignFieldIR[] = [
                ...(patchedPreview.nextIr.object?.fields || []),
                ...(patchedPreview.nextIr.operations || []).flatMap((o) => o.fields || []),
                ...(patchedPreview.nextIr.results || []).flatMap((r) => r.fields || []),
                ...(patchedPreview.nextIr.templatePart?.fields || [])
              ];
              const match = findFieldByName(allIrFields);
              if (match) {
                if (preservedField.r === undefined) preservedField.r = match.r;
                if (preservedField.description === undefined && match.description !== undefined) {
                  preservedField.description = match.description;
                }
              }
            }
          }

          const parentPathForSwap = target.parentBlockId
            ? target.path.split("/").slice(0, -1).join("/")
            : target.sectionLabel || target.sectionId;
          const dragNew = await dragAddFieldTreeNatively({
            parentPath: parentPathForSwap,
            parentBlockId: target.parentBlockId || undefined,
            field: preservedField,
            anchor: { beforeField: target.fieldName },
            accent: "transform",
            stepPrefix,
            visual: vis
          });
          if (dragNew.aborted) {
            return {
              ok: false,
              aborted: true,
              results,
              updatedDraftIr: latestDraftIr,
              durationMs: Date.now() - startedAt,
              note: "已手动停止画布操作。"
            };
          }
          if (dragNew.ok) {
            // Verify the new block actually mounted in the exact same parent/section BEFORE deleting the old widget
            const verifySnap = readLiveEditorWidgetTree();
            const newMountedNode = dragNew.blockId
              ? verifySnap?.widgets.find((w) => w.blockId === dragNew.blockId) || null
              : null;
            const sameParentOk = Boolean(
              newMountedNode &&
                newMountedNode.sectionId === target.sectionId &&
                (newMountedNode.parentBlockId || null) === (target.parentBlockId || null)
            );
            const refreshedOldEl = findBlockElementById(target.blockId);
            const refreshedDelBtn = refreshedOldEl ? findWidgetHeaderButton(refreshedOldEl, "delete") : null;
            if (sameParentOk && refreshedOldEl && refreshedDelBtn) {
              if (vis && !(await vis.spotlight(refreshedDelBtn, `${stepPrefix}移除旧控件「${target.typeLabel}」`, VISUAL_FOCUS_PRE_DELAY_MS, "delete"))) {
                return {
                  ok: false,
                  aborted: true,
                  results,
                  updatedDraftIr: latestDraftIr,
                  durationMs: Date.now() - startedAt,
                  note: "已手动停止画布操作。"
                };
              }
              refreshedDelBtn.click();
              await abortableSleepMs(140, vis?.signal);
              syncNativeOpToDraftIr(op, snapshot);
              const newLabel = TEMPLATE_WIDGET_LABELS[preservedField.t] || `类型${preservedField.t}`;
              results.push({
                index: i,
                op: op.op,
                targetLabel,
                ok: true,
                mode: "native_drag",
                message: `已原地拟人化拖入${newLabel}「${preservedField.name}」并移除旧控件（零重导）`
              });
              continue;
            }
            if (dragNew.blockId) {
              const orphanEl = findBlockElementById(dragNew.blockId);
              const delBtn = orphanEl ? findWidgetHeaderButton(orphanEl, "delete") : null;
              if (delBtn) {
                delBtn.click();
                await abortableSleepMs(140, vis?.signal);
              }
            }
            swapFallbackReason = !sameParentOk
              ? "新控件落点与旧控件不在同一容器，已撤销并回退补丁"
              : "新控件已拖入但未能找到旧控件删除按钮";
          } else {
            if (dragNew.blockId) {
              const orphanEl = findBlockElementById(dragNew.blockId);
              const delBtn = orphanEl ? findWidgetHeaderButton(orphanEl, "delete") : null;
              if (delBtn) {
                delBtn.click();
                await abortableSleepMs(140, vis?.signal);
              }
            }
            swapFallbackReason = dragNew.note || "原生拖入新类型控件失败";
          }
        } else {
          swapFallbackReason = "未找到旧控件删除按钮";
        }
      } else if (target) {
        swapFallbackReason = "新类型包含右侧面板暂不支持的高级属性";
      }

      const freshSnapForSwap = readLiveEditorWidgetTree() || snapshot;
      const baseIr = ensureBatchDraftIr(freshSnapForSwap);
      vis?.step(`${stepPrefix}正在自动回退精准补丁更换「${target?.fieldName || op.newField.name}」的控件类型…`);
      const patched = applyCanvasSurgicalPatchToIr(baseIr, op, freshSnapForSwap);
      if (!patched.ok || !patched.nextIr) {
        results.push({
          index: i,
          op: op.op,
          targetLabel,
          ok: false,
          mode: "failed",
          message: `更换控件类型失败（${swapFallbackReason ? `${swapFallbackReason}；` : ""}${patched.errors.join("；")}）`
        });
        continue;
      }
      const inj = await injectTemplateJsonIntoEditor(patched.nextIr, {
        visual: vis,
        onNonEmptyCanvas: () => "replace"
      });
      if (inj.mode === "cancelled" && vis?.aborted) {
        return { ok: false, aborted: true, results, updatedDraftIr: latestDraftIr, durationMs: Date.now() - startedAt, note: "已手动停止画布操作。" };
      }
      if (inj.ok) {
        latestDraftIr = mergePreservedMeta(patched.nextIr);
        const afterSnap = readLiveEditorWidgetTree();
        const swappedNode = resolveTargetWidgetFromSnapshot(afterSnap, { fieldName: op.newField.name });
        const swappedEl = swappedNode ? findBlockElementById(swappedNode.blockId) : null;
        if (swappedEl) {
          swappedEl.click();
          if (vis) {
            await vis.spotlight(swappedEl, `${stepPrefix}已更换为「${op.newField.name}」`, VISUAL_AFTER_FILL_DELAY_MS);
          }
        }
        results.push({
          index: i,
          op: op.op,
          targetLabel,
          ok: true,
          mode: "surgical_patch",
          message: `已通过局部补丁兜底更换为「${op.newField.name}」${swapFallbackReason ? `（原因：${swapFallbackReason}）` : ""}`
        });
      } else {
        results.push({
          index: i,
          op: op.op,
          targetLabel,
          ok: false,
          mode: "failed",
          message: inj.note
        });
      }
    }
  }

  const okCount = results.filter((r) => r.ok).length;
  const durationMs = Date.now() - startedAt;
  return {
    ok: okCount > 0 && okCount === results.length,
    results,
    updatedDraftIr: latestDraftIr,
    durationMs,
    note:
      okCount === results.length
        ? `已完成全部 ${okCount} 项画布原地修改（耗时 ${(durationMs / 1000).toFixed(1)}s），当前留在画布可继续调整或自行点「暂存 / 下一步」。`
        : okCount > 0
          ? `已完成 ${okCount}/${results.length} 项画布修改，请查看明细。`
          : `画布原地修改未能执行：${results[0]?.message || "请检查画布状态"}`
  };
}
