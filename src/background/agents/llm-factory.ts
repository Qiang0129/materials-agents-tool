import { createPrefixedId } from "../../shared/id.js";
import { loadPrompt } from "./prompt-loader.js";
import { ChatOpenAI } from "@langchain/openai";
import {
  AIMessage,
  AIMessageChunk,
  BaseMessage,
  HumanMessage,
  SystemMessage,
  ToolMessage
} from "@langchain/core/messages";
import type { StructuredToolInterface } from "@langchain/core/tools";
import {
  CHAT_IMAGE_CONFIG,
  isSafeImageDataUrl,
  type ChatImageAttachment,
  type ProviderConfig
} from "../../shared/constants.js";
import {
  buildReasoningRequestPatch,
  isUnsupportedReasoningParamError,
  resolveModelReasoningCapability
} from "../../shared/model-capabilities.js";

export interface ReActEventEmitter {
  onTrace?: (entry: string) => void;
  onThinking?: (delta: string) => void;
  onToken?: (delta: string) => void;
  onStreamReset?: () => void;
}

export interface StreamableRunnable {
  invoke: (messages: BaseMessage[], options?: { signal?: AbortSignal }) => Promise<AIMessage>;
  stream?: (
    messages: BaseMessage[],
    options?: { signal?: AbortSignal }
  ) => Promise<AsyncIterable<AIMessageChunk>>;
}

export interface MissingToolNudgeDecision {
  /** Corrective HumanMessage injected into the ReAct loop to make the model actually invoke the tool */
  nudge: string;
  /** Safe honest reply used if the model still refuses to invoke any tool after retrying */
  fallbackText?: string;
}

export interface ReActRunOptions {
  provider: ProviderConfig;
  systemPrompt: string;
  userPrompt: string;
  userImages?: ChatImageAttachment[];
  history?: BaseMessage[];
  tools: StructuredToolInterface[];
  maxSteps?: number;
  signal?: AbortSignal;
  emitter?: ReActEventEmitter;
  /** Optional hook checked after a step's tool calls finish; returning a non-empty string stops the loop immediately with that final reply. */
  getEarlyStopReply?: () => string | null | undefined;
  /**
   * Optional anti-hallucination guard checked when a step finishes with `toolCalls.length === 0`.
   * If the model verbally claims it triggered a card/canvas/write action without actually invoking
   * the corresponding tool, return a corrective nudge to clear the phantom stream and auto-retry once.
   */
  getMissingToolNudge?: (ctx: {
    visibleText: string;
    calledTools: ReadonlySet<string>;
    step: number;
    retryCount: number;
  }) => string | MissingToolNudgeDecision | null | undefined;
  /** Optional custom model factory for unit tests */
  createModel?: (includeReasoning: boolean) => {
    bindTools: (tools: StructuredToolInterface[]) => StreamableRunnable;
    invoke: StreamableRunnable["invoke"];
    stream?: StreamableRunnable["stream"];
  };
}

