import type {
  UserClarificationAnswerRecord,
  UserClarificationQuestion
} from "../../shared/constants.js";
import { createIcon, type IconName } from "./icons.js";

export type InlineConfirmTone = "primary" | "warn" | "danger" | "info";

export interface InlineChoiceDetail {
  label: string;
  value: string;
}

export interface InlineChoiceOption<T> {
  value: T;
  label: string;
  description?: string;
  recommended?: boolean;
  tone?: "primary" | "danger" | "default";
}

export interface InlineChoiceSpec<T> {
  title: string;
  badge?: string;
  tone?: InlineConfirmTone;
  description?: string;
  details?: InlineChoiceDetail[];
  footnote?: string;
  options: InlineChoiceOption<T>[];
  cancelValue: T;
}

export interface InlineNoticeSpec {
  title: string;
  description: string;
  tone?: InlineConfirmTone;
  ackLabel?: string;
}

export interface InlineClarificationSpec {
  promptId: string;
  title: string;
  questions: UserClarificationQuestion[];
  initialAnswers?: UserClarificationAnswerRecord[];
}

export type InlineClarificationOutcome =
  | {
      status: "submitted";
      answers: UserClarificationAnswerRecord[];
    }
  | {
      status: "dismissed";
      reason: "close" | "superseded" | "composer";
      draftAnswers: UserClarificationAnswerRecord[];
    };

export type InlineDockMode = "none" | "confirm" | "clarify";

export interface InlineConfirmDockController {
  ask<T>(spec: InlineChoiceSpec<T>): Promise<T>;
  notice(spec: InlineNoticeSpec): Promise<void>;
  askQuestions(spec: InlineClarificationSpec): Promise<InlineClarificationOutcome>;
  /** Dismisses the active prompt with its cancel value. Returns true if a prompt was open. */
  dismiss(): boolean;
  /** Dismisses ONLY an active clarification wizard (never clobbers L2 safety confirmations). */
  dismissClarification(reason?: "close" | "composer" | "superseded"): boolean;
  isOpen(): boolean;
  getActiveMode(): InlineDockMode;
  getActivePromptId(): string | null;
}

const TONE_ICON: Record<InlineConfirmTone, IconName> = {
  primary: "shield-check",
  warn: "alert-triangle",
  danger: "alert-triangle",
  info: "info"
};

interface QuestionStepDraft {
  selected: string[];
  customActive: boolean;
  customText: string;
  skipped: boolean;
}

function buildAnswerRecords(
  questions: UserClarificationQuestion[],
  drafts: QuestionStepDraft[]
): UserClarificationAnswerRecord[] {
  return questions.map((q, idx) => {
    const d = drafts[idx];
    const custom = d.customActive ? d.customText.trim() : "";
    const selected = [...d.selected];
    const hasValue = selected.length > 0 || custom.length > 0;
    return {
      questionId: q.id,
      question: q.question,
      selectedOptions: selected,
      ...(custom ? { customText: custom } : {}),
      ...(!hasValue && d.skipped ? { skipped: true } : {})
    };
  });
}

function stepHasAnswer(d: QuestionStepDraft): boolean {
  return d.selected.length > 0 || (d.customActive && d.customText.trim().length > 0);
}

/**
 * Antigravity-style interactive dock rendered strictly inside the extension Shadow DOM
 * directly above the composer card. Supports:
 * 1) L2 safety confirmations & notices (`ask` / `notice`) — always highest priority;
 * 2) Multi-step agent clarification quizzes (`askQuestions`) — single/multi-select + custom "其他" input.
 */
