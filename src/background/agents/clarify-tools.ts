import { tool, type StructuredToolInterface } from "@langchain/core/tools";
import { z } from "zod";
import {
  CLARIFY_TOOL_NAME,
  MAX_CLARIFY_OPTIONS,
  MAX_CLARIFY_QUESTIONS,
  MIN_CLARIFY_OPTIONS,
  normalizeClarificationPayload
} from "../../shared/clarification.js";
import type {
  AgentActionCard,
  ReplayableAgentIntent,
  UserClarificationCardData
} from "../../shared/constants.js";

export interface ClarificationToolOptions {
  sourceIntent: ReplayableAgentIntent;
  sourceAgent: string;
  onCard: (card: AgentActionCard) => void;
  onTrace?: (msg: string) => void;
}

export interface ClarificationToolBundle {
  tool: StructuredToolInterface;
  getEarlyStopReply: () => string | null;
  getEmittedCard: () => AgentActionCard | null;
  getEmittedData: () => UserClarificationCardData | null;
}

const clarificationOptionSchema = z.object({
  label: z.string().min(1).max(120).describe("选项主标题（简洁明确，不要带序号或“其他/自定义”）"),
  description: z.string().max(180).optional().describe("可选的一句话补充说明，帮助用户快速理解区别"),
  recommended: z
    .boolean()
    .optional()
    .describe("是否为推荐项（若推荐请尽量排在第 1 位并设 true）")
});

const clarificationQuestionSchema = z.object({
  id: z.string().max(40).optional().describe("可选问题短标识，如 topic / sections / attachments"),
  question: z.string().min(1).max(160).describe("清晰简短的中文问题题干（不要带编号）"),
  hint: z.string().max(160).optional().describe("可选补充提示语"),
  multiSelect: z.boolean().optional().describe("是否允许多选；默认 false（单选）"),
  options: z
    .array(clarificationOptionSchema)
    .min(MIN_CLARIFY_OPTIONS)
    .max(MAX_CLARIFY_OPTIONS)
    .describe("2~6 个候选项；界面会自动附加“其他（自定义输入）”，无需把“其他”写入 options"),
  allowCustom: z.boolean().optional().describe("是否允许“其他（自定义输入）”，默认 true"),
  customPlaceholder: z.string().max(80).optional().describe("自定义输入框提示文案")
});

export const askUserQuestionsInputSchema = z.object({
  title: z.string().max(60).optional().describe("弹窗顶部简短标题，例如「先确认模板需求」"),
  intro: z
    .string()
    .max(220)
    .optional()
    .describe("聊天气泡中显示的 1~2 句精炼引导语（切勿在 intro 中重复抄写选项清单）"),
  questions: z
    .array(clarificationQuestionSchema)
    .min(1)
    .max(MAX_CLARIFY_QUESTIONS)
    .describe("1~4 个待用户点选确认的问题，界面将以分步翻页弹窗呈现")
});

/**
 * Shared ReAct tool that opens the docked interactive question stepper above the chat composer
 * instead of dumping a wall of numbered markdown options into the chat bubble.
 */
export function createClarificationTool(options: ClarificationToolOptions): ClarificationToolBundle {
  let emittedCard: AgentActionCard | null = null;
  let emittedData: UserClarificationCardData | null = null;

  const askTool = tool(
    async (args) => {
      const normalized = normalizeClarificationPayload(args, {
        sourceIntent: options.sourceIntent,
        sourceAgent: options.sourceAgent
      });
      if (!normalized.ok) {
        options.onTrace?.(`[交互提问校验失败] ${normalized.error}`);
        return JSON.stringify({ ok: false, error: normalized.error });
      }
      emittedCard = normalized.card;
      emittedData = normalized.data;
      options.onCard(normalized.card);
      options.onTrace?.(
        `[交互提问弹窗] 已生成 ${normalized.data.questions.length} 个分步选择问题（${normalized.data.title}），等待用户点选。`
      );
      return JSON.stringify({
        ok: true,
        promptId: normalized.data.promptId,
        questionCount: normalized.data.questions.length,
        note: "交互式选择弹窗已向用户展示，本轮将直接结束并等待用户选择。"
      });
    },
    {
      name: CLARIFY_TOOL_NAME,
      description:
        "当你需要用户从多个方向/方案中做出选择，或需求信息不足需要确认 1~4 个关键问题（如模板主题、核心环节、附件要求、处理方式等）时调用此工具。系统会在输入框上方弹出类似计划模式的分步选择框（支持单选/多选及内置“其他自定义输入”）。注意：仅用于需求澄清或方案选择，绝不可替代删除/提交/上传等高风险写入确认卡片；若信息已足够直接执行，请勿多余提问。",
      schema: askUserQuestionsInputSchema
    }
  );

  return {
    tool: askTool,
    getEarlyStopReply: () => (emittedData ? emittedData.intro : null),
    getEmittedCard: () => emittedCard,
    getEmittedData: () => emittedData
  };
}
