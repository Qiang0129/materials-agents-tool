import type {
  AgentActionCard,
  ReplayableAgentIntent,
  UserClarificationAnswerRecord,
  UserClarificationCardData,
  UserClarificationOption,
  UserClarificationQuestion
} from "./constants.js";
import { createPrefixedId } from "./id.js";

export const CLARIFY_TOOL_NAME = "ask_user_questions";
export const MAX_CLARIFY_QUESTIONS = 4;
export const MIN_CLARIFY_OPTIONS = 2;
export const MAX_CLARIFY_OPTIONS = 6;

const LEADING_NUMBER_RE = /^(?:\d{1,2}[.)、:：]\s*|[A-Za-z][.)、:：]\s*|[-*•]\s+)/;
const RECOMMENDED_PREFIX_RE = /^(?:[(（\[]\s*(?:recommended|推荐)\s*[)）\]]\s*|推荐[：:]\s*)/i;
const RECOMMENDED_SUFFIX_RE = /\s*[(（\[]\s*(?:recommended|推荐)\s*[)）\]]$/i;
const REDUNDANT_OTHER_RE = /^(?:其他|其它|自定义|自行输入|自定义输入|other)(?:[（(].{0,20}[)）])?$/i;

export interface RawClarificationOptionInput {
  label?: unknown;
  description?: unknown;
  recommended?: unknown;
}

export interface RawClarificationQuestionInput {
  id?: unknown;
  question?: unknown;
  hint?: unknown;
  multiSelect?: unknown;
  multi_select?: unknown;
  is_multi_select?: unknown;
  options?: unknown;
  allowCustom?: unknown;
  allow_custom?: unknown;
  customPlaceholder?: unknown;
  custom_placeholder?: unknown;
}

export interface RawClarificationInput {
  title?: unknown;
  intro?: unknown;
  questions?: unknown;
}

export type NormalizeClarificationResult =
  | { ok: true; data: UserClarificationCardData; card: AgentActionCard }
  | { ok: false; error: string };

function cleanSingleLine(value: unknown, maxLen: number): string {
  if (typeof value !== "string") return "";
  return value.replace(/\s+/g, " ").trim().slice(0, maxLen);
}

function normalizeOptionItem(raw: unknown): UserClarificationOption | null {
  let rawLabel = "";
  let rawDesc = "";
  let recommended = false;

  if (typeof raw === "string") {
    rawLabel = raw;
  } else if (raw && typeof raw === "object") {
    const obj = raw as RawClarificationOptionInput;
    rawLabel = typeof obj.label === "string" ? obj.label : "";
    rawDesc = typeof obj.description === "string" ? obj.description : "";
    recommended = obj.recommended === true;
  } else {
    return null;
  }

  let label = cleanSingleLine(rawLabel, 120);
  if (!label) return null;

  label = label.replace(LEADING_NUMBER_RE, "").trim();
  if (RECOMMENDED_PREFIX_RE.test(label)) {
    recommended = true;
    label = label.replace(RECOMMENDED_PREFIX_RE, "").trim();
  }
  if (RECOMMENDED_SUFFIX_RE.test(label)) {
    recommended = true;
    label = label.replace(RECOMMENDED_SUFFIX_RE, "").trim();
  }
  if (!label || REDUNDANT_OTHER_RE.test(label)) {
    return null;
  }

  const description = cleanSingleLine(rawDesc, 180) || undefined;
  return {
    label,
    ...(description ? { description } : {}),
    ...(recommended ? { recommended: true } : {})
  };
}

function normalizeQuestionItem(
  raw: unknown,
  index: number
): { ok: true; value: UserClarificationQuestion } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object") {
    return { ok: false, error: `第 ${index + 1} 个问题格式无效。` };
  }
  const obj = raw as RawClarificationQuestionInput;
  const question = cleanSingleLine(obj.question, 160).replace(LEADING_NUMBER_RE, "").trim();
  if (!question) {
    return { ok: false, error: `第 ${index + 1} 个问题缺少有效题干 question。` };
  }

  const rawOptions = Array.isArray(obj.options) ? obj.options : [];
  const options: UserClarificationOption[] = [];
  const seenLabels = new Set<string>();
  for (const item of rawOptions) {
    if (options.length >= MAX_CLARIFY_OPTIONS) break;
    const normalized = normalizeOptionItem(item);
    if (!normalized) continue;
    const key = normalized.label.toLowerCase();
    if (seenLabels.has(key)) continue;
    seenLabels.add(key);
    options.push(normalized);
  }

  if (options.length < MIN_CLARIFY_OPTIONS) {
    return {
      ok: false,
      error: `第 ${index + 1} 个问题「${question}」至少需要 ${MIN_CLARIFY_OPTIONS} 个互异候选项（界面会自动附带“其他/自定义输入”，无需手动列入）。`
    };
  }

  const id = cleanSingleLine(obj.id, 40) || `q${index + 1}`;
  const hint = cleanSingleLine(obj.hint, 160) || undefined;
  const multiSelect = Boolean(obj.multiSelect ?? obj.multi_select ?? obj.is_multi_select ?? false);
  const allowCustomRaw = obj.allowCustom ?? obj.allow_custom;
  const allowCustom = allowCustomRaw === false ? false : true;
  const customPlaceholder = cleanSingleLine(obj.customPlaceholder ?? obj.custom_placeholder, 80) || undefined;

  return {
    ok: true,
    value: {
      id,
      question,
      ...(hint ? { hint } : {}),
      ...(multiSelect ? { multiSelect: true } : {}),
      options,
      allowCustom,
      ...(customPlaceholder ? { customPlaceholder } : {})
    }
  };
}

