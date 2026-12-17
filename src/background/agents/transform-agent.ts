import { tool } from "@langchain/core/tools";
import { z } from "zod";
import {
  TRANSFORM_CONFIG,
  type AgentActionCard,
  type ProviderConfig,
  type TransformSourcePayload
} from "../../shared/constants.js";
import {
  API_TYPE_LABELS,
  buildBatchJsonEnvelope,
  buildCompactSchemaForLlm,
  buildTemplateSkeleton,
  contentToFlatDataTempJson,
  flatBlocksToBatchContent,
  mapTabularRowsToRecords,
  schemaIssuesToValidationIssues,
  validateRecordsAgainstTemplate
} from "../../shared/template-schema.js";
import { saveDownloadArtifact } from "../download-store.js";
import type { PlatformApiClient, PlatformTemplateItem } from "../platform-api.js";
import { createReadOnlyDownloadTools } from "./download-tools.js";
import { createClarificationTool } from "./clarify-tools.js";
import { isRethrowableAgentError, runReActAgentLoop, type ReActRunOptions } from "./llm-factory.js";
import { loadAgentSystemPrompt, loadPrompt } from "./prompt-loader.js";
import type { UploadGraphState, UploadGraphUpdate } from "./state.js";

const MAX_SAMPLE_ROWS_FOR_LLM = 3;
const MAX_SAMPLE_CELL_CHARS = 160;
const utf8Encoder = new TextEncoder();

async function persistDraftJsonToCache(
  fileName: string,
  jsonText: string,
  recordCount: number,
  templateName: string
): Promise<{ artifactId: string | null; byteLength: number }> {
  const bytes = utf8Encoder.encode(jsonText);
  try {
    const meta = await saveDownloadArtifact(
      {
        fileName,
        mimeType: "application/json; charset=utf-8",
        rawByteLength: bytes.byteLength,
        fileCount: 1,
        okCount: 1,
        fallbackCount: 0,
        failedCount: 0,
        summaryText: `合规 JSON 草稿（${recordCount} 条 · ${templateName}）`,
        items: [
          {
            fileName,
            format: "json",
            byteLength: bytes.byteLength,
            status: "ok"
          }
        ]
      },
      bytes
    );
    return { artifactId: meta.artifactId, byteLength: bytes.byteLength };
  } catch {
    return { artifactId: null, byteLength: bytes.byteLength };
  }
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v && typeof v === "object" && !Array.isArray(v));
}

export function redactSensitiveText(value: unknown, maxChars?: number): string {
  const s = String(value ?? "").trim();
  if (!s) return "";
  // Light privacy & credential redaction before sending raw samples/prompts to external LLMs
  const masked = s
    .replace(/\b\d{6}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx]\b/g, "[已脱敏证件号]")
    .replace(/\b1[3-9]\d{9}\b/g, "[已脱敏手机号]")
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{16,}\b/gi, "Bearer [已脱敏令牌]")
    .replace(/\bsk-[A-Za-z0-9_-]{16,}\b/g, "[已脱敏密钥]");
  if (typeof maxChars === "number" && maxChars > 0 && masked.length > maxChars) {
    return `${masked.slice(0, maxChars)}…`;
  }
  return masked;
}

function redactSampleCell(value: unknown): string {
  return redactSensitiveText(value, MAX_SAMPLE_CELL_CHARS);
}

function extractKeyValueRowFromText(rawText: string): { headers: string[]; row: Record<string, string> } {
  const row: Record<string, string> = {};
  const headers: string[] = [];
  const lines = String(rawText || "")
    .split(/\r?\n|[；;]/)
    .map((l) => l.trim())
    .filter(Boolean);

  for (const line of lines) {
    const cleaned = line.replace(/^[-*•\d.)、\s]+/, "").trim();
    const m = /^([^:：=]{1,40})\s*[:：=]\s*(.+)$/.exec(cleaned);
    if (!m) continue;
    const key = m[1].trim();
    const val = m[2].trim();
    if (!key || !val) continue;
    if (!Object.prototype.hasOwnProperty.call(row, key)) {
      headers.push(key);
    }
    row[key] = val;
  }
  return { headers, row };
}

function parseTransformLlmJson(text: string): {
  columnMapping?: Record<string, string>;
  singleRecordFlat?: Record<string, unknown>;
  notes?: string[];
} | null {
  const matches = [...String(text || "").matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)];
  for (let i = matches.length - 1; i >= 0; i--) {
    const body = matches[i][1]?.trim();
    if (!body || !body.startsWith("{")) continue;
    try {
      const parsed = JSON.parse(body) as Record<string, unknown>;
      const result: {
        columnMapping?: Record<string, string>;
        singleRecordFlat?: Record<string, unknown>;
        notes?: string[];
      } = {};
      if (isPlainObject(parsed.columnMapping)) {
        const cm: Record<string, string> = {};
        for (const [k, v] of Object.entries(parsed.columnMapping)) {
          if (typeof v === "string" && v.trim()) cm[k.trim()] = v.trim();
        }
        if (Object.keys(cm).length > 0) result.columnMapping = cm;
      }
      if (isPlainObject(parsed.singleRecordFlat)) {
        result.singleRecordFlat = parsed.singleRecordFlat;
      }
      if (Array.isArray(parsed.notes)) {
        result.notes = parsed.notes.map((n) => String(n || "").trim()).filter(Boolean).slice(0, 10);
      }
      if (result.columnMapping || result.singleRecordFlat || result.notes) {
        return result;
      }
    } catch {
      // Ignore malformed code block and keep checking earlier ones
    }
  }
  return null;
}

