/**
 * Compact intermediate representation (IR) <-> verified platform `templateJson` compiler,
 * reverse decompiler, incremental patcher, envelope validator (matching JsonImportDialog),
 * and non-empty canvas section merger for all 10 platform widget types (`t = 1..10`).
 *
 * Verified against live platform chunks (`JsonImportDialog-DQhWvOit.js`, `index-Bwk5BKzM.js`,
 * `EditorLeftSet-D0GngOT7.js`, `dict-BFnoHybQ.js`):
 * - `templateType`: "0" = 数据模板 (`object` + `operations[]` + `results[]`), "1" = 模板片段 (`templatePart`)
 * - `visibility`:   "0" = 公开, "1" = 私有 (default "1" to avoid polluting public review queue)
 * - `isConsent`:    "1" = 同意, "0" = 不同意 (default "1")
 * - Backend import envelope (`JSON解析`): `{ template: { ... }, data: [] }` (omit `_id` and `alias` on new drafts)
 */

import { parseLosslessJson } from "./lossless-json.js";

export type TemplateWidgetType = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10;
export type TemplateStatsFlag = "0" | "1" | "2" | "3";

export const TEMPLATE_WIDGET_LABELS: Readonly<Record<TemplateWidgetType, string>> = Object.freeze({
  1: "字符串",
  2: "数值",
  3: "范围",
  4: "图片",
  5: "文件",
  6: "候选",
  7: "数组",
  8: "表格",
  9: "容器",
  10: "生成器"
});

export const DEFAULT_IMAGE_FORMATS: readonly string[] = Object.freeze([
  ".jpg",
  ".jpeg",
  ".png",
  ".gif",
  ".bmp",
  ".tiff",
  ".webp",
  ".svg",
  ".heic",
  ".dcm",
  ".dicom"
]);

export const DEFAULT_FILE_FORMATS: readonly string[] = Object.freeze([
  ".pdf",
  ".doc",
  ".docx",
  ".xls",
  ".xlsx",
  ".csv",
  ".txt",
  ".json",
  ".xml",
  ".zip"
]);

const RESERVED_FIELD_NAMES = new Set([
  "_ord",
  "_head",
  "_opt",
  "_id",
  "_comment",
  "grp",
  "opt",
  "type",
  "multi",
  "stats",
  "imageFormats",
  "fileFormats",
  "unit",
  "precision",
  "description",
  "alias",
  "r",
  "t",
  "misc",
  "__proto__",
  "constructor",
  "prototype"
]);

const VALID_STATS = new Set<TemplateStatsFlag>(["0", "1", "2", "3"]);
const MAX_NESTING_DEPTH = 8;

export interface TemplateOptionGroupIR {
  name: string;
  items: string[];
}

export interface TemplateDesignFieldIR {
  name: string;
  t: TemplateWidgetType;
  r?: boolean;
  stats?: TemplateStatsFlag;
  description?: string;
  /** t=2 (数值) or t=3 (范围) unit string */
  unit?: string;
  /** t=2 (数值) or t=3 (范围) decimal precision (0..99 or null) */
  precision?: number | null;
  /** t=3 (范围): 0 = 范围型 (lb ~ ub), 1 = 误差型 (val ± err) */
  rangeMode?: 0 | 1;
  /** t=4 (图片) or t=5 (文件) */
  multi?: boolean;
  imageFormats?: string[];
  fileFormats?: string[];
  /** t=6 (候选): standalone options */
  options?: string[];
  /** t=6 (候选): grouped options (compiled to { name, items, type: 2 }) */
  optionGroups?: TemplateOptionGroupIR[];
  /** t=7 (数组): single child item schema (item.t MUST NOT be 7) */
  item?: TemplateDesignFieldIR;
  /** t=8 (表格): column schemas (each column.t MUST be in 1..6) */
  columns?: TemplateDesignFieldIR[];
  /** t=9 (容器): child field schemas */
  children?: TemplateDesignFieldIR[];
  /** t=10 (生成器/多选一): branch schemas (branch.t MUST NOT be 10) */
  choices?: TemplateDesignFieldIR[];
}

export interface TemplateDesignSectionIR {
  id?: string;
  label: string;
  fields: TemplateDesignFieldIR[];
}

export interface TemplateDesignDraftIR {
  /** Optional existing 19-digit templateId when editing an existing template/fragment via `/template/update` */
  templateId?: string;
  /** "0" = 数据模板, "1" = 模板片段 */
  templateType: "0" | "1";
  templateName: string;
  templateDescription?: string;
  /** Step 1 模板标签 (catalog node id; cleared when templateType === "1") */
  directoryId?: string;
  directoryName?: string;
  /** "0" = 公开, "1" = 私有 (defaults to "1") */
  visibility: "0" | "1";
  /** "1" = 同意发布至新材料大数据中心, "0" = 不同意 (defaults to "1") */
  isConsent: "1" | "0";
  object?: TemplateDesignSectionIR;
  operations?: TemplateDesignSectionIR[];
  results?: TemplateDesignSectionIR[];
  templatePart?: TemplateDesignSectionIR;
  similarTemplates?: Array<{ templateId: string; templateName: string; note?: string }>;
  reusedFragments?: Array<{ templateId: string; templateName: string; targetSection?: string }>;
  suggestions?: string[];
}

export interface CompiledTemplateStats {
  totalFields: number;
  leafFields: number;
  requiredFields: number;
  sectionCounts: Array<{ id: string; label: string; topLevel: number; leaf: number }>;
  typesUsed: TemplateWidgetType[];
}

export interface CompiledTemplateDesignResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
  normalizedIr: TemplateDesignDraftIR;
  backendEnvelope: {
    template: Record<string, unknown>;
    data: [];
  } | null;
  jsonText: string;
  stats: CompiledTemplateStats;
}

export interface CompileTemplateOptions {
  imageFormats?: readonly string[];
  fileFormats?: readonly string[];
  /** When true (e.g. raw spreadsheet import), deduplicates colliding sibling names automatically */
  autoRenameDuplicates?: boolean;
}

function isPlainObj(v: unknown): v is Record<string, unknown> {
  return Boolean(v && typeof v === "object" && !Array.isArray(v));
}

function normalizeStats(v: unknown): TemplateStatsFlag {
  const s = typeof v === "string" ? v.trim() : "";
  return VALID_STATS.has(s as TemplateStatsFlag) ? (s as TemplateStatsFlag) : "0";
}

function normalizeWidgetType(v: unknown): TemplateWidgetType | null {
  const n = typeof v === "number" ? v : Number(v);
  if (Number.isInteger(n) && n >= 1 && n <= 10) return n as TemplateWidgetType;
  return null;
}

function normalizeFormats(list: unknown, fallback: readonly string[]): string[] {
  if (!Array.isArray(list) || list.length === 0) return [...fallback];
  const out = [
    ...new Set(
      list
        .map((item) => String(item || "").trim().toLowerCase())
        .filter(Boolean)
        .map((ext) => (ext.startsWith(".") ? ext : `.${ext}`))
    )
  ];
  return out.length > 0 ? out : [...fallback];
}

function sanitizePrecision(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.min(99, n));
}

function makeUniqueSiblingName(raw: string, used: Set<string>): string {
  let candidate = raw;
  let seq = 2;
  while (used.has(candidate) || RESERVED_FIELD_NAMES.has(candidate)) {
    candidate = `${raw}_${seq++}`;
  }
  return candidate;
}

/**
 * Compiles compact `TemplateDesignDraftIR` into the exact backend-format JSON envelope
 * accepted by the platform editor's native `JSON解析` (`JsonImportDialog-DQhWvOit.js`).
 */
