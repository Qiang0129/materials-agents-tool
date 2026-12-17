import {
  applyTemplateDesignPatches,
  compileTemplateDesignIR,
  TEMPLATE_WIDGET_LABELS,
  type TemplateDesignDraftIR,
  type TemplateDesignFieldIR,
  type TemplatePatchOp,
  type TemplateWidgetType
} from "./template-builder.js";

export interface LiveEditorWidgetNode {
  blockId: string;
  sectionId: string;
  sectionLabel: string;
  /** Full hierarchical display path, e.g. "结果/体液检测/提示" */
  path: string;
  parentBlockId?: string | null;
  parentName?: string | null;
  /** Platform widget key: text | number | range | select | update_img | update_file | array | table | container | shengcheng */
  widgetKey: string;
  /** Platform label: 字符串型 | 数值型 | 范围型 | 候选型 | 图片型 | 文件型 | 数组型 | 表格型 | 容器型 | 生成器型 */
  typeLabel: string;
  fieldName: string;
  /** False when the block has existing data and the platform hides its delete button */
  deletable: boolean;
  /** True when this block is the direct element (`isArray: true`) inside an `array` widget (not a has_data lock) */
  isArrayChild?: boolean;
}

export interface LiveEditorSectionInfo {
  id: string;
  label: string;
  kind: "object" | "operation" | "result" | "templatePart";
  /** Zero-based index within operations[] or results[] */
  index: number;
}

export interface LiveEditorCanvasSnapshot {
  editorType: "0" | "1";
  templateName?: string;
  flowDataKey?: string | null;
  widgetCount: number;
  sections: LiveEditorSectionInfo[];
  widgets: LiveEditorWidgetNode[];
}

export interface CanvasWidgetPropsPatch {
  name?: string;
  description?: string;
  required?: boolean;
  unit?: string;
  precision?: number | null;
  /** 0 = 范围 (lb~ub), 1 = 误差 (val±err) */
  rangeMode?: 0 | 1;
  /** Multi-image / multi-file toggle */
  multi?: boolean;
  /** Replace all simple options on a select widget */
  options?: string[];
  /** Append simple options to a select widget */
  addOptions?: string[];
  /** Remove matching option labels from a select widget */
  removeOptions?: string[];
  /** For `array` (t=7) widgets: select/switch the element type in right-panel「选择器」(t=1..6,8..10; cannot be 7) */
  arrayItemType?: TemplateWidgetType;
}

export type CanvasEditOperation =
  | {
      op: "delete_widget";
      blockId?: string;
      path?: string;
      fieldName?: string;
      reason?: string;
    }
  | {
      op: "duplicate_widget";
      blockId?: string;
      path?: string;
      fieldName?: string;
      newName?: string;
      props?: CanvasWidgetPropsPatch;
      reason?: string;
    }
  | {
      op: "update_widget_props";
      blockId?: string;
      path?: string;
      fieldName?: string;
      props: CanvasWidgetPropsPatch;
      reason?: string;
    }
  | {
      op: "add_widget";
      /** Target section or container/table path, e.g. "结果/体液检测", "results[0].体液检测", "操作", "object" */
      parentPath: string;
      parentBlockId?: string;
      field: TemplateDesignFieldIR;
      index?: number;
      /** Optional human-friendly insertion anchor: "start" | "end" */
      position?: "start" | "end";
      /** Insert immediately before the named sibling field in the target container */
      beforeField?: string;
      /** Insert immediately after the named sibling field in the target container */
      afterField?: string;
      reason?: string;
    }
  | {
      op: "move_widget";
      blockId?: string;
      path?: string;
      fieldName?: string;
      /** Target section or container/table path to drop the moved widget into */
      targetParentPath: string;
      targetParentBlockId?: string;
      index?: number;
      position?: "start" | "end";
      beforeField?: string;
      afterField?: string;
      reason?: string;
    }
  | {
      op: "change_widget_type";
      blockId?: string;
      path?: string;
      fieldName?: string;
      newField: TemplateDesignFieldIR;
      reason?: string;
    };

export type CanvasActionAccent = "add" | "delete" | "edit" | "transform";

export function getCanvasOpAccent(op: CanvasEditOperation["op"]): CanvasActionAccent {
  if (op === "delete_widget") return "delete";
  if (op === "add_widget" || op === "duplicate_widget") return "add";
  if (op === "move_widget" || op === "change_widget_type") return "transform";
  return "edit";
}

export function getCanvasOpActionLabel(op: CanvasEditOperation["op"]): string {
  switch (op) {
    case "delete_widget":
      return "删除";
    case "add_widget":
      return "新增";
    case "duplicate_widget":
      return "复制";
    case "move_widget":
      return "移动";
    case "change_widget_type":
      return "换型";
    case "update_widget_props":
    default:
      return "修改";
  }
}

export interface CanvasEditOpExecutionResult {
  index: number;
  op: CanvasEditOperation["op"];
  targetLabel: string;
  ok: boolean;
  mode: "native_drag" | "native_dom" | "native_clone" | "surgical_patch" | "skipped" | "failed" | "aborted";
  message: string;
}

export interface CanvasEditBatchCardData {
  batchId: string;
  summary: string;
  operations: CanvasEditOperation[];
  status: "pending_auto" | "running" | "done" | "partial" | "aborted" | "failed";
  editorType?: "0" | "1";
  canSaveDraft?: boolean;
  results?: CanvasEditOpExecutionResult[];
  durationMs?: number;
  statusNote?: string;
}

export const WIDGET_KEY_TO_TYPE_CODE: Readonly<Record<string, TemplateWidgetType>> = Object.freeze({
  text: 1,
  number: 2,
  range: 3,
  update_img: 4,
  update_file: 5,
  select: 6,
  array: 7,
  table: 8,
  container: 9,
  shengcheng: 10
});

export const TYPE_CODE_TO_WIDGET_KEY: Readonly<Record<TemplateWidgetType, string>> = Object.freeze({
  1: "text",
  2: "number",
  3: "range",
  4: "update_img",
  5: "update_file",
  6: "select",
  7: "array",
  8: "table",
  9: "container",
  10: "shengcheng"
});

const CANVAS_NON_EDIT_NAV_RE =
  /^(?:带我去|去|打开|跳转|切换到?|进入|查看|看看).{0,10}(?:首页|数据检索|上传数据|创建数据集|我的数据集|我的模板|模板库|数据库|上传下载记录|我的收藏)/i;

const CANVAS_ASSET_MGMT_RE =
  /(?:(?:删掉?|删除|停用|禁用|启用|收藏|取消收藏|审核).{0,10}(?:数据集|整个模板|模板片段|数据记录)|上传历史|下载.{0,8}(?:zip|压缩包|公开模板|模板库))/i;

const CANVAS_DIRECT_EDIT_RE =
  /(?:删掉?|删除|去掉|移除|不要这个|不要它|干掉|清除|撤销这|新增|增加|添加|加上?|补充|插入|拖拽|拖入|拖到|拖动|多加|再加|新建一?个|复制|克隆|再来一个|改名|重命名|改成|改为|换成|设为|设置|调整|修改|编辑|移到|移动|挪到|上移|下移|排到|调整顺序|放到|放在.{0,12}(?:前面?|后面?|开头|最前|末尾|最后|里面?)|把.{0,18}(?:去掉|删|改|换|设|加|挪|移|拖|调)|必填|选填|非必填|单位|精度|小数位|候选项?|选项|多图|多文件|范围型|误差型|字符串型?|文本型?|数值型?|候选型?|图片型?|文件型?|表格型?|容器型?|数组型?|生成器型?|第\s*\d+\s*列|画布|组件|控件|字段)/i;

/**
 * Determines whether a chat message sent while the user is actively on
 * `/create-template-manage/editor` should route straight to `template_design_agent`
 * so live canvas surgical editing (including screenshot-driven requests like "把这个去掉可以吗")
 * is NEVER misrouted to the read-only `workflow_agent`.
 */
export function isLiveEditorCanvasEditPrompt(prompt: string, hasImages = false): boolean {
  const clean = String(prompt || "").trim();
  if (!clean) return false;
  if (CANVAS_NON_EDIT_NAV_RE.test(clean) || CANVAS_ASSET_MGMT_RE.test(clean)) return false;
  if (CANVAS_DIRECT_EDIT_RE.test(clean)) return true;
  if (hasImages && /(?:这个|它|这里|上面|下面|截图|图中|框里|行不行|可以吗|能吗|帮我)/i.test(clean)) {
    return true;
  }
  return false;
}

function normPath(raw: string): string {
  return String(raw || "")
    .trim()
    .replace(/\s*[>→]\s*/g, "/")
    .replace(/\./g, "/")
    .replace(/\/+/g, "/")
    .replace(/^\/|\/$/g, "");
}

