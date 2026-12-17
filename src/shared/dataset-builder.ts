export type DatasetVisibilityCode = "0" | "1" | "2";
/**
 * Platform dataset `isConsent` encoding (OPPOSITE of template creation!):
 * "0" = 同意审核员查看样例及全部内容数据 (default & forced when dataVisibility !== "2")
 * "1" = 不同意（仅限高值数据 dataVisibility === "2" 时可选）
 */
export type DatasetConsentCode = "0" | "1";

export const DATASET_VISIBILITY_META: Readonly<
  Record<DatasetVisibilityCode, { label: string; shortDesc: string }>
> = Object.freeze({
  "1": { label: "私有", shortDesc: "仅本人/授权可见" },
  "0": { label: "公益", shortDesc: "公开公益共享" },
  "2": { label: "高值", shortDesc: "高价值受控数据" }
});

export interface DatasetCatalogSelection {
  id: string;
  name: string;
  fullPath: string;
}

export interface DatasetProductSelection {
  id: string;
  name: string;
  code: string;
  fullPath: string;
}

export interface DatasetTagSelection {
  tagId: string;
  tagName: string;
  tagTypeId: string;
  typeName: string;
}

export interface DatasetTemplateOption {
  templateId: string;
  templateName: string;
  directoryId: string;
  directoryName?: string;
}

export interface DatasetDesignDraftIR {
  /** Optional existing 19-digit datasetId when editing an existing dataset via `/dataset/update` */
  datasetId?: string;
  /** Existing cover URL preserved when updating an existing dataset */
  cover?: string;
  datasetName: string;
  datasetSummary: string;
  dataVisibility: DatasetVisibilityCode;
  /** "0" = 同意 (forced when dataVisibility !== "2"), "1" = 不同意 */
  isConsent: DatasetConsentCode;
  directoryId: string;
  directoryName: string;
  templateId: string;
  templateName: string;
  catalogItems: DatasetCatalogSelection[];
  industryClassificationItems: DatasetProductSelection[];
  selectedTagsData: DatasetTagSelection[];
  duplicateWarning?: string;
  suggestions?: string[];
}

export interface DatasetValidationResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
  normalized: DatasetDesignDraftIR;
}

export interface ScientificLeafOption {
  id: string;
  name: string;
  fullPath: string;
  rootId: string;
  rootName: string;
}

export interface ProductSelectableOption {
  id: string;
  name: string;
  code: string;
  fullPath: string;
  raw: Record<string, unknown>;
}

export interface DatasetTagTypeGroup {
  tagTypeId: string;
  typeName: string;
  tags: Array<{ tagId: string; tagName: string }>;
}

/**
 * Matches `ScientificClassificationDialog-SdhTt_0o.js`: only leaf nodes (no children) are selectable.
 */
export function flattenSelectableScientificLeaves(
  tree: readonly { id?: string; name?: string; children?: unknown[] }[],
  ancestors: string[] = [],
  root?: { id: string; name: string }
): ScientificLeafOption[] {
  const out: ScientificLeafOption[] = [];
  for (const node of tree) {
    const id = String(node?.id || "").trim();
    const name = String(node?.name || "").trim();
    if (!id || !name) continue;
    const currentRoot = root || { id, name };
    const path = [...ancestors, name];
    const children = Array.isArray(node.children)
      ? (node.children as { id?: string; name?: string; children?: unknown[] }[])
      : [];
    if (children.length === 0) {
      out.push({
        id,
        name,
        fullPath: path.join(" / "),
        rootId: currentRoot.id,
        rootName: currentRoot.name
      });
    } else {
      out.push(...flattenSelectableScientificLeaves(children, path, currentRoot));
    }
  }
  return out;
}

/**
 * Exact selectability predicate from `ProductClassificationDialog-C19QdRmh.js`:
 * `code ? (String(code).match(/\./g) || []).length + 1 > 2 : !(row.children && row.children.length > 0)`
 */
export function isSelectableProductClassificationNode(params: {
  code?: unknown;
  hasChildren: boolean;
}): boolean {
  const code = params.code !== null && params.code !== undefined ? String(params.code).trim() : "";
  if (code) {
    const depth = (code.match(/\./g) || []).length + 1;
    return depth > 2;
  }
  return !params.hasChildren;
}