export function compileTemplateDesignIR(
  rawIr: TemplateDesignDraftIR,
  options: CompileTemplateOptions = {}
): CompiledTemplateDesignResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const defaultImgFmts = options.imageFormats?.length ? options.imageFormats : DEFAULT_IMAGE_FORMATS;
  const defaultFileFmts = options.fileFormats?.length ? options.fileFormats : DEFAULT_FILE_FORMATS;

  const templateType: "0" | "1" = rawIr?.templateType === "1" ? "1" : "0";
  let templateName = String(rawIr?.templateName || "").trim();
  if (!templateName) {
    errors.push("模板名称（templateName）不能为空。");
  } else if (templateName.length > 50) {
    warnings.push(`模板名称超过 50 字，已自动截断为前 50 字。`);
    templateName = templateName.slice(0, 50);
  }

  let templateDescription = String(rawIr?.templateDescription || "").trim();
  if (templateDescription.length > 200) {
    warnings.push("模板说明超过 200 字，已自动截断为前 200 字。");
    templateDescription = templateDescription.slice(0, 200);
  }

  const visibility: "0" | "1" = rawIr?.visibility === "0" ? "0" : "1";
  const isConsent: "1" | "0" = rawIr?.isConsent === "0" ? "0" : "1";
  const directoryId = templateType === "0" ? String(rawIr?.directoryId || "").trim() : "";
  const directoryName = templateType === "0" ? String(rawIr?.directoryName || "").trim() : "";

  let totalFields = 0;
  let leafFields = 0;
  let requiredFields = 0;
  const typesSet = new Set<TemplateWidgetType>();

  const compileField = (
    input: TemplateDesignFieldIR,
    path: string,
    depth: number,
    constraints?: { forbidType?: TemplateWidgetType; scalarOnly?: boolean; allowAnonymous?: boolean }
  ): { schema: Record<string, unknown>; norm: TemplateDesignFieldIR; leafCount: number } | null => {
    if (!input || typeof input !== "object") {
      errors.push(`${path}：字段定义必须是对象。`);
      return null;
    }
    if (depth > MAX_NESTING_DEPTH) {
      errors.push(`${path}：嵌套层级超过最大允许深度（${MAX_NESTING_DEPTH} 层）。`);
      return null;
    }

    const name = constraints?.allowAnonymous
      ? String(input.name || "元素").trim() || "元素"
      : String(input.name || "").trim();
    if (!constraints?.allowAnonymous) {
      if (!name) {
        errors.push(`${path}：字段名称不能为空。`);
        return null;
      }
      if (RESERVED_FIELD_NAMES.has(name)) {
        errors.push(`${path}：字段名「${name}」与平台保留关键字冲突，请改用其他名称。`);
        return null;
      }
    }

    const t = normalizeWidgetType(input.t);
    if (!t) {
      errors.push(`${path}：字段「${name}」的控件类型 t 无效（必须为 1~10 的整数）。`);
      return null;
    }
    if (constraints?.forbidType === t) {
      errors.push(`${path}：平台不允许在${TEMPLATE_WIDGET_LABELS[t]}内部直接嵌套${TEMPLATE_WIDGET_LABELS[t]}（字段「${name}」）。`);
      return null;
    }
    if (constraints?.scalarOnly && t > 6) {
      errors.push(`${path}：表格列「${name}」仅支持基础控件（t=1..6），不支持嵌套${TEMPLATE_WIDGET_LABELS[t]}（t=${t}）。`);
      return null;
    }

    const r = Boolean(input.r);
    const stats = normalizeStats(input.stats);
    const description = String(input.description || "").trim().slice(0, 200);

    totalFields++;
    if (r) requiredFields++;
    typesSet.add(t);

    if (t <= 6) {
      leafFields++;
      const unit = t === 2 || t === 3 ? String(input.unit || "").trim() : "";
      const precision = t === 2 || t === 3 ? sanitizePrecision(input.precision) : null;
      const rangeMode: 0 | 1 = t === 3 && Number(input.rangeMode) === 1 ? 1 : 0;
      const multi = (t === 4 || t === 5) ? Boolean(input.multi) : false;
      const imageFormats = t === 4 ? normalizeFormats(input.imageFormats, defaultImgFmts) : [];
      const fileFormats = t === 5 ? normalizeFormats(input.fileFormats, defaultFileFmts) : [];
      const opt =
        t === 6 && Array.isArray(input.options)
          ? [...new Set(input.options.map((x) => String(x || "").trim()).filter(Boolean))]
          : [];
      const grp =
        t === 6 && Array.isArray(input.optionGroups)
          ? input.optionGroups
              .map((g) => ({
                name: String(g?.name || "").trim(),
                items: Array.isArray(g?.items)
                  ? [...new Set(g.items.map((x) => String(x || "").trim()).filter(Boolean))]
                  : [],
                type: 2 as const
              }))
              .filter((g) => g.name && g.items.length > 0)
          : [];

      if (t === 6 && opt.length === 0 && grp.length === 0) {
        errors.push(`${path}：候选型字段「${name}」（t=6）必须至少包含 1 个候选项（options 或 optionGroups）。`);
        return null;
      }

      const misc: Record<string, unknown> = {
        unit,
        multi,
        type: rangeMode,
        precision,
        imageFormats,
        fileFormats,
        stats,
        description,
        grp,
        opt
      };

      const norm: TemplateDesignFieldIR = {
        name,
        t,
        r,
        ...(stats !== "0" ? { stats } : {}),
        ...(description ? { description } : {}),
        ...(unit ? { unit } : {}),
        ...(precision !== null ? { precision } : {}),
        ...(t === 3 ? { rangeMode } : {}),
        ...(t === 4 ? { multi, imageFormats } : {}),
        ...(t === 5 ? { multi, fileFormats } : {}),
        ...(t === 6 && opt.length > 0 ? { options: opt } : {}),
        ...(t === 6 && grp.length > 0
          ? { optionGroups: grp.map((g) => ({ name: g.name, items: g.items })) }
          : {})
      };

      return {
        schema: { r, t, stats, description, misc },
        norm,
        leafCount: 1
      };
    }

    if (t === 7) {
      if (!input.item) {
        errors.push(`${path}：数组型字段「${name}」（t=7）缺少元素定义（item）。`);
        return null;
      }
      const child = compileField(input.item, `${path}[]`, depth + 1, {
        forbidType: 7,
        allowAnonymous: true
      });
      if (!child) return null;
      return {
        schema: { r, t: 7, stats, description, misc: child.schema },
        norm: {
          name,
          t: 7,
          r,
          ...(stats !== "0" ? { stats } : {}),
          ...(description ? { description } : {}),
          item: child.norm
        },
        leafCount: child.leafCount
      };
    }

    const listKey = t === 8 ? "_head" : t === 9 ? "_ord" : "_opt";
    const rawChildren = t === 8 ? input.columns : t === 9 ? input.children : input.choices;
    const roleLabel = t === 8 ? "表格列（columns）" : t === 9 ? "容器子字段（children）" : "生成器选项（choices）";

    if (!Array.isArray(rawChildren) || rawChildren.length === 0) {
      errors.push(`${path}：${TEMPLATE_WIDGET_LABELS[t]}字段「${name}」（t=${t}）的${roleLabel}不能为空。`);
      return null;
    }

    const order: string[] = [];
    const used = new Set<string>();
    const misc: Record<string, unknown> = { [listKey]: order };
    const normChildren: TemplateDesignFieldIR[] = [];
    let sumLeaf = 0;

    for (let idx = 0; idx < rawChildren.length; idx++) {
      const rawChild = rawChildren[idx];
      let childName = String(rawChild?.name || "").trim();
      if (!childName) {
        errors.push(`${path}[${idx}]：${roleLabel}中存在空字段名。`);
        continue;
      }
      if (used.has(childName) || (options.autoRenameDuplicates && RESERVED_FIELD_NAMES.has(childName))) {
        if (options.autoRenameDuplicates) {
          const renamed = makeUniqueSiblingName(childName, used);
          warnings.push(`${path}：重复/保留字段「${childName}」已自动重命名为「${renamed}」。`);
          childName = renamed;
        } else {
          errors.push(`${path}：${roleLabel}中存在重复字段名「${childName}」。`);
          continue;
        }
      }
      const compiled = compileField(
        { ...rawChild, name: childName },
        `${path}.${childName}`,
        depth + 1,
        {
          scalarOnly: t === 8,
          forbidType: t === 10 ? 10 : undefined
        }
      );
      if (!compiled) continue;
      used.add(childName);
      order.push(childName);
      misc[childName] = compiled.schema;
      normChildren.push(compiled.norm);
      sumLeaf += compiled.leafCount;
    }

    if (order.length === 0) {
      errors.push(`${path}：${TEMPLATE_WIDGET_LABELS[t]}字段「${name}」编译后无有效子项。`);
      return null;
    }

    const norm: TemplateDesignFieldIR = {
      name,
      t,
      r,
      ...(stats !== "0" ? { stats } : {}),
      ...(description ? { description } : {}),
      ...(t === 8 ? { columns: normChildren } : t === 9 ? { children: normChildren } : { choices: normChildren })
    };

    return {
      schema: { r, t, stats, description, misc },
      norm,
      leafCount: sumLeaf
    };
  };

  const sectionCounts: CompiledTemplateStats["sectionCounts"] = [];

  const compileSection = (
    sec: TemplateDesignSectionIR | undefined,
    defaultId: string,
    defaultLabel: string
  ): { compiled: Record<string, unknown>; norm: TemplateDesignSectionIR } | null => {
    const id = String(sec?.id || defaultId).trim() || defaultId;
    const label = String(sec?.label || defaultLabel).trim() || defaultLabel;
    const rawFields = Array.isArray(sec?.fields) ? sec.fields : [];
    if (rawFields.length === 0) {
      errors.push(`区域「${label}」（${id}）至少需要包含 1 个字段（平台「JSON解析」不允许空区域）。`);
      return null;
    }
    const ord: string[] = [];
    const used = new Set<string>();
    const blocks: Record<string, unknown> = { _ord: ord };
    const normFields: TemplateDesignFieldIR[] = [];
    let secLeaf = 0;

    for (let idx = 0; idx < rawFields.length; idx++) {
      const rf = rawFields[idx];
      let fname = String(rf?.name || "").trim();
      if (!fname) {
        errors.push(`区域「${label}」第 ${idx + 1} 个字段缺少名称。`);
        continue;
      }
      if (used.has(fname) || (options.autoRenameDuplicates && RESERVED_FIELD_NAMES.has(fname))) {
        if (options.autoRenameDuplicates) {
          const renamed = makeUniqueSiblingName(fname, used);
          warnings.push(`区域「${label}」中重复/保留字段「${fname}」已自动重命名为「${renamed}」。`);
          fname = renamed;
        } else {
          errors.push(`区域「${label}」中存在重复字段名「${fname}」。`);
          continue;
        }
      }
      const res = compileField({ ...rf, name: fname }, `${label}.${fname}`, 1);
      if (!res) continue;
      used.add(fname);
      ord.push(fname);
      blocks[fname] = res.schema;
      normFields.push(res.norm);
      secLeaf += res.leafCount;
    }

    if (ord.length === 0) {
      errors.push(`区域「${label}」（${id}）编译后没有有效字段。`);
      return null;
    }

    sectionCounts.push({ id, label, topLevel: ord.length, leaf: secLeaf });
    return {
      compiled: { id, label, blocks },
      norm: { id, label, fields: normFields }
    };
  };

  const existingTemplateId =
    typeof rawIr?.templateId === "string" && /^\d{6,30}$/.test(rawIr.templateId.trim())
      ? rawIr.templateId.trim()
      : "";
  const normalizedIr: TemplateDesignDraftIR = {
    ...(existingTemplateId ? { templateId: existingTemplateId } : {}),
    templateType,
    templateName,
    ...(templateDescription ? { templateDescription } : {}),
    ...(directoryId ? { directoryId } : {}),
    ...(directoryName ? { directoryName } : {}),
    visibility,
    isConsent,
    ...(Array.isArray(rawIr?.similarTemplates) ? { similarTemplates: rawIr.similarTemplates.slice(0, 5) } : {}),
    ...(Array.isArray(rawIr?.reusedFragments) ? { reusedFragments: rawIr.reusedFragments.slice(0, 8) } : {}),
    ...(Array.isArray(rawIr?.suggestions)
      ? { suggestions: rawIr.suggestions.map((s) => String(s || "").trim()).filter(Boolean).slice(0, 4) }
      : {})
  };

  const templateObj: Record<string, unknown> = {};

  if (templateType === "1") {
    const part = compileSection(rawIr?.templatePart, "templatePart", "模板片段");
    if (part) {
      templateObj.templatePart = part.compiled;
      normalizedIr.templatePart = part.norm;
    }
  } else {
    const objSec = compileSection(rawIr?.object, "object", "对象");
    if (objSec) {
      templateObj.object = objSec.compiled;
      normalizedIr.object = objSec.norm;
    }

    const rawOps = Array.isArray(rawIr?.operations) ? rawIr.operations : [];
    if (rawOps.length === 0) {
      errors.push("数据模板缺少「操作」（operations）区域，且至少需要 1 个字段。");
    } else {
      const compiledOps: Record<string, unknown>[] = [];
      const normOps: TemplateDesignSectionIR[] = [];
      for (let i = 0; i < rawOps.length; i++) {
        const op = compileSection(rawOps[i], `operation${i + 1}`, i === 0 ? "操作" : `操作${i + 1}`);
        if (op) {
          compiledOps.push(op.compiled);
          normOps.push(op.norm);
        }
      }
      templateObj.operations = compiledOps;
      normalizedIr.operations = normOps;
    }

    const rawRes = Array.isArray(rawIr?.results) ? rawIr.results : [];
    if (rawRes.length === 0) {
      errors.push("数据模板缺少「结果」（results）区域，且至少需要 1 个字段。");
    } else {
      const compiledRes: Record<string, unknown>[] = [];
      const normRes: TemplateDesignSectionIR[] = [];
      for (let i = 0; i < rawRes.length; i++) {
        const rs = compileSection(rawRes[i], `result${i + 1}`, i === 0 ? "结果" : `结果${i + 1}`);
        if (rs) {
          compiledRes.push(rs.compiled);
          normRes.push(rs.norm);
        }
      }
      templateObj.results = compiledRes;
      normalizedIr.results = normRes;
    }
  }

  const stats: CompiledTemplateStats = {
    totalFields,
    leafFields,
    requiredFields,
    sectionCounts,
    typesUsed: [...typesSet].sort((a, b) => a - b)
  };

  if (errors.length > 0) {
    return { ok: false, errors, warnings, normalizedIr, backendEnvelope: null, jsonText: "", stats };
  }

  const backendEnvelope = { template: templateObj, data: [] as [] };
  const crossErrors = validateBackendTemplateEnvelope(backendEnvelope, templateType);
  if (crossErrors.length > 0) {
    return { ok: false, errors: crossErrors, warnings, normalizedIr, backendEnvelope: null, jsonText: "", stats };
  }

  return {
    ok: true,
    errors: [],
    warnings,
    normalizedIr,
    backendEnvelope,
    jsonText: JSON.stringify(backendEnvelope, null, 2),
    stats
  };
}

