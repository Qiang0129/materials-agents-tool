import type { CanvasActionAccent } from "../shared/canvas-ops.js";
import { VISUAL_AFTER_FILL_DELAY_MS, VISUAL_STEP_DELAY_MS } from "../shared/visual-automation.js";
import { createIcon } from "./ui/icons.js";

const OVERLAY_ROOT_ID = "materials-agents-visual-overlay";

export type VisualHudTone = "running" | "ok" | "warn" | "aborted";
export type VisualActionAccent = CanvasActionAccent;

export interface VisualDragSpec {
  from: { x: number; y: number };
  to: { x: number; y: number };
  ghostLabel: string;
  hudLabel?: string;
  accent?: VisualActionAccent;
  dropGuideRect?: { top: number; left: number; width: number; height: number; mode?: "line" | "box" };
  durationMs?: number;
  onProgress?: (point: { x: number; y: number; progress: number }) => void;
}

export interface VisualTaskHandle {
  readonly signal: AbortSignal;
  readonly aborted: boolean;
  /** Sets the active semantic color theme (`add`=green, `delete`=red, `edit`=blue, `transform`=purple). */
  setAccent(accent: VisualActionAccent): void;
  /** Updates the floating HUD banner step text and counter. */
  step(label: string, detail?: string, accent?: VisualActionAccent): void;
  /** Smoothly scrolls `el` into view, paints an animated spotlight ring around it, and pauses for visual clarity. */
  spotlight(el: Element | null | undefined, label?: string, pauseMs?: number, accent?: VisualActionAccent): Promise<boolean>;
  /** Keeps/updates the spotlight ring on `el` after filling a value (without re-scrolling) so the user sees the result. */
  hold(el: Element | null | undefined, label?: string, pauseMs?: number, accent?: VisualActionAccent): Promise<boolean>;
  /** Animates a human-like virtual pointer + dragged widget pill along a curved arc from `from` to `to`. */
  drag(spec: VisualDragSpec): Promise<boolean>;
  /** Clears the spotlight ring without closing the HUD banner. */
  clearSpotlight(): void;
  /** Waits `ms` while respecting AbortSignal immediately. Returns false if aborted. */
  pause(ms?: number): Promise<boolean>;
  /** Marks the task finished with an auto-fading summary pill. */
  finish(tone: Exclude<VisualHudTone, "running">, message: string, autoHideMs?: number): void;
  /** Immediately removes both spotlight and HUD banner. */
  dispose(): void;
}

