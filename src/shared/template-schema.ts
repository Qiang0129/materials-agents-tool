/**
 * Full parser, apiType 1..10 deterministic validator, tabular mapper, and
 * flat `dataTempJson` <-> sectioned `{ object, operations, results }` converter
 * for platform `templateJson` structures.
 */

import type { ValidationIssue } from "./constants.js";
import { parseLosslessJson } from "./lossless-json.js";

export type TemplateSectionName = "object" | "operations" | "results";

export interface TemplateFieldSummary {
  section: TemplateSectionName;
  path: string;
  name: string;
  apiType: number;
  typeLabel: string;
  required: boolean;
  unit?: string;
  options?: string[];
  columns?: string[];
}

export interface ParsedTemplateSummary {
  templateId: string | null;
  templateName: string | null;
  sections: {
    object: string[];
    operations: string[];
    results: string[];
  };
  requiredFields: string[];
  fields: TemplateFieldSummary[];
  allFieldNames: string[];
  compactText: string;
}

export interface SchemaValidationIssue {
  code: string;
  severity: "blocking" | "warning" | "info";
  path: string;
  apiType?: number;
  message: string;
  recordIndex?: number;
}

export interface TemplateValidationReport {
  valid: boolean;
  blockingCount: number;
  warningCount: number;
  checkedRecords: number;
  issues: SchemaValidationIssue[];
  missingAttachments: string[];
  referencedAttachments: string[];
}

export interface ValidateTemplateOptions {
  /** Known attachment file paths (e.g. inside ZIP) for apiType 4 / 5 verification */
  availableAttachments?: Iterable<string>;
  /** 0-based record index prefix for multi-record validation */
  recordIndex?: number;
  /** Maximum reported issues before truncating (default 80) */
  maxIssues?: number;
}

export interface BatchEnvelopeBuildResult {
  envelope: Record<string, unknown>;
  jsonText: string;
  suggestedFileName: string;
}

export interface MappedTabularResult {
  records: Array<{ content: Record<string, unknown>; flat: Record<string, unknown> }>;
  appliedMapping: Record<string, string>;
  unmappedHeaders: string[];
  warnings: string[];
}

export const API_TYPE_LABELS: Record<number, string> = {
  1: "字符串",
  2: "数值",
  3: "范围/候选",
  4: "图片",
  5: "文件/图片",
  6: "选项",
  7: "数组",
  8: "表格",
  9: "容器",
  10: "生成器(多选一)"
};

const IMAGE_EXT_RE = /\.(?:png|jpe?g|gif|bmp|webp|tiff?|dcm|heic|svg)$/i;
const FILE_EXT_RE = /\.[a-z0-9]{1,8}$/i;
const RANGE_TEXT_RE =
  /^\s*(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)\s*(?:~|～|—|–|to|至|,|(?<=[\d.])\s*-\s*(?=-?\d))\s*(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)\s*$/i;
const ERROR_TEXT_RE =
  /^\s*(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)\s*(?:±|\+\/-|\+-)\s*(\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)\s*$/;

function extractAllowedSelectOptions(misc: Record<string, unknown>): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (raw: unknown) => {
    const s = String(raw ?? "").trim();
    if (s && !seen.has(s)) {
      seen.add(s);
      out.push(s);
    }
  };
  if (Array.isArray(misc.opt)) {
    for (const item of misc.opt) add(item);
  }
  if (Array.isArray(misc.grp)) {
    for (const g of misc.grp) {
      if (isPlainObject(g) && Array.isArray(g.items)) {
        for (const item of g.items) add(item);
      }
    }
  }
  return out;
}

function isEmptyRangeObject(v: unknown): boolean {
  if (!isPlainObject(v)) return false;
  const keys = Object.keys(v);
  if (keys.length === 0) return true;
  const rangeKeys = new Set(["lb", "ub", "min", "max", "low", "high", "start", "end", "val", "err", "unit"]);
  if (!keys.every((k) => rangeKeys.has(k))) return false;
  const hasAnyNumericField = ["lb", "ub", "min", "max", "low", "high", "start", "end", "val", "err"].some((k) => {
    const val = v[k];
    return val !== null && val !== undefined && val !== "";
  });
  return !hasAnyNumericField;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v && typeof v === "object" && !Array.isArray(v));
}

function isEmptyValue(v: unknown): boolean {
  if (v === null || v === undefined) return true;
  if (typeof v === "string") return v.trim() === "";
  if (Array.isArray(v)) return v.length === 0;
  if (isPlainObject(v)) return Object.keys(v).length === 0;
  return false;
}