/**
 * Deterministically resolves a target widget in the live editor snapshot by:
 * 1) exact `blockId`, 2) exact normalized `path`, 3) suffix path match, 4) exact `fieldName`.
 * When multiple widgets share the same `fieldName` without disambiguating path/blockId,
 * returns `{ node: null, ambiguous }` instead of silently mutating the first match.
 */
export function resolveTargetWidgetDetailed(
  snapshot: LiveEditorCanvasSnapshot | null | undefined,
  ref: { blockId?: string; path?: string; fieldName?: string }
): { node: LiveEditorWidgetNode | null; ambiguous: LiveEditorWidgetNode[] } {
  if (!snapshot || !Array.isArray(snapshot.widgets) || snapshot.widgets.length === 0) {
    return { node: null, ambiguous: [] };
  }

  const bid = String(ref.blockId || "").trim();
  if (bid) {
    const byId = snapshot.widgets.find((w) => w.blockId === bid);
    if (byId) return { node: byId, ambiguous: [] };
  }

  const wantedPath = normPath(ref.path || "");
  if (wantedPath) {
    const exact = snapshot.widgets.find((w) => normPath(w.path) === wantedPath);
    if (exact) return { node: exact, ambiguous: [] };
    const suffixMatches = snapshot.widgets.filter((w) => normPath(w.path).endsWith(`/${wantedPath}`));
    if (suffixMatches.length === 1) return { node: suffixMatches[0], ambiguous: [] };
    if (suffixMatches.length > 1) return { node: null, ambiguous: suffixMatches };
  }

  const wantedName = String(ref.fieldName || "").trim();
  if (wantedName) {
    const exactMatches = snapshot.widgets.filter((w) => w.fieldName.trim() === wantedName);
    if (exactMatches.length === 1) return { node: exactMatches[0], ambiguous: [] };
    if (exactMatches.length > 1) {
      if (wantedPath) {
        const parentHint = wantedPath.split("/").slice(0, -1).join("/");
        const narrowed = parentHint
          ? exactMatches.filter((w) => normPath(w.path).includes(parentHint))
          : [];
        if (narrowed.length === 1) return { node: narrowed[0], ambiguous: [] };
      }
      // Do NOT silently guess exactMatches[0] when duplicate field names exist across sections
      return { node: null, ambiguous: exactMatches };
    }
  }

  if (wantedPath && !wantedName) {
    const tail = wantedPath.split("/").pop() || "";
    if (tail) {
      const tailMatches = snapshot.widgets.filter((w) => w.fieldName.trim() === tail);
      if (tailMatches.length === 1) return { node: tailMatches[0], ambiguous: [] };
      if (tailMatches.length > 1) return { node: null, ambiguous: tailMatches };
    }
  }

  return { node: null, ambiguous: [] };
}

export function resolveTargetWidgetFromSnapshot(
  snapshot: LiveEditorCanvasSnapshot | null | undefined,
  ref: { blockId?: string; path?: string; fieldName?: string }
): LiveEditorWidgetNode | null {
  return resolveTargetWidgetDetailed(snapshot, ref).node;
}

/**
 * Formats the live `/create-template-manage/editor` DOM widget tree compactly for the LLM
 * so it can reference exact `blockId` and hierarchical paths without guessing.
 */
export function formatLiveEditorCanvasForAgent(
  snapshot: LiveEditorCanvasSnapshot | null | undefined,
  maxWidgets = 160
): string {
  if (!snapshot) return "";
  const typeText = snapshot.editorType === "1" ? "模板片段编辑器" : "数据模板编辑器";
  const header = `【当前编辑器实时画布控件树（${typeText}${snapshot.templateName ? ` · ${snapshot.templateName}` : ""} · 共 ${snapshot.widgetCount} 个原生控件）】`;
  if (snapshot.widgets.length === 0) {
    return `${header}\n（当前画布为空，尚无控件）`;
  }
  const lines = [
    header,
    "格式：[blockId] 区块/父级/字段名 (控件类型)[标记] — 修改画布请直接调用 execute_canvas_operations 并传入精确 blockId 或 path（规则：数组 t=7 由右侧「选择器」定子项且禁嵌数组；表格 t=8 仅支持基础型 1..6；生成器 t=10 禁嵌生成器）："
  ];
  const shown = snapshot.widgets.slice(0, maxWidgets);
  for (const w of shown) {
    const lockTag = w.isArrayChild
      ? " [数组元素·经父数组选择器换型]"
      : w.deletable
        ? ""
        : " [已有数据·已锁定]";
    lines.push(`- [${w.blockId}] ${w.path} (${w.typeLabel}/${w.widgetKey})${lockTag}`);
  }
  if (snapshot.widgets.length > maxWidgets) {
    lines.push(`… 其余 ${snapshot.widgets.length - maxWidgets} 个控件已省略`);
  }
  return lines.join("\n");
}

function sectionIdToPatchHead(sectionId: string, sections?: LiveEditorSectionInfo[]): string {
  const sec = sections?.find((s) => s.id === sectionId);
  if (sec) {
    if (sec.kind === "object") return "object";
    if (sec.kind === "templatePart") return "templatePart";
    if (sec.kind === "operation") return `operations[${sec.index}]`;
    if (sec.kind === "result") return `results[${sec.index}]`;
  }
  if (sectionId === "object") return "object";
  if (sectionId === "templatePart") return "templatePart";
  const opM = sectionId.match(/^operation(\d+)$/i);
  if (opM) return `operations[${Math.max(0, Number(opM[1]) - 1)}]`;
  const resM = sectionId.match(/^result(\d+)$/i);
  if (resM) return `results[${Math.max(0, Number(resM[1]) - 1)}]`;
  return "results[0]";
}

function isAnonymousArrayItemNode(
  node: LiveEditorWidgetNode | undefined,
  byId: Map<string, LiveEditorWidgetNode>
): boolean {
  if (!node || !node.parentBlockId) return false;
  const parent = byId.get(node.parentBlockId);
  if (!parent || parent.widgetKey !== "array") return false;
  return !String(node.fieldName || "").trim();
}

function buildPatchSegmentsForWidget(
  node: LiveEditorWidgetNode,
  snapshot?: LiveEditorCanvasSnapshot | null
): string[] {
  if (!snapshot) {
    return normPath(node.path).split("/").filter(Boolean).slice(1);
  }
  const byId = new Map<string, LiveEditorWidgetNode>(snapshot.widgets.map((w) => [w.blockId, w]));
  const chain: LiveEditorWidgetNode[] = [];
  let cur: LiveEditorWidgetNode | undefined = node;
  let guard = 0;
  while (cur && guard++ < 24) {
    chain.unshift(cur);
    cur = cur.parentBlockId ? byId.get(cur.parentBlockId) : undefined;
  }
  const segs: string[] = [];
  for (const w of chain) {
    if (isAnonymousArrayItemNode(w, byId)) continue;
    const label = String(w.fieldName || "").trim() || normPath(w.path).split("/").filter(Boolean).pop() || "";
    if (label) segs.push(label);
  }
  return segs;
}

function stripAnonymousArrayWrapperSegs(
  rawSegs: string[],
  snapshot?: LiveEditorCanvasSnapshot | null
): string[] {
  if (!snapshot || rawSegs.length <= 1) return rawSegs;
  const byId = new Map<string, LiveEditorWidgetNode>(snapshot.widgets.map((w) => [w.blockId, w]));
  const anonWrapperNames = new Set<string>(["容器型", "表格型", "生成器型", "数组元素"]);
  const arrayFieldNames = new Set<string>(
    snapshot.widgets.filter((w) => w.widgetKey === "array" && w.fieldName).map((w) => w.fieldName)
  );
  for (const w of snapshot.widgets) {
    if (isAnonymousArrayItemNode(w, byId) && w.typeLabel) {
      anonWrapperNames.add(w.typeLabel);
    }
  }
  const out: string[] = [];
  for (let i = 0; i < rawSegs.length; i++) {
    const seg = rawSegs[i];
    const prev = out[out.length - 1];
    if (prev && arrayFieldNames.has(prev) && anonWrapperNames.has(seg)) {
      continue;
    }
    out.push(seg);
  }
  return out;
}

/**
 * Converts a Chinese or dot/slash parent path (e.g. "结果/体液检测", "results[0].体液检测",
 * "对象", or a `parentBlockId`) into the exact dot-path expected by `applyTemplateDesignPatches`.
 */
