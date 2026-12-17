import type {
  AgentActionCard,
  ChatMessageEntry,
  ReplayableAgentIntent
} from "./constants.js";

const REPLAYABLE_INTENTS = new Set<string>([
  "user_chat",
  "analyze_file",
  "diagnose_upload",
  "transform_data",
  "template_tools",
  "design_template",
  "design_dataset",
  "manage_assets"
]);

/** Card kinds tied to side-effectful uploads, confirmations, or local batch/list states must never auto-replay. */
const NON_REPLAYABLE_CARD_KINDS = new Set<AgentActionCard["kind"]>([
  "upload_progress",
  "batch_upload_progress",
  "upload_confirm",
  "batch_switch_confirm",
  "page_link_fallback",
  "batch_match_manifest",
  "writable_datasets",
  "template_next_step",
  "dataset_next_step",
  "draft_recovery"
]);

const NON_REPLAYABLE_LEGACY_AGENTS = new Set<string>([
  "分片上传引擎",
  "批量上传引擎",
  "系统提示"
]);

export function isReplayableAgentIntent(intent: unknown): intent is ReplayableAgentIntent {
  return typeof intent === "string" && REPLAYABLE_INTENTS.has(intent);
}

/**
 * Returns the exact raw Markdown answer body for copying — strictly excluding
 * `thinking` reasoning traces, tool logs, and card payloads.
 */
export function getCopyableAnswerText(entry: Pick<ChatMessageEntry, "text">): string {
  return String(entry.text ?? "");
}

function hasBlockedCardForReplay(entry: ChatMessageEntry): boolean {
  if (!Array.isArray(entry.cards) || entry.cards.length === 0) return false;
  return entry.cards.some((c) => Boolean(c && NON_REPLAYABLE_CARD_KINDS.has(c.kind)));
}

/**
 * Fallback lookup for historical assistant `user_chat` messages saved before `entry.replay` existed.
 */
export function findLegacyUserPromptForEntry(
  entry: ChatMessageEntry,
  history: readonly ChatMessageEntry[]
): string | null {
  if (entry.role !== "assistant") return null;
  if (hasBlockedCardForReplay(entry)) return null;
  if (entry.agentName && NON_REPLAYABLE_LEGACY_AGENTS.has(entry.agentName)) return null;
  const idx = history.findIndex((m) => m.id === entry.id);
  if (idx <= 0) return null;
  const prev = history[idx - 1];
  if (!prev || prev.role !== "user") return null;
  const text = String(prev.text || "").trim();
  if (!text) return null;
  if (/^(?:已发送(?:数据文件|\s*\d+\s*个文件)|附件：)/.test(text)) return null;
  return text;
}

export function canRegenerateAssistantEntry(
  entry: ChatMessageEntry,
  history: readonly ChatMessageEntry[],
  hasMemoryReplay: boolean
): boolean {
  if (entry.role !== "assistant") return false;
  if (hasBlockedCardForReplay(entry)) return false;
  if (entry.replay) {
    return isReplayableAgentIntent(entry.replay.intent);
  }
  if (hasMemoryReplay) return true;
  return findLegacyUserPromptForEntry(entry, history) !== null;
}

export interface RegenerationSlicePlan {
  targetIndex: number;
  keptMessages: ChatMessageEntry[];
  removedMessages: ChatMessageEntry[];
  /** Number of newer messages strictly after the targeted assistant reply. */
  trailingMessageCount: number;
  /** True if any removed message carries a single-file or batch upload progress card. */
  removedHasUploadCard: boolean;
}

export function planRegenerationSlice(
  history: readonly ChatMessageEntry[],
  targetEntryId: string
): RegenerationSlicePlan | null {
  const targetIndex = history.findIndex((m) => m.id === targetEntryId);
  if (targetIndex < 0) return null;
  const keptMessages = history.slice(0, targetIndex);
  const removedMessages = history.slice(targetIndex);
  const removedHasUploadCard = removedMessages.some(
    (m) =>
      Array.isArray(m.cards) &&
      m.cards.some((c) => c.kind === "upload_progress" || c.kind === "batch_upload_progress")
  );
  return {
    targetIndex,
    keptMessages,
    removedMessages,
    trailingMessageCount: Math.max(0, history.length - 1 - targetIndex),
    removedHasUploadCard
  };
}

/**
 * Matches standard clipboard copy/cut keyboard shortcuts (excluding Ctrl/Cmd+Shift+C so DevTools
 * element inspection keeps working untouched).
 */
export function isSidebarCopyShortcut(ev: {
  key?: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
}): boolean {
  if (ev.altKey || (!ev.ctrlKey && !ev.metaKey)) return false;
  const key = typeof ev.key === "string" ? ev.key.toLowerCase() : "";
  if (key === "c" || key === "x") return !ev.shiftKey;
  return key === "insert";
}