export function createInlineConfirmDock(container: HTMLElement): InlineConfirmDockController {
  let activeMode: InlineDockMode = "none";
  let activePromptId: string | null = null;
  let cancelActive: ((reason?: "close" | "composer" | "superseded") => void) | null = null;

  const dismissInternal = (reason: "close" | "composer" | "superseded" = "close"): boolean => {
    if (!cancelActive) return false;
    const fn = cancelActive;
    cancelActive = null;
    activeMode = "none";
    activePromptId = null;
    fn(reason);
    return true;
  };

  const dismiss = (): boolean => dismissInternal("close");

  const dismissClarification = (reason: "close" | "composer" | "superseded" = "close"): boolean => {
    if (activeMode !== "clarify") return false;
    return dismissInternal(reason);
  };

  const ask = <T,>(spec: InlineChoiceSpec<T>): Promise<T> => {
    // L2 safety confirmations always supersede any active clarification or older confirmation
    dismissInternal("superseded");

    return new Promise<T>((resolve) => {
      let settled = false;
      const finish = (value: T) => {
        if (settled) return;
        settled = true;
        cancelActive = null;
        activeMode = "none";
        activePromptId = null;
        container.hidden = true;
        container.replaceChildren();
        resolve(value);
      };

      activeMode = "confirm";
      activePromptId = null;
      cancelActive = () => finish(spec.cancelValue);
      const tone: InlineConfirmTone = spec.tone || "primary";

      const card = document.createElement("div");
      card.className = `ask-dock-card tone-${tone}`;

      const head = document.createElement("div");
      head.className = "ask-dock-head";
      const headLeft = document.createElement("div");
      headLeft.className = "ask-dock-head-left";
      headLeft.appendChild(createIcon(TONE_ICON[tone], 14, `svg-ico ask-dock-ico tone-${tone}`));
      const titleEl = document.createElement("strong");
      titleEl.className = "ask-dock-title";
      titleEl.textContent = spec.title;
      headLeft.appendChild(titleEl);
      if (spec.badge) {
        const badgeEl = document.createElement("span");
        badgeEl.className = `ask-dock-badge tone-${tone}`;
        badgeEl.textContent = spec.badge;
        headLeft.appendChild(badgeEl);
      }

      const closeBtn = document.createElement("button");
      closeBtn.type = "button";
      closeBtn.className = "ask-dock-close";
      closeBtn.title = "取消（Esc）";
      closeBtn.setAttribute("aria-label", "取消");
      closeBtn.appendChild(createIcon("x", 14));
      closeBtn.addEventListener("click", () => finish(spec.cancelValue));
      head.append(headLeft, closeBtn);
      card.appendChild(head);

      const hasDesc = Boolean(spec.description && spec.description.trim());
      const validDetails = (spec.details || []).filter((d) => d.label && d.value);
      const hasFoot = Boolean(spec.footnote && spec.footnote.trim());
      if (hasDesc || validDetails.length > 0 || hasFoot) {
        const scroll = document.createElement("div");
        scroll.className = "ask-dock-scroll";
        if (hasDesc) {
          const descEl = document.createElement("p");
          descEl.className = "ask-dock-desc";
          descEl.textContent = spec.description!.trim();
          scroll.appendChild(descEl);
        }
        if (validDetails.length > 0) {
          const dl = document.createElement("dl");
          dl.className = "ask-kv";
          for (const item of validDetails) {
            const row = document.createElement("div");
            row.className = "ask-kv-row";
            const dt = document.createElement("dt");
            dt.textContent = item.label;
            const dd = document.createElement("dd");
            dd.textContent = item.value;
            row.append(dt, dd);
            dl.appendChild(row);
          }
          scroll.appendChild(dl);
        }
        if (hasFoot) {
          const footEl = document.createElement("p");
          footEl.className = "ask-dock-footnote";
          footEl.textContent = spec.footnote!.trim();
          scroll.appendChild(footEl);
        }
        card.appendChild(scroll);
      }

      const optList = document.createElement("div");
      optList.className = "ask-dock-options";
      const optButtons: HTMLButtonElement[] = [];

      spec.options.forEach((opt, idx) => {
        const btn = document.createElement("button");
        btn.type = "button";
        const optTone = opt.tone || (opt.recommended ? "primary" : "default");
        btn.className = `ask-opt opt-${optTone}`;

        const num = document.createElement("span");
        num.className = "ask-opt-num";
        num.textContent = String(idx + 1);

        const body = document.createElement("span");
        body.className = "ask-opt-body";
        const labelRow = document.createElement("span");
        labelRow.className = "ask-opt-label-row";
        const labelEl = document.createElement("span");
        labelEl.className = "ask-opt-label";
        labelEl.textContent = opt.label;
        labelRow.appendChild(labelEl);
        if (opt.recommended) {
          const rec = document.createElement("span");
          rec.className = "ask-opt-rec";
          rec.textContent = "推荐";
          labelRow.appendChild(rec);
        }
        body.appendChild(labelRow);
        if (opt.description) {
          const dEl = document.createElement("span");
          dEl.className = "ask-opt-desc";
          dEl.textContent = opt.description;
          body.appendChild(dEl);
        }

        btn.append(num, body, createIcon("chevron-right", 13, "svg-ico ask-opt-arrow"));
        btn.addEventListener("click", () => finish(opt.value));
        btn.addEventListener("keydown", (ev) => {
          if (ev.key === "ArrowDown" && optButtons.length > 1) {
            ev.preventDefault();
            optButtons[(idx + 1) % optButtons.length].focus();
          } else if (ev.key === "ArrowUp" && optButtons.length > 1) {
            ev.preventDefault();
            optButtons[(idx - 1 + optButtons.length) % optButtons.length].focus();
          } else if (ev.key === "Escape") {
            ev.preventDefault();
            ev.stopPropagation();
            finish(spec.cancelValue);
          }
        });
        optButtons.push(btn);
        optList.appendChild(btn);
      });

      card.appendChild(optList);
      container.replaceChildren(card);
      container.hidden = false;

      if (optButtons[0]) {
        requestAnimationFrame(() => optButtons[0].focus({ preventScroll: true }));
      }
    });
  };

  const notice = async (spec: InlineNoticeSpec): Promise<void> => {
    await ask<boolean>({
      title: spec.title,
      tone: spec.tone || "info",
      description: spec.description,
      options: [{ value: true, label: spec.ackLabel || "我知道了", tone: "primary" }],
      cancelValue: true
    });
  };

  const askQuestions = (spec: InlineClarificationSpec): Promise<InlineClarificationOutcome> => {
    const questions = Array.isArray(spec.questions) ? spec.questions.filter((q) => q && q.options?.length > 0) : [];
    if (questions.length === 0) {
      return Promise.resolve({ status: "dismissed", reason: "close", draftAnswers: [] });
    }
    // Never interrupt an active L2 safety confirmation; leave the card reopenable in chat
    if (activeMode === "confirm") {
      return Promise.resolve({ status: "dismissed", reason: "superseded", draftAnswers: [] });
    }
    if (activeMode === "clarify") {
      dismissInternal("superseded");
    }

    return new Promise<InlineClarificationOutcome>((resolve) => {
      let settled = false;
      const initialById = new Map<string, UserClarificationAnswerRecord>();
      for (const a of spec.initialAnswers || []) {
        if (a?.questionId) initialById.set(a.questionId, a);
      }

      const drafts: QuestionStepDraft[] = questions.map((q) => {
        const init = initialById.get(q.id);
        const validLabels = new Set(q.options.map((o) => o.label));
        const selected = (init?.selectedOptions || []).filter((lbl) => validLabels.has(lbl));
        const customText = init?.customText?.trim() || "";
        return {
          selected,
          customActive: Boolean(customText),
          customText,
          skipped: Boolean(init?.skipped && selected.length === 0 && !customText)
        };
      });

      // Start at the first unanswered step (or 0 if all answered/unanswered)
      const firstUnanswered = drafts.findIndex((d) => !stepHasAnswer(d) && !d.skipped);
      let currentStep = firstUnanswered >= 0 ? firstUnanswered : 0;
      let validationTip = "";

      const finish = (outcome: InlineClarificationOutcome) => {
        if (settled) return;
        settled = true;
        cancelActive = null;
        activeMode = "none";
        activePromptId = null;
        container.hidden = true;
        container.replaceChildren();
        resolve(outcome);
      };

      activeMode = "clarify";
      activePromptId = spec.promptId;
      cancelActive = (reason = "close") =>
        finish({
          status: "dismissed",
          reason,
          draftAnswers: buildAnswerRecords(questions, drafts)
        });

      const trySubmitAll = () => {
        const anyAnswered = drafts.some(stepHasAnswer);
        if (!anyAnswered) {
          validationTip = "请至少选择一项或输入自定义内容后再提交";
          renderStep(false);
          return;
        }
        finish({
          status: "submitted",
          answers: buildAnswerRecords(questions, drafts)
        });
      };

      const advanceAfterStepAnswer = () => {
        validationTip = "";
        if (currentStep < questions.length - 1) {
          currentStep += 1;
          renderStep(true);
          return;
        }
        // On the last step: if an earlier step is still unanswered and not explicitly skipped, jump to it
        const missingIdx = drafts.findIndex((d, idx) => idx !== currentStep && !stepHasAnswer(d) && !d.skipped);
        if (missingIdx >= 0) {
          currentStep = missingIdx;
          renderStep(true);
          return;
        }
        trySubmitAll();
      };

      const renderStep = (autoFocusFirst: boolean) => {
        if (settled) return;
        const q = questions[currentStep];
        const draft = drafts[currentStep];
        const total = questions.length;
        const isLast = currentStep === total - 1;
        const allowCustom = q.allowCustom !== false;

        const card = document.createElement("div");
        card.className = "ask-dock-card ask-q-card tone-primary";
        card.dataset.promptId = spec.promptId;
        card.dataset.stepIndex = String(currentStep);

        /* Header */
        const head = document.createElement("div");
        head.className = "ask-dock-head";

        const headLeft = document.createElement("div");
        headLeft.className = "ask-dock-head-left";
        headLeft.appendChild(createIcon("sparkles", 14, "svg-ico ask-dock-ico tone-primary"));
        const titleEl = document.createElement("strong");
        titleEl.className = "ask-dock-title";
        titleEl.textContent = spec.title || "请确认以下需求";
        headLeft.appendChild(titleEl);

        const modeBadge = document.createElement("span");
        modeBadge.className = "ask-dock-badge tone-primary";
        modeBadge.textContent = q.multiSelect ? "多选" : "单选";
        headLeft.appendChild(modeBadge);

        const headRight = document.createElement("div");
        headRight.className = "ask-q-head-right";

        if (total > 1) {
          const pager = document.createElement("div");
          pager.className = "ask-q-stepper";
          pager.setAttribute("role", "tablist");
          pager.setAttribute("aria-label", "问题进度");

          questions.forEach((item, idx) => {
            const dot = document.createElement("button");
            dot.type = "button";
            const dState = drafts[idx];
            const answered = stepHasAnswer(dState);
            dot.className = `ask-q-dot${idx === currentStep ? " is-current" : ""}${answered ? " is-answered" : ""}${
              !answered && dState.skipped ? " is-skipped" : ""
            }`;
            dot.title = `第 ${idx + 1} 题：${item.question}`;
            dot.setAttribute("aria-label", `切换到第 ${idx + 1} 题`);
            dot.textContent = String(idx + 1);
            dot.addEventListener("click", () => {
              validationTip = "";
              currentStep = idx;
              renderStep(true);
            });
            pager.appendChild(dot);
          });

          const countEl = document.createElement("span");
          countEl.className = "ask-q-counter";
          countEl.textContent = `${currentStep + 1}/${total}`;
          headRight.append(pager, countEl);
        }

        const closeBtn = document.createElement("button");
        closeBtn.type = "button";
        closeBtn.className = "ask-dock-close";
        closeBtn.title = "收起，稍后可在消息中重新打开（Esc）";
        closeBtn.setAttribute("aria-label", "收起选择面板");
        closeBtn.appendChild(createIcon("x", 14));
        closeBtn.addEventListener("click", () =>
          finish({
            status: "dismissed",
            reason: "close",
            draftAnswers: buildAnswerRecords(questions, drafts)
          })
        );
        headRight.appendChild(closeBtn);

        head.append(headLeft, headRight);
        card.appendChild(head);

        /* Question prompt */
        const promptBox = document.createElement("div");
        promptBox.className = "ask-q-prompt";
        const qTitle = document.createElement("div");
        qTitle.className = "ask-q-title";
        qTitle.textContent = q.question;
        promptBox.appendChild(qTitle);
        if (q.hint) {
          const qHint = document.createElement("div");
          qHint.className = "ask-q-hint";
          qHint.textContent = q.hint;
          promptBox.appendChild(qHint);
        }
        card.appendChild(promptBox);

        /* Options list */
        const optList = document.createElement("div");
        optList.className = "ask-dock-options ask-q-options";
        const optButtons: HTMLButtonElement[] = [];

        q.options.forEach((opt, idx) => {
          const isSelected = draft.selected.includes(opt.label);
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = `ask-opt ask-q-opt${isSelected ? " is-selected" : ""}${
            !isSelected && opt.recommended ? " is-recommended" : ""
          }`;
          btn.setAttribute("aria-pressed", isSelected ? "true" : "false");

          const badge = document.createElement("span");
          badge.className = q.multiSelect ? "ask-q-check" : "ask-opt-num";
          if (q.multiSelect) {
            if (isSelected) {
              badge.appendChild(createIcon("check", 11));
            }
          } else {
            badge.textContent = String(idx + 1);
          }

          const body = document.createElement("span");
          body.className = "ask-opt-body";
          const labelRow = document.createElement("span");
          labelRow.className = "ask-opt-label-row";
          const labelEl = document.createElement("span");
          labelEl.className = "ask-opt-label";
          labelEl.textContent = opt.label;
          labelRow.appendChild(labelEl);
          if (opt.recommended) {
            const rec = document.createElement("span");
            rec.className = "ask-opt-rec";
            rec.textContent = "推荐";
            labelRow.appendChild(rec);
          }
          body.appendChild(labelRow);
          if (opt.description) {
            const dEl = document.createElement("span");
            dEl.className = "ask-opt-desc";
            dEl.textContent = opt.description;
            body.appendChild(dEl);
          }

          const rightIcon = isSelected
            ? createIcon("check", 13, "svg-ico ask-q-picked-ico")
            : createIcon("chevron-right", 13, "svg-ico ask-opt-arrow");

          btn.append(badge, body, rightIcon);
          btn.addEventListener("click", () => {
            validationTip = "";
            draft.skipped = false;
            if (q.multiSelect) {
              const pos = draft.selected.indexOf(opt.label);
              if (pos >= 0) {
                draft.selected.splice(pos, 1);
              } else {
                draft.selected.push(opt.label);
              }
              renderStep(false);
            } else {
              draft.selected = [opt.label];
              draft.customActive = false;
              draft.customText = "";
              advanceAfterStepAnswer();
            }
          });
          optButtons.push(btn);
          optList.appendChild(btn);
        });

        /* Built-in "其他（自定义输入）" option */
        let customInputEl: HTMLInputElement | null = null;
        if (allowCustom) {
          const customIdx = q.options.length;
          const customWrap = document.createElement("div");
          customWrap.className = `ask-q-custom-wrap${draft.customActive ? " is-active" : ""}`;

          const customBtn = document.createElement("button");
          customBtn.type = "button";
          customBtn.className = `ask-opt ask-q-opt ask-q-other-btn${draft.customActive ? " is-selected" : ""}`;
          customBtn.setAttribute("aria-pressed", draft.customActive ? "true" : "false");

          const otherBadge = document.createElement("span");
          otherBadge.className = q.multiSelect ? "ask-q-check" : "ask-opt-num";
          if (q.multiSelect) {
            if (draft.customActive) otherBadge.appendChild(createIcon("check", 11));
          } else {
            otherBadge.textContent = String(customIdx + 1);
          }

          const otherBody = document.createElement("span");
          otherBody.className = "ask-opt-body";
          const otherLabelRow = document.createElement("span");
          otherLabelRow.className = "ask-opt-label-row";
          const otherLabel = document.createElement("span");
          otherLabel.className = "ask-opt-label";
          otherLabel.textContent = q.multiSelect ? "其他（自定义补充）" : "其他（自定义输入）";
          otherLabelRow.appendChild(otherLabel);
          otherBody.appendChild(otherLabelRow);
          if (!draft.customActive && draft.customText.trim()) {
            const preview = document.createElement("span");
            preview.className = "ask-opt-desc";
            preview.textContent = draft.customText.trim();
            otherBody.appendChild(preview);
          }

          customBtn.append(otherBadge, otherBody, createIcon("pencil", 12, "svg-ico ask-opt-arrow"));
          customBtn.addEventListener("click", () => {
            validationTip = "";
            draft.skipped = false;
            if (q.multiSelect) {
              draft.customActive = !draft.customActive;
              if (!draft.customActive) draft.customText = "";
            } else {
              draft.selected = [];
              draft.customActive = true;
            }
            renderStep(false);
            if (draft.customActive) {
              requestAnimationFrame(() => {
                const inp = card.querySelector(".ask-q-custom-input") as HTMLInputElement | null;
                inp?.focus();
              });
            }
          });
          optButtons.push(customBtn);
          customWrap.appendChild(customBtn);

          if (draft.customActive) {
            const inputRow = document.createElement("div");
            inputRow.className = "ask-q-custom-row";
            customInputEl = document.createElement("input");
            customInputEl.type = "text";
            customInputEl.className = "ask-q-custom-input";
            customInputEl.placeholder = q.customPlaceholder || "输入你的想法，按 Enter 确认…";
            customInputEl.value = draft.customText;
            customInputEl.maxLength = 240;
            customInputEl.addEventListener("input", () => {
              draft.customText = customInputEl!.value;
              draft.skipped = false;
              validationTip = "";
              syncFooterButtonState();
            });
            customInputEl.addEventListener("keydown", (ev) => {
              if (ev.key === "Escape") {
                ev.preventDefault();
                ev.stopPropagation();
                finish({
                  status: "dismissed",
                  reason: "close",
                  draftAnswers: buildAnswerRecords(questions, drafts)
                });
              } else if (ev.key === "Enter" && !ev.isComposing) {
                ev.preventDefault();
                if (draft.customText.trim() || draft.selected.length > 0) {
                  advanceAfterStepAnswer();
                } else {
                  validationTip = "请先输入自定义内容，或点击上方预设选项";
                  renderStep(false);
                }
              }
            });
            inputRow.appendChild(customInputEl);
            customWrap.appendChild(inputRow);
          }

          optList.appendChild(customWrap);
        }

        /* Keyboard navigation on option buttons */
        optButtons.forEach((btn, idx) => {
          btn.addEventListener("keydown", (ev) => {
            if (ev.key === "ArrowDown" && optButtons.length > 1) {
              ev.preventDefault();
              optButtons[(idx + 1) % optButtons.length].focus();
            } else if (ev.key === "ArrowUp" && optButtons.length > 1) {
              ev.preventDefault();
              optButtons[(idx - 1 + optButtons.length) % optButtons.length].focus();
            } else if (ev.key === "Escape") {
              ev.preventDefault();
              ev.stopPropagation();
              finish({
                status: "dismissed",
                reason: "close",
                draftAnswers: buildAnswerRecords(questions, drafts)
              });
            } else if (/^[1-9]$/.test(ev.key)) {
              const targetIdx = Number(ev.key) - 1;
              if (targetIdx >= 0 && targetIdx < optButtons.length) {
                ev.preventDefault();
                optButtons[targetIdx].click();
              }
            }
          });
        });

        card.appendChild(optList);

        /* Footer bar */
        const footer = document.createElement("div");
        footer.className = "ask-q-footer";

        const footLeft = document.createElement("div");
        footLeft.className = "ask-q-foot-left";
        if (total > 1 && currentStep > 0) {
          const prevBtn = document.createElement("button");
          prevBtn.type = "button";
          prevBtn.className = "ask-q-btn ghost";
          prevBtn.append(createIcon("arrow-left", 12), document.createTextNode("上一题"));
          prevBtn.addEventListener("click", () => {
            validationTip = "";
            currentStep -= 1;
            renderStep(true);
          });
          footLeft.appendChild(prevBtn);
        }

        if (total > 1) {
          const skipBtn = document.createElement("button");
          skipBtn.type = "button";
          skipBtn.className = "ask-q-btn ghost";
          skipBtn.textContent = isLast ? "跳过并提交" : "跳过此题";
          skipBtn.addEventListener("click", () => {
            if (!stepHasAnswer(draft)) {
              draft.skipped = true;
            }
            if (!isLast) {
              validationTip = "";
              currentStep += 1;
              renderStep(true);
            } else {
              trySubmitAll();
            }
          });
          footLeft.appendChild(skipBtn);
        } else {
          const hideBtn = document.createElement("button");
          hideBtn.type = "button";
          hideBtn.className = "ask-q-btn ghost";
          hideBtn.textContent = "稍后再选";
          hideBtn.addEventListener("click", () =>
            finish({
              status: "dismissed",
              reason: "close",
              draftAnswers: buildAnswerRecords(questions, drafts)
            })
          );
          footLeft.appendChild(hideBtn);
        }

        const footRight = document.createElement("div");
        footRight.className = "ask-q-foot-right";

        const statusNote = document.createElement("span");
        statusNote.className = `ask-q-status${validationTip ? " is-error" : ""}`;
        footRight.appendChild(statusNote);

        const primaryBtn = document.createElement("button");
        primaryBtn.type = "button";
        primaryBtn.className = "ask-q-btn primary";

        const syncFooterButtonState = () => {
          const curAnswered = stepHasAnswer(draft);
          const totalAnswered = drafts.filter(stepHasAnswer).length;
          if (validationTip) {
            statusNote.textContent = validationTip;
            statusNote.className = "ask-q-status is-error";
          } else if (q.multiSelect && curAnswered) {
            const cnt = draft.selected.length + (draft.customActive && draft.customText.trim() ? 1 : 0);
            statusNote.textContent = `已选 ${cnt} 项`;
            statusNote.className = "ask-q-status";
          } else if (total > 1 && totalAnswered > 0) {
            statusNote.textContent = `已答 ${totalAnswered}/${total}`;
            statusNote.className = "ask-q-status";
          } else {
            statusNote.textContent = "也可直接在下方打字回复";
            statusNote.className = "ask-q-status";
          }

          if (!isLast) {
            primaryBtn.textContent = "下一题";
            primaryBtn.disabled = !curAnswered;
          } else {
            primaryBtn.textContent = "确认提交";
            primaryBtn.disabled = totalAnswered === 0;
          }
        };

        primaryBtn.addEventListener("click", () => {
          if (!isLast) {
            if (!stepHasAnswer(draft)) {
              validationTip = "请先选择一项，或点击「跳过此题」";
              renderStep(false);
              return;
            }
            validationTip = "";
            currentStep += 1;
            renderStep(true);
          } else {
            trySubmitAll();
          }
        });

        const needsPrimaryBtn =
          q.multiSelect || draft.customActive || isLast || stepHasAnswer(draft);
        if (needsPrimaryBtn) {
          footRight.appendChild(primaryBtn);
        }
        syncFooterButtonState();

        footer.append(footLeft, footRight);
        card.appendChild(footer);

        container.replaceChildren(card);
        container.hidden = false;

        if (draft.customActive && customInputEl) {
          requestAnimationFrame(() => customInputEl?.focus());
        } else if (autoFocusFirst && optButtons[0]) {
          requestAnimationFrame(() => optButtons[0].focus({ preventScroll: true }));
        }
      };

      renderStep(true);
    });
  };

  return {
    ask,
    notice,
    askQuestions,
    dismiss,
    dismissClarification,
    isOpen: () => cancelActive !== null,
    getActiveMode: () => activeMode,
    getActivePromptId: () => activePromptId
  };
}
