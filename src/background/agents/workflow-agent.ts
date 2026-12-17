import { tool } from "@langchain/core/tools";
import { z } from "zod";
import { formatPageContextForAgent } from "../../shared/agent-control.js";
import {
  UPLOAD_PHASE_LABELS,
  type AgentActionCard,
  type ProviderConfig
} from "../../shared/constants.js";
import type { PlatformApiClient } from "../platform-api.js";
import { looksLikeNavigationQuery } from "../../shared/platform-routes.js";
import { createReadOnlyDownloadTools } from "./download-tools.js";
import { buildNavigationSuggestion, createReadOnlyNavigationTools } from "./navigation-tools.js";
import { createClarificationTool } from "./clarify-tools.js";
import { isRethrowableAgentError, runReActAgentLoop, type ReActRunOptions } from "./llm-factory.js";
import { loadAgentSystemPrompt, loadPrompt } from "./prompt-loader.js";
import type { UploadGraphState, UploadGraphUpdate } from "./state.js";

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

/**
 * Sub-Agent 3: Page Linkage, Batch Confirmation & General Q&A ReAct Agent.
 * - After dataset filled on page (Image 1 -> Image 2): recommends 批量上传 + confirms 内容数据/样例数据.
 * - After switched to batch mode (Image 2 -> Image 3): shows final upload confirmation card.
 * - On general user chat: runs a LangChain ReAct loop with platform read-only tools.
 */
