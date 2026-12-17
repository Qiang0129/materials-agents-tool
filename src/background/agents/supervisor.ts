import { END, START, StateGraph } from "@langchain/langgraph/web";
import type { AgentActionCard, ProviderConfig } from "../../shared/constants.js";
import type { PlatformApiClient } from "../platform-api.js";
import { runAssetAdminAgentNode } from "./asset-admin-agent.js";
import { runFileAgentNode } from "./file-agent.js";
import type { ReActRunOptions } from "./llm-factory.js";
import { runMatchAgentNode } from "./match-agent.js";
import {
  isExplicitDatasetDesignPrompt,
  isRefineDatasetDraftPrompt
} from "../../shared/dataset-builder.js";
import { isExplicitAssetAdminPrompt } from "../../shared/platform-assets.js";
import { isLiveEditorCanvasEditPrompt } from "../../shared/canvas-ops.js";
import { isExplicitTemplateDesignPrompt } from "../../shared/template-builder.js";
import { UploadGraphAnnotation, type UploadGraphState, type UploadGraphUpdate } from "./state.js";
import { runTemplateDesignAgentNode } from "./template-design-agent.js";
import { runTransformAgentNode } from "./transform-agent.js";
import { runWorkflowAgentNode } from "./workflow-agent.js";

export interface SubAgentPlugin {
  id: string;
  name: string;
  description: string;
  phase: 1 | 2 | 3;
}

/**
 * Pluggable sub-agent registry: Phase 1 registers the 3 core ReAct sub-agents,
 * Phase 3 registers the 4th Data Transformation & Online Form Agent without
 * modifying the supervisor topology contract.
 */
export const REGISTERED_SUB_AGENTS: SubAgentPlugin[] = [
  {
    id: "file_agent",
    name: "文件解析与校验 Agent",
    description: "切片读取大 ZIP 中央目录、无损提取 19 位 ID、核对图片/附件引用与差异分级预检",
    phase: 1
  },
  {
    id: "match_agent",
    name: "数据集与模板匹配推荐 Agent",
    description: "混合匹配（精确 ID/文件名 + 语义匹配）与权限分流（可上传列表优先、全站库诊断兜底）",
    phase: 1
  },
  {
    id: "workflow_agent",
    name: "页面联动与上传诊断 Agent",
    description: "驱动原页图一→图二→图三无刷新联动、人工确认断点、官方分片上传与报错日志诊断",
    phase: 1
  },
  {
    id: "transform_agent",
    name: "数据转换与在线填报 Agent",
    description: "官方模板下载、apiType 1~10 全量校验、Excel/CSV/JSON 多格式草稿转换与在线填报原生暂存联动",
    phase: 3
  },
  {
    id: "template_design_agent",
    name: "模板与数据集创建 Agent",
    description:
      "双模式创建与编辑专家：模板/片段一键直建（POST /template/add）与编辑修改（保留编辑器微调），以及数据集新建/元信息修改草案（科学/产品分类树、标签与人工确认保存）",
    phase: 3
  },
  {
    id: "asset_admin_agent",
    name: "个人资产与全流程管理 Agent",
    description:
      "在当前登录账号合法权限内透视个人模板/片段/数据集、审核记录、库内业务数据与收藏，并通过 L1/L2 受控操作确认卡片安全执行收藏、停用/启用与清理删除",
    phase: 3
  }
];

// Only route explicit draft-conversion / online-form temp-storage chats straight to transform_agent;
// let general download / bulk template ZIP / export queries flow to the main ReAct agent so the LLM
// decides parameters freely via `package_platform_templates_zip` & `export_readonly_bundle`.
const TRANSFORM_DRAFT_CHAT_RE =
  /(?:转成.{0,8}json|转换.{0,10}(?:excel|csv|表格|草稿)|生成.{0,10}(?:json|批量|在线填报|填报)草稿|写入.{0,8}(?:自动)?暂存|在线填报辅助|datatempjson|datatempstorage)/i;

const REFINE_TEMPLATE_DRAFT_RE =
  /(?:(?:模板名(?:称)?|模板说明|模板标签|可见范围).{0,12}(?:改|换|设|调整|更新)|把(?:模板|它)?(?:改|设)为?(?:公开|私有)|(?:新增|增加|添加|加上?|补充|插入|删掉?|删除|去掉|移除|修改|改一?下|把).{0,18}(?:字段|列|必填|选填|单位|精度|选项|候选项|容器|表格|数组|生成器|图片字段|文件字段|范围型|误差型)|(?:移|挪|放|调整)到.{0,6}(?:对象|操作|结果)区|重新生成(?:这?份|这个)?模板)/i;

const DESTRUCTIVE_ASSET_RE =
  /(?:(?:删掉?|删除|清理|清除|移除|作废|停用|禁用|下架|重新启用|恢复启用|启用).{0,40}(?:模板片段|模板|数据集)|(?:取消)?收藏.{0,40}(?:数据集|模板|数据)|撤销.{0,80}(?:编辑|删除)|(?:复制|设|标记).{0,80}为?样例(?:数据)?)/i;

function shouldRouteChatToAssetAdmin(state: UploadGraphState): boolean {
  if (state.intent === "manage_assets") return true;
  if (state.intent !== "user_chat" || !state.userPrompt) return false;
  const prompt = state.userPrompt.trim();
  if (!prompt || TRANSFORM_DRAFT_CHAT_RE.test(prompt)) return false;
  return isExplicitAssetAdminPrompt(prompt);
}

