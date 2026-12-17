import type { ModelCatalogEntry, ReasoningEffortLevel } from "./constants.js";

export interface ReasoningOption {
  value: ReasoningEffortLevel;
  label: string;
}

export interface ModelReasoningCapability {
  upstreamVendor: string;
  normalizedModel: string;
  supported: boolean;
  source: "api-metadata" | "remote-registry" | "vendor-family" | "unsupported";
  options: ReasoningOption[];
  defaultEffort: ReasoningEffortLevel;
  note: string;
}

const EFFORT_LABELS: Record<ReasoningEffortLevel, string> = {
  default: "默认（由接口决定）",
  none: "关闭思考 (none)",
  minimal: "极低 (minimal)",
  low: "低 (low)",
  medium: "中 (medium)",
  high: "高 (high)",
  xhigh: "极高 (xhigh)",
  max: "最高 (max)"
};

const ALLOWED_EFFORTS = new Set<ReasoningEffortLevel>([
  "default",
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max"
]);

function makeOptions(levels: ReasoningEffortLevel[]): ReasoningOption[] {
  const unique: ReasoningEffortLevel[] = ["default"];
  for (const level of levels) {
    if (level !== "default" && ALLOWED_EFFORTS.has(level) && !unique.includes(level)) {
      unique.push(level);
    }
  }
  return unique.map((value) => ({ value, label: EFFORT_LABELS[value] }));
}

/**
 * Strips relay / aggregator prefixes such as "workbuddy/", "openai/", "anthropic/",
 * "google/", "deepseek/", "Pro/", "accounts/fireworks/models/" and optional ":tag"
 * suffixes to recover the canonical upstream model identifier.
 */
export function normalizeUpstreamModelId(modelId: string): string {
  const trimmed = String(modelId || "").trim().toLowerCase();
  if (!trimmed) return "";
  const parts = trimmed.split("/");
  const leaf = parts[parts.length - 1] || trimmed;
  return leaf.replace(/:(?:free|beta|exacto|extended|thinking)$/i, "");
}

export function detectUpstreamVendor(modelId: string, ownedBy?: string): string {
  const full = String(modelId || "").trim().toLowerCase();
  const base = normalizeUpstreamModelId(modelId);
  const owner = String(ownedBy || "").trim().toLowerCase();

  if (full.includes("deepseek") || base.startsWith("deepseek") || owner.includes("deepseek")) {
    return "DeepSeek";
  }
  if (full.includes("openai/") || /^(gpt-|o1|o3|o4|chatgpt-)/.test(base) || owner.includes("openai")) {
    return "OpenAI";
  }
  if (full.includes("anthropic/") || base.startsWith("claude-") || owner.includes("anthropic")) {
    return "Anthropic";
  }
  if (full.includes("google/") || base.startsWith("gemini-") || owner.includes("google")) {
    return "Google";
  }
  if (full.includes("qwen") || base.startsWith("qwen") || base.startsWith("qwq") || owner.includes("alibaba") || owner.includes("qwen")) {
    return "Alibaba / Qwen";
  }
  if (full.includes("moonshot") || base.startsWith("kimi-") || owner.includes("moonshot")) {
    return "Moonshot";
  }
  if (full.includes("zhipu") || full.includes("z-ai/") || base.startsWith("glm-") || owner.includes("zhipu")) {
    return "Zhipu AI";
  }
  if (full.includes("bytedance") || full.includes("doubao") || base.startsWith("doubao-") || owner.includes("bytedance")) {
    return "ByteDance / Doubao";
  }
  if (full.includes("x-ai/") || full.includes("xai/") || base.startsWith("grok-") || owner.includes("xai")) {
    return "xAI";
  }
  return ownedBy ? ownedBy : "OpenAI 兼容供应商";
}

