import { tool } from "@langchain/core/tools";
import { z } from "zod";
import {
  MATCH_THRESHOLDS,
  UPLOAD_CONFIG,
  type AgentActionCard,
  type BatchMatchItemResult,
  type DatasetCandidate,
  type DatasetMatchTier,
  type FileInspectionReport,
  type ProviderConfig,
  type ValidationIssue
} from "../../shared/constants.js";
import type { ParsedTemplateSummary } from "../../shared/template-schema.js";
import type { PlatformApiClient, PlatformDatasetItem } from "../platform-api.js";
import { createClarificationTool } from "./clarify-tools.js";
import { isRethrowableAgentError, runReActAgentLoop, type ReActRunOptions } from "./llm-factory.js";
import { loadAgentSystemPrompt, loadPrompt } from "./prompt-loader.js";
import type { UploadGraphState, UploadGraphUpdate } from "./state.js";

const MAX_WRITABLE_TEMPLATES_TO_INSPECT = 15;
const TEMPLATE_FETCH_CONCURRENCY = 4;
const MAX_COLUMNS_FOR_LLM = 150;

/**
 * Generic administrative column names that appear across unrelated business/HIS exports
 * and must NOT inflate template schema match scores on their own.
 */
const GENERIC_FIELD_STOPWORDS = new Set([
  "id",
  "no",
  "num",
  "code",
  "name",
  "type",
  "status",
  "state",
  "date",
  "time",
  "remark",
  "remarks",
  "note",
  "notes",
  "memo",
  "desc",
  "description",
  "index",
  "value",
  "unit",
  "flag",
  "version",
  "other",
  "info",
  "data",
  "序号",
  "编号",
  "名称",
  "类型",
  "状态",
  "日期",
  "时间",
  "备注",
  "说明",
  "描述",
  "标记",
  "标志",
  "其他",
  "其它",
  "创建时间",
  "更新时间",
  "修改时间",
  "操作时间",
  "操作人",
  "创建人"
]);

function normFieldToken(raw: string): string {
  return String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/[\s\-_（）()\[\]【】：:\/\\.]+/g, "");
}

function isMeaningfulToken(norm: string): boolean {
  return norm.length >= 2 && !GENERIC_FIELD_STOPWORDS.has(norm);
}

export function classifyMatchTier(score: number): DatasetMatchTier {
  if (score >= MATCH_THRESHOLDS.strong) return "strong";
  if (score >= MATCH_THRESHOLDS.weak) return "weak";
  return "unmatched";
}

function extractLeafFromPath(fieldPath: string): string {
  const parts = String(fieldPath || "")
    .split(".")
    .map((p) => p.replace(/\[\]$/g, "").trim())
    .filter(Boolean);
  return parts[parts.length - 1] || fieldPath;
}

/**
 * Deterministic 0..78 schema overlap scorer comparing up to 300 file headers/fields
 * against a live `templateJson` summary (leaf fields + required field coverage + corpus tokens).
 * Zero overlap strictly returns 0 — NEVER assigns a fake baseline score.
 */