export function normalizeCanvasParentPathForPatch(
  parentPath: string,
  snapshot?: LiveEditorCanvasSnapshot | null,
  parentBlockId?: string
): string {
  if (parentBlockId && snapshot) {
    const parentNode = snapshot.widgets.find((w) => w.blockId === parentBlockId);
    if (parentNode) {
      const segs = buildPatchSegmentsForWidget(parentNode, snapshot);
      const head = sectionIdToPatchHead(parentNode.sectionId, snapshot.sections);
      return [head, ...segs].join(".");
    }
  }

  const raw = String(parentPath || "").trim();
  if (!raw) return snapshot?.editorType === "1" ? "templatePart" : "results[0]";

  const rawSegs = normPath(raw).split("/").filter(Boolean);
  if (rawSegs.length === 0) return snapshot?.editorType === "1" ? "templatePart" : "results[0]";
  const segs = stripAnonymousArrayWrapperSegs(rawSegs, snapshot);

  const first = segs[0];
  let head = first;
  if (first === "对象" || /^object$/i.test(first)) {
    head = "object";
  } else if (first === "模板片段" || /^templatePart$/i.test(first)) {
    head = "templatePart";
  } else if (/^(?:操作|operations?)(?:\[(\d+)\])?$/i.test(first)) {
    const m = first.match(/\[(\d+)\]/);
    head = `operations[${m ? Number(m[1]) : 0}]`;
  } else if (/^(?:结果|results?)(?:\[(\d+)\])?$/i.test(first)) {
    const m = first.match(/\[(\d+)\]/);
    head = `results[${m ? Number(m[1]) : 0}]`;
  } else if (snapshot) {
    // Check if the caller passed a section label or a container/table name directly (e.g. "体液检测")
    const matchedSec = snapshot.sections.find((s) => s.label === first || s.id === first);
    if (matchedSec) {
      head = sectionIdToPatchHead(matchedSec.id, snapshot.sections);
    } else {
      const matchedWidget = snapshot.widgets.find((w) => w.fieldName === first);
      if (matchedWidget) {
        const wSegs = buildPatchSegmentsForWidget(matchedWidget, snapshot);
        const wHead = sectionIdToPatchHead(matchedWidget.sectionId, snapshot.sections);
        return [wHead, ...wSegs, ...segs.slice(1)].join(".");
      }
    }
  }

  return [head, ...segs.slice(1)].join(".");
}

/**
 * Converts a target widget reference (`blockId` / `path` / `fieldName`) into the exact
 * `fieldPath` expected by `applyTemplateDesignPatches`.
 */
export function normalizeCanvasFieldPathForPatch(
  ref: { blockId?: string; path?: string; fieldName?: string },
  snapshot?: LiveEditorCanvasSnapshot | null
): string | null {
  const resolved = resolveTargetWidgetFromSnapshot(snapshot, ref);
  if (resolved) {
    const segs = buildPatchSegmentsForWidget(resolved, snapshot);
    const head = sectionIdToPatchHead(resolved.sectionId, snapshot?.sections);
    return segs.length > 0 ? [head, ...segs].join(".") : null;
  }
  if (ref.path) {
    const converted = normalizeCanvasParentPathForPatch(ref.path, snapshot);
    return converted.includes(".") ? converted : null;
  }
  return null;
}

const RECONCILE_PATH_SEP = "\u001f";
const ARRAY_ITEM_PATH_TOKEN = "__array_item__";

/**
 * Counts total widget nodes in a `TemplateDesignFieldIR` subtree (including array `item`
 * and all nested columns/children/choices) so the live driver can adapt drag pacing.
 */
export function countFieldTreeNodes(field: TemplateDesignFieldIR | null | undefined): number {
  if (!field || typeof field !== "object") return 0;
  let total = 1;
  if (field.t === 7 && field.item) {
    total += countFieldTreeNodes(field.item);
  } else if (field.t === 8 && Array.isArray(field.columns)) {
    for (const c of field.columns) total += countFieldTreeNodes(c);
  } else if (field.t === 9 && Array.isArray(field.children)) {
    for (const c of field.children) total += countFieldTreeNodes(c);
  } else if (field.t === 10 && Array.isArray(field.choices)) {
    for (const c of field.choices) total += countFieldTreeNodes(c);
  }
  return total;
}

/**
 * Checks whether `candidateBlockId` is equal to `ancestorBlockId` or nested inside it
 * in the live canvas snapshot (preventing illegal cyclic container moves).
 */
export function isDescendantBlockInSnapshot(
  snapshot: LiveEditorCanvasSnapshot | null | undefined,
  ancestorBlockId: string,
  candidateBlockId: string | null | undefined
): boolean {
  if (!snapshot || !ancestorBlockId || !candidateBlockId) return false;
  if (ancestorBlockId === candidateBlockId) return true;
  const byId = new Map(snapshot.widgets.map((w) => [w.blockId, w]));
  let cur = byId.get(candidateBlockId);
  let guard = 0;
  while (cur && guard++ < 32) {
    if (cur.blockId === ancestorBlockId || cur.parentBlockId === ancestorBlockId) return true;
    cur = cur.parentBlockId ? byId.get(cur.parentBlockId) : undefined;
  }
  return false;
}

/**
 * Validates a `TemplateDesignFieldIR` (and its entire subtree) against platform
 * `checkNestingRules` and structural contracts BEFORE dispatching canvas operations:
 * - `table` (t=8) only allows basic types t=1..6
 * - `array` (t=7) requires `item` and forbids nested `array` (t=7)
 * - `shengcheng` (t=10) forbids nested `shengcheng` (t=10)
 * - `select` (t=6) requires non-empty `options` or `optionGroups`
 * - composite types (t=8/9/10) require non-empty columns/children/choices
 */
export function validateCanvasFieldTree(
  field: unknown,
  options?: {
    parentWidgetKey?: string | null;
    isArrayItem?: boolean;
    depth?: number;
    labelPath?: string;
  }
): string[] {
  const errors: string[] = [];
  const depth = options?.depth ?? 1;
  if (depth > 7) {
    return [`字段「${options?.labelPath || "未命名"}」嵌套层级过深（超过 7 层），请简化结构。`];
  }
  if (!field || typeof field !== "object") {
    return [`字段定义无效（${options?.labelPath || "根字段"}）。`];
  }
  const f = field as Record<string, unknown>;
  const tVal = Number(f.t);
  const name = String(f.name || "").trim();
  const displayName = name || (options?.isArrayItem ? "数组元素" : "未命名字段");
  const curPath = options?.labelPath ? `${options.labelPath}/${displayName}` : displayName;

  if (!Number.isInteger(tVal) || tVal < 1 || tVal > 10) {
    errors.push(`字段「${curPath}」控件类型 t=${String(f.t)} 无效，必须为 1..10 的整数。`);
    return errors;
  }
  if (!options?.isArrayItem && !name) {
    errors.push(`字段「${curPath}」缺少有效的 name 字段名。`);
  }

  const parentKey = String(options?.parentWidgetKey || "").trim();
  if (parentKey === "table" && tVal > 6) {
    const tLabel = TEMPLATE_WIDGET_LABELS[tVal as TemplateWidgetType] || `类型${tVal}`;
    errors.push(`表格型内部仅支持基础/上传控件（1..6），不能嵌套${tLabel}「${displayName}」。`);
  }
  if (parentKey === "array" && tVal === 7) {
    errors.push(`数组型内部禁止嵌套数组型组件「${displayName}」。`);
  }
  if (parentKey === "shengcheng" && tVal === 10) {
    errors.push(`生成器型内部禁止嵌套生成器型组件「${displayName}」。`);
  }

  if (tVal === 6) {
    const hasOpts = Array.isArray(f.options) && f.options.some((x) => String(x || "").trim());
    const hasGrps =
      Array.isArray(f.optionGroups) &&
      f.optionGroups.some(
        (g) =>
          g &&
          typeof g === "object" &&
          String((g as { name?: unknown }).name || "").trim() &&
          Array.isArray((g as { items?: unknown }).items) &&
          ((g as { items?: unknown[] }).items || []).some((x) => String(x || "").trim())
      );
    if (!hasOpts && !hasGrps) {
      errors.push(`候选型字段「${curPath}」必须提供非空 options 或 optionGroups。`);
    }
  } else if (tVal === 7) {
    if (!f.item || typeof f.item !== "object") {
      errors.push(`数组型字段「${curPath}」必须提供 item 元素定义（例如生成器/表格/容器/字符串等）。`);
    } else {
      errors.push(
        ...validateCanvasFieldTree(f.item, {
          parentWidgetKey: "array",
          isArrayItem: true,
          depth: depth + 1,
          labelPath: curPath
        })
      );
    }
  } else if (tVal === 8) {
    if (!Array.isArray(f.columns) || f.columns.length === 0) {
      errors.push(`表格型字段「${curPath}」必须提供非空 columns 列定义数组。`);
    } else {
      const seenCols = new Set<string>();
      for (const col of f.columns) {
        const colName = String((col as { name?: unknown })?.name || "").trim();
        if (colName) {
          if (seenCols.has(colName)) errors.push(`表格「${curPath}」内部存在重名列「${colName}」。`);
          seenCols.add(colName);
        }
        errors.push(
          ...validateCanvasFieldTree(col, {
            parentWidgetKey: "table",
            depth: depth + 1,
            labelPath: curPath
          })
        );
      }
    }
  } else if (tVal === 9) {
    if (!Array.isArray(f.children) || f.children.length === 0) {
      errors.push(`容器型字段「${curPath}」必须提供非空 children 子字段数组。`);
    } else {
      const seenKids = new Set<string>();
      for (const kid of f.children) {
        const kidName = String((kid as { name?: unknown })?.name || "").trim();
        if (kidName) {
          if (seenKids.has(kidName)) errors.push(`容器「${curPath}」内部存在重名子字段「${kidName}」。`);
          seenKids.add(kidName);
        }
        errors.push(
          ...validateCanvasFieldTree(kid, {
            parentWidgetKey: "container",
            depth: depth + 1,
            labelPath: curPath
          })
        );
      }
    }
  } else if (tVal === 10) {
    if (!Array.isArray(f.choices) || f.choices.length === 0) {
      errors.push(`生成器型字段「${curPath}」必须提供非空 choices 分支数组。`);
    } else {
      const seenChoices = new Set<string>();
      for (const ch of f.choices) {
        const chName = String((ch as { name?: unknown })?.name || "").trim();
        if (chName) {
          if (seenChoices.has(chName)) errors.push(`生成器「${curPath}」内部存在重名分支「${chName}」。`);
          seenChoices.add(chName);
        }
        errors.push(
          ...validateCanvasFieldTree(ch, {
            parentWidgetKey: "shengcheng",
            depth: depth + 1,
            labelPath: curPath
          })
        );
      }
    }
  }

  return errors;
}