function shouldRouteChatToDatasetDesign(state: UploadGraphState): boolean {
  if (state.intent === "design_dataset") return true;
  if (state.intent !== "user_chat" || !state.userPrompt) return false;
  const prompt = state.userPrompt.trim();
  if (!prompt || TRANSFORM_DRAFT_CHAT_RE.test(prompt)) return false;
  if (DESTRUCTIVE_ASSET_RE.test(prompt)) return false;
  if (isExplicitDatasetDesignPrompt(prompt)) return true;
  if (state.activeDatasetDraft && isRefineDatasetDraftPrompt(prompt)) return true;
  return false;
}

function shouldRouteChatToTemplateDesign(state: UploadGraphState): boolean {
  if (state.intent === "design_template") return true;
  if (state.intent !== "user_chat" || !state.userPrompt) return false;
  const prompt = state.userPrompt.trim();
  if (!prompt || TRANSFORM_DRAFT_CHAT_RE.test(prompt)) return false;
  if (DESTRUCTIVE_ASSET_RE.test(prompt)) return false;
  const onTemplateEditor =
    (state.pageState?.routePath || "").replace(/\/+$/, "") === "/create-template-manage/editor" ||
    (state.pageState?.url || "").includes("/create-template-manage/editor");
  if (
    onTemplateEditor &&
    isLiveEditorCanvasEditPrompt(prompt, Boolean(state.userImages && state.userImages.length > 0))
  ) {
    return true;
  }
  if (isExplicitTemplateDesignPrompt(prompt)) return true;
  if (state.activeTemplateDraft && REFINE_TEMPLATE_DRAFT_RE.test(prompt)) return true;
  return false;
}

function shouldRouteChatToTransform(state: UploadGraphState): boolean {
  if (
    state.intent === "design_template" ||
    state.intent === "design_dataset" ||
    state.intent === "manage_assets"
  ) {
    return false;
  }
  if (state.intent === "transform_data" || state.intent === "template_tools") return true;
  if (state.transformSource) return true;
  if (state.intent === "user_chat" && state.userPrompt && TRANSFORM_DRAFT_CHAT_RE.test(state.userPrompt)) {
    return true;
  }
  return false;
}

export interface OrchestratorDeps {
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

function createSupervisorNode(onTrace?: (msg: string) => void) {
  return async (state: UploadGraphState): Promise<UploadGraphUpdate> => {
    const routeText =
      state.intent === "analyze_file"
        ? "文件解析 Agent → 数据集匹配 Agent"
        : state.intent === "dataset_filled"
          ? "页面联动 Agent（推荐批量上传）"
          : state.intent === "batch_switched"
            ? "页面联动 Agent（生成最终上传确认卡）"
            : state.intent === "diagnose_upload"
              ? "上传与解析报错诊断 ReAct Agent"
              : shouldRouteChatToDatasetDesign(state)
                ? "模板与数据集创建 Agent（数据集模式）"
                : shouldRouteChatToTemplateDesign(state)
                  ? "模板设计与生成 ReAct Agent"
                  : shouldRouteChatToAssetAdmin(state)
                    ? "个人资产与全流程管理 ReAct Agent"
                    : shouldRouteChatToTransform(state)
                      ? "数据转换与在线填报 ReAct Agent"
                      : "页面联动与问答 ReAct Agent";
    const msg = `[Supervisor] 路由意图=${state.intent} → ${routeText}`;
    onTrace?.(msg);
    return {
      activeAgent: "Supervisor",
      trace: [msg]
    };
  };
}

/**
 * Compiles the real LangGraph StateGraph (Web build) orchestrating:
 *   START -> supervisor -> (file_agent -> match_agent -> END) | (transform_agent -> END) | (workflow_agent -> END)
 */
export function buildUploadMultiAgentGraph(deps: OrchestratorDeps) {
  const graph = new StateGraph(UploadGraphAnnotation)
    .addNode("supervisor", createSupervisorNode(deps.onTrace))
    .addNode("file_agent", (state) => runFileAgentNode(state, deps.onTrace, deps.onEarlyCards))
    .addNode("match_agent", (state) => runMatchAgentNode(state, deps))
    .addNode("workflow_agent", (state) => runWorkflowAgentNode(state, deps))
    .addNode("transform_agent", (state) => runTransformAgentNode(state, deps))
    .addNode("template_design_agent", (state) => runTemplateDesignAgentNode(state, deps))
    .addNode("asset_admin_agent", (state) => runAssetAdminAgentNode(state, deps))
    .addEdge(START, "supervisor")
    .addConditionalEdges(
      "supervisor",
      (state) => {
        if (state.intent === "analyze_file") return "file_agent";
        if (shouldRouteChatToDatasetDesign(state) || shouldRouteChatToTemplateDesign(state)) {
          return "template_design_agent";
        }
        if (shouldRouteChatToAssetAdmin(state)) return "asset_admin_agent";
        if (shouldRouteChatToTransform(state)) return "transform_agent";
        return "workflow_agent";
      },
      {
        file_agent: "file_agent",
        template_design_agent: "template_design_agent",
        asset_admin_agent: "asset_admin_agent",
        transform_agent: "transform_agent",
        workflow_agent: "workflow_agent"
      }
    )
    .addConditionalEdges(
      "file_agent",
      (state) => {
        // Even if a file has blocking issues, still run match_agent when we have a fileReport
        // so the user gets full dataset context alongside the blocking validation card.
        return state.fileReport ? "match_agent" : END;
      },
      {
        match_agent: "match_agent",
        [END]: END
      }
    )
    .addEdge("match_agent", END)
    .addEdge("transform_agent", END)
    .addEdge("template_design_agent", END)
    .addEdge("asset_admin_agent", END)
    .addEdge("workflow_agent", END);

  return graph.compile();
}
