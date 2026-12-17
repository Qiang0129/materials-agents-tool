import type { AgentActionCard } from "../../shared/constants.js";
import type { UploadGraphState, UploadGraphUpdate } from "./state.js";

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

/**
 * Sub-Agent 1: File Inspector & Structural Validation Agent.
 * Produces deterministic, graded validation cards (blocking vs warning)
 * and prepares structured observations for the Dataset Matching Agent.
 */
export async function runFileAgentNode(
  state: UploadGraphState,
  onTrace?: (msg: string) => void,
  onEarlyCards?: (cards: AgentActionCard[]) => void
): Promise<UploadGraphUpdate> {
  const report = state.fileReport;
  const traces: string[] = [];
  const push = (msg: string) => {
    traces.push(msg);
    onTrace?.(msg);
  };

  if (!report) {
    push("[文件解析 Agent] 未接收到待分析文件。");
    return {
      activeAgent: "文件解析与校验 Agent",
      stage: "idle",
      trace: traces,
      finalReply: "请先拖入或选择需要上传的数据文件（支持 ZIP、JSON、Excel、CSV、RAR）。"
    };
  }

  push(
    `[文件解析 Agent] 已解析 ${report.filename}（${formatBytes(report.size)}，预计 ${report.totalChunks} 个 5 MiB 分片，耗时 ${report.inspectDurationMs}ms）。`
  );

  if (report.kind === "batch-zip-json") {
    push(
      `[文件解析 Agent] 识别为标准批量 ZIP：主 JSON=${report.jsonFilename}，记录数=${report.recordCount ?? "?"}，图片=${report.imageCount} 张，JSON 引用附件=${report.referencedAttachmentCount} 个，缺失=${report.missingAttachments.length} 个。`
    );
  } else {
    push(`[文件解析 Agent] 识别文件类型=${report.kind}，共 ${report.entryCount} 个条目。`);
  }

  const card: AgentActionCard = {
    kind: "file_inspection",
    title: "文件结构与完整性预检报告",
    data: {
      fileIdLocal: report.fileIdLocal,
      filename: report.filename,
      sizeText: formatBytes(report.size),
      totalChunks: report.totalChunks,
      kind: report.kind,
      entryCount: report.entryCount,
      jsonFilename: report.jsonFilename,
      excelFilename: report.excelFilename,
      csvFilename: report.csvFilename ?? null,
      totalFieldCount: report.totalFieldCount ?? null,
      datasetId: report.datasetId,
      templateId: report.templateId,
      recordCount: report.recordCount,
      imageCount: report.imageCount,
      referencedAttachmentCount: report.referencedAttachmentCount,
      missingAttachments: report.missingAttachments,
      blockingIssues: report.blockingIssues,
      warningIssues: report.warningIssues,
      canUpload: report.canUpload,
      inspectDurationMs: report.inspectDurationMs
    }
  };

  if (report.blockingIssues.length > 0) {
    push(`[文件解析 Agent] 发现 ${report.blockingIssues.length} 项阻断性错误，禁止直接上传。`);
  } else if (report.warningIssues.length > 0) {
    push(`[文件解析 Agent] 预检通过基础结构，有 ${report.warningIssues.length} 项警告需用户知情确认。`);
  } else {
    push("[文件解析 Agent] 结构与图片附件完整性预检全部通过，移交数据集匹配推荐 Agent。");
  }

  onEarlyCards?.([card]);

  return {
    activeAgent: "文件解析与校验 Agent",
    stage: "file_inspected",
    cards: [card],
    trace: traces
  };
}