export async function runWorkflowAgentNode(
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

  // Case 1: Page just transitioned Image 1 -> Image 2 (科学分类 & 选择数据集 filled)
  if (state.intent === "dataset_filled" && state.selectedCandidate) {
    const ds = state.selectedCandidate;
    const hasSampleToggle = ds.dataVisibility === "2" || Boolean(state.pageState?.hasSampleToggle);
    const isLargeProd = (ds.dataCount ?? 0) >= 1000;

    push(
      `[页面联动 Agent] 已确认原页选中数据集「${ds.datasetName}」，当前上传方式=${state.pageState?.uploadMode || "inline"}，dataVisibility=${ds.dataVisibility || "?"}。`
    );

    const card: AgentActionCard = {
      kind: "batch_switch_confirm",
      title: "步骤 2：推荐切换至「批量上传」",
      data: {
        datasetId: ds.datasetId,
        datasetName: ds.datasetName,
        templateId: ds.templateId,
        templateName: ds.templateName,
        catalogPathText: ds.catalogPathNames.join(" / ") || ds.catalogName || "",
        hasSampleToggle,
        sampleMode: state.sampleMode || state.pageState?.sampleMode || "0",
        dataCount: ds.dataCount,
        isLargeProd,
        filename: state.fileReport?.filename || null,
        sizeText: state.fileReport ? formatBytes(state.fileReport.size) : null
      }
    };

    const sampleTip = hasSampleToggle
      ? `\n\n> 该数据集支持选择上传位置（**内容数据 / 样例数据**）${isLargeProd ? `，且当前已有 **${ds.dataCount?.toLocaleString()}** 条正式数据，测试上传请务必留意选择` : ""}。`
      : "";

    const reply =
      `已为你自动填充原页面的 **科学分类** 与 **选择数据集（${ds.datasetName}）**！\n\n` +
      `由于你准备的是批量数据文件${state.fileReport ? `（\`${state.fileReport.filename}\`，${formatBytes(state.fileReport.size)}）` : ""}，**推荐使用「批量上传」模式**。` +
      sampleTip +
      `\n\n确认后点击下方按钮，我将把原页面自动切换至「批量上传」界面。`;

    return {
      activeAgent: "页面联动与上传 Agent",
      stage: "awaiting_batch_switch",
      cards: [card],
      trace: traces,
      finalReply: reply
    };
  }

  // Case 2: Page just transitioned Image 2 -> Image 3 (批量上传 active)
  if (state.intent === "batch_switched" && state.selectedCandidate) {
    const ds = state.selectedCandidate;
    const report = state.fileReport;
    const sampleMode = state.sampleMode || state.pageState?.sampleMode || "0";

    // Re-check ID consistency between file and selected dataset
    const idMismatch =
      Boolean(report?.datasetId && report.datasetId !== ds.datasetId) ||
      Boolean(report?.templateId && ds.templateId && report.templateId !== ds.templateId);

    const blockingIssues = [...(report?.blockingIssues || [])];
    if (idMismatch) {
      blockingIssues.push({
        code: "TARGET_ID_MISMATCH",
        severity: "blocking",
        message: `文件内声明的 dataset/template ID (${report?.datasetId || "?"} / ${report?.templateId || "?"}) 与当前所选目标 (${ds.datasetId} / ${ds.templateId || "?"}) 不一致，已阻断上传。`
      });
    }

    const warningIssues = [...(report?.warningIssues || [])];
    if (ds.templateName) {
      if (report?.jsonFilename) {
        const jBase = report.jsonFilename.split("/").pop() || report.jsonFilename;
        if (!jBase.includes(ds.templateName)) {
          warningIssues.push({
            code: "TEMPLATE_NAME_NOT_IN_FILENAME",
            severity: "warning",
            message: `JSON 数据文件名（${report.jsonFilename}）未包含模板名称「${ds.templateName}」，平台可能拒绝识别模板。`
          });
        }
      } else if (report?.excelFilename) {
        const eBase = report.excelFilename.split("/").pop() || report.excelFilename;
        if (!eBase.includes(ds.templateName)) {
          warningIssues.push({
            code: "TEMPLATE_NAME_NOT_IN_FILENAME",
            severity: "warning",
            message: `Excel 文件名（${report.excelFilename}）未包含模板名称「${ds.templateName}」，平台批量导入要求保留下载模板文件名中的模板名称。`
          });
        }
      } else if (report?.csvFilename) {
        const cBase = report.csvFilename.split("/").pop() || report.csvFilename;
        if (!cBase.includes(ds.templateName)) {
          warningIssues.push({
            code: "TEMPLATE_NAME_NOT_IN_FILENAME",
            severity: "warning",
            message: `CSV 文件名（${report.csvFilename}）未包含模板名称「${ds.templateName}」，平台可能无法按文件名识别模板。`
          });
        }
      }
    }

    const canUpload = Boolean(report) && blockingIssues.length === 0;
    const hasSampleToggle = ds.dataVisibility === "2" || Boolean(state.pageState?.hasSampleToggle);
    const isLargeProd = (ds.dataCount ?? 0) >= 1000;
    const skippedPageLink = state.userPrompt === "skip_page_link";
    push(
      `[页面联动 Agent] ${skippedPageLink ? "已按用户选择跳过原页 DOM 联动" : "原页已切换至「批量上传」视图"}；最终上传前核验：canUpload=${canUpload}，阻断=${blockingIssues.length}，警告=${warningIssues.length}。`
    );

    const confirmCard: AgentActionCard = {
      kind: "upload_confirm",
      title: skippedPageLink ? "最终上传确认（直连官方分片通道）" : "最终上传确认",
      data: {
        datasetId: ds.datasetId,
        datasetName: ds.datasetName,
        templateId: ds.templateId,
        templateName: ds.templateName,
        catalogPathText: ds.catalogPathNames.join(" / ") || ds.catalogName || "",
        hasSampleToggle,
        isLargeProd,
        skippedPageLink,
        sampleMode,
        sampleLabel: sampleMode === "1" ? "样例数据" : "内容数据",
        dataCount: ds.dataCount,
        filename: report?.filename || "未选择文件",
        sizeText: report ? formatBytes(report.size) : "0 B",
        totalChunks: report?.totalChunks || 0,
        recordCount: report?.recordCount ?? null,
        imageCount: report?.imageCount ?? 0,
        referencedAttachmentCount: report?.referencedAttachmentCount ?? 0,
        missingAttachmentCount: report?.missingAttachments.length ?? 0,
        blockingIssues,
        warningIssues,
        canUpload
      }
    };

    const reply = canUpload
      ? skippedPageLink
        ? `已跳过原页 DOM 联动并保留本地文件句柄。请核对下方卡片中的文件信息、目标数据集（**${ds.datasetName}**）与上传位置（**${sampleMode === "1" ? "样例数据" : "内容数据"}**），确认无误后点击 **「确认并开始上传」** 即可直接走官方 5 MiB 分片通道。`
        : `已为你一步完成原页 **科学分类 / 数据集填充** 并切换至 **批量上传** 状态。请核对下方卡片中的文件信息、目标数据集与上传位置（**${sampleMode === "1" ? "样例数据" : "内容数据"}**）；确认无误后点击 **「确认并开始上传」** 即可开始上传。`
      : `${skippedPageLink ? "已跳过原页联动" : "原页面已切换至 **批量上传** 状态"}，但预检发现 **${blockingIssues.length} 项阻断性问题**，已暂停开启上传按钮。请先查看下方错误原因并修复文件。`;

    return {
      activeAgent: "页面联动与上传 Agent",
      stage: "awaiting_upload_confirm",
      cards: [confirmCard],
      trace: traces,
      finalReply: reply
    };
  }

  // Case 2.5: Diagnose failed upload / server parse error (Phase 2)
  if (state.intent === "diagnose_upload") {
    const task = state.uploadTask;
    const fileId = task?.fileId || "";
    push(
      `[报错诊断 Agent] 正在拉取 fileId=${fileId || "无"} 的服务端解析错误明细（parseErrorDetail/list）与日志（parse/log/{id}）…`
    );

    const bundle = fileId
      ? await deps.api.collectParseDiagnostics(
          fileId,
          task?.historyRecordId,
          task?.failureReason
        )
      : {
          ok: Boolean(task?.failureReason),
          fileId: "",
          historyRecordId: null,
          fileName: task?.fileName || state.fileReport?.filename || null,
          uploadPhase: task?.phase || "8",
          failureReason: task?.failureReason || "任务在获取服务端 fileId 之前失败。",
          errorTotal: 0,
          errorItems: [],
          logExcerpt: null,
          fetchedAt: Date.now(),
          notes: ["任务未生成服务端 fileId，仅基于本地与接口返回错误进行诊断。"]
        };

    push(
      `[报错诊断 Agent] 诊断资料就绪：错误明细 ${bundle.errorTotal} 条，日志长度 ${bundle.logExcerpt?.length || 0} 字符。`
    );

    const sampleLabel = (task?.sample ?? state.sampleMode) === "1" ? "样例数据" : "内容数据";
    const phase = bundle.uploadPhase || task?.phase || "6";
    const phaseLabel = UPLOAD_PHASE_LABELS[phase] || task?.phaseLabel || `阶段 ${phase}`;
    const templateId = task?.templateId || state.selectedCandidate?.templateId || state.fileReport?.templateId || "";
    const templateName = task?.templateName || state.selectedCandidate?.templateName || state.fileReport?.templateNameHint || "未知";
    const datasetId = task?.datasetId || state.selectedCandidate?.datasetId || state.fileReport?.datasetId || "";
    const datasetName = task?.datasetName || state.selectedCandidate?.datasetName || "未知";
    const fileName = task?.fileName || bundle.fileName || state.fileReport?.filename || "未知文件";

    const diagCard: AgentActionCard = {
      kind: "diagnostic_notice",
      title: `服务端报错原始摘录（${bundle.errorTotal} 条明细）`,
      data: {
        fileId: bundle.fileId,
        historyRecordId: bundle.historyRecordId,
        fileName,
        phase,
        phaseLabel,
        failureReason: bundle.failureReason || "未返回摘要原因",
        errorTotal: bundle.errorTotal,
        errorItems: bundle.errorItems.slice(0, 12).map((e) => ({
          rowIndex: e.rowIndex ?? null,
          fieldName: e.fieldName ?? null,
          errorType: e.errorType ?? null,
          errorMessage: e.errorMessage
        })),
        logExcerpt: bundle.logExcerpt ? bundle.logExcerpt.slice(0, 3000) : null,
        notes: bundle.notes
      }
    };

    let aiReply = "";
    let thinkingText = "";
    let thinkingDurationMs = 0;
    let diagClarifyCard: AgentActionCard | null = null;

    if (deps.provider && (deps.provider.apiKey || deps.createModel)) {
      try {
        const diagClarify = createClarificationTool({
          sourceIntent: "user_chat",
          sourceAgent: "报错诊断 Agent",
          onCard: (c) => {
            diagClarifyCard = c;
          },
          onTrace: push
        });
        const diagTools = [
          tool(
            async ({ templateId: tid }) => {
              const res = await deps.api.getTemplateDetail(tid);
              return JSON.stringify(
                res.ok && res.template
                  ? {
                      ok: true,
                      templateId: res.template.templateId,
                      templateName: res.template.templateName,
                      summary: res.template.summary.compactText,
                      allFieldNames: res.template.summary.allFieldNames.slice(0, 60)
                    }
                  : res
              );
            },
            {
              name: "get_template_detail",
              description: "核对目标模板真实结构、区块与必填字段，辅助定位解析报错。",
              schema: z.object({ templateId: z.string() })
            }
          ),
          tool(
            async ({ fileId: fid, pageNum }) => {
              const res = await deps.api.getParseErrorDetails({
                fileId: fid,
                historyId: bundle.historyRecordId,
                pageNum: pageNum ?? 1,
                pageSize: 25
              });
              return JSON.stringify(res);
            },
            {
              name: "get_more_parse_errors",
              description: "翻页查看更多服务端 parseErrorDetail/list 报错明细。",
              schema: z.object({
                fileId: z.string(),
                pageNum: z.number().int().min(1).optional()
              })
            }
          ),
          diagClarify.tool
        ];

        const [systemPrompt, userPrompt] = await Promise.all([
          loadAgentSystemPrompt("diagnose-agent/system.md"),
          loadPrompt("diagnose-agent/user.md", {
            fileName,
            fileId: bundle.fileId || "无",
            datasetName,
            datasetId: datasetId || "未知",
            templateName,
            templateId: templateId || "未知",
            sampleLabel,
            phase,
            phaseLabel,
            failureReason: bundle.failureReason || "服务端未返回具体 failureReason",
            filePreview: state.fileReport?.samplePreview || "当前会话无本地预检摘要",
            errorTotal: bundle.errorTotal,
            errorItemsJson:
              bundle.errorItems.length > 0
                ? JSON.stringify(
                    bundle.errorItems.slice(0, 15).map((e) => ({
                      rowIndex: e.rowIndex,
                      fieldName: e.fieldName,
                      errorType: e.errorType,
                      errorMessage: e.errorMessage
                    }))
                  )
                : "（平台未返回逐条错误明细）",
            historyRecordId: bundle.historyRecordId || "未知",
            logExcerpt: bundle.logExcerpt ? bundle.logExcerpt.slice(0, 4000) : "（无解析日志正文）",
            extraNotesSection:
              bundle.notes.length > 0 ? `\n【附加说明】\n${bundle.notes.join("\n")}\n` : ""
          })
        ]);

        const react = await runReActAgentLoop({
          provider: deps.provider,
          systemPrompt,
          userPrompt,
          tools: diagTools,
          maxSteps: 4,
          signal: deps.signal,
          createModel: deps.createModel,
          getEarlyStopReply: diagClarify.getEarlyStopReply,
          emitter: {
            onTrace: (t) => push(`[诊断 ReAct] ${t}`),
            onThinking: deps.onThinking,
            onToken: deps.onToken,
            onStreamReset: deps.onStreamReset
          }
        });
        aiReply = react.text;
        thinkingText = react.thinking;
        thinkingDurationMs = react.thinkingDurationMs;
      } catch (err) {
        if (isRethrowableAgentError(err, deps.signal)) throw err;
        push(
          `[报错诊断 Agent] 模型生成诊断失败（${err instanceof Error ? err.message : "LLM_ERROR"}），已回退为确定性报错汇总。`
        );
      }
    }

    if (!aiReply) {
      const lines: string[] = [
        `### 上传 / 解析失败诊断汇总`,
        `- **文件**：\`${fileName}\`（${bundle.fileId ? `fileId: \`${bundle.fileId}\`` : "尚未生成 fileId"}）`,
        `- **阶段**：\`phase=${phase}\`（**${phaseLabel}**）`,
        `- **失败原因**：${bundle.failureReason || "平台未返回摘要原因"}`
      ];
      if (bundle.errorItems.length > 0) {
        lines.push(`\n**前 ${Math.min(5, bundle.errorItems.length)} 条错误明细（共 ${bundle.errorTotal} 条）：**`);
        for (const item of bundle.errorItems.slice(0, 5)) {
          const loc = [
            item.rowIndex != null ? `第 ${item.rowIndex} 行/条` : "",
            item.fieldName ? `字段「${item.fieldName}」` : ""
          ]
            .filter(Boolean)
            .join(" ");
          lines.push(`- ${loc ? `${loc}：` : ""}${item.errorMessage}`);
        }
      }
      lines.push(
        `\n请参考下方原始报错卡片修复数据文件后，重新拖入压缩包触发本地预检与上传。${!deps.provider ? "（配置大模型后可获得逐字段深度修复建议）" : ""}`
      );
      aiReply = lines.join("\n");
    }

    return {
      activeAgent: "报错诊断 Agent",
      stage: "failed",
      cards: diagClarifyCard ? [diagCard, diagClarifyCard] : [diagCard],
      trace: traces,
      thinking: thinkingText,
      thinkingDurationMs,
      finalReply: aiReply
    };
  }

  // Case 3: General natural language chat with LangChain ReAct tools
  if (!deps.provider || (!deps.provider.apiKey && !deps.createModel)) {
    if (looksLikeNavigationQuery(state.userPrompt)) {
      push("[页面导航兜底] 未配置大模型，已使用本地路由同义词引擎匹配候选跳转页面。");
      const nav = await buildNavigationSuggestion(
        { query: state.userPrompt },
        { api: deps.api, currentUrl: state.pageState?.url }
      );
      const count = nav.data.candidates.length;
      const tip = nav.data.summaryNote ? `${nav.data.summaryNote}\n\n` : "";
      const authTip = nav.data.authorized === false ? "部分页面需先登录平台账号。" : "";
      return {
        activeAgent: "页面联动与上传 Agent",
        cards: [nav.card],
        trace: traces,
        finalReply:
          `${tip}已通过本地路由匹配为你整理了 **${count}** 个候选页面（当前未配置大模型，复杂口语理解可在右上角 **⚙️ 设置** 中配置模型）。${authTip}请点击下方卡片在当前窗口前往目标页面：`
      };
    }

    return {
      activeAgent: "页面联动与上传 Agent",
      trace: traces,
      finalReply:
        "尚未配置大模型供应商。请点击顶栏右上角 **⚙️ 设置**，填入 OpenAI 兼容 Base URL、API 密钥并点击 **「获取模型」** 保存后，即可与多 Agent 对话；你也可以直接拖入 ZIP 文件先体验确定性解析与数据集匹配，或直接说“去上传页 / 打开模板库 / 我的数据集”获取页面跳转卡片。"
    };
  }

  const generatedCards: AgentActionCard[] = [];
  const upsertNavCard = (card: AgentActionCard) => {
    const idx = generatedCards.findIndex((c) => c.kind === "page_navigation");
    if (idx >= 0) {
      generatedCards[idx] = card;
    } else {
      generatedCards.push(card);
    }
  };
  const downloadTools = createReadOnlyDownloadTools({
    api: deps.api,
    signal: deps.signal,
    onTrace: push,
    onArtifactCard: (card) => generatedCards.push(card)
  });
  const navigationTools = createReadOnlyNavigationTools({
    api: deps.api,
    currentUrl: state.pageState?.url,
    onTrace: push,
    onNavigationCard: upsertNavCard
  });

  const clarify = createClarificationTool({
    sourceIntent: "user_chat",
    sourceAgent: "页面联动与上传 Agent",
    onCard: (card) => generatedCards.push(card),
    onTrace: push
  });

  const tools = [
    tool(
      async () => JSON.stringify(await deps.api.getAuthStatus()),
      {
        name: "get_auth_status",
        description: "查看当前材料平台登录账号与部门信息（绝不返回 Token）。",
        schema: z.object({})
      }
    ),
    tool(
      async ({ catalogId }) => JSON.stringify(await deps.api.getWritableDatasets(catalogId ? [catalogId] : undefined)),
      {
        name: "list_writable_datasets",
        description: "查询当前登录账号在上传页可上传的数据集列表。",
        schema: z.object({ catalogId: z.string().optional() })
      }
    ),
    tool(
      async ({ datasetId }) => JSON.stringify(await deps.api.getDatasetDetail(datasetId)),
      {
        name: "get_dataset_detail",
        description: "查询指定数据集详情及绑定模板 ID。",
        schema: z.object({ datasetId: z.string() })
      }
    ),
    tool(
      async ({ templateId }) => {
        const res = await deps.api.getTemplateDetail(templateId);
        return JSON.stringify(
          res.ok && res.template
            ? {
                ok: true,
                templateId: res.template.templateId,
                templateName: res.template.templateName,
                summary: res.template.summary.compactText
              }
            : res
        );
      },
      {
        name: "get_template_detail",
        description: "查询指定模板结构摘要（对象/操作/结果区域及必填项）。",
        schema: z.object({ templateId: z.string() })
      }
    ),
    tool(
      async ({ keyword, pageNum, pageSize, scope }) => {
        const safeSize = Math.max(1, Math.min(50, Math.floor(pageSize ?? 20)));
        const safePage = Math.max(1, Math.floor(pageNum ?? 1));
        const mode = scope || "all";
        const res =
          mode === "mine"
            ? await deps.api.getUserTemplates({ keyword: keyword || "", pageNum: safePage, pageSize: safeSize })
            : mode === "public"
              ? await deps.api.searchTemplateWarehouse(keyword || "", safePage, safeSize, "0")
              : await deps.api.searchAccessibleTemplates(keyword || "", safePage, safeSize, "0");
        return JSON.stringify(
          res.ok
            ? {
                ok: true,
                scope: mode,
                pageNum: safePage,
                pageSize: safeSize,
                total: res.total,
                templates: res.templates.map((t) => ({
                  templateId: t.templateId,
                  templateName: t.templateName,
                  visibility: t.visibility === "1" ? "私有" : t.visibility === "0" ? "公开" : t.visibility ?? null,
                  reviewStatus: t.reviewStatus ?? null,
                  disableStatus: t.disableStatus ?? null,
                  directoryIds: t.directoryIds ?? [],
                  directoryName: t.directoryName ?? null,
                  sourceScope: t.sourceScope ?? null
                }))
              }
            : res
        );
      },
      {
        name: "search_template_warehouse",
        description:
          "只读检索数据模板（默认 scope='all' 同时检索当前账号「我的私有/公开模板」与全站公开模板库，优先展示我的模板；也可指定 scope='mine' 仅查个人模板或 scope='public' 仅查公开库）。如需批量打包下载请直接调用 package_platform_templates_zip。",
        schema: z.object({
          keyword: z.string().optional(),
          scope: z.enum(["all", "mine", "public"]).optional(),
          pageNum: z.number().int().min(1).optional(),
          pageSize: z.number().int().min(1).max(50).optional()
        })
      }
    ),
    tool(
      async () => {
        const res = await deps.api.getUploadHistory(1, 10);
        return JSON.stringify(
          res.ok
            ? {
                ok: true,
                total: res.total,
                recent: res.rows.slice(0, 8).map((r) => ({
                  fileId: r.fileId,
                  fileName: r.originalFileName || r.fileName,
                  uploadPhase: r.uploadPhase,
                  operateResult: r.operateResult,
                  resolveResult: r.resolveResult,
                  createTime: r.createTime
                }))
              }
            : res
        );
      },
      {
        name: "get_recent_upload_history",
        description: "查询当前账号最近的平台上传与解析历史记录。",
        schema: z.object({})
      }
    ),
    tool(
      async ({ fileId, historyRecordId }) => {
        const bundle = await deps.api.collectParseDiagnostics(fileId, historyRecordId);
        return JSON.stringify({
          ok: bundle.ok,
          fileId: bundle.fileId,
          historyRecordId: bundle.historyRecordId,
          uploadPhase: bundle.uploadPhase,
          failureReason: bundle.failureReason,
          errorTotal: bundle.errorTotal,
          errorItems: bundle.errorItems.slice(0, 15).map((e) => ({
            rowIndex: e.rowIndex,
            fieldName: e.fieldName,
            errorMessage: e.errorMessage
          })),
          logExcerpt: bundle.logExcerpt ? bundle.logExcerpt.slice(0, 3000) : null,
          notes: bundle.notes
        });
      },
      {
        name: "fetch_parse_diagnostics",
        description: "根据 fileId 拉取平台上传/解析失败的错误明细（parseErrorDetail/list）与解析日志（parse/log/{id}）。",
        schema: z.object({
          fileId: z.string().describe("上传任务 fileId"),
          historyRecordId: z.string().optional().describe("可选的历史记录主键 id")
        })
      }
    ),
    ...downloadTools,
    ...navigationTools,
    clarify.tool
  ];

  const contextSummary = [
    formatPageContextForAgent(state.pageState),
    `当前页面原始快照：${state.pageState ? JSON.stringify(state.pageState) : "未知"}`,
    `当前工作流阶段：${state.stage}`,
    state.fileReport ? `当前已暂存文件：${state.fileReport.samplePreview}` : "当前尚未暂存文件",
    state.selectedCandidate
      ? `当前已选数据集：${state.selectedCandidate.datasetName} (${state.selectedCandidate.datasetId})`
      : "当前尚未选定数据集"
  ].join("\n");

  const [systemPrompt, userPrompt] = await Promise.all([
    loadAgentSystemPrompt("workflow-agent/system.md"),
    loadPrompt("workflow-agent/user.md", {
      contextSummary,
      userPrompt: state.userPrompt
    })
  ]);

  let react: Awaited<ReturnType<typeof runReActAgentLoop>>;
  try {
    react = await runReActAgentLoop({
      provider: deps.provider,
      systemPrompt,
      userPrompt,
      userImages: state.userImages,
      history: state.messages,
      tools,
      maxSteps: 6,
      signal: deps.signal,
      createModel: deps.createModel,
      getEarlyStopReply: clarify.getEarlyStopReply,
      getMissingToolNudge: ({ visibleText }) => {
        if (generatedCards.length > 0 || clarify.getEmittedCard()) return null;
        const phantomCardClaim =
          /(?:请(?:在|点击|查看)下方(?:的)?(?:候选|导航|跳转|下载|导出)卡片|已为你(?:准备|生成).{0,10}(?:跳转|导航|下载|导出)卡片)/i.test(
            visibleText
          );
        if (phantomCardClaim) {
          return {
            nudge:
              "【系统纠偏】你刚才在文字里提到了下方导航/下载卡片，但本轮尚未实际调用 suggest_platform_navigation 或只读打包导出工具，侧栏没有任何卡片！请立即调用对应工具产出真实卡片。",
            fallbackText:
              "⚠️ 本轮模型未能实际生成对应的导航/下载卡片，请点击下方「重做」按钮重试。"
          };
        }
        return null;
      },
      emitter: {
        onTrace: (t) => push(`[助手 ReAct] ${t}`),
        onThinking: deps.onThinking,
        onToken: deps.onToken,
        onStreamReset: deps.onStreamReset
      }
    });
  } catch (err) {
    const code = (err as { code?: string })?.code;
    if (
      code !== "AGENT_ABORTED" &&
      code !== "VISION_NOT_SUPPORTED" &&
      looksLikeNavigationQuery(state.userPrompt)
    ) {
      push(
        `[页面导航兜底] 模型调用失败（${err instanceof Error ? err.message : "LLM_ERROR"}），已自动回退至本地路由检索。`
      );
      const nav = await buildNavigationSuggestion(
        { query: state.userPrompt },
        { api: deps.api, currentUrl: state.pageState?.url }
      );
      upsertNavCard(nav.card);
      return {
        activeAgent: "页面联动与上传 Agent",
        cards: generatedCards,
        trace: traces,
        finalReply:
          `模型暂时不可用，已自动为你切换本地路由匹配并生成 **${nav.data.candidates.length}** 个候选页面。${nav.data.summaryNote ? `${nav.data.summaryNote}` : "请点击下方卡片前往目标页面："}`
      };
    }
    throw err;
  }

  return {
    activeAgent: "页面联动与上传 Agent",
    cards: generatedCards,
    trace: traces,
    thinking: react.thinking,
    thinkingDurationMs: react.thinkingDurationMs,
    finalReply: react.text
  };
}