/**
 * Reconciles a cached/autosaved `TemplateDesignDraftIR` against the live DOM widget tree so
 * deletions, moves (re-parenting across sections/containers), sibling reorders, and manual
 * additions on the live canvas are ALL reflected authoritatively, while preserving every rich
 * non-DOM attribute (`r`, `description`, `unit`, `precision`, `options`, `optionGroups`,
 * `imageFormats`, `fileFormats`, `stats`) from `baseIr`.
 */
export function reconcileIrWithLiveCanvas(
  baseIr: TemplateDesignDraftIR,
  snapshot: LiveEditorCanvasSnapshot | null | undefined
): TemplateDesignDraftIR {
  if (!snapshot || snapshot.widgets.length === 0) return structuredClone(baseIr);

  // Index rich fields from baseIr by: 1) exact normalized path, 2) (name, type), 3) name
  const byExactPath = new Map<string, TemplateDesignFieldIR>();
  const byNameAndType = new Map<string, TemplateDesignFieldIR[]>();
  const byName = new Map<string, TemplateDesignFieldIR[]>();

  const indexField = (f: TemplateDesignFieldIR, pathPrefix: string, isArrayItem = false): void => {
    const keySeg = isArrayItem ? ARRAY_ITEM_PATH_TOKEN : f.name;
    const fullKey = `${pathPrefix}${RECONCILE_PATH_SEP}${keySeg}`;
    if (!byExactPath.has(fullKey)) byExactPath.set(fullKey, f);

    const ntKey = `${f.name}${RECONCILE_PATH_SEP}${f.t}`;
    const ntArr = byNameAndType.get(ntKey) || [];
    ntArr.push(f);
    byNameAndType.set(ntKey, ntArr);

    if (f.name) {
      const nArr = byName.get(f.name) || [];
      nArr.push(f);
      byName.set(f.name, nArr);
    }

    if (f.t === 7 && f.item) {
      indexField(f.item, fullKey, true);
    } else if (f.t === 8 && Array.isArray(f.columns)) {
      for (const c of f.columns) indexField(c, fullKey);
    } else if (f.t === 9 && Array.isArray(f.children)) {
      for (const c of f.children) indexField(c, fullKey);
    } else if (f.t === 10 && Array.isArray(f.choices)) {
      for (const c of f.choices) indexField(c, fullKey);
    }
  };

  if (baseIr.templatePart?.fields) {
    for (const f of baseIr.templatePart.fields) indexField(f, "templatePart");
  }
  if (baseIr.object?.fields) {
    for (const f of baseIr.object.fields) indexField(f, "object");
  }
  if (Array.isArray(baseIr.operations)) {
    baseIr.operations.forEach((op, idx) => {
      for (const f of op.fields || []) indexField(f, `operations[${idx}]`);
    });
  }
  if (Array.isArray(baseIr.results)) {
    baseIr.results.forEach((rs, idx) => {
      for (const f of rs.fields || []) indexField(f, `results[${idx}]`);
    });
  }

  const byParent = new Map<string, LiveEditorWidgetNode[]>();
  const topBySection = new Map<string, LiveEditorWidgetNode[]>();
  for (const w of snapshot.widgets) {
    if (w.parentBlockId) {
      const arr = byParent.get(w.parentBlockId) || [];
      arr.push(w);
      byParent.set(w.parentBlockId, arr);
    } else {
      const arr = topBySection.get(w.sectionId) || [];
      arr.push(w);
      topBySection.set(w.sectionId, arr);
    }
  }

  const findRichMatch = (
    pathKey: string,
    fieldName: string,
    t: TemplateWidgetType
  ): TemplateDesignFieldIR | undefined => {
    const exact = byExactPath.get(pathKey);
    if (exact && exact.t === t) return exact;
    if (fieldName) {
      const ntHits = byNameAndType.get(`${fieldName}${RECONCILE_PATH_SEP}${t}`);
      if (ntHits && ntHits.length > 0) return ntHits[0];
      const nameHits = byName.get(fieldName);
      if (nameHits && nameHits.length > 0) return nameHits[0];
    }
    return exact;
  };

  const buildFieldFromLiveNode = (
    w: LiveEditorWidgetNode,
    pathPrefix: string,
    isArrayItem = false
  ): TemplateDesignFieldIR => {
    const t: TemplateWidgetType = WIDGET_KEY_TO_TYPE_CODE[w.widgetKey] || 1;
    const rawName = String(w.fieldName || "").trim();
    const keySeg = isArrayItem ? ARRAY_ITEM_PATH_TOKEN : rawName;
    const curPathKey = `${pathPrefix}${RECONCILE_PATH_SEP}${keySeg}`;
    const rich = findRichMatch(curPathKey, rawName, t);
    const sameTypeRich = rich && rich.t === t ? rich : undefined;

    const field: TemplateDesignFieldIR = {
      name: rawName || rich?.name || (isArrayItem ? "元素" : "未命名字段"),
      t,
      r: rich ? Boolean(rich.r) : false,
      ...(rich?.description ? { description: rich.description } : {}),
      ...(rich?.stats && rich.stats !== "0" ? { stats: rich.stats } : {})
    };

    if (t === 2 || t === 3) {
      if (sameTypeRich?.unit !== undefined) field.unit = sameTypeRich.unit;
      if (sameTypeRich?.precision !== undefined) field.precision = sameTypeRich.precision;
    }
    if (t === 3 && sameTypeRich?.rangeMode !== undefined) {
      field.rangeMode = sameTypeRich.rangeMode;
    }
    if (t === 4) {
      if (sameTypeRich?.multi !== undefined) field.multi = sameTypeRich.multi;
      if (sameTypeRich?.imageFormats?.length) field.imageFormats = [...sameTypeRich.imageFormats];
    }
    if (t === 5) {
      if (sameTypeRich?.multi !== undefined) field.multi = sameTypeRich.multi;
      if (sameTypeRich?.fileFormats?.length) field.fileFormats = [...sameTypeRich.fileFormats];
    }
    if (t === 6) {
      if (sameTypeRich?.options?.length) field.options = [...sameTypeRich.options];
      if (sameTypeRich?.optionGroups?.length) field.optionGroups = structuredClone(sameTypeRich.optionGroups);
      if (!field.options?.length && !field.optionGroups?.length) {
        field.options = ["选项1"];
      }
    }

    const domKids = byParent.get(w.blockId) || [];
    if (t === 7) {
      if (domKids.length > 0) {
        field.item = buildFieldFromLiveNode(domKids[0], curPathKey, true);
      } else if (sameTypeRich?.item) {
        field.item = structuredClone(sameTypeRich.item);
      } else {
        field.item = { name: "元素", t: 1, r: false };
      }
    } else if (t === 8) {
      if (domKids.length > 0) {
        field.columns = domKids.map((k) => buildFieldFromLiveNode(k, curPathKey));
      } else if (sameTypeRich?.columns?.length) {
        field.columns = structuredClone(sameTypeRich.columns);
      } else {
        field.columns = [{ name: "列1", t: 1, r: false }];
      }
    } else if (t === 9) {
      if (domKids.length > 0) {
        field.children = domKids.map((k) => buildFieldFromLiveNode(k, curPathKey));
      } else if (sameTypeRich?.children?.length) {
        field.children = structuredClone(sameTypeRich.children);
      } else {
        field.children = [{ name: "子字段1", t: 1, r: false }];
      }
    } else if (t === 10) {
      if (domKids.length > 0) {
        field.choices = domKids.map((k) => buildFieldFromLiveNode(k, curPathKey));
      } else if (sameTypeRich?.choices?.length) {
        field.choices = structuredClone(sameTypeRich.choices);
      } else {
        field.choices = [{ name: "分支1", t: 1, r: false }];
      }
    }

    return field;
  };

  const baseMeta = {
    ...(baseIr.templateId ? { templateId: baseIr.templateId } : {}),
    templateName: baseIr.templateName || snapshot.templateName || (snapshot.editorType === "1" ? "当前模板片段" : "当前数据模板"),
    ...(baseIr.templateDescription ? { templateDescription: baseIr.templateDescription } : {}),
    ...(baseIr.directoryId ? { directoryId: baseIr.directoryId } : {}),
    ...(baseIr.directoryName ? { directoryName: baseIr.directoryName } : {}),
    visibility: baseIr.visibility || "1",
    isConsent: baseIr.isConsent || "1",
    ...(baseIr.similarTemplates ? { similarTemplates: structuredClone(baseIr.similarTemplates) } : {}),
    ...(baseIr.reusedFragments ? { reusedFragments: structuredClone(baseIr.reusedFragments) } : {}),
    ...(baseIr.suggestions ? { suggestions: [...baseIr.suggestions] } : {})
  };

  const sameTemplateType = baseIr.templateType === snapshot.editorType;

  if (snapshot.editorType === "1") {
    const partSec = snapshot.sections.find((s) => s.kind === "templatePart");
    const domTop = topBySection.get(partSec?.id || "templatePart") || [];
    const fields =
      domTop.length > 0
        ? domTop.map((w) => buildFieldFromLiveNode(w, "templatePart"))
        : sameTemplateType && baseIr.templatePart?.fields?.length
          ? structuredClone(baseIr.templatePart.fields)
          : [];
    return {
      ...baseMeta,
      templateType: "1",
      templatePart: {
        id: partSec?.id || "templatePart",
        label: partSec?.label || "模板片段",
        fields
      }
    };
  }

  const objSec = snapshot.sections.find((s) => s.kind === "object");
  const objDomTop = topBySection.get(objSec?.id || "object") || [];
  const objFields =
    objDomTop.length > 0
      ? objDomTop.map((w) => buildFieldFromLiveNode(w, "object"))
      : sameTemplateType && baseIr.object?.fields?.length
        ? structuredClone(baseIr.object.fields)
        : [];

  const snapOpSecs = snapshot.sections.filter((s) => s.kind === "operation");
  const effectiveOpSecs =
    snapOpSecs.length > 0
      ? snapOpSecs
      : sameTemplateType && baseIr.operations?.length
        ? baseIr.operations.map((o, idx) => ({
            id: o.id || `operation${idx + 1}`,
            label: o.label || (idx === 0 ? "操作" : `操作${idx + 1}`),
            kind: "operation" as const,
            index: idx
          }))
        : [{ id: "operation1", label: "操作", kind: "operation" as const, index: 0 }];

  const operations = effectiveOpSecs.map((sec, idx) => {
    const domTop = topBySection.get(sec.id) || [];
    const fields =
      domTop.length > 0
        ? domTop.map((w) => buildFieldFromLiveNode(w, `operations[${idx}]`))
        : sameTemplateType && baseIr.operations?.[idx]?.fields?.length
          ? structuredClone(baseIr.operations[idx].fields)
          : [];
    return {
      id: sec.id || `operation${idx + 1}`,
      label: sec.label || (idx === 0 ? "操作" : `操作${idx + 1}`),
      fields
    };
  });

  const snapResSecs = snapshot.sections.filter((s) => s.kind === "result");
  const effectiveResSecs =
    snapResSecs.length > 0
      ? snapResSecs
      : sameTemplateType && baseIr.results?.length
        ? baseIr.results.map((r, idx) => ({
            id: r.id || `result${idx + 1}`,
            label: r.label || (idx === 0 ? "结果" : `结果${idx + 1}`),
            kind: "result" as const,
            index: idx
          }))
        : [{ id: "result1", label: "结果", kind: "result" as const, index: 0 }];

  const results = effectiveResSecs.map((sec, idx) => {
    const domTop = topBySection.get(sec.id) || [];
    const fields =
      domTop.length > 0
        ? domTop.map((w) => buildFieldFromLiveNode(w, `results[${idx}]`))
        : sameTemplateType && baseIr.results?.[idx]?.fields?.length
          ? structuredClone(baseIr.results[idx].fields)
          : [];
    return {
      id: sec.id || `result${idx + 1}`,
      label: sec.label || (idx === 0 ? "结果" : `结果${idx + 1}`),
      fields
    };
  });

  return {
    ...baseMeta,
    templateType: "0",
    object: {
      id: objSec?.id || "object",
      label: objSec?.label || "对象",
      fields: objFields
    },
    operations,
    results
  };
}

