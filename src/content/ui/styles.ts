/**
 * Modern 2026 Antigravity / Claude / Linear-inspired Shadow DOM stylesheet.
 * - Full Light + Dark CSS token system (:host + :host(.theme-dark))
 * - Borderless editorial assistant stream, centered Welcome Hero, vertical-rail ReAct timeline
 * - Custom Antigravity-grade bottom composer with floating popover pickers & circular Send/Stop
 * - Unified modern action cards, model settings modal, and sleek launcher capsule
 */

export const DESIGN_TOKENS_CSS = `
:host, :root {
  --font-sans: "Inter", -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei UI", "Segoe UI", sans-serif;
  --font-mono: "JetBrains Mono", "Cascadia Code", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;

  /* Light — crisp warm editorial */
  --bg-canvas: #ffffff;
  --bg-subtle: #f8f9fb;
  --bg-surface: #f4f5f8;
  --bg-elevated: #ffffff;
  --bg-popover: #ffffff;
  --bg-hover: rgba(15, 23, 42, 0.048);
  --bg-active: rgba(15, 23, 42, 0.085);

  --border-hairline: rgba(15, 23, 42, 0.075);
  --border-default: rgba(15, 23, 42, 0.125);
  --border-strong: rgba(15, 23, 42, 0.22);

  --text-primary: #111827;
  --text-secondary: #4b5563;
  --text-muted: #6b7280;
  --text-subtle: #9ca3af;

  --accent: #2563eb;
  --accent-hover: #1d4ed8;
  --accent-soft: rgba(37, 99, 235, 0.085);
  --accent-border: rgba(37, 99, 235, 0.22);
  --accent-glow: rgba(37, 99, 235, 0.14);

  --brand-grad: linear-gradient(135deg, #2563eb 0%, #4f46e5 100%);

  --user-bubble-bg: #f2f4f8;
  --user-bubble-border: rgba(15, 23, 42, 0.06);

  --send-bg: #2563eb;
  --send-fg: #ffffff;
  --send-hover: #1d4ed8;

  --code-bg: rgba(15, 23, 42, 0.055);
  --code-fg: #1f2937;
  --pre-bg: #0f172a;
  --pre-fg: #e2e8f0;

  --ok: #10b981;
  --ok-soft: rgba(16, 185, 129, 0.11);
  --ok-fg: #047857;
  --ok-border: rgba(16, 185, 129, 0.28);

  --warn: #f59e0b;
  --warn-soft: rgba(245, 158, 11, 0.12);
  --warn-fg: #b45309;
  --warn-border: rgba(245, 158, 11, 0.30);

  --err: #ef4444;
  --err-soft: rgba(239, 68, 68, 0.10);
  --err-fg: #b91c1c;
  --err-border: rgba(239, 68, 68, 0.26);

  --shadow-xs: 0 1px 2px rgba(15, 23, 42, 0.04);
  --shadow-composer: 0 2px 6px rgba(15, 23, 42, 0.04), 0 10px 26px -8px rgba(15, 23, 42, 0.08);
  --shadow-popover: 0 4px 12px rgba(15, 23, 42, 0.08), 0 16px 38px -8px rgba(15, 23, 42, 0.14);
  --shadow-shell: 0 20px 54px -12px rgba(15, 23, 42, 0.22), 0 0 0 1px rgba(15, 23, 42, 0.07);
  --shadow-split: -8px 0 28px -12px rgba(15, 23, 42, 0.10);
  --shadow-launcher: 0 8px 24px -4px rgba(15, 23, 42, 0.16), 0 0 0 1px rgba(15, 23, 42, 0.08);
  --backdrop-bg: rgba(15, 23, 42, 0.34);
}

:host(.theme-dark), :root.theme-dark {
  --bg-canvas: #0f1115;
  --bg-subtle: #151821;
  --bg-surface: #1a1e29;
  --bg-elevated: #171a23;
  --bg-popover: #1c202c;
  --bg-hover: rgba(255, 255, 255, 0.065);
  --bg-active: rgba(255, 255, 255, 0.11);

  --border-hairline: rgba(255, 255, 255, 0.075);
  --border-default: rgba(255, 255, 255, 0.13);
  --border-strong: rgba(255, 255, 255, 0.22);

  --text-primary: #f3f4f6;
  --text-secondary: #cbd5e1;
  --text-muted: #94a3b8;
  --text-subtle: #64748b;

  --accent: #60a5fa;
  --accent-hover: #3b82f6;
  --accent-soft: rgba(96, 165, 250, 0.14);
  --accent-border: rgba(96, 165, 250, 0.30);
  --accent-glow: rgba(96, 165, 250, 0.18);

  --brand-grad: linear-gradient(135deg, #3b82f6 0%, #6366f1 100%);

  --user-bubble-bg: #1f2431;
  --user-bubble-border: rgba(255, 255, 255, 0.075);

  --send-bg: #3b82f6;
  --send-fg: #ffffff;
  --send-hover: #60a5fa;

  --code-bg: rgba(255, 255, 255, 0.085);
  --code-fg: #e2e8f0;
  --pre-bg: #090b0f;
  --pre-fg: #e2e8f0;

  --ok: #34d399;
  --ok-soft: rgba(52, 211, 153, 0.14);
  --ok-fg: #6ee7b7;
  --ok-border: rgba(52, 211, 153, 0.28);

  --warn: #fbbf24;
  --warn-soft: rgba(251, 191, 36, 0.14);
  --warn-fg: #fcd34d;
  --warn-border: rgba(251, 191, 36, 0.30);

  --err: #f87171;
  --err-soft: rgba(248, 113, 113, 0.14);
  --err-fg: #fca5a5;
  --err-border: rgba(248, 113, 113, 0.28);

  --shadow-xs: 0 1px 2px rgba(0, 0, 0, 0.24);
  --shadow-composer: 0 4px 16px rgba(0, 0, 0, 0.28), 0 0 0 1px rgba(255, 255, 255, 0.04);
  --shadow-popover: 0 12px 36px rgba(0, 0, 0, 0.48), 0 0 0 1px rgba(255, 255, 255, 0.08);
  --shadow-shell: 0 24px 64px rgba(0, 0, 0, 0.56), 0 0 0 1px rgba(255, 255, 255, 0.08);
  --shadow-split: -10px 0 32px rgba(0, 0, 0, 0.35);
  --shadow-launcher: 0 10px 28px rgba(0, 0, 0, 0.44), 0 0 0 1px rgba(255, 255, 255, 0.12);
  --backdrop-bg: rgba(0, 0, 0, 0.56);
}
`;