export function computeTemplateSchemaScore(
  fileFields: string[],
  templateSummary: ParsedTemplateSummary | null,
  corpusText: string
): {
  score: number;
  matchedFields: string[];
  missingRequiredFields: string[];
  reasonDetail: string | null;
} {
  const fileRaw = fileFields
    .map((f) => String(f || "").trim())
    .filter(Boolean)
    .slice(0, 300);

  const fileNormAll = new Set<string>();
  const fileMeaningful: Array<{ raw: string; norm: string; leafNorm: string }> = [];
  const seenFileNorm = new Set<string>();

  for (const raw of fileRaw) {
    const norm = normFieldToken(raw);
    const leafNorm = normFieldToken(extractLeafFromPath(raw));
    if (norm) fileNormAll.add(norm);
    if (leafNorm) fileNormAll.add(leafNorm);
    const key = leafNorm || norm;
    if (isMeaningfulToken(key) && !seenFileNorm.has(key)) {
      seenFileNorm.add(key);
      fileMeaningful.push({ raw, norm, leafNorm: key });
    }
  }

  // Fallback corpus-only keyword overlap (0..8 pts; or 0..36 when template detail couldn't be fetched)
  const corpusNorm = normFieldToken(corpusText);
  let corpusHits = 0;
  const corpusMatched: string[] = [];
  if (corpusNorm && fileMeaningful.length > 0) {
    for (const fm of fileMeaningful) {
      if (fm.leafNorm.length >= 2 && corpusNorm.includes(fm.leafNorm)) {
        corpusHits++;
        if (corpusMatched.length < 10) corpusMatched.push(fm.raw);
      }
    }
  }

  if (!templateSummary || (templateSummary.fields.length === 0 && templateSummary.allFieldNames.length === 0)) {
    const fallbackScore = corpusHits >= 2 ? Math.min(36, corpusHits * 12) : corpusHits === 1 ? 8 : 0;
    return {
      score: fallbackScore,
      matchedFields: corpusMatched,
      missingRequiredFields: [],
      reasonDetail:
        corpusHits > 0
          ? `未拉取到模板详情，名称/分类关键词命中 ${corpusHits} 项（${corpusMatched.slice(0, 4).join("、")}）`
          : null
    };
  }

  // Deduplicate meaningful leaf fields in template (ignore structural wrapper containers/tables/generators)
  const leafDefs = templateSummary.fields.filter(
    (f) => f.name !== "[]" && f.apiType !== 8 && f.apiType !== 9 && f.apiType !== 10
  );
  const templateLeafPool: Array<{ label: string; leafNorm: string; pathNorm: string }> = [];
  const seenTplLeaf = new Set<string>();

  for (const f of leafDefs) {
    const ln = normFieldToken(f.name);
    const pn = normFieldToken(f.path);
    if (!isMeaningfulToken(ln) || seenTplLeaf.has(ln)) continue;
    seenTplLeaf.add(ln);
    templateLeafPool.push({ label: f.name, leafNorm: ln, pathNorm: pn });
  }
  if (templateLeafPool.length === 0) {
    for (const name of templateSummary.allFieldNames) {
      const ln = normFieldToken(name);
      if (!isMeaningfulToken(ln) || seenTplLeaf.has(ln)) continue;
      seenTplLeaf.add(ln);
      templateLeafPool.push({ label: name, leafNorm: ln, pathNorm: ln });
    }
  }

  // Also allow top-level section block names (e.g. JSON file reporting block names)
  const matchedFields: string[] = [];
  for (const tplField of templateLeafPool) {
    if (fileNormAll.has(tplField.leafNorm) || fileNormAll.has(tplField.pathNorm)) {
      matchedFields.push(tplField.label);
    }
  }

  // Compute required LEAF coverage (skip pure container/table parents when child required fields exist)
  const reqAll = templateSummary.requiredFields;
  const reqLeaves = reqAll.filter(
    (rp) => !reqAll.some((other) => other !== rp && (other.startsWith(`${rp}.`) || other.startsWith(`${rp}[].`)))
  );
  const missingRequiredFields: string[] = [];
  let matchedReqCount = 0;

  for (const rp of reqLeaves) {
    const pNorm = normFieldToken(rp);
    const lNorm = normFieldToken(extractLeafFromPath(rp));
    if ((pNorm && fileNormAll.has(pNorm)) || (lNorm && fileNormAll.has(lNorm))) {
      matchedReqCount++;
    } else {
      missingRequiredFields.push(rp);
    }
  }

  const matchedCount = matchedFields.length;
  const tplCount = templateLeafPool.length;
  const fileCount = Math.max(1, fileMeaningful.length);

  let fieldPts = 0;
  if (matchedCount === 1 && tplCount >= 3) {
    // Guard against a single accidental word collision in an unrelated wide spreadsheet
    fieldPts = 10;
  } else if (matchedCount > 0 && tplCount > 0) {
    const tplRecall = Math.min(1, matchedCount / Math.min(tplCount, 20));
    const filePrecision = Math.min(1, matchedCount / Math.min(fileCount, 30));
    fieldPts = Math.round(Math.min(1, tplRecall * 0.65 + filePrecision * 0.35) * 48);
  }

  const reqPts =
    reqLeaves.length > 0 && matchedReqCount > 0
      ? Math.round((matchedReqCount / reqLeaves.length) * 22)
      : 0;

  const corpusPts = Math.min(8, corpusHits * 4);
  const totalScore = Math.min(78, fieldPts + reqPts + corpusPts);

  let reasonDetail: string | null = null;
  if (matchedCount > 0 || matchedReqCount > 0) {
    const reqPart =
      reqLeaves.length > 0 ? `，必填项命中 ${matchedReqCount}/${reqLeaves.length}` : "";
    reasonDetail = `真实模板字段命中 ${matchedCount}/${tplCount} 项（${matchedFields.slice(0, 6).join("、")}${matchedCount > 6 ? "…" : ""}）${reqPart}`;
  } else if (corpusHits > 0) {
    reasonDetail = `模板叶字段 0 命中，仅名称/分类词命中 ${corpusHits} 项（${corpusMatched.slice(0, 4).join("、")}）`;
  } else {
    reasonDetail =
      reqLeaves.length > 0
        ? `与模板真实字段 0 命中（缺失 ${reqLeaves.length} 项必填：${missingRequiredFields.slice(0, 5).join("、")}${missingRequiredFields.length > 5 ? "…" : ""}）`
        : "与模板真实字段及数据集名称均无重合";
  }

  return {
    score: totalScore,
    matchedFields: matchedFields.slice(0, 30),
    missingRequiredFields: missingRequiredFields.slice(0, 30),
    reasonDetail
  };
}

async function runPool<T>(items: T[], concurrency: number, fn: (item: T) => Promise<void>): Promise<void> {
  if (items.length === 0) return;
  let cursor = 0;
  const count = Math.max(1, Math.min(concurrency, items.length));
  await Promise.all(
    Array.from({ length: count }, async () => {
      while (true) {
        const idx = cursor++;
        if (idx >= items.length) return;
        await fn(items[idx]);
      }
    })
  );
}