const OVERLAY_STYLES = `
:host {
  all: initial;
  position: fixed;
  inset: 0;
  z-index: 2147483645;
  pointer-events: none;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
  --vis-main: #2563eb;
  --vis-bright: #38bdf8;
  --vis-border: rgba(96, 165, 250, 0.58);
  --vis-soft: rgba(59, 130, 246, 0.08);
  --vis-ring: rgba(59, 130, 246, 0.24);
  --vis-glow: rgba(37, 99, 235, 0.30);
  --vis-pill-fg: #1e3a8a;
  --vis-pulse: rgba(56, 189, 248, 0.72);
  --vis-hud-halo: rgba(59, 130, 246, 0.18);
}
:host([data-accent="add"]) {
  --vis-main: #059669;
  --vis-bright: #34d399;
  --vis-border: rgba(52, 211, 153, 0.64);
  --vis-soft: rgba(16, 185, 129, 0.09);
  --vis-ring: rgba(16, 185, 129, 0.26);
  --vis-glow: rgba(5, 150, 105, 0.32);
  --vis-pill-fg: #065f46;
  --vis-pulse: rgba(52, 211, 153, 0.74);
  --vis-hud-halo: rgba(16, 185, 129, 0.18);
}
:host([data-accent="delete"]) {
  --vis-main: #dc2626;
  --vis-bright: #f87171;
  --vis-border: rgba(248, 113, 113, 0.70);
  --vis-soft: rgba(239, 68, 68, 0.10);
  --vis-ring: rgba(239, 68, 68, 0.28);
  --vis-glow: rgba(220, 38, 38, 0.34);
  --vis-pill-fg: #991b1b;
  --vis-pulse: rgba(248, 113, 113, 0.76);
  --vis-hud-halo: rgba(239, 68, 68, 0.20);
}
:host([data-accent="transform"]) {
  --vis-main: #7c3aed;
  --vis-bright: #a78bfa;
  --vis-border: rgba(167, 139, 250, 0.64);
  --vis-soft: rgba(139, 92, 246, 0.09);
  --vis-ring: rgba(139, 92, 246, 0.26);
  --vis-glow: rgba(124, 58, 237, 0.32);
  --vis-pill-fg: #5b21b6;
  --vis-pulse: rgba(167, 139, 250, 0.74);
  --vis-hud-halo: rgba(139, 92, 246, 0.18);
}
.hud-wrap {
  position: fixed;
  top: 14px;
  left: 50%;
  transform: translateX(-50%);
  max-width: min(560px, calc(100vw - 32px));
  pointer-events: auto;
  z-index: 2;
  transition: opacity 0.22s ease, transform 0.22s ease;
}
.hud-wrap.is-hiding {
  opacity: 0;
  transform: translateX(-50%) translateY(-8px);
}
.hud-card {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 12px 8px 13px;
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.92);
  color: #f8fafc;
  border: 1px solid var(--vis-border);
  box-shadow: 0 10px 30px rgba(15, 23, 42, 0.28), 0 0 0 3px var(--vis-hud-halo);
  backdrop-filter: blur(10px);
  font-size: 12.5px;
  line-height: 1.35;
  transition: border-color 0.18s ease, box-shadow 0.18s ease;
}
.hud-card.tone-ok {
  border-color: rgba(52, 211, 153, 0.65);
  box-shadow: 0 10px 28px rgba(6, 78, 59, 0.25), 0 0 0 3px rgba(16, 185, 129, 0.16);
}
.hud-card.tone-warn {
  border-color: rgba(251, 191, 36, 0.65);
  box-shadow: 0 10px 28px rgba(120, 53, 15, 0.25), 0 0 0 3px rgba(245, 158, 11, 0.16);
}
.hud-card.tone-aborted {
  border-color: rgba(248, 113, 113, 0.65);
  box-shadow: 0 10px 28px rgba(127, 29, 29, 0.25), 0 0 0 3px rgba(239, 68, 68, 0.16);
}
.hud-dot {
  width: 9px;
  height: 9px;
  border-radius: 999px;
  background: var(--vis-bright);
  flex-shrink: 0;
  box-shadow: 0 0 0 0 var(--vis-pulse);
  animation: mat-hud-pulse 1.35s infinite;
  transition: background-color 0.18s ease;
}
.hud-card.tone-ok .hud-dot {
  background: #34d399;
  animation: none;
  box-shadow: none;
}
.hud-card.tone-warn .hud-dot {
  background: #fbbf24;
  animation: none;
  box-shadow: none;
}
.hud-card.tone-aborted .hud-dot {
  background: #f87171;
  animation: none;
  box-shadow: none;
}
@keyframes mat-hud-pulse {
  0% { box-shadow: 0 0 0 0 var(--vis-pulse); }
  70% { box-shadow: 0 0 0 8px rgba(0, 0, 0, 0); }
  100% { box-shadow: 0 0 0 0 rgba(0, 0, 0, 0); }
}
.hud-body {
  display: flex;
  align-items: baseline;
  gap: 6px;
  min-width: 0;
  flex: 1;
}
.hud-title {
  font-weight: 600;
  color: #ffffff;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.hud-detail {
  color: #cbd5e1;
  font-size: 11.5px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.hud-detail:empty { display: none; }
.hud-stop {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 9px;
  border-radius: 999px;
  border: 1px solid rgba(248, 113, 113, 0.55);
  background: rgba(239, 68, 68, 0.18);
  color: #fecaca;
  font-family: inherit;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
  flex-shrink: 0;
  transition: background 0.14s ease, color 0.14s ease;
}
.hud-stop:hover {
  background: rgba(239, 68, 68, 0.35);
  color: #ffffff;
}
.hud-stop[hidden] { display: none !important; }

.spotlight-ring {
  position: fixed;
  pointer-events: none;
  border-radius: 8px;
  border: 2.5px solid var(--vis-main);
  background: var(--vis-soft);
  box-shadow: 0 0 0 4px var(--vis-ring), 0 8px 24px var(--vis-glow);
  transition: top 0.2s cubic-bezier(0.22, 1, 0.36, 1),
              left 0.2s cubic-bezier(0.22, 1, 0.36, 1),
              width 0.2s cubic-bezier(0.22, 1, 0.36, 1),
              height 0.2s cubic-bezier(0.22, 1, 0.36, 1),
              border-color 0.16s ease,
              background-color 0.16s ease,
              box-shadow 0.16s ease,
              opacity 0.18s ease;
  z-index: 1;
}
.spotlight-ring[hidden] { display: none !important; }
.spotlight-tag {
  position: absolute;
  top: -24px;
  left: 0;
  padding: 2px 8px;
  border-radius: 6px;
  background: var(--vis-main);
  color: #ffffff;
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
  max-width: 280px;
  overflow: hidden;
  text-overflow: ellipsis;
  box-shadow: 0 4px 12px var(--vis-glow);
  transition: background-color 0.16s ease;
}
.spotlight-tag:empty { display: none; }

.drag-drop-guide {
  position: fixed;
  pointer-events: none;
  z-index: 1;
  transition: opacity 0.14s ease;
}
.drag-drop-guide[hidden] { display: none !important; }
.drag-drop-guide.mode-box {
  border-radius: 10px;
  border: 2px dashed var(--vis-main);
  background: var(--vis-soft);
  box-shadow: 0 0 0 3px var(--vis-ring);
}
.drag-drop-guide.mode-line {
  height: 3px !important;
  border-radius: 999px;
  background: var(--vis-main);
  box-shadow: 0 0 0 3px var(--vis-ring), 0 2px 10px var(--vis-glow);
}
.drag-drop-guide.mode-line::before,
.drag-drop-guide.mode-line::after {
  content: "";
  position: absolute;
  top: -3px;
  width: 9px;
  height: 9px;
  border-radius: 999px;
  background: var(--vis-main);
  box-shadow: 0 0 0 2px #ffffff;
}
.drag-drop-guide.mode-line::before { left: -4px; }
.drag-drop-guide.mode-line::after { right: -4px; }

.drag-ghost-cursor {
  position: fixed;
  top: 0;
  left: 0;
  pointer-events: none;
  z-index: 3;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  will-change: transform, opacity;
  transition: opacity 0.14s ease;
}
.drag-ghost-cursor[hidden] { display: none !important; }
.drag-pointer-dot {
  width: 18px;
  height: 18px;
  border-radius: 999px;
  background: var(--vis-main);
  border: 2px solid #ffffff;
  box-shadow: 0 4px 14px var(--vis-glow), 0 0 0 4px var(--vis-ring);
  display: inline-grid;
  place-items: center;
  color: #ffffff;
  flex-shrink: 0;
}
.drag-ghost-pill {
  padding: 5px 11px;
  border-radius: 9px;
  background: rgba(255, 255, 255, 0.97);
  color: var(--vis-pill-fg);
  border: 1.5px solid var(--vis-main);
  box-shadow: 0 10px 26px -4px var(--vis-glow), 0 2px 8px rgba(15, 23, 42, 0.12);
  font-size: 12px;
  font-weight: 700;
  white-space: nowrap;
  max-width: 240px;
  overflow: hidden;
  text-overflow: ellipsis;
}
`;