/**
 * Fallback IR synthesizer from live DOM widgets when neither `savedTemplateJson` nor
 * `activeTemplateDraft` is available (e.g. brand-new manually dragged canvas before autosave).
 */
export function buildFallbackIrFromLiveCanvas(
  snapshot: LiveEditorCanvasSnapshot
): TemplateDesignDraftIR {
  const byParent = new Map<string, LiveEditorWidgetNode[]>();
  const topBySection = new Map<string, LiveEditorWidgetNode[]>();

  for (const w of snapshot.widgets) {
    if (w.parentBlockId) {
      const arr = byParent.get(w.parentBlockId) || [];
      arr.push(w);
      byParent.set(w.parentBlockId, arr);
    } else {
      const arr = topBySection.get(w.sectionId) || [];
      arr.push(w);
      topBySection.set(w.sectionId, arr);
    }
  }

  const toField = (w: LiveEditorWidgetNode): TemplateDesignFieldIR => {
    const t: TemplateWidgetType = WIDGET_KEY_TO_TYPE_CODE[w.widgetKey] || 1;
    const kids = (byParent.get(w.blockId) || []).map(toField);
    const base: TemplateDesignFieldIR = {
      name: w.fieldName || "未命名字段",
      t,
      r: false
    };
    if (t === 6) base.options = ["选项1"];
    if (t === 7) base.item = kids[0] || { name: "元素", t: 1, r: false };
    if (t === 8) base.columns = kids.length > 0 ? kids : [{ name: "列1", t: 1, r: false }];
    if (t === 9) base.children = kids.length > 0 ? kids : [{ name: "子字段1", t: 1, r: false }];
    if (t === 10) base.choices = kids.length > 0 ? kids : [{ name: "分支1", t: 1, r: false }];
    return base;
  };

  if (snapshot.editorType === "1") {
    const partSec = snapshot.sections.find((s) => s.kind === "templatePart");
    const fields = (topBySection.get(partSec?.id || "templatePart") || []).map(toField);
    return {
      templateType: "1",
      templateName: snapshot.templateName || "当前模板片段",
      visibility: "1",
      isConsent: "1",
      templatePart: { id: "templatePart", label: "模板片段", fields }
    };
  }

  const objSec = snapshot.sections.find((s) => s.kind === "object");
  const opSecs = snapshot.sections.filter((s) => s.kind === "operation");
  const resSecs = snapshot.sections.filter((s) => s.kind === "result");

  return {
    templateType: "0",
    templateName: snapshot.templateName || "当前数据模板",
    visibility: "1",
    isConsent: "1",
    object: {
      id: "object",
      label: objSec?.label || "对象",
      fields: (topBySection.get(objSec?.id || "object") || []).map(toField)
    },
    operations: (opSecs.length > 0 ? opSecs : [{ id: "operation1", label: "操作", kind: "operation" as const, index: 0 }]).map(
      (sec) => ({
        id: sec.id,
        label: sec.label || "操作",
        fields: (topBySection.get(sec.id) || []).map(toField)
      })
    ),
    results: (resSecs.length > 0 ? resSecs : [{ id: "result1", label: "结果", kind: "result" as const, index: 0 }]).map(
      (sec) => ({
        id: sec.id,
        label: sec.label || "结果",
        fields: (topBySection.get(sec.id) || []).map(toField)
      })
    )
  };
}