function readProductNodeLabel(raw: Record<string, unknown>): string {
  for (const key of [
    "productsServices",
    "productService",
    "industryName",
    "industryClassificationName",
    "name",
    "label",
    "title"
  ]) {
    const val = raw[key];
    if (typeof val === "string" && val.trim()) return val.trim();
  }
  return "";
}

export function flattenSelectableProductNodes(
  tree: readonly unknown[],
  ancestors: string[] = []
): ProductSelectableOption[] {
  const out: ProductSelectableOption[] = [];
  for (const item of tree) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const raw = item as Record<string, unknown>;
    const id = raw.id !== null && raw.id !== undefined ? String(raw.id).trim() : "";
    const code =
      raw.code !== null && raw.code !== undefined
        ? String(raw.code).trim()
        : raw.classificationCode !== null && raw.classificationCode !== undefined
          ? String(raw.classificationCode).trim()
          : "";
    const name = readProductNodeLabel(raw);
    const children = Array.isArray(raw.children) ? raw.children : [];
    const nextPath = name ? [...ancestors, name] : ancestors;

    if (id && name && isSelectableProductClassificationNode({ code, hasChildren: children.length > 0 })) {
      out.push({
        id,
        name,
        code,
        fullPath: nextPath.join(" / "),
        raw
      });
    }
    if (children.length > 0) {
      out.push(...flattenSelectableProductNodes(children, nextPath));
    }
  }
  return out;
}

export function normalizeDatasetConsent(
  visibility: DatasetVisibilityCode,
  rawConsent: unknown
): DatasetConsentCode {
  if (visibility !== "2") return "0";
  return String(rawConsent ?? "0") === "1" ? "1" : "0";
}

export function normalizeDatasetVisibility(raw: unknown): DatasetVisibilityCode {
  const s = String(raw ?? "1").trim();
  if (s === "0" || s === "公益") return "0";
  if (s === "2" || s === "高值") return "2";
  return "1";
}