interface ActiveVisualOverlayState {
  host: HTMLElement;
  shadow: ShadowRoot;
  hudWrap: HTMLElement;
  hudCard: HTMLElement;
  hudTitle: HTMLElement;
  hudDetail: HTMLElement;
  hudStopBtn: HTMLButtonElement;
  ring: HTMLElement;
  ringTag: HTMLElement;
  dragGuide: HTMLElement;
  dragGhost: HTMLElement;
  dragGhostPill: HTMLElement;
  targetEl: Element | null;
  hideTimer: ReturnType<typeof setTimeout> | null;
  fadeTimer: ReturnType<typeof setTimeout> | null;
  repositionRaf: number | null;
  activeController: AbortController | null;
  activeTaskToken: number;
  cleanupListeners: (() => void) | null;
}

let overlayState: ActiveVisualOverlayState | null = null;
let taskSeq = 0;

function computeClippedSpotlightBox(el: Element): { top: number; left: number; width: number; height: number } | null {
  if (!el.isConnected) return null;
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 && rect.height <= 0) return null;
  const vw = window.innerWidth || 1280;
  const vh = window.innerHeight || 800;

  // Clip against viewport and any enclosing dialog scroll body so the blue ring never clamps
  // to top: 2px or bleeds outside a modal when scrolling.
  let clipTop = 2;
  let clipLeft = 2;
  let clipRight = vw - 2;
  let clipBottom = vh - 2;
  const dialogBody = el.closest?.(".el-dialog__body, .el-overlay-dialog");
  if (dialogBody && dialogBody !== el) {
    const dRect = dialogBody.getBoundingClientRect();
    if (dRect.width > 0 && dRect.height > 0) {
      clipTop = Math.max(clipTop, dRect.top);
      clipLeft = Math.max(clipLeft, dRect.left);
      clipRight = Math.min(clipRight, dRect.right);
      clipBottom = Math.min(clipBottom, dRect.bottom);
    }
  }

  if (rect.bottom <= clipTop || rect.top >= clipBottom || rect.right <= clipLeft || rect.left >= clipRight) {
    return null;
  }
  const pad = 4;
  const top = Math.max(clipTop, Math.round(rect.top - pad));
  const left = Math.max(clipLeft, Math.round(rect.left - pad));
  const right = Math.min(clipRight, Math.round(rect.right + pad));
  const bottom = Math.min(clipBottom, Math.round(rect.bottom + pad));
  const width = Math.max(0, right - left);
  const height = Math.max(0, bottom - top);
  if (width < 8 || height < 8) return null;
  return { top, left, width: Math.max(20, width), height: Math.max(20, height) };
}