function locateFieldInIr(
  ir: TemplateDesignDraftIR,
  fieldPath: string | string[]
): { list: TemplateDesignFieldIR[]; index: number; field: TemplateDesignFieldIR } | null {
  const parts = Array.isArray(fieldPath)
    ? fieldPath.map((s) => String(s || "").trim()).filter(Boolean)
    : String(fieldPath || "")
        .trim()
        .split(".")
        .map((s) => s.trim())
        .filter(Boolean);
  if (parts.length < 2) return null;
  const head = parts[0];
  let list: TemplateDesignFieldIR[] | null = null;
  if (head === "object") {
    list = ir.object?.fields || null;
  } else if (head === "templatePart") {
    list = ir.templatePart?.fields || null;
  } else {
    const opM = head.match(/^operations\[(\d+)\]$/i);
    const resM = head.match(/^results\[(\d+)\]$/i);
    if (opM) list = ir.operations?.[Number(opM[1])]?.fields || null;
    else if (resM) list = ir.results?.[Number(resM[1])]?.fields || null;
  }
  if (!list) return null;

  for (let i = 1; i < parts.length - 1; i++) {
    const found: TemplateDesignFieldIR | undefined = list.find((f) => f.name === parts[i]);
    if (!found) return null;
    if (found.t === 8) list = found.columns || null;
    else if (found.t === 9) list = found.children || null;
    else if (found.t === 10) list = found.choices || null;
    else if (found.t === 7 && found.item) {
      if (found.item.t === 8) list = found.item.columns || null;
      else if (found.item.t === 9) list = found.item.children || null;
      else if (found.item.t === 10) list = found.item.choices || null;
      else return null;
    } else return null;
    if (!list) return null;
  }

  const targetName = parts[parts.length - 1];
  const index = list.findIndex((f) => f.name === targetName);
  if (index < 0) return null;
  return { list, index, field: list[index] };
}

function resolveFieldSegmentsForOp(
  ref: { blockId?: string; path?: string; fieldName?: string },
  snapshot?: LiveEditorCanvasSnapshot | null
): { fieldPath: string; fieldSegments?: string[]; ambiguousPaths?: string[] } | null {
  const detailed = resolveTargetWidgetDetailed(snapshot, ref);
  if (detailed.ambiguous.length > 1) {
    return {
      fieldPath: "",
      ambiguousPaths: detailed.ambiguous.map((w) => `${w.path} [${w.blockId}]`)
    };
  }
  const resolved = detailed.node;
  if (resolved) {
    const segs = buildPatchSegmentsForWidget(resolved, snapshot);
    const head = sectionIdToPatchHead(resolved.sectionId, snapshot?.sections);
    if (segs.length > 0) {
      return {
        fieldPath: [head, ...segs].join("."),
        fieldSegments: [head, ...segs]
      };
    }
  }
  const fallback = normalizeCanvasFieldPathForPatch(ref, snapshot);
  return fallback ? { fieldPath: fallback } : null;
}

function resolveParentSegmentsForOp(
  parentPath: string,
  snapshot?: LiveEditorCanvasSnapshot | null,
  parentBlockId?: string
): { parentPath: string; parentSegments?: string[] } {
  if (parentBlockId && snapshot) {
    const parentNode = snapshot.widgets.find((w) => w.blockId === parentBlockId);
    if (parentNode) {
      const segs = buildPatchSegmentsForWidget(parentNode, snapshot);
      const head = sectionIdToPatchHead(parentNode.sectionId, snapshot.sections);
      return {
        parentPath: [head, ...segs].join("."),
        parentSegments: [head, ...segs]
      };
    }
  }
  const resolved = resolveTargetWidgetFromSnapshot(snapshot, { path: parentPath });
  if (resolved && ["array", "table", "container", "shengcheng"].includes(resolved.widgetKey)) {
    const segs = buildPatchSegmentsForWidget(resolved, snapshot);
    const head = sectionIdToPatchHead(resolved.sectionId, snapshot?.sections);
    return {
      parentPath: [head, ...segs].join("."),
      parentSegments: [head, ...segs]
    };
  }
  return { parentPath: normalizeCanvasParentPathForPatch(parentPath, snapshot, parentBlockId) };
}

/**
 * Applies a single surgical canvas operation (`add_widget`, `change_widget_type`, `delete_widget`,
 * `duplicate_widget`, or `update_widget_props`) deterministically to a base `TemplateDesignDraftIR`
 * and compiles the resulting platform `JSON解析` envelope (preserving all untouched fields & metadata).
 */
/**
 * Resolves an explicit or relative insertion index (`index`, `position`, `beforeField`, `afterField`)
 * against an ordered list of sibling field names. Returns `undefined` for default append-at-end.
 */
export function resolveInsertionIndex(
  siblingNames: readonly string[],
  anchor: {
    index?: number;
    position?: "start" | "end";
    beforeField?: string;
    afterField?: string;
  }
): number | undefined {
  if (typeof anchor.index === "number" && Number.isFinite(anchor.index)) {
    return Math.max(0, Math.min(siblingNames.length, Math.floor(anchor.index)));
  }
  const before = String(anchor.beforeField || "").trim();
  if (before) {
    const idx = siblingNames.findIndex((n) => n.trim() === before);
    if (idx >= 0) return idx;
  }
  const after = String(anchor.afterField || "").trim();
  if (after) {
    const idx = siblingNames.findIndex((n) => n.trim() === after);
    if (idx >= 0) return idx + 1;
  }
  if (anchor.position === "start") return 0;
  if (anchor.position === "end") return siblingNames.length;
  return undefined;
}

/**
 * Returns true if `field` (or any nested descendant) specifies advanced attributes that
 * have no reliable native control in the editor's right-hand property panel, requiring
 * a local surgical IR patch fallback instead of pure palette drag + panel fill.
 */
export function hasUnsupportedNativeDragProps(field: TemplateDesignFieldIR): boolean {
  if (field.optionGroups && field.optionGroups.length > 0) return true;
  if (field.imageFormats && field.imageFormats.length > 0) return true;
  if (field.fileFormats && field.fileFormats.length > 0) return true;
  if (field.stats && field.stats !== "0") return true;
  if (field.t === 7 && field.item && hasUnsupportedNativeDragProps(field.item)) return true;
  if (field.t === 8 && Array.isArray(field.columns) && field.columns.some(hasUnsupportedNativeDragProps)) return true;
  if (field.t === 9 && Array.isArray(field.children) && field.children.some(hasUnsupportedNativeDragProps)) return true;
  if (field.t === 10 && Array.isArray(field.choices) && field.choices.some(hasUnsupportedNativeDragProps)) return true;
  return false;
}