function resolveByVendorSpec(
  base: string,
  full: string,
  vendor: string
): Omit<ModelReasoningCapability, "normalizedModel"> | null {
  // 1. DeepSeek
  if (vendor === "DeepSeek" || base.startsWith("deepseek")) {
    // DeepSeek V4 / V4.1 family (deepseek-v4*, deepseek-v4.1-flash, deepseek-flash, deepseek-v4-pro)
    // Official native levels: none / low / high / max (NO medium; max is top level)
    if (/^deepseek-(?:v4|flash)/.test(base) || /^deepseek-v3\.2/.test(base)) {
      return {
        upstreamVendor: "DeepSeek",
        supported: true,
        source: "vendor-family",
        options: makeOptions(["none", "low", "high", "max"]),
        defaultEffort: "default",
        note: "DeepSeek V4/V4.1 原厂支持：none / low / high / max（最高为 max，无 medium）。"
      };
    }
    // DeepSeek R1 / Reasoner (always-on thinking: low / high / max)
    if (/^deepseek-(?:r1|reasoner)/.test(base) || /think|reason|r1/.test(base)) {
      return {
        upstreamVendor: "DeepSeek",
        supported: true,
        source: "vendor-family",
        options: makeOptions(["low", "high", "max"]),
        defaultEffort: "default",
        note: "DeepSeek R1 / Reasoner 原厂推理系列支持：low / high / max（最高为 max）。"
      };
    }
    // DeepSeek V3 / V2.5 / deepseek-chat (non-thinking)
    if (/^deepseek-(?:chat|coder|v2|v3(?:\.1)?$)/.test(base)) {
      return {
        upstreamVendor: "DeepSeek",
        supported: false,
        source: "vendor-family",
        options: makeOptions([]),
        defaultEffort: "default",
        note: "该 DeepSeek 型号为非思考模式，不传 reasoning_effort。"
      };
    }
  }

  // 2. OpenAI
  if (vendor === "OpenAI" || /^(gpt-|o1|o3|o4)/.test(base)) {
    // GPT-5.2 / 5.3 / 5.4 / 6 / codex / pro -> none / minimal / low / medium / high / xhigh
    if (/^gpt-(?:5\.[2-9]|[6-9])/.test(base) || (/^gpt-5/.test(base) && /codex|pro/.test(base))) {
      return {
        upstreamVendor: "OpenAI",
        supported: true,
        source: "vendor-family",
        options: makeOptions(["none", "minimal", "low", "medium", "high", "xhigh"]),
        defaultEffort: "default",
        note: "OpenAI GPT-5.2+/5.4 系列原厂支持：none / minimal / low / medium / high / xhigh。"
      };
    }
    if (/^gpt-5\.1(?:[.-]|$)/.test(base)) {
      return {
        upstreamVendor: "OpenAI",
        supported: true,
        source: "vendor-family",
        options: makeOptions(["none", "low", "medium", "high"]),
        defaultEffort: "default",
        note: "OpenAI GPT-5.1 原厂支持：none / low / medium / high。"
      };
    }
    if (/^gpt-5(?:[.-]|$)/.test(base)) {
      return {
        upstreamVendor: "OpenAI",
        supported: true,
        source: "vendor-family",
        options: makeOptions(["minimal", "low", "medium", "high"]),
        defaultEffort: "default",
        note: "OpenAI GPT-5 原厂支持：minimal / low / medium / high。"
      };
    }
    if (/^(o1|o3|o4)(?:[.-]|$)/.test(base)) {
      return {
        upstreamVendor: "OpenAI",
        supported: true,
        source: "vendor-family",
        options: makeOptions(["low", "medium", "high"]),
        defaultEffort: "default",
        note: "OpenAI o1 / o3 / o4 系列原厂支持：low / medium / high。"
      };
    }
    if (/^gpt-(?:3\.5|4|4o|4\.1|4\.5)/.test(base)) {
      return {
        upstreamVendor: "OpenAI",
        supported: false,
        source: "vendor-family",
        options: makeOptions([]),
        defaultEffort: "default",
        note: "OpenAI GPT-4 / 4o / 4.1 为非推理模型，不支持 reasoning_effort。"
      };
    }
  }

  // 3. Anthropic Claude
  if (vendor === "Anthropic" || base.startsWith("claude-")) {
    // Claude 4.6+ / Claude 5 (adaptive thinking effort: low / medium / high / max)
    if (/claude-(?:(?:opus|sonnet|haiku)-4[.-][6-9]|4[.-][6-9]|(?:opus|sonnet|haiku)-[5-9]|[5-9])/.test(base)) {
      return {
        upstreamVendor: "Anthropic",
        supported: true,
        source: "vendor-family",
        options: makeOptions(["low", "medium", "high", "max"]),
        defaultEffort: "default",
        note: "Anthropic Claude 4.6+ 原厂支持：low / medium / high / max（最高为 max）。"
      };
    }
    // Claude 3.7 / 4.0 / 4.5 extended thinking
    if (/^claude-(?:3[.-]7|(?:opus|sonnet|haiku)-4|4)/.test(base)) {
      return {
        upstreamVendor: "Anthropic",
        supported: true,
        source: "vendor-family",
        options: makeOptions(["none", "low", "medium", "high"]),
        defaultEffort: "default",
        note: "Anthropic Claude 3.7 / 4.x 扩展思考兼容档位：none / low / medium / high。"
      };
    }
    return {
      upstreamVendor: "Anthropic",
      supported: false,
      source: "vendor-family",
      options: makeOptions([]),
      defaultEffort: "default",
      note: "该 Claude 型号不支持扩展思考等级配置。"
    };
  }

  // 4. Google Gemini
  if (vendor === "Google" || base.startsWith("gemini-")) {
    if (/embedding|imagen|veo/.test(base)) {
      return {
        upstreamVendor: "Google",
        supported: false,
        source: "vendor-family",
        options: makeOptions([]),
        defaultEffort: "default",
        note: "非文本对话模型，不支持思考等级。"
      };
    }
    // Gemini 3 Pro / 3.1 Pro / Gemini 4
    if (/^gemini-(?:4|3(?:\.\d+)?-pro)/.test(base)) {
      return {
        upstreamVendor: "Google",
        supported: true,
        source: "vendor-family",
        options: makeOptions(["minimal", "low", "medium", "high", "xhigh"]),
        defaultEffort: "default",
        note: "Google Gemini 3 Pro / 4 系列原厂支持：minimal / low / medium / high / xhigh。"
      };
    }
    // Gemini 3 Flash
    if (/^gemini-3/.test(base)) {
      return {
        upstreamVendor: "Google",
        supported: true,
        source: "vendor-family",
        options: makeOptions(["minimal", "low", "medium", "high"]),
        defaultEffort: "default",
        note: "Google Gemini 3 Flash 原厂支持：minimal / low / medium / high。"
      };
    }
    // Gemini 2.5 Pro vs 2.5 Flash
    if (/^gemini-2\.5-pro/.test(base)) {
      return {
        upstreamVendor: "Google",
        supported: true,
        source: "vendor-family",
        options: makeOptions(["low", "medium", "high"]),
        defaultEffort: "default",
        note: "Google Gemini 2.5 Pro 原厂支持：low / medium / high（不可完全关闭思考）。"
      };
    }
    if (/^gemini-2\.5/.test(base)) {
      return {
        upstreamVendor: "Google",
        supported: true,
        source: "vendor-family",
        options: makeOptions(["none", "low", "medium", "high"]),
        defaultEffort: "default",
        note: "Google Gemini 2.5 Flash 原厂支持：none / low / medium / high。"
      };
    }
    return {
      upstreamVendor: "Google",
      supported: false,
      source: "vendor-family",
      options: makeOptions([]),
      defaultEffort: "default",
      note: "该 Gemini 型号不支持思考等级配置。"
    };
  }

  // 5. Alibaba / Qwen
  if (vendor === "Alibaba / Qwen" || base.startsWith("qwen") || base.startsWith("qwq")) {
    // Pure thinking checkpoints (qwq / -thinking) cannot disable thinking
    if (base.startsWith("qwq") || full.includes("thinking")) {
      return {
        upstreamVendor: "Alibaba / Qwen",
        supported: true,
        source: "vendor-family",
        options: makeOptions(["low", "medium", "high"]),
        defaultEffort: "default",
        note: "Qwen 纯思考系列（QwQ / Thinking）原厂支持：low / medium / high。"
      };
    }
    // Qwen3 / Qwen3.5 hybrid thinking models
    if (/^qwen-?3/.test(base) && !/instruct-only|coder-v1/.test(base)) {
      return {
        upstreamVendor: "Alibaba / Qwen",
        supported: true,
        source: "vendor-family",
        options: makeOptions(["none", "low", "medium", "high"]),
        defaultEffort: "default",
        note: "Qwen3 / Qwen3.5 混合思考系列原厂支持：none / low / medium / high。"
      };
    }
    return {
      upstreamVendor: "Alibaba / Qwen",
      supported: false,
      source: "vendor-family",
      options: makeOptions([]),
      defaultEffort: "default",
      note: "该 Qwen 型号为非思考模型，默认不传思考参数。"
    };
  }

  // 6. Moonshot Kimi
  if (vendor === "Moonshot" || base.startsWith("kimi-")) {
    if (/^kimi-k(?:2\.5|[3-9])/.test(base) || /thinking/.test(base)) {
      return {
        upstreamVendor: "Moonshot",
        supported: true,
        source: "vendor-family",
        options: makeOptions(["low", "high", "max"]),
        defaultEffort: "default",
        note: "Moonshot Kimi K2.5 / K3 推理系列原厂支持：low / high / max（最高为 max）。"
      };
    }
  }

  // 7. Zhipu GLM
  if (vendor === "Zhipu AI" || base.startsWith("glm-")) {
    if (/^glm-(?:4\.[5-9]|[5-9]|z1)/.test(base)) {
      return {
        upstreamVendor: "Zhipu AI",
        supported: true,
        source: "vendor-family",
        options: makeOptions(["none", "low", "medium", "high"]),
        defaultEffort: "default",
        note: "智谱 GLM-4.5+ / GLM-5 混合思考系列支持：none / low / medium / high。"
      };
    }
  }

  // 8. ByteDance Doubao Seed
  if (vendor === "ByteDance / Doubao" || base.startsWith("doubao-")) {
    if (/seed|thinking/.test(base)) {
      return {
        upstreamVendor: "ByteDance / Doubao",
        supported: true,
        source: "vendor-family",
        options: makeOptions(["minimal", "low", "medium", "high"]),
        defaultEffort: "default",
        note: "豆包 Seed / Thinking 系列支持：minimal / low / medium / high。"
      };
    }
  }

  // 9. xAI Grok
  if (vendor === "xAI" || base.startsWith("grok-")) {
    if (/^grok-3-mini/.test(base)) {
      return {
        upstreamVendor: "xAI",
        supported: true,
        source: "vendor-family",
        options: makeOptions(["low", "high"]),
        defaultEffort: "default",
        note: "xAI Grok-3-mini 原厂仅支持：low / high（无 medium）。"
      };
    }
    if (/^grok-[4-9]/.test(base)) {
      return {
        upstreamVendor: "xAI",
        supported: true,
        source: "vendor-family",
        options: makeOptions(["low", "medium", "high"]),
        defaultEffort: "default",
        note: "xAI Grok 4+ 推理系列支持：low / medium / high。"
      };
    }
  }

  return null;
}