function ensureOverlay(): ActiveVisualOverlayState {
  if (overlayState && overlayState.host.isConnected) {
    return overlayState;
  }
  if (overlayState) {
    overlayState.cleanupListeners?.();
    if (overlayState.repositionRaf !== null) {
      cancelAnimationFrame(overlayState.repositionRaf);
    }
    if (overlayState.hideTimer) {
      clearTimeout(overlayState.hideTimer);
    }
    overlayState = null;
  }
  document.getElementById(OVERLAY_ROOT_ID)?.remove();

  const host = document.createElement("div");
  host.id = OVERLAY_ROOT_ID;
  const shadow = host.attachShadow({ mode: "open" });

  const style = document.createElement("style");
  style.textContent = OVERLAY_STYLES;
  shadow.appendChild(style);

  const ring = document.createElement("div");
  ring.className = "spotlight-ring";
  ring.hidden = true;
  const ringTag = document.createElement("div");
  ringTag.className = "spotlight-tag";
  ring.appendChild(ringTag);

  const dragGuide = document.createElement("div");
  dragGuide.className = "drag-drop-guide mode-box";
  dragGuide.hidden = true;

  const dragGhost = document.createElement("div");
  dragGhost.className = "drag-ghost-cursor";
  dragGhost.hidden = true;
  const pointerDot = document.createElement("span");
  pointerDot.className = "drag-pointer-dot";
  pointerDot.appendChild(createIcon("sparkles", 10));
  const dragGhostPill = document.createElement("span");
  dragGhostPill.className = "drag-ghost-pill";
  dragGhost.append(pointerDot, dragGhostPill);

  const hudWrap = document.createElement("div");
  hudWrap.className = "hud-wrap";
  hudWrap.hidden = true;
  const hudCard = document.createElement("div");
  hudCard.className = "hud-card";
  const dot = document.createElement("span");
  dot.className = "hud-dot";
  const body = document.createElement("div");
  body.className = "hud-body";
  const hudTitle = document.createElement("span");
  hudTitle.className = "hud-title";
  const hudDetail = document.createElement("span");
  hudDetail.className = "hud-detail";
  body.append(hudTitle, hudDetail);

  const hudStopBtn = document.createElement("button");
  hudStopBtn.type = "button";
  hudStopBtn.className = "hud-stop";
  hudStopBtn.append(createIcon("square-stop", 11), document.createTextNode("停止操作"));

  hudCard.append(dot, body, hudStopBtn);
  hudWrap.appendChild(hudCard);
  shadow.append(dragGuide, ring, dragGhost, hudWrap);
  document.documentElement.appendChild(host);

  const state: ActiveVisualOverlayState = {
    host,
    shadow,
    hudWrap,
    hudCard,
    hudTitle,
    hudDetail,
    hudStopBtn,
    ring,
    ringTag,
    dragGuide,
    dragGhost,
    dragGhostPill,
    targetEl: null,
    hideTimer: null,
    fadeTimer: null,
    repositionRaf: null,
    activeController: null,
    activeTaskToken: 0,
    cleanupListeners: null
  };

  const syncRingGeometry = () => {
    state.repositionRaf = null;
    if (state.ring.hidden) return;
    if (!state.targetEl || !state.targetEl.isConnected) {
      state.targetEl = null;
      state.ring.hidden = true;
      return;
    }
    const box = computeClippedSpotlightBox(state.targetEl);
    if (!box) {
      state.ring.hidden = true;
      return;
    }
    state.ring.style.top = `${box.top}px`;
    state.ring.style.left = `${box.left}px`;
    state.ring.style.width = `${box.width}px`;
    state.ring.style.height = `${box.height}px`;
    state.ringTag.style.top = box.top < 28 ? `${box.height + 4}px` : "-24px";
  };

  const scheduleSync = () => {
    if (!state.targetEl || state.ring.hidden || state.repositionRaf !== null) return;
    state.repositionRaf = requestAnimationFrame(syncRingGeometry);
  };

  window.addEventListener("scroll", scheduleSync, true);
  window.addEventListener("resize", scheduleSync, { passive: true });
  state.cleanupListeners = () => {
    window.removeEventListener("scroll", scheduleSync, true);
    window.removeEventListener("resize", scheduleSync);
  };

  const clearHudTimers = () => {
    if (state.hideTimer) {
      clearTimeout(state.hideTimer);
      state.hideTimer = null;
    }
    if (state.fadeTimer) {
      clearTimeout(state.fadeTimer);
      state.fadeTimer = null;
    }
  };

  hudStopBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    if (state.activeController && !state.activeController.signal.aborted) {
      const stopToken = state.activeTaskToken;
      state.activeController.abort();
      state.targetEl = null;
      state.ring.hidden = true;
      state.dragGuide.hidden = true;
      state.dragGhost.hidden = true;
      state.hudCard.className = "hud-card tone-aborted";
      state.hudTitle.textContent = "已停止页面自动操作";
      state.hudDetail.textContent = "未继续执行后续写入或提交";
      state.hudStopBtn.hidden = true;
      clearHudTimers();
      state.hideTimer = setTimeout(() => {
        if (state.activeTaskToken !== stopToken) return;
        state.hudWrap.classList.add("is-hiding");
        state.fadeTimer = setTimeout(() => {
          if (state.activeTaskToken === stopToken && state.hudWrap.classList.contains("is-hiding")) {
            state.hudWrap.hidden = true;
            state.hudWrap.classList.remove("is-hiding");
          }
        }, 220);
      }, 2200);
    }
  });

  overlayState = state;
  return state;
}

