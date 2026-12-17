import {
  normalizeStreamSpeedMode,
  STREAM_SPEED_PRESETS,
  type StreamSpeedMode
} from "./constants.js";

const MAX_FRAME_DT_MS = 64;

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

/** Counts Unicode code points from a UTF-16 offset to the end of `str`. */
function countCodePointsFrom(str: string, startOffset: number): number {
  let count = 0;
  let i = startOffset;
  const len = str.length;
  while (i < len) {
    if (i + 1 < len && isHighSurrogate(str.charCodeAt(i)) && isLowSurrogate(str.charCodeAt(i + 1))) {
      i += 2;
    } else {
      i += 1;
    }
    count += 1;
  }
  return count;
}

/** Advances a UTF-16 offset forward by `codePoints` without splitting surrogate pairs. */
function advanceByCodePoints(str: string, startOffset: number, codePoints: number): number {
  let i = startOffset;
  let remaining = codePoints;
  const len = str.length;
  while (remaining > 0 && i < len) {
    if (i + 1 < len && isHighSurrogate(str.charCodeAt(i)) && isLowSurrogate(str.charCodeAt(i + 1))) {
      i += 2;
    } else {
      i += 1;
    }
    remaining -= 1;
  }
  return i;
}

export interface StreamSmoothStepResult {
  text: string;
  changed: boolean;
  pending: boolean;
  finished: boolean;
}

/**
 * Adaptive, Unicode-codepoint-safe streaming text reveal smoother.
 * Buffers bursty SSE deltas and advances the displayed prefix smoothly per animation frame:
 * - `gentle` / `standard`: steady baseline pacing with proportional catch-up when burst backlog grows.
 * - On `markDone()`, computes a smooth accelerated drain rate so the tail completes within `doneDrainMs`.
 * - `instant`: exposes incoming text immediately with zero queuing delay.
 */
export class AdaptiveStreamSmoother {
  private mode: StreamSpeedMode;
  private target = "";
  private revealedIndex = 0;
  private carry = 0;
  private done = false;
  private doneRateCps = 0;

  constructor(mode: StreamSpeedMode = "standard") {
    this.mode = normalizeStreamSpeedMode(mode);
  }

  getMode(): StreamSpeedMode {
    return this.mode;
  }

  setMode(mode: StreamSpeedMode): void {
    const next = normalizeStreamSpeedMode(mode);
    this.mode = next;
    if (this.done) {
      const preset = STREAM_SPEED_PRESETS[next];
      if (next === "instant" || preset.doneDrainMs <= 0) {
        this.doneRateCps = Infinity;
      } else {
        const remaining = countCodePointsFrom(this.target, this.revealedIndex);
        this.doneRateCps = Math.max(preset.baseCps, remaining / (preset.doneDrainMs / 1000));
      }
    }
  }

  getTargetText(): string {
    return this.target;
  }

  getRevealedText(): string {
    return this.revealedIndex >= this.target.length
      ? this.target
      : this.target.slice(0, this.revealedIndex);
  }

  hasPending(): boolean {
    return this.revealedIndex < this.target.length;
  }

  isDone(): boolean {
    return this.done;
  }

  isFinished(): boolean {
    return this.done && this.revealedIndex >= this.target.length;
  }

  push(delta: string): void {
    if (!delta) return;
    this.target += delta;
  }

  reset(): void {
    this.target = "";
    this.revealedIndex = 0;
    this.carry = 0;
    this.done = false;
    this.doneRateCps = 0;
  }

  markDone(finalText?: string): void {
    if (typeof finalText === "string") {
      const revealed = this.getRevealedText();
      if (finalText.startsWith(revealed)) {
        this.target = finalText;
      } else {
        this.target = finalText;
        this.revealedIndex = finalText.length;
        this.carry = 0;
      }
    }
    this.done = true;
    const preset = STREAM_SPEED_PRESETS[this.mode];
    if (this.mode === "instant" || preset.doneDrainMs <= 0) {
      this.revealedIndex = this.target.length;
      this.carry = 0;
      this.doneRateCps = Infinity;
      return;
    }
    const remaining = countCodePointsFrom(this.target, this.revealedIndex);
    this.doneRateCps =
      remaining > 0 ? Math.max(preset.baseCps, remaining / (preset.doneDrainMs / 1000)) : 0;
  }

  flushAll(): string {
    this.revealedIndex = this.target.length;
    this.carry = 0;
    return this.target;
  }

  step(rawDtMs: number): StreamSmoothStepResult {
    const prevIndex = this.revealedIndex;
    if (this.revealedIndex < this.target.length) {
      if (this.mode === "instant") {
        this.revealedIndex = this.target.length;
        this.carry = 0;
      } else {
        const dtMs = Number.isFinite(rawDtMs) ? Math.max(0, Math.min(MAX_FRAME_DT_MS, rawDtMs)) : 16;
        if (dtMs > 0) {
          const preset = STREAM_SPEED_PRESETS[this.mode];
          const remaining = countCodePointsFrom(this.target, this.revealedIndex);
          const cps = this.done
            ? Math.max(preset.baseCps, this.doneRateCps)
            : Math.min(
                preset.maxCps,
                preset.baseCps + Math.max(0, remaining - preset.comfortBuffer) * preset.catchUpFactor
              );
          this.carry += (cps * dtMs) / 1000;
          const take = Math.floor(this.carry);
          if (take > 0) {
            this.carry -= take;
            this.revealedIndex = advanceByCodePoints(this.target, this.revealedIndex, take);
            if (this.revealedIndex >= this.target.length) {
              this.carry = 0;
            }
          }
        }
      }
    } else {
      this.carry = 0;
    }

    const pending = this.revealedIndex < this.target.length;
    return {
      text: this.getRevealedText(),
      changed: this.revealedIndex !== prevIndex,
      pending,
      finished: this.done && !pending
    };
  }
}