const TABLE_META_SKIP = new Set([
  "_head",
  "_ord",
  "_opt",
  "grp",
  "opt",
  "type",
  "multi",
  "stats",
  "imageFormats",
  "fileFormats",
  "unit",
  "precision",
  "description"
]);

/**
 * Mirrors the live platform editor's `JsonImportDialog-DQhWvOit.js` backend-format validation (`D(l)`).
 * Returns an empty array when valid, or exact human-readable issue descriptions.
 */
export function validateBackendTemplateEnvelope(envelope: unknown, templateType: "0" | "1"): string[] {
  const errs: string[] = [];
  if (!isPlainObj(envelope) || !("template" in envelope) || !isPlainObj(envelope.template)) {
    return ["缺少顶层 template 对象字段。"];
  }
  const tpl = envelope.template;
  const validTemplateId =
    tpl._id === undefined ||
    typeof tpl._id === "number" ||
    (typeof tpl._id === "string" && /^\d{1,30}$/.test(tpl._id.trim()));
  if (!validTemplateId) {
    errs.push("template._id 如果存在必须是数字或纯数字 ID 字符串（新建模板建议省略 _id）。");
  }

  const checkField = (node: unknown, path: string, depth: number) => {
    if (depth > MAX_NESTING_DEPTH + 1) {
      errs.push(`${path}：嵌套过深。`);
      return;
    }
    if (!isPlainObj(node)) {
      errs.push(`${path}：字段定义不是对象。`);
      return;
    }
    if (typeof node.r !== "boolean") errs.push(`${path}：缺少布尔值 r。`);
    const t = node.t;
    if (typeof t !== "number" || !Number.isInteger(t) || t < 1 || t > 10) {
      errs.push(`${path}：t 必须是 1~10 的整数。`);
      return;
    }
    if (typeof node.stats !== "string" || !VALID_STATS.has(node.stats as TemplateStatsFlag)) {
      errs.push(`${path}：stats 必须是 "0"~"3"。`);
    }
    if (!isPlainObj(node.misc)) {
      errs.push(`${path}：缺少 misc 对象。`);
      return;
    }
    const misc = node.misc;
    if (t === 7) {
      if (misc.r !== undefined && misc.t !== undefined) {
        if (misc.t === 7) errs.push(`${path}：数组不能嵌套数组。`);
        checkField(misc, `${path}[]`, depth + 1);
      } else {
        errs.push(`${path}：数组 misc 缺少子元素 r/t 定义。`);
      }
    } else if (t === 8) {
      const head = misc._head;
      if (!Array.isArray(head) || head.length === 0) {
        errs.push(`${path}：表格缺少非空 _head 数组。`);
        return;
      }
      for (const col of head) {
        if (typeof col !== "string" || !(col in misc)) {
          errs.push(`${path}：表格 _head 中的列「${String(col)}」缺失定义。`);
        } else {
          const child = misc[col];
          if (isPlainObj(child) && typeof child.t === "number" && child.t > 6) {
            errs.push(`${path}.${col}：表格列仅允许 t=1..6。`);
          }
          checkField(child, `${path}.${col}`, depth + 1);
        }
      }
    } else if (t === 9) {
      const ord = misc._ord;
      if (!Array.isArray(ord) || ord.length === 0) {
        errs.push(`${path}：容器缺少非空 _ord 数组。`);
        return;
      }
      for (const k of ord) {
        if (typeof k !== "string" || !(k in misc)) {
          errs.push(`${path}：容器 _ord 中的子字段「${String(k)}」缺失定义。`);
        } else {
          checkField(misc[k], `${path}.${k}`, depth + 1);
        }
      }
    } else if (t === 10) {
      const opt = misc._opt;
      if (!Array.isArray(opt) || opt.length === 0) {
        errs.push(`${path}：生成器缺少非空 _opt 数组。`);
        return;
      }
      for (const k of opt) {
        if (typeof k !== "string" || !(k in misc)) {
          errs.push(`${path}：生成器 _opt 中的选项「${String(k)}」缺失定义。`);
        } else {
          const child = misc[k];
          if (isPlainObj(child) && child.t === 10) errs.push(`${path}.${k}：生成器不能嵌套生成器。`);
          checkField(child, `${path}.${k}`, depth + 1);
        }
      }
    }
  };

  const checkSection = (sec: unknown, label: string) => {
    if (!isPlainObj(sec) || !isPlainObj(sec.blocks)) {
      errs.push(`缺少 ${label}.blocks 对象。`);
      return;
    }
    const ord = sec.blocks._ord;
    if (!Array.isArray(ord) || ord.length === 0) {
      errs.push(`${label}.blocks._ord 必须是非空数组。`);
      return;
    }
    for (const k of ord) {
      if (typeof k !== "string" || !(k in sec.blocks)) {
        errs.push(`${label}.blocks 缺少 _ord 中声明的字段「${String(k)}」。`);
      } else {
        checkField(sec.blocks[k], `${label}.${k}`, 1);
      }
    }
  };

  if (templateType === "1") {
    checkSection(tpl.templatePart, "template.templatePart");
  } else {
    checkSection(tpl.object, "template.object");
    if (!Array.isArray(tpl.operations) || tpl.operations.length === 0) {
      errs.push("template 缺少非空 operations 数组字段。");
    } else {
      tpl.operations.forEach((op, idx) => checkSection(op, `template.operations[${idx}]`));
    }
    if (!Array.isArray(tpl.results) || tpl.results.length === 0) {
      errs.push("template 缺少非空 results 数组字段。");
    } else {
      tpl.results.forEach((rs, idx) => checkSection(rs, `template.results[${idx}]`));
    }
  }

  return errs;
}

