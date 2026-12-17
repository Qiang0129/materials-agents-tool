/**
 * Runtime loader for external Markdown prompt templates under `prompts/`.
 *
 * - In Chrome MV3 Service Worker: fetches `dist/prompts/<relPath>` via `chrome.runtime.getURL`
 *   so prompts are NEVER embedded into compiled JS bundles and can be edited in `dist/prompts/`
 *   followed by an extension reload without running `npm run build`.
 * - In Vitest / Node tests: a test-only reader can be registered via `setCustomPromptReader`
 *   so tests read the exact same `prompts/*.md` files from disk without bundling `node:fs`.
 */

export type PromptReader = (relativePath: string) => Promise<string>;

export const REQUIRED_PROMPT_FILES = [
  "shared/guardrails.md",
  "match-agent/system.md",
  "match-agent/user.md",
  "workflow-agent/system.md",
  "workflow-agent/user.md",
  "diagnose-agent/system.md",
  "diagnose-agent/user.md",
  "transform-agent/system.md",
  "transform-agent/user.md",
  "template-design-agent/system.md",
  "template-design-agent/user.md",
  "template-design-agent/dataset-system.md",
  "asset-admin-agent/system.md",
  "asset-admin-agent/user.md",
  "react/max-steps-fallback.md"
] as const;

export type KnownPromptPath = (typeof REQUIRED_PROMPT_FILES)[number];

let customReader: PromptReader | null = null;
const promptCache = new Map<string, string>();

export function setCustomPromptReader(reader: PromptReader | null): void {
  customReader = reader;
  promptCache.clear();
}

export function clearPromptCache(): void {
  promptCache.clear();
}

export function renderPromptTemplate(
  template: string,
  variables: Record<string, string | number> = {}
): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (match, key: string) => {
    if (Object.prototype.hasOwnProperty.call(variables, key)) {
      return String(variables[key]);
    }
    return match;
  });
}

async function readRawPromptFile(relativePath: string): Promise<string> {
  const clean = relativePath.replace(/^\/+/, "").replace(/\\/g, "/");
  if (!clean || clean.includes("..")) {
    throw Object.assign(new Error(`INVALID_PROMPT_PATH:${relativePath}`), {
      code: "INVALID_PROMPT_PATH"
    });
  }

  const cached = promptCache.get(clean);
  if (cached !== undefined) return cached;

  let text: string;
  if (customReader) {
    text = await customReader(clean);
  } else if (typeof chrome !== "undefined" && typeof chrome.runtime?.getURL === "function") {
    const url = chrome.runtime.getURL(`prompts/${clean}`);
    const response = await fetch(url, { cache: "no-store" });
    if (!response.ok) {
      throw Object.assign(new Error(`PROMPT_LOAD_FAILED:${clean} (HTTP ${response.status})`), {
        code: "PROMPT_LOAD_FAILED"
      });
    }
    text = await response.text();
  } else {
    throw Object.assign(new Error(`PROMPT_READER_UNAVAILABLE:${clean}`), {
      code: "PROMPT_READER_UNAVAILABLE"
    });
  }

  const normalized = text.replace(/\r\n/g, "\n").trim();
  if (!normalized) {
    throw Object.assign(new Error(`PROMPT_EMPTY:${clean}`), { code: "PROMPT_EMPTY" });
  }
  promptCache.set(clean, normalized);
  return normalized;
}

export async function loadPrompt(
  relativePath: KnownPromptPath | string,
  variables: Record<string, string | number> = {}
): Promise<string> {
  const raw = await readRawPromptFile(relativePath);
  return renderPromptTemplate(raw, variables);
}

/**
 * Loads an agent's system prompt and automatically injects `prompts/shared/guardrails.md`
 * wherever `{{guardrails}}` appears.
 */
export async function loadAgentSystemPrompt(
  relativePath: KnownPromptPath | string,
  extraVariables: Record<string, string | number> = {}
): Promise<string> {
  const [rawSystem, guardrails] = await Promise.all([
    readRawPromptFile(relativePath),
    readRawPromptFile("shared/guardrails.md")
  ]);
  return renderPromptTemplate(rawSystem, {
    guardrails,
    ...extraVariables
  });
}
