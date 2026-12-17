import { tool } from "@langchain/core/tools";
import { z } from "zod";
import { formatPageContextForAgent } from "../../shared/agent-control.js";
import type { AgentActionCard, ProviderConfig } from "../../shared/constants.js";
import {
  describeCanvasOperation,
  formatLiveEditorCanvasForAgent,
  isDescendantBlockInSnapshot,
  isLiveEditorCanvasEditPrompt,
  resolveTargetWidgetFromSnapshot,
  validateCanvasFieldTree,
  WIDGET_KEY_TO_TYPE_CODE,
  type CanvasEditBatchCardData,
  type CanvasEditOperation,
  type LiveEditorWidgetNode
} from "../../shared/canvas-ops.js";
import {
  DATASET_VISIBILITY_META,
  flattenSelectableScientificLeaves,
  isExplicitDatasetDesignPrompt,
  isRefineDatasetDraftPrompt,
  normalizeDatasetDraftIR,
  summarizeDatasetDesignIR,
  type DatasetDesignDraftIR,
  type DatasetTagSelection,
  type DatasetTagTypeGroup,
  type DatasetTemplateOption,
  type ProductSelectableOption,
  type ScientificLeafOption
} from "../../shared/dataset-builder.js";
import {
  applyTemplateDesignPatches,
  compileTemplateDesignIR,
  decompilePlatformTemplateToIR,
  DEFAULT_FILE_FORMATS,
  DEFAULT_IMAGE_FORMATS,
  resolveTopLevelTemplateTagFromTree,
  stripTemplateTagSuffix,
  summarizeTemplateDesignIR,
  TEMPLATE_WIDGET_LABELS,
  type CatalogTagTreeNodeLike,
  type CompiledTemplateDesignResult,
  type TemplateDesignDraftIR,
  type TemplateParentTagOption,
  type TemplatePatchOp
} from "../../shared/template-builder.js";
import type { PlatformApiClient } from "../platform-api.js";
import { createClarificationTool } from "./clarify-tools.js";
import { runReActAgentLoop, type ReActRunOptions } from "./llm-factory.js";
import { loadAgentSystemPrompt, loadPrompt } from "./prompt-loader.js";
import type { UploadGraphState, UploadGraphUpdate } from "./state.js";

export interface TemplateTagOption {
  id: string;
  name: string;
  label: string;
  path: string;
}

function toCardTagOptions(tags: readonly TemplateParentTagOption[]): TemplateTagOption[] {
  return tags.map((t) => ({ id: t.id, name: t.name, label: t.label, path: t.name }));
}

function buildDesignCard(
  compiled: CompiledTemplateDesignResult,
  meta: {
    tagOptions: TemplateTagOption[];
    nameCheck: { templateName: string; available: boolean | null; message?: string } | null;
  }
): AgentActionCard {
  const ir = compiled.normalizedIr;
  return {
    kind: "template_design_draft",
    title: ir.templateType === "1" ? `模板片段草案：${ir.templateName}` : `数据模板草案：${ir.templateName}`,
    data: {
      // Compact normalized IR only — content script re-compiles byte-exact backend JSON in <1ms
      ir,
      stats: compiled.stats,
      warnings: compiled.warnings,
      tagOptions: meta.tagOptions.slice(0, 120),
      nameCheck: meta.nameCheck
    }
  };
}

function buildSourceContextSection(state: UploadGraphState): string {
  const parts: string[] = [];
  const src = state.transformSource;
  if (src) {
    const srcName = src.fileName || "reference.json";
    if (src.sourceKind === "json" && src.rawJsonText) {
      const parsedIr = decompilePlatformTemplateToIR(src.rawJsonText, {
        templateName: srcName.replace(/\.json$/i, "").replace(/_\d{15,}$/, "")
      });
      if (parsedIr) {
        parts.push(
          `【用户提供的参考模板 JSON（${srcName}，已去除旧 _id 与 alias）】\n` +
            summarizeTemplateDesignIR(parsedIr)
        );
      } else {
        parts.push(
          `【用户提供的参考 JSON 文件（${srcName}，前 3500 字符）】\n` +
            src.rawJsonText.slice(0, 3500)
        );
      }
    } else if (Array.isArray(src.headers) && src.headers.length > 0) {
      const headersShown = src.headers.slice(0, 160);
      const sampleLines = (src.rows || []).slice(0, 5).map((row, idx) => {
        const picked: Record<string, unknown> = {};
        for (const h of headersShown.slice(0, 60)) {
          const val = row[h];
          if (val !== undefined && val !== null && String(val).trim() !== "") {
            picked[h] = String(val).slice(0, 80);
          }
        }
        return `样例行 ${idx + 1}: ${JSON.stringify(picked)}`;
      });
      parts.push(
        `【用户提供的表格文件（${srcName}，共 ${src.totalRows} 行、${src.headers.length} 列）】\n` +
          `列名（展示前 ${headersShown.length} 列）：${headersShown.join("、")}\n` +
          (sampleLines.length > 0 ? sampleLines.join("\n") : "（无样例数据行）")
      );
    }
  } else if (state.fileReport) {
    const r = state.fileReport;
    const cols = r.fieldSampleNames.slice(0, 150);
    parts.push(
      `【当前文件预检摘要（${r.filename}，类型 ${r.kind}，约 ${r.totalFieldCount ?? cols.length} 个字段）】\n` +
        `模板名提示：${r.templateNameHint || "无"}\n` +
        `图片数：${r.imageCount}，其他附件数：${r.otherBinaryCount}\n` +
        (cols.length > 0 ? `字段/列名：${cols.join("、")}` : "（未提取到列名）")
    );
  }
  return parts.length > 0 ? `${parts.join("\n\n")}\n\n` : "";
}

/**
 * Sub-Agent 5: Template Design & Authoring ReAct Agent (`template_design_agent`).
 * - Supports zero-file natural language prompts, Excel/CSV/reference JSON inference, and pasted screenshots.
 * - Searches public templates (duplicate check), template fragments (reuse), and catalog tags (Step 1 labels).
 * - Compiles compact LLM IR into strictly validated `t = 1..10` platform `JSON解析` envelopes (zero server writes).
 * - Maintains `activeTemplateDraft` for fast multi-turn incremental patch refinements.
 */
function matchKeywordTokens(haystack: string, keyword: string): boolean {
  const tokens = keyword
    .trim()
    .toLowerCase()
    .split(/[\s/、，,]+/)
    .filter(Boolean);
  if (tokens.length === 0) return true;
  const lower = haystack.toLowerCase();
  return tokens.every((t) => lower.includes(t));
}

function buildDatasetDesignCard(
  ir: DatasetDesignDraftIR,
  templateOptions: readonly DatasetTemplateOption[]
): AgentActionCard {
  return {
    kind: "dataset_design_draft",
    title: "数据集创建草案",
    data: {
      ir,
      templateOptions: templateOptions.slice(0, 120)
    }
  };
}

const EXPLICIT_EDIT_EXISTING_ASSET_RE =
  /(修改|编辑|更新|覆盖|调整|改动|变更).{0,8}(原|已有|现有|当前|这个|该|上面|刚才).{0,6}(模板|片段|数据集)|load_existing_(template|dataset)_for_edit/i;

const EXPLICIT_CREATE_NEW_TEMPLATE_RE =
  /(新建|重新创建|另建|另起|创建一个新|创建新|设计一个新|设计新|生成新|做一个新|新增一个|新做一个|不要覆盖|不覆盖|别覆盖).{0,10}(模板|片段|全新|空白)?/i;

const EXPLICIT_CREATE_NEW_DATASET_RE =
  /(新建|重新创建|另建|另起|创建一个新|创建新|设计一个新|设计新|生成新|做一个新|新增一个|新做一个|不要覆盖|不覆盖|别覆盖).{0,10}(数据集|全新|空白)?/i;

export function isExplicitCreateNewAssetPrompt(
  prompt: string,
  kind: "template" | "dataset"
): boolean {
  const text = String(prompt || "").trim();
  if (!text) return false;
  if (EXPLICIT_EDIT_EXISTING_ASSET_RE.test(text)) return false;
  return kind === "dataset"
    ? EXPLICIT_CREATE_NEW_DATASET_RE.test(text)
    : EXPLICIT_CREATE_NEW_TEMPLATE_RE.test(text);
}