/**
 * Reverse-converts an existing platform template/fragment JSON (envelope or raw `templateJson`)
 * into a clean `TemplateDesignDraftIR`, stripping legacy `_id`, `alias`, `dataset`, and `data`.
 */
export function decompilePlatformTemplateToIR(
  rawInput: unknown,
  meta?: {
    templateId?: string;
    templateName?: string;
    templateDescription?: string;
    visibility?: "0" | "1";
    isConsent?: "1" | "0";
    directoryId?: string;
    directoryName?: string;
  }
): TemplateDesignDraftIR | null {
  let root: unknown = rawInput;
  if (typeof root === "string") {
    try {
      root = parseLosslessJson<unknown>(root);
    } catch {
      return null;
    }
  }
  if (!isPlainObj(root)) return null;
  const tpl = isPlainObj(root.template) ? root.template : root;

  const parseField = (name: string, raw: unknown, depth: number): TemplateDesignFieldIR | null => {
    if (!isPlainObj(raw) || depth > MAX_NESTING_DEPTH + 1) return null;
    const t = normalizeWidgetType(raw.t);
    if (!t) return null;
    const misc = isPlainObj(raw.misc) ? raw.misc : {};
    const base: TemplateDesignFieldIR = {
      name,
      t,
      r: Boolean(raw.r),
      ...(normalizeStats(raw.stats ?? misc.stats) !== "0"
        ? { stats: normalizeStats(raw.stats ?? misc.stats) }
        : {}),
      ...(typeof (raw.description ?? misc.description) === "string" &&
      String(raw.description ?? misc.description).trim()
        ? { description: String(raw.description ?? misc.description).trim() }
        : {})
    };

    if (t <= 6) {
      if ((t === 2 || t === 3) && typeof misc.unit === "string" && misc.unit.trim()) {
        base.unit = misc.unit.trim();
      }
      if (t === 2 || t === 3) {
        const p = sanitizePrecision(misc.precision);
        if (p !== null) base.precision = p;
      }
      if (t === 3) {
        base.rangeMode = Number(misc.type) === 1 ? 1 : 0;
      }
      if (t === 4) {
        base.multi = Boolean(misc.multi);
        if (Array.isArray(misc.imageFormats) && misc.imageFormats.length > 0) {
          base.imageFormats = misc.imageFormats.map((x) => String(x));
        }
      }
      if (t === 5) {
        base.multi = Boolean(misc.multi);
        if (Array.isArray(misc.fileFormats) && misc.fileFormats.length > 0) {
          base.fileFormats = misc.fileFormats.map((x) => String(x));
        }
      }
      if (t === 6) {
        if (Array.isArray(misc.opt) && misc.opt.length > 0) {
          base.options = misc.opt.map((x) => String(x)).filter(Boolean);
        }
        if (Array.isArray(misc.grp) && misc.grp.length > 0) {
          base.optionGroups = misc.grp
            .filter(isPlainObj)
            .map((g) => ({
              name: String(g.name || "").trim(),
              items: Array.isArray(g.items) ? g.items.map((x) => String(x)).filter(Boolean) : []
            }))
            .filter((g) => g.name && g.items.length > 0);
        }
      }
      return base;
    }

    if (t === 7) {
      const child = parseField("元素", misc, depth + 1);
      if (!child || child.t === 7) return null;
      base.item = child;
      return base;
    }

    const orderKey = t === 8 ? "_head" : t === 9 ? "_ord" : "_opt";
    const keys = Array.isArray(misc[orderKey])
      ? (misc[orderKey] as unknown[]).map((k) => String(k))
      : Object.keys(misc).filter((k) => !TABLE_META_SKIP.has(k));
    const parsed: TemplateDesignFieldIR[] = [];
    for (const k of keys) {
      const c = parseField(k, misc[k], depth + 1);
      if (!c) continue;
      if (t === 8 && c.t > 6) continue;
      if (t === 10 && c.t === 10) continue;
      parsed.push(c);
    }
    if (parsed.length === 0) return null;
    if (t === 8) base.columns = parsed;
    else if (t === 9) base.children = parsed;
    else base.choices = parsed;
    return base;
  };

  const parseBlocks = (rawSec: unknown, fallbackId: string, fallbackLabel: string): TemplateDesignSectionIR | null => {
    if (!isPlainObj(rawSec)) return null;
    const blocks = isPlainObj(rawSec.blocks) ? rawSec.blocks : rawSec;
    const keys = Array.isArray(blocks._ord)
      ? (blocks._ord as unknown[]).map((k) => String(k))
      : Object.keys(blocks).filter((k) => !TABLE_META_SKIP.has(k));
    const fields: TemplateDesignFieldIR[] = [];
    for (const k of keys) {
      const f = parseField(k, blocks[k], 1);
      if (f) fields.push(f);
    }
    return {
      id: typeof rawSec.id === "string" && rawSec.id.trim() ? rawSec.id.trim() : fallbackId,
      label: typeof rawSec.label === "string" && rawSec.label.trim() ? rawSec.label.trim() : fallbackLabel,
      fields
    };
  };

  const cleanTplId =
    typeof meta?.templateId === "string" && /^\d{6,30}$/.test(meta.templateId.trim())
      ? meta.templateId.trim()
      : "";
  const baseMeta = {
    ...(cleanTplId ? { templateId: cleanTplId } : {}),
    templateName: String(meta?.templateName || "新建数据模板").trim().slice(0, 50) || "新建数据模板",
    ...(meta?.templateDescription ? { templateDescription: meta.templateDescription.trim().slice(0, 200) } : {}),
    visibility: (meta?.visibility === "0" ? "0" : "1") as "0" | "1",
    isConsent: (meta?.isConsent === "0" ? "0" : "1") as "1" | "0"
  };

  if (isPlainObj(tpl.templatePart)) {
    const part = parseBlocks(tpl.templatePart, "templatePart", "模板片段");
    if (!part || part.fields.length === 0) return null;
    return {
      ...baseMeta,
      templateType: "1",
      templatePart: part
    };
  }

  if (
    !isPlainObj(tpl.object) &&
    !Array.isArray(tpl.operations) &&
    !isPlainObj(tpl.operations) &&
    !Array.isArray(tpl.results) &&
    !isPlainObj(tpl.results)
  ) {
    return null;
  }

  const objectSec = parseBlocks(tpl.object, "object", "对象") || { id: "object", label: "对象", fields: [] };
  const opsRaw = Array.isArray(tpl.operations)
    ? tpl.operations
    : isPlainObj(tpl.operations)
      ? [tpl.operations]
      : [];
  const resRaw = Array.isArray(tpl.results)
    ? tpl.results
    : isPlainObj(tpl.results)
      ? [tpl.results]
      : [];
  const operations = opsRaw
    .map((o, i) => parseBlocks(o, `operation${i + 1}`, i === 0 ? "操作" : `操作${i + 1}`))
    .filter((s): s is TemplateDesignSectionIR => Boolean(s));
  const results = resRaw
    .map((r, i) => parseBlocks(r, `result${i + 1}`, i === 0 ? "结果" : `结果${i + 1}`))
    .filter((s): s is TemplateDesignSectionIR => Boolean(s));

  return {
    ...baseMeta,
    templateType: "0",
    ...(meta?.directoryId ? { directoryId: meta.directoryId } : {}),
    ...(meta?.directoryName ? { directoryName: meta.directoryName } : {}),
    object: objectSec,
    operations,
    results
  };
}