export function applyCanvasSurgicalPatchToIr(
  baseIr: TemplateDesignDraftIR,
  op: CanvasEditOperation,
  snapshot?: LiveEditorCanvasSnapshot | null,
  options?: { skipReconcile?: boolean }
): {
  ok: boolean;
  nextIr?: TemplateDesignDraftIR;
  backendEnvelope?: Record<string, unknown>;
  errors: string[];
} {
  const reconciled = options?.skipReconcile ? structuredClone(baseIr) : reconcileIrWithLiveCanvas(baseIr, snapshot);
  const patchOps: TemplatePatchOp[] = [];

  if (op.op === "add_widget") {
    const resolvedParent = resolveParentSegmentsForOp(op.parentPath, snapshot, op.parentBlockId);
    let resolvedIdx = op.index;
    if (
      resolvedIdx === undefined &&
      (op.position || op.beforeField || op.afterField) &&
      snapshot
    ) {
      const siblingNames = snapshot.widgets
        .filter((w) => {
          if (op.parentBlockId) return w.parentBlockId === op.parentBlockId;
          const pHead = resolvedParent.parentSegments?.[0] || resolvedParent.parentPath;
          const wHead = sectionIdToPatchHead(w.sectionId, snapshot.sections);
          if ((resolvedParent.parentSegments?.length ?? 1) === 1) {
            return !w.parentBlockId && wHead === pHead;
          }
          const parentSegs = resolvedParent.parentSegments?.slice(1) || [];
          const wParentSegs = buildPatchSegmentsForWidget(w, snapshot).slice(0, -1);
          return wHead === pHead && wParentSegs.join("\u001f") === parentSegs.join("\u001f");
        })
        .map((w) => w.fieldName);
      resolvedIdx = resolveInsertionIndex(siblingNames, op);
    }
    patchOps.push({
      op: "add_field",
      parentPath: resolvedParent.parentPath,
      ...(resolvedParent.parentSegments ? { parentSegments: resolvedParent.parentSegments } : {}),
      field: op.field,
      ...(typeof resolvedIdx === "number" ? { index: resolvedIdx } : {})
    });
  } else if (op.op === "move_widget") {
    const targetRef = resolveFieldSegmentsForOp(op, snapshot);
    if (targetRef?.ambiguousPaths?.length) {
      return {
        ok: false,
        errors: [`存在多个同名字段，请指定完整路径或 blockId：${targetRef.ambiguousPaths.join("、")}`]
      };
    }
    if (!targetRef) {
      return { ok: false, errors: ["无法定位要移动的字段路径。"] };
    }
    const loc = locateFieldInIr(reconciled, targetRef.fieldSegments || targetRef.fieldPath);
    if (!loc) {
      return { ok: false, errors: [`未在草案中找到待移动字段「${targetRef.fieldPath}」。`] };
    }
    const movedCopy = structuredClone(loc.field);
    const resolvedTargetParent = resolveParentSegmentsForOp(
      op.targetParentPath,
      snapshot,
      op.targetParentBlockId
    );
    let moveIndex = op.index;
    if (moveIndex === undefined && (op.position || op.beforeField || op.afterField)) {
      const siblingList = (() => {
        const segs = resolvedTargetParent.parentSegments || [resolvedTargetParent.parentPath];
        const head = segs[0];
        let baseList: TemplateDesignFieldIR[] | null = null;
        if (head === "object") baseList = reconciled.object?.fields || null;
        else if (head === "templatePart") baseList = reconciled.templatePart?.fields || null;
        else {
          const opM = head.match(/^operations\[(\d+)\]$/);
          const resM = head.match(/^results\[(\d+)\]$/);
          if (opM) baseList = reconciled.operations?.[Number(opM[1])]?.fields || null;
          else if (resM) baseList = reconciled.results?.[Number(resM[1])]?.fields || null;
        }
        for (const seg of segs.slice(1)) {
          if (!baseList) break;
          const nextNode = baseList.find((f) => f.name === seg);
          if (!nextNode) {
            baseList = null;
            break;
          }
          if (nextNode.t === 8) baseList = nextNode.columns || null;
          else if (nextNode.t === 9) baseList = nextNode.children || null;
          else if (nextNode.t === 10) baseList = nextNode.choices || null;
          else if (nextNode.t === 7 && nextNode.item) {
            if (nextNode.item.t === 8) baseList = nextNode.item.columns || null;
            else if (nextNode.item.t === 9) baseList = nextNode.item.children || null;
            else if (nextNode.item.t === 10) baseList = nextNode.item.choices || null;
            else baseList = null;
          } else baseList = null;
        }
        return baseList || [];
      })();
      const namesAfterRemove = siblingList
        .filter((f) => f !== loc.field)
        .map((f) => f.name);
      moveIndex = resolveInsertionIndex(namesAfterRemove, op);
    }
    patchOps.push(
      {
        op: "remove_field",
        fieldPath: targetRef.fieldPath,
        ...(targetRef.fieldSegments ? { fieldSegments: targetRef.fieldSegments } : {})
      },
      {
        op: "add_field",
        parentPath: resolvedTargetParent.parentPath,
        ...(resolvedTargetParent.parentSegments ? { parentSegments: resolvedTargetParent.parentSegments } : {}),
        field: movedCopy,
        ...(typeof moveIndex === "number" ? { index: moveIndex } : {})
      }
    );
  } else if (op.op === "duplicate_widget") {
    const targetRef = resolveFieldSegmentsForOp(op, snapshot);
    if (targetRef?.ambiguousPaths?.length) {
      return {
        ok: false,
        errors: [`存在多个同名字段，请指定完整路径或 blockId：${targetRef.ambiguousPaths.join("、")}`]
      };
    }
    if (!targetRef) {
      return { ok: false, errors: ["无法定位要复制的字段路径。"] };
    }
    const loc = locateFieldInIr(reconciled, targetRef.fieldSegments || targetRef.fieldPath);
    if (!loc) {
      return { ok: false, errors: [`未在草案中找到待复制字段「${targetRef.fieldPath}」。`] };
    }
    const cloned = structuredClone(loc.field);
    const props = op.props || {};
    const existingNames = new Set(loc.list.map((f) => f.name));
    let nextName = String(op.newName || props.name || "").trim();
    if (!nextName) {
      let seq = 2;
      nextName = `${cloned.name}_副本`;
      while (existingNames.has(nextName)) {
        nextName = `${cloned.name}_副本${seq++}`;
      }
    }
    cloned.name = nextName;
    if (props.description !== undefined) cloned.description = props.description;
    if (props.required !== undefined) cloned.r = props.required;
    if (props.unit !== undefined) cloned.unit = props.unit;
    if (props.precision !== undefined) cloned.precision = props.precision;
    if (props.rangeMode !== undefined) cloned.rangeMode = props.rangeMode;
    if (props.multi !== undefined) cloned.multi = props.multi;
    if (props.options !== undefined) cloned.options = [...props.options];
    const parentSegments = targetRef.fieldSegments ? targetRef.fieldSegments.slice(0, -1) : undefined;
    const parentPath = parentSegments
      ? parentSegments.join(".")
      : targetRef.fieldPath.split(".").slice(0, -1).join(".");
    patchOps.push({
      op: "add_field",
      parentPath,
      ...(parentSegments ? { parentSegments } : {}),
      field: cloned,
      index: loc.index + 1
    });
  } else if (op.op === "change_widget_type") {
    const targetRef = resolveFieldSegmentsForOp(op, snapshot);
    if (targetRef?.ambiguousPaths?.length) {
      return {
        ok: false,
        errors: [`存在多个同名字段，请指定完整路径或 blockId：${targetRef.ambiguousPaths.join("、")}`]
      };
    }
    if (!targetRef) {
      return { ok: false, errors: ["无法定位要更换类型的字段路径。"] };
    }
    const targetNode = resolveTargetWidgetFromSnapshot(snapshot, op);
    const parentArrayNode =
      targetNode?.parentBlockId && snapshot
        ? snapshot.widgets.find((w) => w.blockId === targetNode.parentBlockId && w.widgetKey === "array") || null
        : null;
    const isArrayItemTarget = Boolean(targetNode && (targetNode.isArrayChild || parentArrayNode));
    const nf = structuredClone(op.newField);

    if (isArrayItemTarget && parentArrayNode) {
      if (nf.t === 7) {
        return { ok: false, errors: ["数组型内部禁止嵌套数组型组件。"] };
      }
      const arrSegs = buildPatchSegmentsForWidget(parentArrayNode, snapshot);
      const arrHead = sectionIdToPatchHead(parentArrayNode.sectionId, snapshot?.sections);
      const arrFullSegs = [arrHead, ...arrSegs];
      const existingArr = locateFieldInIr(reconciled, arrFullSegs)?.field;
      const cleanedItem: TemplateDesignFieldIR = {
        name: nf.name || existingArr?.item?.name || "元素",
        t: nf.t,
        r: nf.r !== undefined ? nf.r : (existingArr?.item?.r ?? false),
        ...(nf.description !== undefined ? { description: nf.description } : {}),
        ...(nf.t === 2 || nf.t === 3 ? { unit: nf.unit, precision: nf.precision } : {}),
        ...(nf.t === 3 ? { rangeMode: nf.rangeMode } : {}),
        ...(nf.t === 4 || nf.t === 5 ? { multi: nf.multi } : {}),
        ...(nf.t === 4 && nf.imageFormats ? { imageFormats: nf.imageFormats } : {}),
        ...(nf.t === 5 && nf.fileFormats ? { fileFormats: nf.fileFormats } : {}),
        ...(nf.t === 6 ? { options: nf.options, optionGroups: nf.optionGroups } : {}),
        ...(nf.t === 8 ? { columns: nf.columns } : {}),
        ...(nf.t === 9 ? { children: nf.children } : {}),
        ...(nf.t === 10 ? { choices: nf.choices } : {})
      };
      patchOps.push({
        op: "update_field",
        fieldPath: arrFullSegs.join("."),
        fieldSegments: arrFullSegs,
        patch: { item: cleanedItem }
      });
    } else {
      const existingField = locateFieldInIr(reconciled, targetRef.fieldSegments || targetRef.fieldPath)?.field;
      // Replace field cleanly via patch while preserving existing r/description when omitted
      const cleanedPatch: Partial<TemplateDesignFieldIR> = {
        name: nf.name,
        t: nf.t,
        r: nf.r !== undefined ? nf.r : (existingField?.r ?? false),
        description: nf.description !== undefined ? nf.description : existingField?.description,
        unit: nf.t === 2 || nf.t === 3 ? nf.unit : undefined,
        precision: nf.t === 2 || nf.t === 3 ? nf.precision : undefined,
        rangeMode: nf.t === 3 ? nf.rangeMode : undefined,
        multi: nf.t === 4 || nf.t === 5 ? nf.multi : undefined,
        imageFormats: nf.t === 4 ? nf.imageFormats : undefined,
        fileFormats: nf.t === 5 ? nf.fileFormats : undefined,
        options: nf.t === 6 ? nf.options : undefined,
        optionGroups: nf.t === 6 ? nf.optionGroups : undefined,
        item: nf.t === 7 ? nf.item : undefined,
        columns: nf.t === 8 ? nf.columns : undefined,
        children: nf.t === 9 ? nf.children : undefined,
        choices: nf.t === 10 ? nf.choices : undefined
      };
      patchOps.push({
        op: "update_field",
        fieldPath: targetRef.fieldPath,
        ...(targetRef.fieldSegments ? { fieldSegments: targetRef.fieldSegments } : {}),
        patch: cleanedPatch
      });
    }
  } else if (op.op === "delete_widget") {
    const targetRef = resolveFieldSegmentsForOp(op, snapshot);
    if (targetRef?.ambiguousPaths?.length) {
      return {
        ok: false,
        errors: [`存在多个同名字段，请指定完整路径或 blockId：${targetRef.ambiguousPaths.join("、")}`]
      };
    }
    if (!targetRef) {
      return { ok: false, errors: ["无法定位要删除的字段路径。"] };
    }
    patchOps.push({
      op: "remove_field",
      fieldPath: targetRef.fieldPath,
      ...(targetRef.fieldSegments ? { fieldSegments: targetRef.fieldSegments } : {})
    });
  } else if (op.op === "update_widget_props") {
    const targetRef = resolveFieldSegmentsForOp(op, snapshot);
    if (targetRef?.ambiguousPaths?.length) {
      return {
        ok: false,
        errors: [`存在多个同名字段，请指定完整路径或 blockId：${targetRef.ambiguousPaths.join("、")}`]
      };
    }
    if (!targetRef) {
      return { ok: false, errors: ["无法定位要修改属性的字段路径。"] };
    }
    const patch: Partial<TemplateDesignFieldIR> = {};
    if (op.props.name !== undefined) patch.name = op.props.name;
    if (op.props.description !== undefined) patch.description = op.props.description;
    if (op.props.required !== undefined) patch.r = op.props.required;
    if (op.props.unit !== undefined) patch.unit = op.props.unit;
    if (op.props.precision !== undefined) patch.precision = op.props.precision;
    if (op.props.rangeMode !== undefined) patch.rangeMode = op.props.rangeMode;
    if (op.props.multi !== undefined) patch.multi = op.props.multi;
    if (op.props.options !== undefined) {
      patch.options = [...op.props.options];
    } else if (op.props.addOptions?.length || op.props.removeOptions?.length) {
      const existing = locateFieldInIr(reconciled, targetRef.fieldSegments || targetRef.fieldPath)?.field;
      const baseOpts = Array.isArray(existing?.options) ? [...existing.options] : [];
      const removeSet = new Set((op.props.removeOptions || []).map((s) => String(s || "").trim()).filter(Boolean));
      const merged = baseOpts.filter((o) => !removeSet.has(o.trim()));
      for (const add of op.props.addOptions || []) {
        const clean = String(add || "").trim();
        if (clean && !merged.includes(clean)) merged.push(clean);
      }
      if (merged.length > 0) patch.options = merged;
    }
    if (op.props.arrayItemType !== undefined && op.props.arrayItemType !== 7) {
      const nextT = op.props.arrayItemType;
      const existingArr = locateFieldInIr(reconciled, targetRef.fieldSegments || targetRef.fieldPath)?.field;
      if (existingArr?.t === 7 && existingArr.item?.t !== nextT) {
        const nextItem: TemplateDesignFieldIR = { name: "元素", t: nextT, r: false };
        if (nextT === 6) nextItem.options = ["选项1"];
        if (nextT === 8) nextItem.columns = [{ name: "列1", t: 1, r: false }];
        if (nextT === 9) nextItem.children = [{ name: "子字段1", t: 1, r: false }];
        if (nextT === 10) nextItem.choices = [{ name: "分支1", t: 1, r: false }];
        patch.item = nextItem;
      }
    }
    patchOps.push({
      op: "update_field",
      fieldPath: targetRef.fieldPath,
      ...(targetRef.fieldSegments ? { fieldSegments: targetRef.fieldSegments } : {}),
      patch
    });
  } else {
    return { ok: false, errors: [`不支持对 ${(op as { op?: string }).op || "unknown"} 执行局部补丁。`] };
  }

  const patched = applyTemplateDesignPatches(reconciled, patchOps);
  if (patched.errors.length > 0) {
    return { ok: false, errors: patched.errors };
  }
  const compiled = compileTemplateDesignIR(patched.next);
  if (!compiled.ok || !compiled.backendEnvelope) {
    return { ok: false, errors: compiled.errors.length > 0 ? compiled.errors : ["补丁编译校验失败。"] };
  }
  const preservedNextIr: TemplateDesignDraftIR = {
    ...compiled.normalizedIr,
    ...(reconciled.templateId ? { templateId: reconciled.templateId } : {}),
    ...(reconciled.directoryId ? { directoryId: reconciled.directoryId } : {}),
    ...(reconciled.directoryName ? { directoryName: reconciled.directoryName } : {}),
    ...(reconciled.templateDescription ? { templateDescription: reconciled.templateDescription } : {}),
    visibility: reconciled.visibility,
    isConsent: reconciled.isConsent
  };
  return {
    ok: true,
    nextIr: preservedNextIr,
    backendEnvelope: compiled.backendEnvelope,
    errors: []
  };
}