export function normalizeTemplateRoot(templateJson: unknown): Record<string, unknown> | null {
  if (typeof templateJson === "string") {
    const trimmed = templateJson.trim();
    if (!trimmed) return null;
    try {
      const parsed = parseLosslessJson<unknown>(trimmed);
      return isPlainObject(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }
  return isPlainObject(templateJson) ? templateJson : null;
}

function normalizeBlockContainers(sectionNode: unknown): Record<string, unknown>[] {
  if (!sectionNode) return [];
  if (Array.isArray(sectionNode)) {
    return sectionNode
      .map((item) => (isPlainObject(item) ? item.blocks : null))
      .filter((b): b is Record<string, unknown> => isPlainObject(b));
  }
  if (isPlainObject(sectionNode)) {
    const blocks = sectionNode.blocks;
    if (isPlainObject(blocks)) {
      return [blocks];
    }
    return [sectionNode];
  }
  return [];
}

function orderedBlockKeys(blocks: Record<string, unknown>): string[] {
  if (Array.isArray(blocks._ord)) {
    return (blocks._ord as unknown[]).filter(
      (k): k is string => typeof k === "string" && k.length > 0 && !k.startsWith("_")
    );
  }
  return Object.keys(blocks).filter((k) => !k.startsWith("_"));
}

interface TopBlockDescriptor {
  section: TemplateSectionName;
  containerIndex: number;
  sectionIsArray: boolean;
  name: string;
  def: Record<string, unknown>;
}

function listTopLevelBlocks(root: Record<string, unknown>): TopBlockDescriptor[] {
  const out: TopBlockDescriptor[] = [];
  for (const section of ["object", "operations", "results"] as const) {
    const rawSec = root[section];
    const sectionIsArray = Array.isArray(rawSec);
    const containers = normalizeBlockContainers(rawSec);
    containers.forEach((blocks, containerIndex) => {
      for (const name of orderedBlockKeys(blocks)) {
        const def = blocks[name];
        if (isPlainObject(def)) {
          out.push({ section, containerIndex, sectionIsArray, name, def });
        }
      }
    });
  }
  return out;
}

function walkBlockDef(
  section: TemplateSectionName,
  name: string,
  def: Record<string, unknown>,
  prefix: string,
  out: TemplateFieldSummary[],
  requiredOut: string[],
  depth = 0
): void {
  if (depth > 8 || out.length >= 600) return;
  const apiType = Number(def.t ?? 0);
  const required = Boolean(def.r);
  const path = prefix ? (name === "[]" ? `${prefix}[]` : `${prefix}.${name}`) : name;
  const misc = isPlainObject(def.misc) ? def.misc : {};
  const unit = typeof misc.unit === "string" && misc.unit.trim() ? misc.unit.trim() : undefined;

  let options: string[] | undefined;
  const combinedSelectOpts = extractAllowedSelectOptions(misc);
  if (combinedSelectOpts.length > 0) {
    options = combinedSelectOpts.slice(0, 60);
  } else if (Array.isArray(misc._opt)) {
    options = misc._opt.map(String).slice(0, 30);
  }

  let columns: string[] | undefined;
  if (Array.isArray(misc._head)) {
    columns = misc._head.map(String).slice(0, 40);
  }

  if (required) requiredOut.push(path);
  out.push({
    section,
    path,
    name,
    apiType,
    typeLabel: API_TYPE_LABELS[apiType] || `类型(${apiType})`,
    required,
    unit,
    options,
    columns
  });

  if (apiType === 8 && Array.isArray(misc._head)) {
    for (const col of misc._head) {
      if (typeof col === "string" && isPlainObject(misc[col])) {
        const colDef = misc[col] as Record<string, unknown>;
        if (colDef.r) requiredOut.push(`${path}[].${col}`);
        if (out.length < 220 && colDef.t != null) {
          const cType = Number(colDef.t);
          const cMisc = isPlainObject(colDef.misc) ? colDef.misc : {};
          out.push({
            section,
            path: `${path}[].${col}`,
            name: col,
            apiType: cType,
            typeLabel: API_TYPE_LABELS[cType] || `类型(${cType})`,
            required: Boolean(colDef.r),
            unit: typeof cMisc.unit === "string" && cMisc.unit.trim() ? cMisc.unit.trim() : undefined,
            options: (() => {
              const colOpts = extractAllowedSelectOptions(cMisc);
              return colOpts.length > 0 ? colOpts.slice(0, 40) : undefined;
            })()
          });
        }
      }
    }
  } else if (apiType === 9 && Array.isArray(misc._ord)) {
    for (const childKey of misc._ord) {
      if (typeof childKey === "string" && isPlainObject(misc[childKey])) {
        walkBlockDef(section, childKey, misc[childKey] as Record<string, unknown>, path, out, requiredOut, depth + 1);
      }
    }
  } else if (apiType === 7 && misc.t != null) {
    walkBlockDef(section, "[]", misc, path, out, requiredOut, depth + 1);
  } else if (apiType === 10 && Array.isArray(misc._opt)) {
    for (const optKey of misc._opt) {
      if (typeof optKey === "string" && isPlainObject(misc[optKey])) {
        walkBlockDef(section, optKey, misc[optKey] as Record<string, unknown>, path, out, requiredOut, depth + 1);
      }
    }
  }
}

export function parseTemplateJsonSummary(
  templateJson: unknown,
  meta?: { templateId?: string | null; templateName?: string | null }
): ParsedTemplateSummary {
  const root = normalizeTemplateRoot(templateJson);
  const sections: ParsedTemplateSummary["sections"] = {
    object: [],
    operations: [],
    results: []
  };
  const fields: TemplateFieldSummary[] = [];
  const requiredFields: string[] = [];

  if (root) {
    for (const sec of ["object", "operations", "results"] as const) {
      const containers = normalizeBlockContainers(root[sec]);
      for (const blocks of containers) {
        for (const key of orderedBlockKeys(blocks)) {
          sections[sec].push(key);
          const def = blocks[key];
          if (isPlainObject(def)) {
            walkBlockDef(sec, key, def, "", fields, requiredFields, 0);
          }
        }
      }
    }
  }

  const allFieldNames = [
    ...new Set([
      ...sections.object,
      ...sections.operations,
      ...sections.results,
      ...fields.map((f) => f.name).filter((n) => n !== "[]"),
      ...fields.flatMap((f) => f.columns || [])
    ])
  ];

  const lines: string[] = [];
  if (meta?.templateName || meta?.templateId) {
    lines.push(`模板：${meta?.templateName || "未命名"} (ID: ${meta?.templateId || "未知"})`);
  }
  lines.push(`对象区域：${sections.object.join("、") || "无"}`);
  lines.push(`操作区域：${sections.operations.join("、") || "无"}`);
  lines.push(`结果区域：${sections.results.join("、") || "无"}`);
  if (requiredFields.length > 0) {
    lines.push(`必填项：${[...new Set(requiredFields)].slice(0, 24).join("、")}`);
  }

  return {
    templateId: meta?.templateId ?? null,
    templateName: meta?.templateName ?? null,
    sections,
    requiredFields: [...new Set(requiredFields)],
    fields,
    allFieldNames,
    compactText: lines.join("\n")
  };
}

/**
 * Produces a concise apiType 1..10 field guide suitable for LLM context (no patient PII).
 */
export function buildCompactSchemaForLlm(summary: ParsedTemplateSummary, maxFields = 90): string {
  const lines: string[] = [summary.compactText, "", "字段定义（path | apiType | 必填 | 约束）："];
  for (const f of summary.fields.slice(0, maxFields)) {
    if (f.name === "[]") continue;
    const hints: string[] = [];
    if (f.unit) hints.push(`单位=${f.unit}`);
    if (f.options?.length) hints.push(`选项=[${f.options.slice(0, 12).join("|")}]`);
    if (f.columns?.length) hints.push(`列=[${f.columns.slice(0, 15).join(",")}]`);
    lines.push(
      `- [${f.section}] ${f.path} | t=${f.apiType}(${f.typeLabel}) | ${f.required ? "必填" : "选填"}${hints.length ? ` | ${hints.join("；")}` : ""}`
    );
  }
  if (summary.fields.length > maxFields) {
    lines.push(`…（共 ${summary.fields.length} 项，已截断显示前 ${maxFields} 项）`);
  }
  return lines.join("\n");
}

function extractAttachmentPathsFromValue(val: unknown): string[] {
  const out: string[] = [];
  const visit = (item: unknown) => {
    if (typeof item === "string") {
      const s = item.trim();
      if (s) out.push(s);
      return;
    }
    if (Array.isArray(item)) {
      for (const el of item) visit(el);
      return;
    }
    if (isPlainObject(item)) {
      const candidate = item.fileName ?? item.url ?? item.path ?? item.name ?? item.src;
      if (typeof candidate === "string" && candidate.trim()) {
        out.push(candidate.trim());
      }
    }
  };
  visit(val);
  return out;
}

function parseNumericCandidate(val: unknown): number | null {
  if (typeof val === "number") return Number.isFinite(val) ? val : null;
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (!trimmed) return null;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : null;
  }
  if (isPlainObject(val)) {
    return parseNumericCandidate(val.value ?? val.val ?? val.num);
  }
  return null;
}

function validateValueNode(
  value: unknown,
  def: Record<string, unknown>,
  path: string,
  ctx: {
    issues: SchemaValidationIssue[];
    maxIssues: number;
    recordIndex?: number;
    availableSet: Set<string> | null;
    availableBasenames: Set<string> | null;
    referencedAttachments: Set<string>;
    missingAttachments: Set<string>;
  },
  depth = 0
): void {
  if (depth > 8 || ctx.issues.length >= ctx.maxIssues) return;
  const apiType = Number(def.t ?? 0);
  const required = Boolean(def.r);
  const misc = isPlainObject(def.misc) ? def.misc : {};

  const push = (
    severity: SchemaValidationIssue["severity"],
    code: string,
    message: string
  ) => {
    if (ctx.issues.length >= ctx.maxIssues) return;
    ctx.issues.push({
      code,
      severity,
      path,
      apiType,
      message,
      recordIndex: ctx.recordIndex
    });
  };

  if (isEmptyValue(value)) {
    if (required) {
      push("blocking", "REQUIRED_FIELD_MISSING", `必填字段「${path}」（${API_TYPE_LABELS[apiType] || `t=${apiType}`}）为空。`);
    }
    return;
  }

  switch (apiType) {
    case 1: {
      // 字符串
      if (typeof value !== "string") {
        if (typeof value === "number" || typeof value === "boolean") {
          push("warning", "STRING_COERCIBLE", `字段「${path}」预期为字符串，当前为 ${typeof value}，导出时建议转为文本。`);
        } else {
          push("blocking", "INVALID_STRING", `字段「${path}」预期为字符串，不能为对象或数组。`);
        }
      }
      break;
    }

    case 2: {
      // 数值（可带单位 misc.unit）
      const num = parseNumericCandidate(value);
      if (num === null) {
        push("blocking", "INVALID_NUMBER", `字段「${path}」预期为合法数值${typeof misc.unit === "string" && misc.unit ? `（单位：${misc.unit}）` : ""}，当前值无法解析为数字。`);
      } else if (typeof value === "string" && Number.isNaN(Number(value.trim()))) {
        push("blocking", "INVALID_NUMBER", `字段「${path}」包含非法数值文本 "${value.slice(0, 32)}"。`);
      } else if (isPlainObject(value) && typeof misc.unit === "string" && misc.unit.trim()) {
        const providedUnit = typeof value.unit === "string" ? value.unit.trim() : "";
        if (providedUnit && providedUnit !== misc.unit.trim()) {
          push("warning", "UNIT_MISMATCH", `字段「${path}」单位为 "${providedUnit}"，模板定义为 "${misc.unit.trim()}"。`);
        }
      }
      break;
    }

    case 3: {
      // 范围 / 误差 / 候选数值
      if (typeof value === "number") {
        if (!Number.isFinite(value)) {
          push("blocking", "INVALID_RANGE", `字段「${path}」数值非法。`);
        }
        return;
      }
      if (typeof value === "string") {
        const s = value.trim();
        if (Number.isFinite(Number(s))) return;
        const em = ERROR_TEXT_RE.exec(s);
        if (em) {
          const val = Number(em[1]);
          const err = Number(em[2]);
          if (!Number.isFinite(val) || !Number.isFinite(err) || err < 0) {
            push("blocking", "INVALID_RANGE", `字段「${path}」误差值格式非法。`);
          }
          return;
        }
        const m = RANGE_TEXT_RE.exec(s);
        if (m) {
          const lb = Number(m[1]);
          const ub = Number(m[2]);
          if (lb > ub) {
            push("blocking", "RANGE_INVERTED", `字段「${path}」范围下界 (${lb}) 大于上界 (${ub})。`);
          }
          return;
        }
        if (extractAllowedSelectOptions(misc).includes(s)) return;
        push("warning", "RANGE_FORMAT_HINT", `字段「${path}」为范围型（t=3），建议使用 { lb, ub }、"下界~上界" 或 "中心值±误差" 格式。`);
        return;
      }
      if (Array.isArray(value)) {
        if (value.length !== 2) {
          push("blocking", "INVALID_RANGE", `字段「${path}」范围数组需包含 2 个边界值 [lb, ub]。`);
          return;
        }
        const lb = parseNumericCandidate(value[0]);
        const ub = parseNumericCandidate(value[1]);
        if (lb === null || ub === null) {
          push("blocking", "INVALID_RANGE", `字段「${path}」范围数组边界必须为数值。`);
        } else if (lb > ub) {
          push("blocking", "RANGE_INVERTED", `字段「${path}」范围下界 (${lb}) 大于上界 (${ub})。`);
        }
        return;
      }
      if (isPlainObject(value)) {
        if (isEmptyRangeObject(value)) {
          if (required) {
            push("blocking", "MISSING_REQUIRED", `必填范围字段「${path}」不能为空。`);
          }
          return;
        }
        const rawLb = value.lb ?? value.min ?? value.low ?? value.start;
        const rawUb = value.ub ?? value.max ?? value.high ?? value.end;
        const hasErrShape = value.val !== undefined || value.err !== undefined;
        if (hasErrShape) {
          const valNum = value.val != null && value.val !== "" ? parseNumericCandidate(value.val) : null;
          const errNum = value.err != null && value.err !== "" ? parseNumericCandidate(value.err) : null;
          if (valNum === null) {
            push("blocking", "INVALID_RANGE", `字段「${path}」误差中心值 val 不是合法数值。`);
          }
          if (value.err != null && value.err !== "" && (errNum === null || errNum < 0)) {
            push("blocking", "INVALID_RANGE", `字段「${path}」误差值 err 必须为非负数值。`);
          }
          return;
        }
        const lb = rawLb != null && rawLb !== "" ? parseNumericCandidate(rawLb) : null;
        const ub = rawUb != null && rawUb !== "" ? parseNumericCandidate(rawUb) : null;
        if (rawLb != null && rawLb !== "" && lb === null) {
          push("blocking", "INVALID_RANGE", `字段「${path}」下界 lb 不是合法数值。`);
        }
        if (rawUb != null && rawUb !== "" && ub === null) {
          push("blocking", "INVALID_RANGE", `字段「${path}」上界 ub 不是合法数值。`);
        }
        if (lb === null && ub === null) {
          push("blocking", "INVALID_RANGE", `字段「${path}」范围对象缺少有效的 lb/ub（或 min/max）数值。`);
        } else if (lb !== null && ub !== null && lb > ub) {
          push("blocking", "RANGE_INVERTED", `字段「${path}」范围下界 (${lb}) 大于上界 (${ub})。`);
        }
        return;
      }
      push("blocking", "INVALID_RANGE", `字段「${path}」不符合范围型（t=3）格式。`);
      break;
    }

    case 4:
    case 5: {
      // 图片 (4) / 文件与图片 (5)
      const paths = extractAttachmentPathsFromValue(value);
      if (paths.length === 0) {
        push("blocking", "INVALID_ATTACHMENT", `字段「${path}」应为相对路径字符串、路径数组或含 fileName/url 的对象。`);
        return;
      }
      for (const ref of paths) {
        if (ref.includes("\\")) {
          push("warning", "BACKSLASH_PATH", `附件路径「${ref}」使用了反斜杠 "\\" ，平台要求统一使用 "/" 相对路径。`);
        }
        if (/^[a-zA-Z]:/.test(ref) || ref.startsWith("/")) {
          const isRemoteUrl = /^https?:\/\//i.test(ref);
          const isServerPath = ref.startsWith("/profile/") || ref.startsWith("/dynamics/");
          if (!isRemoteUrl && !isServerPath) {
            push("warning", "ABSOLUTE_ATTACHMENT_PATH", `附件路径「${ref}」疑似本地绝对路径，打包上传需使用相对路径。`);
          }
        }
        const normalized = ref.replace(/\\/g, "/").replace(/^\.\//, "");
        if (!/^https?:\/\//i.test(normalized) && !FILE_EXT_RE.test(normalized)) {
          push("warning", "ATTACHMENT_NO_EXT", `附件路径「${ref}」缺少文件扩展名，平台要求相对路径必须带扩展名。`);
        }
        if (apiType === 4 && FILE_EXT_RE.test(normalized) && !IMAGE_EXT_RE.test(normalized)) {
          push("warning", "NON_IMAGE_EXTENSION", `图片字段「${path}」引用了非典型图片后缀：${ref}`);
        }
        if (!/^https?:\/\//i.test(normalized) && !normalized.startsWith("/profile/")) {
          ctx.referencedAttachments.add(normalized);
          if (ctx.availableSet && ctx.availableBasenames) {
            const base = normalized.split("/").pop() || normalized;
            if (!ctx.availableSet.has(normalized) && !ctx.availableBasenames.has(base)) {
              ctx.missingAttachments.add(normalized);
              push("warning", "MISSING_ATTACHMENT", `字段「${path}」引用的附件「${normalized}」未在待上传文件列表中找到。`);
            }
          }
        }
      }
      break;
    }

    case 6: {
      // 选项（单选 / 候选集合，同时兼容 misc.opt 平铺项与 misc.grp 分组项）
      const allowed = extractAllowedSelectOptions(misc);
      const checkOpt = (item: unknown) => {
        if (typeof item !== "string" && typeof item !== "number") {
          push("blocking", "INVALID_OPTION", `选项字段「${path}」的值必须为字符串或枚举值。`);
          return;
        }
        const text = String(item).trim();
        if (allowed.length > 0 && !allowed.includes(text)) {
          push(
            "blocking",
            "OPTION_NOT_IN_ENUM",
            `字段「${path}」的值 "${text}" 不在模板允许选项 [${allowed.slice(0, 12).join(" / ")}] 中。`
          );
        }
      };
      if (Array.isArray(value)) {
        for (const el of value) checkOpt(el);
      } else {
        checkOpt(value);
      }
      break;
    }

    case 7: {
      // 数组
      if (!Array.isArray(value)) {
        push("blocking", "INVALID_ARRAY", `字段「${path}」预期为数组（t=7）。`);
        return;
      }
      if (misc.t != null) {
        value.forEach((el, idx) => {
          validateValueNode(el, misc, `${path}[${idx}]`, ctx, depth + 1);
        });
      }
      break;
    }

    case 8: {
      // 表格
      if (!Array.isArray(value)) {
        push("blocking", "INVALID_TABLE", `表格字段「${path}」预期为行对象数组（t=8）。`);
        return;
      }
      const head = Array.isArray(misc._head) ? misc._head.filter((h): h is string => typeof h === "string") : [];
      const headSet = new Set(head);
      value.forEach((row, rIdx) => {
        if (!isPlainObject(row)) {
          push("blocking", "INVALID_TABLE_ROW", `表格「${path}[${rIdx}]」不是合法的对象行。`);
          return;
        }
        for (const col of head) {
          const colDef = isPlainObject(misc[col]) ? (misc[col] as Record<string, unknown>) : null;
          if (colDef) {
            validateValueNode(row[col], colDef, `${path}[${rIdx}].${col}`, ctx, depth + 1);
          }
        }
        if (headSet.size > 0) {
          for (const key of Object.keys(row)) {
            if (key.startsWith("_") || key === "id") continue;
            if (!headSet.has(key)) {
              push("warning", "UNKNOWN_TABLE_COLUMN", `表格「${path}[${rIdx}]」包含模板未声明的列「${key}」。`);
            }
          }
        }
      });
      break;
    }

    case 9: {
      // 容器
      if (!isPlainObject(value)) {
        push("blocking", "INVALID_CONTAINER", `容器字段「${path}」预期为对象（t=9）。`);
        return;
      }
      const ord = Array.isArray(misc._ord)
        ? misc._ord.filter((k): k is string => typeof k === "string")
        : Object.keys(misc).filter((k) => !k.startsWith("_") && isPlainObject(misc[k]));
      const ordSet = new Set(ord);
      for (const childKey of ord) {
        const childDef = isPlainObject(misc[childKey]) ? (misc[childKey] as Record<string, unknown>) : null;
        if (childDef) {
          validateValueNode(value[childKey], childDef, `${path}.${childKey}`, ctx, depth + 1);
        }
      }
      if (ordSet.size > 0) {
        for (const key of Object.keys(value)) {
          if (key.startsWith("_") || key === "id") continue;
          if (!ordSet.has(key)) {
            push("warning", "UNKNOWN_CONTAINER_FIELD", `容器「${path}」包含模板未声明的子字段「${key}」。`);
          }
        }
      }
      break;
    }

    case 10: {
      // 生成器（多选一联合体）
      if (!isPlainObject(value)) {
        push("blocking", "INVALID_GENERATOR", `生成器字段「${path}」预期为对象（t=10，包含所选分支键名）。`);
        return;
      }
      const opts = Array.isArray(misc._opt)
        ? misc._opt.filter((k): k is string => typeof k === "string")
        : Object.keys(misc).filter((k) => !k.startsWith("_") && isPlainObject(misc[k]));
      const activeKeys = Object.keys(value).filter((k) => !k.startsWith("_") && k !== "id" && !isEmptyValue(value[k]));
      if (activeKeys.length === 0) {
        if (required) {
          push("blocking", "REQUIRED_FIELD_MISSING", `必填生成器「${path}」未选择任何有效分支（可选：${opts.join(" / ")}）。`);
        }
        return;
      }
      if (activeKeys.length > 1) {
        push("warning", "GENERATOR_MULTIPLE_BRANCHES", `生成器「${path}」为多选一联合体，但同时填写了 ${activeKeys.length} 个分支（${activeKeys.join("、")}）。`);
      }
      for (const chosen of activeKeys) {
        if (opts.length > 0 && !opts.includes(chosen)) {
          push("blocking", "INVALID_GENERATOR_BRANCH", `生成器「${path}」的分支 "${chosen}" 不在允许列表 [${opts.join(" / ")}] 中。`);
          continue;
        }
        const branchDef = isPlainObject(misc[chosen]) ? (misc[chosen] as Record<string, unknown>) : null;
        if (branchDef) {
          validateValueNode(value[chosen], branchDef, `${path}.${chosen}`, ctx, depth + 1);
        }
      }
      break;
    }

    default:
      break;
  }
}

/**
 * Converts a sectioned batch record `content` (`{ object, operations, results }`)
 * into the platform's verified flat top-level block `dataTempJson` structure
 * accepted by `POST /dynamics/dataTempStorage`.
 */
export function contentToFlatDataTempJson(
  content: Record<string, unknown>,
  templateJson?: unknown
): Record<string, unknown> {
  const flat: Record<string, unknown> = {};
  const hasSections =
    isPlainObject(content.object) ||
    content.operations !== undefined ||
    content.results !== undefined;

  if (!hasSections) {
    for (const [k, v] of Object.entries(content)) {
      if (k !== "id" && !k.startsWith("_")) {
        flat[k] = v;
      }
    }
    return flat;
  }

  const copyBlocks = (node: unknown) => {
    if (Array.isArray(node)) {
      for (const item of node) copyBlocks(item);
      return;
    }
    if (!isPlainObject(node)) return;
    for (const [k, v] of Object.entries(node)) {
      if (k === "id" || k.startsWith("_")) continue;
      if (flat[k] === undefined || isEmptyValue(flat[k])) {
        flat[k] = v;
      }
    }
  };

  copyBlocks(content.object);
  copyBlocks(content.operations);
  copyBlocks(content.results);

  // Order keys deterministically according to templateJson when provided
  const root = normalizeTemplateRoot(templateJson);
  if (!root) return flat;
  const ordered: Record<string, unknown> = {};
  for (const desc of listTopLevelBlocks(root)) {
    if (Object.prototype.hasOwnProperty.call(flat, desc.name)) {
      ordered[desc.name] = flat[desc.name];
    }
  }
  for (const [k, v] of Object.entries(flat)) {
    if (!Object.prototype.hasOwnProperty.call(ordered, k)) {
      ordered[k] = v;
    }
  }
  return ordered;
}

/**
 * Wraps a flat top-level block map (`dataTempJson`) back into the official
 * `{ object, operations, results }` batch `content` format matching `templateJson`.
 */
export function flatBlocksToBatchContent(
  flatBlocks: Record<string, unknown>,
  templateJson: unknown
): Record<string, unknown> {
  const root = normalizeTemplateRoot(templateJson);
  if (!root) {
    return { object: { ...flatBlocks }, operations: [], results: [] };
  }

  // If already sectioned, normalize through flat first
  const flat = contentToFlatDataTempJson(flatBlocks);
  const descriptors = listTopLevelBlocks(root);

  const objectOut: Record<string, unknown> = {};
  const opsGroups: Array<Record<string, unknown>> = [];
  const resGroups: Array<Record<string, unknown>> = [];
  const placed = new Set<string>();

  for (const desc of descriptors) {
    if (!Object.prototype.hasOwnProperty.call(flat, desc.name)) continue;
    placed.add(desc.name);
    const val = flat[desc.name];
    if (desc.section === "object") {
      objectOut[desc.name] = val;
    } else if (desc.section === "operations") {
      while (opsGroups.length <= desc.containerIndex) opsGroups.push({});
      opsGroups[desc.containerIndex][desc.name] = val;
    } else {
      while (resGroups.length <= desc.containerIndex) resGroups.push({});
      resGroups[desc.containerIndex][desc.name] = val;
    }
  }

  // Keep any extra keys in object so user values are never silently dropped
  for (const [k, v] of Object.entries(flat)) {
    if (!placed.has(k) && !k.startsWith("_") && k !== "id") {
      objectOut[k] = v;
    }
  }

  const opsIsArray = Array.isArray(root.operations);
  const resIsArray = Array.isArray(root.results);
  const out: Record<string, unknown> = {};
  if (root.object !== undefined || Object.keys(objectOut).length > 0) {
    out.object = objectOut;
  }
  if (root.operations !== undefined || opsGroups.length > 0) {
    out.operations = opsIsArray ? (opsGroups.length > 0 ? opsGroups : [{}]) : (opsGroups[0] || {});
  }
  if (root.results !== undefined || resGroups.length > 0) {
    out.results = resIsArray ? (resGroups.length > 0 ? resGroups : [{}]) : (resGroups[0] || {});
  }
  return out;
}

/**
 * Validates one record (either flat `dataTempJson` or sectioned `{ object, operations, results }`)
 * deterministically against every `apiType 1..10` rule in `templateJson`.
 */
export function validateRecordAgainstTemplate(
  record: Record<string, unknown>,
  templateJson: unknown,
  options: ValidateTemplateOptions = {}
): TemplateValidationReport {
  const root = normalizeTemplateRoot(templateJson);
  const issues: SchemaValidationIssue[] = [];
  const maxIssues = options.maxIssues ?? 80;
  const referencedAttachments = new Set<string>();
  const missingAttachments = new Set<string>();

  let availableSet: Set<string> | null = null;
  let availableBasenames: Set<string> | null = null;
  if (options.availableAttachments) {
    availableSet = new Set<string>();
    availableBasenames = new Set<string>();
    for (const raw of options.availableAttachments) {
      const clean = String(raw || "").replace(/\\/g, "/").replace(/^\.\//, "");
      if (!clean) continue;
      availableSet.add(clean);
      availableBasenames.add(clean.split("/").pop() || clean);
    }
  }

  if (!root) {
    issues.push({
      code: "TEMPLATE_SCHEMA_MISSING",
      severity: "warning",
      path: "$",
      message: "未获取到有效的 templateJson 结构，已跳过 apiType 深度校验。",
      recordIndex: options.recordIndex
    });
    return {
      valid: true,
      blockingCount: 0,
      warningCount: 1,
      checkedRecords: 1,
      issues,
      missingAttachments: [],
      referencedAttachments: []
    };
  }

  const unwrapped =
    isPlainObject(record.content) && (record.meta !== undefined || Object.keys(record).length <= 3)
      ? (record.content as Record<string, unknown>)
      : record;
  const recordIsSectioned =
    isPlainObject(unwrapped.object) ||
    unwrapped.operations !== undefined ||
    unwrapped.results !== undefined;
  const flat = contentToFlatDataTempJson(unwrapped);
  const descriptors = listTopLevelBlocks(root);
  const knownTopKeys = new Set(descriptors.map((d) => d.name));

  const readSectionedValue = (desc: TopBlockDescriptor): unknown => {
    const readFromContainer = (secNode: unknown, idx: number): { found: boolean; val: unknown } => {
      if (Array.isArray(secNode)) {
        const group = secNode[idx];
        if (isPlainObject(group) && Object.prototype.hasOwnProperty.call(group, desc.name)) {
          return { found: true, val: group[desc.name] };
        }
        return { found: false, val: undefined };
      }
      if (isPlainObject(secNode) && Object.prototype.hasOwnProperty.call(secNode, desc.name)) {
        return { found: true, val: secNode[desc.name] };
      }
      return { found: false, val: undefined };
    };
    const secHit = readFromContainer(unwrapped[desc.section], desc.containerIndex);
    if (secHit.found) return secHit.val;
    return undefined;
  };

  const ctx = {
    issues,
    maxIssues,
    recordIndex: options.recordIndex,
    availableSet,
    availableBasenames,
    referencedAttachments,
    missingAttachments
  };

  // Detect cross-section duplicate names so diagnostics show unambiguous section paths
  const nameCounts = new Map<string, number>();
  for (const desc of descriptors) {
    nameCounts.set(desc.name, (nameCounts.get(desc.name) || 0) + 1);
  }

  for (const desc of descriptors) {
    const val = recordIsSectioned ? readSectionedValue(desc) : flat[desc.name];
    const displayPath =
      (nameCounts.get(desc.name) || 0) > 1 ? `${desc.section}.${desc.name}` : desc.name;
    validateValueNode(val, desc.def, displayPath, ctx, 0);
  }

  for (const key of Object.keys(flat)) {
    if (!knownTopKeys.has(key) && issues.length < maxIssues) {
      issues.push({
        code: "UNKNOWN_TOP_BLOCK",
        severity: "warning",
        path: key,
        message: `记录包含模板未声明的顶层区块「${key}」。`,
        recordIndex: options.recordIndex
      });
    }
  }

  const blockingCount = issues.filter((i) => i.severity === "blocking").length;
  const warningCount = issues.filter((i) => i.severity === "warning").length;

  return {
    valid: blockingCount === 0,
    blockingCount,
    warningCount,
    checkedRecords: 1,
    issues,
    missingAttachments: [...missingAttachments],
    referencedAttachments: [...referencedAttachments]
  };
}

/**
 * Validates an array of records against `templateJson`, aggregating counts & attachment refs.
 */
export function validateRecordsAgainstTemplate(
  records: Array<Record<string, unknown>>,
  templateJson: unknown,
  options: Omit<ValidateTemplateOptions, "recordIndex"> = {}
): TemplateValidationReport {
  const maxIssues = options.maxIssues ?? 80;
  const allIssues: SchemaValidationIssue[] = [];
  const referenced = new Set<string>();
  const missing = new Set<string>();
  let blockingCount = 0;
  let warningCount = 0;

  if (records.length === 0) {
    allIssues.push({
      code: "EMPTY_RECORD_LIST",
      severity: "blocking",
      path: "data",
      message: "草稿记录列表为空（0 条），至少需要 1 条有效记录。"
    });
    return {
      valid: false,
      blockingCount: 1,
      warningCount: 0,
      checkedRecords: 0,
      issues: allIssues,
      missingAttachments: [],
      referencedAttachments: []
    };
  }

  records.forEach((rec, idx) => {
    const r = validateRecordAgainstTemplate(rec, templateJson, {
      availableAttachments: options.availableAttachments,
      recordIndex: idx,
      maxIssues: Math.max(10, maxIssues - allIssues.length)
    });
    blockingCount += r.blockingCount;
    warningCount += r.warningCount;
    for (const ref of r.referencedAttachments) referenced.add(ref);
    for (const m of r.missingAttachments) missing.add(m);
    for (const issue of r.issues) {
      if (allIssues.length < maxIssues) {
        allIssues.push({
          ...issue,
          message: records.length > 1 ? `第 ${idx + 1} 条：${issue.message}` : issue.message
        });
      }
    }
  });

  return {
    valid: blockingCount === 0,
    blockingCount,
    warningCount,
    checkedRecords: records.length,
    issues: allIssues,
    missingAttachments: [...missing],
    referencedAttachments: [...referenced]
  };
}

export function schemaIssuesToValidationIssues(issues: SchemaValidationIssue[]): ValidationIssue[] {
  return issues.map((i) => ({
    code: i.code,
    severity: i.severity,
    message: i.message,
    detail: i.path
  }));
}

function buildEmptyNode(def: Record<string, unknown>, depth = 0): unknown {
  if (depth > 5) return "";
  const apiType = Number(def.t ?? 0);
  const misc = isPlainObject(def.misc) ? def.misc : {};
  switch (apiType) {
    case 1:
    case 4:
    case 5:
    case 6:
      return "";
    case 2:
      return null;
    case 3:
      return { lb: null, ub: null };
    case 7:
      return [];
    case 8: {
      const head = Array.isArray(misc._head) ? misc._head.filter((h): h is string => typeof h === "string") : [];
      const row: Record<string, unknown> = {};
      for (const col of head) {
        row[col] = isPlainObject(misc[col]) ? buildEmptyNode(misc[col] as Record<string, unknown>, depth + 1) : "";
      }
      return head.length > 0 ? [row] : [];
    }
    case 9: {
      const obj: Record<string, unknown> = {};
      const ord = Array.isArray(misc._ord) ? misc._ord.filter((k): k is string => typeof k === "string") : [];
      for (const k of ord) {
        if (isPlainObject(misc[k])) {
          obj[k] = buildEmptyNode(misc[k] as Record<string, unknown>, depth + 1);
        }
      }
      return obj;
    }
    case 10: {
      const opts = Array.isArray(misc._opt) ? misc._opt.filter((k): k is string => typeof k === "string") : [];
      if (opts.length > 0 && isPlainObject(misc[opts[0]])) {
        return { [opts[0]]: buildEmptyNode(misc[opts[0]] as Record<string, unknown>, depth + 1) };
      }
      return {};
    }
    default:
      return "";
  }
}

export function buildTemplateSkeleton(templateJson: unknown): {
  flat: Record<string, unknown>;
  content: Record<string, unknown>;
} {
  const root = normalizeTemplateRoot(templateJson);
  const flat: Record<string, unknown> = {};
  if (root) {
    for (const desc of listTopLevelBlocks(root)) {
      flat[desc.name] = buildEmptyNode(desc.def, 0);
    }
  }
  return {
    flat,
    content: flatBlocksToBatchContent(flat, root)
  };
}

function normalizeHeaderKey(s: string): string {
  return String(s || "")
    .trim()
    .toLowerCase()
    .replace(/[\s\-_（）()\[\]【】：:\/\\.]+/g, "");
}

function coerceCellForApiType(raw: unknown, apiType: number): unknown {
  if (raw === null || raw === undefined) return undefined;
  const text = typeof raw === "string" ? raw.trim() : String(raw).trim();
  if (text === "") return undefined;

  if (apiType === 1 || apiType === 6) return text;
  if (apiType === 2) {
    const num = Number(text);
    return Number.isFinite(num) ? num : text;
  }
  if (apiType === 3) {
    const m = RANGE_TEXT_RE.exec(text);
    if (m) return { lb: Number(m[1]), ub: Number(m[2]) };
    const num = Number(text);
    return Number.isFinite(num) ? num : text;
  }
  if (apiType === 4 || apiType === 5) {
    const clean = text.replace(/\\/g, "/");
    if (clean.includes(";") || clean.includes("；") || clean.includes("|")) {
      return clean
        .split(/[;；|]/)
        .map((s) => s.trim())
        .filter(Boolean);
    }
    return clean;
  }
  if (apiType === 7) {
    if (text.startsWith("[")) {
      try {
        const parsed = JSON.parse(text);
        if (Array.isArray(parsed)) return parsed;
      } catch {
        // fallback to delimiter split
      }
    }
    return text
      .split(/[;；,，|]/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return raw;
}

export function setValueAtFieldPath(
  flatTarget: Record<string, unknown>,
  fieldPath: string,
  value: unknown
): void {
  if (value === undefined) return;
  const segments = fieldPath.split(".").filter(Boolean);
  if (segments.length === 0) return;

  let cur: Record<string, unknown> = flatTarget;
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    const isLast = i === segments.length - 1;
    const bracketMatches = seg.match(/\[\]/g);
    const arrayDepth = bracketMatches ? bracketMatches.length : 0;
    const key = arrayDepth > 0 ? seg.replace(/(?:\[\])+$/, "") : seg;

    if (arrayDepth > 0) {
      if (!Array.isArray(cur[key])) cur[key] = [];
      let arr = cur[key] as unknown[];
      for (let d = 1; d < arrayDepth; d++) {
        if (!Array.isArray(arr[0])) arr[0] = [];
        arr = arr[0] as unknown[];
      }
      if (isLast) {
        if (Array.isArray(value)) arr.push(...value);
        else arr.push(value);
        return;
      }
      if (!isPlainObject(arr[0])) arr[0] = {};
      cur = arr[0] as Record<string, unknown>;
      continue;
    }

    if (isLast) {
      cur[key] = value;
      return;
    }
    if (!isPlainObject(cur[key])) cur[key] = {};
    cur = cur[key] as Record<string, unknown>;
  }
}

/**
 * Deterministically maps flat tabular rows (from Excel/CSV) into both flat `dataTempJson`
 * and sectioned `{ object, operations, results }` records using exact/normalized header matching
 * combined with an optional custom column mapping (e.g. produced by LLM transform-agent).
 */
export function mapTabularRowsToRecords(
  headers: string[],
  rows: Array<Record<string, unknown>>,
  templateJson: unknown,
  customMapping?: Record<string, string>
): MappedTabularResult {
  const summary = parseTemplateJsonSummary(templateJson);
  const leafFields = summary.fields.filter(
    (f) => f.name !== "[]" && f.apiType !== 8 && f.apiType !== 9 && f.apiType !== 10
  );
  const byExactPath = new Map<string, TemplateFieldSummary>();
  const byNormPath = new Map<string, TemplateFieldSummary>();
  const byNormName = new Map<string, TemplateFieldSummary[]>();

  for (const f of leafFields) {
    byExactPath.set(f.path, f);
    byNormPath.set(normalizeHeaderKey(f.path), f);
    const nk = normalizeHeaderKey(f.name);
    const list = byNormName.get(nk) || [];
    list.push(f);
    byNormName.set(nk, list);
  }

  const appliedMapping: Record<string, string> = {};
  const unmappedHeaders: string[] = [];
  const warnings: string[] = [];
  const mappedDefs = new Map<string, TemplateFieldSummary>();

  for (const h of headers) {
    const trimmed = String(h || "").trim();
    if (!trimmed) continue;

    // 1. Explicit LLM/user mapping first (only accept paths that exist in template!)
    const explicit = customMapping?.[trimmed] || customMapping?.[h];
    if (explicit && byExactPath.has(explicit)) {
      appliedMapping[trimmed] = explicit;
      mappedDefs.set(trimmed, byExactPath.get(explicit)!);
      continue;
    }

    // 2. Exact path match
    if (byExactPath.has(trimmed)) {
      appliedMapping[trimmed] = trimmed;
      mappedDefs.set(trimmed, byExactPath.get(trimmed)!);
      continue;
    }

    // 3. Normalized path match (e.g. "患者基本信息 / 年龄" -> "患者基本信息.年龄")
    const nh = normalizeHeaderKey(trimmed);
    const normPathHit = byNormPath.get(nh);
    if (normPathHit) {
      appliedMapping[trimmed] = normPathHit.path;
      mappedDefs.set(trimmed, normPathHit);
      continue;
    }

    // 4. Unique normalized leaf name match (e.g. "年龄" -> "患者基本信息.年龄")
    const nameHits = byNormName.get(nh);
    if (nameHits && nameHits.length === 1) {
      appliedMapping[trimmed] = nameHits[0].path;
      mappedDefs.set(trimmed, nameHits[0]);
      continue;
    }
    if (nameHits && nameHits.length > 1) {
      appliedMapping[trimmed] = nameHits[0].path;
      mappedDefs.set(trimmed, nameHits[0]);
      warnings.push(
        `列名「${trimmed}」匹配到多个同名模板字段（${nameHits.map((x) => x.path).join(" / ")}），已默认映射到「${nameHits[0].path}」，请人工核对。`
      );
      continue;
    }

    unmappedHeaders.push(trimmed);
  }

  const records = rows.map((row) => {
    const flat: Record<string, unknown> = {};
    for (const [header, targetPath] of Object.entries(appliedMapping)) {
      const def = mappedDefs.get(header);
      const rawVal = row[header];
      const coerced = coerceCellForApiType(rawVal, def?.apiType ?? 1);
      if (coerced !== undefined) {
        setValueAtFieldPath(flat, targetPath, coerced);
      }
    }
    return {
      flat,
      content: flatBlocksToBatchContent(flat, templateJson)
    };
  });

  return { records, appliedMapping, unmappedHeaders, warnings };
}

/**
 * Serializes `{ dataset: { _id }, template: { _id, ... }, data: [...] }` preserving
 * 16..20-digit Java Long `_id` values as unquoted numeric literals matching official exports.
 */
export function serializeBatchJsonLossless(envelope: Record<string, unknown>, indent = 2): string {
  const json = JSON.stringify(envelope, null, indent);
  return json.replace(/"_id":\s*"(\d{16,20})"/g, '"_id": $1');
}

export function sanitizeDownloadFilename(name: string): string {
  return String(name || "template")
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 140) || "template";
}

export function buildBatchJsonEnvelope(params: {
  datasetId: string;
  templateId: string;
  templateName: string;
  templateJson: unknown;
  records: Array<Record<string, unknown>>;
}): BatchEnvelopeBuildResult {
  const tplRoot = normalizeTemplateRoot(params.templateJson) || {};
  const dataItems = params.records.map((rec) => {
    if (isPlainObject(rec.content)) {
      return {
        meta: isPlainObject(rec.meta) ? rec.meta : {},
        content: rec.content
      };
    }
    const content =
      isPlainObject(rec.object) || rec.operations !== undefined || rec.results !== undefined
        ? rec
        : flatBlocksToBatchContent(rec, tplRoot);
    return { meta: {}, content };
  });

  const envelope: Record<string, unknown> = {
    dataset: { _id: String(params.datasetId) },
    template: {
      ...tplRoot,
      _id: String(params.templateId)
    },
    data: dataItems
  };

  const baseName = sanitizeDownloadFilename(params.templateName || "data_template");
  const suggestedFileName = baseName.includes(params.templateId)
    ? `${baseName}.json`
    : `${baseName}_${params.templateId}.json`;

  return {
    envelope,
    jsonText: serializeBatchJsonLossless(envelope, 2),
    suggestedFileName
  };
}
