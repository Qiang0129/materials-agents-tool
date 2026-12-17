import type { PlatformActionCardData } from "./constants.js";
import { DATASET_VISIBILITY_META, type DatasetDesignDraftIR } from "./dataset-builder.js";
import type { TemplateDesignDraftIR } from "./template-builder.js";

/** Visual cadence in ms between highlighted on-page automation steps ("快速清晰节奏"). */
export const VISUAL_STEP_DELAY_MS = 300;
/** Brief pre-fill spotlight pause so the user's eye locates the target field before input. */
export const VISUAL_FOCUS_PRE_DELAY_MS = 150;
/** Hold the spotlight ring after filling a field so the user clearly sees the populated value. */
export const VISUAL_AFTER_FILL_DELAY_MS = 280;
/** Pause after all fields on a form are filled before submitting/transitioning away. */
export const VISUAL_PRE_SUBMIT_DELAY_MS = 500;
/** Arrival settle delay after target route DOM mounts & paints before starting the first spotlight. */
export const VISUAL_NAV_ARRIVAL_SETTLE_MS = 400;
export const VISUAL_NAV_SETTLE_DELAY_MS = VISUAL_NAV_ARRIVAL_SETTLE_MS;
/** Maximum time to wait for a lazy-loaded SPA route chunk & unique page DOM before graceful fallback. */
export const VISUAL_NAV_READY_TIMEOUT_MS = 6000;

export type VisualRouteKind =
  | "template_step1"
  | "template_editor"
  | "template_rule"
  | "dataset_create"
  | "upload_data"
  | "my_templates"
  | "my_fragments"
  | "my_datasets"
  | "other";

export function normalizeVisualRoutePath(routePathOrUrl: string): string {
  const raw = String(routePathOrUrl || "").trim();
  if (!raw) return "";
  let pathOnly = raw;
  try {
    if (/^https?:\/\//i.test(raw)) {
      pathOnly = new URL(raw).pathname;
    }
  } catch {
    pathOnly = raw;
  }
  pathOnly = pathOnly.split("#")[0].split("?")[0].trim();
  if (pathOnly.startsWith("/database-code/")) {
    pathOnly = pathOnly.slice("/database-code".length);
  } else if (pathOnly === "/database-code") {
    pathOnly = "";
  }
  if (pathOnly && !pathOnly.startsWith("/")) {
    pathOnly = `/${pathOnly}`;
  }
  return pathOnly.replace(/\/+$/, "");
}

export function getVisualRouteKind(routePathOrUrl: string): VisualRouteKind {
  const normalized = normalizeVisualRoutePath(routePathOrUrl);
  switch (normalized) {
    case "/create-template-manage":
      return "template_step1";
    case "/create-template-manage/editor":
      return "template_editor";
    case "/template-rule-config":
      return "template_rule";
    case "/create/create-data-set":
      return "dataset_create";
    case "/create/upload-data":
      return "upload_data";
    case "/user-info/user-template":
      return "my_templates";
    case "/user-info/user-template-fragments":
      return "my_fragments";
    case "/user-info/data-set":
      return "my_datasets";
    default:
      return "other";
  }
}

export function describeVisualRouteTitle(routePathOrUrl: string): string {
  switch (getVisualRouteKind(routePathOrUrl)) {
    case "template_step1":
      return "模板创建";
    case "template_editor":
      return "模板设计画布";
    case "template_rule":
      return "数据量规则配置";
    case "dataset_create":
      return "创建数据集";
    case "upload_data":
      return "上传数据";
    case "my_templates":
      return "我的模板";
    case "my_fragments":
      return "我的模板片段";
    case "my_datasets":
      return "我的数据集";
    default:
      return "目标页面";
  }
}

export interface RouteDomReadinessInput {
  expectedRoutePath: string;
  currentPathname: string;
  currentSearch?: string;
  /** True when already on the route before navigation, or previous route's view root has unmounted/swapped. */
  oldViewDetached: boolean;
  /** True when the target route's unambiguous, page-specific visible DOM markers are present. */
  hasUniqueDomFingerprint: boolean;
  hasActiveNProgress: boolean;
  hasBlockingLoadingMask: boolean;
}

export interface RouteDomReadinessEvaluation {
  status: "ready" | "waiting" | "redirected";
  reason: string;
}

/**
 * Pure state-machine gate deciding whether a freshly navigated SPA page has genuinely
 * replaced the previous view, mounted its unique target DOM, and finished loading masks.
 */