function buildPlatformReadTools(api: PlatformApiClient) {
  return [
    tool(
      async () => {
        const res = await api.getCatalogTree();
        if (!res.ok) return JSON.stringify({ ok: false, code: res.code });
        return JSON.stringify({
          ok: true,
          totalNodes: Object.keys(res.pathById).length,
          samplePaths: Object.entries(res.pathById).slice(0, 30)
        });
      },
      {
        name: "fetch_catalog_tree",
        description: "获取材料平台科学分类树与分类路径映射（只读）。",
        schema: z.object({})
      }
    ),
    tool(
      async ({ catalogId }) => {
        const res = await api.getWritableDatasets(catalogId ? [catalogId] : undefined);
        return JSON.stringify(res);
      },
      {
        name: "fetch_writable_datasets",
        description: "获取当前登录账号在上传页具备写入权限的数据集列表（getDatasetListBy）。",
        schema: z.object({
          catalogId: z.string().optional().describe("可选科学分类 ID")
        })
      }
    ),
    tool(
      async ({ datasetId }) => {
        const res = await api.getDatasetDetail(datasetId);
        return JSON.stringify(res);
      },
      {
        name: "fetch_dataset_detail",
        description: "获取单个数据集详情（含 templateId、catalogId、dataVisibility 等）。",
        schema: z.object({
          datasetId: z.string().describe("数据集数字 ID")
        })
      }
    ),
    tool(
      async ({ templateId }) => {
        const res = await api.getTemplateDetail(templateId);
        return JSON.stringify(
          res.ok && res.template
            ? {
                ok: true,
                templateId: res.template.templateId,
                templateName: res.template.templateName,
                summary: res.template.summary.compactText,
                requiredFields: res.template.summary.requiredFields.slice(0, 40),
                allFieldNames: res.template.summary.allFieldNames.slice(0, 80)
              }
            : res
        );
      },
      {
        name: "fetch_template_detail",
        description: "获取模板详情与结构字段摘要。",
        schema: z.object({
          templateId: z.string().describe("模板数字 ID")
        })
      }
    ),
    tool(
      async ({ keyword }) => {
        const res = await api.searchTemplateWarehouse(keyword || "", 1, 15);
        return JSON.stringify(
          res.ok
            ? {
                ok: true,
                total: res.total,
                templates: res.templates.map((t) => ({
                  templateId: t.templateId,
                  templateName: t.templateName,
                  sections: t.summary.sections
                }))
              }
            : res
        );
      },
      {
        name: "search_platform_templates",
        description: "检索全站模板库（TemplateWarehouse），用于当前账号无匹配数据集时的诊断对照。",
        schema: z.object({
          keyword: z.string().optional().describe("模板名称关键词")
        })
      }
    )
  ];
}

async function scoreDataset(
  item: PlatformDatasetItem,
  report: FileInspectionReport,
  pathById: Record<string, string[]>,
  api: PlatformApiClient,
  dataCountById: Map<string, number>,
  templateSummaryCache: Map<string, ParsedTemplateSummary | null>,
  fetchLiveTemplateSchema: boolean
): Promise<DatasetCandidate> {
  let templateId = item.templateId;
  let templateName = item.templateName;
  let catalogIds = [...item.catalogIds];
  let catalogName = item.catalogName;
  let dataVisibility = item.dataVisibility;
  let reviewStatus = item.reviewStatus;
  let deptName = item.deptName;

  // Enrich writable candidates with live detail when missing templateId/catalogIds/dataVisibility
  if (item.writable && (!templateId || catalogIds.length === 0 || !dataVisibility)) {
    const detailRes = await api.getDatasetDetail(item.datasetId);
    if (detailRes.ok && detailRes.detail) {
      templateId = detailRes.detail.templateId || templateId;
      templateName = detailRes.detail.templateName || templateName;
      if (detailRes.detail.catalogIds.length > 0) catalogIds = detailRes.detail.catalogIds;
      catalogName = detailRes.detail.catalogName || catalogName;
      dataVisibility = detailRes.detail.dataVisibility || dataVisibility;
      reviewStatus = detailRes.detail.reviewStatus || reviewStatus;
      deptName = detailRes.detail.deptName || deptName;
    }
  }

  const catalogPathNames =
    catalogIds.map((cid) => pathById[cid]).find((p) => Array.isArray(p) && p.length > 0) ||
    (catalogName ? [catalogName] : []);

  const dataCount = dataCountById.get(item.datasetId) ?? item.dataCount ?? null;

  let matchType: DatasetCandidate["matchType"] = item.writable ? "unmatched" : "reference-only";
  let score = 0;
  const reasons: string[] = [];
  let matchedFields: string[] = [];
  let missingRequiredFields: string[] = [];

  if (report.datasetId && item.datasetId === report.datasetId) {
    matchType = item.writable ? "exact-dataset-id" : "reference-only";
    score = item.writable ? 100 : 95;
    reasons.push(`与文件中声明的 dataset._id (${report.datasetId}) 精确一致`);
  }
  if (report.templateId && templateId && templateId === report.templateId) {
    if (score < 85) {
      matchType = item.writable ? "exact-template-id" : "reference-only";
      score = item.writable ? 85 : 80;
    }
    reasons.push(`与文件中声明的 template._id (${report.templateId}) 一致`);
  }
  if (report.templateNameHint && templateName && templateName.includes(report.templateNameHint)) {
    if (score < 70) {
      matchType = item.writable ? "filename-template" : "reference-only";
      score = item.writable ? 70 : 65;
    }
    reasons.push(`文件名与绑定模板「${templateName}」名称一致`);
  }

  // Deterministic templateJson schema overlap scoring when no exact ID / filename hit
  if (score === 0) {
    let tplSummary: ParsedTemplateSummary | null = null;
    if (fetchLiveTemplateSchema && templateId) {
      if (templateSummaryCache.has(templateId)) {
        tplSummary = templateSummaryCache.get(templateId) ?? null;
      } else {
        const tplRes = await api.getTemplateDetail(templateId).catch(() => ({ ok: false, template: null }));
        tplSummary = tplRes.ok && tplRes.template ? tplRes.template.summary : null;
        templateSummaryCache.set(templateId, tplSummary);
      }
    }

    const corpus = `${item.datasetName} ${templateName || ""} ${catalogPathNames.join(" ")}`;
    const schemaScore = computeTemplateSchemaScore(report.fieldSampleNames, tplSummary, corpus);
    score = schemaScore.score;
    matchedFields = schemaScore.matchedFields;
    missingRequiredFields = schemaScore.missingRequiredFields;

    if (score >= MATCH_THRESHOLDS.weak) {
      matchType = item.writable ? "semantic" : "reference-only";
    } else {
      matchType = item.writable ? "unmatched" : "reference-only";
    }

    if (schemaScore.reasonDetail) {
      reasons.push(schemaScore.reasonDetail);
    } else {
      reasons.push("与当前数据集名称及绑定模板字段无有效重合");
    }
  }

  if (!item.writable) {
    reasons.push("仅全站只读可见（当前账号无该数据集上传权限）");
  }

  return {
    datasetId: item.datasetId,
    datasetName: item.datasetName,
    templateId,
    templateName,
    catalogIds,
    catalogName,
    catalogPathNames,
    dataVisibility,
    dataCount,
    reviewStatus,
    deptName,
    writable: item.writable,
    matchType,
    matchTier: classifyMatchTier(score),
    score,
    matchedFields: matchedFields.length > 0 ? matchedFields : undefined,
    missingRequiredFields: missingRequiredFields.length > 0 ? missingRequiredFields : undefined,
    reason: reasons.join("；")
  };
}