/**
 * Merges incoming compiled backend envelope fields onto the end of an existing platform
 * `templateJson` snapshot (e.g. from `sessionStorage["template-flow-data:<flowDataKey>"]`),
 * preserving all existing fields in place and renaming colliding top-level names safely.
 */
export function mergeBackendTemplateEnvelopes(
  existingRaw: unknown,
  incomingEnvelope: { template: Record<string, unknown>; data: [] },
  templateType: "0" | "1"
): { merged: { template: Record<string, unknown>; data: [] }; addedCount: number; renamed: string[] } | null {
  if (!isPlainObj(existingRaw)) return null;
  const exTpl = structuredClone(isPlainObj(existingRaw.template) ? existingRaw.template : existingRaw);
  const inTpl = incomingEnvelope.template;
  let addedCount = 0;
  const renamed: string[] = [];

  const mergeBlocks = (targetSec: Record<string, unknown>, sourceSec: Record<string, unknown>) => {
    const tBlocks = isPlainObj(targetSec.blocks) ? targetSec.blocks : { _ord: [] };
    targetSec.blocks = tBlocks;
    const tOrd = Array.isArray(tBlocks._ord) ? [...(tBlocks._ord as string[])] : [];
    const used = new Set(tOrd);

    const sBlocks = isPlainObj(sourceSec.blocks) ? sourceSec.blocks : {};
    const sOrd = Array.isArray(sBlocks._ord) ? (sBlocks._ord as string[]) : [];
    for (const key of sOrd) {
      if (!(key in sBlocks)) continue;
      let destKey = key;
      if (used.has(destKey)) {
        let seq = 2;
        while (used.has(`${key}_${seq}`)) seq++;
        destKey = `${key}_${seq}`;
        renamed.push(`${key} → ${destKey}`);
      }
      used.add(destKey);
      tOrd.push(destKey);
      tBlocks[destKey] = structuredClone(sBlocks[key]);
      addedCount++;
    }
    tBlocks._ord = tOrd;
  };

  if (templateType === "1") {
    if (!isPlainObj(exTpl.templatePart) || !isPlainObj(inTpl.templatePart)) return null;
    mergeBlocks(exTpl.templatePart, inTpl.templatePart);
    return { merged: { template: { templatePart: exTpl.templatePart }, data: [] }, addedCount, renamed };
  }

  if (!isPlainObj(inTpl.object) || !Array.isArray(inTpl.operations) || !Array.isArray(inTpl.results)) {
    return null;
  }
  const exObj = isPlainObj(exTpl.object)
    ? exTpl.object
    : { id: "object", label: "对象", blocks: { _ord: [] } };
  mergeBlocks(exObj, inTpl.object);

  const exOps = Array.isArray(exTpl.operations) ? exTpl.operations.filter(isPlainObj) : [];
  inTpl.operations.forEach((op, idx) => {
    if (!isPlainObj(op)) return;
    if (exOps[idx]) {
      mergeBlocks(exOps[idx], op);
    } else {
      exOps.push(structuredClone(op));
      const ord = isPlainObj(op.blocks) && Array.isArray(op.blocks._ord) ? op.blocks._ord.length : 0;
      addedCount += ord;
    }
  });

  const exRes = Array.isArray(exTpl.results) ? exTpl.results.filter(isPlainObj) : [];
  inTpl.results.forEach((rs, idx) => {
    if (!isPlainObj(rs)) return;
    if (exRes[idx]) {
      mergeBlocks(exRes[idx], rs);
    } else {
      exRes.push(structuredClone(rs));
      const ord = isPlainObj(rs.blocks) && Array.isArray(rs.blocks._ord) ? rs.blocks._ord.length : 0;
      addedCount += ord;
    }
  });

  return {
    merged: {
      template: { object: exObj, operations: exOps, results: exRes },
      data: []
    },
    addedCount,
    renamed
  };
}

