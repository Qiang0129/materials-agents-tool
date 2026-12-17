import { tool } from "@langchain/core/tools";
import { z } from "zod";
import { formatPageContextForAgent } from "../../shared/agent-control.js";
import type {
  AgentActionCard,
  DatasetExportCardData,
  PlatformActionCardData,
  PlatformActionRiskLevel,
  PlatformActionType
} from "../../shared/constants.js";
import {
  formatDatasetVisibility,
  formatDisableStatus,
  formatReviewStatus,
  formatTemplateVisibility
} from "../../shared/platform-assets.js";
import { createClarificationTool } from "./clarify-tools.js";
import { runReActAgentLoop } from "./llm-factory.js";
import { createReadOnlyNavigationTools } from "./navigation-tools.js";
import { loadAgentSystemPrompt, loadPrompt } from "./prompt-loader.js";
import type { UploadGraphState, UploadGraphUpdate } from "./state.js";
import type { OrchestratorDeps } from "./supervisor.js";

function truncateRecordPreview(row: Record<string, unknown>, maxKeys = 10): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const entries = Object.entries(row);
  let kept = 0;
  for (const [k, v] of entries) {
    if (kept >= maxKeys) {
      out._moreFields = entries.length - kept;
      break;
    }
    if (v === null || v === undefined || v === "") continue;
    if (typeof v === "string") {
      out[k] = v.length > 140 ? `${v.slice(0, 140)}…` : v;
    } else if (typeof v === "number" || typeof v === "boolean") {
      out[k] = v;
    } else if (typeof v === "object") {
      const s = JSON.stringify(v);
      out[k] = s.length > 180 ? `${s.slice(0, 180)}…` : s;
    }
    kept++;
  }
  return out;
}