/**
 * Sub-Agent 2: Dataset & Template Matching Recommendation ReAct Agent.
 * - Strictly deterministic three-tier gating:
 *     strong (>= 70) | weak (40..69) | unmatched (< 40)
 * - Compares up to 300 file headers against real `templateJson` leaf & required fields
 *   (no fake baseline 20-point score for unrelated files!).
 * - When all writable candidates score < 40, halts workflow at `file_inspected` instead of
 *   pushing the user toward `awaiting_dataset_choice`.
 */
export async function runMatchAgentNode(
  state: UploadGraphState,
  deps: {
    api: PlatformApiClient;
    provider: ProviderConfig | null;
    signal?: AbortSignal;
    onTrace?: (msg: string) => void;
    onEarlyCards?: (cards: AgentActionCard[]) => void;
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

  const report = state.fileReport;
  if (!report) {
    return {
      activeAgent: "数据集匹配推荐 Agent",
      trace: traces,
      finalReply: "尚未检测到上传文件，无法匹配推荐数据集。"
    };
  }

  push("[数据集匹配 Agent] 正在拉取科学分类树与当前账号可上传数据集列表...");
  const [catalogRes, writableRes, userDatasetsRes] = await Promise.all([
    deps.api.getCatalogTree(),
    deps.api.getWritableDatasets(),
    deps.api.getUserDatasets(1, 100)
  ]);

  if (!writableRes.ok && writableRes.code === "AUTH_REQUIRED") {
    return {
      activeAgent: "数据集匹配推荐 Agent",
      stage: "failed",
      trace: traces,
      finalReply: "未检测到平台登录态，请先登录材料数据库系统并刷新页面后再试。"
    };
  }

  const pathById = catalogRes.ok ? catalogRes.pathById : {};
  const dataCountById = new Map<string, number>();
  if (userDatasetsRes.ok) {
    for (const row of userDatasetsRes.datasets) {
      if (row.dataCount != null) dataCountById.set(row.datasetId, row.dataCount);
    }
  }

  const templateSummaryCache = new Map<string, ParsedTemplateSummary | null>();
  const writableList = writableRes.datasets;
  const writableScored: DatasetCandidate[] = new Array(writableList.length);

  await runPool(
    writableList.map((ds, idx) => ({ ds, idx })),
    TEMPLATE_FETCH_CONCURRENCY,
    async ({ ds, idx }) => {
      writableScored[idx] = await scoreDataset(
        ds,
        report,
        pathById,
        deps.api,
        dataCountById,
        templateSummaryCache,
        idx < MAX_WRITABLE_TEMPLATES_TO_INSPECT
      );
    }
  );
  writableScored.sort((a, b) => b.score - a.score);

  const topWritable = writableScored[0] || null;
  const topScore = topWritable?.score ?? 0;
  const overallTier: DatasetMatchTier = topWritable ? classifyMatchTier(topScore) : "unmatched";
  const qualifiedWritable = writableScored.filter((c) => c.score >= MATCH_THRESHOLDS.weak);
  const lowScoreWritable = writableScored.filter((c) => c.score < MATCH_THRESHOLDS.weak);

  const referenceMatches: DatasetCandidate[] = [];

  // Permission split fallback: if current account has no strong writable match (< 70), consult platform library
  if (overallTier !== "strong") {
    push("[数据集匹配 Agent] 当前账号可上传列表未强匹配，补查全站公开数据库用于权限与归属对照...");
    const passedRes = await deps.api.getPlatformPassedDatasets(1, 50);
    if (passedRes.ok) {
      for (const pubDs of passedRes.datasets) {
        if (writableScored.some((w) => w.datasetId === pubDs.datasetId)) continue;
        const candidate = await scoreDataset(
          pubDs,
          report,
          pathById,
          deps.api,
          dataCountById,
          templateSummaryCache,
          false
        );
        if (candidate.score >= 65) {
          referenceMatches.push(candidate);
        }
      }
      referenceMatches.sort((a, b) => b.score - a.score);
    }
  }

  const skippedTemplateInspectCount = Math.max(
    0,
    writableList.length - MAX_WRITABLE_TEMPLATES_TO_INSPECT
  );

  // Check template filename consistency against top qualified writable candidate
  const primaryDataFilename = report.jsonFilename || report.excelFilename || report.csvFilename || null;
  if (topWritable && topWritable.score >= MATCH_THRESHOLDS.weak && primaryDataFilename && topWritable.templateName) {
    const baseName = primaryDataFilename.split("/").pop() || primaryDataFilename;
    if (!baseName.includes(topWritable.templateName)) {
      push(
        `[数据集匹配 Agent] 提醒：主数据文件 ${primaryDataFilename} 未包含模板名「${topWritable.templateName}」，平台解析可能无法识别。`
      );
    }
  }

  const allCandidates = [...qualifiedWritable.slice(0, 5), ...referenceMatches.slice(0, 3)];
  const totalColCount = report.totalFieldCount ?? report.fieldSampleNames.length;
  const skippedTplTraceNote =
    skippedTemplateInspectCount > 0
      ? `（账号共 ${writableList.length} 个可写数据集，仅对前 ${MAX_WRITABLE_TEMPLATES_TO_INSPECT} 个拉取 templateJson 做真实字段打分，其余 ${skippedTemplateInspectCount} 个仅参与 ID/文件名/名称词比对）`
      : "";
  push(
    `[数据集匹配 Agent] 匹配完成（已比对 ${report.fieldSampleNames.length}/${totalColCount} 列）：档位=${overallTier}，最高分=${topScore}（阈值：强≥${MATCH_THRESHOLDS.strong} / 弱≥${MATCH_THRESHOLDS.weak}），达标可写=${qualifiedWritable.length}，低分拦截=${lowScoreWritable.length}，全站对照=${referenceMatches.length}${skippedTplTraceNote}。`
  );

  // Build deterministic tier & full column summary for LLM (strictly no patient values)
  const skippedTplPromptNote =
    skippedTemplateInspectCount > 0
      ? `\n注意：当前账号共有 ${writableList.length} 个可上传数据集，本次仅拉取前 ${MAX_WRITABLE_TEMPLATES_TO_INSPECT} 个模板的完整 templateJson 做字段重合度打分，其余 ${skippedTemplateInspectCount} 个仅做了精确 ID / 文件名 / 名称关键词比对；请在回复中客观提醒用户这一点。`
      : "";
  const matchTierSummary =
    (overallTier === "strong"
      ? `强匹配（最高 ${topScore} 分 ≥ ${MATCH_THRESHOLDS.strong}）：可直接推荐用户在卡片点击「选用并切换批量上传」（一步自动填充原页并切换批量上传，直达最终确认卡）。`
      : overallTier === "weak"
        ? `弱匹配（最高 ${topScore} 分，位于 ${MATCH_THRESHOLDS.weak}~${MATCH_THRESHOLDS.strong - 1}）：字段仅部分重合，请重点指出命中字段与缺失必填项，建议人工核对后决定（表格可先点「AI 转换草稿」）。`
        : writableScored.length > 0
          ? `未匹配（已触发阈值拦截：最高 ${topScore} 分 < ${MATCH_THRESHOLDS.weak}）：当前账号下 ${writableScored.length} 个可上传数据集均未达标！系统已暂停推荐上传并折叠手动指定入口。请直接给出“不匹配、已暂停推荐”的结论，**禁止**诱导用户点击下一步上传。`
          : `无可用数据集：当前登录账号下没有任何可上传数据集（getDatasetListBy 为空）。`) + skippedTplPromptNote;

  const llmCols = report.fieldSampleNames.slice(0, MAX_COLUMNS_FOR_LLM);
  const allColumnsSection =
    llmCols.length > 0
      ? `\n【文件列名/字段清单（共 ${totalColCount} 列，展示前 ${llmCols.length} 列，确定性打分已覆盖前 ${report.fieldSampleNames.length} 列）】\n${llmCols.join("、")}${totalColCount > llmCols.length ? ` …（另余 ${totalColCount - llmCols.length} 列）` : ""}\n`
      : "";

  const hasUserNote = Boolean(state.userPrompt && state.userPrompt.trim().length > 0);
  const hasUserImages = Array.isArray(state.userImages) && state.userImages.length > 0;
  const canFastSkipLlm =
    Boolean(topWritable) &&
    (topWritable!.matchType === "exact-dataset-id" || topWritable!.matchType === "exact-template-id") &&
    topScore >= 85 &&
    report.blockingIssues.length === 0 &&
    !hasUserNote &&
    !hasUserImages;

  const cardTitle =
    overallTier === "strong"
      ? "推荐数据集（一步联动原页并切批量上传）"
      : overallTier === "weak"
        ? "弱匹配候选（请人工核对后再选择）"
        : writableScored.length > 0
          ? "未匹配到合适数据集（已暂停推荐）"
          : "当前账号暂无可上传数据集";

  const recCard: AgentActionCard = {
    kind: "dataset_recommendations",
    title: cardTitle,
    data: {
      matchTier: overallTier,
      topScore,
      thresholds: MATCH_THRESHOLDS,
      defaultSampleMode: state.sampleMode || state.pageState?.sampleMode || "0",
      skippedLlmFastPath: canFastSkipLlm,
      inspectedFieldCount: report.fieldSampleNames.length,
      totalFieldCount: totalColCount,
      totalWritableCount: writableList.length,
      inspectedTemplateLimit: MAX_WRITABLE_TEMPLATES_TO_INSPECT,
      skippedTemplateInspectCount,
      fileKind: report.kind,
      fileIdLocal: report.fileIdLocal,
      writableCandidates: qualifiedWritable.slice(0, 5),
      fallbackWritableCandidates: lowScoreWritable.slice(0, 15),
      referenceCandidates: referenceMatches.slice(0, 3),
      canUploadFile: report.canUpload
    }
  };

  let explanationText = "";
  let thinkingText = "";
  let thinkingDurationMs = 0;
  let clarifyCard: AgentActionCard | null = null;

  if (canFastSkipLlm) {
    push(
      `[数据集匹配 Agent] 命中精确 ID 强匹配（${topScore} 分 ≥ 85，0 阻断且无附带提问），跳过 LLM 等待秒出确定性结果。`
    );
  } else {
    // Emit deterministic recommendation card immediately so the user never waits 5-15s for LLM prose
    deps.onEarlyCards?.([recCard]);
    if (deps.provider && (deps.provider.apiKey || deps.createModel)) {
      try {
        const clarify = createClarificationTool({
          sourceIntent: "user_chat",
          sourceAgent: "数据集匹配推荐 Agent",
          onCard: (card) => {
            clarifyCard = card;
          },
          onTrace: push
        });
        const tools = [...buildPlatformReadTools(deps.api), clarify.tool];
        const referenceSection =
          referenceMatches.length > 0
            ? `\n【全站只读参考对照】\n${JSON.stringify(referenceMatches.slice(0, 3))}\n`
            : "";
        const userNoteSection = hasUserNote
          ? `\n【用户附带说明】\n${state.userPrompt.trim()}\n`
          : "";
        const [systemPrompt, userPrompt] = await Promise.all([
          loadAgentSystemPrompt("match-agent/system.md"),
          loadPrompt("match-agent/user.md", {
            filePreview: report.samplePreview,
            blockingCount: report.blockingIssues.length,
            warningCount: report.warningIssues.length,
            matchTierSummary,
            allColumnsSection,
            writableCandidatesJson: JSON.stringify(writableScored.slice(0, 5)),
            referenceSection,
            userNoteSection
          })
        ]);

        const reactResult = await runReActAgentLoop({
          provider: deps.provider,
          systemPrompt,
          userPrompt,
          userImages: state.userImages,
          tools,
          maxSteps: 4,
          signal: deps.signal,
          createModel: deps.createModel,
          getEarlyStopReply: clarify.getEarlyStopReply,
          emitter: {
            onTrace: (t) => push(`[匹配 ReAct] ${t}`),
            onThinking: deps.onThinking,
            onToken: deps.onToken,
            onStreamReset: deps.onStreamReset
          }
        });
        explanationText = reactResult.text;
        thinkingText = reactResult.thinking;
        thinkingDurationMs = reactResult.thinkingDurationMs;
      } catch (err) {
        if (isRethrowableAgentError(err, deps.signal)) throw err;
        push(
          `[数据集匹配 Agent] 模型生成说明失败（${err instanceof Error ? err.message : "LLM_ERROR"}），已回退为确定性匹配说明。`
        );
      }
    }
  }

  if (!explanationText) {
    if (topWritable && overallTier === "strong") {
      const warnTip =
        report.warningIssues.length > 0
          ? `\n- **预检提醒**：发现 **${report.warningIssues.length}** 项警告（详见上方预检报告），最终上传前需勾选确认。`
          : report.referencedAttachmentCount > 0
            ? `\n- **附件核对**：引用的 **${report.referencedAttachmentCount}** 个图片/附件全部完整存在。`
            : "";
      const sampleHint =
        topWritable.dataVisibility === "2"
          ? `确认上传位置（**内容数据 / 样例数据**）后，`
          : "";
      const prodHint =
        (topWritable.dataCount ?? 0) >= 1000
          ? `（当前已有 **${topWritable.dataCount?.toLocaleString()}** 条数据，测试请留意选择「样例数据」）`
          : "";
      explanationText =
        `已${canFastSkipLlm ? "极速" : ""}识别该文件高度匹配数据集 **${topWritable.datasetName}**（ID: \`${topWritable.datasetId}\`，得分 **${topWritable.score}** 分）：\n` +
        `- **科学分类**：${topWritable.catalogPathNames.join(" / ") || topWritable.catalogName || "未分类"}\n` +
        `- **绑定模板**：${topWritable.templateName || topWritable.templateId || "未知"}${topWritable.templateId ? `（\`${topWritable.templateId}\`）` : ""}\n` +
        `- **匹配依据**：${topWritable.reason}${warnTip}\n\n` +
        `${sampleHint}点击下方 **「一键确认并上传」** 即可一步填充原页并直达最终上传确认${prodHint}。`;
    } else if (referenceMatches.length > 0 && overallTier === "unmatched") {
      const ref = referenceMatches[0];
      explanationText =
        `当前账号下未找到达到匹配阈值（≥ ${MATCH_THRESHOLDS.weak} 分）的可上传数据集，但在全站数据库中检索到高度匹配的数据集：**${ref.datasetName}**（ID: \`${ref.datasetId}\`，所属部门：${ref.deptName || "未知"}，绑定模板：${ref.templateName || ref.templateId || "未知"}）。\n\n` +
        `当前账号对该数据集没有上传权限，建议**切换至对应有权限的账号**，或先在平台新建使用相同模板的数据集后再上传。`;
    } else if (topWritable && overallTier === "weak") {
      const missingTip =
        topWritable.missingRequiredFields && topWritable.missingRequiredFields.length > 0
          ? `\n- **缺失必填项**：${topWritable.missingRequiredFields.slice(0, 8).join("、")}`
          : "";
      explanationText =
        `当前文件与 **${topWritable.datasetName}**（ID: \`${topWritable.datasetId}\`）为 **弱匹配（${topWritable.score} 分，需人工核对）**：\n` +
        `- **匹配依据**：${topWritable.reason}${missingTip}\n\n` +
        `请核对数据归属；若确属该数据集，可在下方卡片点击 **「核对后确认上传」**（散装表格建议先点 **「AI 转换草稿」** 补齐字段）。`;
    } else if (writableScored.length > 0) {
      const limitNote =
        skippedTemplateInspectCount > 0
          ? `\n> 注：当前账号共 **${writableScored.length}** 个可上传数据集，本次仅拉取前 **${MAX_WRITABLE_TEMPLATES_TO_INSPECT}** 个模板做真实字段打分（其余 **${skippedTemplateInspectCount}** 个仅比对精确 ID / 文件名 / 名称词）；若目标数据集在后列，请展开底部手动指定或在左侧原页筛选。\n`
          : "";
      explanationText =
        `**未匹配到合适的数据集（已暂停推荐上传）**。\n\n` +
        `已对照当前账号${skippedTemplateInspectCount > 0 ? `前 ${MAX_WRITABLE_TEMPLATES_TO_INSPECT}/${writableScored.length}` : `全部 ${writableScored.length}`} 个可上传数据集的真实模板字段比对 ${report.fieldSampleNames.length}/${totalColCount} 列，最高得分仅 **${topScore} 分**（低于推荐阈值 ${MATCH_THRESHOLDS.weak} 分）：\n` +
        `- 最接近项：**${topWritable?.datasetName}**（${topScore} 分）— ${topWritable?.reason || "无有效字段重合"}\n${limitNote}\n` +
        `不建议直接上传此文件。你可以在下方卡片选择 **「暂不上传 / 移除文件」**、**「重新选择文件」** 或 **「去平台新建数据集」**；如确认是英文缩写/特殊别名表头，也可展开底部的 **「仍要手动指定数据集」** 兜底。`;
    } else {
      explanationText =
        "当前登录账号下没有可上传的数据集（`getDatasetListBy` 返回空列表）。请先在「数据上传 → 创建数据集」中新建数据集，或切换有写入权限的账号。";
    }
  }

  return {
    activeAgent: "数据集匹配推荐 Agent",
    candidates: allCandidates,
    stage: qualifiedWritable.length > 0 ? "awaiting_dataset_choice" : "file_inspected",
    cards: clarifyCard ? [recCard, clarifyCard] : [recCard],
    trace: traces,
    thinking: thinkingText,
    thinkingDurationMs,
    finalReply: explanationText
  };
}