export type TemplatePatchOp =
  | {
      op: "update_meta";
      templateName?: string;
      templateDescription?: string;
      directoryId?: string;
      directoryName?: string;
      visibility?: "0" | "1";
      isConsent?: "1" | "0";
    }
  | {
      op: "add_field";
      /** e.g. "object", "operations[0]", "results[0]", "templatePart", or "operations[0].患者基本信息" */
      parentPath: string;
      /** Exact un-split path segments for field names containing `.` or `/` */
      parentSegments?: string[];
      field: TemplateDesignFieldIR;
      index?: number;
    }
  | {
      op: "update_field";
      /** e.g. "operations[0].患者基本信息.年龄" */
      fieldPath: string;
      /** Exact un-split path segments `[sectionHead, ...ancestors, fieldName]` */
      fieldSegments?: string[];
      patch: Partial<TemplateDesignFieldIR>;
    }
  | {
      op: "remove_field";
      fieldPath: string;
      /** Exact un-split path segments `[sectionHead, ...ancestors, fieldName]` */
      fieldSegments?: string[];
    };

function resolveFieldArray(
  ir: TemplateDesignDraftIR,
  parentPath: string | string[]
): TemplateDesignFieldIR[] | null {
  const parts = Array.isArray(parentPath)
    ? parentPath.map((s) => String(s || "").trim()).filter(Boolean)
    : String(parentPath || "")
        .trim()
        .split(".")
        .map((s) => s.trim())
        .filter(Boolean);
  if (parts.length === 0) return null;

  const head = parts[0];
  let list: TemplateDesignFieldIR[] | null = null;
  if (head === "object" || head === "对象") {
    if (!ir.object) ir.object = { id: "object", label: "对象", fields: [] };
    list = ir.object.fields;
  } else if (head === "templatePart" || head === "模板片段") {
    if (!ir.templatePart) ir.templatePart = { id: "templatePart", label: "模板片段", fields: [] };
    list = ir.templatePart.fields;
  } else {
    const opMatch = head.match(/^(?:operations?|操作)(?:\[(\d+)\])?$/i);
    const resMatch = head.match(/^(?:results?|结果)(?:\[(\d+)\])?$/i);
    if (opMatch) {
      const idx = opMatch[1] ? Number(opMatch[1]) : 0;
      if (ir.templateType === "1" || !Number.isInteger(idx) || idx < 0 || idx > 10) return null;
      if (!ir.operations) ir.operations = [];
      while (ir.operations.length <= idx) {
        const n = ir.operations.length;
        ir.operations.push({
          id: `operation${n + 1}`,
          label: n === 0 ? "操作" : `操作${n + 1}`,
          fields: []
        });
      }
      list = ir.operations[idx].fields;
    } else if (resMatch) {
      const idx = resMatch[1] ? Number(resMatch[1]) : 0;
      if (ir.templateType === "1" || !Number.isInteger(idx) || idx < 0 || idx > 10) return null;
      if (!ir.results) ir.results = [];
      while (ir.results.length <= idx) {
        const n = ir.results.length;
        ir.results.push({
          id: `result${n + 1}`,
          label: n === 0 ? "结果" : `结果${n + 1}`,
          fields: []
        });
      }
      list = ir.results[idx].fields;
    }
  }
  if (!list) return null;

  for (let i = 1; i < parts.length; i++) {
    const seg = parts[i];
    const currentList: TemplateDesignFieldIR[] = list;
    const found: TemplateDesignFieldIR | undefined = currentList.find((f) => f.name === seg);
    if (!found) return null;
    if (found.t === 8) {
      found.columns = found.columns || [];
      list = found.columns;
    } else if (found.t === 9) {
      found.children = found.children || [];
      list = found.children;
    } else if (found.t === 10) {
      found.choices = found.choices || [];
      list = found.choices;
    } else if (found.t === 7 && found.item) {
      const inner = found.item;
      if (inner.t === 8) {
        inner.columns = inner.columns || [];
        list = inner.columns;
      } else if (inner.t === 9) {
        inner.children = inner.children || [];
        list = inner.children;
      } else if (inner.t === 10) {
        inner.choices = inner.choices || [];
        list = inner.choices;
      } else {
        return null;
      }
      // Transparently skip an anonymous t=7 item wrapper segment (e.g. "容器型" / "表格型" / "生成器型")
      // when callers derive paths directly from the live DOM block tree.
      if (i + 1 < parts.length) {
        const nextSeg = parts[i + 1];
        const isDirectChild = list.some((child) => child.name === nextSeg);
        const isAnonWrapper =
          !isDirectChild &&
          (nextSeg === inner.name ||
            nextSeg === "容器型" ||
            nextSeg === "表格型" ||
            nextSeg === "生成器型" ||
            nextSeg === "数组元素" ||
            /^(?:container|table|generator)$/i.test(nextSeg));
        if (isAnonWrapper) {
          i++;
        }
      }
    } else {
      return null;
    }
  }
  return list;
}

/** Applies compact incremental patch operations onto a cloned `TemplateDesignDraftIR`. */
export function applyTemplateDesignPatches(
  current: TemplateDesignDraftIR,
  ops: readonly TemplatePatchOp[]
): { next: TemplateDesignDraftIR; errors: string[]; applied: number } {
  const next = structuredClone(current);
  const errors: string[] = [];
  let applied = 0;

  for (const op of ops) {
    if (op.op === "update_meta") {
      if (typeof op.templateName === "string") next.templateName = op.templateName;
      if (typeof op.templateDescription === "string") next.templateDescription = op.templateDescription;
      if (typeof op.directoryId === "string") next.directoryId = op.directoryId;
      if (typeof op.directoryName === "string") next.directoryName = op.directoryName;
      if (op.visibility === "0" || op.visibility === "1") next.visibility = op.visibility;
      if (op.isConsent === "0" || op.isConsent === "1") next.isConsent = op.isConsent;
      applied++;
      continue;
    }
    if (op.op === "add_field") {
      const arr = resolveFieldArray(next, op.parentSegments?.length ? op.parentSegments : op.parentPath);
      if (!arr) {
        errors.push(`未找到目标父路径「${op.parentPath}」。`);
        continue;
      }
      const fieldCopy = structuredClone(op.field);
      if (typeof op.index === "number" && op.index >= 0 && op.index <= arr.length) {
        arr.splice(op.index, 0, fieldCopy);
      } else {
        arr.push(fieldCopy);
      }
      applied++;
      continue;
    }
    if (op.op === "update_field" || op.op === "remove_field") {
      const segs =
        Array.isArray(op.fieldSegments) && op.fieldSegments.length >= 2
          ? [...op.fieldSegments]
          : String(op.fieldPath || "").split(".").filter(Boolean);
      if (segs.length < 2) {
        errors.push(`字段路径格式无效：「${op.fieldPath}」（示例：operations[0].患者基本信息.年龄）。`);
        continue;
      }
      let targetName = segs.pop()!;
      let arr = resolveFieldArray(next, segs);
      let idx = arr ? arr.findIndex((f) => f.name === targetName) : -1;
      // Fallback for field names containing literal dots (e.g. "0.2%屈服强度") when passed as a dot-joined string
      if ((!arr || idx < 0) && !op.fieldSegments?.length) {
        const rawPath = String(op.fieldPath || "").trim();
        const firstDot = rawPath.indexOf(".");
        if (firstDot > 0) {
          const head = rawPath.slice(0, firstDot);
          let rem = rawPath.slice(firstDot + 1);
          let curList = resolveFieldArray(next, [head]);
          while (curList && rem) {
            const directIdx = curList.findIndex((f) => f.name === rem);
            if (directIdx >= 0) {
              arr = curList;
              targetName = rem;
              idx = directIdx;
              break;
            }
            const containerHit = curList.find((f) => rem.startsWith(`${f.name}.`));
            if (!containerHit) break;
            rem = rem.slice(containerHit.name.length + 1);
            if (containerHit.t === 8) curList = containerHit.columns || null;
            else if (containerHit.t === 9) curList = containerHit.children || null;
            else if (containerHit.t === 10) curList = containerHit.choices || null;
            else if (containerHit.t === 7 && containerHit.item) {
              curList =
                containerHit.item.t === 8
                  ? containerHit.item.columns || null
                  : containerHit.item.t === 9
                    ? containerHit.item.children || null
                    : containerHit.item.t === 10
                      ? containerHit.item.choices || null
                      : null;
            } else {
              curList = null;
            }
          }
        }
      }
      if (!arr) {
        errors.push(`未找到父路径「${segs.join(".")}」。`);
        continue;
      }
      if (idx < 0) {
        errors.push(`在「${segs.join(".")}」下未找到字段「${targetName}」。`);
        continue;
      }
      if (op.op === "remove_field") {
        arr.splice(idx, 1);
      } else {
        arr[idx] = { ...arr[idx], ...structuredClone(op.patch) };
      }
      applied++;
    }
  }

  return { next, errors, applied };
}