async function runDatasetDesignMode(
  state: UploadGraphState,
  deps: {
    api: PlatformApiClient;
    provider: ProviderConfig | null;
    signal?: AbortSignal;
    onTrace?: (msg: string) => void;
    onThinking?: (delta: string) => void;
    onToken?: (delta: string) => void;
    onStreamReset?: () => void;
    createModel?: ReActRunOptions["createModel"];
  }
): Promise<UploadGraphUpdate> {
  const traces: string[] = [];
  const push = (msg: string) => {
    traces.push(msg);
    deps.onTrace?.(msg);
  };

  if (!deps.provider || (!deps.provider.apiKey && !deps.createModel)) {
    return {
      activeAgent: "模板与数据集创建 Agent",
      trace: traces,
      finalReply:
        "智能检索科学/产品分类并生成数据集创建草案需要先配置大模型。请点击右上角 **⚙️ 设置** 配置 OpenAI 兼容模型后再试，也可以直接在平台「创建数据集」页手动填写提交。"
    };
  }

  let cachedParentTags: TemplateParentTagOption[] | null = null;
  let cachedCatalogTree: CatalogTagTreeNodeLike[] = [];
  let cachedLeaves: ScientificLeafOption[] | null = null;
  let cachedProducts: ProductSelectableOption[] | null = null;
  let cachedTemplates: DatasetTemplateOption[] | null = null;
  let cachedTagGroups: DatasetTagTypeGroup[] | null = null;

  const ensureCatalog = async () => {
    if (cachedLeaves === null || cachedParentTags === null) {
      const bundle = await deps.api.getTemplateParentTags().catch(() => ({
        ok: false,
        tags: [] as TemplateParentTagOption[],
        tree: [] as CatalogTagTreeNodeLike[]
      }));
      cachedParentTags = bundle.tags || [];
      cachedCatalogTree = bundle.tree || [];
      cachedLeaves = flattenSelectableScientificLeaves(cachedCatalogTree);
    }
    return {
      parentTags: cachedParentTags,
      tree: cachedCatalogTree,
      leaves: cachedLeaves
    };
  };

  const ensureProducts = async (): Promise<ProductSelectableOption[]> => {
    if (cachedProducts === null) {
      const res = await deps.api.getProductClassificationTree().catch(() => ({
        ok: false,
        options: [] as ProductSelectableOption[]
      }));
      cachedProducts = res.ok ? res.options : [];
    }
    return cachedProducts;
  };

  const ensureTemplates = async (): Promise<DatasetTemplateOption[]> => {
    if (cachedTemplates === null) {
      const [{ parentTags }, dirRes, mineRes] = await Promise.all([
        ensureCatalog(),
        deps.api.getTemplatesByDirectory([]).catch(() => ({
          ok: false,
          templates: [] as DatasetTemplateOption[]
        })),
        deps.api.getUserTemplates({ pageNum: 1, pageSize: 100 }).catch(() => ({
          ok: false,
          templates: [] as Array<{
            templateId: string;
            templateName: string;
            directoryIds?: string[];
            directoryName?: string | null;
            visibility?: string | null;
            reviewStatus?: string | null;
            disableStatus?: string | null;
          }>
        }))
      ]);
      const nameById = new Map(parentTags.map((t) => [t.id, t.name]));
      const byId = new Map<string, DatasetTemplateOption>();
      // Prioritize user's own active private/approved templates first so newly created private templates always show up
      if (mineRes.ok) {
        for (const mt of mineRes.templates) {
          const isPrivate = mt.visibility === "1";
          const isApproved = mt.reviewStatus === "1";
          const isDisabled = mt.disableStatus === "2";
          if (isDisabled) continue;
          if (!isPrivate && !isApproved) continue;
          const dirId = mt.directoryIds?.[0] || "";
          byId.set(mt.templateId, {
            templateId: mt.templateId,
            templateName: mt.templateName,
            directoryId: dirId,
            ...(mt.directoryName || (dirId && nameById.get(dirId))
              ? { directoryName: mt.directoryName || nameById.get(dirId) }
              : {})
          });
        }
      }
      for (const tpl of dirRes.ok ? dirRes.templates : []) {
        if (byId.has(tpl.templateId)) {
          const prev = byId.get(tpl.templateId)!;
          if (!prev.directoryId && tpl.directoryId) prev.directoryId = tpl.directoryId;
          if (!prev.directoryName && (tpl.directoryName || nameById.get(tpl.directoryId))) {
            prev.directoryName = tpl.directoryName || nameById.get(tpl.directoryId);
          }
          continue;
        }
        byId.set(tpl.templateId, {
          ...tpl,
          ...(tpl.directoryId && !tpl.directoryName && nameById.get(tpl.directoryId)
            ? { directoryName: nameById.get(tpl.directoryId) }
            : {})
        });
      }
      cachedTemplates = Array.from(byId.values());
    }
    return cachedTemplates;
  };

  const ensureTagGroups = async (): Promise<DatasetTagTypeGroup[]> => {
    if (cachedTagGroups === null) {
      const res = await deps.api.getDatasetTagTypesTree().catch(() => ({
        ok: false,
        groups: [] as DatasetTagTypeGroup[]
      }));
      cachedTagGroups = res.ok ? res.groups : [];
    }
    return cachedTagGroups;
  };

  const createNewDatasetIntent = isExplicitCreateNewAssetPrompt(state.userPrompt, "dataset");
  let loadedExistingDatasetIdInTurn: string | null = null;
  let currentDatasetDraft: DatasetDesignDraftIR | null = state.activeDatasetDraft
    ? structuredClone(state.activeDatasetDraft)
    : null;
  if (createNewDatasetIntent && currentDatasetDraft?.datasetId) {
    delete currentDatasetDraft.datasetId;
  }
  let latestCard: AgentActionCard | null = null;
  const clarify = createClarificationTool({
    sourceIntent: "design_dataset",
    sourceAgent: "模板与数据集创建 Agent",
    onCard: () => {},
    onTrace: push
  });

  const tools = [
    tool(
      async ({ keyword, rootDirectoryId, limit }) => {
        const { leaves } = await ensureCatalog();
        const cap = Math.min(Math.max(Number(limit) || 25, 1), 50);
        const kw = String(keyword || "").trim();
        const rootId = String(rootDirectoryId || "").trim();
        const scoped = rootId ? leaves.filter((l) => l.rootId === rootId) : leaves;
        const primaryHits = kw ? scoped.filter((l) => matchKeywordTokens(l.fullPath, kw)) : scoped;
        const fallbackHits =
          primaryHits.length === 0 && rootId && kw
            ? leaves.filter((l) => matchKeywordTokens(l.fullPath, kw))
            : primaryHits;
        const finalList = (fallbackHits.length > 0 ? fallbackHits : scoped).slice(0, cap);
        return JSON.stringify({
          ok: true,
          totalLeaves: leaves.length,
          matched: fallbackHits.length,
          items: finalList
        });
      },
      {
        name: "search_scientific_catalog",
        description:
          "只读检索平台「科学分类」可选叶子节点（已过滤非叶子父节点，来自 GET /dynamics/catalogtable/tree）。",
        schema: z.object({
          keyword: z.string().optional().describe("检索关键词，可用空格分隔多个词"),
          rootDirectoryId: z.string().optional().describe("可选一级模板标签 directoryId，优先在该大类下查找"),
          limit: z.number().optional().describe("返回条数上限（默认 25，最大 50）")
        })
      }
    ),
    tool(
      async ({ keyword, limit }) => {
        const products = await ensureProducts();
        const cap = Math.min(Math.max(Number(limit) || 25, 1), 50);
        const kw = String(keyword || "").trim();
        const hits = kw
          ? products.filter((p) => matchKeywordTokens(`${p.code} ${p.fullPath} ${p.name}`, kw))
          : products;
        const finalList = (hits.length > 0 ? hits : products).slice(0, cap).map((p) => ({
          id: p.id,
          code: p.code,
          name: p.name,
          fullPath: p.fullPath
        }));
        return JSON.stringify({
          ok: true,
          totalSelectable: products.length,
          matched: hits.length,
          items: finalList
        });
      },
      {
        name: "search_product_classification",
        description:
          "只读检索平台「产品分类」可选节点（已按点分 code 深度 ≥ 3 或叶子节点过滤，来自 GET /dynamics/classificationCatalogue/getCatalogueTree）。",
        schema: z.object({
          keyword: z.string().optional().describe("产业/行业/产品关键词，支持空格分词"),
          limit: z.number().optional().describe("返回条数上限（默认 25，最大 50）")
        })
      }
    ),
    tool(
      async ({ keyword, templateId, directoryId }) => {
        const templates = await ensureTemplates();
        const wantId = String(templateId || "").trim();
        if (wantId) {
          const exact = templates.find((t) => t.templateId === wantId);
          return JSON.stringify({
            ok: true,
            exactFound: Boolean(exact),
            template: exact || null,
            note: exact
              ? "已确认该模板可用于创建数据集。"
              : "未在可用模板列表中找到该 templateId（若为公开模板，可能仍在审核中，暂无法绑定创建数据集）。",
            totalAvailable: templates.length
          });
        }
        const dir = String(directoryId || "").trim();
        const kw = String(keyword || "").trim();
        let list = dir ? templates.filter((t) => t.directoryId === dir) : templates;
        if (kw) {
          const byKw = list.filter((t) => matchKeywordTokens(`${t.templateName} ${t.directoryName || ""}`, kw));
          list = byKw.length > 0 ? byKw : templates.filter((t) => matchKeywordTokens(t.templateName, kw));
        }
        return JSON.stringify({
          ok: true,
          totalAvailable: templates.length,
          templates: list.slice(0, 30)
        });
      },
      {
        name: "search_dataset_templates",
        description:
          "只读查询「创建数据集」页当前可用的数据模板（已合并本人新建的私有模板 `templateByUser/list` 与全站可用模板 `getTemplateByDirectory`），返回真实 templateId、templateName 与一级 directoryId。",
        schema: z.object({
          templateId: z.string().optional().describe("精确核验指定模板 ID"),
          directoryId: z.string().optional().describe("按一级模板标签 ID 过滤"),
          keyword: z.string().optional().describe("按模板名称关键词检索")
        })
      }
    ),
    tool(
      async ({ datasetId, keyword }) => {
        let targetId = String(datasetId || "").trim();
        if (!targetId && keyword && keyword.trim()) {
          const userDs = await deps.api.getUserDatasets(1, 100);
          if (userDs.ok) {
            const kw = keyword.trim().toLowerCase();
            const hit =
              userDs.datasets.find((d) => d.datasetName.trim().toLowerCase() === kw) ||
              userDs.datasets.find((d) => d.datasetName.toLowerCase().includes(kw));
            if (hit) targetId = hit.datasetId;
          }
        }
        if (!targetId) {
          return JSON.stringify({ ok: false, error: "未找到匹配的已有数据集，请提供精确 datasetId 或数据集名称。" });
        }
        const [detailRes, { leaves }, products, templates, tagGroups] = await Promise.all([
          deps.api.getDatasetDetail(targetId),
          ensureCatalog(),
          ensureProducts(),
          ensureTemplates(),
          ensureTagGroups()
        ]);
        if (!detailRes.ok || !detailRes.detail) {
          return JSON.stringify({ ok: false, error: `未能读取数据集 ${targetId} 详情（${detailRes.code || "NOT_FOUND"}）。` });
        }
        const d = detailRes.detail;
        const leafMap = new Map(leaves.map((l) => [l.id, l]));
        const prodMap = new Map(products.map((p) => [p.id, p]));
        const tagMap = new Map<string, DatasetTagSelection>();
        for (const g of tagGroups) {
          for (const t of g.tags) {
            tagMap.set(t.tagId, { tagId: t.tagId, tagName: t.tagName, tagTypeId: g.tagTypeId, typeName: g.typeName });
          }
        }
        const matchedTpl = d.templateId ? templates.find((t) => t.templateId === d.templateId) : undefined;
        const loadedDraft: DatasetDesignDraftIR = {
          datasetId: d.datasetId,
          ...(d.cover ? { cover: d.cover } : {}),
          datasetName: d.datasetName,
          datasetSummary: d.datasetSummary || "",
          dataVisibility: (d.dataVisibility === "0" || d.dataVisibility === "2" ? d.dataVisibility : "1") as "0" | "1" | "2",
          isConsent: (d.isConsent === "1" ? "1" : "0") as "0" | "1",
          directoryId: matchedTpl?.directoryId || d.directoryIds[0] || "",
          directoryName: matchedTpl?.directoryName || "",
          templateId: d.templateId || "",
          templateName: matchedTpl?.templateName || d.templateName || "",
          catalogItems: d.catalogIds
            .map((cid) => leafMap.get(cid))
            .filter((x): x is ScientificLeafOption => Boolean(x))
            .map((l) => ({ id: l.id, name: l.name, fullPath: l.fullPath })),
          industryClassificationItems: (d.industryClassificationIds || [])
            .map((pid) => prodMap.get(pid))
            .filter((x): x is ProductSelectableOption => Boolean(x))
            .map((p) => ({ id: p.id, name: p.name, code: p.code, fullPath: p.fullPath })),
          selectedTagsData: (d.tagIds || [])
            .map((tid) => tagMap.get(tid))
            .filter((x): x is DatasetTagSelection => Boolean(x))
        };
        currentDatasetDraft = loadedDraft;
        loadedExistingDatasetIdInTurn = d.datasetId;
        push(`[数据集编辑] 已加载已有数据集「${d.datasetName}」（ID: ${d.datasetId}）为待编辑草案。`);
        return JSON.stringify({
          ok: true,
          editMode: true,
          datasetId: d.datasetId,
          datasetName: d.datasetName,
          datasetSummary: d.datasetSummary || "",
          dataVisibility: loadedDraft.dataVisibility,
          isConsent: loadedDraft.isConsent,
          templateId: loadedDraft.templateId,
          templateName: loadedDraft.templateName,
          directoryId: loadedDraft.directoryId,
          catalogIds: loadedDraft.catalogItems.map((c) => c.id),
          productIds: loadedDraft.industryClassificationItems.map((p) => p.id),
          tagIds: loadedDraft.selectedTagsData.map((t) => t.tagId),
          summary: summarizeDatasetDesignIR(loadedDraft)
        });
      },
      {
        name: "load_existing_dataset_for_edit",
        description:
          "只读加载用户已有的某个数据集详情作为待修改草案（设置 datasetId 后，后续 build_dataset_design_draft 将生成编辑保存卡片并调用 /dataset/update）。",
        schema: z.object({
          datasetId: z.string().optional().describe("已有数据集 19 位 ID"),
          keyword: z.string().optional().describe("按数据集名称关键词查找本人已有数据集")
        })
      }
    ),
    tool(
      async ({ keyword }) => {
        const groups = await ensureTagGroups();
        const kw = String(keyword || "").trim();
        if (!kw) {
          return JSON.stringify({ ok: true, groups: groups.slice(0, 20) });
        }
        const filtered = groups
          .map((g) => ({
            ...g,
            tags: g.tags.filter((t) => matchKeywordTokens(`${g.typeName} ${t.tagName}`, kw))
          }))
          .filter((g) => g.tags.length > 0);
        return JSON.stringify({
          ok: true,
          matchedGroups: filtered.length,
          groups: (filtered.length > 0 ? filtered : groups).slice(0, 20)
        });
      },
      {
        name: "list_dataset_tags",
        description: "只读查询可选的「数据集标签」分组树（来自 GET /dynamics/tag-types/tree）。",
        schema: z.object({
          keyword: z.string().optional().describe("可选标签关键词")
        })
      }
    ),
    tool(
      async ({
        datasetId,
        datasetName,
        datasetSummary,
        dataVisibility,
        isConsent,
        directoryId,
        templateId,
        catalogIds,
        productIds,
        tagIds,
        suggestions
      }) => {
        const [{ parentTags, tree, leaves }, products, templates, tagGroups, userDs] = await Promise.all([
          ensureCatalog(),
          ensureProducts(),
          ensureTemplates(),
          ensureTagGroups(),
          deps.api.getUserDatasets(1, 100).catch(() => ({ ok: false, datasets: [] as Array<{ datasetName: string; datasetId: string }> }))
        ]);

        const errors: string[] = [];
        const tplId = String(templateId || currentDatasetDraft?.templateId || "").trim();
        const matchedTpl = templates.find((t) => t.templateId === tplId);
        if (!matchedTpl) {
          errors.push(
            tplId
              ? `templateId="${tplId}" 不在可用模板列表中（公开模板需审核通过后才可选用），请先调用 search_dataset_templates 核验。`
              : "缺少有效 templateId，请先调用 search_dataset_templates 选择模板。"
          );
        }

        const rawDirId = String(matchedTpl?.directoryId || directoryId || currentDatasetDraft?.directoryId || "").trim();
        const resolvedParent = resolveTopLevelTemplateTagFromTree({
          directoryId: rawDirId,
          directoryName: matchedTpl?.directoryName || currentDatasetDraft?.directoryName,
          parentTags,
          catalogTree: tree
        });
        const finalDirId = resolvedParent?.tag.id || rawDirId;
        const finalDirName = resolvedParent?.tag.name || matchedTpl?.directoryName || currentDatasetDraft?.directoryName || "";

        const leafById = new Map(leaves.map((l) => [l.id, l]));
        const wantCatIds = Array.isArray(catalogIds)
          ? catalogIds.map((x) => String(x || "").trim()).filter(Boolean)
          : [];
        const badCatIds = wantCatIds.filter((id) => !leafById.has(id));
        if (badCatIds.length > 0) {
          errors.push(`以下科学分类 ID 不是合法叶子节点：${badCatIds.join("、")}，请改用 search_scientific_catalog 返回的 id。`);
        }
        const catalogItems = wantCatIds
          .map((id) => leafById.get(id))
          .filter((x): x is ScientificLeafOption => Boolean(x))
          .map((l) => ({ id: l.id, name: l.name, fullPath: l.fullPath }));

        const prodById = new Map(products.map((p) => [p.id, p]));
        const wantProdIds = Array.isArray(productIds)
          ? productIds.map((x) => String(x || "").trim()).filter(Boolean)
          : [];
        const badProdIds = wantProdIds.filter((id) => !prodById.has(id));
        if (badProdIds.length > 0) {
          errors.push(`以下产品分类 ID 不符合三级/叶子节点要求：${badProdIds.join("、")}，请改用 search_product_classification 返回的 id。`);
        }
        const industryClassificationItems = wantProdIds
          .map((id) => prodById.get(id))
          .filter((x): x is ProductSelectableOption => Boolean(x))
          .map((p) => ({ id: p.id, name: p.name, code: p.code, fullPath: p.fullPath }));

        const tagById = new Map<string, DatasetTagSelection>();
        for (const g of tagGroups) {
          for (const t of g.tags) {
            tagById.set(t.tagId, {
              tagId: t.tagId,
              tagName: t.tagName,
              tagTypeId: g.tagTypeId,
              typeName: g.typeName
            });
          }
        }
        const selectedTagsData = Array.isArray(tagIds)
          ? tagIds
              .map((id) => tagById.get(String(id || "").trim()))
              .filter((x): x is DatasetTagSelection => Boolean(x))
          : [];

        const cleanName = String(datasetName || "").trim();
        const explicitDatasetId = datasetId !== undefined ? String(datasetId || "").trim() : undefined;
        const canInheritDatasetId =
          explicitDatasetId === undefined &&
          (!createNewDatasetIntent || Boolean(loadedExistingDatasetIdInTurn));
        const editDatasetId =
          explicitDatasetId !== undefined
            ? explicitDatasetId
            : canInheritDatasetId
              ? String(currentDatasetDraft?.datasetId || "").trim()
              : "";
        const dup =
          cleanName && userDs.ok
            ? userDs.datasets.find(
                (d) => d.datasetName.trim() === cleanName && (!editDatasetId || d.datasetId !== editDatasetId)
              )
            : undefined;
        const duplicateWarning = dup
          ? `你名下已存在同名数据集「${dup.datasetName}」（ID: ${dup.datasetId}），建议微调名称以便区分。`
          : undefined;

        const checked = normalizeDatasetDraftIR({
          ...(editDatasetId ? { datasetId: editDatasetId } : {}),
          ...(currentDatasetDraft?.cover ? { cover: currentDatasetDraft.cover } : {}),
          datasetName: cleanName,
          datasetSummary: String(datasetSummary || "").trim(),
          dataVisibility: (dataVisibility ?? currentDatasetDraft?.dataVisibility ?? "1") as "0" | "1" | "2",
          isConsent: (isConsent ?? currentDatasetDraft?.isConsent ?? "0") as "0" | "1",
          directoryId: finalDirId,
          directoryName: finalDirName,
          templateId: matchedTpl?.templateId || tplId,
          templateName: matchedTpl?.templateName || currentDatasetDraft?.templateName || "",
          catalogItems,
          industryClassificationItems,
          selectedTagsData,
          duplicateWarning,
          suggestions
        });

        const allErrors = [...errors, ...checked.errors];
        if (allErrors.length > 0) {
          push(`[数据集草案校验] 未通过（${allErrors.length} 项），等待模型自动修正。`);
          return JSON.stringify({
            ok: false,
            errors: Array.from(new Set(allErrors)),
            warnings: checked.warnings
          });
        }

        currentDatasetDraft = checked.normalized;
        latestCard = buildDatasetDesignCard(checked.normalized, templates);
        const visLabel = DATASET_VISIBILITY_META[checked.normalized.dataVisibility].label;
        push(
          `[数据集草案校验] 校验通过：${checked.normalized.datasetName}（${visLabel} · 绑定「${checked.normalized.templateName}」 · 科学分类 ${checked.normalized.catalogItems.length} 项 · 产品分类 ${checked.normalized.industryClassificationItems.length} 项）。`
        );

        return JSON.stringify({
          ok: true,
          cardAttached: true,
          duplicateWarning: duplicateWarning || null,
          warnings: checked.warnings,
          summary: summarizeDatasetDesignIR(checked.normalized)
        });
      },
      {
        name: "build_dataset_design_draft",
        description:
          "校验并生成「数据集创建草案」交互预览卡。所有 ID 必须来自前述只读检索工具的真实返回值。dataVisibility: 1=私有(默认), 0=公益, 2=高值；isConsent(仅高值有效): 0=同意(默认), 1=不同意。",
        schema: z.object({
          datasetId: z.string().optional().describe("编辑已有数据集时传入其 19 位 ID；新建时留空"),
          datasetName: z.string().min(1).max(200),
          datasetSummary: z.string().min(1).max(500),
          dataVisibility: z.enum(["0", "1", "2"]).optional().describe("1=私有(默认), 0=公益, 2=高值"),
          isConsent: z.enum(["0", "1"]).optional().describe("注意编码：0=同意(默认), 1=不同意(仅 dataVisibility=2 时生效)"),
          directoryId: z.string().optional().describe("一级模板标签 ID"),
          templateId: z.string().min(1).describe("真实可用的模板 ID"),
          catalogIds: z.array(z.string()).min(1).describe("1~3 个科学分类叶子节点 ID"),
          productIds: z.array(z.string()).min(1).describe("1~3 个产品分类（深度≥3/叶子）节点 ID"),
          tagIds: z.array(z.string()).optional().describe("可选数据集标签 tagId 列表"),
          suggestions: z.array(z.string()).max(4).optional().describe("可选后续微调建议")
        })
      }
    ),
    clarify.tool
  ];

  const pageUrl = state.pageState?.url || "";
  let urlTplId = "";
  let urlDirId = "";
  try {
    if (pageUrl) {
      const u = new URL(pageUrl);
      urlTplId = (u.searchParams.get("templateId") || "").trim();
      urlDirId = (u.searchParams.get("directoryIds") || "").split(",")[0]?.trim() || "";
    }
  } catch {
    // ignore malformed url
  }

  const contextLines = [
    formatPageContextForAgent(state.pageState),
    ...(pageUrl.includes("/create/create-data-set") && (urlTplId || urlDirId)
      ? [`创建数据集页 URL 参数：templateId=${urlTplId || "无"}${urlDirId ? `, directoryIds=${urlDirId}` : ""}`]
      : []),
    `平台登录状态：${
      state.authStatus?.authorized
        ? `已登录（${state.authStatus.user?.nickName || state.authStatus.user?.userName || ""}，部门：${state.authStatus.user?.deptName || "默认"}）`
        : "未登录（无法检索分类树与可用模板，请先提示用户登录）"
    }`
  ];
  if (state.activeTemplateDraft) {
    contextLines.push(
      `最近设计的模板：${state.activeTemplateDraft.templateName}（类型=${state.activeTemplateDraft.templateType === "1" ? "模板片段，不可直接建数据集" : "数据模板"}，标签=${state.activeTemplateDraft.directoryName || state.activeTemplateDraft.directoryId || "未知"}${
        state.activeTemplateDraft.templateDescription ? `，说明：${state.activeTemplateDraft.templateDescription}` : ""
      }）`
    );
  }

  const activeDraftSection = currentDatasetDraft
    ? `【当前数据集创建草稿（修改时请保留未改动字段并重新调用 build_dataset_design_draft）】\n${summarizeDatasetDesignIR(currentDatasetDraft)}\n\n`
    : "";
  const sourceDataSection = buildSourceContextSection(state);

  const [systemPrompt, userPrompt] = await Promise.all([
    loadAgentSystemPrompt("template-design-agent/dataset-system.md"),
    loadPrompt("template-design-agent/user.md", {
      contextSummary: contextLines.join("\n"),
      activeDraftSection,
      sourceDataSection,
      userPrompt: state.userPrompt || "请结合当前模板与文件上下文，帮我生成一份数据集创建草案。"
    })
  ]);

  const react = await runReActAgentLoop({
    provider: deps.provider,
    systemPrompt,
    userPrompt,
    userImages: state.userImages,
    history: state.messages,
    tools,
    maxSteps: 8,
    signal: deps.signal,
    createModel: deps.createModel,
    getEarlyStopReply: clarify.getEarlyStopReply,
    getMissingToolNudge: ({ visibleText, calledTools }) => {
      if (latestCard || clarify.getEmittedCard()) return null;
      const phantomDraft =
        /(?:请(?:在|查看)下方(?:的)?(?:数据集)?(?:预览|创建|草案)卡片|点击下方.{0,10}(?:一键直建数据集|去页面填表|保存数据集)|已为你(?:生成|准备好)(?:新版)?数据集(?:创建)?草案)/i.test(
          visibleText
        );
      if (phantomDraft && !calledTools.has("build_dataset_design_draft")) {
        return {
          nudge:
            "【系统纠偏】你刚才在文字中提到了下方数据集预览卡片，但本轮尚未实际调用 build_dataset_design_draft 工具，侧栏没有生成任何草案卡片！请立即调用 build_dataset_design_draft（若关键信息缺失则调用 ask_user_questions），不要只用文字回复。",
          fallbackText:
            "⚠️ 本轮模型未能实际生成数据集创建草案卡片，当前未提交任何数据。请点击下方「重做」按钮重试，或补充数据集名称与绑定模板后再发一次。"
        };
      }
      return null;
    },
    emitter: {
      onTrace: (t) => push(`[数据集创建 ReAct] ${t}`),
      onThinking: deps.onThinking,
      onToken: deps.onToken,
      onStreamReset: deps.onStreamReset
    }
  });

  const clarifyCard = clarify.getEmittedCard();
  const outCards: AgentActionCard[] = [];
  if (latestCard) outCards.push(latestCard);
  if (clarifyCard) outCards.push(clarifyCard);

  return {
    activeAgent: "模板与数据集创建 Agent",
    activeDatasetDraft: currentDatasetDraft,
    cards: outCards,
    trace: traces,
    thinking: react.thinking,
    thinkingDurationMs: react.thinkingDurationMs,
    finalReply: react.text
  };
}

