import type { ProviderPublicView, StreamSpeedMode } from "../shared/constants.js";
import { createBrandLogo } from "../content/ui/icons.js";
import { mountModelConfigForm } from "../content/ui/model-modal.js";
import { DESIGN_TOKENS_CSS, SIDEBAR_STYLES } from "../content/ui/styles.js";

const styleTag = document.createElement("style");
// Keep DESIGN_TOKENS_CSS (:root + :root.theme-dark) while stripping Shadow DOM :host positioning rules
styleTag.textContent =
  DESIGN_TOKENS_CSS +
  "\n" +
  SIDEBAR_STYLES.slice(DESIGN_TOKENS_CSS.length).replace(/:host[^{]*\{[^}]*\}/g, "");
document.head.appendChild(styleTag);

const emblem = document.getElementById("page-emblem");
if (emblem) emblem.appendChild(createBrandLogo(40));

const root = document.getElementById("options-root");
if (root) {
  const sendBg = <T = Record<string, unknown>>(payload: Record<string, unknown>) =>
    chrome.runtime.sendMessage(payload) as Promise<T>;

  mountModelConfigForm(root, {
    getSettings: async () => {
      const res = await sendBg<{
        settings?: {
          providers?: ProviderPublicView[];
          activeProviderId?: string | null;
          theme?: "light" | "dark";
          streamSpeed?: StreamSpeedMode;
        } | null;
      }>({ type: "GET_SETTINGS" }).catch(() => null);
      const settings = res?.settings;
      if (settings?.theme === "dark") {
        document.documentElement.classList.add("theme-dark");
      } else {
        document.documentElement.classList.remove("theme-dark");
      }
      return {
        providers: Array.isArray(settings?.providers) ? settings.providers : [],
        activeProviderId: typeof settings?.activeProviderId === "string" ? settings.activeProviderId : null,
        streamSpeed: settings?.streamSpeed
      };
    },
    setStreamSpeed: async (mode) => {
      const res = await sendBg<{ ok: boolean; settings?: { streamSpeed?: StreamSpeedMode } }>({
        type: "UPDATE_DISPLAY_PREFS",
        streamSpeed: mode
      });
      return { ok: Boolean(res?.ok), streamSpeed: res?.settings?.streamSpeed };
    },
    upsertProvider: (payload) => sendBg({ type: "UPSERT_PROVIDER", payload }),
    deleteProvider: (providerId) => sendBg({ type: "DELETE_PROVIDER", providerId }),
    setActiveProvider: (providerId) => sendBg({ type: "SET_ACTIVE_PROVIDER", providerId }),
    fetchModels: (params) => sendBg({ type: "FETCH_MODELS", ...params }),
    probeModels: (params) => sendBg({ type: "PROBE_MODELS", ...params }),
    resolveCapability: (params) => sendBg({ type: "RESOLVE_MODEL_CAPABILITY", ...params }),
    exportSanitizedSettings: () => sendBg({ type: "EXPORT_SANITIZED_SETTINGS" }),
    importSanitizedSettings: (config) => sendBg({ type: "IMPORT_SANITIZED_SETTINGS", config })
  });
}