/** Summarizes a `TemplateDesignDraftIR` concisely for LLM context during multi-turn refinements. */
export function summarizeTemplateDesignIR(ir: TemplateDesignDraftIR): string {
  const lines: string[] = [
    `类型: ${ir.templateType === "1" ? "模板片段 (1)" : "数据模板 (0)"} | 名称: ${ir.templateName} | 可见: ${ir.visibility === "0" ? "公开 (0)" : "私有 (1)"} | 发布同意: ${ir.isConsent === "0" ? "不同意 (0)" : "同意 (1)"}`,
    ...(ir.directoryName || ir.directoryId ? [`模板标签: ${ir.directoryName || ""} (${ir.directoryId || ""})`] : []),
    ...(ir.templateDescription ? [`说明: ${ir.templateDescription}`] : [])
  ];
  const dumpFields = (fields: TemplateDesignFieldIR[], indent: string) => {
    for (const f of fields) {
      const meta: string[] = [`t=${f.t}:${TEMPLATE_WIDGET_LABELS[f.t]}`];
      if (f.r) meta.push("必填");
      if (f.unit) meta.push(`单位=${f.unit}`);
      if (f.t === 3) meta.push(f.rangeMode === 1 ? "误差±" : "范围~");
      if ((f.t === 4 || f.t === 5) && f.multi) meta.push("多选");
      if (f.t === 6 && f.options?.length) meta.push(`选项=[${f.options.slice(0, 6).join("/")}${f.options.length > 6 ? "…" : ""}]`);
      if (f.t === 6 && f.optionGroups?.length) meta.push(`分组=${f.optionGroups.length}`);
      lines.push(`${indent}- ${f.name} (${meta.join(", ")})`);
      if (f.t === 7 && f.item) dumpFields([f.item], `${indent}  `);
      if (f.t === 8 && f.columns) dumpFields(f.columns, `${indent}  `);
      if (f.t === 9 && f.children) dumpFields(f.children, `${indent}  `);
      if (f.t === 10 && f.choices) dumpFields(f.choices, `${indent}  `);
    }
  };
  if (ir.templateType === "1" && ir.templatePart) {
    lines.push(`[templatePart] ${ir.templatePart.label}:`);
    dumpFields(ir.templatePart.fields, "  ");
  } else {
    if (ir.object) {
      lines.push(`[object] ${ir.object.label}:`);
      dumpFields(ir.object.fields, "  ");
    }
    (ir.operations || []).forEach((op, i) => {
      lines.push(`[operations[${i}]] ${op.label}:`);
      dumpFields(op.fields, "  ");
    });
    (ir.results || []).forEach((rs, i) => {
      lines.push(`[results[${i}]] ${rs.label}:`);
      dumpFields(rs.fields, "  ");
    });
  }
  return lines.join("\n");
}