export function normalizeClarificationPayload(
  raw: RawClarificationInput,
  meta: {
    sourceIntent: ReplayableAgentIntent;
    sourceAgent?: string;
    promptId?: string;
  }
): NormalizeClarificationResult {
  const rawQuestions = Array.isArray(raw?.questions) ? raw.questions : [];
  if (rawQuestions.length === 0) {
    return { ok: false, error: "questions 不能为空，至少提供 1 个明确问题。" };
  }

  const questions: UserClarificationQuestion[] = [];
  const seenIds = new Set<string>();
  for (let i = 0; i < Math.min(rawQuestions.length, MAX_CLARIFY_QUESTIONS); i++) {
    const res = normalizeQuestionItem(rawQuestions[i], i);
    if (!res.ok) return res;
    let qid = res.value.id;
    let suffix = 2;
    while (seenIds.has(qid)) {
      qid = `${res.value.id}_${suffix++}`;
    }
    seenIds.add(qid);
    questions.push({ ...res.value, id: qid });
  }

  const title = cleanSingleLine(raw?.title, 60) || "请确认以下需求";
  const defaultIntro =
    questions.length === 1
      ? "为了更精准地帮你推进，请在下方选择框中确认这个问题（也可以直接输入自定义内容）："
      : `为了更贴合你的实际需求，请在下方选择框中快速确认 ${questions.length} 个问题（支持点选或自定义输入）：`;
  const intro = cleanSingleLine(raw?.intro, 220) || defaultIntro;
  const promptId = meta.promptId || createPrefixedId("clarify");

  const data: UserClarificationCardData = {
    promptId,
    title,
    intro,
    sourceIntent: meta.sourceIntent,
    ...(meta.sourceAgent ? { sourceAgent: meta.sourceAgent } : {}),
    questions,
    status: "pending"
  };

  const card: AgentActionCard = {
    kind: "user_clarification",
    title,
    data: data as unknown as Record<string, unknown>
  };

  return { ok: true, data, card };
}

export function formatClarificationAnswersForChat(
  data: Pick<UserClarificationCardData, "questions">,
  answers: UserClarificationAnswerRecord[]
): string {
  const effective = answers.filter((a) => {
    if (a.skipped) return false;
    const hasSelected = Array.isArray(a.selectedOptions) && a.selectedOptions.length > 0;
    const hasCustom = Boolean(a.customText && a.customText.trim());
    return hasSelected || hasCustom;
  });

  if (effective.length === 0) return "";

  const formatParts = (a: UserClarificationAnswerRecord): string => {
    const parts: string[] = [];
    if (a.selectedOptions.length > 0) {
      parts.push(a.selectedOptions.join("、"));
    }
    const custom = a.customText?.trim();
    if (custom) {
      parts.push(a.selectedOptions.length > 0 ? `补充：${custom}` : custom);
    }
    return parts.join("；");
  };

  if (data.questions.length === 1 && effective.length === 1) {
    const only = effective[0];
    return `${only.question}：${formatParts(only)}`;
  }

  const lines = effective.map((a) => `- ${a.question}：${formatParts(a)}`);
  return `按以下确认继续：\n${lines.join("\n")}`;
}

export function summarizeClarificationAnswer(a: UserClarificationAnswerRecord): string {
  if (a.skipped) return "已跳过";
  const parts: string[] = [];
  if (a.selectedOptions.length > 0) {
    parts.push(a.selectedOptions.join("、"));
  }
  if (a.customText?.trim()) {
    parts.push(a.selectedOptions.length > 0 ? `补充：${a.customText.trim()}` : a.customText.trim());
  }
  return parts.join("；") || "未选择";
}