export function normalizeDatasetDraftIR(raw: Partial<DatasetDesignDraftIR>): DatasetValidationResult {
  const datasetName = String(raw.datasetName || "").trim();
  const datasetSummary = String(raw.datasetSummary || "").trim();
  const dataVisibility = normalizeDatasetVisibility(raw.dataVisibility);
  const isConsent = normalizeDatasetConsent(dataVisibility, raw.isConsent);
  const directoryId = String(raw.directoryId || "").trim();
  const directoryName = String(raw.directoryName || "").trim();
  const templateId = String(raw.templateId || "").trim();
  const templateName = String(raw.templateName || "").trim();

  const dedupeByKey = <T>(items: readonly T[] | undefined, keyOf: (x: T) => string): T[] => {
    const out: T[] = [];
    const seen = new Set<string>();
    for (const item of items || []) {
      const k = keyOf(item);
      if (!k || seen.has(k)) continue;
      seen.add(k);
      out.push(item);
    }
    return out;
  };

  const catalogItems = dedupeByKey(
    (raw.catalogItems || [])
      .map((c) => ({
        id: String(c?.id || "").trim(),
        name: String(c?.name || "").trim(),
        fullPath: String(c?.fullPath || c?.name || "").trim()
      }))
      .filter((c) => c.id && c.name),
    (c) => c.id
  );

  const industryClassificationItems = dedupeByKey(
    (raw.industryClassificationItems || [])
      .map((p) => ({
        id: String(p?.id || "").trim(),
        name: String(p?.name || "").trim(),
        code: String(p?.code || "").trim(),
        fullPath: String(p?.fullPath || p?.name || "").trim()
      }))
      .filter((p) => p.id && p.name),
    (p) => p.id
  );

  const selectedTagsData = dedupeByKey(
    (raw.selectedTagsData || [])
      .map((t) => ({
        tagId: String(t?.tagId || "").trim(),
        tagName: String(t?.tagName || "").trim(),
        tagTypeId: String(t?.tagTypeId || "").trim(),
        typeName: String(t?.typeName || "").trim()
      }))
      .filter((t) => t.tagId && t.tagName),
    (t) => t.tagId
  );

  const errors: string[] = [];
  const warnings: string[] = [];

  if (!datasetName) {
    errors.push("缺少必填项「数据集名称」。");
  } else if (Array.from(datasetName).length > 200) {
    errors.push("「数据集名称」不能超过 200 个字符。");
  }
  if (!datasetSummary) {
    errors.push("缺少必填项「数据集摘要」。");
  } else if (Array.from(datasetSummary).length > 500) {
    errors.push("「数据集摘要」不能超过 500 个字符。");
  }
  if (catalogItems.length === 0) {
    errors.push("缺少必填项「科学分类」（需至少选择 1 个叶子节点）。");
  }
  if (industryClassificationItems.length === 0) {
    errors.push("缺少必填项「产品分类」（需至少选择 1 个三级/叶子节点）。");
  }
  if (!directoryId) {
    errors.push("缺少必填项「模板标签」（一级目录 ID）。");
  }
  if (!templateId || !templateName) {
    errors.push("缺少必填项「选择模板」（需包含有效的 templateId 与 templateName）。");
  }
  if (dataVisibility !== "2" && String(raw.isConsent ?? "0") === "1") {
    warnings.push("非「高值」数据集无需限制审核员查看，已按平台规则将 isConsent 自动归为「0（同意）」。");
  }

  const existingDatasetId =
    typeof raw.datasetId === "string" && /^\d{6,30}$/.test(raw.datasetId.trim())
      ? raw.datasetId.trim()
      : "";
  const existingCover = typeof raw.cover === "string" ? raw.cover.trim() : "";

  const normalized: DatasetDesignDraftIR = {
    ...(existingDatasetId ? { datasetId: existingDatasetId } : {}),
    ...(existingCover ? { cover: existingCover } : {}),
    datasetName,
    datasetSummary,
    dataVisibility,
    isConsent,
    directoryId,
    directoryName,
    templateId,
    templateName,
    catalogItems,
    industryClassificationItems,
    selectedTagsData,
    ...(raw.duplicateWarning?.trim() ? { duplicateWarning: raw.duplicateWarning.trim() } : {}),
    ...(Array.isArray(raw.suggestions) && raw.suggestions.length > 0
      ? { suggestions: raw.suggestions.map((s) => String(s || "").trim()).filter(Boolean).slice(0, 4) }
      : {})
  };

  return { ok: errors.length === 0, errors, warnings, normalized };
}

/**
 * Groups selected tags into the platform's expected 2D `tagIds` array (one non-empty array per `tagTypeId`).
 */
export function groupDatasetTagIds(tags: readonly DatasetTagSelection[]): string[][] {
  const byType = new Map<string, string[]>();
  for (const tag of tags) {
    const tid = String(tag.tagId || "").trim();
    if (!tid) continue;
    const groupKey = String(tag.tagTypeId || tag.typeName || "__default__").trim();
    const arr = byType.get(groupKey) || [];
    if (!arr.includes(tid)) arr.push(tid);
    byType.set(groupKey, arr);
  }
  return Array.from(byType.values()).filter((arr) => arr.length > 0);
}

/**
 * Builds the exact JSON payload contract accepted by `POST /dynamics/dataset/save`.
 */