/**
 * Resolves exact upstream-vendor-bound reasoning_effort options for a selected model.
 * Priority:
 *   1. Explicit effort enum returned by GET {baseUrl}/models
 *   2. Verified 2026 upstream vendor model specification (stripping relay prefixes like workbuddy/)
 *   3. Cached online public capability registry (OpenRouter / models.dev) for brand-new models
 *   4. Safe non-reasoning default (never sends invalid reasoning_effort)
 */
export function resolveModelReasoningCapability(
  modelId: string,
  catalogEntry?: ModelCatalogEntry | null,
  remoteRegistryEntry?: ModelCatalogEntry | null
): ModelReasoningCapability {
  const trimmed = String(modelId || "").trim();
  const full = trimmed.toLowerCase();
  const base = normalizeUpstreamModelId(trimmed);
  const vendor = detectUpstreamVendor(trimmed, catalogEntry?.ownedBy || remoteRegistryEntry?.ownedBy);

  if (!trimmed) {
    return {
      upstreamVendor: "未选择模型",
      normalizedModel: "",
      supported: false,
      source: "unsupported",
      options: makeOptions([]),
      defaultEffort: "default",
      note: "请先获取并选择模型，系统将按原供应商自动绑定支持的思考等级。"
    };
  }

  // Layer 1: Explicit effort array returned directly by the relay's /models endpoint
  if (catalogEntry?.rawReasoningEfforts && catalogEntry.rawReasoningEfforts.length > 0) {
    const parsed = catalogEntry.rawReasoningEfforts
      .map((s) => s.trim().toLowerCase() as ReasoningEffortLevel)
      .filter((s) => ALLOWED_EFFORTS.has(s));
    if (parsed.length > 0) {
      return {
        upstreamVendor: vendor,
        normalizedModel: base,
        supported: true,
        source: "api-metadata",
        options: makeOptions(parsed),
        defaultEffort: "default",
        note: `已从当前接口元数据读取 ${vendor} 该模型真实支持的思考等级。`
      };
    }
  }

  // Layer 2: Exact verified upstream vendor specification
  const vendorSpec = resolveByVendorSpec(base, full, vendor);
  if (vendorSpec) {
    return { ...vendorSpec, normalizedModel: base };
  }

  // Layer 3: Cached public online registry (OpenRouter / models.dev) for newer unknown models
  if (remoteRegistryEntry) {
    if (remoteRegistryEntry.rawReasoningEfforts && remoteRegistryEntry.rawReasoningEfforts.length > 0) {
      const parsed = remoteRegistryEntry.rawReasoningEfforts
        .map((s) => s.trim().toLowerCase() as ReasoningEffortLevel)
        .filter((s) => ALLOWED_EFFORTS.has(s));
      if (parsed.length > 0) {
        return {
          upstreamVendor: vendor,
          normalizedModel: base,
          supported: true,
          source: "remote-registry",
          options: makeOptions(parsed),
          defaultEffort: "default",
          note: `已从公开模型能力库匹配 ${vendor} (${base}) 支持的思考等级。`
        };
      }
    }
    if (
      remoteRegistryEntry.supportsReasoning === true ||
      remoteRegistryEntry.rawSupportedParameters?.some((p) => /reasoning|thinking/i.test(p))
    ) {
      return {
        upstreamVendor: vendor,
        normalizedModel: base,
        supported: true,
        source: "remote-registry",
        options: makeOptions(["low", "medium", "high"]),
        defaultEffort: "default",
        note: `公开模型能力库表明 ${vendor} (${base}) 支持推理控制（默认提供 low / medium / high）。`
      };
    }
    if (remoteRegistryEntry.supportsReasoning === false) {
      return {
        upstreamVendor: vendor,
        normalizedModel: base,
        supported: false,
        source: "remote-registry",
        options: makeOptions([]),
        defaultEffort: "default",
        note: `公开模型能力库表明 ${vendor} (${base}) 不支持思考等级配置。`
      };
    }
  }

  // Fallback check if relay's own /models declared supported_parameters containing reasoning
  if (catalogEntry?.rawSupportedParameters?.some((p) => /reasoning|thinking/i.test(p))) {
    return {
      upstreamVendor: vendor,
      normalizedModel: base,
      supported: true,
      source: "api-metadata",
      options: makeOptions(["low", "medium", "high"]),
      defaultEffort: "default",
      note: `当前接口声明该模型支持思考参数（${vendor}）。`
    };
  }

  return {
    upstreamVendor: vendor,
    normalizedModel: base,
    supported: false,
    source: "unsupported",
    options: makeOptions([]),
    defaultEffort: "default",
    note: `未识别为支持思考等级的型号（${vendor} · ${base}），默认不传递 reasoning_effort。`
  };
}

export function buildReasoningRequestPatch(
  effort: ReasoningEffortLevel | undefined,
  capability: ModelReasoningCapability
): Record<string, unknown> {
  if (!capability.supported || !effort || effort === "default") {
    return {};
  }
  const allowed = capability.options.some((opt) => opt.value === effort);
  if (!allowed) return {};
  return { reasoning_effort: effort };
}

export function isUnsupportedReasoningParamError(message: string): boolean {
  return /reasoning_effort|reasoning\.effort|unrecognized request argument|unsupported parameter.*reasoning|unknown field.*reasoning|invalid.*effort/i.test(
    String(message || "")
  );
}