function stripTrailingJsonBlock(text: string): string {
  return String(text || "")
    .replace(/\n*```(?:json)?\s*\{[\s\S]*?(?:"columnMapping"|"singleRecordFlat")[\s\S]*?\}\s*```\s*$/i, "")
    .trim();
}

function deepMergeFlat(
  base: Record<string, unknown>,
  override: Record<string, unknown>
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(override)) {
    if (v === null || v === undefined || v === "") continue;
    if (isPlainObject(v) && isPlainObject(out[k])) {
      out[k] = deepMergeFlat(out[k] as Record<string, unknown>, v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

function summarizeApiTypeCounts(template: PlatformTemplateItem): Array<{ apiType: number; label: string; count: number }> {
  const counts = new Map<number, number>();
  for (const f of template.summary.fields) {
    if (f.name === "[]" || f.apiType < 1 || f.apiType > 10) continue;
    counts.set(f.apiType, (counts.get(f.apiType) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([apiType, count]) => ({
      apiType,
      label: API_TYPE_LABELS[apiType] || `t=${apiType}`,
      count
    }));
}

async function resolveTargetTemplate(
  state: UploadGraphState,
  api: PlatformApiClient,
  push: (msg: string) => void
): Promise<{
  datasetId: string | null;
  datasetName: string | null;
  dataCount: number | null;
  dataVisibility: string | null;
  template: PlatformTemplateItem | null;
}> {
  let datasetId = state.selectedCandidate?.datasetId || state.fileReport?.datasetId || null;
  let datasetName = state.selectedCandidate?.datasetName || state.pageState?.selectedDatasetName || null;
  let dataCount = state.selectedCandidate?.dataCount ?? null;
  let dataVisibility = state.selectedCandidate?.dataVisibility ?? null;
  let templateId = state.selectedCandidate?.templateId || state.fileReport?.templateId || null;

  // Try matching datasetId if page already has a selected dataset name
  if (!datasetId && state.pageState?.selectedDatasetName) {
    const dsList = await api.getWritableDatasets();
    if (dsList.ok) {
      const pageDsName = state.pageState.selectedDatasetName;
      const hit = dsList.datasets.find(
        (d) => d.datasetName === pageDsName || d.datasetName.includes(pageDsName)
      );
      if (hit) {
        datasetId = hit.datasetId;
        datasetName = hit.datasetName;
        templateId = hit.templateId || templateId;
        dataCount = hit.dataCount ?? dataCount;
        dataVisibility = hit.dataVisibility ?? dataVisibility;
      }
    }
  }

  // Enrich from live dataset detail when we have datasetId but lack templateId
  if (datasetId && !templateId) {
    const det = await api.getDatasetDetail(datasetId);
    if (det.ok && det.detail) {
      datasetName = det.detail.datasetName || datasetName;
      templateId = det.detail.templateId || templateId;
      dataCount = det.detail.dataCount ?? dataCount;
      dataVisibility = det.detail.dataVisibility ?? dataVisibility;
    }
  }

  // Extract explicit 16..20-digit template ID mentioned in userPrompt
  if (!templateId && state.userPrompt) {
    const idMatch = /\b(\d{16,20})\b/.exec(state.userPrompt);
    if (idMatch) templateId = idMatch[1];
  }

  // If user mentioned a template keyword (e.g. "表征通用" / "临床数据"), search warehouse
  if (!templateId && state.userPrompt) {
    const cleaned = state.userPrompt
      .replace(/请|帮我|下载|导出|查看|解读|官方|模板|excel|json|xlsx|csv|生成|草稿|转换|在线填报|暂存|的/gi, " ")
      .trim()
      .split(/\s+/)[0];
    if (cleaned && cleaned.length >= 2) {
      const wh = await api.searchTemplateWarehouse(cleaned, 1, 5);
      if (wh.ok && wh.templates.length > 0) {
        templateId = wh.templates[0].templateId;
        push(`[数据转换 Agent] 按关键词「${cleaned}」在全站模板库命中模板「${wh.templates[0].templateName}」(${templateId})。`);
      }
    }
  }

  // Last fallback: if user has exactly 1 writable dataset, use it
  if (!templateId && !datasetId) {
    const dsList = await api.getWritableDatasets();
    if (dsList.ok && dsList.datasets.length === 1) {
      const only = dsList.datasets[0];
      datasetId = only.datasetId;
      datasetName = only.datasetName;
      const det = await api.getDatasetDetail(only.datasetId);
      if (det.ok && det.detail) {
        templateId = det.detail.templateId;
        dataCount = det.detail.dataCount;
        dataVisibility = det.detail.dataVisibility;
      }
    }
  }

  if (!templateId) {
    return { datasetId, datasetName, dataCount, dataVisibility, template: null };
  }

  push(`[数据转换 Agent] 拉取官方模板详情 GET /template/${templateId}…`);
  const tplRes = await api.getTemplateDetail(templateId);
  if (!tplRes.ok || !tplRes.template) {
    push(`[数据转换 Agent] 拉取模板 ${templateId} 失败（${tplRes.code || "UNKNOWN"}）。`);
    return { datasetId, datasetName, dataCount, dataVisibility, template: null };
  }

  return { datasetId, datasetName, dataCount, dataVisibility, template: tplRes.template };
}

/**
 * Sub-Agent 4 (Phase 3): Data Transformation, Official Template Download & Online Form Draft Agent.
 * - Strictly read-only inside the agent loop: emits `template_download` / `draft_preview` cards
 *   requiring explicit human click before exporting, staging for upload, or writing to
 *   `POST /dataTempStorage` / `POST /business/StorageBusinessData` / `POST /business`.
 * - All system/user prompts are loaded externally from `prompts/transform-agent/*.md`.
 */
export async function runTransformAgentNode(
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

  const src: TransformSourcePayload | null = state.transformSource ?? null;
  const promptText = (state.userPrompt || "").trim();
  const isTemplateOnlyIntent =
    state.intent === "template_tools" ||
    src?.targetMode === "template_only" ||
    (!src && /(?:下载.{0,12}模板|导出.{0,8}模板|官方模板)/i.test(promptText));

  const target = await resolveTargetTemplate(state, deps.api, push);

  if (!target.template) {
    const dsList = await deps.api.getWritableDatasets();
    const hintList =
      dsList.ok && dsList.datasets.length > 0
        ? `\n\n当前账号可上传的数据集：\n${dsList.datasets
            .slice(0, 8)
            .map((d) => `- **${d.datasetName}**（ID: \`${d.datasetId}\`）`)
            .join("\n")}`
        : "";
    return {
      activeAgent: "数据转换与在线填报 Agent",
      stage: state.stage,
      trace: traces,
      finalReply:
        "尚未确定目标模板，暂时无法下载官方模板或对照模板转换草稿。\n\n" +
        "请先完成以下任一操作：\n" +
        "1. 在左侧原页选中目标 **数据集**（或先拖入文件并点击推荐数据集卡片）；\n" +
        "2. 直接在对话中告知 **模板名称关键词** 或 **19 位模板 ID**（例如：「下载骨植入材料临床数据模板」）。" +
        hintList
    };
  }

  const tpl = target.template;
  const rawTemplateJson = tpl.rawTemplateJson ?? null;
  const compactSchema = buildCompactSchemaForLlm(tpl.summary, 85);
  const sampleMode: "0" | "1" = state.sampleMode || state.pageState?.sampleMode || "0";
  const hasSampleToggle =
    target.dataVisibility === "2" || Boolean(state.pageState?.hasSampleToggle);
  const isLargeProd = (target.dataCount ?? 0) >= 1000;

  const artifactCards: AgentActionCard[] = [];
  const clarify = createClarificationTool({
    sourceIntent: isTemplateOnlyIntent ? "template_tools" : "user_chat",
    sourceAgent: "数据转换与在线填报 Agent",
    onCard: () => {},
    onTrace: push
  });
  const readOnlyTools = [
    tool(
      async ({ templateId }) => {
        const res = await deps.api.getTemplateDetail(templateId);
        if (!res.ok || !res.template) return JSON.stringify({ ok: false, code: res.code });
        return JSON.stringify({
          ok: true,
          templateId: res.template.templateId,
          templateName: res.template.templateName,
          sections: res.template.summary.sections,
          requiredFields: res.template.summary.requiredFields.slice(0, 40),
          fieldCount: res.template.summary.fields.length
        });
      },
      {
        name: "get_template_detail",
        description: "只读查询指定模板 ID 的三段式区块与必填字段摘要",
        schema: z.object({ templateId: z.string() })
      }
    ),
    tool(
      async ({ keyword, pageNum, pageSize }) => {
        const safePage = Math.max(1, Math.floor(pageNum ?? 1));
        const safeSize = Math.max(1, Math.min(50, Math.floor(pageSize ?? 20)));
        const res = await deps.api.searchTemplateWarehouse(keyword || "", safePage, safeSize);
        return JSON.stringify({
          ok: res.ok,
          pageNum: safePage,
          pageSize: safeSize,
          total: res.total,
          templates: res.templates.map((t) => ({
            templateId: t.templateId,
            templateName: t.templateName
          }))
        });
      },
      {
        name: "search_template_warehouse",
        description: "分页只读检索全站公开模板库（支持 pageNum 与 pageSize<=50）",
        schema: z.object({
          keyword: z.string().optional(),
          pageNum: z.number().int().min(1).optional(),
          pageSize: z.number().int().min(1).max(50).optional()
        })
      }
    ),
    tool(
      async () => {
        const res = await deps.api.getAutoSavedFormDraft();
        return JSON.stringify({
          ok: res.ok,
          hasDraft: Boolean(res.draft),
          datasetId: res.draft?.datasetId ?? null,
          topKeys:
            res.draft?.dataTempJson && isPlainObject(res.draft.dataTempJson)
              ? Object.keys(res.draft.dataTempJson as Record<string, unknown>).slice(0, 30)
              : []
        });
      },
      {
        name: "check_existing_temp_draft",
        description: "只读检查当前账号是否已有官网在线填写自动暂存记录（不返回敏感正文）",
        schema: z.object({})
      }
    ),
    ...createReadOnlyDownloadTools({
      api: deps.api,
      signal: deps.signal,
      onTrace: push,
      onArtifactCard: (c) => artifactCards.push(c)
    }),
    clarify.tool
  ];

  const datasetInfoText = target.datasetId
    ? `${target.datasetName || target.datasetId}（ID: ${target.datasetId}${target.dataCount != null ? `，现有 ${target.dataCount.toLocaleString()} 条` : ""}，上传位置：${sampleMode === "1" ? "样例数据" : "内容数据"}）`
    : "未绑定特定数据集（仅按模板结构操作）";
  const templateInfoText = `${tpl.templateName}（ID: ${tpl.templateId}，共 ${tpl.summary.fields.length} 个字段定义，${tpl.summary.requiredFields.length} 个必填项）`;

  /* ==================== Mode 1: Official Template Download & Guide ==================== */
  if (isTemplateOnlyIntent) {
    const apiTypeCounts = summarizeApiTypeCounts(tpl);
    const tplCard: AgentActionCard = {
      kind: "template_download",
      title: "官方模板下载与字段结构",
      data: {
        templateId: tpl.templateId,
        templateName: tpl.templateName,
        datasetId: target.datasetId,
        datasetName: target.datasetName,
        templateDescription: tpl.templateDescription,
        sections: tpl.summary.sections,
        requiredFields: tpl.summary.requiredFields.slice(0, 30),
        totalFieldCount: tpl.summary.fields.filter((f) => f.name !== "[]").length,
        apiTypeCounts,
        fieldPreview: tpl.summary.fields
          .filter((f) => f.name !== "[]")
          .slice(0, 20)
          .map((f) => ({
            section: f.section,
            path: f.path,
            apiType: f.apiType,
            typeLabel: f.typeLabel,
            required: f.required,
            unit: f.unit || null,
            options: f.options?.slice(0, 6) || null
          }))
      }
    };

    push(
      `[数据转换 Agent] 已生成模板「${tpl.templateName}」下载卡（必填 ${tpl.summary.requiredFields.length} 项，总字段 ${tpl.summary.fields.length} 项）。`
    );

    let reply =
      `已加载官方模板 **${tpl.templateName}**（ID: \`${tpl.templateId}\`），可直接在下方卡片一键下载 **.xlsx** 或 **.json** 标准模板：\n\n` +
      `- **对象区域**：${tpl.summary.sections.object.join("、") || "无"}\n` +
      `- **操作区域**：${tpl.summary.sections.operations.join("、") || "无"}\n` +
      `- **结果区域**：${tpl.summary.sections.results.join("、") || "无"}\n` +
      `- **必填字段（${tpl.summary.requiredFields.length} 项）**：${tpl.summary.requiredFields.slice(0, 14).join("、") || "无"}\n\n` +
      `> 批量打包提示：Excel 必须放在压缩包**根目录**、保留文件名中的模板名，图片/附件相对路径统一使用 \`/\` 且带扩展名。`;
    let thinking = "";
    let thinkingDurationMs = 0;

    if (deps.provider && (deps.provider.apiKey || deps.createModel)) {
      try {
        const [sysPrompt, userPrompt] = await Promise.all([
          loadAgentSystemPrompt("transform-agent/system.md"),
          loadPrompt("transform-agent/user.md", {
            modeLabel: "官方模板下载与字段结构解读",
            datasetInfo: datasetInfoText,
            templateInfo: templateInfoText,
            compactSchema,
            sourceSummary: "用户请求下载或解读官方模板（无待转换文件）。",
            samplePreview: "无",
            validationSummary: "无需校验",
            userPrompt: promptText || "请简明梳理该模板的填写要点、必填项与附件路径规范。"
          })
        ]);
        const loop = await runReActAgentLoop({
          provider: deps.provider,
          systemPrompt: sysPrompt,
          userPrompt,
          tools: readOnlyTools,
          maxSteps: 2,
          signal: deps.signal,
          getEarlyStopReply: clarify.getEarlyStopReply,
          emitter: {
            onTrace: push,
            onThinking: deps.onThinking,
            onToken: deps.onToken,
            onStreamReset: deps.onStreamReset
          },
          createModel: deps.createModel
        });
        if (loop.text.trim()) reply = stripTrailingJsonBlock(loop.text);
        thinking = loop.thinking;
        thinkingDurationMs = loop.thinkingDurationMs;
      } catch (err) {
        if (isRethrowableAgentError(err, deps.signal)) throw err;
        push(`[数据转换 Agent] 模型解读降级为确定性摘要（${err instanceof Error ? err.message : "ERROR"}）。`);
      }
    }

    const mode1Clarify = clarify.getEmittedCard();
    return {
      activeAgent: "数据转换与在线填报 Agent",
      stage: state.stage,
      cards: mode1Clarify ? [tplCard, ...artifactCards, mode1Clarify] : [tplCard, ...artifactCards],
      trace: traces,
      thinking,
      thinkingDurationMs,
      finalReply: reply
    };
  }

  /* ==================== Mode 2: Tabular / JSON Multi-Format Conversion ==================== */
  if (src && src.sourceKind !== "text" && src.rows.length > 0) {
    const initialMap = mapTabularRowsToRecords(src.headers, src.rows, rawTemplateJson);
    let finalMap = initialMap;

    const redactedSample = src.rows.slice(0, MAX_SAMPLE_ROWS_FOR_LLM).map((r) => {
      const o: Record<string, string> = {};
      for (const h of src.headers.slice(0, 30)) {
        o[h] = redactSampleCell(r[h]);
      }
      return o;
    });

    const effectiveRowLimit = src.rowLimit ?? TRANSFORM_CONFIG.maxRows;
    const isSampleOnly = Boolean(src.isSampleOnly);
    const isRowTruncated = Boolean(
      src.truncated ||
        (!isSampleOnly && src.totalRows > src.rows.length) ||
        src.totalRows > effectiveRowLimit
    );
    const skippedSheets = Array.isArray(src.skippedSheetNames)
      ? src.skippedSheetNames.filter((s) => typeof s === "string" && s.trim())
      : [];

    const sourceSummary =
      `来源：${src.fileName || src.sourceKind}（类型=${src.sourceKind}` +
      `${src.sheetName ? `，工作表=${src.sheetName}` : ""}，真实共 ${src.totalRows} 行` +
      `${isSampleOnly ? `，当前仅送入前 ${src.rows.length} 行样本用于列映射，全量行将在浏览器本地生成` : ` / 已载入 ${src.rows.length} 行`}，${src.headers.length} 列）\n` +
      `${isRowTruncated ? `⚠️ 行数超限：真实 ${src.totalRows} 行 > 单次上限 ${effectiveRowLimit} 行，已标记阻断！\n` : ""}` +
      `${skippedSheets.length > 0 ? `⚠️ 多工作表：未转换 ${skippedSheets.join("、")}\n` : ""}` +
      `源列名（共 ${src.headers.length} 列）：${src.headers.slice(0, 150).join("、")}${src.headers.length > 150 ? ` …（另余 ${src.headers.length - 150} 列）` : ""}\n` +
      `确定性已匹配（${Object.keys(initialMap.appliedMapping).length} 列）：${
        Object.entries(initialMap.appliedMapping)
          .slice(0, 40)
          .map(([k, v]) => `${k}→${v}`)
          .join("；") || "无"
      }\n` +
      `未匹配列（${initialMap.unmappedHeaders.length} 列）：${initialMap.unmappedHeaders.slice(0, 60).join("、") || "无"}` +
      `${src.zipAttachmentPaths?.length ? `\n压缩包内可用附件：${src.zipAttachmentPaths.length} 个` : ""}`;

    let initialVal = validateRecordsAgainstTemplate(
      initialMap.records.map((r) => r.flat),
      rawTemplateJson,
      { availableAttachments: src.zipAttachmentPaths }
    );

    let thinking = "";
    let thinkingDurationMs = 0;
    let reply = "";

    if (deps.provider && (deps.provider.apiKey || deps.createModel)) {
      try {
        const [sysPrompt, userPrompt] = await Promise.all([
          loadAgentSystemPrompt("transform-agent/system.md"),
          loadPrompt("transform-agent/user.md", {
            modeLabel: "多格式表格 → 平台合规 JSON 草稿列映射与转换",
            datasetInfo: datasetInfoText,
            templateInfo: templateInfoText,
            compactSchema,
            sourceSummary,
            samplePreview: JSON.stringify(redactedSample, null, 2).slice(0, 3200),
            validationSummary: `阻断项 ${initialVal.blockingCount} 个，警告项 ${initialVal.warningCount} 个。\n${initialVal.issues
              .slice(0, 10)
              .map((i) => `- [${i.severity}] ${i.message}`)
              .join("\n")}`,
            userPrompt:
              promptText ||
              "请核对列映射关系，对未匹配列补充准确的 columnMapping JSON，并说明缺失的必填字段与核对建议。"
          })
        ]);
        const loop = await runReActAgentLoop({
          provider: deps.provider,
          systemPrompt: sysPrompt,
          userPrompt,
          tools: readOnlyTools,
          maxSteps: 3,
          signal: deps.signal,
          getEarlyStopReply: clarify.getEarlyStopReply,
          emitter: {
            onTrace: push,
            onThinking: deps.onThinking,
            onToken: deps.onToken,
            onStreamReset: deps.onStreamReset
          },
          createModel: deps.createModel
        });
        thinking = loop.thinking;
        thinkingDurationMs = loop.thinkingDurationMs;
        const llmStruct = parseTransformLlmJson(loop.text);
        if (llmStruct?.columnMapping && Object.keys(llmStruct.columnMapping).length > 0) {
          const mergedMapping = { ...initialMap.appliedMapping, ...llmStruct.columnMapping };
          finalMap = mapTabularRowsToRecords(src.headers, src.rows, rawTemplateJson, mergedMapping);
          initialVal = validateRecordsAgainstTemplate(
            finalMap.records.map((r) => r.flat),
            rawTemplateJson,
            { availableAttachments: src.zipAttachmentPaths }
          );
          push(
            `[数据转换 Agent] 已合并 AI 补充列映射：共匹配 ${Object.keys(finalMap.appliedMapping).length}/${src.headers.length} 列，阻断=${initialVal.blockingCount}，警告=${initialVal.warningCount}。`
          );
        }
        reply = stripTrailingJsonBlock(loop.text);
      } catch (err) {
        if (isRethrowableAgentError(err, deps.signal)) throw err;
        push(`[数据转换 Agent] 模型映射降级为确定性规则映射（${err instanceof Error ? err.message : "ERROR"}）。`);
      }
    }

    const built = buildBatchJsonEnvelope({
      datasetId: target.datasetId || "0",
      templateId: tpl.templateId,
      templateName: tpl.templateName,
      templateJson: rawTemplateJson,
      records: finalMap.records.map((r) => r.content)
    });

    const firstFlat = finalMap.records[0]?.flat || buildTemplateSkeleton(rawTemplateJson).flat;
    const firstContent = finalMap.records[0]?.content || flatBlocksToBatchContent(firstFlat, rawTemplateJson);
    const allIssues = schemaIssuesToValidationIssues(initialVal.issues);
    for (const mw of finalMap.warnings) {
      allIssues.push({ code: "COLUMN_MAPPING_AMBIGUOUS", severity: "warning", message: mw });
    }
    if (finalMap.unmappedHeaders.length > 0) {
      allIssues.push({
        code: "UNMAPPED_SOURCE_COLUMNS",
        severity: "warning",
        message: `有 ${finalMap.unmappedHeaders.length} 个源列未映射到模板字段（${finalMap.unmappedHeaders.slice(0, 6).join("、")}${finalMap.unmappedHeaders.length > 6 ? "…" : ""}）。`
      });
    }
    if (src.byteTruncated) {
      allIssues.push({
        code: "TRANSFORM_FILE_BYTES_EXCEEDED",
        severity: "blocking",
        message: `源文件体积超过浏览器端单次全量解析上限（${Math.round(TRANSFORM_CONFIG.maxCsvReadBytes / (1024 * 1024))} MB），部分尾部数据未读入。请拆分文件后分批转换，已阻断直接上传。`
      });
    }
    if (isRowTruncated) {
      allIssues.push({
        code: "TRANSFORM_ROWS_EXCEEDED_LIMIT",
        severity: "blocking",
        message: `源表真实共 ${src.totalRows.toLocaleString()} 行，超过单次安全转换上限（${effectiveRowLimit.toLocaleString()} 行）。为避免静默漏行，已阻断「转入分片上传」，请按 ≤ ${effectiveRowLimit.toLocaleString()} 行拆分后分批转换上传。`
      });
    }
    if (skippedSheets.length > 0) {
      const totalSheets = src.sheetNames?.length || skippedSheets.length + 1;
      allIssues.push({
        code: "XLSX_MULTIPLE_SHEETS",
        severity: "warning",
        message: `工作簿共含 ${totalSheets} 个工作表，当前仅转换主表「${src.sheetName || "Sheet1"}」，其余 ${skippedSheets.length} 个工作表（${skippedSheets.slice(0, 6).join("、")}${skippedSheets.length > 6 ? "…" : ""}）未包含在草稿中。`
      });
    }
    if (!target.datasetId) {
      allIssues.push({
        code: "MISSING_TARGET_DATASET",
        severity: "blocking",
        message: "尚未选定目标数据集，请先在原页选择数据集后再执行上传或写入暂存（仍可先导出 JSON 预览）。"
      });
    }

    // Store full lossless JSON in native CacheStorage (skip for sample-only runs where content script builds full rows locally)
    let draftArtifactId: string | null = null;
    let batchJsonByteLength = utf8Encoder.encode(built.jsonText).byteLength;
    let batchJsonTruncated = false;
    let batchJsonPreviewOnly = false;
    let batchJsonText = built.jsonText;

    if (!isSampleOnly) {
      const cached = await persistDraftJsonToCache(
        built.suggestedFileName,
        built.jsonText,
        finalMap.records.length,
        tpl.templateName
      );
      draftArtifactId = cached.artifactId;
      batchJsonByteLength = cached.byteLength;
      if (built.jsonText.length > TRANSFORM_CONFIG.maxInlineCardJsonChars) {
        if (draftArtifactId) {
          batchJsonText = built.jsonText.slice(0, TRANSFORM_CONFIG.maxStoredPreviewChars);
          batchJsonPreviewOnly = true;
        } else {
          batchJsonText = built.jsonText.slice(0, TRANSFORM_CONFIG.maxStoredPreviewChars);
          batchJsonPreviewOnly = true;
          batchJsonTruncated = true;
          allIssues.push({
            code: "DRAFT_CACHE_WRITE_FAILED",
            severity: "blocking",
            message: "完整草稿体积较大且写入本地 CacheStorage 失败，为避免导出残缺 JSON 已阻断操作，请拆分表格后重试。"
          });
        }
      }
    }

    const blockingIssues = allIssues.filter((i) => i.severity === "blocking");
    const warningIssues = allIssues.filter((i) => i.severity === "warning");

    const draftCard: AgentActionCard = {
      kind: "draft_preview",
      title: `合规草稿预览（${isSampleOnly ? src.totalRows : finalMap.records.length} 条 · ${tpl.templateName}）`,
      data: {
        mode: src.targetMode === "online_form" && finalMap.records.length === 1 && !isSampleOnly ? "online_form" : "batch",
        sourceKind: src.sourceKind,
        sourceFileName: src.fileName || null,
        sourceFileIdLocal: src.fileIdLocal || null,
        hasZipAttachments: Boolean(src.zipAttachmentPaths && src.zipAttachmentPaths.length > 0),
        zipAttachmentCount: src.zipAttachmentPaths?.length ?? 0,
        datasetId: target.datasetId,
        datasetName: target.datasetName || "未选定数据集",
        templateId: tpl.templateId,
        templateName: tpl.templateName,
        sampleMode,
        hasSampleToggle,
        dataCount: target.dataCount,
        isLargeProd,
        recordCount: finalMap.records.length,
        totalSourceRows: src.totalRows,
        rowsTruncated: isRowTruncated,
        rowLimit: effectiveRowLimit,
        skippedSheetNames: skippedSheets.length > 0 ? skippedSheets : undefined,
        suggestedFileName: built.suggestedFileName,
        appliedMapping: finalMap.appliedMapping,
        unmappedHeaders: finalMap.unmappedHeaders,
        referencedAttachments: initialVal.referencedAttachments.slice(0, 50),
        missingAttachments: initialVal.missingAttachments.slice(0, 50),
        blockingIssues,
        warningIssues,
        draftArtifactId,
        batchJsonByteLength,
        batchJsonPreviewOnly,
        batchJsonTruncated,
        batchJsonText,
        firstFlatDataTempJson: firstFlat,
        firstContent,
        ...(isSampleOnly
          ? {
              needsLocalFullBuild: true,
              rawTemplateJson
            }
          : {})
      }
    };

    if (!reply) {
      const shownRows = isSampleOnly
        ? `${Math.min(src.totalRows, effectiveRowLimit).toLocaleString()} / ${src.totalRows.toLocaleString()}`
        : `${finalMap.records.length.toLocaleString()}`;
      reply =
        `已对照官方模板 **${tpl.templateName}** 完成 **${shownRows} 条**记录的确定性列映射与 \`apiType 1~10\` 校验：\n\n` +
        `- **已映射列**：${Object.keys(finalMap.appliedMapping).length} / ${src.headers.length} 列\n` +
        `- **未匹配列**：${finalMap.unmappedHeaders.length > 0 ? finalMap.unmappedHeaders.slice(0, 10).join("、") : "无"}\n` +
        `- **校验结果**：阻断项 **${blockingIssues.length}** 个 · 警告项 **${warningIssues.length}** 个\n` +
        `${isRowTruncated ? `- **行数超限阻断**：真实共 **${src.totalRows.toLocaleString()}** 行，超过单次上限 **${effectiveRowLimit.toLocaleString()}** 行，请拆分表格后分批上传。\n` : ""}` +
        `${skippedSheets.length > 0 ? `- **多工作表提醒**：仅转换主表「${src.sheetName || "Sheet1"}」，已跳过 ${skippedSheets.join("、")}。\n` : ""}\n` +
        `请在下方 **草稿预览卡片** 中审核 JSON 内容后，选择 **导出 \`.json\`**、**打包 \`.zip\`**、**转入分片上传**，或将第 1 条 **写入官网自动暂存（\`dataTempStorage\`）**。`;
    }

    push(
      `[数据转换 Agent] 草稿构建完成：${finalMap.records.length} 条，建议文件名 ${built.suggestedFileName}，阻断=${blockingIssues.length}，警告=${warningIssues.length}。`
    );

    const mode2Clarify = clarify.getEmittedCard();
    return {
      activeAgent: "数据转换与在线填报 Agent",
      stage: state.stage,
      cards: mode2Clarify ? [draftCard, ...artifactCards, mode2Clarify] : [draftCard, ...artifactCards],
      trace: traces,
      thinking,
      thinkingDurationMs,
      finalReply: reply
    };
  }

  /* ==================== Mode 3: Single-Record Online Form Draft (Text -> dataTempJson) ==================== */
  const rawText = (src?.rawText || promptText || "").trim();
  const kv = extractKeyValueRowFromText(rawText);
  const detMapped =
    kv.headers.length > 0
      ? mapTabularRowsToRecords(kv.headers, [kv.row], rawTemplateJson)
      : null;

  let flatDraft: Record<string, unknown> =
    detMapped && Object.keys(detMapped.records[0]?.flat || {}).length > 0
      ? detMapped.records[0].flat
      : buildTemplateSkeleton(rawTemplateJson).flat;

  let thinking = "";
  let thinkingDurationMs = 0;
  let reply = "";

  if (deps.provider && (deps.provider.apiKey || deps.createModel) && rawText) {
    try {
      const [sysPrompt, userPrompt] = await Promise.all([
        loadAgentSystemPrompt("transform-agent/system.md"),
        loadPrompt("transform-agent/user.md", {
          modeLabel: "单条记录文本提取 → 官网在线填报扁平 dataTempJson 草稿",
          datasetInfo: datasetInfoText,
          templateInfo: templateInfoText,
          compactSchema,
          sourceSummary: `确定性键值对预提取：命中 ${kv.headers.length} 项。`,
          samplePreview: redactSensitiveText(rawText, 2400),
          validationSummary: "将在提取完成后对 singleRecordFlat 执行 apiType 1~10 确定性校验。",
          userPrompt: redactSensitiveText(rawText, 6000)
        })
      ]);
      const loop = await runReActAgentLoop({
        provider: deps.provider,
        systemPrompt: sysPrompt,
        userPrompt,
        userImages: state.userImages,
        tools: readOnlyTools,
        maxSteps: 3,
        signal: deps.signal,
        getEarlyStopReply: clarify.getEarlyStopReply,
        emitter: {
          onTrace: push,
          onThinking: deps.onThinking,
          onToken: deps.onToken,
          onStreamReset: deps.onStreamReset
        },
        createModel: deps.createModel
      });
      thinking = loop.thinking;
      thinkingDurationMs = loop.thinkingDurationMs;
      const llmStruct = parseTransformLlmJson(loop.text);
      if (llmStruct?.singleRecordFlat) {
        const normalizedFlat = contentToFlatDataTempJson(llmStruct.singleRecordFlat, rawTemplateJson);
        flatDraft =
          detMapped && Object.keys(detMapped.records[0]?.flat || {}).length > 0
            ? deepMergeFlat(flatDraft, normalizedFlat)
            : normalizedFlat;
        push(`[数据转换 Agent] 已提取在线填报扁平草稿（顶层区块：${Object.keys(flatDraft).join("、") || "空"}）。`);
      }
      reply = stripTrailingJsonBlock(loop.text);
    } catch (err) {
      if (isRethrowableAgentError(err, deps.signal)) throw err;
      push(`[数据转换 Agent] 文本提取降级为确定性模板骨架（${err instanceof Error ? err.message : "ERROR"}）。`);
    }
  }

  const orderedFlat = contentToFlatDataTempJson(flatDraft, rawTemplateJson);
  const sectionedContent = flatBlocksToBatchContent(orderedFlat, rawTemplateJson);
  const val = validateRecordsAgainstTemplate([orderedFlat], rawTemplateJson);
  const built = buildBatchJsonEnvelope({
    datasetId: target.datasetId || "0",
    templateId: tpl.templateId,
    templateName: tpl.templateName,
    templateJson: rawTemplateJson,
    records: [sectionedContent]
  });

  const allIssues = schemaIssuesToValidationIssues(val.issues);
  if (!target.datasetId) {
    allIssues.push({
      code: "MISSING_TARGET_DATASET",
      severity: "blocking",
      message: "尚未选定目标数据集，请先在原页选择数据集后再写入自动暂存或提交。"
    });
  }
  const cachedSingle = await persistDraftJsonToCache(
    built.suggestedFileName,
    built.jsonText,
    1,
    tpl.templateName
  );
  const singleOversize = built.jsonText.length > TRANSFORM_CONFIG.maxInlineCardJsonChars;
  if (singleOversize && !cachedSingle.artifactId) {
    allIssues.push({
      code: "DRAFT_CACHE_WRITE_FAILED",
      severity: "blocking",
      message: "草稿体积较大且写入本地 CacheStorage 失败，为避免导出残缺 JSON 已阻断操作。"
    });
  }
  const blockingIssues = allIssues.filter((i) => i.severity === "blocking");
  const warningIssues = allIssues.filter((i) => i.severity === "warning");

  const draftCard: AgentActionCard = {
    kind: "draft_preview",
    title: `在线填报草稿（${tpl.templateName}）`,
    data: {
      mode: "online_form",
      sourceKind: "text",
      sourceFileName: null,
      sourceFileIdLocal: null,
      hasZipAttachments: false,
      zipAttachmentCount: 0,
      datasetId: target.datasetId,
      datasetName: target.datasetName || "未选定数据集",
      templateId: tpl.templateId,
      templateName: tpl.templateName,
      sampleMode,
      hasSampleToggle,
      dataCount: target.dataCount,
      isLargeProd,
      recordCount: 1,
      totalSourceRows: 1,
      suggestedFileName: built.suggestedFileName,
      appliedMapping: detMapped?.appliedMapping || {},
      unmappedHeaders: detMapped?.unmappedHeaders || [],
      referencedAttachments: val.referencedAttachments,
      missingAttachments: val.missingAttachments,
      blockingIssues,
      warningIssues,
      draftArtifactId: cachedSingle.artifactId,
      batchJsonByteLength: cachedSingle.byteLength,
      batchJsonPreviewOnly: singleOversize,
      batchJsonTruncated: singleOversize && !cachedSingle.artifactId,
      batchJsonText: singleOversize
        ? built.jsonText.slice(0, TRANSFORM_CONFIG.maxStoredPreviewChars)
        : built.jsonText,
      firstFlatDataTempJson: orderedFlat,
      firstContent: sectionedContent
    }
  };

  if (!reply) {
    reply =
      `已依据模板 **${tpl.templateName}** 生成单条 **在线填报扁平草稿（\`dataTempJson\`）**（包含 ${Object.keys(orderedFlat).length} 个顶层区块），并完成 \`apiType 1~10\` 校验（阻断 **${blockingIssues.length}** · 警告 **${warningIssues.length}**）。\n\n` +
      `你可以在下方卡片预览草稿、可选上传单条附件（\`POST /common/upload\`），确认后点击 **「写入官网自动暂存」**，刷新页面即可触发官网原生「发现暂存数据 → 继续填写」回填整个表单。`;
  }

  const mode3Clarify = clarify.getEmittedCard();
  if (mode3Clarify) {
    return {
      activeAgent: "数据转换与在线填报 Agent",
      stage: state.stage,
      cards: [...artifactCards, mode3Clarify],
      trace: traces,
      thinking,
      thinkingDurationMs,
      finalReply: reply || clarify.getEarlyStopReply() || "请在下方选择框中确认细节后我再继续生成草稿："
    };
  }

  return {
    activeAgent: "数据转换与在线填报 Agent",
    stage: state.stage,
    cards: [draftCard, ...artifactCards],
    trace: traces,
    thinking,
    thinkingDurationMs,
    finalReply: reply
  };
}