export function isStrictNoTemperatureReasoningModel(modelId: string): boolean {
  const bare = String(modelId || "")
    .trim()
    .toLowerCase()
    .replace(/^[^/]+\//, "");
  return /^(?:o1|o3|o4|gpt-5)(?:$|[-_.:])/.test(bare) || bare === "deepseek-reasoner";
}

export function isNonRetryableHttpClientError(err: unknown, errMsg?: string): boolean {
  const msg = String(errMsg ?? (err instanceof Error ? err.message : err ?? ""));
  // If the relay specifically rejects SSE/streaming, allow the non-streaming fallback
  if (/(?:stream(?:ing)?\s+(?:is\s+)?not\s+support|unsupported.*stream|sse\s+not\s+support)/i.test(msg)) {
    return false;
  }
  const status = Number(
    (err as { status?: unknown; statusCode?: unknown; response?: { status?: unknown } })?.status ??
      (err as { statusCode?: unknown })?.statusCode ??
      (err as { response?: { status?: unknown } })?.response?.status ??
      NaN
  );
  if (Number.isFinite(status) && status >= 400 && status < 500 && status !== 408) {
    return true;
  }
  return (
    /\b(?:401|402|403|404|413|422|429)\b/.test(msg) ||
    /(?:invalid_api_key|incorrect api key|authentication_error|insufficient_quota|rate_limit|model_not_found|context_length_exceeded|billing|unauthorized|forbidden)/i.test(
      msg
    ) ||
    isUnsupportedVisionError(msg)
  );
}

export function isRethrowableAgentError(err: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  if (!err || typeof err !== "object") return false;
  const code = (err as { code?: unknown }).code;
  if (code === "AGENT_ABORTED" || code === "VISION_NOT_SUPPORTED") return true;
  if (err instanceof Error && (err.message === "AGENT_ABORTED" || err.name === "AbortError")) return true;
  return false;
}

export function createConfiguredChatModel(
  provider: ProviderConfig,
  includeReasoning = true
): ChatOpenAI {
  const catalogEntry = provider.modelCatalog?.[provider.selectedModel];
  const capability = resolveModelReasoningCapability(provider.selectedModel, catalogEntry);
  const perModelEffort =
    provider.modelReasoningEfforts?.[provider.selectedModel] ?? provider.reasoningEffort;
  const reasoningPatch = includeReasoning
    ? buildReasoningRequestPatch(perModelEffort, capability)
    : {};
  const omitTemperature =
    Object.keys(reasoningPatch).length > 0 ||
    isStrictNoTemperatureReasoningModel(provider.selectedModel);

  return new ChatOpenAI({
    model: provider.selectedModel,
    apiKey: provider.apiKey,
    temperature: omitTemperature ? undefined : 0.2,
    // Avoid sending stream_options.include_usage which many third-party OpenAI-compatible relays reject
    streamUsage: false,
    configuration: {
      baseURL: provider.baseUrl,
      dangerouslyAllowBrowser: true
    },
    modelKwargs: reasoningPatch,
    maxRetries: 1,
    timeout: 90_000
  });
}

/**
 * Stateful streaming parser for models/relays that emit inline `<think>...</think>` blocks
 * inside `delta.content` instead of `delta.reasoning_content`.
 * Safely handles tag boundaries split across arbitrary SSE chunks.
 */
export class ThinkTagStreamParser {
  private inThink = false;
  private carry = "";

  push(chunk: string): { thinking: string; content: string } {
    let input = this.carry + chunk;
    this.carry = "";
    let thinking = "";
    let content = "";

    while (input.length > 0) {
      if (!this.inThink) {
        const openIdx = input.indexOf("<think>");
        if (openIdx >= 0) {
          content += input.slice(0, openIdx);
          input = input.slice(openIdx + 7);
          this.inThink = true;
          continue;
        }
        const partial = trailingPrefixLength(input, "<think>");
        if (partial > 0) {
          content += input.slice(0, input.length - partial);
          this.carry = input.slice(input.length - partial);
          break;
        }
        content += input;
        break;
      } else {
        const closeIdx = input.indexOf("</think>");
        if (closeIdx >= 0) {
          thinking += input.slice(0, closeIdx);
          input = input.slice(closeIdx + 8);
          this.inThink = false;
          continue;
        }
        const partial = trailingPrefixLength(input, "</think>");
        if (partial > 0) {
          thinking += input.slice(0, input.length - partial);
          this.carry = input.slice(input.length - partial);
          break;
        }
        thinking += input;
        break;
      }
    }

    return { thinking, content };
  }

  flush(): { thinking: string; content: string } {
    const rest = this.carry;
    this.carry = "";
    if (!rest) return { thinking: "", content: "" };
    return this.inThink ? { thinking: rest, content: "" } : { thinking: "", content: rest };
  }
}

function trailingPrefixLength(text: string, token: string): number {
  const max = Math.min(text.length, token.length - 1);
  for (let len = max; len >= 1; len--) {
    if (text.endsWith(token.slice(0, len))) {
      return len;
    }
  }
  return 0;
}

function extractRawChunkParts(message: AIMessage | AIMessageChunk): {
  reasoning: string;
  content: string;
} {
  let reasoning = "";
  let content = "";

  const extras = message.additional_kwargs as Record<string, unknown> | undefined;
  if (typeof extras?.reasoning_content === "string") {
    reasoning += extras.reasoning_content;
  } else if (typeof extras?.reasoning === "string") {
    reasoning += extras.reasoning;
  }

  if (typeof message.content === "string") {
    content += message.content;
  } else if (Array.isArray(message.content)) {
    for (const part of message.content) {
      if (typeof part === "string") {
        content += part;
      } else if (part && typeof part === "object") {
        const p = part as Record<string, unknown>;
        const t = typeof p.type === "string" ? p.type : "";
        if (t === "thinking" || t === "reasoning" || t === "reasoning_content") {
          if (typeof p.thinking === "string") reasoning += p.thinking;
          else if (typeof p.reasoning === "string") reasoning += p.reasoning;
          else if (typeof p.text === "string") reasoning += p.text;
        } else if (typeof p.text === "string") {
          content += p.text;
        }
      }
    }
  }

  return { reasoning, content };
}

interface ModelTurnResult {
  message: AIMessage;
  visibleText: string;
  thinkingText: string;
  thinkingDurationMs: number;
  emittedVisibleTokens: boolean;
}

async function runModelTurnWithStreaming(
  runnable: StreamableRunnable,
  messages: BaseMessage[],
  signal: AbortSignal | undefined,
  emitter: ReActEventEmitter | undefined,
  pushTrace: (msg: string) => void
): Promise<ModelTurnResult> {
  const thinkParser = new ThinkTagStreamParser();
  let visibleText = "";
  let thinkingText = "";
  let thinkingStartMs: number | null = null;
  let thinkingEndMs: number | null = null;
  let emittedVisibleTokens = false;
  let sawToolCall = false;
  let receivedAnyChunk = false;

  const markThinking = (delta: string) => {
    if (!delta) return;
    if (thinkingStartMs === null) thinkingStartMs = Date.now();
    thinkingEndMs = Date.now();
    thinkingText += delta;
    emitter?.onThinking?.(delta);
  };

  const markContent = (delta: string) => {
    if (!delta) return;
    if (thinkingStartMs !== null && thinkingEndMs === null) {
      thinkingEndMs = Date.now();
    }
    visibleText += delta;
    if (!sawToolCall) {
      emittedVisibleTokens = true;
      emitter?.onToken?.(delta);
    }
  };

  if (typeof runnable.stream === "function") {
    try {
      const stream = await runnable.stream(messages, { signal });
      let aggregated: AIMessageChunk | null = null;

      for await (const chunk of stream) {
        if (signal?.aborted) {
          throw Object.assign(new Error("AGENT_ABORTED"), { code: "AGENT_ABORTED" });
        }
        receivedAnyChunk = true;
        aggregated = aggregated ? aggregated.concat(chunk) : chunk;

        const chunkHasTools =
          (Array.isArray(chunk.tool_call_chunks) && chunk.tool_call_chunks.length > 0) ||
          (Array.isArray(chunk.tool_calls) && chunk.tool_calls.length > 0);
        if (chunkHasTools) {
          sawToolCall = true;
        }

        const { reasoning, content } = extractRawChunkParts(chunk);
        if (reasoning) markThinking(reasoning);
        if (content) {
          const parsed = thinkParser.push(content);
          if (parsed.thinking) markThinking(parsed.thinking);
          if (parsed.content) markContent(parsed.content);
        }
      }

      const flushed = thinkParser.flush();
      if (flushed.thinking) markThinking(flushed.thinking);
      if (flushed.content) markContent(flushed.content);

      const toolCalls = Array.isArray(aggregated?.tool_calls) ? aggregated.tool_calls : [];
      const invalidToolCalls = Array.isArray(aggregated?.invalid_tool_calls)
        ? aggregated.invalid_tool_calls
        : [];
      const cleanMessage = new AIMessage({
        content: visibleText,
        tool_calls: toolCalls,
        ...(invalidToolCalls.length > 0 ? { invalid_tool_calls: invalidToolCalls } : {}),
        additional_kwargs: aggregated?.additional_kwargs ? { ...aggregated.additional_kwargs } : {}
      });

      return {
        message: cleanMessage,
        visibleText: visibleText.trim(),
        thinkingText: thinkingText.trim(),
        thinkingDurationMs:
          thinkingStartMs !== null ? Math.max(100, (thinkingEndMs ?? Date.now()) - thinkingStartMs) : 0,
        emittedVisibleTokens
      };
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : String(error);
      // Let abort, unsupported reasoning, or deterministic HTTP 4xx auth/billing/validation errors bubble up without a wasted duplicate non-streaming retry
      if (
        signal?.aborted ||
        receivedAnyChunk ||
        isUnsupportedReasoningParamError(errMsg) ||
        isNonRetryableHttpClientError(error, errMsg)
      ) {
        throw error;
      }
      pushTrace("当前接口 SSE 流式连接失败，已自动回退为标准非流式请求。");
    }
  }

  // Standard non-streaming fallback (also supports simple invoke-only test doubles)
  const startedAt = Date.now();
  const response = await runnable.invoke(messages, { signal });
  const { reasoning, content } = extractRawChunkParts(response);
  const parsed = thinkParser.push(content);
  const flushed = thinkParser.flush();
  const combinedThinking = (reasoning + parsed.thinking + flushed.thinking).trim();
  const combinedVisible = (parsed.content + flushed.content).trim();
  const toolCalls = Array.isArray(response.tool_calls) ? response.tool_calls : [];

  if (combinedThinking) {
    emitter?.onThinking?.(combinedThinking);
  }
  if (combinedVisible && toolCalls.length === 0) {
    emittedVisibleTokens = true;
    emitter?.onToken?.(combinedVisible);
  }

  const invalidToolCalls = Array.isArray(response.invalid_tool_calls)
    ? response.invalid_tool_calls
    : [];
  const cleanMessage = new AIMessage({
    content: combinedVisible,
    tool_calls: toolCalls,
    ...(invalidToolCalls.length > 0 ? { invalid_tool_calls: invalidToolCalls } : {}),
    additional_kwargs: response.additional_kwargs ? { ...response.additional_kwargs } : {}
  });

  return {
    message: cleanMessage,
    visibleText: combinedVisible,
    thinkingText: combinedThinking,
    thinkingDurationMs: combinedThinking ? Math.max(100, Date.now() - startedAt) : 0,
    emittedVisibleTokens
  };
}

/**
 * Builds either a plain-text HumanMessage or an OpenAI-compatible multimodal HumanMessage
 * containing validated raster base64 `image_url` blocks (strictly rejecting SVG/HTML/remote URLs).
 */
export function buildHumanMessageWithImages(
  userPrompt: string,
  images?: ChatImageAttachment[]
): HumanMessage {
  const valid = (Array.isArray(images) ? images : [])
    .filter(
      (img) =>
        img &&
        isSafeImageDataUrl(img.dataUrl) &&
        img.dataUrl.length <= CHAT_IMAGE_CONFIG.maxDataUrlChars
    )
    .slice(0, CHAT_IMAGE_CONFIG.maxImagesPerMessage);

  if (valid.length === 0) {
    return new HumanMessage(userPrompt);
  }

  return new HumanMessage({
    content: [
      { type: "text", text: userPrompt },
      ...valid.map((img) => ({
        type: "image_url",
        image_url: { url: img.dataUrl }
      }))
    ]
  });
}

function isUnsupportedVisionError(message: string): boolean {
  return /(?:does not support image|image_url|unknown variant [`'"]?image_url|vision.*not\s*support|multimodal.*not\s*support|content must be a string|expected a string.*content|cannot read image|invalid content type.*image)/i.test(
    String(message || "")
  );
}

function extractPlainTextFromMessageContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      if (typeof part === "string") return part;
      if (part && typeof part === "object" && (part as { type?: unknown }).type === "text") {
        return typeof (part as { text?: unknown }).text === "string" ? (part as { text: string }).text : "";
      }
      return "";
    })
    .filter(Boolean)
    .join("\n");
}

function mergeIntoHumanMessage(earlierText: string, currentHuman: HumanMessage): HumanMessage {
  const lead = earlierText.trim();
  if (!lead) return currentHuman;
  if (typeof currentHuman.content === "string") {
    const cur = currentHuman.content.trim();
    if (cur === lead || (lead.length >= 6 && cur.includes(lead))) {
      return currentHuman;
    }
    return new HumanMessage(`${lead}\n\n${cur}`);
  }
  if (Array.isArray(currentHuman.content)) {
    const existingText = extractPlainTextFromMessageContent(currentHuman.content).trim();
    if (existingText === lead || (lead.length >= 6 && existingText.includes(lead))) {
      return currentHuman;
    }
    const nextParts = [...currentHuman.content];
    const firstTextIdx = nextParts.findIndex(
      (p) => p && typeof p === "object" && (p as { type?: unknown }).type === "text"
    );
    if (firstTextIdx >= 0) {
      const part = nextParts[firstTextIdx] as { type: "text"; text: string };
      nextParts[firstTextIdx] = { ...part, text: `${lead}\n\n${part.text || ""}` };
    } else {
      nextParts.unshift({ type: "text", text: lead });
    }
    return new HumanMessage({ content: nextParts });
  }
  return currentHuman;
}

/**
 * Guarantees strict user/assistant alternation (required by deepseek-reasoner, Claude, Gemini)
 * and prevents duplicating the active user turn when history already includes it.
 */
export function normalizeConversationMessages(
  history: BaseMessage[],
  currentHuman: HumanMessage
): BaseMessage[] {
  const recent = (history || []).slice(-10);
  const normalized: BaseMessage[] = [];

  for (const msg of recent) {
    if (!msg) continue;
    const prev = normalized[normalized.length - 1];
    if (msg instanceof HumanMessage && prev instanceof HumanMessage) {
      const prevText = extractPlainTextFromMessageContent(prev.content).trim();
      const curText = extractPlainTextFromMessageContent(msg.content).trim();
      if (!curText || curText === prevText) continue;
      normalized[normalized.length - 1] = new HumanMessage(prevText ? `${prevText}\n\n${curText}` : curText);
      continue;
    }
    if (
      msg instanceof AIMessage &&
      prev instanceof AIMessage &&
      (!prev.tool_calls || prev.tool_calls.length === 0) &&
      (!msg.tool_calls || msg.tool_calls.length === 0)
    ) {
      const prevText = extractPlainTextFromMessageContent(prev.content).trim();
      const curText = extractPlainTextFromMessageContent(msg.content).trim();
      if (!curText || curText === prevText) continue;
      normalized[normalized.length - 1] = new AIMessage(prevText ? `${prevText}\n\n${curText}` : curText);
      continue;
    }
    normalized.push(msg);
  }

  let finalHuman = currentHuman;
  while (normalized.length > 0 && normalized[normalized.length - 1] instanceof HumanMessage) {
    const trailing = normalized.pop() as HumanMessage;
    const trailingText = extractPlainTextFromMessageContent(trailing.content).trim();
    const curText = extractPlainTextFromMessageContent(finalHuman.content).trim();
    const isDuplicate =
      !trailingText ||
      trailingText === curText ||
      (trailingText.length >= 2 && curText.includes(trailingText));
    if (!isDuplicate) {
      finalHuman = mergeIntoHumanMessage(trailingText, finalHuman);
    }
  }

  return [...normalized, finalHuman];
}

/**
 * Executes a bounded LangChain ReAct loop (Thought -> Tool Action -> Observation -> Answer)
 * with real SSE streaming (`runnable.stream`), live `reasoning_content`/`<think>` forwarding,
 * and automatic fallback when a relay rejects `reasoning_effort` or SSE.
 */
export async function runReActAgentLoop(options: ReActRunOptions): Promise<{
  text: string;
  thinking: string;
  thinkingDurationMs: number;
  trace: string[];
  downgradedReasoning: boolean;
}> {
  const maxSteps = options.maxSteps ?? 6;
  const trace: string[] = [];
  const thinkingSegments: string[] = [];
  let totalThinkingMs = 0;

  const pushTrace = (msg: string) => {
    trace.push(msg);
    options.emitter?.onTrace?.(msg);
  };

  const toolMap = new Map<string, StructuredToolInterface>();
  for (const t of options.tools) {
    toolMap.set(t.name, t);
  }

  let includeReasoning = true;
  let downgradedReasoning = false;
  const makeModel = () =>
    options.createModel
      ? options.createModel(includeReasoning)
      : createConfiguredChatModel(options.provider, includeReasoning);

  const hasValidImages = Boolean(
    options.userImages?.some(
      (img) => isSafeImageDataUrl(img.dataUrl) && img.dataUrl.length <= CHAT_IMAGE_CONFIG.maxDataUrlChars
    )
  );
  if (hasValidImages) {
    const imgCount = Math.min(
      CHAT_IMAGE_CONFIG.maxImagesPerMessage,
      options.userImages!.filter((img) => isSafeImageDataUrl(img.dataUrl)).length
    );
    pushTrace(`已附带 ${imgCount} 张粘贴图片作为多模态视觉输入。`);
  }

  const currentHuman = buildHumanMessageWithImages(options.userPrompt, options.userImages);
  const messages: BaseMessage[] = [
    new SystemMessage(options.systemPrompt),
    ...normalizeConversationMessages(options.history || [], currentHuman)
  ];

  const usedCallKeys = new Set<string>();
  const calledTools = new Set<string>();
  let missingToolNudgeCount = 0;

  const invokeStep = async (
    bindTools: boolean,
    customMessages?: BaseMessage[]
  ): Promise<ModelTurnResult> => {
    const stepMessages = customMessages ?? messages;
    const exec = async (): Promise<ModelTurnResult> => {
      const model = makeModel();
      const runnable = bindTools && options.tools.length > 0 ? model.bindTools(options.tools) : model;
      return runModelTurnWithStreaming(runnable, stepMessages, options.signal, options.emitter, pushTrace);
    };

    try {
      return await exec();
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : String(error);
      if (includeReasoning && isUnsupportedReasoningParamError(errMsg)) {
        includeReasoning = false;
        downgradedReasoning = true;
        pushTrace("中转站不支持 reasoning_effort 参数，已自动降级为默认推理模式重试。");
        return exec();
      }
      if (hasValidImages && isUnsupportedVisionError(errMsg)) {
        throw Object.assign(
          new Error(
            `当前模型（${options.provider.selectedModel}）或接口不支持图片/多模态输入，请点击左下角切换支持视觉的模型（如 GPT-4o / Gemini / Claude / Qwen-VL）后重试。`
          ),
          { code: "VISION_NOT_SUPPORTED" }
        );
      }
      throw error;
    }
  };

  for (let step = 0; step < maxSteps; step++) {
    if (options.signal?.aborted) {
      throw Object.assign(new Error("AGENT_ABORTED"), { code: "AGENT_ABORTED" });
    }

    const turn = await invokeStep(true);
    if (turn.thinkingText) {
      thinkingSegments.push(turn.thinkingText);
      totalThinkingMs += turn.thinkingDurationMs;
    }

    // Normalize missing tool_call IDs BEFORE appending AIMessage so AIMessage.tool_calls[i].id
    // ALWAYS matches ToolMessage.tool_call_id across strict OpenAI / Claude / Gemini APIs.
    const rawToolCalls = Array.isArray(turn.message.tool_calls) ? turn.message.tool_calls : [];
    const toolCalls = rawToolCalls.map((call) => {
      if (call.id && String(call.id).trim()) return call;
      const generatedId = createPrefixedId("call");
      (call as { id?: string }).id = generatedId;
      return call;
    });
    const invalidToolCalls = Array.isArray(
      (turn.message as unknown as { invalid_tool_calls?: Array<{ name?: string; error?: string }> }).invalid_tool_calls
    )
      ? (turn.message as unknown as { invalid_tool_calls: Array<{ name?: string; error?: string }> }).invalid_tool_calls
      : [];

    messages.push(turn.message);

    if (toolCalls.length === 0) {
      if (invalidToolCalls.length > 0 && step < maxSteps - 1) {
        const badNames = invalidToolCalls.map((c) => c.name || "unknown").join("、");
        if (turn.emittedVisibleTokens) {
          options.emitter?.onStreamReset?.();
        }
        pushTrace(`检测到模型工具参数 JSON 解析失败（${badNames}），请求重新输出合法参数…`);
        messages.push(
          new HumanMessage(
            `上一轮工具调用（${badNames}）的参数 JSON 解析失败，请修正为严格合法的 JSON 参数后重新调用，或直接给出文字答复。`
          )
        );
        continue;
      }

      const nudgeRaw = options.getMissingToolNudge?.({
        visibleText: turn.visibleText,
        calledTools,
        step,
        retryCount: missingToolNudgeCount
      });
      const nudgeDecision: MissingToolNudgeDecision | null =
        typeof nudgeRaw === "string" && nudgeRaw.trim()
          ? { nudge: nudgeRaw.trim() }
          : nudgeRaw && typeof nudgeRaw === "object" && typeof nudgeRaw.nudge === "string" && nudgeRaw.nudge.trim()
            ? {
                nudge: nudgeRaw.nudge.trim(),
                ...(typeof nudgeRaw.fallbackText === "string" && nudgeRaw.fallbackText.trim()
                  ? { fallbackText: nudgeRaw.fallbackText.trim() }
                  : {})
              }
            : null;

      if (nudgeDecision) {
        if (missingToolNudgeCount < 1 && step < maxSteps - 1) {
          missingToolNudgeCount++;
          if (turn.emittedVisibleTokens) {
            options.emitter?.onStreamReset?.();
          }
          pushTrace("检测到模型仅口头回复而未实际调用工具，已清空草稿并自动追调真实工具…");
          messages.push(new HumanMessage(nudgeDecision.nudge));
          continue;
        }
        if (nudgeDecision.fallbackText) {
          if (turn.emittedVisibleTokens) {
            options.emitter?.onStreamReset?.();
          }
          pushTrace("重试后仍未收到工具调用，已替换为真实未执行提示避免误导。");
          options.emitter?.onToken?.(nudgeDecision.fallbackText);
          return {
            text: nudgeDecision.fallbackText,
            thinking: thinkingSegments.join("\n\n"),
            thinkingDurationMs: totalThinkingMs,
            trace,
            downgradedReasoning
          };
        }
      }

      const finalText = turn.visibleText || "已完成分析。";
      if (!turn.emittedVisibleTokens && finalText) {
        options.emitter?.onToken?.(finalText);
      }
      return {
        text: finalText,
        thinking: thinkingSegments.join("\n\n"),
        thinkingDurationMs: totalThinkingMs,
        trace,
        downgradedReasoning
      };
    }

    // If the model streamed a brief preamble before emitting a tool_call in the same step,
    // clear the draft main answer bubble and archive that preamble inside the trace rail.
    if (turn.emittedVisibleTokens) {
      options.emitter?.onStreamReset?.();
      if (turn.visibleText) {
        pushTrace(`模型过渡说明：${turn.visibleText.slice(0, 140)}`);
      }
    }

    for (const call of toolCalls) {
      if (options.signal?.aborted) {
        throw Object.assign(new Error("AGENT_ABORTED"), { code: "AGENT_ABORTED" });
      }
      const toolName = call.name;
      const callId = call.id || createPrefixedId("call");
      const argsJson = JSON.stringify(call.args ?? {});
      const callKey = `${toolName}:${argsJson}`;

      const targetTool = toolMap.get(toolName);
      if (!targetTool) {
        messages.push(
          new ToolMessage({
            tool_call_id: callId,
            content: JSON.stringify({ ok: false, error: `UNKNOWN_TOOL:${toolName}` })
          })
        );
        continue;
      }

      if (usedCallKeys.has(callKey)) {
        pushTrace(`跳过重复工具调用：${toolName}`);
        messages.push(
          new ToolMessage({
            tool_call_id: callId,
            content: JSON.stringify({ ok: false, error: "DUPLICATE_TOOL_CALL_SKIPPED" })
          })
        );
        continue;
      }

      usedCallKeys.add(callKey);
      calledTools.add(toolName);
      pushTrace(`调用工具 ${toolName}(${argsJson.slice(0, 120)})`);

      try {
        const result = await targetTool.invoke(call.args ?? {}, { signal: options.signal });
        const content = typeof result === "string" ? result : JSON.stringify(result);
        messages.push(
          new ToolMessage({
            tool_call_id: callId,
            content: content.slice(0, 16000)
          })
        );
      } catch (toolError) {
        const msg = toolError instanceof Error ? toolError.message : "TOOL_FAILED";
        pushTrace(`工具 ${toolName} 执行异常：${msg}`);
        messages.push(
          new ToolMessage({
            tool_call_id: callId,
            content: JSON.stringify({ ok: false, error: msg })
          })
        );
      }
    }

    const earlyReply = options.getEarlyStopReply?.();
    if (typeof earlyReply === "string" && earlyReply.trim()) {
      const finalText = earlyReply.trim();
      options.emitter?.onToken?.(finalText);
      return {
        text: finalText,
        thinking: thinkingSegments.join("\n\n"),
        thinkingDurationMs: totalThinkingMs,
        trace,
        downgradedReasoning
      };
    }
  }

  // Fallback final synthesis if max steps hit while calling tools (also streamed!).
  // Flatten tool_call / ToolMessage pairs into plain-text context because Claude/Gemini
  // reject ToolMessage entries when `tools` are omitted from the request.
  const fallbackInstruction = await loadPrompt("react/max-steps-fallback.md");
  const toolSummaryLines: string[] = [];
  const plainHistory: BaseMessage[] = [];
  for (const m of messages) {
    if (m instanceof SystemMessage) {
      plainHistory.push(m);
      continue;
    }
    if (m instanceof ToolMessage) {
      const txt = extractPlainTextFromMessageContent(m.content).slice(0, 3000);
      toolSummaryLines.push(`[工具返回 ${m.tool_call_id}]: ${txt}`);
      continue;
    }
    if (m instanceof AIMessage && Array.isArray(m.tool_calls) && m.tool_calls.length > 0) {
      const names = m.tool_calls.map((c) => `${c.name}(${JSON.stringify(c.args ?? {}).slice(0, 160)})`).join("; ");
      toolSummaryLines.push(`[已调用工具]: ${names}`);
      continue;
    }
    plainHistory.push(m);
  }
  const synthesisLead =
    toolSummaryLines.length > 0
      ? `以下是本轮已完成的只读工具调用与返回结果摘要：\n${toolSummaryLines.join("\n")}\n\n${fallbackInstruction}`
      : fallbackInstruction;
  const synthesisMessages: BaseMessage[] = [
    plainHistory[0] instanceof SystemMessage ? plainHistory[0] : new SystemMessage(options.systemPrompt),
    ...normalizeConversationMessages(
      plainHistory.filter((m) => !(m instanceof SystemMessage)),
      new HumanMessage(synthesisLead)
    )
  ];
  const finalTurn = await invokeStep(false, synthesisMessages);
  if (finalTurn.thinkingText) {
    thinkingSegments.push(finalTurn.thinkingText);
    totalThinkingMs += finalTurn.thinkingDurationMs;
  }
  const text = finalTurn.visibleText || "已完成工具查询，请查看上方推荐卡片。";
  if (!finalTurn.emittedVisibleTokens) {
    options.emitter?.onToken?.(text);
  }
  return {
    text,
    thinking: thinkingSegments.join("\n\n"),
    thinkingDurationMs: totalThinkingMs,
    trace,
    downgradedReasoning
  };
}