export async function runTemplateDesignAgentNode(
  state: UploadGraphState,
  deps: {
    api: PlatformApiClient;
    provider: ProviderConfig | null;
    signal?: AbortSignal;
    onTrace?: (msg: string) => void;
    onThinking?: (delta: string) => void;
    onToken?: (delta: string) => void;
    onStreamReset?: () => void;
    createModel?: ReActRunOptions["createModel"];
  }
): Promise<UploadGraphUpdate> {
  const onTemplateEditor =
    (state.pageState?.routePath || "").replace(/\/+$/, "") === "/create-template-manage/editor" ||
    (state.pageState?.url || "").includes("/create-template-manage/editor");
  const isLiveCanvasEdit =
    onTemplateEditor &&
    Boolean(state.userPrompt) &&
    isLiveEditorCanvasEditPrompt(
      state.userPrompt,
      Boolean(state.userImages && state.userImages.length > 0)
    );
  const isDatasetMode =
    state.intent === "design_dataset" ||
    (state.intent !== "design_template" &&
      Boolean(state.userPrompt) &&
      (isExplicitDatasetDesignPrompt(state.userPrompt) ||
        (!isLiveCanvasEdit &&
          Boolean(state.activeDatasetDraft) &&
          isRefineDatasetDraftPrompt(state.userPrompt))));
  if (isDatasetMode) {
    return runDatasetDesignMode(state, deps);
  }
  const traces: string[] = [];
  const push = (msg: string) => {
    traces.push(msg);
    deps.onTrace?.(msg);
  };

  let cachedParentTags: TemplateParentTagOption[] | null = null;
  let cachedCatalogTree: CatalogTagTreeNodeLike[] = [];
  let cachedImgFormats: string[] | null = null;
  let cachedFileFormats: string[] | null = null;
  let lastNameCheck: { templateName: string; available: boolean | null; message?: string } | null = null;

  const ensureParentTagBundle = async (): Promise<{
    parentTags: TemplateParentTagOption[];
    cardTags: TemplateTagOption[];
    tree: CatalogTagTreeNodeLike[];
  }> => {
    if (cachedParentTags === null) {
      try {
        const res = await deps.api.getTemplateParentTags();
        cachedParentTags = res.ok ? res.tags : [];
        cachedCatalogTree = res.tree || [];
      } catch {
        cachedParentTags = [];
        cachedCatalogTree = [];
      }
    }
    return {
      parentTags: cachedParentTags,
      cardTags: toCardTagOptions(cachedParentTags),
      tree: cachedCatalogTree
    };
  };

  const ensureTags = async (): Promise<TemplateTagOption[]> => (await ensureParentTagBundle()).cardTags;

  const normalizeDraftTopLevelTag = (
    ir: TemplateDesignDraftIR,
    bundle: { parentTags: TemplateParentTagOption[]; tree: CatalogTagTreeNodeLike[] }
  ): void => {
    if (ir.templateType === "1") return;
    if (ir.directoryName) {
      ir.directoryName = stripTemplateTagSuffix(ir.directoryName);
    }
    if (!ir.directoryId && !ir.directoryName) return;
    const resolved = resolveTopLevelTemplateTagFromTree({
      directoryId: ir.directoryId,
      directoryName: ir.directoryName,
      parentTags: bundle.parentTags,
      catalogTree: bundle.tree
    });
    if (resolved) {
      ir.directoryId = resolved.tag.id;
      ir.directoryName = resolved.tag.name;
      if (resolved.mappedFrom) {
        push(
          `[模板标签归一化] 平台仅支持一级标签，已将子分类「${resolved.mappedFrom.name}」自动映射为「${resolved.tag.label}」（${resolved.tag.id}）。`
        );
      }
    }
  };

  const ensureFormatDicts = async (): Promise<{ imageFormats: readonly string[]; fileFormats: readonly string[] }> => {
    if (cachedImgFormats === null || cachedFileFormats === null) {
      const [imgs, files] = await Promise.all([
        deps.api.getTemplateFormatDict(1).catch(() => []),
        deps.api.getTemplateFormatDict(2).catch(() => [])
      ]);
      cachedImgFormats = imgs;
      cachedFileFormats = files;
    }
    return {
      imageFormats: cachedImgFormats.length > 0 ? cachedImgFormats : DEFAULT_IMAGE_FORMATS,
      fileFormats: cachedFileFormats.length > 0 ? cachedFileFormats : DEFAULT_FILE_FORMATS
    };
  };

  // Offline deterministic fast-path when user supplied a valid platform reference template JSON without configuring an LLM
  if (!deps.provider || (!deps.provider.apiKey && !deps.createModel)) {
    if (state.transformSource?.sourceKind === "json" && state.transformSource.rawJsonText) {
      const refName = state.transformSource.fileName || "reference.json";
      const baseName = `${refName.replace(/\.json$/i, "").replace(/_\d{15,}$/, "")}_副本`;
      const decompiled = decompilePlatformTemplateToIR(state.transformSource.rawJsonText, {
        templateName: baseName,
        visibility: "1",
        isConsent: "1"
      });
      if (decompiled) {
        const [tags, fmts] = await Promise.all([ensureTags(), ensureFormatDicts()]);
        const compiled = compileTemplateDesignIR(decompiled, {
          ...fmts,
          autoRenameDuplicates: true
        });
        if (compiled.ok) {
          push("[模板设计 Agent] 未配置大模型，已直接将参考模板 JSON 去重/去旧 ID 编译为新建草案。");
          return {
            activeAgent: "模板设计与生成 Agent",
            activeTemplateDraft: compiled.normalizedIr,
            cards: [buildDesignCard(compiled, { tagOptions: tags, nameCheck: null })],
            trace: traces,
            finalReply:
              `已从参考模板 \`${refName}\` 剥离旧 \`_id\` 与 \`alias\`，生成了 **${compiled.normalizedIr.templateName}**（默认设为 **私有**，共 ${compiled.stats.leafFields} 个叶子字段）。请核对下方中文结构预览卡，确认后即可一键填入平台编辑器（配置大模型后还可继续用自然语言增删改字段）。`
          };
        }
      }
    }
    return {
      activeAgent: "模板设计与生成 Agent",
      trace: traces,
      finalReply:
        "自动从文字、Excel/CSV 表头或截图设计模板需要先配置大模型。请点击右上角 **⚙️ 设置** 配置 OpenAI 兼容模型后再试；如果你手头已有平台导出的模板 JSON，也可以直接拖入并说「基于此 JSON 新建模板」，无需模型即可剥离旧 ID 生成可导入草案。"
    };
  }

  const createNewTemplateIntent = isExplicitCreateNewAssetPrompt(state.userPrompt, "template");
  let loadedExistingTemplateIdInTurn: string | null = null;
  let currentDraftIr: TemplateDesignDraftIR | null = state.activeTemplateDraft
    ? structuredClone(state.activeTemplateDraft)
    : null;
  if (createNewTemplateIntent && currentDraftIr?.templateId) {
    delete currentDraftIr.templateId;
  }
  let latestCard: AgentActionCard | null = null;
  let canvasEditCard: AgentActionCard | null = null;
  const liveCanvas = state.pageState?.editorCanvas || null;
  const clarify = createClarificationTool({
    sourceIntent: "design_template",
    sourceAgent: "模板设计与生成 Agent",
    onCard: () => {},
    onTrace: push
  });

  // If user just dropped a valid platform reference JSON and no draft is active yet, seed a clean clone reference in memory
  let referenceJsonIr: TemplateDesignDraftIR | null = null;
  if (state.transformSource?.sourceKind === "json" && state.transformSource.rawJsonText) {
    const refName = state.transformSource.fileName || "reference.json";
    referenceJsonIr = decompilePlatformTemplateToIR(state.transformSource.rawJsonText, {
      templateName: `${refName.replace(/\.json$/i, "").replace(/_\d{15,}$/, "")}_新版`
    });
  }

  const tools = [
    tool(
      async ({ keyword, pageSize }) => {
        const size = Math.max(1, Math.min(20, Math.floor(pageSize ?? 8)));
        const res = await deps.api.searchAccessibleTemplates(keyword || "", 1, size, "0");
        return JSON.stringify(
          res.ok
            ? {
                ok: true,
                total: res.total,
                myCount: res.myCount,
                publicCount: res.publicCount,
                templates: res.templates.map((t) => ({
                  templateId: t.templateId,
                  templateName: t.templateName,
                  visibility: t.visibility === "1" ? "私有" : "公开",
                  sourceScope: t.sourceScope || null,
                  reviewStatus: t.reviewStatus || null,
                  description: t.templateDescription || "",
                  objectFields: t.summary.sections.object.slice(0, 8),
                  operationFields: t.summary.sections.operations.slice(0, 8),
                  resultFields: t.summary.sections.results.slice(0, 8)
                }))
              }
            : { ok: false, code: res.code }
        );
      },
      {
        name: "search_similar_templates",
        description:
          "只读合并检索当前账号「我的私有/公开数据模板」与全站公开模板库（templateType=0），用于查重、挑选参考模板或查找本人已有模板。",
        schema: z.object({
          keyword: z.string().describe("核心检索词（如 拉伸 / 骨植入 / xq_test / XRD）"),
          pageSize: z.number().int().min(1).max(20).optional()
        })
      }
    ),
    tool(
      async ({ keyword, pageSize }) => {
        const size = Math.max(1, Math.min(20, Math.floor(pageSize ?? 10)));
        const res = await deps.api.searchAccessibleTemplates(keyword || "", 1, size, "1");
        return JSON.stringify(
          res.ok
            ? {
                ok: true,
                total: res.total,
                fragments: res.templates.map((t) => ({
                  templateId: t.templateId,
                  templateName: t.templateName,
                  visibility: t.visibility === "1" ? "私有" : "公开",
                  sourceScope: t.sourceScope || null,
                  description: t.templateDescription || ""
                }))
              }
            : { ok: false, code: res.code }
        );
      },
      {
        name: "search_template_fragments",
        description: "只读合并检索本人「我的模板片段」与公共「模板片段库」（templateType=1），发现可复用的标准表征/实验片段。",
        schema: z.object({
          keyword: z.string().optional().describe("可选关键词，留空返回常用模板片段列表"),
          pageSize: z.number().int().min(1).max(20).optional()
        })
      }
    ),
    tool(
      async ({ templateId, keyword, templateType }) => {
        let targetId = String(templateId || "").trim();
        let knownOwnedByUser: boolean | null = null;
        if (!targetId && keyword && keyword.trim()) {
          const wantTypes: Array<"0" | "1"> =
            templateType === "0" || templateType === "1" ? [templateType] : ["0", "1"];
          const searches = await Promise.all(
            wantTypes.map((tt) => deps.api.searchAccessibleTemplates(keyword.trim(), 1, 10, tt))
          );
          const merged = searches.flatMap((r) => (r.ok ? r.templates : []));
          if (merged.length > 0) {
            const kw = keyword.trim().toLowerCase();
            const isMine = (t: { sourceScope?: string }) =>
              t.sourceScope === "mine_private" || t.sourceScope === "mine_public";
            const exactMine = merged.find((t) => isMine(t) && t.templateName.trim().toLowerCase() === kw);
            const anyMine = merged.find((t) => isMine(t));
            const exactAny = merged.find((t) => t.templateName.trim().toLowerCase() === kw);
            const picked = exactMine || anyMine || exactAny || merged[0];
            targetId = picked.templateId;
            if (picked.sourceScope) {
              knownOwnedByUser = isMine(picked);
            }
          }
        }
        if (!targetId) {
          return JSON.stringify({ ok: false, error: "未找到匹配的模板或模板片段，请先调用 search_similar_templates 或 search_template_fragments 确认 templateId。" });
        }
        const detail = await deps.api.getTemplateDetail(targetId);
        if (!detail.ok || !detail.template) {
          return JSON.stringify({ ok: false, error: `读取模板 ${targetId} 失败（${detail.code || "NOT_FOUND"}）。` });
        }
        const tpl = detail.template;
        // Verify ownership before binding templateId to /template/update so another user's public
        // template is safely cloned as a new private draft instead of failing or overwriting.
        if (knownOwnedByUser === null) {
          const [mineTpl, mineFrag] = await Promise.all([
            deps.api.getUserTemplates({ pageNum: 1, pageSize: 100 }).catch(() => ({ ok: false, templates: [] })),
            deps.api.getUserFragments({ pageNum: 1, pageSize: 100 }).catch(() => ({ ok: false, fragments: [] }))
          ]);
          if (mineTpl.ok || mineFrag.ok) {
            const myIds = new Set([
              ...(mineTpl.ok ? mineTpl.templates.map((t) => t.templateId) : []),
              ...(mineFrag.ok ? mineFrag.fragments.map((t) => t.templateId) : [])
            ]);
            knownOwnedByUser = myIds.has(tpl.templateId);
          }
        }
        const canEditInPlace = knownOwnedByUser !== false;
        const ir = decompilePlatformTemplateToIR(tpl.rawTemplateJson, {
          ...(canEditInPlace ? { templateId: tpl.templateId } : {}),
          templateName: canEditInPlace ? tpl.templateName : `${tpl.templateName}_副本`,
          templateDescription: tpl.templateDescription || undefined,
          visibility: canEditInPlace ? (tpl.visibility === "0" ? "0" : "1") : "1",
          isConsent: tpl.isConsent === "0" ? "0" : "1",
          directoryId: tpl.directoryIds?.[0],
          directoryName: tpl.directoryName || undefined
        });
        if (!ir) {
          return JSON.stringify({ ok: false, error: `模板「${tpl.templateName}」结构为空或无法反编译。` });
        }
        currentDraftIr = ir;
        if (canEditInPlace) {
          loadedExistingTemplateIdInTurn = tpl.templateId;
          push(`[模板编辑] 已加载本人已有模板「${tpl.templateName}」（ID: ${tpl.templateId}）进入编辑模式。`);
          return JSON.stringify({
            ok: true,
            editMode: true,
            templateId: tpl.templateId,
            templateName: tpl.templateName,
            summary: summarizeTemplateDesignIR(ir),
            hint: "已载入为当前编辑草案（附带 templateId），可直接调用 patch_template_design_draft 局部修改，用户确认后将直调 /template/update 保存。"
          });
        }
        push(`[模板编辑] 「${tpl.templateName}」非本人名下模板，已剥离原 ID 复制为新的私有模板草案。`);
        return JSON.stringify({
          ok: true,
          editMode: false,
          copiedAsNewDraft: true,
          sourceTemplateId: tpl.templateId,
          templateName: ir.templateName,
          summary: summarizeTemplateDesignIR(ir),
          warning: "该模板为其他用户的公开模板，平台不允许直接覆盖修改；已为您复制为新的私有模板草案，可修改后新建保存。"
        });
      },
      {
        name: "load_existing_template_for_edit",
        description:
          "只读加载用户已有的某个模板或模板片段进入「编辑模式」（仅本人模板保留原 templateId；非本人公开模板自动转为新建副本草案）。",
        schema: z.object({
          templateId: z.string().optional().describe("要编辑的模板或片段 19 位 ID"),
          keyword: z.string().optional().describe("按名称关键词查找本人模板或片段"),
          templateType: z.enum(["0", "1"]).optional().describe("可选：'0'=数据模板，'1'=模板片段；不填则同时检索两者")
        })
      }
    ),
    tool(
      async ({ templateId }) => {
        const res = await deps.api.getTemplateDetail(templateId);
        if (!res.ok || !res.template) {
          return JSON.stringify({ ok: false, code: res.code || "NOT_FOUND" });
        }
        const ir = decompilePlatformTemplateToIR(res.template.rawTemplateJson, {
          templateName: res.template.templateName
        });
        if (!ir) {
          return JSON.stringify({
            ok: true,
            templateId: res.template.templateId,
            templateName: res.template.templateName,
            summary: res.template.summary.compactText
          });
        }
        const serialized = JSON.stringify(ir);
        return JSON.stringify({
          ok: true,
          templateId: res.template.templateId,
          templateName: res.template.templateName,
          templateType: ir.templateType,
          ir: serialized.length <= 14_000 ? ir : undefined,
          summary: summarizeTemplateDesignIR(ir).slice(0, 6000),
          truncated: serialized.length > 14_000
        });
      },
      {
        name: "get_template_structure_ir",
        description: "按真实 templateId 获取模板或模板片段的精简 IR 字段结构（已剥离旧 _id 与 alias），便于直接复用或改造。",
        schema: z.object({
          templateId: z.string().describe("真实模板或片段 ID")
        })
      }
    ),
    tool(
      async ({ keyword }) => {
        const { parentTags } = await ensureParentTagBundle();
        const kw = stripTemplateTagSuffix(String(keyword || "")).toLowerCase();
        const matches = parentTags
          .map((t) => {
            const nameHit = !kw || t.name.toLowerCase().includes(kw);
            const subHits = kw
              ? (t.subKeywords || []).filter((s) => s.toLowerCase().includes(kw)).slice(0, 6)
              : [];
            return { tag: t, hit: nameHit || subHits.length > 0, subHits };
          })
          .filter((entry) => entry.hit);
        const list = (matches.length > 0 ? matches : parentTags.map((tag) => ({ tag, subHits: [] as string[] })))
          .slice(0, 40)
          .map(({ tag, subHits }) => ({
            id: tag.id,
            name: tag.name,
            label: tag.label,
            ...(subHits.length > 0 ? { matchedSubCategories: subHits } : {})
          }));
        return JSON.stringify({
          ok: true,
          note: "平台第 1 步「模板标签」仅接受以下一级顶层分类 ID/名称（来自 GET /dynamics/catalogtable/getParent），禁止填写子分类 ID。",
          total: parentTags.length,
          tags: list
        });
      },
      {
        name: "list_template_tags",
        description:
          "查询第 1 步「基础设置」中的平台一级模板标签候选（来自 GET /dynamics/catalogtable/getParent，展示名为“分类名-通用”，支持按子分类关键词反查所属一级标签）。仅数据模板需要，模板片段无需标签。",
        schema: z.object({
          keyword: z.string().optional().describe("可选筛选关键词（可输入细分领域名以反查所属一级标签）")
        })
      }
    ),
    tool(
      async ({ templateName, visibility }) => {
        const vis: "0" | "1" = visibility === "0" ? "0" : "1";
        const res = await deps.api.checkTemplateName(templateName, vis);
        if (res.ok) {
          lastNameCheck = {
            templateName: templateName.trim(),
            available: res.available,
            ...(res.message ? { message: res.message } : {})
          };
        }
        return JSON.stringify(res);
      },
      {
        name: "check_template_name",
        description: "只读检查拟定的模板名称在目标可见范围（1=私有，0=公开）下是否已被占用。",
        schema: z.object({
          templateName: z.string().min(1).max(50),
          visibility: z.enum(["0", "1"]).optional().describe("1=私有（默认），0=公开")
        })
      }
    ),
    tool(
      async ({ draft, cloneFromUploadedReference }) => {
        let candidateIr: TemplateDesignDraftIR | null = null;
        if (cloneFromUploadedReference && referenceJsonIr) {
          const override = draft && typeof draft === "object" ? (draft as Partial<TemplateDesignDraftIR>) : {};
          candidateIr = {
            ...structuredClone(referenceJsonIr),
            ...(override.templateName ? { templateName: override.templateName } : {}),
            ...(override.templateDescription ? { templateDescription: override.templateDescription } : {}),
            ...(override.directoryId ? { directoryId: override.directoryId } : {}),
            ...(override.directoryName ? { directoryName: override.directoryName } : {}),
            ...(override.visibility === "0" || override.visibility === "1" ? { visibility: override.visibility } : {}),
            ...(override.isConsent === "0" || override.isConsent === "1" ? { isConsent: override.isConsent } : {}),
            ...(override.similarTemplates ? { similarTemplates: override.similarTemplates } : {}),
            ...(override.reusedFragments ? { reusedFragments: override.reusedFragments } : {}),
            ...(override.suggestions ? { suggestions: override.suggestions } : {})
          };
        } else if (typeof draft === "string") {
          try {
            candidateIr = JSON.parse(draft) as TemplateDesignDraftIR;
          } catch (err) {
            return JSON.stringify({
              ok: false,
              errors: [`draft JSON 字符串解析失败：${err instanceof Error ? err.message : "INVALID_JSON"}`]
            });
          }
        } else if (draft && typeof draft === "object") {
          candidateIr = draft as TemplateDesignDraftIR;
        }

        if (!candidateIr) {
          return JSON.stringify({ ok: false, errors: ["请提供完整的 draft 对象，或设置 cloneFromUploadedReference=true。"] });
        }
        const hasExplicitTemplateIdField = Object.prototype.hasOwnProperty.call(candidateIr, "templateId");
        const explicitTemplateId =
          typeof candidateIr.templateId === "string" ? candidateIr.templateId.trim() : "";
        if (hasExplicitTemplateIdField && !explicitTemplateId) {
          delete candidateIr.templateId;
        } else if (
          !explicitTemplateId &&
          !cloneFromUploadedReference &&
          currentDraftIr?.templateId &&
          (!createNewTemplateIntent || Boolean(loadedExistingTemplateIdInTurn))
        ) {
          candidateIr = { ...candidateIr, templateId: currentDraftIr.templateId };
        }

        const [tagBundle, fmts] = await Promise.all([ensureParentTagBundle(), ensureFormatDicts()]);
        normalizeDraftTopLevelTag(candidateIr, tagBundle);

        const compiled = compileTemplateDesignIR(candidateIr, fmts);
        if (!compiled.ok) {
          push(`[模板编译器] 校验未通过（${compiled.errors.length} 项），等待模型自动修正。`);
          return JSON.stringify({
            ok: false,
            errors: compiled.errors,
            warnings: compiled.warnings,
            hint: "请根据 errors 修正字段类型、非空区域或嵌套规则后重新调用 build_template_design_draft。"
          });
        }

        currentDraftIr = compiled.normalizedIr;
        const matchedNameCheck =
          lastNameCheck && lastNameCheck.templateName === compiled.normalizedIr.templateName
            ? lastNameCheck
            : null;
        latestCard = buildDesignCard(compiled, { tagOptions: tagBundle.cardTags, nameCheck: matchedNameCheck });
        push(
          `[模板编译器] 编译校验通过：${compiled.normalizedIr.templateName}（共 ${compiled.stats.leafFields} 个叶子字段，${compiled.stats.requiredFields} 个必填，类型 t=${compiled.stats.typesUsed.join(",")}）。`
        );

        return JSON.stringify({
          ok: true,
          cardAttached: true,
          templateName: compiled.normalizedIr.templateName,
          templateType: compiled.normalizedIr.templateType,
          visibility: compiled.normalizedIr.visibility,
          stats: compiled.stats,
          warnings: compiled.warnings
        });
      },
      {
        name: "build_template_design_draft",
        description:
          "将精简模板 IR 编译并按平台「JSON解析」协议严格校验，校验通过后自动挂载中文树状预览卡片。" +
          "draft 结构：{ templateType: '0'|'1', templateName, templateDescription?, directoryId?, directoryName?, visibility: '1'|'0', isConsent: '1'|'0', " +
          "object?: { label: '对象', fields: Field[] }, operations?: [{ label: '操作', fields: Field[] }], results?: [{ label: '结果', fields: Field[] }], " +
          "templatePart?: { label: '模板片段', fields: Field[] }, similarTemplates?: [{ templateId, templateName, note? }], reusedFragments?: [{ templateId, templateName, targetSection? }], suggestions?: string[] }。" +
          "Field：{ name, t: 1..10, r?: boolean, description?, unit?, precision?, rangeMode?: 0|1, multi?: boolean, options?: string[], optionGroups?: [{ name, items }], item?: Field (t=7, item.t!=7), columns?: Field[] (t=8, col.t in 1..6), children?: Field[] (t=9), choices?: Field[] (t=10, choice.t!=10) }。",
        schema: z.object({
          draft: z.union([z.record(z.string(), z.any()), z.string()]).optional(),
          cloneFromUploadedReference: z
            .boolean()
            .optional()
            .describe("若用户上传了完整平台参考模板 JSON 且希望原样克隆再微调，设为 true 可免手抄全部字段")
        })
      }
    ),
    tool(
      async ({ operations, suggestions }) => {
        const base = currentDraftIr || referenceJsonIr;
        if (!base) {
          return JSON.stringify({
            ok: false,
            errors: ["当前会话尚无已有模板草案，请改用 build_template_design_draft 生成首版草案。"]
          });
        }
        const rawOps = Array.isArray(operations) ? (operations as TemplatePatchOp[]) : [];
        const patched = applyTemplateDesignPatches(base, rawOps);
        if (patched.errors.length > 0) {
          return JSON.stringify({ ok: false, applied: patched.applied, errors: patched.errors });
        }
        if (Array.isArray(suggestions)) {
          patched.next.suggestions = suggestions.map((s) => String(s || "").trim()).filter(Boolean).slice(0, 4);
        }

        const [tagBundle, fmts] = await Promise.all([ensureParentTagBundle(), ensureFormatDicts()]);
        normalizeDraftTopLevelTag(patched.next, tagBundle);
        const compiled = compileTemplateDesignIR(patched.next, fmts);
        if (!compiled.ok) {
          return JSON.stringify({ ok: false, errors: compiled.errors, warnings: compiled.warnings });
        }

        currentDraftIr = compiled.normalizedIr;
        const matchedNameCheck =
          lastNameCheck && lastNameCheck.templateName === compiled.normalizedIr.templateName
            ? lastNameCheck
            : null;
        latestCard = buildDesignCard(compiled, { tagOptions: tagBundle.cardTags, nameCheck: matchedNameCheck });
        push(`[模板编译器] 已增量应用 ${patched.applied} 项修改并通过校验（${compiled.stats.leafFields} 个叶子字段）。`);

        return JSON.stringify({
          ok: true,
          cardAttached: true,
          applied: patched.applied,
          stats: compiled.stats,
          warnings: compiled.warnings
        });
      },
      {
        name: "patch_template_design_draft",
        description:
          "对当前模板设计草案执行增量修改并重新编译更新预览卡片。operations 数组元素支持：" +
          "{ op:'update_meta', templateName?, templateDescription?, directoryId?, directoryName?, visibility?, isConsent? } | " +
          "{ op:'add_field', parentPath:'object'|'operations[0]'|'results[0]'|'templatePart'|'operations[0].容器名', field, index? } | " +
          "{ op:'update_field', fieldPath:'operations[0].容器名.字段名', patch:{ r?, unit?, name?, t?, options?, ... } } | " +
          "{ op:'remove_field', fieldPath:'operations[0].容器名.字段名' }。",
        schema: z.object({
          operations: z.array(z.record(z.string(), z.any())).min(1),
          suggestions: z.array(z.string()).max(4).optional()
        })
      }
    ),
    tool(
      async ({ summary, operations }) => {
        if (!onTemplateEditor && !liveCanvas) {
          return JSON.stringify({
            ok: false,
            error: "当前不在第 2 步「模板设计」编辑器页面（/create-template-manage/editor），请改用 patch_template_design_draft 或 build_template_design_draft。"
          });
        }
        const rawOps = Array.isArray(operations) ? operations : [];
        if (rawOps.length === 0) {
          return JSON.stringify({ ok: false, error: "operations 不能为空，请至少提供 1 项画布修改指令。" });
        }

        const validatedOps: CanvasEditOperation[] = [];
        const errors: string[] = [];
        const resolvedTargets: string[] = [];
        const batchDeletedBlockIds = new Set<string>();

        const resolveEffectiveParentNode = (
          parentPath: string,
          parentBlockId?: string
        ): {
          node: LiveEditorWidgetNode | null;
          unwrappedFromArray: boolean;
          sectionId: string | null;
          error?: string;
        } => {
          if (!liveCanvas) return { node: null, unwrappedFromArray: false, sectionId: null };
          let node: LiveEditorWidgetNode | null = null;
          if (parentBlockId) {
            node = liveCanvas.widgets.find((w) => w.blockId === parentBlockId) || null;
          }
          const cleanSegs = String(parentPath || "")
            .trim()
            .replace(/\s*[>→]\s*/g, "/")
            .replace(/\./g, "/")
            .split("/")
            .filter(Boolean);
          const isSingleSeg = cleanSegs.length === 1;
          const head = cleanSegs[0] || "";
          const matchSection = (): string | null => {
            const byExact = liveCanvas.sections.find((s) => s.label === head || s.id === head);
            if (byExact) return byExact.id;
            if (/^object$/i.test(head) || head === "对象") {
              return liveCanvas.sections.find((s) => s.kind === "object")?.id || "object";
            }
            if (/^templatePart$/i.test(head) || head === "模板片段") {
              return liveCanvas.sections.find((s) => s.kind === "templatePart")?.id || "templatePart";
            }
            if (/^operations?(\[\d+\])?$/i.test(head) || head.startsWith("操作")) {
              const m = head.match(/\[(\d+)\]/);
              const idx = m ? Number(m[1]) : 0;
              return (
                liveCanvas.sections.find((s) => s.kind === "operation" && s.index === idx)?.id ||
                liveCanvas.sections.find((s) => s.kind === "operation")?.id ||
                "operation1"
              );
            }
            if (/^results?(\[\d+\])?$/i.test(head) || head.startsWith("结果")) {
              const m = head.match(/\[(\d+)\]/);
              const idx = m ? Number(m[1]) : 0;
              return (
                liveCanvas.sections.find((s) => s.kind === "result" && s.index === idx)?.id ||
                liveCanvas.sections.find((s) => s.kind === "result")?.id ||
                "result1"
              );
            }
            return null;
          };

          if (!node && !isSingleSeg) {
            node = resolveTargetWidgetFromSnapshot(liveCanvas, { path: parentPath });
          }
          if (!node && isSingleSeg) {
            const secId = matchSection();
            if (secId) return { node: null, unwrappedFromArray: false, sectionId: secId };
            node = resolveTargetWidgetFromSnapshot(liveCanvas, { fieldName: head });
          }
          if (!node) {
            return { node: null, unwrappedFromArray: false, sectionId: matchSection() };
          }
          if (node.widgetKey === "array") {
            const innerChild = liveCanvas.widgets.find((w) => w.parentBlockId === node!.blockId) || null;
            if (innerChild && ["table", "container", "shengcheng"].includes(innerChild.widgetKey)) {
              return { node: innerChild, unwrappedFromArray: true, sectionId: innerChild.sectionId };
            }
            return {
              node,
              unwrappedFromArray: false,
              sectionId: node.sectionId,
              error: innerChild
                ? `数组「${node.path}」当前元素为「${innerChild.typeLabel}」，不能再往里拖入子控件；如需把数组元素改为容器/表格/生成器，请对数组元素调用 change_widget_type 或修改父数组的 arrayItemType。`
                : `数组「${node.path}」尚未设置元素类型，请先通过 update_widget_props 的 arrayItemType 选择元素类型。`
            };
          }
          if (!["table", "container", "shengcheng"].includes(node.widgetKey)) {
            return {
              node,
              unwrappedFromArray: false,
              sectionId: node.sectionId,
              error: `「${node.path}」是${node.typeLabel}（叶子控件），不支持往其内部嵌套子控件。`
            };
          }
          return { node, unwrappedFromArray: false, sectionId: node.sectionId };
        };

        for (let i = 0; i < rawOps.length; i++) {
          const item = rawOps[i] as Record<string, unknown>;
          const opKind = String(item?.op || "").trim();
          if (opKind === "delete_widget") {
            const ref = {
              blockId: typeof item.blockId === "string" ? item.blockId.trim() : undefined,
              path: typeof item.path === "string" ? item.path.trim() : undefined,
              fieldName: typeof item.fieldName === "string" ? item.fieldName.trim() : undefined
            };
            const hit = resolveTargetWidgetFromSnapshot(liveCanvas, ref);
            if (liveCanvas && !hit) {
              errors.push(`第 ${i + 1} 项 delete_widget 未在实时画布控件树中找到目标（请核对 blockId 或 path）。`);
              continue;
            }
            if (hit?.isArrayChild) {
              errors.push(
                `组件「${hit.path}」是数组内部绑定元素，不能单独删除；如需换类型请对其调用 change_widget_type 或修改父数组选择器，如需移除请删除父数组本身。`
              );
              continue;
            }
            if (hit && !hit.deletable) {
              errors.push(`组件「${hit.path}」已存在业务数据并被平台锁定，不可删除。`);
              continue;
            }
            if (hit) batchDeletedBlockIds.add(hit.blockId);
            const opObj: CanvasEditOperation = {
              op: "delete_widget",
              ...(hit ? { blockId: hit.blockId, path: hit.path, fieldName: hit.fieldName } : ref),
              ...(typeof item.reason === "string" ? { reason: item.reason } : {})
            };
            validatedOps.push(opObj);
            resolvedTargets.push(describeCanvasOperation(opObj, liveCanvas));
          } else if (opKind === "duplicate_widget") {
            const ref = {
              blockId: typeof item.blockId === "string" ? item.blockId.trim() : undefined,
              path: typeof item.path === "string" ? item.path.trim() : undefined,
              fieldName: typeof item.fieldName === "string" ? item.fieldName.trim() : undefined
            };
            const hit = resolveTargetWidgetFromSnapshot(liveCanvas, ref);
            if (liveCanvas && !hit) {
              errors.push(`第 ${i + 1} 项 duplicate_widget 未在实时画布控件树中找到目标。`);
              continue;
            }
            if (hit?.isArrayChild) {
              errors.push(`组件「${hit.path}」是数组内部唯一元素，平台不支持复制数组元素，如需新增请复制父数组本身。`);
              continue;
            }
            const opObj: CanvasEditOperation = {
              op: "duplicate_widget",
              ...(hit ? { blockId: hit.blockId, path: hit.path, fieldName: hit.fieldName } : ref),
              ...(typeof item.newName === "string" && item.newName.trim() ? { newName: item.newName.trim() } : {}),
              ...(item.props && typeof item.props === "object" ? { props: item.props as Record<string, unknown> } : {}),
              ...(typeof item.reason === "string" ? { reason: item.reason } : {})
            };
            validatedOps.push(opObj);
            resolvedTargets.push(describeCanvasOperation(opObj, liveCanvas));
          } else if (opKind === "update_widget_props") {
            const ref = {
              blockId: typeof item.blockId === "string" ? item.blockId.trim() : undefined,
              path: typeof item.path === "string" ? item.path.trim() : undefined,
              fieldName: typeof item.fieldName === "string" ? item.fieldName.trim() : undefined
            };
            const propsObj = item.props && typeof item.props === "object" ? (item.props as Record<string, unknown>) : null;
            if (!propsObj || Object.keys(propsObj).length === 0) {
              errors.push(`第 ${i + 1} 项 update_widget_props 缺少非空 props 对象。`);
              continue;
            }
            const hit = resolveTargetWidgetFromSnapshot(liveCanvas, ref);
            if (liveCanvas && !hit) {
              errors.push(`第 ${i + 1} 项 update_widget_props 未在实时画布控件树中找到目标。`);
              continue;
            }
            if (propsObj.arrayItemType !== undefined) {
              const arrT = Number(propsObj.arrayItemType);
              if (!Number.isInteger(arrT) || arrT < 1 || arrT > 10 || arrT === 7) {
                errors.push(`第 ${i + 1} 项 update_widget_props 的 arrayItemType=${String(propsObj.arrayItemType)} 无效（必须是 1..6 或 8..10，数组不可嵌套数组）。`);
                continue;
              }
            }
            const opObj: CanvasEditOperation = {
              op: "update_widget_props",
              ...(hit ? { blockId: hit.blockId, path: hit.path, fieldName: hit.fieldName } : ref),
              props: propsObj,
              ...(typeof item.reason === "string" ? { reason: item.reason } : {})
            };
            validatedOps.push(opObj);
            resolvedTargets.push(describeCanvasOperation(opObj, liveCanvas));
          } else if (opKind === "add_widget") {
            const parentPath = String(item.parentPath || "").trim();
            const parentBlockIdVal =
              typeof item.parentBlockId === "string" && item.parentBlockId.trim()
                ? item.parentBlockId.trim()
                : undefined;
            const field = item.field && typeof item.field === "object" ? (item.field as Record<string, unknown>) : null;
            const tVal = Number(field?.t);
            const fName = String(field?.name || "").trim();
            if (!parentPath || !field || !fName || !Number.isInteger(tVal) || tVal < 1 || tVal > 10) {
              errors.push(`第 ${i + 1} 项 add_widget 必须提供 parentPath 与有效 field({ name, t: 1..10 })。`);
              continue;
            }
            const parentInfo = resolveEffectiveParentNode(parentPath, parentBlockIdVal);
            if (parentInfo.error) {
              errors.push(`第 ${i + 1} 项 add_widget 校验失败：${parentInfo.error}`);
              continue;
            }
            const treeErrors = validateCanvasFieldTree(field, {
              parentWidgetKey: parentInfo.node?.widgetKey || null
            });
            if (treeErrors.length > 0) {
              errors.push(`第 ${i + 1} 项 add_widget 违反平台控件/嵌套规则：${treeErrors.join("；")}`);
              continue;
            }
            if (liveCanvas) {
              const targetParentBid = parentInfo.node?.blockId || null;
              const targetSecId = parentInfo.sectionId;
              const duplicateSibling = liveCanvas.widgets.find((w) => {
                if (batchDeletedBlockIds.has(w.blockId)) return false;
                if (w.fieldName.trim() !== fName) return false;
                if (targetParentBid) return w.parentBlockId === targetParentBid;
                return !w.parentBlockId && (!targetSecId || w.sectionId === targetSecId);
              });
              if (duplicateSibling) {
                errors.push(
                  `第 ${i + 1} 项 add_widget 重名冲突：「${parentPath}」下已存在同名字段「${fName}」（[${duplicateSibling.blockId}]），请改用 update_widget_props 修改或更换字段名。`
                );
                continue;
              }
            }
            const posVal = item.position === "start" || item.position === "end" ? item.position : undefined;
            const beforeFieldVal = typeof item.beforeField === "string" && item.beforeField.trim() ? item.beforeField.trim() : undefined;
            const afterFieldVal = typeof item.afterField === "string" && item.afterField.trim() ? item.afterField.trim() : undefined;
            const opObj: CanvasEditOperation = {
              op: "add_widget",
              parentPath,
              ...(parentBlockIdVal ? { parentBlockId: parentBlockIdVal } : {}),
              field: field as unknown as CanvasEditOperation extends { op: "add_widget"; field: infer F } ? F : never,
              ...(typeof item.index === "number" ? { index: item.index } : {}),
              ...(posVal ? { position: posVal } : {}),
              ...(beforeFieldVal ? { beforeField: beforeFieldVal } : {}),
              ...(afterFieldVal ? { afterField: afterFieldVal } : {}),
              ...(typeof item.reason === "string" ? { reason: item.reason } : {})
            };
            validatedOps.push(opObj);
            resolvedTargets.push(describeCanvasOperation(opObj, liveCanvas));
          } else if (opKind === "move_widget") {
            const ref = {
              blockId: typeof item.blockId === "string" ? item.blockId.trim() : undefined,
              path: typeof item.path === "string" ? item.path.trim() : undefined,
              fieldName: typeof item.fieldName === "string" ? item.fieldName.trim() : undefined
            };
            const hit = resolveTargetWidgetFromSnapshot(liveCanvas, ref);
            if (liveCanvas && !hit) {
              errors.push(`第 ${i + 1} 项 move_widget 未在实时画布控件树中找到源组件。`);
              continue;
            }
            if (hit?.isArrayChild) {
              errors.push(`第 ${i + 1} 项 move_widget 无法移动数组内部绑定元素「${hit.path}」，请移动父数组本身。`);
              continue;
            }
            const targetParentPath = String(
              item.targetParentPath || item.parentPath || hit?.sectionLabel || ""
            ).trim();
            if (!targetParentPath) {
              errors.push(`第 ${i + 1} 项 move_widget 必须提供 targetParentPath（如「对象」「操作」「结果」或容器路径）。`);
              continue;
            }
            const targetParentBlockIdVal =
              typeof item.targetParentBlockId === "string" && item.targetParentBlockId.trim()
                ? item.targetParentBlockId.trim()
                : undefined;
            const targetInfo = resolveEffectiveParentNode(targetParentPath, targetParentBlockIdVal);
            if (targetInfo.error) {
              errors.push(`第 ${i + 1} 项 move_widget 目标容器校验失败：${targetInfo.error}`);
              continue;
            }
            if (hit && targetInfo.node) {
              if (isDescendantBlockInSnapshot(liveCanvas, hit.blockId, targetInfo.node.blockId)) {
                errors.push(`第 ${i + 1} 项 move_widget 非法循环：不能将「${hit.path}」移动到自身或其子级「${targetInfo.node.path}」内部。`);
                continue;
              }
              const srcType = WIDGET_KEY_TO_TYPE_CODE[hit.widgetKey] || 1;
              if (targetInfo.node.widgetKey === "table" && srcType > 6) {
                errors.push(`第 ${i + 1} 项 move_widget 违反平台规则：表格「${targetInfo.node.path}」内部仅支持基础/上传控件（1..6），不能移入${TEMPLATE_WIDGET_LABELS[srcType] || hit.typeLabel}「${hit.fieldName}」。`);
                continue;
              }
              if (targetInfo.node.widgetKey === "array" && srcType === 7) {
                errors.push(`第 ${i + 1} 项 move_widget 违反平台规则：数组型内部禁止嵌套数组型。`);
                continue;
              }
              if (targetInfo.node.widgetKey === "shengcheng" && srcType === 10) {
                errors.push(`第 ${i + 1} 项 move_widget 违反平台规则：生成器「${targetInfo.node.path}」内部禁止嵌套生成器型。`);
                continue;
              }
            }
            const posVal = item.position === "start" || item.position === "end" ? item.position : undefined;
            const beforeFieldVal = typeof item.beforeField === "string" && item.beforeField.trim() ? item.beforeField.trim() : undefined;
            const afterFieldVal = typeof item.afterField === "string" && item.afterField.trim() ? item.afterField.trim() : undefined;
            const opObj: CanvasEditOperation = {
              op: "move_widget",
              ...(hit ? { blockId: hit.blockId, path: hit.path, fieldName: hit.fieldName } : ref),
              targetParentPath,
              ...(targetParentBlockIdVal ? { targetParentBlockId: targetParentBlockIdVal } : {}),
              ...(typeof item.index === "number" ? { index: item.index } : {}),
              ...(posVal ? { position: posVal } : {}),
              ...(beforeFieldVal ? { beforeField: beforeFieldVal } : {}),
              ...(afterFieldVal ? { afterField: afterFieldVal } : {}),
              ...(typeof item.reason === "string" ? { reason: item.reason } : {})
            };
            validatedOps.push(opObj);
            resolvedTargets.push(describeCanvasOperation(opObj, liveCanvas));
          } else if (opKind === "change_widget_type") {
            const ref = {
              blockId: typeof item.blockId === "string" ? item.blockId.trim() : undefined,
              path: typeof item.path === "string" ? item.path.trim() : undefined,
              fieldName: typeof item.fieldName === "string" ? item.fieldName.trim() : undefined
            };
            const hit = resolveTargetWidgetFromSnapshot(liveCanvas, ref);
            if (liveCanvas && !hit) {
              errors.push(`第 ${i + 1} 项 change_widget_type 未在实时画布控件树中找到目标。`);
              continue;
            }
            if (hit && !hit.deletable && !hit.isArrayChild) {
              errors.push(`组件「${hit.path}」已存在业务数据并被平台锁定，不可更换类型。`);
              continue;
            }
            const newField =
              item.newField && typeof item.newField === "object" ? (item.newField as Record<string, unknown>) : null;
            const tVal = Number(newField?.t);
            const fName = String(newField?.name || hit?.fieldName || (hit?.isArrayChild ? "元素" : "")).trim();
            if (!newField || !fName || !Number.isInteger(tVal) || tVal < 1 || tVal > 10) {
              errors.push(`第 ${i + 1} 项 change_widget_type 必须提供有效 newField({ name, t: 1..10 })。`);
              continue;
            }
            const parentNode =
              hit?.parentBlockId && liveCanvas
                ? liveCanvas.widgets.find((w) => w.blockId === hit.parentBlockId) || null
                : null;
            const normalizedNewField = { ...newField, name: fName };
            const treeErrors = validateCanvasFieldTree(normalizedNewField, {
              parentWidgetKey: parentNode?.widgetKey || null,
              isArrayItem: Boolean(hit?.isArrayChild)
            });
            if (treeErrors.length > 0) {
              errors.push(`第 ${i + 1} 项 change_widget_type 违反平台控件/嵌套规则：${treeErrors.join("；")}`);
              continue;
            }
            const opObj: CanvasEditOperation = {
              op: "change_widget_type",
              ...(hit ? { blockId: hit.blockId, path: hit.path, fieldName: hit.fieldName } : ref),
              newField: normalizedNewField as unknown as CanvasEditOperation extends {
                op: "change_widget_type";
                newField: infer F;
              }
                ? F
                : never,
              ...(typeof item.reason === "string" ? { reason: item.reason } : {})
            };
            validatedOps.push(opObj);
            resolvedTargets.push(describeCanvasOperation(opObj, liveCanvas));
          } else {
            errors.push(`第 ${i + 1} 项 op="${opKind}" 不受支持。`);
          }
        }

        if (validatedOps.length === 0) {
          return JSON.stringify({ ok: false, errors });
        }

        const batchSummary = String(summary || "").trim() || resolvedTargets.slice(0, 3).join("；");
        if (canvasEditCard && canvasEditCard.kind === "canvas_edit_batch") {
          const prevBatch = canvasEditCard.data as unknown as CanvasEditBatchCardData;
          const mergedOps = [...(Array.isArray(prevBatch.operations) ? prevBatch.operations : []), ...validatedOps];
          const mergedSummary = prevBatch.summary
            ? `${prevBatch.summary}；${batchSummary}`
            : batchSummary;
          const mergedBatch: CanvasEditBatchCardData = {
            ...prevBatch,
            summary: mergedSummary,
            operations: mergedOps
          };
          canvasEditCard = {
            kind: "canvas_edit_batch",
            title: "画布原地直操执行",
            data: mergedBatch as unknown as Record<string, unknown>
          };
        } else {
          const batchData: CanvasEditBatchCardData = {
            batchId: `cvedit_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
            summary: batchSummary,
            operations: validatedOps,
            status: "pending_auto",
            editorType: liveCanvas?.editorType === "1" ? "1" : "0"
          };
          canvasEditCard = {
            kind: "canvas_edit_batch",
            title: "画布原地直操执行",
            data: batchData as unknown as Record<string, unknown>
          };
        }

        // Do NOT optimistically mutate `currentDraftIr` in background before DOM execution completes:
        // the content script reconciles and persists the real post-execution draft after applying edits.
        push(`[画布直操] 已排入 ${validatedOps.length} 项画布原地修改：${batchSummary}`);

        return JSON.stringify({
          ok: true,
          autoExecuteQueued: true,
          operationCount: validatedOps.length,
          targets: resolvedTargets,
          warnings: errors.length > 0 ? errors : undefined,
          note: "已向侧栏下发画布直操指令，侧栏将在本条回复发出后立即在左侧画布实时执行并展示结果卡片。请用预告/触发式口吻（如「正在画布上为你执行……」或「已触发画布操作，请查看下方执行卡片结果」）简要说明即将执行的改动，严禁提前断言「已拖好/已移出」，也切勿再调用 patch_template_design_draft 或 build_template_design_draft。"
        });
      },
      {
        name: "execute_canvas_operations",
        description:
          "【模板编辑器画布拟人化实时直操工具】仅在用户位于 /create-template-manage/editor 时使用，直接以拟人化真实拖拽（数组型通过右侧「选择器」自动挂出内部子块并继续嵌套拖入，不弹 JSON 解析覆盖画布）完成新增、插位、移动排序、换类型、删除、复制与改属性。" +
          "operations 数组元素支持：" +
          "1) { op:'add_widget', parentPath:'对象'|'操作'|'结果'|'结果/体液检测'|'模板片段', parentBlockId?, field:{ name, t:1..10, r?, unit?, precision?, description?, multi?, options?, columns?, children?, item?, choices? }, position?:'start'|'end', beforeField?, afterField?, index? }（支持数组→生成器→表格等多层嵌套，且受表格禁复合/数组禁数组/生成器禁生成器约束）；" +
          "2) { op:'move_widget', blockId?, path?, fieldName?, targetParentPath:'对象'|'操作'|'结果'|'容器路径', targetParentBlockId?, position?:'start'|'end', beforeField?, afterField?, index? }（将已有控件拖拽调整顺序或跨区/进出容器，禁止移入自身后代或违反嵌套规则）；" +
          "3) { op:'change_widget_type', blockId?, path?, fieldName?, newField:{ name, t:1..10, r?, unit?, precision?, options?, ... } }（原地换型，若目标为数组内部元素则通过父数组右侧「选择器」切换）；" +
          "4) { op:'update_widget_props', blockId?, path?, fieldName?, props:{ name?, description?, required?, unit?, precision?, rangeMode?:0|1, multi?, options?:string[], addOptions?:string[], removeOptions?:string[], arrayItemType?:1..6|8..10 } }；" +
          "5) { op:'delete_widget', blockId?, path?, fieldName? }；" +
          "6) { op:'duplicate_widget', blockId?, path?, fieldName?, newName?, props? }。",
        schema: z.object({
          summary: z.string().describe("本次画布修改的一句话中文摘要（如：删除「体液检测 → 提示」）"),
          operations: z.array(z.record(z.string(), z.any())).min(1).max(20)
        })
      }
    ),
    clarify.tool
  ];

  const pageUrl = state.pageState?.url || "";
  const pageHint = pageUrl.includes("/create-template-manage/editor")
    ? "当前位于第 2 步「模板设计」编辑器页"
    : pageUrl.includes("/create-template-manage")
      ? "当前位于第 1 步「基础设置」页面"
      : `当前页面：${pageUrl || "未知"}`;

  const contextSummary = [
    formatPageContextForAgent(state.pageState),
    pageHint,
    `平台登录状态：${state.authStatus?.authorized ? `已登录（${state.authStatus.user?.nickName || state.authStatus.user?.userName || ""}）` : "未登录（无法检索模板库/标签，可先离线生成结构草案）"}`,
    state.userImages && state.userImages.length > 0
      ? `用户附带了 ${state.userImages.length} 张参考截图（请仔细识图提取字段、单位、候选项与分组）`
      : "未附带截图"
  ].join("\n");

  const liveCanvasSection = liveCanvas
    ? `${formatLiveEditorCanvasForAgent(liveCanvas)}\n\n`
    : "";
  const activeDraftSection =
    liveCanvasSection +
    (currentDraftIr
      ? liveCanvas
        ? `【当前模板参考草稿（已在编辑器页，修改画布请仅调 execute_canvas_operations，切勿再调 patch_template_design_draft）】\n${summarizeTemplateDesignIR(currentDraftIr)}\n\n`
        : `【当前模板设计草稿（可直接用 patch_template_design_draft 增量修改）】\n${summarizeTemplateDesignIR(currentDraftIr)}\n\n`
      : "");
  const sourceDataSection = buildSourceContextSection(state);

  const [systemPrompt, userPrompt] = await Promise.all([
    loadAgentSystemPrompt("template-design-agent/system.md"),
    loadPrompt("template-design-agent/user.md", {
      contextSummary,
      activeDraftSection,
      sourceDataSection,
      userPrompt: state.userPrompt || "请根据提供的文件/截图为我设计一个规范的材料数据模板草案。"
    })
  ]);

  const react = await runReActAgentLoop({
    provider: deps.provider,
    systemPrompt,
    userPrompt,
    userImages: state.userImages,
    history: state.messages,
    tools,
    maxSteps: 8,
    signal: deps.signal,
    createModel: deps.createModel,
    getEarlyStopReply: clarify.getEarlyStopReply,
    getMissingToolNudge: ({ visibleText, calledTools }) => {
      if (canvasEditCard || latestCard || clarify.getEmittedCard()) return null;
      const phantomCanvasClaim =
        /(?:正在画布上(?:为你)?执行|正在为你执行以下|已(?:触发|下发)画布|请查看下方(?:的)?(?:执行)?卡片|实际落点与执行结果请查看下方|我已把.{1,24}(?:拖到|拖入|拖出|移到|移至|放回|删除|修改|更换)|已在画布上(?:把|将|完成|新增|删除|移)|已将.{1,24}(?:拖出|拖入|放回|移至|删掉))/i.test(
          visibleText
        );
      const isDirectCanvasEditTurn =
        (onTemplateEditor || Boolean(liveCanvas)) &&
        isLiveEditorCanvasEditPrompt(state.userPrompt, Boolean(state.userImages?.length));
      const looksLikeRefusalOrQuestion =
        /(?:无法|不能|不支持|不允许|禁止|已锁定|请问|请先确认|请告知|需要你先)/.test(visibleText);

      if (
        (onTemplateEditor || Boolean(liveCanvas)) &&
        (phantomCanvasClaim || (isDirectCanvasEditTurn && calledTools.size === 0 && !looksLikeRefusalOrQuestion))
      ) {
        return {
          nudge:
            "【系统纠偏】你刚才只输出了文字而没有实际调用 execute_canvas_operations 工具，导致侧栏没有收到任何画布操作指令！请立即根据上下文中的「当前编辑器实时画布控件树」调用 execute_canvas_operations（传入精确 blockId/path/targetParentPath 与操作数组），或若需用户二选一请调用 ask_user_questions；切勿只口头回复而不调工具。",
          fallbackText:
            "⚠️ 本轮模型未能实际下发画布操作指令，当前画布尚未发生任何改动。请点击下方「重做」按钮重试，或再发一次指令。"
        };
      }

      const phantomDraftClaim =
        /(?:请(?:在|查看)下方(?:的)?(?:预览|模板|草案)卡片|点击下方.{0,10}(?:一键直建|填入页面编辑器|保存模板修改)|已为你(?:生成|准备好)(?:新版)?模板草案)/i.test(
          visibleText
        );
      if (
        phantomDraftClaim &&
        !calledTools.has("build_template_design_draft") &&
        !calledTools.has("patch_template_design_draft")
      ) {
        return {
          nudge:
            "【系统纠偏】你刚才在文字中提到了下方模板预览卡片，但本轮尚未实际调用 build_template_design_draft 或 patch_template_design_draft，侧栏没有生成任何草案卡片！请立即调用工具产出模板草案。",
          fallbackText:
            "⚠️ 本轮模型未能实际生成模板预览卡片，请点击下方「重做」按钮重试。"
        };
      }
      return null;
    },
    emitter: {
      onTrace: (t) => push(`[模板设计 ReAct] ${t}`),
      onThinking: deps.onThinking,
      onToken: deps.onToken,
      onStreamReset: deps.onStreamReset
    }
  });

  // Strictly mutually exclusive: when live canvas edits ran in this turn, NEVER emit a redundant
  // template_design_draft card ("一键直建模板" / "填入页面编辑器微调") below the canvas result card.
  const clarifyCard = clarify.getEmittedCard();
  const outCards: AgentActionCard[] = canvasEditCard
    ? [canvasEditCard]
    : latestCard
      ? [latestCard]
      : [];
  if (clarifyCard) {
    outCards.push(clarifyCard);
  }

  return {
    activeAgent: "模板设计与生成 Agent",
    activeTemplateDraft: currentDraftIr,
    cards: outCards,
    trace: traces,
    thinking: react.thinking,
    thinkingDurationMs: react.thinkingDurationMs,
    finalReply: react.text
  };
}