export function buildDatasetSavePayload(params: {
  draft: DatasetDesignDraftIR;
  dataSource: string;
  depId: string;
  deptName: string;
  resolvedCatalogItems?: Record<string, unknown>[];
  resolvedProductItems?: Record<string, unknown>[];
}): Record<string, unknown> {
  const { normalized } = normalizeDatasetDraftIR(params.draft);
  const catalogItems =
    params.resolvedCatalogItems && params.resolvedCatalogItems.length > 0
      ? params.resolvedCatalogItems
      : normalized.catalogItems.map((c) => ({ id: c.id, name: c.name, fullPath: c.fullPath }));
  const industryClassificationItems =
    params.resolvedProductItems && params.resolvedProductItems.length > 0
      ? params.resolvedProductItems
      : normalized.industryClassificationItems.map((p) => ({
          id: p.id,
          name: p.name,
          code: p.code,
          fullPath: p.fullPath
        }));

  return {
    ...(normalized.datasetId ? { datasetId: normalized.datasetId } : {}),
    datasetName: normalized.datasetName,
    datasetSummary: normalized.datasetSummary,
    keywordsArray: [],
    keyword: "",
    cover: normalized.cover || "",
    dataSource: params.dataSource,
    directoryIds: normalized.directoryId ? [normalized.directoryId] : [],
    directoryId: normalized.directoryId,
    catalogId: normalized.catalogItems.map((c) => c.id),
    catalogItems,
    templateId: normalized.templateId,
    templateName: normalized.templateName,
    depId: params.depId,
    deptName: params.deptName,
    tagIds: groupDatasetTagIds(normalized.selectedTagsData),
    selectedTagsData: normalized.selectedTagsData.map((t) => ({
      tagId: t.tagId,
      tagName: t.tagName,
      typeName: t.typeName,
      tagTypeId: t.tagTypeId
    })),
    dataVisibility: normalized.dataVisibility,
    isConsent: normalized.isConsent,
    industryClassificationId: normalized.industryClassificationItems.map((p) => p.id),
    industryClassificationItems
  };
}

export function summarizeDatasetDesignIR(ir: DatasetDesignDraftIR): string {
  const vis = DATASET_VISIBILITY_META[ir.dataVisibility]?.label || ir.dataVisibility;
  const lines = [
    `数据集名称: ${ir.datasetName}`,
    `数据集摘要: ${ir.datasetSummary}`,
    `数据级别: ${vis} (${ir.dataVisibility})${
      ir.dataVisibility === "2" ? ` | 审核员可查看: ${ir.isConsent === "1" ? "不同意 (1)" : "同意 (0)"}` : ""
    }`,
    `模板标签: ${ir.directoryName || ir.directoryId} (${ir.directoryId})`,
    `绑定模板: ${ir.templateName} (${ir.templateId})`,
    `科学分类(叶子): ${ir.catalogItems.map((c) => `${c.fullPath} [${c.id}]`).join("；") || "未选"}`,
    `产品分类(≥3级): ${
      ir.industryClassificationItems.map((p) => `${p.fullPath}${p.code ? ` (${p.code})` : ""} [${p.id}]`).join("；") ||
      "未选"
    }`,
    `数据集标签: ${
      ir.selectedTagsData.map((t) => `${t.typeName ? `${t.typeName}:` : ""}${t.tagName} [${t.tagId}]`).join("、") ||
      "无"
    }`
  ];
  return lines.join("\n");
}

export function buildDatasetCompletedPaths(datasetId?: string | null): {
  uploadDataPath: string;
  hasDatasetId: boolean;
  myDatasetsPath: string;
  createDatasetPath: string;
} {
  const cleanId =
    typeof datasetId === "string" && /^\d{6,30}$/.test(datasetId.trim()) ? datasetId.trim() : "";
  return {
    uploadDataPath: cleanId
      ? `/database-code/create/upload-data?dataset_id=${encodeURIComponent(cleanId)}`
      : "/database-code/create/upload-data",
    hasDatasetId: Boolean(cleanId),
    myDatasetsPath: "/database-code/user-info/data-set",
    createDatasetPath: "/database-code/create/create-data-set"
  };
}