export const SIDEBAR_STYLES = `
${DESIGN_TOKENS_CSS}

:host {
  all: initial;
  font-family: var(--font-sans);
  font-feature-settings: "cv02", "cv03", "cv04", "cv11";
  -webkit-font-smoothing: antialiased;
  -moz-osx-font-smoothing: grayscale;
  color: var(--text-primary);
  box-sizing: border-box;
  position: fixed;
  z-index: 2147483000;
}
:host *, :host *::before, :host *::after { box-sizing: border-box; }

.svg-ico {
  display: inline-block;
  flex-shrink: 0;
  vertical-align: middle;
}

@keyframes popIn {
  from { opacity: 0; transform: translateY(5px) scale(0.985); }
  to { opacity: 1; transform: translateY(0) scale(1); }
}
@keyframes msgIn {
  from { opacity: 0; transform: translateY(4px); }
  to { opacity: 1; transform: translateY(0); }
}
@keyframes pulseDot {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.45; transform: scale(0.82); }
}
@keyframes caretBlink {
  0%, 100% { opacity: 0.95; }
  50% { opacity: 0.18; }
}
@keyframes shimmerSlide {
  0% { transform: translateX(-100%); }
  100% { transform: translateX(260%); }
}

/* ---------- Host Positioning Modes ---------- */
:host(.mode-split) {
  top: 0;
  right: 0;
  bottom: 0;
  width: var(--split-width, 440px);
}
:host(.mode-floating) {
  right: var(--float-right, 20px);
  bottom: var(--float-bottom, 22px);
  width: var(--float-width, 436px);
  height: var(--float-height, min(84vh, 720px));
}
:host(.is-collapsed) {
  width: auto !important;
  height: auto !important;
  top: auto !important;
  right: 18px !important;
  bottom: 24px !important;
}

/* ---------- Sleek Floating Launcher Capsule ---------- */
.launcher {
  display: none;
  align-items: center;
  gap: 9px;
  height: 44px;
  padding: 0 15px 0 8px;
  border: 1px solid var(--border-default);
  border-radius: 999px;
  background: var(--bg-canvas);
  color: var(--text-primary);
  cursor: pointer;
  box-shadow: var(--shadow-launcher);
  font-family: var(--font-sans);
  font-size: 13px;
  font-weight: 600;
  letter-spacing: -0.01em;
  transition: transform .18s cubic-bezier(.22,1,.36,1), box-shadow .18s ease, border-color .18s ease;
}
.launcher:hover {
  transform: translateY(-2px);
  border-color: var(--accent-border);
}
:host(.is-collapsed) .launcher { display: inline-flex; }
:host(.is-collapsed) .shell, :host(.is-collapsed) .split-resizer { display: none; }

.launcher-emblem {
  width: 28px;
  height: 28px;
  display: grid;
  place-items: center;
  flex-shrink: 0;
  filter: drop-shadow(0 2px 6px rgba(37, 99, 235, 0.25));
}
.launcher-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--ok);
  transition: background-color .18s ease, box-shadow .18s ease, transform .18s ease;
}
.launcher.has-notice {
  border-color: rgba(245, 158, 11, 0.55);
}
.launcher.has-notice .launcher-dot {
  width: 8px;
  height: 8px;
  background: #f59e0b;
  box-shadow: 0 0 0 3px rgba(245, 158, 11, 0.24);
  animation: pulseDot 1.6s ease-in-out infinite;
}

/* ---------- Split Resizer ---------- */
.split-resizer {
  display: none;
  position: absolute;
  left: -4px;
  top: 0;
  bottom: 0;
  width: 8px;
  cursor: col-resize;
  z-index: 20;
}
:host(.mode-split) .split-resizer { display: block; }
.split-resizer::after {
  content: "";
  position: absolute;
  left: 3px;
  top: 0;
  bottom: 0;
  width: 2px;
  background: transparent;
  transition: background .15s ease;
}
.split-resizer:hover::after { background: var(--accent); }

/* ---------- Shell Container ---------- */
.shell {
  position: relative;
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  background: var(--bg-canvas);
  color: var(--text-primary);
  overflow: hidden;
  transition: background-color .18s ease, color .18s ease;
}
.shell:focus { outline: none; }
:host(.mode-split) .shell {
  border-left: 1px solid var(--border-hairline);
  box-shadow: var(--shadow-split);
}
:host(.mode-floating) .shell {
  border-radius: 18px;
  border: 1px solid var(--border-default);
  box-shadow: var(--shadow-shell);
}

/* ---------- Minimalist Header ---------- */
.header {
  flex-shrink: 0;
  height: 54px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 0 12px 0 14px;
  background: var(--bg-canvas);
  border-bottom: 1px solid var(--border-hairline);
  user-select: none;
}
:host(.mode-floating) .header { cursor: move; }

.brand {
  display: flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
}
.brand-logo {
  width: 30px;
  height: 30px;
  display: grid;
  place-items: center;
  flex-shrink: 0;
  filter: drop-shadow(0 2px 6px rgba(37, 99, 235, 0.22));
}
.brand-meta { min-width: 0; }
.brand-title {
  margin: 0;
  font-size: 13.5px;
  font-weight: 650;
  letter-spacing: -0.015em;
  color: var(--text-primary);
  line-height: 1.25;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.brand-sub {
  margin-top: 1px;
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--text-subtle);
  flex-shrink: 0;
}
.dot.ok { background: var(--ok); }
.dot.warn { background: var(--warn); }

.header-actions {
  display: flex;
  align-items: center;
  gap: 2px;
  flex-shrink: 0;
}

.icon-btn {
  width: 28px;
  height: 28px;
  padding: 0;
  border: none;
  border-radius: 7px;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: background-color .14s ease, color .14s ease;
}
.icon-btn:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}
.icon-btn:active {
  background: var(--bg-active);
}
.icon-btn.is-active {
  background: var(--accent-soft);
  color: var(--accent);
}

/* ---------- Antigravity-Style History Sessions Popover Drawer ---------- */
.history-panel {
  position: absolute;
  top: 58px;
  left: 10px;
  right: 10px;
  max-height: min(74%, 500px);
  border-radius: 14px;
  border: 1px solid var(--border-default);
  background: var(--bg-popover);
  box-shadow: var(--shadow-popover);
  z-index: 36;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  animation: popIn .13s cubic-bezier(.16,1,.3,1);
}
.history-panel[hidden] { display: none !important; }

.history-head {
  padding: 10px 10px 8px;
  border-bottom: 1px solid var(--border-hairline);
  display: flex;
  align-items: center;
  gap: 7px;
}
.history-search-wrap {
  position: relative;
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
}
.history-search-ico {
  position: absolute;
  left: 9px;
  color: var(--text-subtle);
  pointer-events: none;
}
.history-search {
  width: 100%;
  height: 31px;
  padding: 0 10px 0 29px;
  border: 1px solid var(--border-hairline);
  border-radius: 9px;
  background: var(--bg-subtle);
  color: var(--text-primary);
  font-family: inherit;
  font-size: 12px;
  outline: none;
  transition: border-color .14s ease, background-color .14s ease;
}
.history-search::placeholder { color: var(--text-subtle); }
.history-search:focus {
  border-color: var(--accent-border);
  background: var(--bg-canvas);
}
.history-new-btn {
  height: 31px;
  padding: 0 10px;
  border: none;
  border-radius: 9px;
  background: var(--send-bg);
  color: var(--send-fg);
  font-family: inherit;
  font-size: 12px;
  font-weight: 550;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
  transition: background-color .14s ease;
}
.history-new-btn:hover { background: var(--send-hover); }

.history-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 6px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.history-list::-webkit-scrollbar { width: 4px; }
.history-list::-webkit-scrollbar-thumb {
  background: var(--border-default);
  border-radius: 999px;
}

.history-group-label {
  padding: 7px 9px 3px;
  font-size: 10.5px;
  font-weight: 600;
  color: var(--text-subtle);
  letter-spacing: 0.02em;
}
.history-group-label:first-child { padding-top: 3px; }

.session-row {
  width: 100%;
  padding: 7px 9px;
  border-radius: 9px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-primary);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  transition: background-color .12s ease, border-color .12s ease;
}
.session-row:hover { background: var(--bg-hover); }
.session-row.active {
  background: var(--accent-soft);
  border-color: var(--accent-border);
}

.session-main {
  min-width: 0;
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.session-title-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.session-title {
  font-size: 12.5px;
  font-weight: 550;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.session-row.active .session-title {
  color: var(--accent);
  font-weight: 600;
}
.session-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  color: var(--text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.session-file-tag {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 0 5px;
  border-radius: 5px;
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 10px;
  max-width: 130px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex-shrink: 0;
}

.session-actions {
  display: flex;
  align-items: center;
  gap: 2px;
  flex-shrink: 0;
  opacity: 0;
  transition: opacity .12s ease;
}
.session-row:hover .session-actions,
.session-row:focus-within .session-actions {
  opacity: 1;
}
.session-act-btn {
  width: 24px;
  height: 24px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  display: grid;
  place-items: center;
  transition: background-color .12s ease, color .12s ease;
}
.session-act-btn:hover {
  background: var(--bg-active);
  color: var(--text-primary);
}
.session-act-btn.danger:hover {
  background: var(--err-soft);
  color: var(--err-fg);
}

.session-rename-input {
  width: 100%;
  height: 25px;
  padding: 0 7px;
  border: 1px solid var(--accent);
  border-radius: 6px;
  background: var(--bg-canvas);
  color: var(--text-primary);
  font-family: inherit;
  font-size: 12.5px;
  outline: none;
  box-shadow: 0 0 0 2px var(--accent-soft);
}

.history-empty {
  padding: 28px 16px;
  text-align: center;
  font-size: 12px;
  color: var(--text-muted);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
}
.history-foot {
  padding: 6px 11px;
  border-top: 1px solid var(--border-hairline);
  background: var(--bg-subtle);
  font-size: 11px;
  color: var(--text-subtle);
  display: flex;
  align-items: center;
  justify-content: space-between;
}

/* ---------- Full-Panel Drag Overlay ---------- */
.drop-overlay {
  position: absolute;
  inset: 10px;
  z-index: 35;
  border-radius: 14px;
  background: color-mix(in srgb, var(--bg-canvas) 88%, transparent);
  backdrop-filter: blur(8px);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
  pointer-events: none;
  animation: popIn .14s ease;
}
.drop-overlay[hidden] { display: none !important; }
.drop-overlay-box {
  width: 100%;
  max-width: 310px;
  padding: 28px 22px;
  border: 1.5px dashed var(--accent);
  border-radius: 16px;
  background: var(--bg-elevated);
  box-shadow: var(--shadow-popover);
  text-align: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
}
.drop-overlay-ico {
  width: 42px;
  height: 42px;
  border-radius: 12px;
  background: var(--accent-soft);
  color: var(--accent);
  display: grid;
  place-items: center;
}
.drop-overlay-title { font-size: 14px; font-weight: 650; color: var(--text-primary); }
.drop-overlay-sub { font-size: 12px; color: var(--text-muted); line-height: 1.5; }

/* ---------- Shared Pill Badges ---------- */
.pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 11px;
  font-weight: 500;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pill.blue { background: var(--accent-soft); color: var(--accent); }
.pill.green { background: var(--ok-soft); color: var(--ok-fg); }
.pill.amber { background: var(--warn-soft); color: var(--warn-fg); }
.pill.red { background: var(--err-soft); color: var(--err-fg); }

/* ---------- Scrollable Chat Feed ---------- */
.messages {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 16px 16px 10px;
  display: flex;
  flex-direction: column;
  gap: 18px;
  background: var(--bg-canvas);
}
.messages::-webkit-scrollbar { width: 5px; }
.messages::-webkit-scrollbar-track { background: transparent; }
.messages::-webkit-scrollbar-thumb {
  background: transparent;
  border-radius: 999px;
}
.messages:hover::-webkit-scrollbar-thumb {
  background: var(--border-default);
}

/* ---------- Centered Welcome Hero (Empty State) ---------- */
.welcome-hero {
  margin: auto 0;
  padding: 24px 6px 20px;
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  animation: msgIn .22s ease;
}
.welcome-hero[hidden] { display: none !important; }
.welcome-emblem {
  width: 52px;
  height: 52px;
  display: grid;
  place-items: center;
  filter: drop-shadow(0 10px 20px rgba(37, 99, 235, 0.30));
  margin-bottom: 14px;
}
.welcome-title {
  margin: 0;
  font-size: 19px;
  font-weight: 650;
  letter-spacing: -0.025em;
  color: var(--text-primary);
}
.welcome-sub {
  margin: 6px 0 22px;
  max-width: 320px;
  font-size: 12.5px;
  line-height: 1.6;
  color: var(--text-muted);
}
.quick-cards {
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 8px;
  text-align: left;
}
.quick-card {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 11px;
  padding: 11px 12px;
  border-radius: 12px;
  border: 1px solid var(--border-hairline);
  background: var(--bg-subtle);
  color: var(--text-primary);
  cursor: pointer;
  font-family: inherit;
  text-align: left;
  transition: background-color .15s ease, border-color .15s ease, transform .15s ease, box-shadow .15s ease;
}
.quick-card:hover {
  background: var(--bg-elevated);
  border-color: var(--border-default);
  box-shadow: var(--shadow-xs);
  transform: translateY(-1px);
}
.quick-card-ico {
  width: 32px;
  height: 32px;
  border-radius: 9px;
  background: var(--bg-canvas);
  border: 1px solid var(--border-hairline);
  color: var(--accent);
  display: grid;
  place-items: center;
  flex-shrink: 0;
}
.quick-card-body {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1;
}
.quick-card-title {
  display: block;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  line-height: 1.35;
}
.quick-card-desc {
  display: block;
  font-size: 11.5px;
  color: var(--text-muted);
  line-height: 1.4;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.quick-card-arrow {
  color: var(--text-subtle);
  flex-shrink: 0;
  transition: transform .15s ease, color .15s ease;
}
.quick-card:hover .quick-card-arrow {
  color: var(--accent);
  transform: translateX(2px);
}

/* ---------- Editorial Borderless Messages ---------- */
.msg {
  display: flex;
  flex-direction: column;
  gap: 6px;
  animation: msgIn .16s ease;
}
.msg.user {
  align-self: flex-end;
  align-items: flex-end;
  max-width: 86%;
}
.msg.assistant {
  align-self: stretch;
  align-items: stretch;
  width: 100%;
}

.msg-head {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  font-weight: 500;
  color: var(--text-muted);
}
.msg.user .msg-head { display: none; }

.msg-avatar {
  width: 20px;
  height: 20px;
  display: grid;
  place-items: center;
  flex-shrink: 0;
}
.agent-tag {
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 10.5px;
  font-weight: 500;
}

/* User soft pill bubble */
.msg.user .bubble {
  padding: 9px 13px;
  border-radius: 16px 16px 4px 16px;
  background: var(--user-bubble-bg);
  border: 1px solid var(--user-bubble-border);
  color: var(--text-primary);
  font-size: 13.5px;
  line-height: 1.6;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  user-select: text;
}

/* Assistant clean borderless editorial stream */
.msg.assistant .bubble {
  padding: 1px 2px;
  background: transparent;
  color: var(--text-primary);
  font-size: 13.5px;
  line-height: 1.7;
  overflow-wrap: anywhere;
  user-select: text;
}
.msg.assistant .bubble.is-streaming > *:last-child::after {
  content: "";
  display: inline-block;
  width: 2px;
  height: 14px;
  margin-left: 3px;
  vertical-align: -2px;
  border-radius: 2px;
  background: var(--accent);
  animation: caretBlink 1.1s ease-in-out infinite;
  will-change: opacity;
}

.live-thinking-text {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  color: var(--text-muted);
  font-size: 12.5px;
}
.pulse-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--accent);
  animation: pulseDot 1.3s ease-in-out infinite;
}

/* ---------- Modern Markdown Typography ---------- */
.md-body > *:first-child { margin-top: 0; }
.md-body > *:last-child { margin-bottom: 0; }
.md-body p { margin: 0 0 8px; }
.md-body h1, .md-body h2, .md-body h3, .md-body h4, .md-body h5, .md-body h6 {
  margin: 13px 0 6px;
  font-size: 13.5px;
  font-weight: 650;
  letter-spacing: -0.01em;
  color: var(--text-primary);
}
.md-body ul, .md-body ol { margin: 5px 0 9px; padding-left: 19px; }
.md-body li { margin: 3.5px 0; }
.md-body li::marker { color: var(--text-subtle); }
.md-body strong { font-weight: 650; color: var(--text-primary); }
.md-body a {
  color: var(--accent);
  text-decoration: none;
  border-bottom: 1px solid var(--accent-border);
}
.md-body a:hover { border-bottom-color: var(--accent); }
.md-body hr {
  border: none;
  border-top: 1px solid var(--border-hairline);
  margin: 11px 0;
}
.md-body code {
  padding: 1.5px 5.5px;
  border-radius: 5px;
  background: var(--code-bg);
  border: 1px solid var(--border-hairline);
  color: var(--code-fg);
  font-family: var(--font-mono);
  font-size: 11.8px;
}
.md-body pre {
  margin: 8px 0;
  padding: 11px 12px;
  border-radius: 10px;
  background: var(--pre-bg);
  color: var(--pre-fg);
  overflow-x: auto;
  font-family: var(--font-mono);
  font-size: 11.8px;
  line-height: 1.55;
}
.md-body pre code {
  padding: 0;
  border: none;
  background: transparent;
  color: inherit;
  font-size: inherit;
}
.md-body blockquote {
  margin: 8px 0;
  padding: 4px 11px;
  border-left: 2.5px solid var(--accent-border);
  color: var(--text-secondary);
}
.md-table-wrap {
  margin: 8px 0;
  overflow-x: auto;
  border: 1px solid var(--border-hairline);
  border-radius: 10px;
}
.md-table-wrap table { width: 100%; border-collapse: collapse; font-size: 12px; }
.md-table-wrap th, .md-table-wrap td {
  border-bottom: 1px solid var(--border-hairline);
  padding: 6px 9px;
  text-align: left;
}
.md-table-wrap th { background: var(--bg-subtle); font-weight: 600; color: var(--text-secondary); }
.md-table-wrap tr:last-child td { border-bottom: none; }

/* ---------- Sleek Vertical-Rail ReAct Timeline ---------- */
.trace-box {
  width: 100%;
  border-radius: 10px;
  border: 1px solid var(--border-hairline);
  background: var(--bg-subtle);
  overflow: hidden;
}
.trace-box > summary {
  list-style: none;
  cursor: pointer;
  padding: 6px 10px;
  font-size: 11.5px;
  font-weight: 500;
  color: var(--text-muted);
  display: flex;
  align-items: center;
  gap: 6px;
  user-select: none;
  transition: color .14s ease, background-color .14s ease;
}
.trace-box > summary::-webkit-details-marker { display: none; }
.trace-box > summary:hover { color: var(--text-primary); background: var(--bg-hover); }
.trace-chevron {
  transition: transform .16s ease;
  color: var(--text-subtle);
}
.trace-box[open] > summary .trace-chevron { transform: rotate(90deg); }
.thinking-block {
  max-height: 220px;
  overflow-y: auto;
  padding: 8px 12px 9px 12px;
  border-top: 1px solid var(--border-hairline);
}
.thinking-block[hidden] { display: none !important; }
.thinking-block::-webkit-scrollbar,
.trace-list-scroll::-webkit-scrollbar { width: 4px; }
.thinking-block::-webkit-scrollbar-thumb,
.trace-list-scroll::-webkit-scrollbar-thumb {
  background: var(--border-default);
  border-radius: 999px;
}
.thinking-text {
  padding-left: 9px;
  border-left: 2px solid var(--accent-border);
  font-size: 12px;
  line-height: 1.6;
  color: var(--text-muted);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.trace-sub {
  border-top: 1px solid var(--border-hairline);
}
.trace-sub[hidden] { display: none !important; }
.trace-sub-summary {
  list-style: none;
  cursor: pointer;
  padding: 5px 10px 5px 12px;
  font-size: 11px;
  color: var(--text-muted);
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  user-select: none;
  transition: color .14s ease, background-color .14s ease;
}
.trace-sub-summary::-webkit-details-marker { display: none; }
.trace-sub-summary:hover {
  color: var(--text-primary);
  background: var(--bg-hover);
}
.trace-sub-chevron {
  flex-shrink: 0;
  color: var(--text-subtle);
  transition: transform .16s ease;
}
.trace-sub[open] > summary .trace-sub-chevron { transform: rotate(90deg); }
.trace-sub-label {
  flex-shrink: 0;
  font-weight: 500;
  color: var(--text-secondary);
}
.trace-sub-sep {
  flex-shrink: 0;
  color: var(--border-strong, var(--border-default));
  font-size: 10px;
}
.trace-sub-sep[hidden],
.trace-sub-preview[hidden] { display: none !important; }
.trace-sub-preview {
  min-width: 0;
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: var(--font-mono);
  font-size: 10.5px;
  color: var(--text-subtle);
}
.trace-list-scroll {
  max-height: 180px;
  overflow-y: auto;
  border-top: 1px solid var(--border-hairline);
}
.trace-list {
  margin: 0;
  padding: 6px 12px 10px 22px;
  list-style: none;
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.trace-list::before {
  content: "";
  position: absolute;
  left: 13px;
  top: 8px;
  bottom: 12px;
  width: 1px;
  background: var(--border-default);
}
.trace-list li {
  position: relative;
  font-size: 11px;
  font-family: var(--font-mono);
  color: var(--text-muted);
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.trace-list li::before {
  content: "";
  position: absolute;
  left: -11.5px;
  top: 6px;
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--bg-canvas);
  border: 1.5px solid var(--accent);
}

/* ---------- Modern Interactive Action Cards ---------- */
.card {
  width: 100%;
  margin-top: 4px;
  border-radius: 13px;
  border: 1px solid var(--border-default);
  background: var(--bg-elevated);
  padding: 13px 14px;
  box-shadow: var(--shadow-xs);
}
.card-title {
  margin: 0 0 10px;
  font-size: 13px;
  font-weight: 650;
  letter-spacing: -0.01em;
  color: var(--text-primary);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.card-title-left {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.card-title-ico { color: var(--accent); }

.kv-grid {
  display: grid;
  grid-template-columns: 82px minmax(0, 1fr);
  gap: 5px 10px;
  font-size: 12px;
}
.kv-k { color: var(--text-muted); }
.kv-v {
  color: var(--text-primary);
  font-weight: 500;
  overflow-wrap: anywhere;
}

.issue-list {
  margin: 10px 0 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.issue-item {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  padding: 7px 9px;
  border-radius: 9px;
  font-size: 12px;
  line-height: 1.5;
}
.issue-item .svg-ico { margin-top: 2px; }
.issue-item.blocking {
  background: var(--err-soft);
  color: var(--err-fg);
  border: 1px solid var(--err-border);
}
.issue-item.warning {
  background: var(--warn-soft);
  color: var(--warn-fg);
  border: 1px solid var(--warn-border);
}
.issue-item.info {
  background: var(--ok-soft);
  color: var(--ok-fg);
  border: 1px solid var(--ok-border);
}

.cand-list { display: flex; flex-direction: column; gap: 8px; }
.cand-item {
  border: 1px solid var(--border-hairline);
  border-radius: 11px;
  padding: 11px 12px;
  background: var(--bg-subtle);
  transition: border-color .15s ease, background-color .15s ease;
}
.cand-item:hover {
  border-color: var(--accent-border);
  background: var(--bg-canvas);
}
.cand-item.readonly { opacity: 0.85; }
.cand-item.weak {
  border-color: var(--warn-border);
  background: var(--bg-subtle);
}
.cand-item.weak:hover {
  border-color: var(--warn-fg);
  background: var(--bg-canvas);
}
.cand-item.low-score {
  border-style: dashed;
  border-color: var(--border-default);
  opacity: 0.92;
}
.cand-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.cand-name { font-weight: 650; font-size: 13px; color: var(--text-primary); }
.cand-meta { margin-top: 4px; font-size: 11.5px; color: var(--text-muted); line-height: 1.5; }
.cand-reason { margin-top: 5px; font-size: 11.5px; color: var(--text-secondary); line-height: 1.5; }
.cand-field-hint {
  margin-top: 5px;
  padding: 5px 8px;
  border-radius: 6px;
  background: var(--bg-surface);
  border: 1px solid var(--border-hairline);
  font-size: 11px;
  color: var(--text-muted);
  line-height: 1.45;
  word-break: break-word;
}
.cand-unmatched-banner {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 9px 11px;
  border-radius: 9px;
  border: 1px solid var(--warn-border);
  background: var(--warn-soft);
  color: var(--warn-fg);
  font-size: 11.8px;
  line-height: 1.55;
}
.cand-banner-ico {
  flex-shrink: 0;
  margin-top: 2px;
}
.cand-banner-text {
  flex: 1 1 auto;
  min-width: 0;
}
.cand-fallback-details {
  margin-top: 2px;
}
.cand-fallback-note {
  font-size: 11px;
  color: var(--text-muted);
  line-height: 1.45;
}
.cand-sample-row {
  margin-top: 7px;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.cand-sample-label {
  font-size: 11.2px;
  color: var(--text-muted);
  font-weight: 550;
}
.seg-group.compact {
  margin-top: 0;
  padding: 2px;
  border-radius: 7px;
}
.seg-group.compact .seg-btn {
  padding: 3px 9px;
  font-size: 11.2px;
}
.cand-prod-tip {
  margin-top: 5px;
  font-size: 11px;
  color: var(--warn-fg);
  line-height: 1.45;
}
.live-early-cards {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 8px;
}

/* Segmented Toggle */
.seg-group {
  display: inline-flex;
  padding: 3px;
  border-radius: 9px;
  background: var(--bg-surface);
  border: 1px solid var(--border-hairline);
  margin-top: 6px;
}
.seg-btn {
  border: none;
  background: transparent;
  padding: 5px 12px;
  border-radius: 6px;
  font-family: inherit;
  font-size: 12px;
  font-weight: 550;
  color: var(--text-muted);
  cursor: pointer;
  transition: background-color .14s ease, color .14s ease, box-shadow .14s ease;
}
.seg-btn.active {
  background: var(--bg-canvas);
  color: var(--text-primary);
  box-shadow: var(--shadow-xs);
}

/* Unified Buttons */
.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 32px;
  padding: 6px 12px;
  border-radius: 8px;
  border: 1px solid var(--border-default);
  background: var(--bg-canvas);
  color: var(--text-primary);
  font-family: inherit;
  font-size: 12px;
  font-weight: 550;
  cursor: pointer;
  transition: background-color .14s ease, border-color .14s ease, opacity .14s ease;
}
.btn:hover:not(:disabled) {
  background: var(--bg-hover);
  border-color: var(--border-strong);
}
.btn.primary {
  background: var(--send-bg);
  border-color: var(--send-bg);
  color: var(--send-fg);
}
.btn.primary:hover:not(:disabled) {
  background: var(--send-hover);
  border-color: var(--send-hover);
}
.btn.danger {
  color: var(--err-fg);
  border-color: var(--err-border);
  background: transparent;
}
.btn.danger:hover:not(:disabled) { background: var(--err-soft); }
.btn:disabled { opacity: 0.45; cursor: not-allowed; }

.card-actions {
  margin-top: 11px;
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
}
.ack-label {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  margin-top: 9px;
  font-size: 11.5px;
  color: var(--warn-fg);
  cursor: pointer;
}

/* ---------- Phase 2: Visual Upload Progress Card & Diagnostics ---------- */
.upload-file-line {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  color: var(--text-secondary);
  margin-bottom: 10px;
}
.upload-file-name {
  font-weight: 600;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.upload-file-target {
  font-size: 11px;
  color: var(--text-muted);
  margin-top: -6px;
  margin-bottom: 10px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.phase-stepper {
  display: grid;
  grid-template-columns: repeat(5, 1fr);
  gap: 4px;
  margin-bottom: 10px;
}
.step-node {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  font-size: 10px;
  color: var(--text-subtle);
  text-align: center;
}
.step-bar {
  width: 100%;
  height: 3px;
  border-radius: 999px;
  background: var(--bg-surface);
  transition: background-color .22s ease;
}
.step-node.done { color: var(--ok-fg); font-weight: 550; }
.step-node.done .step-bar { background: var(--ok); }
.step-node.active { color: var(--accent); font-weight: 600; }
.step-node.active .step-bar { background: var(--accent); }
.step-node.paused { color: var(--warn-fg); font-weight: 600; }
.step-node.paused .step-bar { background: var(--warn); }
.step-node.err { color: var(--err-fg); font-weight: 600; }
.step-node.err .step-bar { background: var(--err); }

.progress-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 5px;
  font-variant-numeric: tabular-nums;
}
.progress-pct {
  font-size: 18px;
  font-weight: 700;
  letter-spacing: -0.02em;
  color: var(--text-primary);
}
.progress-sub {
  font-size: 11.5px;
  color: var(--text-muted);
}

.progress-track {
  position: relative;
  width: 100%;
  height: 8px;
  border-radius: 999px;
  background: var(--bg-surface);
  overflow: hidden;
  border: 1px solid var(--border-hairline);
}
.progress-fill {
  height: 100%;
  border-radius: 999px;
  background: var(--brand-grad);
  transition: width .24s cubic-bezier(.22,1,.36,1), background .2s ease;
}
.progress-fill.ok { background: var(--ok); }
.progress-fill.warn { background: var(--warn); }
.progress-fill.err { background: var(--err); }
.progress-fill.indeterminate {
  position: relative;
  overflow: hidden;
}
.progress-fill.indeterminate::after {
  content: "";
  position: absolute;
  inset: 0;
  width: 42%;
  background: linear-gradient(90deg, transparent, rgba(255,255,255,0.45), transparent);
  animation: shimmerSlide 1.3s ease-in-out infinite;
}

.upload-live-row {
  margin-top: 7px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11px;
  line-height: 1.4;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
}
.upload-live-left {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  flex: 1 1 auto;
}
.upload-live-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  flex-shrink: 0;
  background: var(--accent);
  animation: livePulse 1.6s ease-in-out infinite;
}
.upload-live-dot.warn {
  background: var(--warn-fg);
}
@keyframes livePulse {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.42; transform: scale(0.84); }
}
.upload-live-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-secondary);
}
.upload-live-meta {
  flex-shrink: 0;
  white-space: nowrap;
  font-size: 10.5px;
  color: var(--text-subtle);
}
.upload-live-elapsed {
  font-family: var(--font-mono);
  color: var(--text-muted);
}

.upload-metrics {
  margin-top: 9px;
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 6px;
  font-variant-numeric: tabular-nums;
}
.metric-box {
  padding: 6px 8px;
  border-radius: 8px;
  background: var(--bg-subtle);
  border: 1px solid var(--border-hairline);
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.metric-k {
  font-size: 10px;
  color: var(--text-subtle);
}
.metric-v {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.upload-fileid-row {
  margin-top: 7px;
  font-family: var(--font-mono);
  font-size: 10.5px;
  color: var(--text-muted);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.upload-diag-box {
  margin-top: 8px;
  border: 1px solid var(--border-hairline);
  border-radius: 8px;
  background: var(--bg-subtle);
  overflow: hidden;
}
.upload-diag-summary {
  list-style: none;
  cursor: pointer;
  padding: 6px 9px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11px;
  color: var(--text-muted);
  user-select: none;
  transition: background-color .12s ease, color .12s ease;
}
.upload-diag-summary::-webkit-details-marker { display: none; }
.upload-diag-summary:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}
.upload-diag-summary-left {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-weight: 550;
}
.upload-diag-chev {
  transition: transform .15s ease;
  color: var(--text-subtle);
}
.upload-diag-box[open] .upload-diag-chev {
  transform: rotate(90deg);
}
.upload-diag-summary-meta {
  font-family: var(--font-mono);
  font-size: 10px;
  color: var(--text-subtle);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.upload-diag-body {
  padding: 7px 9px 8px;
  border-top: 1px solid var(--border-hairline);
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.upload-diag-kv {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 5px 8px;
  font-variant-numeric: tabular-nums;
}
.upload-diag-cell {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}
.upload-diag-k {
  font-size: 10px;
  color: var(--text-subtle);
}
.upload-diag-v {
  font-family: var(--font-mono);
  font-size: 10.8px;
  font-weight: 550;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.upload-diag-note {
  font-size: 10.5px;
  line-height: 1.45;
  color: var(--text-muted);
}
.upload-diag-table-wrap {
  max-height: 132px;
  overflow-y: auto;
  border: 1px solid var(--border-hairline);
  border-radius: 6px;
  background: var(--bg-canvas);
}
.upload-diag-table {
  width: 100%;
  border-collapse: collapse;
  font-family: var(--font-mono);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
}
.upload-diag-table th,
.upload-diag-table td {
  padding: 3.5px 6px;
  text-align: left;
  border-bottom: 1px solid var(--border-hairline);
  white-space: nowrap;
}
.upload-diag-table th {
  position: sticky;
  top: 0;
  background: var(--bg-subtle);
  color: var(--text-subtle);
  font-weight: 600;
}
.upload-diag-table tr:last-child td { border-bottom: none; }
.upload-diag-table .diag-st.ok { color: var(--ok-fg); }
.upload-diag-table .diag-st.retry { color: var(--warn-fg); }
.upload-diag-table .diag-st.failed { color: var(--err-fg); }
.btn-link-inline {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-height: 32px;
  padding: 6px 12px;
  border-radius: 8px;
  border: 1px solid var(--border-default);
  background: var(--bg-canvas);
  color: var(--text-primary);
  font-size: 12px;
  font-weight: 550;
  text-decoration: none;
  transition: background-color .14s ease, border-color .14s ease;
}
.btn-link-inline:hover {
  background: var(--bg-hover);
  border-color: var(--accent-border);
  color: var(--accent);
}

.diag-errors {
  margin-top: 8px;
  display: flex;
  flex-direction: column;
  gap: 5px;
  max-height: 180px;
  overflow-y: auto;
}
.diag-err-row {
  padding: 6px 9px;
  border-radius: 8px;
  border: 1px solid var(--err-border);
  background: var(--err-soft);
  color: var(--err-fg);
  font-size: 11.5px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.diag-err-loc {
  font-family: var(--font-mono);
  font-weight: 650;
  margin-right: 6px;
}
.diag-log-details {
  margin-top: 9px;
  border: 1px solid var(--border-hairline);
  border-radius: 9px;
  background: var(--bg-subtle);
  overflow: hidden;
}
.diag-log-details > summary {
  cursor: pointer;
  padding: 6px 10px;
  font-size: 11.5px;
  font-weight: 550;
  color: var(--text-secondary);
}
.diag-log-pre {
  margin: 0;
  padding: 9px 10px;
  max-height: 190px;
  overflow: auto;
  border-top: 1px solid var(--border-hairline);
  background: var(--pre-bg);
  color: var(--pre-fg);
  font-family: var(--font-mono);
  font-size: 11px;
  line-height: 1.5;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

/* ---------- Antigravity-Grade Unified Bottom Composer ---------- */
.composer {
  position: relative;
  flex-shrink: 0;
  padding: 6px 14px 14px;
  background: var(--bg-canvas);
}
.composer-card {
  border: 1px solid var(--border-default);
  border-radius: 16px;
  background: var(--bg-elevated);
  box-shadow: var(--shadow-composer);
  padding: 9px 10px 8px 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  transition: border-color .16s ease, box-shadow .16s ease;
}
.composer-card:focus-within {
  border-color: var(--border-strong);
  box-shadow: var(--shadow-composer), 0 0 0 3px var(--accent-soft);
}

.attachment-strip {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding-bottom: 2px;
}
.attachment-strip[hidden] { display: none !important; }
.attachment-chip {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  max-width: 100%;
  padding: 5px 7px 5px 9px;
  border-radius: 10px;
  border: 1px solid var(--border-hairline);
  background: var(--bg-subtle);
  color: var(--text-primary);
  font-size: 12px;
}
.attachment-chip .svg-ico { color: var(--accent); }
.attachment-chip.warn {
  border-color: var(--warn-border);
  background: var(--warn-soft);
}
.attachment-chip.warn .svg-ico { color: var(--warn-fg); }
.attachment-chip.err {
  border-color: var(--err-border);
  background: var(--err-soft);
}
.attachment-chip.err .svg-ico { color: var(--err-fg); }
.attachment-name {
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 175px;
}
.attachment-meta {
  font-size: 11px;
  color: var(--text-muted);
  white-space: nowrap;
}
.attachment-remove {
  width: 18px;
  height: 18px;
  border: none;
  border-radius: 50%;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  display: grid;
  place-items: center;
  flex-shrink: 0;
  transition: background-color .14s ease, color .14s ease;
}
.attachment-remove:hover {
  background: var(--bg-active);
  color: var(--text-primary);
}

.composer-input {
  width: 100%;
  min-height: 32px;
  max-height: 140px;
  resize: none;
  border: none;
  padding: 3px 2px;
  font-family: inherit;
  font-size: 13.5px;
  line-height: 1.55;
  color: var(--text-primary);
  background: transparent;
  outline: none;
}
.composer-input::placeholder { color: var(--text-subtle); }

.composer-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding-top: 2px;
}
.composer-tools-left {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  flex: 1;
}
.composer-tools-right {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.attach-btn {
  width: 28px;
  height: 28px;
  border-radius: 8px;
  border: none;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  display: grid;
  place-items: center;
  flex-shrink: 0;
  transition: background-color .14s ease, color .14s ease;
}
.attach-btn:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

/* Unified Antigravity-style Model + Thinking Trigger Pill */
.picker-trigger {
  height: 28px;
  padding: 0 9px 0 8px;
  border: 1px solid transparent;
  border-radius: 999px;
  background: var(--bg-surface);
  color: var(--text-primary);
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  max-width: 286px;
  transition: background-color .14s ease, border-color .14s ease, color .14s ease;
}
.picker-trigger:hover:not(:disabled),
.picker-trigger[aria-expanded="true"] {
  background: var(--bg-hover);
  border-color: var(--border-hairline);
}
.picker-trigger:disabled {
  opacity: 0.48;
  cursor: not-allowed;
}
.picker-trigger[hidden] { display: none !important; }
.picker-trigger-name {
  font-weight: 550;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.picker-trigger-effort {
  font-size: 11.5px;
  font-weight: 450;
  color: var(--text-muted);
  white-space: nowrap;
  flex-shrink: 0;
}
.picker-trigger-effort:empty { display: none; }
.picker-trigger .picker-ico {
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
}
.picker-trigger .picker-chev {
  color: var(--text-subtle);
  flex-shrink: 0;
  transition: transform .15s ease;
}
.picker-trigger[aria-expanded="true"] .picker-chev { transform: rotate(180deg); }

/* Vendor icon accents */
.vendor-ico { color: var(--accent); }
.vendor-ico.deepseek { color: #3b82f6; }
.vendor-ico.claude { color: #d97757; }
.vendor-ico.gemini { color: #4f46e5; }
.vendor-ico.openai { color: #10a37f; }
.vendor-ico.qwen { color: #7c3aed; }
.vendor-ico.kimi { color: #0ea5e9; }
.vendor-ico.glm { color: #2563eb; }

.composer-config-pill {
  height: 28px;
  padding: 0 10px;
  border: 1px dashed var(--accent-border);
  border-radius: 999px;
  background: var(--accent-soft);
  color: var(--accent);
  font-family: inherit;
  font-size: 12px;
  font-weight: 550;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.composer-config-pill[hidden] { display: none !important; }

/* Tight-Anchored Compact Cascading Popover Menus (Antigravity-style) */
.popover-menu {
  position: absolute;
  width: max-content;
  min-width: 224px;
  max-width: 266px;
  max-height: 310px;
  overflow-y: auto;
  padding: 5px;
  border-radius: 14px;
  border: 1px solid var(--border-default);
  background: var(--bg-popover);
  box-shadow: var(--shadow-popover);
  z-index: 34;
  animation: popIn .12s cubic-bezier(.16,1,.3,1);
  transition: left .12s ease;
}
.popover-menu[hidden] { display: none !important; }

.effort-submenu {
  position: absolute;
  width: 146px;
  padding: 5px;
  border-radius: 13px;
  border: 1px solid var(--border-default);
  background: var(--bg-popover);
  box-shadow: var(--shadow-popover);
  z-index: 35;
  animation: popIn .1s cubic-bezier(.16,1,.3,1);
}
.effort-submenu[hidden] { display: none !important; }
/* Invisible hover bridge across the 6px gap so cursor never drops hover */
.effort-submenu::before {
  content: "";
  position: absolute;
  top: 0;
  bottom: 0;
  left: -10px;
  width: 10px;
}

.popover-head {
  padding: 5px 9px 5px;
  font-size: 11px;
  font-weight: 550;
  color: var(--text-muted);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.popover-info-ico {
  color: var(--text-subtle);
  display: inline-flex;
  align-items: center;
  cursor: help;
}
.popover-info-ico:hover { color: var(--text-secondary); }
.popover-group-label {
  padding: 5px 9px 2px;
  font-size: 10px;
  font-weight: 600;
  color: var(--text-subtle);
  letter-spacing: 0.03em;
}
.popover-item {
  width: 100%;
  border: none;
  border-radius: 9px;
  padding: 7px 9px;
  background: transparent;
  color: var(--text-primary);
  font-family: inherit;
  font-size: 12.5px;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  text-align: left;
  transition: background-color .11s ease;
}
.popover-item:hover,
.popover-item.submenu-open {
  background: var(--bg-hover);
}
.popover-item.active {
  font-weight: 550;
}
.popover-item-main {
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 7px;
  overflow: hidden;
  flex: 1;
}
.popover-item-title {
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.popover-item-effort {
  font-size: 11.5px;
  font-weight: 450;
  color: var(--text-muted);
  white-space: nowrap;
  flex-shrink: 0;
}
.popover-item-right {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  color: var(--text-subtle);
  flex-shrink: 0;
}
.popover-item.active .popover-item-check { color: var(--text-primary); }
.popover-item .icon-hover { display: none; }
.popover-item:hover .icon-rest,
.popover-item.submenu-open .icon-rest { display: none; }
.popover-item:hover .icon-hover,
.popover-item.submenu-open .icon-hover { display: inline-block; color: var(--text-muted); }
.popover-divider {
  height: 1px;
  margin: 5px 4px;
  background: var(--border-hairline);
}
.popover-footer-btn {
  width: 100%;
  border: none;
  border-radius: 9px;
  padding: 7px 9px;
  background: transparent;
  color: var(--text-secondary);
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 7px;
  transition: background-color .11s ease, color .11s ease;
}
.popover-footer-btn:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}
.popover-footer-left {
  display: inline-flex;
  align-items: center;
  gap: 7px;
}

/* Circular High-Contrast Send / Stop Button */
.send-circle {
  width: 30px;
  height: 30px;
  border-radius: 999px;
  border: none;
  background: var(--send-bg);
  color: var(--send-fg);
  cursor: pointer;
  display: grid;
  place-items: center;
  flex-shrink: 0;
  transition: background-color .14s ease, transform .14s ease, opacity .14s ease;
}
.send-circle:hover:not(:disabled) {
  background: var(--send-hover);
  transform: scale(1.04);
}
.send-circle:disabled {
  opacity: 0.24;
  cursor: not-allowed;
}
.send-circle.stop {
  background: var(--text-secondary);
  color: #ffffff;
}
.send-circle.stop:hover { background: var(--err); }

/* ---------- Modern Model Config Modal ---------- */
.modal-backdrop {
  position: absolute;
  inset: 0;
  background: var(--backdrop-bg);
  backdrop-filter: blur(4px);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 14px;
  z-index: 40;
  animation: popIn .15s ease;
}
.modal-backdrop[hidden] { display: none !important; }

.modal {
  width: 100%;
  max-width: 540px;
  max-height: 92%;
  background: var(--bg-canvas);
  color: var(--text-primary);
  border-radius: 16px;
  border: 1px solid var(--border-default);
  box-shadow: var(--shadow-shell);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.modal-head {
  padding: 14px 16px;
  border-bottom: 1px solid var(--border-hairline);
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.modal-title {
  margin: 0;
  font-size: 14.5px;
  font-weight: 650;
  letter-spacing: -0.015em;
  color: var(--text-primary);
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
.modal-body {
  padding: 14px 16px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.modal-foot {
  padding: 12px 16px;
  border-top: 1px solid var(--border-hairline);
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  background: var(--bg-subtle);
}

.provider-list-view,
.provider-edit-view {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.provider-list-view[hidden],
.provider-edit-view[hidden] { display: none !important; }

.list-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.list-toolbar-meta {
  font-size: 12px;
  color: var(--text-muted);
}

.provider-cards {
  display: flex;
  flex-direction: column;
  gap: 9px;
}
.provider-card {
  width: 100%;
  text-align: left;
  padding: 12px 13px;
  border-radius: 13px;
  border: 1px solid var(--border-default);
  background: var(--bg-subtle);
  color: var(--text-primary);
  font-family: inherit;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 7px;
  transition: background-color .14s ease, border-color .14s ease, box-shadow .14s ease, transform .14s ease;
}
.provider-card:hover {
  background: var(--bg-canvas);
  border-color: var(--accent-border);
  box-shadow: var(--shadow-xs);
  transform: translateY(-1px);
}
.provider-card.active {
  background: var(--bg-canvas);
  border-color: var(--accent-border);
  box-shadow: 0 0 0 1px var(--accent-soft), var(--shadow-xs);
}
.provider-card-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.provider-card-title-wrap {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}
.provider-card-name {
  font-size: 13.5px;
  font-weight: 650;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.provider-card-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
.provider-use-btn {
  height: 24px;
  padding: 0 9px;
  border-radius: 999px;
  border: 1px solid var(--border-default);
  background: var(--bg-canvas);
  color: var(--text-secondary);
  font-family: inherit;
  font-size: 11px;
  font-weight: 550;
  cursor: pointer;
  transition: all .12s ease;
}
.provider-use-btn:hover {
  border-color: var(--accent-border);
  color: var(--accent);
  background: var(--accent-soft);
}
.provider-card-chevron {
  color: var(--text-subtle);
  transition: transform .14s ease, color .14s ease;
}
.provider-card:hover .provider-card-chevron {
  color: var(--accent);
  transform: translateX(2px);
}
.provider-card-url {
  display: flex;
  align-items: center;
  gap: 6px;
  font-family: var(--font-mono);
  font-size: 11.5px;
  color: var(--text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.provider-card-models {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  padding-top: 2px;
}
.provider-model-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2.5px 8px;
  border-radius: 7px;
  border: 1px solid var(--border-hairline);
  background: var(--bg-canvas);
  color: var(--text-secondary);
  font-size: 11.5px;
  max-width: 100%;
}
.provider-model-pill.selected {
  border-color: var(--accent-border);
  background: var(--accent-soft);
  color: var(--accent);
  font-weight: 550;
}
.provider-model-pill-effort {
  font-size: 10.5px;
  opacity: 0.78;
}

.empty-providers {
  padding: 28px 16px 24px;
  text-align: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 9px;
}
.empty-providers-ico {
  width: 44px;
  height: 44px;
  border-radius: 13px;
  background: var(--accent-soft);
  color: var(--accent);
  display: grid;
  place-items: center;
  margin-bottom: 2px;
}
.empty-providers-title {
  margin: 0;
  font-size: 14.5px;
  font-weight: 650;
  color: var(--text-primary);
}
.empty-providers-desc {
  margin: 0 0 6px;
  max-width: 340px;
  font-size: 12px;
  line-height: 1.6;
  color: var(--text-muted);
}

.edit-topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--border-hairline);
}
.back-btn {
  height: 28px;
  padding: 0 9px 0 6px;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: var(--text-secondary);
  font-family: inherit;
  font-size: 12.5px;
  font-weight: 550;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  transition: background-color .12s ease, color .12s ease;
}
.back-btn:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}
.edit-topbar-tag {
  font-size: 11.5px;
  color: var(--text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.picker-collapse-btn {
  align-self: flex-start;
  height: 26px;
  padding: 0 9px;
  border: 1px solid var(--border-hairline);
  border-radius: 7px;
  background: var(--bg-subtle);
  color: var(--text-secondary);
  font-family: inherit;
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  transition: background-color .12s ease, border-color .12s ease, color .12s ease;
}
.picker-collapse-btn:hover {
  background: var(--bg-hover);
  border-color: var(--border-default);
  color: var(--text-primary);
}
.picker-collapse-btn[hidden] { display: none !important; }

.form-row {
  display: grid;
  grid-template-columns: 74px minmax(0, 1fr);
  gap: 10px;
  align-items: start;
}
.form-label {
  font-size: 12.5px;
  color: var(--text-secondary);
  font-weight: 550;
  padding-top: 8px;
  text-align: right;
}
.field-stack { display: flex; flex-direction: column; gap: 7px; min-width: 0; }
.input-group { display: flex; gap: 7px; align-items: center; }

.text-input, .select-input {
  width: 100%;
  height: 36px;
  padding: 0 11px;
  border: 1px solid var(--border-default);
  border-radius: 9px;
  background: var(--bg-canvas);
  color: var(--text-primary);
  font-family: inherit;
  font-size: 12.5px;
  outline: none;
  transition: border-color .14s ease, box-shadow .14s ease;
}
.text-input::placeholder { color: var(--text-subtle); }
.text-input:focus, .select-input:focus {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-soft);
}
.select-input:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
.field-hint { font-size: 11.5px; color: var(--text-muted); line-height: 1.5; }

.model-picker {
  max-height: 126px;
  overflow-y: auto;
  border: 1px solid var(--border-hairline);
  border-radius: 10px;
  padding: 7px;
  background: var(--bg-subtle);
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}
.model-picker[hidden] { display: none !important; }
.model-chip {
  padding: 3px 9px;
  border-radius: 7px;
  border: 1px solid var(--border-default);
  background: var(--bg-canvas);
  color: var(--text-secondary);
  font-family: var(--font-mono);
  font-size: 11px;
  cursor: pointer;
  transition: all .12s ease;
}
.model-chip:hover { border-color: var(--accent-border); color: var(--text-primary); }
.model-chip.selected {
  background: var(--accent-soft);
  border-color: var(--accent-border);
  color: var(--accent);
  font-weight: 600;
}

.probe-list { display: flex; flex-direction: column; gap: 5px; }
.probe-row {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 11.5px;
  padding: 6px 9px;
  border-radius: 8px;
}
.probe-row.ok {
  background: var(--ok-soft);
  color: var(--ok-fg);
  border: 1px solid var(--ok-border);
}
.probe-row.err {
  background: var(--err-soft);
  color: var(--err-fg);
  border: 1px solid var(--err-border);
}

.status-msg { font-size: 12px; min-height: 18px; color: var(--text-muted); }
.status-msg.ok { color: var(--ok-fg); }
.status-msg.err { color: var(--err-fg); }

/* ---------- Phase 3: Onboarding, Template Download, Draft Preview & Sanitized Config ---------- */
.onboarding-card {
  width: 100%;
  max-width: 392px;
  margin-top: 2px;
  margin-bottom: 10px;
  padding: 12px 13px;
  border-radius: 13px;
  border: 1px solid var(--accent-border);
  background: var(--accent-soft);
  text-align: left;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.onboarding-card[hidden] { display: none !important; }
.onboarding-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.onboarding-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
  font-weight: 650;
  color: var(--text-primary);
}
.onboarding-dismiss {
  border: none;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  font-size: 11px;
  padding: 2px 6px;
  border-radius: 6px;
}
.onboarding-dismiss:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}
.onboarding-steps {
  margin: 0;
  padding-left: 17px;
  display: flex;
  flex-direction: column;
  gap: 3px;
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--text-secondary);
}
.onboarding-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding-top: 2px;
}

.config-transfer-row {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 7px;
  flex-wrap: wrap;
  padding-top: 8px;
  border-top: 1px solid var(--border-hairline);
}
.config-transfer-row.compact {
  border-top: none;
  padding-top: 0;
  justify-content: center;
}
.empty-providers-actions {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  flex-wrap: wrap;
}

.tpl-type-chips {
  margin-top: 8px;
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}
.tpl-type-chip {
  padding: 2px 7px;
  border-radius: 6px;
  border: 1px solid var(--border-hairline);
  background: var(--bg-subtle);
  color: var(--text-secondary);
  font-family: var(--font-mono);
  font-size: 10px;
}

.draft-preview-bar {
  display: flex;
  gap: 4px;
  flex-wrap: wrap;
}
.draft-tab {
  border: 1px solid var(--border-hairline);
  background: var(--bg-canvas);
  color: var(--text-muted);
  border-radius: 6px;
  padding: 3px 8px;
  font-family: inherit;
  font-size: 10.5px;
  font-weight: 550;
  cursor: pointer;
  transition: all .12s ease;
}
.draft-tab:hover { color: var(--text-primary); border-color: var(--border-default); }
.draft-tab.active {
  background: var(--accent-soft);
  border-color: var(--accent-border);
  color: var(--accent);
}
.draft-json-pre {
  margin: 0;
  max-height: 190px;
  overflow: auto;
  padding: 8px 9px;
  border-radius: 7px;
  border: 1px solid var(--border-hairline);
  background: var(--bg-canvas);
  color: var(--text-primary);
  font-family: var(--font-mono);
  font-size: 10.5px;
  line-height: 1.5;
  white-space: pre;
}
.draft-form-actions {
  margin-top: 6px;
  padding-top: 7px;
  border-top: 1px dashed var(--border-hairline);
}
.draft-action-status {
  margin-top: 7px;
  padding: 6px 9px;
  border-radius: 8px;
  font-size: 11.5px;
  line-height: 1.5;
  border: 1px solid var(--border-hairline);
  background: var(--bg-subtle);
  color: var(--text-secondary);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.draft-action-status[hidden] { display: none !important; }
.draft-action-status.ok {
  border-color: var(--ok-border);
  background: var(--ok-soft);
  color: var(--ok-fg);
}
.draft-action-status.err {
  border-color: var(--err-border);
  background: var(--err-soft);
  color: var(--err-fg);
}

/* ---------- Gemini-style Autonomous Download Artifact Card ---------- */
.dl-artifact-row {
  display: flex;
  align-items: center;
  gap: 10px;
}
.dl-artifact-ico {
  width: 38px;
  height: 38px;
  border-radius: 10px;
  background: var(--accent-soft);
  border: 1px solid var(--accent-border);
  color: var(--accent);
  display: grid;
  place-items: center;
  flex-shrink: 0;
}
.dl-artifact-info {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.dl-artifact-title-line {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.dl-artifact-name {
  font-size: 12.5px;
  font-weight: 650;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dl-artifact-meta {
  font-family: var(--font-mono);
  font-size: 10.8px;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
}
.dl-artifact-btn {
  flex-shrink: 0;
  white-space: nowrap;
}
.dl-artifact-summary {
  margin-top: 7px;
  font-size: 11px;
  color: var(--text-muted);
  line-height: 1.45;
}

/* ---------- Multi-Attachment Summary & Batch Upload Cards ---------- */
.attachment-summary-row {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11px;
  color: var(--text-muted);
  padding: 0 2px 2px;
}
.attachment-clear-all {
  border: none;
  background: transparent;
  color: var(--text-muted);
  font-family: inherit;
  font-size: 11px;
  cursor: pointer;
  padding: 1px 4px;
  border-radius: 5px;
  transition: color .12s ease, background-color .12s ease;
}
.attachment-clear-all:hover {
  color: var(--err-fg);
  background: var(--err-soft);
}
.attachment-strip {
  max-height: 120px;
  overflow-y: auto;
}

.batch-summary-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  margin-top: 7px;
}
.batch-bulk-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  margin-top: 7px;
}
.batch-mini-btn {
  border: 1px solid var(--border-hairline);
  background: var(--bg-subtle);
  color: var(--text-secondary);
  font-family: inherit;
  font-size: 10.6px;
  font-weight: 550;
  padding: 2px 7px;
  border-radius: 6px;
  cursor: pointer;
  transition: border-color .12s ease, color .12s ease, background-color .12s ease;
}
.batch-mini-btn:hover {
  border-color: var(--border-default);
  color: var(--text-primary);
  background: var(--bg-canvas);
}
.batch-mini-btn.accent {
  border-color: var(--accent-border);
  background: var(--accent-soft);
  color: var(--accent);
}
.batch-mini-btn.danger:hover {
  border-color: var(--err-border);
  background: var(--err-soft);
  color: var(--err-fg);
}

.batch-item-list,
.batch-q-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 8px;
  max-height: 360px;
  overflow-y: auto;
  padding-right: 2px;
}
.batch-item-row {
  border: 1px solid var(--border-hairline);
  border-radius: 9px;
  padding: 8px 9px;
  background: var(--bg-subtle);
  display: flex;
  flex-direction: column;
  gap: 4px;
  transition: border-color .12s ease, background-color .12s ease;
}
.batch-item-row.is-checked {
  border-color: var(--accent-border);
  background: var(--bg-canvas);
}
.batch-item-row.is-weak {
  border-color: var(--warn-border);
}
.batch-item-row.is-blocked {
  border-color: var(--err-border);
  opacity: 0.78;
}
.batch-item-top,
.batch-q-head {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.batch-item-cb {
  flex-shrink: 0;
  margin: 0;
  cursor: pointer;
  accent-color: var(--accent);
}
.batch-item-name,
.batch-q-name {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.batch-item-meta,
.batch-q-meta {
  font-size: 10.8px;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
  line-height: 1.4;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.batch-item-target {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 2px;
  flex-wrap: wrap;
}
.batch-ds-select {
  flex: 1 1 170px;
  min-width: 0;
  height: 27px;
  padding: 0 7px;
  border-radius: 7px;
  border: 1px solid var(--border-default);
  background: var(--bg-canvas);
  color: var(--text-primary);
  font-family: inherit;
  font-size: 11.2px;
  outline: none;
}
.batch-ds-select:focus {
  border-color: var(--accent);
}
.batch-sample-slot {
  flex-shrink: 0;
}
.batch-item-note {
  font-size: 10.6px;
  line-height: 1.4;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.batch-item-note.warn { color: var(--warn-fg); }
.batch-item-note.err { color: var(--err-fg); }

.batch-q-toolbar {
  margin-top: 7px;
}
.batch-q-row {
  border: 1px solid var(--border-hairline);
  border-radius: 8px;
  padding: 7px 9px;
  background: var(--bg-subtle);
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.batch-q-row.st-running {
  border-color: var(--accent-border);
  background: var(--bg-canvas);
}
.batch-q-row.st-completed {
  border-color: var(--ok-border);
}
.batch-q-row.st-failed {
  border-color: var(--err-border);
}
.batch-q-track {
  width: 100%;
  height: 4px;
  border-radius: 99px;
  background: var(--border-hairline);
  overflow: hidden;
}
.batch-q-fill {
  height: 100%;
  border-radius: 99px;
  background: var(--accent);
  transition: width .22s ease;
}
.batch-q-fill.ok { background: var(--ok-fg); }
.batch-q-fill.warn { background: var(--warn-fg); }
.batch-q-fill.err { background: var(--err-fg); }
.batch-q-err {
  font-size: 10.6px;
  color: var(--err-fg);
  line-height: 1.4;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.batch-q-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  margin-top: 2px;
}

/* ---------- Clipboard Pasted Image Chips, Message Grid & Lightbox ---------- */
.image-attach-chip {
  position: relative;
  width: 54px;
  height: 54px;
  border-radius: 9px;
  overflow: hidden;
  border: 1px solid var(--border-default);
  background: var(--bg-subtle);
  flex-shrink: 0;
  transition: border-color .14s ease, transform .14s ease;
}
.image-attach-chip:hover {
  border-color: var(--accent);
}
.image-attach-thumb {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
  cursor: zoom-in;
}
.image-attach-rm {
  position: absolute;
  top: 2px;
  right: 2px;
  width: 17px;
  height: 17px;
  border-radius: 50%;
  border: none;
  background: rgba(15, 23, 42, 0.72);
  color: #ffffff;
  display: grid;
  place-items: center;
  padding: 0;
  cursor: pointer;
  transition: background-color .12s ease, transform .12s ease;
}
.image-attach-rm:hover {
  background: #dc2626;
  transform: scale(1.06);
}

.msg-images {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 5px;
}
.msg.user .msg-images {
  justify-content: flex-end;
}
.msg-img-btn {
  padding: 0;
  border: 1px solid var(--border-default);
  border-radius: 9px;
  overflow: hidden;
  background: var(--bg-subtle);
  cursor: zoom-in;
  max-width: 168px;
  max-height: 126px;
  display: inline-flex;
  transition: border-color .14s ease, opacity .14s ease;
}
.msg-img-btn:hover {
  border-color: var(--accent);
  opacity: 0.94;
}
.msg-img-thumb {
  display: block;
  max-width: 168px;
  max-height: 126px;
  object-fit: cover;
}
.msg-img-placeholder {
  display: inline-flex;
  align-items: center;
  padding: 3px 8px;
  border-radius: 7px;
  border: 1px dashed var(--border-default);
  background: var(--bg-subtle);
  color: var(--text-muted);
  font-size: 11px;
}

.img-lightbox {
  position: fixed;
  inset: 0;
  z-index: 2147483647;
  background: rgba(15, 23, 42, 0.80);
  backdrop-filter: blur(4px);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
}
.img-lightbox[hidden] {
  display: none !important;
}
.img-lightbox-inner {
  position: relative;
  max-width: min(92vw, 1100px);
  max-height: 88vh;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
}
.img-lightbox-img {
  max-width: 100%;
  max-height: calc(88vh - 36px);
  border-radius: 10px;
  background: #ffffff;
  box-shadow: 0 18px 48px rgba(0, 0, 0, 0.45);
  object-fit: contain;
}
.img-lightbox-caption {
  font-size: 12px;
  color: rgba(255, 255, 255, 0.88);
  text-align: center;
}
.img-lightbox-close {
  position: absolute;
  top: -12px;
  right: -12px;
  width: 30px;
  height: 30px;
  border-radius: 50%;
  border: 1px solid rgba(255, 255, 255, 0.25);
  background: rgba(15, 23, 42, 0.9);
  color: #ffffff;
  display: grid;
  place-items: center;
  cursor: pointer;
}
.img-lightbox-close:hover {
  background: #dc2626;
}

/* ---------- Cross-Page Smart Navigation Candidate Card ---------- */
.nav-summary-note {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  padding: 7px 9px;
  margin-bottom: 8px;
  border-radius: 8px;
  background: var(--warn-soft, rgba(245, 158, 11, 0.1));
  border: 1px solid var(--warn-border, rgba(245, 158, 11, 0.28));
  color: var(--text-secondary);
  font-size: 11.5px;
  line-height: 1.45;
}
.nav-summary-note .svg-ico {
  flex-shrink: 0;
  margin-top: 2px;
  color: var(--warn-fg, #b45309);
}

.nav-cand-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.nav-cand-row {
  display: flex;
  align-items: stretch;
  border-radius: 10px;
  border: 1px solid var(--border-default);
  background: var(--bg-canvas);
  overflow: hidden;
  transition: border-color .14s ease, background .14s ease, box-shadow .14s ease;
}
.nav-cand-row:hover {
  border-color: var(--accent-border);
  box-shadow: 0 2px 8px rgba(37, 99, 235, 0.08);
}
.nav-cand-row.is-current {
  border-color: var(--ok-border, rgba(22, 163, 74, 0.36));
  background: var(--ok-soft, rgba(22, 163, 74, 0.06));
}
.nav-cand-row.is-restricted {
  opacity: 0.78;
  border-style: dashed;
}

.nav-cand-main {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 9px 10px;
  border: none;
  background: transparent;
  text-align: left;
  cursor: pointer;
  color: inherit;
  font-family: inherit;
}
.nav-cand-main:hover {
  background: var(--bg-hover);
}
.nav-cand-main:disabled {
  cursor: wait;
  opacity: 0.65;
}

.nav-cand-body {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.nav-cand-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
}
.nav-cand-ico {
  flex-shrink: 0;
  color: var(--accent);
}
.nav-cand-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
  line-height: 1.35;
  word-break: break-word;
}

.nav-badge {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 600;
  line-height: 1.4;
  white-space: nowrap;
}
.nav-badge[hidden] {
  display: none !important;
}
.nav-badge.current {
  background: var(--ok-soft, rgba(22, 163, 74, 0.14));
  color: var(--ok-fg, #15803d);
  border: 1px solid var(--ok-border, rgba(22, 163, 74, 0.35));
}
.nav-badge.auth {
  background: var(--warn-soft, rgba(245, 158, 11, 0.14));
  color: var(--warn-fg, #b45309);
  border: 1px solid var(--warn-border, rgba(245, 158, 11, 0.35));
}
.nav-badge.restricted {
  background: var(--err-soft, rgba(220, 38, 38, 0.11));
  color: var(--err-fg, #b91c1c);
  border: 1px solid var(--err-border, rgba(220, 38, 38, 0.3));
}

.nav-cand-module {
  font-size: 10.5px;
  color: var(--text-subtle);
  line-height: 1.35;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.nav-cand-reason {
  font-size: 11.5px;
  color: var(--text-muted);
  line-height: 1.45;
  margin-top: 1px;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.nav-cand-go {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 4px 8px;
  border-radius: 7px;
  background: var(--accent-soft);
  color: var(--accent);
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
}
.nav-cand-row.is-current .nav-cand-go {
  background: transparent;
  color: var(--ok-fg, #15803d);
}
.nav-cand-row.is-current .nav-cand-go .svg-ico {
  display: none;
}

.nav-cand-ext {
  flex-shrink: 0;
  width: 32px;
  border: none;
  border-left: 1px solid var(--border-hairline);
  background: transparent;
  color: var(--text-subtle);
  display: grid;
  place-items: center;
  cursor: pointer;
  transition: background .12s ease, color .12s ease;
}
.nav-cand-ext:hover {
  background: var(--bg-hover);
  color: var(--accent);
}

.nav-status-line {
  margin-top: 7px;
  font-size: 11.5px;
  color: var(--text-muted);
  line-height: 1.45;
}
.nav-status-line.ok {
  color: var(--ok-fg, #15803d);
}
.nav-status-line.warn {
  color: var(--warn-fg, #b45309);
}
.nav-status-line.err {
  color: var(--err-fg, #b91c1c);
}

/* ---------- Streaming Speed Preference Control ---------- */
.stream-pref-card {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding: 9px 11px;
  border-radius: 10px;
  border: 1px solid var(--border-hairline);
  background: var(--bg-subtle);
}
.stream-pref-meta {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.stream-pref-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
}
.stream-pref-desc {
  font-size: 11px;
  color: var(--text-muted);
}
.stream-speed-seg {
  display: inline-flex;
  align-items: center;
  padding: 2px;
  border-radius: 8px;
  border: 1px solid var(--border-default);
  background: var(--bg-canvas);
  gap: 2px;
  flex-shrink: 0;
}
.stream-speed-btn {
  border: none;
  background: transparent;
  color: var(--text-secondary);
  font-family: inherit;
  font-size: 11.5px;
  font-weight: 500;
  padding: 4px 9px;
  border-radius: 6px;
  cursor: pointer;
  transition: background .12s ease, color .12s ease, box-shadow .12s ease;
  white-space: nowrap;
}
.stream-speed-btn:hover {
  color: var(--text-primary);
  background: var(--bg-hover);
}
.stream-speed-btn.active {
  background: var(--accent);
  color: #ffffff;
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.14);
}

/* ---------- Assistant Message Footer Actions (Redo / Copy) ---------- */
.msg-actions {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  margin-top: 2px;
  margin-left: -5px;
}
.msg-actions.user-msg-actions {
  margin-left: 0;
  margin-right: -4px;
  justify-content: flex-end;
  opacity: 0;
  pointer-events: none;
  transition: opacity .15s ease;
}
.msg.user:hover .msg-actions.user-msg-actions,
.msg.user:focus-within .msg-actions.user-msg-actions,
.msg-actions.user-msg-actions.is-feedback {
  opacity: 1;
  pointer-events: auto;
}
.msg-actions.user-msg-actions .msg-copy-tip {
  margin-left: 0;
  margin-right: 3px;
}
.msg-action-btn {
  width: 28px;
  height: 28px;
  padding: 0;
  border: none;
  border-radius: 999px;
  background: transparent;
  color: var(--text-subtle);
  display: inline-grid;
  place-items: center;
  cursor: pointer;
  transition: background .14s ease, color .14s ease, transform .1s ease;
}
.msg-action-btn:hover:not(:disabled) {
  background: var(--bg-hover);
  color: var(--text-primary);
}
.msg-action-btn:active:not(:disabled) {
  transform: scale(0.94);
}
.msg-action-btn:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}
.msg-action-btn:disabled {
  opacity: 0.38;
  cursor: not-allowed;
}
.msg-action-btn.copied {
  color: var(--ok-fg, #15803d);
}
.msg-action-btn.copy-err {
  color: var(--err-fg, #b91c1c);
}
.msg-copy-tip {
  font-size: 11px;
  line-height: 1;
  margin-left: 3px;
  user-select: none;
}
.msg-copy-tip[hidden] {
  display: none !important;
}
.msg-copy-tip.ok {
  color: var(--ok-fg, #15803d);
}
.msg-copy-tip.err {
  color: var(--err-fg, #b91c1c);
}

/* ---------- Template Design Draft Preview Card ---------- */
.tpl-frag-chips {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
  margin-bottom: 8px;
}
.tpl-frag-label {
  font-size: 11px;
  color: var(--text-muted);
}
.tpl-design-meta {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 10px;
  margin-bottom: 8px;
  border-radius: 9px;
  border: 1px solid var(--border-hairline);
  background: var(--bg-subtle);
}
.tpl-meta-field {
  display: flex;
  align-items: center;
  gap: 8px;
}
.tpl-meta-lbl {
  width: 62px;
  flex-shrink: 0;
  font-size: 11px;
  font-weight: 600;
  color: var(--text-secondary);
}
.tpl-meta-input {
  flex: 1;
  min-width: 0;
  padding: 4px 8px;
  font-size: 12px;
  height: 28px;
}
.tpl-meta-inline {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  padding-top: 2px;
}
.tpl-consent-chk {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  color: var(--text-secondary);
  cursor: pointer;
}
.tpl-tree-wrap {
  display: flex;
  flex-direction: column;
  gap: 5px;
  margin-bottom: 8px;
}
.tpl-sec-details {
  border: 1px solid var(--border-hairline);
  border-radius: 8px;
  background: var(--bg-canvas);
  overflow: hidden;
}
.tpl-sec-summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 9px;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
  background: var(--bg-subtle);
  cursor: pointer;
  list-style: none;
}
.tpl-sec-summary::-webkit-details-marker { display: none; }
.tpl-sec-details[open] .upload-diag-chev { transform: rotate(90deg); }
.tpl-sec-title {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.tpl-sec-count {
  font-size: 10.5px;
  font-weight: 500;
  color: var(--text-subtle);
}
.tpl-tree-list {
  list-style: none;
  margin: 0;
  padding: 5px 8px 6px 10px;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.tpl-tree-list.nested {
  margin-left: 10px;
  margin-top: 3px;
  padding: 2px 0 2px 9px;
  border-left: 1px dashed var(--border-default);
}
.tpl-tree-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
  font-size: 11.5px;
  line-height: 1.45;
}
.tpl-tree-name {
  color: var(--text-primary);
  font-weight: 500;
}
.tpl-req-star {
  color: var(--err-fg, #dc2626);
  font-weight: 700;
}
.tpl-type-tag {
  padding: 0 5px;
  border-radius: 5px;
  font-size: 10px;
  font-weight: 600;
  line-height: 1.55;
}
.tpl-type-tag.t-leaf {
  background: var(--bg-subtle);
  border: 1px solid var(--border-hairline);
  color: var(--text-secondary);
}
.tpl-type-tag.t-group {
  background: var(--accent-soft);
  border: 1px solid var(--accent-border);
  color: var(--accent);
}
.tpl-tree-extra {
  font-size: 10.5px;
  color: var(--text-subtle);
}
.tpl-suggest-hint {
  font-size: 11px;
  line-height: 1.45;
  color: var(--text-muted);
  padding: 5px 8px;
  border-radius: 7px;
  background: var(--bg-subtle);
  margin-bottom: 6px;
}
.tpl-json-pre {
  margin: 0;
  padding: 8px;
  max-height: 180px;
  overflow: auto;
  border-radius: 7px;
  border: 1px solid var(--border-hairline);
  background: var(--bg-canvas);
  font-family: var(--font-mono);
  font-size: 10.5px;
  line-height: 1.4;
  color: var(--text-secondary);
  white-space: pre-wrap;
  word-break: break-all;
}

/* ---------- Template Creation Continuation Card ---------- */
.tpl-stepper {
  display: flex;
  align-items: center;
  gap: 5px;
  margin-bottom: 8px;
}
.tpl-step-seg {
  flex: 1;
  text-align: center;
  padding: 3px 6px;
  border-radius: 6px;
  font-size: 10.5px;
  font-weight: 600;
  border: 1px solid var(--border-hairline);
  background: var(--bg-subtle);
  color: var(--text-subtle);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.tpl-step-seg.done {
  background: var(--ok-soft, rgba(22, 163, 74, 0.1));
  border-color: var(--ok-border, rgba(22, 163, 74, 0.3));
  color: var(--ok-fg, #15803d);
}
.tpl-step-seg.active {
  background: var(--accent-soft);
  border-color: var(--accent-border);
  color: var(--accent);
}
.tpl-rule-state {
  padding: 7px 9px;
  margin-bottom: 6px;
  border-radius: 8px;
  border: 1px solid var(--accent-border);
  background: var(--accent-soft);
  color: var(--text-secondary);
  font-size: 11.5px;
  line-height: 1.45;
}
.tpl-warn-state {
  padding: 7px 9px;
  margin-bottom: 6px;
  border-radius: 8px;
  border: 1px solid rgba(245, 158, 11, 0.4);
  background: rgba(245, 158, 11, 0.1);
  color: var(--text-secondary);
  font-size: 11.5px;
  line-height: 1.45;
}
.tpl-empty-desc {
  margin-bottom: 6px;
  padding: 6px 8px;
  border-radius: 7px;
  background: var(--bg-subtle);
  border: 1px solid var(--border-hairline);
}
.tpl-next-summary {
  font-size: 12px;
  line-height: 1.55;
  color: var(--text-secondary);
  margin-bottom: 4px;
}
.card.is-settled {
  opacity: 0.78;
}
.draft-rec-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 7px 0 8px;
}
.draft-rec-item {
  padding: 8px 10px;
  border-radius: 9px;
  border: 1px solid var(--border-hairline);
  background: var(--bg-subtle);
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.draft-rec-head {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.draft-rec-kind {
  flex-shrink: 0;
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 600;
  background: var(--accent-soft);
  color: var(--accent);
  border: 1px solid var(--accent-border);
}
.draft-rec-name {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.draft-rec-meta {
  font-size: 11px;
  color: var(--text-muted);
}
.draft-rec-desc {
  font-size: 11px;
  color: var(--text-subtle);
  line-height: 1.45;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.draft-rec-footnote {
  margin-top: 6px;
  font-size: 10.5px;
  line-height: 1.4;
  color: var(--text-subtle);
}
.card.ds-draft-card {
  width: 100%;
  max-width: 100%;
  min-width: 0;
  overflow: hidden;
}
.ds-form-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-top: 8px;
  min-width: 0;
}
.ds-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 9px 10px;
  border-radius: 10px;
  border: 1px solid var(--border-hairline);
  background: var(--bg-subtle);
  min-width: 0;
}
.ds-section-title {
  font-size: 10.5px;
  font-weight: 700;
  letter-spacing: 0.04em;
  color: var(--text-subtle);
  display: flex;
  align-items: center;
  gap: 6px;
}
.ds-section-title::after {
  content: "";
  flex: 1;
  height: 1px;
  background: var(--border-hairline);
}
.ds-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  width: 100%;
  min-width: 0;
}
.ds-field-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
}
.ds-field-lbl {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-secondary);
  white-space: nowrap;
}
.ds-req-star {
  color: #dc2626;
  margin-left: 2px;
}
.ds-field-aux {
  font-size: 10.5px;
  color: var(--text-subtle);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ds-field-aux.near-limit {
  color: #d97706;
  font-weight: 600;
}
.ds-field-aux.is-missing {
  color: #dc2626;
  font-weight: 600;
}
.ds-input,
.ds-textarea {
  width: 100%;
  min-width: 0;
  box-sizing: border-box;
  border-radius: 8px;
  background: var(--bg-canvas);
  font-size: 12px;
  font-family: inherit;
  color: var(--text-primary);
}
.ds-input {
  height: 32px;
  padding: 5px 9px;
}
.ds-textarea {
  padding: 7px 9px;
  line-height: 1.55;
  min-height: 84px;
  max-height: 180px;
  resize: vertical;
  overflow-y: auto;
  overflow-wrap: anywhere;
}
.ds-textarea::-webkit-scrollbar,
.ds-tpl-list::-webkit-scrollbar {
  width: 4px;
}
.ds-textarea::-webkit-scrollbar-thumb,
.ds-tpl-list::-webkit-scrollbar-thumb {
  background: var(--border-default);
  border-radius: 999px;
}
.ds-tpl-current {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--border-default);
  background: var(--bg-canvas);
  min-width: 0;
}
.ds-tpl-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.ds-tpl-name {
  font-size: 12px;
  font-weight: 600;
  line-height: 1.45;
  color: var(--text-primary);
  overflow-wrap: anywhere;
}
.ds-tpl-badges {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.ds-mini-badge {
  display: inline-block;
  padding: 1px 6px;
  border-radius: 5px;
  font-size: 10.5px;
  color: var(--text-muted);
  background: var(--bg-subtle);
  border: 1px solid var(--border-hairline);
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ds-swap-btn {
  flex-shrink: 0;
  padding: 3px 9px;
  border-radius: 6px;
  border: 1px solid var(--accent-border);
  background: var(--accent-soft);
  color: var(--accent);
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
  transition: opacity .14s ease, background-color .14s ease;
}
.ds-swap-btn:hover {
  opacity: 0.88;
}
.ds-tpl-picker {
  margin-top: 4px;
  border-radius: 8px;
  border: 1px solid var(--accent-border);
  background: var(--bg-canvas);
  overflow: hidden;
  min-width: 0;
}
.ds-tpl-picker[hidden] { display: none !important; }
.ds-tpl-search-wrap {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 8px;
  border-bottom: 1px solid var(--border-hairline);
  color: var(--text-subtle);
}
.ds-tpl-search {
  flex: 1;
  min-width: 0;
  border: none;
  outline: none;
  background: transparent;
  font-size: 12px;
  color: var(--text-primary);
  font-family: inherit;
}
.ds-tpl-count {
  flex-shrink: 0;
  font-size: 10.5px;
  font-family: var(--font-mono);
  color: var(--text-subtle);
}
.ds-tpl-list {
  max-height: 210px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  padding: 3px;
  gap: 2px;
}
.ds-tpl-opt {
  width: 100%;
  border: none;
  background: transparent;
  border-radius: 6px;
  padding: 6px 8px;
  text-align: left;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  color: var(--text-primary);
  transition: background-color .12s ease;
}
.ds-tpl-opt:hover {
  background: var(--bg-hover);
}
.ds-tpl-opt.is-selected {
  background: var(--accent-soft);
  color: var(--accent);
}
.ds-tpl-opt-text {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.ds-tpl-opt-name {
  font-size: 11.5px;
  font-weight: 500;
  line-height: 1.38;
  overflow-wrap: anywhere;
}
.ds-tpl-opt-dir {
  font-size: 10px;
  color: var(--text-subtle);
}
.ds-tpl-opt-check {
  flex-shrink: 0;
  color: var(--accent);
}
.ds-tpl-empty {
  padding: 14px 8px;
  text-align: center;
  font-size: 11.5px;
  color: var(--text-subtle);
}
.ds-seg-full {
  width: 100%;
  display: flex;
}
.ds-seg-full .stream-speed-btn {
  flex: 1;
  justify-content: center;
}
.ds-consent-row {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 7px 9px;
  border-radius: 8px;
  border: 1px solid rgba(245, 158, 11, 0.4);
  background: rgba(245, 158, 11, 0.08);
}
.ds-consent-row[hidden] { display: none !important; }
.ds-tax-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}
.ds-tax-item {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 8px 6px 9px;
  border-radius: 7px;
  border: 1px solid var(--border-hairline);
  border-left-width: 3px;
  background: var(--bg-canvas);
  min-width: 0;
}
.ds-tax-item.tone-sci {
  border-left-color: #2563eb;
  background: rgba(37, 99, 235, 0.045);
}
.ds-tax-item.tone-prod {
  border-left-color: #0d9488;
  background: rgba(13, 148, 136, 0.05);
}
.ds-tax-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.ds-tax-title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
  min-width: 0;
}
.ds-tax-name {
  font-size: 12px;
  font-weight: 600;
  line-height: 1.4;
  color: var(--text-primary);
  overflow-wrap: anywhere;
}
.ds-code-badge {
  display: inline-block;
  padding: 0 5px;
  border-radius: 4px;
  font-size: 10px;
  font-family: var(--font-mono);
  font-weight: 600;
  color: #0f766e;
  background: rgba(13, 148, 136, 0.12);
  border: 1px solid rgba(13, 148, 136, 0.25);
  white-space: nowrap;
}
.ds-tax-path {
  font-size: 10.5px;
  line-height: 1.35;
  color: var(--text-subtle);
  overflow-wrap: anywhere;
}
.ds-tax-rm {
  flex-shrink: 0;
  width: 20px;
  height: 20px;
  border: none;
  border-radius: 999px;
  background: transparent;
  color: var(--text-subtle);
  cursor: pointer;
  display: inline-grid;
  place-items: center;
  font-size: 14px;
  line-height: 1;
}
.ds-tax-rm:hover {
  background: rgba(220, 38, 38, 0.1);
  color: var(--err-fg, #b91c1c);
}
.ds-tax-empty {
  padding: 7px 9px;
  border-radius: 7px;
  border: 1px dashed rgba(220, 38, 38, 0.35);
  background: rgba(220, 38, 38, 0.04);
  font-size: 11px;
  color: var(--text-muted);
}
.ds-chip-group {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  min-width: 0;
}
.ds-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 100%;
  padding: 3px 8px;
  border-radius: 6px;
  font-size: 11px;
  background: var(--bg-canvas);
  border: 1px solid var(--border-default);
  color: var(--text-secondary);
}
.ds-chip-grp {
  font-size: 10px;
  color: var(--text-subtle);
  padding-right: 4px;
  border-right: 1px solid var(--border-hairline);
  white-space: nowrap;
}
.ds-chip-txt {
  overflow-wrap: anywhere;
  font-weight: 500;
  color: var(--text-primary);
}
.ds-chip-rm {
  border: none;
  background: transparent;
  color: var(--text-subtle);
  cursor: pointer;
  padding: 0 1px;
  font-size: 13px;
  line-height: 1;
}
.ds-chip-rm:hover {
  color: var(--err-fg, #b91c1c);
}

/* ---------- Docked Inline Interactive Confirmation Panel (ask_question style) ---------- */
.ask-dock {
  flex-shrink: 0;
  padding: 0 12px 6px;
  z-index: 18;
  animation: askDockIn .16s cubic-bezier(0.16, 1, 0.3, 1);
}
.ask-dock[hidden] { display: none !important; }
@keyframes askDockIn {
  from { opacity: 0; transform: translateY(8px); }
  to { opacity: 1; transform: translateY(0); }
}
.ask-dock-card {
  border-radius: 13px;
  border: 1px solid var(--border-default);
  background: var(--bg-elevated);
  box-shadow: 0 -6px 24px -8px rgba(15, 23, 42, 0.16), 0 4px 12px -4px rgba(15, 23, 42, 0.08);
  overflow: hidden;
  display: flex;
  flex-direction: column;
}
.ask-dock-card.tone-primary { border-color: var(--accent-border); }
.ask-dock-card.tone-warn { border-color: rgba(245, 158, 11, 0.48); }
.ask-dock-card.tone-danger { border-color: rgba(220, 38, 38, 0.42); }
.ask-dock-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 9px 10px 8px 12px;
  border-bottom: 1px solid var(--border-hairline);
  background: var(--bg-subtle);
}
.ask-dock-head-left {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.ask-dock-ico { flex-shrink: 0; }
.ask-dock-ico.tone-primary,
.ask-dock-ico.tone-info { color: var(--accent); }
.ask-dock-ico.tone-warn { color: #d97706; }
.ask-dock-ico.tone-danger { color: #dc2626; }
.ask-dock-title {
  font-size: 12.5px;
  font-weight: 700;
  color: var(--text-primary);
  line-height: 1.35;
  overflow-wrap: anywhere;
}
.ask-dock-badge {
  flex-shrink: 0;
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 600;
  background: var(--accent-soft);
  color: var(--accent);
}
.ask-dock-badge.tone-warn {
  background: rgba(245, 158, 11, 0.14);
  color: #b45309;
}
.ask-dock-badge.tone-danger {
  background: rgba(220, 38, 38, 0.12);
  color: #b91c1c;
}
.ask-dock-close {
  flex-shrink: 0;
  width: 24px;
  height: 24px;
  border: none;
  border-radius: 7px;
  background: transparent;
  color: var(--text-subtle);
  display: inline-grid;
  place-items: center;
  cursor: pointer;
}
.ask-dock-close:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}
.ask-dock-scroll {
  max-height: 196px;
  overflow-y: auto;
  padding: 8px 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  border-bottom: 1px solid var(--border-hairline);
}
.ask-dock-scroll::-webkit-scrollbar { width: 4px; }
.ask-dock-scroll::-webkit-scrollbar-thumb {
  background: var(--border-default);
  border-radius: 999px;
}
.ask-dock-desc {
  margin: 0;
  font-size: 12px;
  line-height: 1.52;
  color: var(--text-secondary);
  overflow-wrap: anywhere;
}
.ask-kv {
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 7px 9px;
  border-radius: 8px;
  background: var(--bg-subtle);
  border: 1px solid var(--border-hairline);
}
.ask-kv-row {
  display: grid;
  grid-template-columns: 72px minmax(0, 1fr);
  gap: 6px;
  align-items: baseline;
  font-size: 11.5px;
  line-height: 1.45;
}
.ask-kv-row dt {
  color: var(--text-subtle);
  font-weight: 600;
  white-space: nowrap;
}
.ask-kv-row dd {
  margin: 0;
  color: var(--text-primary);
  overflow-wrap: anywhere;
}
.ask-dock-footnote {
  margin: 0;
  font-size: 10.5px;
  line-height: 1.4;
  color: var(--text-subtle);
}
.ask-dock-options {
  padding: 7px 8px;
  display: flex;
  flex-direction: column;
  gap: 5px;
  background: var(--bg-canvas);
}
.ask-opt {
  width: 100%;
  border: 1px solid var(--border-default);
  border-radius: 9px;
  background: var(--bg-elevated);
  padding: 7px 9px;
  display: flex;
  align-items: center;
  gap: 8px;
  text-align: left;
  cursor: pointer;
  color: var(--text-primary);
  font-family: inherit;
  transition: border-color .13s ease, background-color .13s ease, transform .08s ease;
}
.ask-opt:hover,
.ask-opt:focus-visible {
  outline: none;
  border-color: var(--accent-border);
  background: var(--accent-soft);
}
.ask-opt:active { transform: scale(0.992); }
.ask-opt.opt-primary {
  border-color: var(--accent-border);
  background: var(--accent-soft);
}
.ask-opt.opt-primary:hover,
.ask-opt.opt-primary:focus-visible {
  border-color: var(--accent);
}
.ask-opt.opt-danger:hover,
.ask-opt.opt-danger:focus-visible {
  border-color: rgba(220, 38, 38, 0.55);
  background: rgba(220, 38, 38, 0.08);
}
.ask-opt-num {
  flex-shrink: 0;
  width: 20px;
  height: 20px;
  border-radius: 6px;
  border: 1px solid var(--border-default);
  background: var(--bg-subtle);
  color: var(--text-secondary);
  font-size: 11px;
  font-weight: 700;
  display: inline-grid;
  place-items: center;
}
.ask-opt.opt-primary .ask-opt-num {
  background: var(--accent);
  border-color: var(--accent);
  color: #ffffff;
}
.ask-opt.opt-danger .ask-opt-num {
  background: rgba(220, 38, 38, 0.12);
  border-color: rgba(220, 38, 38, 0.35);
  color: #b91c1c;
}
.ask-opt-body {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.ask-opt-label-row {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
}
.ask-opt-label {
  font-size: 12px;
  font-weight: 600;
  line-height: 1.35;
}
.ask-opt-rec {
  padding: 0 5px;
  border-radius: 999px;
  font-size: 9.5px;
  font-weight: 700;
  background: var(--accent);
  color: #ffffff;
  line-height: 1.5;
}
.ask-opt-desc {
  font-size: 10.5px;
  line-height: 1.38;
  color: var(--text-muted);
  overflow-wrap: anywhere;
}
.ask-opt-arrow {
  flex-shrink: 0;
  color: var(--text-subtle);
}

/* ---------- Stepped Interactive Clarification Dock & In-Chat Record Card ---------- */
.ask-q-head-right {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
.ask-q-stepper {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.ask-q-dot {
  width: 20px;
  height: 20px;
  border-radius: 999px;
  border: 1px solid var(--border-default);
  background: var(--bg-elevated);
  color: var(--text-subtle);
  font-size: 10px;
  font-weight: 700;
  display: inline-grid;
  place-items: center;
  cursor: pointer;
  padding: 0;
  transition: all .12s ease;
}
.ask-q-dot:hover {
  border-color: var(--accent-border);
  color: var(--accent);
}
.ask-q-dot.is-answered {
  border-color: var(--accent-border);
  background: var(--accent-soft);
  color: var(--accent);
}
.ask-q-dot.is-current {
  border-color: var(--accent);
  background: var(--accent);
  color: #ffffff;
}
.ask-q-dot.is-skipped {
  border-style: dashed;
  opacity: 0.72;
}
.ask-q-counter {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
}
.ask-q-prompt {
  padding: 9px 12px 7px;
  border-bottom: 1px solid var(--border-hairline);
  background: var(--bg-elevated);
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.ask-q-title {
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1.45;
  color: var(--text-primary);
  overflow-wrap: anywhere;
}
.ask-q-hint {
  font-size: 11px;
  line-height: 1.4;
  color: var(--text-muted);
  overflow-wrap: anywhere;
}
.ask-q-options {
  max-height: 236px;
  overflow-y: auto;
}
.ask-q-options::-webkit-scrollbar { width: 4px; }
.ask-q-options::-webkit-scrollbar-thumb {
  background: var(--border-default);
  border-radius: 999px;
}
.ask-q-opt.is-recommended {
  border-color: var(--accent-border);
}
.ask-q-opt.is-selected {
  border-color: var(--accent);
  background: var(--accent-soft);
}
.ask-q-opt.is-selected .ask-opt-num {
  background: var(--accent);
  border-color: var(--accent);
  color: #ffffff;
}
.ask-q-check {
  flex-shrink: 0;
  width: 18px;
  height: 18px;
  border-radius: 5px;
  border: 1.5px solid var(--border-strong);
  background: var(--bg-elevated);
  color: #ffffff;
  display: inline-grid;
  place-items: center;
  transition: all .12s ease;
}
.ask-q-opt.is-selected .ask-q-check {
  border-color: var(--accent);
  background: var(--accent);
}
.ask-q-picked-ico {
  flex-shrink: 0;
  color: var(--accent);
}
.ask-q-custom-wrap {
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.ask-q-custom-row {
  padding: 0 2px 2px;
}
.ask-q-custom-input {
  width: 100%;
  box-sizing: border-box;
  border: 1px solid var(--accent-border);
  border-radius: 8px;
  background: var(--bg-elevated);
  color: var(--text-primary);
  font-family: inherit;
  font-size: 12px;
  line-height: 1.4;
  padding: 7px 10px;
  outline: none;
  transition: border-color .13s ease, box-shadow .13s ease;
}
.ask-q-custom-input:focus {
  border-color: var(--accent);
  box-shadow: 0 0 0 2px var(--accent-soft);
}
.ask-q-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 10px;
  border-top: 1px solid var(--border-hairline);
  background: var(--bg-subtle);
}
.ask-q-foot-left,
.ask-q-foot-right {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.ask-q-status {
  font-size: 11px;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ask-q-status.is-error {
  color: #dc2626;
  font-weight: 600;
}
.ask-q-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border-radius: 7px;
  font-family: inherit;
  font-size: 11.5px;
  font-weight: 600;
  padding: 5px 10px;
  cursor: pointer;
  border: 1px solid transparent;
  white-space: nowrap;
  transition: background-color .12s ease, border-color .12s ease, opacity .12s ease;
}
.ask-q-btn.ghost {
  background: transparent;
  border-color: var(--border-default);
  color: var(--text-secondary);
}
.ask-q-btn.ghost:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}
.ask-q-btn.primary {
  background: var(--accent);
  color: #ffffff;
}
.ask-q-btn.primary:hover:not(:disabled) {
  filter: brightness(1.06);
}
.ask-q-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

/* In-chat clarification status / summary card */
.clarify-card {
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.clarify-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.clarify-card-left {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.clarify-card-title {
  font-size: 12px;
  font-weight: 700;
  color: var(--text-primary);
}
.clarify-card-pill {
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 600;
  background: var(--accent-soft);
  color: var(--accent);
}
.clarify-card-pill.done {
  background: var(--ok-soft, rgba(16, 185, 129, 0.14));
  color: var(--ok-text, #047857);
}
.clarify-card-pill.muted {
  background: var(--bg-subtle);
  color: var(--text-muted);
}
.clarify-card-preview {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}
.clarify-q-chip {
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  color: var(--text-secondary);
  background: var(--bg-subtle);
  border: 1px solid var(--border-hairline);
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.clarify-summary-details {
  border: 1px solid var(--border-hairline);
  border-radius: 9px;
  background: var(--bg-subtle);
  padding: 6px 9px;
}
.clarify-summary-details summary {
  cursor: pointer;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-secondary);
  user-select: none;
}
.clarify-summary-list {
  margin: 6px 0 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.clarify-summary-item {
  font-size: 11.5px;
  line-height: 1.45;
  color: var(--text-primary);
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.clarify-summary-q {
  color: var(--text-muted);
  font-size: 11px;
}
.clarify-summary-a {
  color: var(--text-primary);
  font-weight: 600;
  overflow-wrap: anywhere;
}

/* ---------- 4-Color Semantic Canvas Operation Rows (add=green, delete=red, edit=blue, transform=purple) ---------- */
.canvas-op-row {
  border-left-width: 3px !important;
  border-left-style: solid !important;
}
.canvas-op-row.accent-add {
  border-left-color: #10b981 !important;
  background: rgba(16, 185, 129, 0.045);
}
.canvas-op-row.accent-delete {
  border-left-color: #ef4444 !important;
  background: rgba(239, 68, 68, 0.05);
}
.canvas-op-row.accent-edit {
  border-left-color: #2563eb !important;
  background: rgba(37, 99, 235, 0.045);
}
.canvas-op-row.accent-transform {
  border-left-color: #8b5cf6 !important;
  background: rgba(139, 92, 246, 0.05);
}
.canvas-op-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.canvas-op-left {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  flex: 1;
}
.canvas-op-label {
  font-weight: 600;
  font-size: 12px;
  color: var(--text-primary);
  overflow-wrap: anywhere;
}
.canvas-op-pill {
  flex-shrink: 0;
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 700;
  line-height: 1.5;
  border: 1px solid transparent;
}
.canvas-op-pill.accent-add,
.canvas-mode-pill.accent-add {
  background: rgba(16, 185, 129, 0.14);
  border-color: rgba(16, 185, 129, 0.34);
  color: #047857;
}
.canvas-op-pill.accent-delete,
.canvas-mode-pill.accent-delete {
  background: rgba(239, 68, 68, 0.14);
  border-color: rgba(239, 68, 68, 0.34);
  color: #b91c1c;
}
.canvas-op-pill.accent-edit,
.canvas-mode-pill.accent-edit {
  background: rgba(37, 99, 235, 0.12);
  border-color: rgba(37, 99, 235, 0.30);
  color: #1d4ed8;
}
.canvas-op-pill.accent-transform,
.canvas-mode-pill.accent-transform {
  background: rgba(139, 92, 246, 0.14);
  border-color: rgba(139, 92, 246, 0.34);
  color: #6d28d9;
}
:host(.theme-dark) .canvas-op-pill.accent-add,
:host(.theme-dark) .canvas-mode-pill.accent-add {
  color: #6ee7b7;
}
:host(.theme-dark) .canvas-op-pill.accent-delete,
:host(.theme-dark) .canvas-mode-pill.accent-delete {
  color: #fca5a5;
}
:host(.theme-dark) .canvas-op-pill.accent-edit,
:host(.theme-dark) .canvas-mode-pill.accent-edit {
  color: #93c5fd;
}
:host(.theme-dark) .canvas-op-pill.accent-transform,
:host(.theme-dark) .canvas-mode-pill.accent-transform {
  color: #c4b5fd;
}

/* ---------- Controlled Platform Action Card (platform_action) ---------- */
.pa-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.pa-card.risk-danger {
  border-color: var(--err-border);
}
.pa-card.risk-warn {
  border-color: var(--warn-border);
}
.pa-summary {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-secondary);
}
.pa-kv {
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px 10px;
  border-radius: 9px;
  background: var(--bg-subtle);
  border: 1px solid var(--border-hairline);
}
.pa-kv-row {
  display: flex;
  gap: 8px;
  align-items: baseline;
  font-size: 11.5px;
  line-height: 1.45;
}
.pa-kv-row dt {
  flex: 0 0 74px;
  color: var(--text-muted);
  font-weight: 600;
}
.pa-kv-row dd {
  margin: 0;
  flex: 1;
  min-width: 0;
  color: var(--text-primary);
  overflow-wrap: anywhere;
  font-family: var(--font-sans);
}
.pa-warn-banner {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  padding: 7px 9px;
  border-radius: 8px;
  font-size: 11.5px;
  line-height: 1.45;
  background: var(--err-soft);
  border: 1px solid var(--err-border);
  color: var(--err-fg);
}
.pa-warn-banner.warn {
  background: var(--warn-soft);
  border-color: var(--warn-border);
  color: var(--warn-fg);
}
.pa-warn-banner .svg-ico {
  flex-shrink: 0;
  margin-top: 2px;
}
.pa-attach-box {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 10px;
  border-radius: 9px;
  background: var(--bg-subtle);
  border: 1px dashed var(--border-default);
}
.pa-attach-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-primary);
}
.pa-attach-list {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

/* ---------- Official Multi-Volume Dataset Export Card (dataset_export) ---------- */
.exp-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.exp-opt-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.exp-check-row {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  font-size: 11.5px;
  color: var(--text-secondary);
}
.exp-check-row label {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  cursor: pointer;
}
.exp-part-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
  max-height: 200px;
  overflow-y: auto;
}
.exp-part-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 9px;
  border-radius: 8px;
  background: var(--bg-subtle);
  border: 1px solid var(--border-hairline);
  font-size: 11.5px;
}
.exp-part-meta {
  min-width: 0;
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.exp-part-name {
  font-weight: 600;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.exp-part-sub {
  font-size: 10.5px;
  color: var(--text-muted);
}

/* ---------- Cross-Page Entity Context & Route-Aware Quick Chips ---------- */
.context-chip-bar {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 6px 12px 2px;
  background: transparent;
  flex-shrink: 0;
}
.context-chip-bar[hidden] { display: none !important; }
.ctx-entity-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  min-width: 0;
}
.ctx-entity-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  max-width: calc(100% - 64px);
  padding: 2px 6px 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 500;
  color: var(--accent);
  background: var(--accent-soft);
  border: 1px solid var(--accent-border);
}
.ctx-entity-pill.is-full {
  max-width: 100%;
}
.ctx-entity-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ctx-entity-detach {
  width: 16px;
  height: 16px;
  padding: 0;
  border: none;
  border-radius: 999px;
  background: transparent;
  color: var(--accent);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  flex-shrink: 0;
}
.ctx-entity-detach:hover {
  background: rgba(37, 99, 235, 0.16);
}
.ctx-quick-toggle {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 22px;
  padding: 0 7px;
  border-radius: 999px;
  border: 1px solid var(--border-hairline);
  background: var(--bg-canvas);
  color: var(--text-muted);
  font-family: inherit;
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
  transition: border-color .14s ease, color .14s ease, background .14s ease;
}
.ctx-quick-toggle:hover,
.ctx-quick-toggle[aria-expanded="true"] {
  border-color: var(--accent-border);
  color: var(--accent);
  background: var(--accent-soft);
}
.ctx-quick-toggle .svg-ico {
  transition: transform .15s ease;
}
.ctx-quick-toggle[aria-expanded="true"] .svg-ico {
  transform: rotate(180deg);
}
.ctx-chip-row {
  display: flex;
  align-items: center;
  gap: 5px;
  overflow-x: auto;
  scrollbar-width: none;
  padding-bottom: 2px;
}
.ctx-chip-row::-webkit-scrollbar { display: none; }
.ctx-chip-btn {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 9px;
  border-radius: 999px;
  border: 1px solid var(--border-default);
  background: var(--bg-canvas);
  color: var(--text-secondary);
  font-family: inherit;
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: border-color .14s ease, color .14s ease, background .14s ease;
}
.ctx-chip-btn:hover:not(:disabled) {
  border-color: var(--accent-border);
  color: var(--accent);
  background: var(--accent-soft);
}
.ctx-chip-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
`;