const PURE_NAV_TEMPLATE_RE =
  /^(?:帮我|请|我想|我要|带我)?(?:去往?|前往|跳转(?:到|去)?|切(?:换)?到|打开|进入|回到|返回)\s*[「“"']?(?:模板创建|创建模板|创建数据模板|模板编辑器|模板库|我的模板)[」”"']?(?:页面?|界面|入口)?[。！!]?$/i;

const EXPLICIT_DESIGN_TEMPLATE_RE =
  /(?:(?:新建|创建|生成|设计|制作|构建|起草|仿写|编写|草拟|建一?个|做一?个|弄一?个).{0,20}(?:数据)?模板(?:片段)?|(?:修改|编辑|更新|调整|完善|改一?下).{0,14}(?:我的|已有|现有|这个|该|当前)?(?:私有|公开)?(?:数据)?模板(?:片段)?(?:结构|字段|名称|说明|定义)?|(?:加载|载入|打开).{0,8}(?:当前|已有|我的)?(?:数据)?模板(?:片段)?(?:\s*\d{5,30}\s*)?.{0,12}(?:编辑|修改|调整)|模板片段.{0,8}(?:新建|创建|生成|设计|修改|编辑)|模板设计(?:草案|方案)|基于.{0,16}(?:建|创建|生成|设计).{0,8}模板|参考.{0,16}(?:建|创建|生成|设计).{0,8}模板|建模板|做模板)/i;

const INSPECT_OWN_ASSETS_ONLY_RE =
  /^(?:帮我|请|我想|我要)?(?:查看|查询|列出|查一?下|查不到|看看|搜一?下|找一?下|检索|有哪些|有多少|有没有).{0,12}我(?:名下|刚刚?(?:新建|建|创建)|新建|建|创建|保存)?的/i;

export interface BuiltTemplateSavePayload {
  ok: boolean;
  isUpdate: boolean;
  errors: string[];
  warnings: string[];
  compiled: CompiledTemplateDesignResult;
  payload: Record<string, unknown> | null;
}

/**
 * Builds the verified `TemplatePutVo` JSON payload accepted directly by
 * `POST /dynamics/template/add` (create) and `POST /dynamics/template/update` (edit),
 * matching `index-aAPpeUoH.js` + `TemplatePutVo.class`.
 */
export function buildTemplateSavePayload(
  rawIr: TemplateDesignDraftIR,
  options: CompileTemplateOptions & { statisticScope?: "0" | "1"; hasData?: "t" | "f" } = {}
): BuiltTemplateSavePayload {
  const compiled = compileTemplateDesignIR(rawIr, options);
  const errors = [...compiled.errors];
  const warnings = [...compiled.warnings];
  const norm = compiled.normalizedIr;
  const isUpdate = Boolean(norm.templateId);

  if (norm.templateType === "0" && !norm.directoryId) {
    errors.push("缺少必填项「模板标签」（一级 directoryId），请先在卡片中选择模板标签。");
  }

  if (errors.length > 0 || !compiled.backendEnvelope) {
    return { ok: false, isUpdate, errors, warnings, compiled, payload: null };
  }

  // Public templates always require consent = "1" per platform Step 1 form rule
  const effectiveConsent: "1" | "0" = norm.visibility === "0" ? "1" : norm.isConsent === "0" ? "0" : "1";
  const statisticScope: "0" | "1" | "" =
    norm.templateType === "0" ? (options.statisticScope === "0" ? "0" : "1") : "";

  // Real platform frontend (`index-Bwk5BKzM.js`: `yt("0", "2")`) MUST send `operationType: "2"` and
  // `reviewStatus: "0"`. `TemplateServiceImpl.insertTemplate` / `updateTemplate` call `.equals(...)`
  // and `.isEmpty()` directly on both fields without null guards (omitting them throws NPE -> 500).
  // For private templates (`visibility === "1"`), backend auto-promotes to PASS ("1") + NORMAL ("1").
  const payload: Record<string, unknown> = {
    ...(isUpdate && norm.templateId ? { templateId: norm.templateId } : {}),
    templateName: norm.templateName,
    templateType: norm.templateType,
    templateDescription: norm.templateDescription || "",
    visibility: norm.visibility,
    isConsent: effectiveConsent,
    operationType: "2",
    reviewStatus: "0",
    directoryIds: norm.templateType === "0" && norm.directoryId ? [norm.directoryId] : [],
    templateJson: compiled.backendEnvelope.template,
    statisticScope,
    ...(isUpdate && options.hasData === "t" ? { hasData: "t" } : {})
  };

  return { ok: true, isUpdate, errors: [], warnings, compiled, payload };
}

/** Zero-dependency prompt classifier shared by content script and Supervisor (keeps LangGraph out of content.js). */
export function isExplicitTemplateDesignPrompt(rawPrompt: string): boolean {
  const prompt = String(rawPrompt || "").trim();
  if (!prompt || PURE_NAV_TEMPLATE_RE.test(prompt)) return false;
  if (INSPECT_OWN_ASSETS_ONLY_RE.test(prompt)) return false;
  if (/(?:转成.{0,8}json|转换.{0,10}(?:excel|csv|表格|草稿)|生成.{0,10}(?:json|批量|在线填报|填报)草稿)/i.test(prompt)) {
    return false;
  }
  return EXPLICIT_DESIGN_TEMPLATE_RE.test(prompt);
}

/**
 * Builds verified same-origin platform paths for the post-submit template completion card.
 * Never fabricates a `templateId`; omits query parameters when the real ID is unavailable.
 */
export function buildTemplateCompletedPaths(params: {
  templateType: "0" | "1";
  templateId?: string | null;
  directoryId?: string | null;
}): {
  createDatasetPath: string;
  hasBoundTemplateId: boolean;
  myTemplatesPath: string;
  createTemplatePath: string;
} {
  const cleanTplId =
    typeof params.templateId === "string" && /^\d{6,30}$/.test(params.templateId.trim())
      ? params.templateId.trim()
      : "";
  const cleanDirId =
    typeof params.directoryId === "string" && /^\d{1,30}$/.test(params.directoryId.trim())
      ? params.directoryId.trim()
      : "";

  const qs = new URLSearchParams();
  if (cleanTplId) qs.set("templateId", cleanTplId);
  if (cleanTplId && cleanDirId) qs.set("directoryIds", cleanDirId);
  const queryText = qs.toString();

  return {
    createDatasetPath: `/database-code/create/create-data-set${queryText ? `?${queryText}` : ""}`,
    hasBoundTemplateId: Boolean(cleanTplId),
    myTemplatesPath:
      params.templateType === "1"
        ? "/database-code/user-info/user-template-fragments"
        : "/database-code/user-info/user-template",
    createTemplatePath: "/database-code/create-template-manage"
  };
}

export interface TemplateParentTagOption {
  id: string;
  name: string;
  label: string;
  subKeywords?: string[];
}

export interface CatalogTagTreeNodeLike {
  id?: string;
  name?: string;
  children?: CatalogTagTreeNodeLike[];
}

export function stripTemplateTagSuffix(raw: string): string {
  return String(raw || "")
    .trim()
    .replace(/(?:\s*[-—－]\s*通用)+$/g, "")
    .trim();
}

export function buildTemplateTagMatchTargets(directoryName: string): string[] {
  const base = stripTemplateTagSuffix(directoryName);
  if (!base) return [];
  return [`${base}-通用`, base];
}

export function resolveTopLevelTemplateTagFromTree(params: {
  directoryId?: string | null;
  directoryName?: string | null;
  parentTags: readonly TemplateParentTagOption[];
  catalogTree?: readonly CatalogTagTreeNodeLike[];
}): {
  tag: TemplateParentTagOption;
  mappedFrom: { id?: string; name: string } | null;
} | null {
  const cleanId = typeof params.directoryId === "string" ? params.directoryId.trim() : "";
  const rawName = typeof params.directoryName === "string" ? params.directoryName.trim() : "";
  const cleanName = stripTemplateTagSuffix(rawName);
  const cleanNameLower = cleanName.toLowerCase();
  const pathLeaf = cleanName.includes("/")
    ? stripTemplateTagSuffix(cleanName.split("/").pop() || "").toLowerCase()
    : "";

  const parents = params.parentTags.filter((p) => p.id && p.name);
  const byId = new Map<string, TemplateParentTagOption>();
  const byName = new Map<string, TemplateParentTagOption>();
  for (const p of parents) {
    byId.set(p.id, p);
    byName.set(stripTemplateTagSuffix(p.name).toLowerCase(), p);
  }

  if (cleanId && byId.has(cleanId)) {
    return { tag: byId.get(cleanId)!, mappedFrom: null };
  }
  if (cleanNameLower && byName.has(cleanNameLower)) {
    return { tag: byName.get(cleanNameLower)!, mappedFrom: null };
  }

  const tree = Array.isArray(params.catalogTree) ? params.catalogTree : [];
  if (tree.length === 0) return null;

  const findPath = (
    nodes: readonly CatalogTagTreeNodeLike[],
    predicate: (node: CatalogTagTreeNodeLike) => boolean,
    trail: Array<{ id: string; name: string }> = []
  ): Array<{ id: string; name: string }> | null => {
    for (const node of nodes) {
      const id = String(node.id || "").trim();
      const name = String(node.name || "").trim();
      if (!id || !name) continue;
      const nextTrail = [...trail, { id, name }];
      if (predicate({ id, name })) return nextTrail;
      if (Array.isArray(node.children) && node.children.length > 0) {
        const hit = findPath(node.children, predicate, nextTrail);
        if (hit) return hit;
      }
    }
    return null;
  };

  let matchedTrail: Array<{ id: string; name: string }> | null = null;
  if (cleanId) {
    matchedTrail = findPath(tree, (n) => n.id === cleanId);
  }
  if (!matchedTrail && cleanNameLower) {
    matchedTrail = findPath(tree, (n) => stripTemplateTagSuffix(n.name || "").toLowerCase() === cleanNameLower);
  }
  if (!matchedTrail && pathLeaf && pathLeaf !== cleanNameLower) {
    matchedTrail = findPath(tree, (n) => stripTemplateTagSuffix(n.name || "").toLowerCase() === pathLeaf);
  }
  if (!matchedTrail || matchedTrail.length === 0) return null;

  const leaf = matchedTrail[matchedTrail.length - 1];
  let resolvedParent: TemplateParentTagOption | null = null;
  for (let i = matchedTrail.length - 1; i >= 0; i--) {
    const anc = matchedTrail[i];
    const hit = byId.get(anc.id) || byName.get(stripTemplateTagSuffix(anc.name).toLowerCase());
    if (hit) {
      resolvedParent = hit;
      break;
    }
  }
  if (!resolvedParent && parents.length === 0) {
    const root = matchedTrail[0];
    const baseName = stripTemplateTagSuffix(root.name);
    resolvedParent = { id: root.id, name: baseName, label: `${baseName}-通用` };
  }
  if (!resolvedParent) return null;

  const sameTag =
    resolvedParent.id === leaf.id ||
    stripTemplateTagSuffix(resolvedParent.name).toLowerCase() === stripTemplateTagSuffix(leaf.name).toLowerCase();
  return {
    tag: resolvedParent,
    mappedFrom: sameTag ? null : { id: leaf.id, name: leaf.name }
  };
}