export async function runAssetAdminAgentNode(
  state: UploadGraphState,
  deps: OrchestratorDeps
): Promise<UploadGraphUpdate> {
  const trace: string[] = [];
  const push = (m: string) => {
    trace.push(m);
    deps.onTrace?.(m);
  };

  if (!deps.provider || (!deps.provider.apiKey && !deps.createModel)) {
    return {
      activeAgent: "个人资产与全流程管理 Agent",
      finalReply: "尚未配置有效的模型 API Key，请先点击右上角设置图标补全 API Key 后再试。",
      trace
    };
  }

  const generatedCards: AgentActionCard[] = [];
  const upsertNavCard = (card: AgentActionCard) => {
    const idx = generatedCards.findIndex((c) => c.kind === "page_navigation");
    if (idx >= 0) generatedCards[idx] = card;
    else generatedCards.push(card);
  };

  let proposedActionCount = 0;
  const navigationTools = createReadOnlyNavigationTools({
    api: deps.api,
    currentUrl: state.pageState?.url,
    onTrace: push,
    onNavigationCard: upsertNavCard
  });

  const clarify = createClarificationTool({
    sourceIntent: "manage_assets",
    sourceAgent: "个人资产与全流程管理 Agent",
    onCard: (card) => generatedCards.push(card),
    onTrace: push
  });

  const tools = [
    tool(
      async ({ assetKind, keyword, visibility, reviewStatus, disableStatus, pageNum, pageSize }) => {
        const kind = assetKind === "fragment" ? "fragment" : "template";
        const params = {
          keyword: keyword || "",
          visibility,
          reviewStatus,
          disableStatus,
          pageNum: pageNum ?? 1,
          pageSize: Math.min(50, Math.max(1, pageSize ?? 20))
        };
        const res =
          kind === "fragment"
            ? await deps.api.getUserFragments(params).then((r) => ({
                ok: r.ok,
                total: r.total,
                items: r.fragments,
                code: r.code
              }))
            : await deps.api.getUserTemplates(params).then((r) => ({
                ok: r.ok,
                total: r.total,
                items: r.templates,
                code: r.code
              }));
        if (!res.ok) return JSON.stringify({ ok: false, code: res.code });
        return JSON.stringify({
          ok: true,
          assetKind: kind,
          total: res.total,
          items: res.items.map((t) => ({
            templateId: t.templateId,
            templateName: t.templateName,
            templateType: t.templateType || (kind === "fragment" ? "1" : "0"),
            visibility: formatTemplateVisibility(t.visibility),
            visibilityCode: t.visibility ?? null,
            reviewStatus: formatReviewStatus(t.reviewStatus),
            reviewStatusCode: t.reviewStatus ?? null,
            disableStatus: formatDisableStatus(t.disableStatus),
            disableStatusCode: t.disableStatus ?? null,
            directoryIds: t.directoryIds || [],
            directoryName: t.directoryName || null,
            description: t.templateDescription || "",
            createTime: t.createTime || null
          }))
        });
      },
      {
        name: "list_my_templates",
        description:
          "只读查询当前登录账号「我的模板」（templateByUser/list）或「我的模板片段」（fragmentByUser/list），完整覆盖私有、公开、待审与已停用记录。",
        schema: z.object({
          assetKind: z.enum(["template", "fragment"]).optional().describe("默认 template（数据模板）；传 fragment 查模板片段"),
          keyword: z.string().optional().describe("按名称关键词过滤"),
          visibility: z.enum(["0", "1"]).optional().describe("0=公开, 1=私有"),
          reviewStatus: z.string().optional().describe("审核状态码：0待审/1已通过/2未通过/3待提交/4审核中"),
          disableStatus: z.enum(["1", "2"]).optional().describe("1=正常, 2=已停用"),
          pageNum: z.number().int().min(1).optional(),
          pageSize: z.number().int().min(1).max(50).optional()
        })
      }
    ),
    tool(
      async ({ keyword, pageNum, pageSize }) => {
        const res = await deps.api.getUserDatasets(pageNum ?? 1, Math.min(50, Math.max(1, pageSize ?? 25)));
        if (!res.ok) return JSON.stringify({ ok: false, code: res.code });
        const kw = String(keyword || "").trim().toLowerCase();
        const filtered = kw
          ? res.datasets.filter(
              (d) =>
                d.datasetName.toLowerCase().includes(kw) ||
                (d.templateName || "").toLowerCase().includes(kw) ||
                d.datasetId === kw
            )
          : res.datasets;
        return JSON.stringify({
          ok: true,
          total: res.total,
          matched: filtered.length,
          datasets: filtered.slice(0, 30).map((d) => ({
            datasetId: d.datasetId,
            datasetName: d.datasetName,
            templateId: d.templateId,
            templateName: d.templateName,
            dataVisibility: formatDatasetVisibility(d.dataVisibility),
            dataVisibilityCode: d.dataVisibility,
            dataCount: d.dataCount,
            reviewStatus: formatReviewStatus(d.reviewStatus),
            reviewStatusCode: d.reviewStatus,
            deptName: d.deptName
          }))
        });
      },
      {
        name: "list_my_datasets",
        description: "只读查询当前登录账号「我的数据集」列表（datasetByUser/datasetReviewList），支持按名称或模板名筛选。",
        schema: z.object({
          keyword: z.string().optional().describe("可选数据集名称/模板名关键词"),
          pageNum: z.number().int().min(1).optional(),
          pageSize: z.number().int().min(1).max(50).optional()
        })
      }
    ),
    tool(
      async ({ assetKind, id }) => {
        const targetId = String(id || "").trim();
        if (!targetId) return JSON.stringify({ ok: false, error: "缺少目标 ID。" });
        if (assetKind === "dataset") {
          const [detailRes, logsRes, sampleRes, preLogsRes, submitCntRes, delCntRes] = await Promise.all([
            deps.api.getDatasetDetail(targetId),
            deps.api.getDatasetReviewLogs(targetId),
            deps.api.checkDatasetSampleFull(targetId),
            deps.api.getDatasetPreReleaseLogs(targetId),
            deps.api.getDatasetSubmitBatchCount(targetId),
            deps.api.getDatasetDeleteBatchCount(targetId)
          ]);
          return JSON.stringify({
            ok: detailRes.ok,
            detail: detailRes.detail
              ? {
                  ...detailRes.detail,
                  dataVisibilityLabel: formatDatasetVisibility(detailRes.detail.dataVisibility),
                  reviewStatusLabel: formatReviewStatus(detailRes.detail.reviewStatus),
                  disableStatusLabel: formatDisableStatus(detailRes.detail.disableStatus)
                }
              : null,
            sampleFull: sampleRes.ok ? sampleRes.sampleFull : null,
            eligibleSubmitCount: submitCntRes.ok ? submitCntRes.count : null,
            eligibleDeleteCount: delCntRes.ok ? delCntRes.count : null,
            reviewLogs: logsRes.ok ? logsRes.logs.slice(0, 10) : [],
            reviewHistory: logsRes.ok ? logsRes.history.slice(0, 8) : [],
            preReleaseLogs: preLogsRes.ok ? preLogsRes.logs.slice(0, 8) : []
          });
        }
        const [detailRes, logsRes] = await Promise.all([
          deps.api.getTemplateDetail(targetId),
          deps.api.getTemplateReviewLogs(targetId)
        ]);
        return JSON.stringify({
          ok: detailRes.ok,
          template: detailRes.template
            ? {
                templateId: detailRes.template.templateId,
                templateName: detailRes.template.templateName,
                templateType: detailRes.template.templateType,
                visibilityLabel: formatTemplateVisibility(detailRes.template.visibility),
                reviewStatusLabel: formatReviewStatus(detailRes.template.reviewStatus),
                disableStatusLabel: formatDisableStatus(detailRes.template.disableStatus),
                directoryIds: detailRes.template.directoryIds || [],
                directoryName: detailRes.template.directoryName || null,
                description: detailRes.template.templateDescription,
                schemaSummary: detailRes.template.summary.compactText
              }
            : null,
          reviewLogs: logsRes.ok ? logsRes.logs.slice(0, 10) : []
        });
      },
      {
        name: "get_asset_detail_and_review",
        description: "只读查询指定数据集或模板的完整详情、审核记录/驳回意见（数据集还会返回样例数据是否已满）。",
        schema: z.object({
          assetKind: z.enum(["dataset", "template"]),
          id: z.string().min(1).describe("19 位 datasetId 或 templateId")
        })
      }
    ),
    tool(
      async ({ datasetId, pageNum, pageSize, includeStats }) => {
        const [queryRes, statsRes] = await Promise.all([
          deps.api.queryDatasetBusinessData({
            datasetId,
            pageNum: pageNum ?? 1,
            pageSize: Math.min(20, Math.max(1, pageSize ?? 8)),
            needMasking: true
          }),
          includeStats !== false
            ? deps.api.getDatasetBusinessStats(datasetId)
            : Promise.resolve({ ok: false, stats: null })
        ]);
        if (!queryRes.ok) {
          return JSON.stringify({ ok: false, code: queryRes.code, message: queryRes.message });
        }
        return JSON.stringify({
          ok: true,
          datasetId,
          totalRecords: queryRes.total,
          returnedCount: queryRes.rows.length,
          stats: statsRes.ok ? statsRes.stats : null,
          records: queryRes.rows.map((r) => truncateRecordPreview(r))
        });
      },
      {
        name: "query_dataset_records",
        description:
          "只读分页抽样查看某数据集内部的真实业务数据记录与统计信息（POST /business/queryBusinessData + GET /business/statisticsByDatasetId）。",
        schema: z.object({
          datasetId: z.string().min(1).describe("19 位数据集 ID"),
          pageNum: z.number().int().min(1).optional(),
          pageSize: z.number().int().min(1).max(20).optional(),
          includeStats: z.boolean().optional()
        })
      }
    ),
    tool(
      async ({ kind, keyword, pageNum, pageSize }) => {
        const res = await deps.api.listMyCollections({
          kind: kind || "dataset",
          keyword,
          pageNum: pageNum ?? 1,
          pageSize: Math.min(30, Math.max(1, pageSize ?? 15))
        });
        if (!res.ok) return JSON.stringify({ ok: false, code: res.code });
        return JSON.stringify({
          ok: true,
          kind: res.kind,
          total: res.total,
          rows: res.rows.slice(0, 20).map((r) => truncateRecordPreview(r, 8))
        });
      },
      {
        name: "list_my_collections",
        description: "只读查询当前账号的「我的收藏」（支持 dataset / template / fragment / data 四类）。",
        schema: z.object({
          kind: z.enum(["dataset", "template", "fragment", "data"]).optional(),
          keyword: z.string().optional(),
          pageNum: z.number().int().min(1).optional(),
          pageSize: z.number().int().min(1).max(30).optional()
        })
      }
    ),
    tool(
      async ({ keyword, preReleaseStatus, pageNum, pageSize }) => {
        const res = await deps.api.listPreReleaseDatasets({
          keyword,
          preReleaseStatus,
          pageNum: pageNum ?? 1,
          pageSize: Math.min(30, Math.max(1, pageSize ?? 15))
        });
        if (!res.ok) return JSON.stringify({ ok: false, code: res.code });
        return JSON.stringify({
          ok: true,
          total: res.total,
          rows: res.rows.slice(0, 20).map((r) => truncateRecordPreview(r, 10))
        });
      },
      {
        name: "list_prerelease_datasets",
        description: "只读查询「数据发布 / 预发布数据集」列表（GET /datasetPreRelease/list），核查哪些数据集待预发布、审核中或已发布。",
        schema: z.object({
          keyword: z.string().optional(),
          preReleaseStatus: z.enum(["0", "1", "2", "3"]).optional().describe("0待预发布/1已发布/2未通过/3发布审核中"),
          pageNum: z.number().int().min(1).optional(),
          pageSize: z.number().int().min(1).max(30).optional()
        })
      }
    ),
    tool(
      async ({ datasetId, format, includeData, includeAttachments }) => {
        const cleanId = String(datasetId || "").trim();
        if (!/^\d{6,30}$/.test(cleanId)) {
          return JSON.stringify({ ok: false, error: "无效的数据集 ID，请先调用 list_my_datasets 获取 19 位 datasetId。" });
        }
        const [detailRes, preRes] = await Promise.all([
          deps.api.getDatasetDetail(cleanId),
          deps.api.precheckDatasetExport([cleanId])
        ]);
        if (!detailRes.ok || !detailRes.detail) {
          return JSON.stringify({ ok: false, error: `未找到数据集 ${cleanId}（${detailRes.code || "NOT_FOUND"}）。` });
        }
        const preItem = preRes.ok ? preRes.items[0] : undefined;
        const fmt = format === "XLSX" ? "XLSX" : "JSON";
        const cardData: DatasetExportCardData = {
          exportId: `exp_${Date.now()}_${generatedCards.length + 1}`,
          datasetId: detailRes.detail.datasetId,
          datasetName: detailRes.detail.datasetName,
          format: fmt,
          ...(fmt === "XLSX" ? { templateType: "DEFAULT" } : {}),
          includeData: includeData !== false,
          includeAttachments: includeAttachments !== false,
          precheck: preItem
            ? {
                canExport: preItem.canExport,
                totalRows: preItem.totalRows,
                estimatedPartCount: preItem.estimatedPartCount,
                rejectReason: preItem.rejectReason
              }
            : {
                canExport: true,
                totalRows: detailRes.detail.dataCount,
                estimatedPartCount: null,
                rejectReason: null
              },
          taskId: null,
          status: "ready",
          parts: []
        };
        generatedCards.push({
          kind: "dataset_export",
          title: `官方分卷导出：${detailRes.detail.datasetName}`,
          data: cardData as unknown as Record<string, unknown>
        });
        push(
          `[官方导出] 已完成导出预检并挂载分卷导出卡片：${detailRes.detail.datasetName}（格式=${fmt}，预估分卷=${
            cardData.precheck?.estimatedPartCount ?? "待计算"
          }）。`
        );
        return JSON.stringify({
          ok: true,
          cardAttached: true,
          datasetId: detailRes.detail.datasetId,
          datasetName: detailRes.detail.datasetName,
          format: fmt,
          precheck: cardData.precheck
        });
      },
      {
        name: "prepare_dataset_export",
        description:
          "只读执行官方数据集异步分卷导出预检（POST /dataset/export/precheck），并在回复下方挂载「官方分卷导出」交互卡片，由用户在卡片中选择 JSON/XLSX 及附件选项后一键启动服务端分卷任务并下载。",
        schema: z.object({
          datasetId: z.string().min(1).describe("已核实的 19 位数据集 ID"),
          format: z.enum(["JSON", "XLSX"]).optional().describe("默认 JSON；也可预设 XLSX"),
          includeData: z.boolean().optional().describe("是否包含数据内容，默认 true"),
          includeAttachments: z.boolean().optional().describe("是否包含图片/文件附件，默认 true")
        })
      }
    ),
    tool(
      async ({
        actionType,
        targetId,
        targetName,
        secondaryId,
        disableStatus,
        collectionTargetKind,
        collectionStatus,
        recordIds,
        selectAll,
        syncType,
        reason
      }) => {
        if (proposedActionCount >= 3) {
          return JSON.stringify({
            ok: false,
            error: "单轮最多生成 3 张待确认操作卡片，请先让用户逐一核对执行。"
          });
        }
        const cleanId = String(targetId || "").trim();
        if (!/^\d{6,30}$/.test(cleanId)) {
          return JSON.stringify({
            ok: false,
            error: `目标 ID「${cleanId}」格式无效，请先通过只读查询工具获取完整 19 位 ID。`
          });
        }

        let resolvedName = String(targetName || "").trim();
        const details: Array<{ label: string; value: string }> = [];
        let warningNote = "";
        let resolvedTemplateType: "0" | "1" | undefined;
        const cleanRecordIds = Array.isArray(recordIds)
          ? recordIds.map((x) => String(x || "").trim()).filter(Boolean)
          : [];

        if (
          actionType === "delete_template" ||
          actionType === "delete_fragment" ||
          actionType === "set_template_disable_status" ||
          actionType === "prepublish_template"
        ) {
          const tplRes = await deps.api.getTemplateDetail(cleanId);
          if (!tplRes.ok || !tplRes.template) {
            return JSON.stringify({
              ok: false,
              error: `未在平台核实到模板/片段 ID ${cleanId}（${tplRes.code || "NOT_FOUND"}），无法生成操作卡片。`
            });
          }
          const t = tplRes.template;
          resolvedName = t.templateName;
          resolvedTemplateType = t.templateType === "1" ? "1" : "0";
          if (actionType === "delete_template" && resolvedTemplateType === "1") {
            return JSON.stringify({
              ok: false,
              code: "TEMPLATE_TYPE_MISMATCH",
              error: `ID ${cleanId}（「${t.templateName}」）实际是模板片段（templateType=1），并非数据模板；请改用 actionType="delete_fragment" 重新生成删除卡片。`
            });
          }
          if (actionType === "delete_fragment" && resolvedTemplateType === "0") {
            return JSON.stringify({
              ok: false,
              code: "TEMPLATE_TYPE_MISMATCH",
              error: `ID ${cleanId}（「${t.templateName}」）实际是数据模板（templateType=0），并非模板片段；请改用 actionType="delete_template" 重新生成删除卡片。`
            });
          }
          details.push(
            { label: resolvedTemplateType === "1" ? "模板片段名称" : "模板名称", value: t.templateName },
            { label: "模板 ID", value: t.templateId },
            { label: "可见范围", value: formatTemplateVisibility(t.visibility) },
            { label: "当前状态", value: `${formatReviewStatus(t.reviewStatus)} · ${formatDisableStatus(t.disableStatus)}` }
          );
          if (actionType === "delete_template" || actionType === "delete_fragment") {
            warningNote = "删除后不可恢复；若该模板已被数据集绑定，平台后端可能会拦截删除。";
          } else if (actionType === "prepublish_template") {
            warningNote =
              resolvedTemplateType === "0"
                ? "平台要求「数据模板」预发布必须附带专家评价表文件（如 数据模板专家评价表.docx），请在下方卡片上传评价表后再点击提交预发布。"
                : "模板片段预发布无需上传评价表附件，确认后直接提交至中心审核。";
          }
        } else if (
          actionType === "delete_dataset" ||
          actionType === "set_dataset_disable_status" ||
          actionType === "submit_dataset_review" ||
          actionType === "recall_dataset_review" ||
          actionType === "prerelease_dataset" ||
          actionType === "batch_delete_records" ||
          actionType === "cancel_record_operation" ||
          actionType === "copy_records_to_sample"
        ) {
          const dsRes = await deps.api.getDatasetDetail(cleanId);
          if (!dsRes.ok || !dsRes.detail) {
            return JSON.stringify({
              ok: false,
              error: `未在平台核实到数据集 ID ${cleanId}（${dsRes.code || "NOT_FOUND"}），无法生成操作卡片。`
            });
          }
          const d = dsRes.detail;
          resolvedName = d.datasetName;
          details.push(
            { label: "数据集名称", value: d.datasetName },
            { label: "数据集 ID", value: d.datasetId },
            { label: "数据级别", value: formatDatasetVisibility(d.dataVisibility) },
            { label: "当前数据量", value: d.dataCount != null ? `${d.dataCount} 条` : "未知" },
            { label: "当前状态", value: `${formatReviewStatus(d.reviewStatus)} · ${formatDisableStatus(d.disableStatus)}` }
          );
          if (actionType === "delete_dataset") {
            warningNote =
              d.dataCount != null && d.dataCount > 0
                ? `该数据集当前包含 ${d.dataCount} 条数据，删除不可恢复且平台可能要求先清空内部数据。`
                : "删除后不可恢复，请确认该空数据集不再需要。";
          } else if (actionType === "submit_dataset_review") {
            const cnt = await deps.api.getDatasetSubmitBatchCount(cleanId);
            if (cnt.ok && cnt.count != null) {
              details.push({ label: "可提审记录数", value: `${cnt.count} 条` });
            }
            details.push({
              label: "提审范围",
              value:
                cleanRecordIds.length > 0 && !selectAll
                  ? `指定 ${cleanRecordIds.length} 条记录（${cleanRecordIds.slice(0, 3).join(", ")}${cleanRecordIds.length > 3 ? "…" : ""}）`
                  : "数据集内全部待提交/未通过记录"
            });
            warningNote = "提交审核后数据将锁定不可编辑（如需修改需先召回审核；进入「审核中」后不可召回）。";
          } else if (actionType === "recall_dataset_review") {
            details.push({
              label: "召回范围",
              value:
                cleanRecordIds.length > 0 && !selectAll
                  ? `指定 ${cleanRecordIds.length} 条记录`
                  : "数据集内全部待审核记录"
            });
            warningNote = "仅「待审核」状态的数据支持召回；若已进入「审核中」将无法召回。";
          } else if (actionType === "prerelease_dataset") {
            warningNote = "数据集预发布要求其所属模板已完成发布，且数据集内已存在审核通过的数据。";
          } else if (actionType === "batch_delete_records") {
            if (!selectAll && cleanRecordIds.length === 0) {
              return JSON.stringify({
                ok: false,
                error: "批量删除业务数据必须提供具体 recordIds，或由用户明确要求清空全部可删数据（selectAll=true）。请先调用 query_dataset_records 核实记录 ID。"
              });
            }
            const delCnt = await deps.api.getDatasetDeleteBatchCount(cleanId);
            if (delCnt.ok && delCnt.count != null) {
              details.push({ label: "可删除记录数", value: `${delCnt.count} 条` });
            }
            details.push({
              label: "删除范围",
              value: selectAll
                ? "全选删除数据集内所有可删除记录"
                : `指定 ${cleanRecordIds.length} 条记录（${cleanRecordIds.slice(0, 4).join(", ")}${cleanRecordIds.length > 4 ? "…" : ""}）`
            });
            warningNote = "批量删除将把目标业务记录标记为删除（审核中记录不受影响），请务必核对记录 ID 后确认！";
          } else if (actionType === "cancel_record_operation") {
            if (cleanRecordIds.length === 0) {
              return JSON.stringify({
                ok: false,
                error: "撤销编辑/删除必须提供至少 1 个具体的 recordIds，请先调用 query_dataset_records 核实记录 ID。"
              });
            }
            details.push({
              label: "撤销记录",
              value: `${cleanRecordIds.length} 条（${cleanRecordIds.slice(0, 4).join(", ")}${cleanRecordIds.length > 4 ? "…" : ""}）`
            });
            warningNote = "撤销后对应记录将回退至最近一次审核通过的版本内容。";
          } else if (actionType === "copy_records_to_sample") {
            if (cleanRecordIds.length === 0 || cleanRecordIds.length > 15) {
              return JSON.stringify({
                ok: false,
                error: "复制为样例数据必须指定 1~15 条具体 recordIds（平台不支持全选且样例总量上限为 15 条）。"
              });
            }
            const sf = await deps.api.checkDatasetSampleFull(cleanId);
            if (sf.ok && sf.sampleFull === true) {
              return JSON.stringify({
                ok: false,
                error: `数据集「${d.datasetName}」的样例数据已满 15 条，平台不允许继续复制为样例。`
              });
            }
            details.push({
              label: "复制记录",
              value: `${cleanRecordIds.length} 条（${cleanRecordIds.slice(0, 4).join(", ")}${cleanRecordIds.length > 4 ? "…" : ""}）`
            });
            warningNote = "样例数据可供外部预览，平台单个数据集最多允许 15 条样例数据。";
          }
        } else if (actionType === "sync_audit_status") {
          const isTpl = syncType === 1;
          if (!resolvedName) {
            if (isTpl) {
              const t = await deps.api.getTemplateDetail(cleanId);
              if (t.ok && t.template) resolvedName = t.template.templateName;
            } else {
              const ds = await deps.api.getDatasetDetail(cleanId);
              if (ds.ok && ds.detail) resolvedName = ds.detail.datasetName;
            }
          }
          resolvedName = resolvedName || `${isTpl ? "模板" : "数据集"} ${cleanId}`;
          details.push(
            { label: "同步类型", value: isTpl ? "模板（syncType=1）" : "数据集（syncType=0）" },
            { label: "目标对象", value: resolvedName },
            { label: "对象 ID", value: cleanId }
          );
        } else if (actionType === "toggle_collection") {
          const cKind = collectionTargetKind || "dataset";
          if (cKind === "data" && (!secondaryId || !/^\d{6,30}$/.test(secondaryId.trim()))) {
            return JSON.stringify({
              ok: false,
              error: "收藏/取消收藏单条业务数据时，必须同时提供所属数据集的 secondaryId。"
            });
          }
          if (!resolvedName) {
            if (cKind === "dataset") {
              const ds = await deps.api.getDatasetDetail(cleanId);
              if (ds.ok && ds.detail) resolvedName = ds.detail.datasetName;
            } else if (cKind === "template" || cKind === "fragment") {
              const tpl = await deps.api.getTemplateDetail(cleanId);
              if (tpl.ok && tpl.template) resolvedName = tpl.template.templateName;
            }
          }
          resolvedName = resolvedName || `${cKind} ${cleanId}`;
          details.push(
            { label: "目标对象", value: resolvedName },
            { label: "对象 ID", value: cleanId },
            ...(secondaryId ? [{ label: "所属数据集 ID", value: secondaryId.trim() }] : [])
          );
        }

        if (reason && reason.trim()) {
          details.push({ label: "操作说明", value: reason.trim() });
        }

        let riskLevel: PlatformActionRiskLevel = "L2_danger";
        let title = "";
        let summary = "";
        let confirmButtonLabel = "确认执行";

        if (actionType === "toggle_collection") {
          const collect = collectionStatus !== 0;
          riskLevel = "L1";
          title = collect ? "收藏平台资产" : "取消收藏";
          summary = `${collect ? "将" : "取消收藏"}「${resolvedName}」${collect ? "加入「我的收藏」" : ""}（L1 低风险：点击下方按钮即刻生效）。`;
          confirmButtonLabel = collect ? "一键收藏" : "取消收藏";
        } else if (actionType === "sync_audit_status") {
          riskLevel = "L1";
          title = "同步中心审核状态";
          summary = `向新材料大数据中心拉取「${resolvedName}」最新审核/发布状态（L1 低风险：点击下方按钮即刻刷新）。`;
          confirmButtonLabel = "立即同步最新状态";
        } else if (actionType === "cancel_record_operation") {
          riskLevel = "L1";
          title = "撤销业务数据编辑/删除";
          summary = `将撤销「${resolvedName}」中 ${cleanRecordIds.length} 条记录的待定编辑或删除（L1 可逆回退：点击下方按钮即刻执行）。`;
          confirmButtonLabel = "一键撤销操作";
        } else if (actionType === "submit_dataset_review") {
          riskLevel = "L2_warn";
          title = "提交数据集审核";
          summary = `即将把数据集「${resolvedName}」提交审核，点击下方按钮后需在停靠面板二次确认。`;
          confirmButtonLabel = "提交审核";
        } else if (actionType === "recall_dataset_review") {
          riskLevel = "L2_warn";
          title = "召回数据集审核";
          summary = `即将召回数据集「${resolvedName}」待审核记录以便继续编辑，点击下方按钮后需二次确认。`;
          confirmButtonLabel = "召回审核";
        } else if (actionType === "prerelease_dataset") {
          riskLevel = "L2_warn";
          title = "预发布数据集至中心";
          summary = `即将把数据集「${resolvedName}」提交预发布至资源节点中心，点击下方按钮后需二次确认。`;
          confirmButtonLabel = "提交数据集预发布";
        } else if (actionType === "prepublish_template") {
          riskLevel = "L2_warn";
          title = resolvedTemplateType === "1" ? "预发布模板片段至中心" : "预发布数据模板至中心";
          summary = `即将把${resolvedTemplateType === "1" ? "模板片段" : "数据模板"}「${resolvedName}」提交预发布至中心。`;
          confirmButtonLabel = "提交模板预发布";
        } else if (actionType === "copy_records_to_sample") {
          riskLevel = "L2_warn";
          title = "复制为样例数据";
          summary = `即将把「${resolvedName}」中的 ${cleanRecordIds.length} 条记录复制为样例数据，点击下方按钮后需二次确认。`;
          confirmButtonLabel = `复制 ${cleanRecordIds.length} 条为样例`;
        } else if (actionType === "batch_delete_records") {
          riskLevel = "L2_danger";
          title = "批量删除业务数据";
          summary = selectAll
            ? `即将全量删除数据集「${resolvedName}」内所有可删业务记录，请务必谨慎核对！`
            : `即将删除数据集「${resolvedName}」中的 ${cleanRecordIds.length} 条业务记录，点击下方按钮后需高危二次确认。`;
          confirmButtonLabel = selectAll ? "全量删除可删记录" : `删除 ${cleanRecordIds.length} 条记录`;
        } else if (actionType === "delete_template") {
          riskLevel = "L2_danger";
          title = "删除我的数据模板";
          summary = `即将永久删除模板「${resolvedName}」。点击下方按钮后会在输入框上方弹出高危二次确认面板。`;
          confirmButtonLabel = "删除模板";
        } else if (actionType === "delete_fragment") {
          riskLevel = "L2_danger";
          title = "删除我的模板片段";
          summary = `即将永久删除模板片段「${resolvedName}」。点击下方按钮后会在输入框上方弹出高危二次确认面板。`;
          confirmButtonLabel = "删除模板片段";
        } else if (actionType === "delete_dataset") {
          riskLevel = "L2_danger";
          title = "删除我的数据集";
          summary = `即将永久删除数据集「${resolvedName}」。点击下方按钮后会在输入框上方弹出高危二次确认面板。`;
          confirmButtonLabel = "删除数据集";
        } else if (actionType === "set_template_disable_status") {
          const isDisable = disableStatus !== "1";
          riskLevel = isDisable ? "L2_danger" : "L2_warn";
          title = isDisable ? "停用模板" : "恢复启用模板";
          summary = `即将${isDisable ? "停用" : "恢复启用"}模板「${resolvedName}」。点击下方按钮后需在停靠面板二次确认。`;
          confirmButtonLabel = isDisable ? "停用模板" : "启用模板";
        } else if (actionType === "set_dataset_disable_status") {
          const isDisable = disableStatus !== "1";
          riskLevel = isDisable ? "L2_danger" : "L2_warn";
          title = isDisable ? "停用数据集" : "恢复启用数据集";
          summary = `即将${isDisable ? "停用" : "恢复启用"}数据集「${resolvedName}」。点击下方按钮后需在停靠面板二次确认。`;
          confirmButtonLabel = isDisable ? "停用数据集" : "启用数据集";
        }

        const cardData: PlatformActionCardData = {
          actionId: `pa_${Date.now()}_${++proposedActionCount}`,
          actionType: actionType as PlatformActionType,
          riskLevel,
          title,
          summary,
          ...(warningNote ? { warningNote } : {}),
          targetId: cleanId,
          targetName: resolvedName || cleanId,
          ...(secondaryId ? { secondaryId: secondaryId.trim() } : {}),
          ...(disableStatus ? { disableStatus } : {}),
          ...(collectionTargetKind ? { collectionTargetKind } : {}),
          ...(collectionStatus === 0 || collectionStatus === 1 ? { collectionStatus } : {}),
          ...(cleanRecordIds.length > 0 ? { recordIds: cleanRecordIds } : {}),
          ...(selectAll !== undefined ? { selectAll: Boolean(selectAll) } : {}),
          ...(syncType === 0 || syncType === 1 ? { syncType } : {}),
          ...(resolvedTemplateType ? { templateType: resolvedTemplateType } : {}),
          details,
          confirmButtonLabel,
          status: "pending"
        };

        generatedCards.push({
          kind: "platform_action",
          title,
          data: cardData as unknown as Record<string, unknown>
        });
        push(`[资产管理] 已挂载受控操作卡片：${title}（${resolvedName || cleanId}，门禁=${riskLevel}）。`);

        return JSON.stringify({
          ok: true,
          cardAttached: true,
          riskLevel,
          targetId: cleanId,
          targetName: resolvedName,
          note:
            riskLevel === "L1"
              ? "已挂载 L1 一键操作卡片，用户点击按钮即执行。"
              : "已挂载 L2 高危/受控操作卡片，用户点击按钮后将在停靠面板二次确认再执行。"
        });
      },
      {
        name: "propose_platform_action",
        description:
          "生成受控平台管理操作确认卡片（绝不直接写库！仅核实 ID 并挂载卡片供用户确认执行）。支持：delete_template / delete_fragment / delete_dataset / set_template_disable_status / set_dataset_disable_status / toggle_collection / submit_dataset_review / recall_dataset_review / prerelease_dataset / prepublish_template / sync_audit_status / batch_delete_records / cancel_record_operation / copy_records_to_sample。",
        schema: z.object({
          actionType: z.enum([
            "delete_template",
            "delete_fragment",
            "delete_dataset",
            "set_template_disable_status",
            "set_dataset_disable_status",
            "toggle_collection",
            "submit_dataset_review",
            "recall_dataset_review",
            "prerelease_dataset",
            "prepublish_template",
            "sync_audit_status",
            "batch_delete_records",
            "cancel_record_operation",
            "copy_records_to_sample"
          ]),
          targetId: z.string().min(1).describe("已核实的真实 19 位目标 ID（记录级操作传所属 datasetId）"),
          targetName: z.string().optional().describe("目标资产名称"),
          secondaryId: z.string().optional().describe("仅 collectionTargetKind='data' 时传入所属 datasetId"),
          disableStatus: z.enum(["1", "2"]).optional().describe("仅停用/启用操作必填：2=停用, 1=启用"),
          collectionTargetKind: z.enum(["dataset", "template", "fragment", "data"]).optional(),
          collectionStatus: z.union([z.literal(0), z.literal(1)]).optional().describe("1=收藏, 0=取消收藏"),
          recordIds: z.array(z.string()).optional().describe("记录级操作（提审/召回/批量删/撤销/复制为样例）的目标记录 ID 列表"),
          selectAll: z.boolean().optional().describe("数据集提审/召回或全量删可删数据时传 true"),
          syncType: z.union([z.literal(0), z.literal(1)]).optional().describe("sync_audit_status 专用：0=数据集, 1=模板"),
          reason: z.string().optional().describe("简短操作说明")
        })
      }
    ),
    ...navigationTools,
    clarify.tool
  ];

  const contextLines = [
    formatPageContextForAgent(state.pageState),
    `平台登录状态：${
      state.authStatus?.authorized
        ? `已登录（${state.authStatus.user?.nickName || state.authStatus.user?.userName || ""}，部门：${state.authStatus.user?.deptName || "默认"}）`
        : "未登录（请提示用户先登录平台）"
    }`,
    state.selectedCandidate
      ? `当前已选数据集：${state.selectedCandidate.datasetName} (${state.selectedCandidate.datasetId})`
      : "当前未选定上传数据集"
  ];

  const [systemPrompt, userPrompt] = await Promise.all([
    loadAgentSystemPrompt("asset-admin-agent/system.md"),
    loadPrompt("asset-admin-agent/user.md", {
      contextSummary: contextLines.join("\n"),
      userPrompt: state.userPrompt || "请查询我的模板与数据集资产列表"
    })
  ]);

  const result = await runReActAgentLoop({
    provider: deps.provider,
    systemPrompt,
    userPrompt,
    userImages: state.userImages,
    history: state.messages.slice(-8),
    tools,
    maxSteps: 8,
    signal: deps.signal,
    createModel: deps.createModel,
    getEarlyStopReply: clarify.getEarlyStopReply,
    getMissingToolNudge: ({ visibleText }) => {
      if (generatedCards.length > 0 || clarify.getEmittedCard()) return null;
      const phantomCardClaim =
        /(?:请(?:在|点击|查看)下方(?:的)?(?:确认|操作|下载|导出)卡片|点击下方.{0,10}(?:确认删除|确认停用|确认启用|开始导出|立即下载)|已为你(?:生成|准备好).{0,12}(?:确认卡|导出卡|下载卡))/i.test(
          visibleText
        );
      if (phantomCardClaim) {
        return {
          nudge:
            "【系统纠偏】你刚才在文字里提到了下方操作/确认/下载卡片，但本轮尚未实际调用对应的 prepare_* / package_* / export_* 工具，侧栏没有任何卡片！请立即调用真实工具产出卡片（或若信息不足调用 ask_user_questions）。",
          fallbackText:
            "⚠️ 本轮模型未能实际生成对应的操作/下载卡片，平台资产尚未发生任何变更。请点击下方「重做」按钮重试。"
        };
      }
      return null;
    },
    emitter: {
      onTrace: (t) => push(`[个人资产管理 ReAct] ${t}`),
      onThinking: deps.onThinking,
      onToken: deps.onToken,
      onStreamReset: deps.onStreamReset
    }
  });

  return {
    activeAgent: "个人资产与全流程管理 Agent",
    finalReply: result.text,
    thinking: result.thinking,
    thinkingDurationMs: result.thinkingDurationMs,
    cards: generatedCards,
    trace
  };
}