function positionRingNow(st: ActiveVisualOverlayState, el: Element, label?: string): void {
  const box = computeClippedSpotlightBox(el);
  if (!box) {
    st.targetEl = null;
    st.ring.hidden = true;
    return;
  }
  st.targetEl = el;
  st.ring.style.top = `${box.top}px`;
  st.ring.style.left = `${box.left}px`;
  st.ring.style.width = `${box.width}px`;
  st.ring.style.height = `${box.height}px`;
  st.ringTag.textContent = label || "";
  st.ringTag.style.top = box.top < 28 ? `${box.height + 4}px` : "-24px";
  st.ring.hidden = false;
}

function abortableSleep(ms: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  if (ms <= 0) return Promise.resolve(true);
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve(true);
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Starts a visual automation session with a top Action HUD Banner, stop button,
 * and animated spotlight ring that never modifies or pollutes host page DOM.
 */
export function beginVisualAutomationTask(initialTitle: string, initialDetail = ""): VisualTaskHandle {
  const st = ensureOverlay();
  if (st.activeController && !st.activeController.signal.aborted) {
    st.activeController.abort();
  }
  if (st.hideTimer) {
    clearTimeout(st.hideTimer);
    st.hideTimer = null;
  }
  if (st.fadeTimer) {
    clearTimeout(st.fadeTimer);
    st.fadeTimer = null;
  }

  const token = ++taskSeq;
  const controller = new AbortController();
  st.activeTaskToken = token;
  st.activeController = controller;
  st.targetEl = null;
  st.ring.hidden = true;
  st.dragGuide.hidden = true;
  st.dragGhost.hidden = true;
  st.hudWrap.classList.remove("is-hiding");
  st.hudWrap.hidden = false;
  st.hudCard.className = "hud-card";
  st.hudTitle.textContent = initialTitle;
  st.hudDetail.textContent = initialDetail;
  st.hudStopBtn.hidden = false;

  const applyAccent = (accent: VisualActionAccent) => {
    st.host.dataset.accent = accent;
    st.host.setAttribute?.("data-accent", accent);
    st.hudCard.dataset.accent = accent;
    st.ring.dataset.accent = accent;
    st.dragGhost.dataset.accent = accent;
    st.dragGuide.dataset.accent = accent;
  };
  applyAccent("edit");

  const isCurrent = () => st.activeTaskToken === token;

  return {
    get signal() {
      return controller.signal;
    },
    get aborted() {
      return controller.signal.aborted;
    },
    setAccent(accent: VisualActionAccent) {
      if (!isCurrent() || controller.signal.aborted) return;
      applyAccent(accent);
    },
    step(label: string, detail = "", accent?: VisualActionAccent) {
      if (!isCurrent() || controller.signal.aborted) return;
      if (accent) applyAccent(accent);
      st.hudCard.className = "hud-card";
      st.hudTitle.textContent = label;
      st.hudDetail.textContent = detail;
      st.hudWrap.hidden = false;
      st.hudWrap.classList.remove("is-hiding");
    },
    async spotlight(
      el: Element | null | undefined,
      label?: string,
      pauseMs = VISUAL_STEP_DELAY_MS,
      accent?: VisualActionAccent
    ): Promise<boolean> {
      if (!isCurrent() || controller.signal.aborted) return false;
      if (accent) applyAccent(accent);
      if (label) {
        st.hudTitle.textContent = label;
      }
      if (!el || !el.isConnected) {
        st.targetEl = null;
        st.ring.hidden = true;
        return abortableSleep(Math.min(pauseMs, 140), controller.signal);
      }
      try {
        (el as HTMLElement).scrollIntoView?.({ behavior: "smooth", block: "center", inline: "nearest" });
      } catch {
        // ignore scrollIntoView failure
      }
      if (!(await abortableSleep(110, controller.signal))) return false;
      if (!isCurrent() || !el.isConnected) {
        if (isCurrent()) {
          st.targetEl = null;
          st.ring.hidden = true;
        }
        return !controller.signal.aborted;
      }
      positionRingNow(st, el, label);
      return abortableSleep(pauseMs, controller.signal);
    },
    async hold(
      el: Element | null | undefined,
      label?: string,
      pauseMs = VISUAL_AFTER_FILL_DELAY_MS,
      accent?: VisualActionAccent
    ): Promise<boolean> {
      if (!isCurrent() || controller.signal.aborted) return false;
      if (accent) applyAccent(accent);
      if (label) {
        st.hudTitle.textContent = label;
      }
      if (el && el.isConnected) {
        positionRingNow(st, el, label);
      } else {
        st.targetEl = null;
        st.ring.hidden = true;
      }
      return abortableSleep(pauseMs, controller.signal);
    },
    async drag(spec: VisualDragSpec): Promise<boolean> {
      if (!isCurrent() || controller.signal.aborted) return false;
      if (spec.accent) applyAccent(spec.accent);
      if (spec.hudLabel) {
        st.hudTitle.textContent = spec.hudLabel;
      }
      st.targetEl = null;
      st.ring.hidden = true;

      if (spec.dropGuideRect) {
        const mode = spec.dropGuideRect.mode === "line" ? "line" : "box";
        st.dragGuide.className = `drag-drop-guide mode-${mode}`;
        st.dragGuide.style.top = `${Math.round(spec.dropGuideRect.top)}px`;
        st.dragGuide.style.left = `${Math.round(spec.dropGuideRect.left)}px`;
        st.dragGuide.style.width = `${Math.max(24, Math.round(spec.dropGuideRect.width))}px`;
        st.dragGuide.style.height = `${Math.max(3, Math.round(spec.dropGuideRect.height))}px`;
        st.dragGuide.hidden = false;
      } else {
        st.dragGuide.hidden = true;
      }

      const sx = spec.from.x;
      const sy = spec.from.y;
      const ex = spec.to.x;
      const ey = spec.to.y;
      const dx = ex - sx;
      const dy = ey - sy;
      const dist = Math.hypot(dx, dy);
      // Gentle curved control point so pointer flight feels natural and human-like
      const arcOffset = Math.min(90, Math.max(24, dist * 0.18));
      const cx = (sx + ex) / 2 + (dx >= 0 ? -arcOffset * 0.45 : arcOffset * 0.45);
      const cy = Math.min(sy, ey) - arcOffset * 0.35 + Math.abs(dy) * 0.25;

      const setGhostPos = (x: number, y: number, scale = 1) => {
        st.dragGhost.style.transform = `translate3d(${Math.round(x - 9)}px, ${Math.round(y - 9)}px, 0) scale(${scale})`;
      };

      st.dragGhostPill.textContent = spec.ghostLabel || "拖拽组件";
      setGhostPos(sx, sy, 0.94);
      st.dragGhost.hidden = false;

      const cleanupDragVisuals = () => {
        if (!isCurrent()) return;
        st.dragGhost.hidden = true;
        st.dragGuide.hidden = true;
      };

      // Brief pickup beat so user sees which palette widget was grabbed
      if (!(await abortableSleep(95, controller.signal))) {
        cleanupDragVisuals();
        return false;
      }
      if (!isCurrent()) return false;

      const durationMs = Math.max(180, Math.min(1400, spec.durationMs ?? 560));

      // Background-tab safe animation loop (rAF when visible, setTimeout when hidden)
      const finished = await new Promise<boolean>((resolve) => {
        if (controller.signal.aborted || !isCurrent()) {
          resolve(false);
          return;
        }
        const started = performance.now();
        let rafId: number | null = null;
        let timerId: ReturnType<typeof setTimeout> | null = null;
        let done = false;

        const finishAnim = (ok: boolean) => {
          if (done) return;
          done = true;
          if (rafId !== null) cancelAnimationFrame(rafId);
          if (timerId !== null) clearTimeout(timerId);
          controller.signal.removeEventListener("abort", onAbort);
          resolve(ok);
        };
        const onAbort = () => finishAnim(false);
        controller.signal.addEventListener("abort", onAbort, { once: true });

        const tick = () => {
          if (done || controller.signal.aborted || !isCurrent()) {
            finishAnim(false);
            return;
          }
          const rawT = Math.min(1, (performance.now() - started) / durationMs);
          // Smooth cubic easeInOut
          const t = rawT < 0.5 ? 4 * rawT * rawT * rawT : 1 - Math.pow(-2 * rawT + 2, 3) / 2;
          const inv = 1 - t;
          const x = inv * inv * sx + 2 * inv * t * cx + t * t * ex;
          const y = inv * inv * sy + 2 * inv * t * cy + t * t * ey;
          setGhostPos(x, y, 1 + 0.04 * Math.sin(Math.PI * t));
          try {
            spec.onProgress?.({ x, y, progress: rawT });
          } catch {
            // ignore progress callback error
          }
          if (rawT >= 1) {
            finishAnim(true);
            return;
          }
          if (typeof document !== "undefined" && document.hidden) {
            timerId = setTimeout(tick, 32);
          } else if (typeof requestAnimationFrame === "function") {
            rafId = requestAnimationFrame(tick);
          } else {
            timerId = setTimeout(tick, 16);
          }
        };

        if (typeof document !== "undefined" && document.hidden) {
          timerId = setTimeout(tick, 32);
        } else if (typeof requestAnimationFrame === "function") {
          rafId = requestAnimationFrame(tick);
        } else {
          timerId = setTimeout(tick, 16);
        }
      });

      if (!finished || !isCurrent() || controller.signal.aborted) {
        cleanupDragVisuals();
        return false;
      }

      // Brief settle beat right at drop target
      if (!(await abortableSleep(110, controller.signal))) {
        cleanupDragVisuals();
        return false;
      }
      cleanupDragVisuals();
      return !controller.signal.aborted && isCurrent();
    },
    clearSpotlight() {
      if (!isCurrent()) return;
      st.targetEl = null;
      st.ring.hidden = true;
      st.dragGuide.hidden = true;
      st.dragGhost.hidden = true;
    },
    pause(ms = VISUAL_STEP_DELAY_MS) {
      return abortableSleep(ms, controller.signal);
    },
    finish(tone: Exclude<VisualHudTone, "running">, message: string, autoHideMs = 2600) {
      if (!isCurrent()) return;
      st.targetEl = null;
      st.ring.hidden = true;
      st.dragGuide.hidden = true;
      st.dragGhost.hidden = true;
      st.hudStopBtn.hidden = true;
      st.hudWrap.classList.remove("is-hiding");
      st.hudWrap.hidden = false;
      st.hudCard.className = `hud-card tone-${tone}`;
      st.hudTitle.textContent = message;
      st.hudDetail.textContent = "";
      if (st.hideTimer) clearTimeout(st.hideTimer);
      if (st.fadeTimer) clearTimeout(st.fadeTimer);
      st.hideTimer = setTimeout(() => {
        if (!isCurrent()) return;
        st.hudWrap.classList.add("is-hiding");
        st.fadeTimer = setTimeout(() => {
          if (isCurrent() && st.hudWrap.classList.contains("is-hiding")) {
            st.hudWrap.hidden = true;
            st.hudWrap.classList.remove("is-hiding");
          }
        }, 220);
      }, autoHideMs);
    },
    dispose() {
      if (!isCurrent()) return;
      if (!controller.signal.aborted) controller.abort();
      if (st.hideTimer) {
        clearTimeout(st.hideTimer);
        st.hideTimer = null;
      }
      if (st.fadeTimer) {
        clearTimeout(st.fadeTimer);
        st.fadeTimer = null;
      }
      st.targetEl = null;
      st.ring.hidden = true;
      st.dragGuide.hidden = true;
      st.dragGhost.hidden = true;
      st.hudWrap.hidden = true;
      st.hudWrap.classList.remove("is-hiding");
    }
  };
}

/**
 * Convenience toast-style top HUD notice for instant transitions (e.g., navigation complete).
 * Never aborts or clobbers an actively running visual automation task.
 */
export function showVisualHudNotice(
  tone: Exclude<VisualHudTone, "running">,
  message: string,
  autoHideMs = 2200
): void {
  const st = ensureOverlay();
  // Do NOT abort or hijack the HUD while a real visual automation task is actively running!
  if (st.activeController && !st.activeController.signal.aborted && !st.hudStopBtn.hidden) {
    return;
  }
  const noticeToken = ++taskSeq;
  st.activeTaskToken = noticeToken;
  if (st.hideTimer) {
    clearTimeout(st.hideTimer);
    st.hideTimer = null;
  }
  if (st.fadeTimer) {
    clearTimeout(st.fadeTimer);
    st.fadeTimer = null;
  }
  st.targetEl = null;
  st.ring.hidden = true;
  st.hudStopBtn.hidden = true;
  st.hudWrap.classList.remove("is-hiding");
  st.hudWrap.hidden = false;
  st.hudCard.className = `hud-card tone-${tone}`;
  st.hudTitle.textContent = message;
  st.hudDetail.textContent = "";
  st.hideTimer = setTimeout(() => {
    if (st.activeTaskToken !== noticeToken) return;
    st.hudWrap.classList.add("is-hiding");
    st.fadeTimer = setTimeout(() => {
      if (st.activeTaskToken === noticeToken && st.hudWrap.classList.contains("is-hiding")) {
        st.hudWrap.hidden = true;
        st.hudWrap.classList.remove("is-hiding");
      }
    }, 220);
  }, autoHideMs);
}