export function evaluateRouteDomReadiness(
  input: RouteDomReadinessInput
): RouteDomReadinessEvaluation {
  const expected = normalizeVisualRoutePath(input.expectedRoutePath);
  const current = normalizeVisualRoutePath(input.currentPathname);
  const search = String(input.currentSearch || "");

  if (
    expected &&
    expected !== "/home" &&
    current === "/home" &&
    search.includes("redirect=")
  ) {
    return { status: "redirected", reason: "平台已重定向至首页登录引导。" };
  }
  if (expected && expected !== "/404" && current === "/404") {
    return { status: "redirected", reason: "目标页面不可访问（404）。" };
  }
  if (expected && current !== expected) {
    return { status: "waiting", reason: "等待路由地址切换完成…" };
  }
  if (!input.oldViewDetached) {
    return { status: "waiting", reason: "等待旧页面视图卸载并切换…" };
  }
  if (input.hasActiveNProgress) {
    return { status: "waiting", reason: "等待页面资源加载完成…" };
  }
  if (!input.hasUniqueDomFingerprint) {
    return { status: "waiting", reason: "等待目标页面表单渲染完成…" };
  }
  if (input.hasBlockingLoadingMask) {
    return { status: "waiting", reason: "等待页面初始化遮罩结束…" };
  }
  return { status: "ready", reason: "目标页面已加载并渲染完成。" };
}

export interface ResultRouteTarget {
  routePath: string;
  title: string;
}

/**
 * Maps a completed `platform_action` card to the most helpful platform management page
 * so the user immediately sees the resulting state on the host page.
 */
export function resolveActionResultRoute(action: PlatformActionCardData): ResultRouteTarget | null {
  switch (action.actionType) {
    case "delete_template":
    case "set_template_disable_status":
    case "prepublish_template":
      return { routePath: "/user-info/user-template", title: "我的模板" };
    case "delete_fragment":
      return { routePath: "/user-info/user-template-fragments", title: "我的模板片段" };
    case "delete_dataset":
    case "set_dataset_disable_status":
    case "submit_dataset_review":
    case "recall_dataset_review":
      return { routePath: "/user-info/data-set", title: "我的数据集" };
    case "prerelease_dataset":
      return { routePath: "/data-set", title: "数据发布" };
    case "toggle_collection":
      return { routePath: "/user-info/user-collection", title: "我的收藏" };
    case "sync_audit_status":
      return action.syncType === 1
        ? { routePath: "/user-info/user-template", title: "我的模板" }
        : { routePath: "/user-info/data-set", title: "我的数据集" };
    case "batch_delete_records":
    case "cancel_record_operation":
    case "copy_records_to_sample":
      return action.targetId
        ? {
            routePath: `/create/check-data-info?dataset_id=${encodeURIComponent(action.targetId)}`,
            title: "数据集明细"
          }
        : { routePath: "/user-info/data-set", title: "我的数据集" };
    default:
      return null;
  }
}

export function resolveTemplateResultRoute(ir: Pick<TemplateDesignDraftIR, "templateType">): ResultRouteTarget {
  return ir.templateType === "1"
    ? { routePath: "/user-info/user-template-fragments", title: "我的模板片段" }
    : { routePath: "/user-info/user-template", title: "我的模板" };
}

export function buildDatasetCreateRoute(ir: Pick<DatasetDesignDraftIR, "datasetId" | "templateId" | "directoryId">): string {
  const qs = new URLSearchParams();
  if (ir.datasetId && /^\d{6,30}$/.test(ir.datasetId.trim())) {
    qs.set("datasetId", ir.datasetId.trim());
  }
  if (ir.templateId && /^\d{6,30}$/.test(ir.templateId.trim())) {
    qs.set("templateId", ir.templateId.trim());
  }
  if (ir.directoryId && /^\d{1,30}$/.test(ir.directoryId.trim())) {
    qs.set("directoryIds", ir.directoryId.trim());
  }
  const q = qs.toString();
  return q ? `/create/create-data-set?${q}` : "/create/create-data-set";
}

export function getDatasetVisibilityOptionLabel(code: DatasetDesignDraftIR["dataVisibility"]): string {
  return DATASET_VISIBILITY_META[code]?.label || "私有";
}

/**
 * Guard deciding whether it is safe to auto-navigate the host page SPA route during visual automation.
 * Active local chunked uploads must never risk navigation/disruption.
 */
export function shouldAllowAutoVisualNav(params: {
  hasActiveTransfer: boolean;
  isAlreadyOnTarget?: boolean;
}): boolean {
  if (params.isAlreadyOnTarget) return true;
  return !params.hasActiveTransfer;
}