export interface BatchMatchFilesResult {
  ok: boolean;
  code?: string;
  totalFiles: number;
  totalBytes: number;
  totalWritableCount: number;
  inspectedTemplateLimit: number;
  skippedTemplateInspectCount: number;
  counts: {
    strong: number;
    weak: number;
    unmatched: number;
    blocked: number;
    defaultChecked: number;
  };
  items: BatchMatchItemResult[];
}

/**
 * High-speed deterministic batch matcher for multi-file upload (up to 20 files):
 * Fetches catalogTree, writable datasets, user dataCounts, dataset details, and live `templateJson`
 * schemas ONCE per batch and shares the cache across every file.
 */
export async function runBatchMatchFiles(
  reports: FileInspectionReport[],
  api: PlatformApiClient,
  defaultSampleMode: "0" | "1" = "0"
): Promise<BatchMatchFilesResult> {
  const safeReports = reports.slice(0, UPLOAD_CONFIG.maxFilesPerBatch);
  const totalBytes = safeReports.reduce((sum, r) => sum + Math.max(0, r.size || 0), 0);
  if (safeReports.length === 0) {
    return {
      ok: true,
      totalFiles: 0,
      totalBytes: 0,
      totalWritableCount: 0,
      inspectedTemplateLimit: MAX_WRITABLE_TEMPLATES_TO_INSPECT,
      skippedTemplateInspectCount: 0,
      counts: { strong: 0, weak: 0, unmatched: 0, blocked: 0, defaultChecked: 0 },
      items: []
    };
  }

  const [catalogRes, writableRes, userDatasetsRes] = await Promise.all([
    api.getCatalogTree(),
    api.getWritableDatasets(),
    api.getUserDatasets(1, 100)
  ]);

  if (!writableRes.ok && writableRes.code === "AUTH_REQUIRED") {
    return {
      ok: false,
      code: "AUTH_REQUIRED",
      totalFiles: safeReports.length,
      totalBytes,
      totalWritableCount: 0,
      inspectedTemplateLimit: MAX_WRITABLE_TEMPLATES_TO_INSPECT,
      skippedTemplateInspectCount: 0,
      counts: { strong: 0, weak: 0, unmatched: 0, blocked: 0, defaultChecked: 0 },
      items: []
    };
  }

  const pathById = catalogRes.ok ? catalogRes.pathById : {};
  const dataCountById = new Map<string, number>();
  if (userDatasetsRes.ok) {
    for (const row of userDatasetsRes.datasets) {
      if (row.dataCount != null) dataCountById.set(row.datasetId, row.dataCount);
    }
  }

  // Enrich writable dataset metadata once for the entire batch
  const enrichedWritable: PlatformDatasetItem[] = writableRes.datasets.map((d) => ({
    ...d,
    catalogIds: [...d.catalogIds]
  }));
  await runPool(
    enrichedWritable.filter((d) => !d.templateId || d.catalogIds.length === 0 || !d.dataVisibility),
    TEMPLATE_FETCH_CONCURRENCY,
    async (ds) => {
      const det = await api.getDatasetDetail(ds.datasetId).catch(() => ({ ok: false, detail: null }));
      if (det.ok && det.detail) {
        ds.templateId = det.detail.templateId || ds.templateId;
        ds.templateName = det.detail.templateName || ds.templateName;
        if (det.detail.catalogIds.length > 0) ds.catalogIds = [...det.detail.catalogIds];
        ds.catalogName = det.detail.catalogName || ds.catalogName;
        ds.dataVisibility = det.detail.dataVisibility || ds.dataVisibility;
        ds.reviewStatus = det.detail.reviewStatus || ds.reviewStatus;
        ds.deptName = det.detail.deptName || ds.deptName;
      }
    }
  );

  // Shared live templateJson cache across all files in the batch
  const templateSummaryCache = new Map<string, ParsedTemplateSummary | null>();
  const needsTemplateFetch = safeReports.some(
    (r) => r.canUpload && !r.datasetId && !r.templateId
  );
  if (needsTemplateFetch && enrichedWritable.length > 0) {
    const tplIds = [
      ...new Set(
        enrichedWritable
          .slice(0, MAX_WRITABLE_TEMPLATES_TO_INSPECT)
          .map((d) => d.templateId)
          .filter((id): id is string => Boolean(id))
      )
    ];
    await runPool(tplIds, TEMPLATE_FETCH_CONCURRENCY, async (tid) => {
      if (templateSummaryCache.has(tid)) return;
      const tplRes = await api.getTemplateDetail(tid).catch(() => ({ ok: false, template: null }));
      templateSummaryCache.set(tid, tplRes.ok && tplRes.template ? tplRes.template.summary : null);
    });
  }

  let passedLibrary: PlatformDatasetItem[] | null = null;
  const ensurePassedLibrary = async (): Promise<PlatformDatasetItem[]> => {
    if (passedLibrary !== null) return passedLibrary;
    const passedRes = await api.getPlatformPassedDatasets(1, 50).catch(() => ({ ok: false, datasets: [] }));
    passedLibrary = passedRes.ok ? passedRes.datasets : [];
    return passedLibrary;
  };

  const items: BatchMatchItemResult[] = [];
  const counts = { strong: 0, weak: 0, unmatched: 0, blocked: 0, defaultChecked: 0 };

  for (const report of safeReports) {
    const scored: DatasetCandidate[] = [];
    for (let idx = 0; idx < enrichedWritable.length; idx++) {
      scored.push(
        await scoreDataset(
          enrichedWritable[idx],
          report,
          pathById,
          api,
          dataCountById,
          templateSummaryCache,
          idx < MAX_WRITABLE_TEMPLATES_TO_INSPECT
        )
      );
    }
    scored.sort((a, b) => b.score - a.score);

    const topWritable = scored[0] || null;
    const topScore = topWritable?.score ?? 0;
    const matchTier: DatasetMatchTier = topWritable ? classifyMatchTier(topScore) : "unmatched";
    const qualifiedWritable = scored.filter((c) => c.score >= MATCH_THRESHOLDS.weak);
    const fallbackWritable = scored.filter((c) => c.score < MATCH_THRESHOLDS.weak);

    const referenceMatches: DatasetCandidate[] = [];
    if (matchTier !== "strong") {
      const pubList = await ensurePassedLibrary();
      for (const pubDs of pubList) {
        if (scored.some((w) => w.datasetId === pubDs.datasetId)) continue;
        const cand = await scoreDataset(
          pubDs,
          report,
          pathById,
          api,
          dataCountById,
          templateSummaryCache,
          false
        );
        if (cand.score >= 65) referenceMatches.push(cand);
      }
      referenceMatches.sort((a, b) => b.score - a.score);
    }

    const blockingIssues: ValidationIssue[] = [...report.blockingIssues];
    const warningIssues: ValidationIssue[] = [...report.warningIssues];

    // Check filename template consistency against top qualified target
    const defaultTarget = qualifiedWritable[0] ?? null;
    if (defaultTarget && defaultTarget.templateName) {
      const primary = report.jsonFilename || report.excelFilename || report.csvFilename || null;
      if (primary) {
        const base = primary.split("/").pop() || primary;
        if (!base.includes(defaultTarget.templateName)) {
          warningIssues.push({
            code: "TEMPLATE_NAME_NOT_IN_FILENAME",
            severity: "warning",
            message: `数据文件名（${primary}）未包含模板名「${defaultTarget.templateName}」，平台可能无法识别。`
          });
        }
      }
    }

    const canUpload = report.canUpload && blockingIssues.length === 0;
    const defaultChecked = Boolean(
      canUpload &&
        matchTier === "strong" &&
        warningIssues.length === 0 &&
        defaultTarget !== null
    );

    if (!canUpload) counts.blocked++;
    else if (matchTier === "strong") counts.strong++;
    else if (matchTier === "weak") counts.weak++;
    else counts.unmatched++;
    if (defaultChecked) counts.defaultChecked++;

    items.push({
      fileIdLocal: report.fileIdLocal,
      filename: report.filename,
      size: report.size,
      totalChunks: report.totalChunks,
      kind: report.kind,
      recordCount: report.recordCount,
      imageCount: report.imageCount,
      referencedAttachmentCount: report.referencedAttachmentCount,
      missingAttachmentCount: report.missingAttachments.length,
      blockingIssues,
      warningIssues,
      canUpload,
      matchTier,
      topScore,
      selectedDatasetId: defaultTarget?.datasetId ?? null,
      sampleMode: defaultSampleMode,
      checked: defaultChecked,
      writableCandidates: qualifiedWritable.slice(0, 5),
      fallbackWritableCandidates: fallbackWritable.slice(0, 15),
      referenceCandidates: referenceMatches.slice(0, 2)
    });
  }

  return {
    ok: true,
    totalFiles: safeReports.length,
    totalBytes,
    totalWritableCount: enrichedWritable.length,
    inspectedTemplateLimit: MAX_WRITABLE_TEMPLATES_TO_INSPECT,
    skippedTemplateInspectCount: Math.max(0, enrichedWritable.length - MAX_WRITABLE_TEMPLATES_TO_INSPECT),
    counts,
    items
  };
}