export function describeCanvasOperation(op: CanvasEditOperation, snapshot?: LiveEditorCanvasSnapshot | null): string {
  if (op.op === "delete_widget") {
    const target = resolveTargetWidgetFromSnapshot(snapshot, op);
    return `删除「${target?.path || op.path || op.fieldName || op.blockId || "目标组件"}」`;
  }
  if (op.op === "duplicate_widget") {
    const target = resolveTargetWidgetFromSnapshot(snapshot, op);
    const base = target?.path || op.path || op.fieldName || op.blockId || "目标组件";
    return op.newName ? `复制「${base}」并命名为「${op.newName}」` : `复制「${base}」`;
  }
  if (op.op === "update_widget_props") {
    const target = resolveTargetWidgetFromSnapshot(snapshot, op);
    const changes: string[] = [];
    if (op.props.name) changes.push(`改名=${op.props.name}`);
    if (typeof op.props.required === "boolean") changes.push(op.props.required ? "设为必填" : "设为选填");
    if (op.props.unit !== undefined) changes.push(`单位=${op.props.unit || "空"}`);
    if (op.props.precision !== undefined) changes.push(`精度=${op.props.precision ?? "空"}`);
    if (op.props.description !== undefined) changes.push("更新描述");
    if (op.props.options) changes.push(`替换${op.props.options.length}个选项`);
    if (op.props.addOptions?.length) changes.push(`新增${op.props.addOptions.length}个选项`);
    if (op.props.removeOptions?.length) changes.push(`移除${op.props.removeOptions.length}个选项`);
    if (typeof op.props.multi === "boolean") changes.push(op.props.multi ? "允许多选" : "关闭多选");
    if (op.props.arrayItemType !== undefined) {
      changes.push(`选择器=${TEMPLATE_WIDGET_LABELS[op.props.arrayItemType] || `类型${op.props.arrayItemType}`}`);
    }
    return `修改「${target?.path || op.path || op.fieldName || op.blockId || "组件"}」${changes.length ? `（${changes.join("、")}）` : ""}`;
  }
  if (op.op === "add_widget") {
    const typeLabel = TEMPLATE_WIDGET_LABELS[op.field.t] || `类型${op.field.t}`;
    const posText = op.beforeField
      ? `（「${op.beforeField}」之前）`
      : op.afterField
        ? `（「${op.afterField}」之后）`
        : op.position === "start"
          ? "（开头）"
          : typeof op.index === "number"
            ? `（第 ${op.index + 1} 位）`
            : "";
    return `在「${op.parentPath}」${posText}拖入${typeLabel}「${op.field.name}」`;
  }
  if (op.op === "move_widget") {
    const target = resolveTargetWidgetFromSnapshot(snapshot, op);
    const posText = op.beforeField
      ? `（「${op.beforeField}」之前）`
      : op.afterField
        ? `（「${op.afterField}」之后）`
        : op.position === "start"
          ? "（开头）"
          : typeof op.index === "number"
            ? `（第 ${op.index + 1} 位）`
            : "";
    return `将「${target?.path || op.path || op.fieldName || op.blockId || "组件"}」拖拽移至「${op.targetParentPath}」${posText}`;
  }
  const target = resolveTargetWidgetFromSnapshot(snapshot, op);
  const newLabel = TEMPLATE_WIDGET_LABELS[op.newField.t] || `类型${op.newField.t}`;
  return `将「${target?.path || op.path || op.fieldName || op.blockId || "组件"}」更换为${newLabel}「${op.newField.name}」`;
}