export function buildDatasetDesignPromptFromTemplate(meta: {
  templateId?: string | null;
  templateName?: string;
  directoryId?: string;
  directoryName?: string;
  templateDescription?: string;
  fileName?: string;
}): string {
  const lines = ["请基于以下已选模板与上下文，帮我检索合法的科学分类（叶子节点）、产品分类（≥3级）与可选数据集标签，生成一份规范的「数据集创建草案」卡片："];
  if (meta.templateName || meta.templateId) {
    lines.push(
      `- 绑定模板：${meta.templateName || "（请按 templateId 反查名称）"}${meta.templateId ? `（templateId: ${meta.templateId}）` : ""}`
    );
  }
  if (meta.directoryName || meta.directoryId) {
    lines.push(
      `- 模板标签：${meta.directoryName || "（请按 templateId/directoryId 反查）"}${meta.directoryId ? `（directoryId: ${meta.directoryId}）` : ""}`
    );
  }
  if (meta.templateDescription?.trim()) {
    lines.push(`- 模板说明：${meta.templateDescription.trim()}`);
  }
  if (meta.fileName?.trim()) {
    lines.push(`- 待上传参考文件：${meta.fileName.trim()}`);
  }
  lines.push("数据级别请默认设为「私有 (1)」，待我在卡片里核对修改后再亲自确认创建。");
  return lines.join("\n");
}

const PURE_NAV_DATASET_RE =
  /^(?:帮我|请|我想|我要|带我)?(?:去往?|前往|跳转(?:到|去)?|切(?:换)?到|打开|进入|回到|返回)\s*[「“"']?(?:数据集创建|创建数据集|新建数据集|我的数据集|数据库)[」”"']?(?:页面?|界面|入口)?[。！!]?$/i;

const EXPLICIT_DESIGN_DATASET_RE =
  /(?:(?:新建|创建|生成|设计|建立|起草|建一?个|做一?个|弄一?个).{0,24}数据集(?!\s*的?\s*(?:数据)?模板)|(?:修改|编辑|更新|调整|完善|改一?下).{0,14}(?:我的|已有|现有|这个|该)?数据集(?:的?(?:元信息|信息|名称|摘要|简介|分类|科学分类|产品分类|标签|级别|模板))?(?!\s*的?\s*(?:数据)?模板)|数据集(?!\s*的?\s*(?:数据)?模板).{0,8}(?:新建|创建|建立|起草|草案)|基于.{0,20}(?:建|创建|新建).{0,10}数据集(?!\s*的?\s*(?:数据)?模板)|建数据集|做数据集)/i;

const INSPECT_OWN_DATASETS_ONLY_RE =
  /^(?:帮我|请|我想|我要)?(?:查看|查询|列出|查一?下|查不到|看看|搜一?下|找一?下|检索|有哪些|有多少|有没有).{0,12}我(?:名下|刚刚?(?:新建|建|创建)|新建|建|创建|保存)?的/i;

const REFINE_DATASET_DRAFT_RE =
  /(?:(?:数据集名(?:称)?|数据集摘要|摘要|科学分类|产品分类|产业分类|行业分类|数据级别|审核员(?:可)?查看|数据集标签|绑定模板|选择模板).{0,14}(?:改|换|设|调整|更新|加|增|删|去|补|选)|(?:换绑|改绑|改用|换成|绑定到?).{0,24}(?:私有)?模板|(?:私有)?模板.{0,12}(?:换绑|改绑|绑到?|绑定到?)|(?:用|改用|基于).{0,24}(?:私有)?模板.{0,12}(?:重|改|建|绑|出|生成)|把(?:数据集|级别|它)?(?:改|设)为?(?:公益|私有|高值)|重新生成(?:这?份|这个)?数据集(?:草案)?)/i;

/** Zero-dependency prompt classifier shared across Supervisor and template_design_agent dual mode. */
export function isExplicitDatasetDesignPrompt(rawPrompt: string): boolean {
  const prompt = String(rawPrompt || "").trim();
  if (!prompt || PURE_NAV_DATASET_RE.test(prompt)) return false;
  if (INSPECT_OWN_DATASETS_ONLY_RE.test(prompt)) return false;
  if (/(?:转成.{0,8}json|转换.{0,10}(?:excel|csv|表格|草稿)|生成.{0,10}(?:json|批量|在线填报|填报)草稿)/i.test(prompt)) {
    return false;
  }
  return EXPLICIT_DESIGN_DATASET_RE.test(prompt);
}

export function isRefineDatasetDraftPrompt(rawPrompt: string): boolean {
  const prompt = String(rawPrompt || "").trim();
  if (!prompt || PURE_NAV_DATASET_RE.test(prompt)) return false;
  return REFINE_DATASET_DRAFT_RE.test(prompt);
}
