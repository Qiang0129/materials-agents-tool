import {
  normalizeStreamSpeedMode,
  STREAM_SPEED_PRESETS,
  type ModelCatalogEntry,
  type ProviderPublicView,
  type ReasoningEffortLevel,
  type StreamSpeedMode
} from "../../shared/constants.js";
import {
  resolveModelReasoningCapability,
  type ModelReasoningCapability
} from "../../shared/model-capabilities.js";
import { createIcon } from "./icons.js";

export interface ModelConfigBridge {
  getSettings: () => Promise<{
    providers: ProviderPublicView[];
    activeProviderId: string | null;
    streamSpeed?: StreamSpeedMode;
  }>;
  setStreamSpeed?: (mode: StreamSpeedMode) => Promise<{ ok: boolean; streamSpeed?: StreamSpeedMode }>;
  upsertProvider: (payload: {
    id?: string;
    name: string;
    baseUrl: string;
    apiKey?: string;
    models: string[];
    selectedModel: string;
    reasoningEffort: ReasoningEffortLevel;
    modelReasoningEfforts: Record<string, ReasoningEffortLevel>;
    modelCatalog: Record<string, ModelCatalogEntry>;
  }) => Promise<{ ok: boolean; code?: string; providers?: ProviderPublicView[]; activeProviderId?: string | null }>;
  deleteProvider: (providerId: string) => Promise<{ ok: boolean }>;
  setActiveProvider?: (providerId: string) => Promise<{ ok: boolean }>;
  fetchModels: (params: {
    providerId?: string;
    baseUrl: string;
    apiKey?: string;
  }) => Promise<{
    ok: boolean;
    models?: Array<{ entry: ModelCatalogEntry; capability?: ModelReasoningCapability }>;
    message?: string;
  }>;
  probeModels: (params: {
    providerId?: string;
    baseUrl: string;
    apiKey?: string;
    models: string[];
    reasoningEffort: ReasoningEffortLevel;
    modelReasoningEfforts: Record<string, ReasoningEffortLevel>;
    modelCatalog: Record<string, ModelCatalogEntry>;
  }) => Promise<{
    ok: boolean;
    results?: Array<{ model: string; ok: boolean; message: string }>;
  }>;
  resolveCapability?: (params: {
    model: string;
    catalogEntry?: ModelCatalogEntry | null;
  }) => Promise<{ ok: boolean; capability?: ModelReasoningCapability }>;
  exportSanitizedSettings?: () => Promise<{ ok: boolean; config?: unknown }>;
  importSanitizedSettings?: (config: unknown) => Promise<{
    ok: boolean;
    importedCount?: number;
    updatedCount?: number;
    needsApiKeyNames?: string[];
    message?: string;
  }>;
  onSaved?: () => void;
  onClose?: () => void;
}

function shortModelDisplay(modelId: string): string {
  const raw = String(modelId || "").trim();
  const idx = raw.lastIndexOf("/");
  return idx >= 0 && idx < raw.length - 1 ? raw.slice(idx + 1) : raw;
}

function shortEffortDisplay(effort: ReasoningEffortLevel | undefined): string {
  switch (effort) {
    case "none":
      return "Off";
    case "minimal":
      return "Minimal";
    case "low":
      return "Low";
    case "medium":
      return "Medium";
    case "high":
      return "High";
    case "xhigh":
      return "Extra High";
    case "max":
      return "Max";
    default:
      return "";
  }
}

/**
 * Two-Level Modern Model Configuration UI (Simplified Image-4):
 * - Level 1 (Default): Clean Provider Cards Overview (or empty state) with quick "设为当前" & "+ 添加供应商".
 * - Level 2 (On click card / add): Compact Edit Form with "← 返回供应商列表", collapsed fetched model pool,
 *   fixed OpenAI-compatible Base URL, Show/Hide API key, Fetch/Probe Models, and per-model upstream-bound thinking level.
 */
export function mountModelConfigForm(
  container: HTMLElement,
  bridge: ModelConfigBridge
): { refresh: () => Promise<void> } {
  let providers: ProviderPublicView[] = [];
  let activeProviderId: string | null = null;
  let currentStreamSpeed: StreamSpeedMode = "standard";
  let viewMode: "list" | "edit" = "list";
  let editingId: string | null = null;
  let fetchedCatalog: Record<string, ModelCatalogEntry> = {};
  let fetchedCapabilities: Record<string, ModelReasoningCapability> = {};
  let perModelEfforts: Record<string, ReasoningEffortLevel> = {};
  let availableFetchedIds: string[] = [];
  let pickerExpanded = false;
  let capabilityReqSeq = 0;
  let switchProviderSeq = 0;

  container.replaceChildren();

  /* ==================== LEVEL 1: PROVIDER CARDS OVERVIEW ==================== */
  const listView = document.createElement("div");
  listView.className = "provider-list-view";

  const listStatusMsg = document.createElement("div");
  listStatusMsg.className = "status-msg";
  listStatusMsg.hidden = true;

  /* ==================== LEVEL 2: ADD / EDIT PROVIDER FORM ==================== */
  const editView = document.createElement("div");
  editView.className = "provider-edit-view";
  editView.hidden = true;

  const editTopbar = document.createElement("div");
  editTopbar.className = "edit-topbar";
  const backBtn = document.createElement("button");
  backBtn.type = "button";
  backBtn.className = "back-btn";
  backBtn.append(createIcon("arrow-left", 14), document.createTextNode("返回供应商列表"));
  const editTopbarTag = document.createElement("span");
  editTopbarTag.className = "edit-topbar-tag";
  editTopbar.append(backBtn, editTopbarTag);

  const formWrap = document.createElement("div");
  formWrap.style.display = "flex";
  formWrap.style.flexDirection = "column";
  formWrap.style.gap = "12px";

  const statusMsg = document.createElement("div");
  statusMsg.className = "status-msg";

  const makeRow = (labelText: string): { row: HTMLElement; stack: HTMLElement } => {
    const row = document.createElement("div");
    row.className = "form-row";
    const label = document.createElement("div");
    label.className = "form-label";
    label.textContent = labelText;
    const stack = document.createElement("div");
    stack.className = "field-stack";
    row.append(label, stack);
    return { row, stack };
  };

  // 1. 名称
  const nameRow = makeRow("名称");
  const nameInput = document.createElement("input");
  nameInput.className = "text-input";
  nameInput.placeholder = "例如 My Relay / ByteHi";
  nameRow.stack.appendChild(nameInput);

  // 2. Base URL (固定 OpenAI 兼容)
  const urlRow = makeRow("Base URL");
  const urlGroup = document.createElement("div");
  urlGroup.className = "input-group";
  const urlInput = document.createElement("input");
  urlInput.className = "text-input";
  urlInput.placeholder = "https://.../v1";
  const compatTag = document.createElement("span");
  compatTag.className = "pill blue";
  compatTag.style.flexShrink = "0";
  compatTag.textContent = "OpenAI 兼容";
  urlGroup.append(urlInput, compatTag);
  urlRow.stack.appendChild(urlGroup);

  // 3. API 密钥 + 显示/隐藏
  const keyRow = makeRow("API 密钥");
  const keyGroup = document.createElement("div");
  keyGroup.className = "input-group";
  const keyInput = document.createElement("input");
  keyInput.className = "text-input";
  keyInput.type = "password";
  keyInput.autocomplete = "new-password";
  keyInput.placeholder = "粘贴 API 密钥";
  const toggleKeyBtn = document.createElement("button");
  toggleKeyBtn.type = "button";
  toggleKeyBtn.className = "btn";
  toggleKeyBtn.style.flexShrink = "0";
  const renderToggleKeyLabel = (showing: boolean) => {
    toggleKeyBtn.replaceChildren(
      createIcon(showing ? "eye-off" : "eye", 14),
      document.createTextNode(showing ? "隐藏" : "显示")
    );
  };
  renderToggleKeyLabel(false);
  toggleKeyBtn.addEventListener("click", () => {
    const showing = keyInput.type === "text";
    keyInput.type = showing ? "password" : "text";
    renderToggleKeyLabel(!showing);
  });
  keyGroup.append(keyInput, toggleKeyBtn);
  const keyHint = document.createElement("div");
  keyHint.className = "field-hint";
  keyHint.textContent = "密钥仅保存于 Chrome 扩展受信任存储，绝不暴露给网页脚本。";
  keyRow.stack.append(keyGroup, keyHint);

  // 4. 模型 + 获取模型 + 默认折叠的模型池 + 全宽当前模型选择 + 逐个检测
  const modelRow = makeRow("模型");
  const modelGroup = document.createElement("div");
  modelGroup.className = "input-group";
  const modelsInput = document.createElement("input");
  modelsInput.className = "text-input";
  modelsInput.placeholder = "模型 ID，逗号分隔，例如 workbuddy/deepseek-v4.1-flash, gpt-5.4";
  const fetchModelsBtn = document.createElement("button");
  fetchModelsBtn.type = "button";
  fetchModelsBtn.className = "btn";
  fetchModelsBtn.style.flexShrink = "0";
  fetchModelsBtn.append(createIcon("refresh", 13), document.createTextNode("获取模型"));
  modelGroup.append(modelsInput, fetchModelsBtn);

  const pickerToggleBtn = document.createElement("button");
  pickerToggleBtn.type = "button";
  pickerToggleBtn.className = "picker-collapse-btn";
  pickerToggleBtn.hidden = true;

  const pickerFilter = document.createElement("input");
  pickerFilter.className = "text-input";
  pickerFilter.placeholder = "搜索已拉取的模型（点击勾选加入上方列表）…";
  pickerFilter.hidden = true;

  const modelPicker = document.createElement("div");
  modelPicker.className = "model-picker";
  modelPicker.hidden = true;

  const activeModelSelect = document.createElement("select");
  activeModelSelect.className = "select-input";

  const probeRowBar = document.createElement("div");
  probeRowBar.style.display = "flex";
  probeRowBar.style.alignItems = "center";
  probeRowBar.style.justifyContent = "space-between";
  probeRowBar.style.gap = "8px";

  const vendorBadge = document.createElement("span");
  vendorBadge.className = "pill blue";
  vendorBadge.textContent = "原供应商：未选择";

  const probeBtn = document.createElement("button");
  probeBtn.type = "button";
  probeBtn.className = "btn";
  probeBtn.style.flexShrink = "0";
  probeBtn.append(createIcon("check-circle", 13), document.createTextNode("逐个检测已选模型"));
  probeRowBar.append(vendorBadge, probeBtn);

  const probeResultsBox = document.createElement("div");
  probeResultsBox.className = "probe-list";

  modelRow.stack.append(
    modelGroup,
    pickerToggleBtn,
    pickerFilter,
    modelPicker,
    activeModelSelect,
    probeRowBar,
    probeResultsBox
  );

  // 5. 思考等级
  const effortRow = makeRow("思考等级");
  const effortSelect = document.createElement("select");
  effortSelect.className = "select-input";
  const effortHint = document.createElement("div");
  effortHint.className = "field-hint";
  effortRow.stack.append(effortSelect, effortHint);

  formWrap.append(nameRow.row, urlRow.row, keyRow.row, modelRow.row, effortRow.row, statusMsg);

  // Edit View Footer
  const footer = document.createElement("div");
  footer.className = "modal-foot";
  footer.style.margin = "4px -16px -14px";

  const deleteBtn = document.createElement("button");
  deleteBtn.type = "button";
  deleteBtn.className = "btn danger";
  deleteBtn.append(createIcon("trash", 13), document.createTextNode("删除此配置"));
  deleteBtn.style.marginRight = "auto";
  deleteBtn.hidden = true;

  const cancelBtn = document.createElement("button");
  cancelBtn.type = "button";
  cancelBtn.className = "btn";
  cancelBtn.textContent = "取消";

  const saveBtn = document.createElement("button");
  saveBtn.type = "button";
  saveBtn.className = "btn primary";
  saveBtn.textContent = "添加";

  footer.append(deleteBtn, cancelBtn, saveBtn);
  editView.append(editTopbar, formWrap, footer);

  container.append(listView, editView);

  /* ==================== VIEW SWITCHING & RENDERING ==================== */
  function setView(mode: "list" | "edit"): void {
    viewMode = mode;
    listView.hidden = mode !== "list";
    editView.hidden = mode !== "edit";
  }

  function syncPickerExpansionUI(): void {
    const hasPool = availableFetchedIds.length > 0;
    pickerToggleBtn.hidden = !hasPool;
    if (hasPool) {
      pickerToggleBtn.replaceChildren(
        createIcon(pickerExpanded ? "chevron-down" : "chevron-right", 13),
        document.createTextNode(
          pickerExpanded
            ? `收起已拉取模型池（共 ${availableFetchedIds.length} 个）`
            : `展开已拉取模型池（共 ${availableFetchedIds.length} 个）`
        )
      );
    }
    pickerFilter.hidden = !hasPool || !pickerExpanded;
    modelPicker.hidden = !hasPool || !pickerExpanded;
    if (hasPool && pickerExpanded) {
      renderFetchedModelChips();
    }
  }

  function showListNotice(text: string, kind: "ok" | "err" = "ok"): void {
    listStatusMsg.hidden = !text;
    listStatusMsg.className = `status-msg ${kind}`;
    listStatusMsg.textContent = text;
  }

  function createConfigTransferRow(compact = false): HTMLElement | null {
    if (!bridge.exportSanitizedSettings && !bridge.importSanitizedSettings) return null;
    const row = document.createElement("div");
    row.className = `config-transfer-row ${compact ? "compact" : ""}`.trim();

    const fileInput = document.createElement("input");
    fileInput.type = "file";
    fileInput.accept = ".json,application/json";
    fileInput.hidden = true;
    fileInput.addEventListener("change", async () => {
      const f = fileInput.files?.[0];
      fileInput.value = "";
      if (!f || !bridge.importSanitizedSettings) return;
      try {
        const text = await f.text();
        const parsed = JSON.parse(text);
        const res = await bridge.importSanitizedSettings(parsed);
        if (res?.ok) {
          await loadLatestSettings();
          renderProviderCards();
          const needTip =
            res.needsApiKeyNames && res.needsApiKeyNames.length > 0
              ? `；请点击「${res.needsApiKeyNames.join("、")}」补充个人 API Key`
              : "";
          showListNotice(
            `已导入 ${res.importedCount ?? 0} 个、更新 ${res.updatedCount ?? 0} 个供应商（不含密钥）${needTip}`,
            "ok"
          );
          bridge.onSaved?.();
        } else {
          showListNotice(res?.message || "导入失败，请确认 JSON 为本助手导出的脱敏配置。", "err");
        }
      } catch {
        showListNotice("无法解析所选 JSON 配置文件。", "err");
      }
    });
    row.appendChild(fileInput);

    if (bridge.importSanitizedSettings) {
      const impBtn = document.createElement("button");
      impBtn.type = "button";
      impBtn.className = "btn";
      impBtn.append(createIcon("upload-cloud", 13), document.createTextNode("导入脱敏配置"));
      impBtn.addEventListener("click", () => fileInput.click());
      row.appendChild(impBtn);
    }

    if (bridge.exportSanitizedSettings && providers.length > 0) {
      const expBtn = document.createElement("button");
      expBtn.type = "button";
      expBtn.className = "btn";
      expBtn.title = "自动剔除全部 API Key，可安全分享给团队成员";
      expBtn.append(createIcon("download", 13), document.createTextNode("导出脱敏配置"));
      expBtn.addEventListener("click", async () => {
        expBtn.disabled = true;
        try {
          const res = await bridge.exportSanitizedSettings!();
          if (res?.ok && res.config) {
            const blob = new Blob([JSON.stringify(res.config, null, 2)], {
              type: "application/json; charset=utf-8"
            });
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = "materials-agent-config.sanitized.json";
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 4000);
            showListNotice("已导出脱敏配置（已移除全部 API Key，可放心分享给同事）。", "ok");
          } else {
            showListNotice("导出配置失败。", "err");
          }
        } finally {
          expBtn.disabled = false;
        }
      });
      row.appendChild(expBtn);
    }

    return row;
  }

  function renderProviderCards(): void {
    listView.replaceChildren();

    if (providers.length === 0) {
      const empty = document.createElement("div");
      empty.className = "empty-providers";
      const ico = document.createElement("div");
      ico.className = "empty-providers-ico";
      ico.appendChild(createIcon("sliders", 20));
      const title = document.createElement("h4");
      title.className = "empty-providers-title";
      title.textContent = "尚未配置模型供应商";
      const desc = document.createElement("p");
      desc.className = "empty-providers-desc";
      desc.textContent =
        "添加一个 OpenAI 兼容接口（中转站或本地网关），或导入团队分享的脱敏配置文件。";
      const btnRow = document.createElement("div");
      btnRow.className = "empty-providers-actions";
      const addBtn = document.createElement("button");
      addBtn.type = "button";
      addBtn.className = "btn primary";
      addBtn.append(createIcon("plus", 14), document.createTextNode("添加供应商"));
      addBtn.addEventListener("click", () => openEditView(null));
      btnRow.appendChild(addBtn);
      const transfer = createConfigTransferRow(true);
      if (transfer) btnRow.appendChild(transfer);

      empty.append(ico, title, desc, btnRow);
      listView.append(empty);
      const speedPrefEmpty = createStreamSpeedSection();
      if (speedPrefEmpty) listView.appendChild(speedPrefEmpty);
      listView.appendChild(listStatusMsg);
      return;
    }

    const toolbar = document.createElement("div");
    toolbar.className = "list-toolbar";
    const meta = document.createElement("span");
    meta.className = "list-toolbar-meta";
    meta.textContent = `已配置 ${providers.length} 个供应商 · 点击卡片修改`;
    const addBtn = document.createElement("button");
    addBtn.type = "button";
    addBtn.className = "btn primary";
    addBtn.append(createIcon("plus", 14), document.createTextNode("添加供应商"));
    addBtn.addEventListener("click", () => openEditView(null));
    toolbar.append(meta, addBtn);

    const cardsWrap = document.createElement("div");
    cardsWrap.className = "provider-cards";

    for (const p of providers) {
      const isActive = p.id === activeProviderId || (!activeProviderId && providers[0]?.id === p.id);
      const card = document.createElement("div");
      card.className = `provider-card ${isActive ? "active" : ""}`.trim();
      card.setAttribute("role", "button");
      card.tabIndex = 0;
      card.title = "点击编辑此供应商配置";

      const top = document.createElement("div");
      top.className = "provider-card-top";

      const titleWrap = document.createElement("div");
      titleWrap.className = "provider-card-title-wrap";
      const dot = document.createElement("span");
      dot.className = `dot ${isActive ? "ok" : ""}`.trim();
      const nameEl = document.createElement("span");
      nameEl.className = "provider-card-name";
      nameEl.textContent = p.name;
      titleWrap.append(dot, nameEl);
      if (isActive) {
        const badge = document.createElement("span");
        badge.className = "pill green";
        badge.textContent = "当前使用";
        titleWrap.appendChild(badge);
      }
      if (!p.hasApiKey) {
        const keyWarn = document.createElement("span");
        keyWarn.className = "pill amber";
        keyWarn.textContent = "待填密钥";
        titleWrap.appendChild(keyWarn);
      }

      const actions = document.createElement("div");
      actions.className = "provider-card-actions";
      if (!isActive && bridge.setActiveProvider) {
        const useBtn = document.createElement("button");
        useBtn.type = "button";
        useBtn.className = "provider-use-btn";
        useBtn.textContent = "设为当前";
        useBtn.addEventListener("click", async (ev) => {
          ev.stopPropagation();
          const seq = ++switchProviderSeq;
          useBtn.disabled = true;
          try {
            const res = await bridge.setActiveProvider!(p.id);
            if (seq !== switchProviderSeq) return;
            if (res?.ok) {
              await loadLatestSettings();
              if (seq !== switchProviderSeq) return;
              renderProviderCards();
              showListNotice(`已切换当前供应商为「${p.name}」`, "ok");
              bridge.onSaved?.();
            } else {
              useBtn.disabled = false;
              showListNotice(`切换供应商「${p.name}」失败，请重试。`, "err");
            }
          } catch (err) {
            if (seq !== switchProviderSeq) return;
            useBtn.disabled = false;
            showListNotice(
              `切换供应商异常：${err instanceof Error ? err.message : "后台未响应"}`,
              "err"
            );
          }
        });
        actions.appendChild(useBtn);
      }
      actions.appendChild(createIcon("chevron-right", 15, "svg-ico provider-card-chevron"));
      top.append(titleWrap, actions);

      const urlLine = document.createElement("div");
      urlLine.className = "provider-card-url";
      const urlText = document.createElement("span");
      urlText.style.overflow = "hidden";
      urlText.style.textOverflow = "ellipsis";
      urlText.textContent = p.baseUrl;
      const compat = document.createElement("span");
      compat.className = "pill blue";
      compat.style.flexShrink = "0";
      compat.textContent = "OpenAI 兼容";
      urlLine.append(urlText, compat);

      const modelsRow = document.createElement("div");
      modelsRow.className = "provider-card-models";
      const orderedModels = [
        ...(p.selectedModel ? [p.selectedModel] : []),
        ...(p.models || []).filter((m) => m !== p.selectedModel)
      ];
      const maxShown = 3;
      for (const m of orderedModels.slice(0, maxShown)) {
        const isSel = m === p.selectedModel;
        const pill = document.createElement("span");
        pill.className = `provider-model-pill ${isSel ? "selected" : ""}`.trim();
        pill.title = m;
        pill.appendChild(document.createTextNode(shortModelDisplay(m)));
        const eff = p.modelReasoningEfforts?.[m] ?? (isSel ? p.reasoningEffort : undefined);
        const effLabel = shortEffortDisplay(eff);
        if (effLabel) {
          const effSpan = document.createElement("span");
          effSpan.className = "provider-model-pill-effort";
          effSpan.textContent = `· ${effLabel}`;
          pill.appendChild(effSpan);
        }
        modelsRow.appendChild(pill);
      }
      if (orderedModels.length > maxShown) {
        const more = document.createElement("span");
        more.className = "provider-model-pill";
        more.textContent = `+${orderedModels.length - maxShown} 个模型`;
        modelsRow.appendChild(more);
      }

      card.append(top, urlLine, modelsRow);
      const triggerEdit = () => openEditView(p);
      card.addEventListener("click", triggerEdit);
      card.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter" || ev.key === " ") {
          ev.preventDefault();
          triggerEdit();
        }
      });
      cardsWrap.appendChild(card);
    }

    listView.append(toolbar, cardsWrap);
    const speedPref = createStreamSpeedSection();
    if (speedPref) listView.appendChild(speedPref);
    const footerTransfer = createConfigTransferRow(false);
    if (footerTransfer) listView.appendChild(footerTransfer);
    listView.appendChild(listStatusMsg);
  }

  function createStreamSpeedSection(): HTMLElement | null {
    if (!bridge.setStreamSpeed) return null;
    const card = document.createElement("div");
    card.className = "stream-pref-card";

    const meta = document.createElement("div");
    meta.className = "stream-pref-meta";
    const title = document.createElement("div");
    title.className = "stream-pref-title";
    title.textContent = "流式输出速度";
    const desc = document.createElement("div");
    desc.className = "stream-pref-desc";
    desc.textContent = STREAM_SPEED_PRESETS[currentStreamSpeed].description;
    meta.append(title, desc);

    const seg = document.createElement("div");
    seg.className = "stream-speed-seg";
    seg.setAttribute("role", "radiogroup");
    seg.setAttribute("aria-label", "流式输出速度");

    const order: StreamSpeedMode[] = ["gentle", "standard", "instant"];
    const buttons: HTMLButtonElement[] = [];

    const syncButtons = (activeMode: StreamSpeedMode) => {
      desc.textContent = STREAM_SPEED_PRESETS[activeMode].description;
      for (const b of buttons) {
        const isSel = b.dataset.speed === activeMode;
        b.classList.toggle("active", isSel);
        b.setAttribute("aria-checked", isSel ? "true" : "false");
      }
    };

    for (const mode of order) {
      const preset = STREAM_SPEED_PRESETS[mode];
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `stream-speed-btn ${mode === currentStreamSpeed ? "active" : ""}`.trim();
      btn.dataset.speed = mode;
      btn.setAttribute("role", "radio");
      btn.setAttribute("aria-checked", mode === currentStreamSpeed ? "true" : "false");
      btn.title = preset.description;
      btn.textContent = preset.label;
      btn.addEventListener("click", async () => {
        if (mode === currentStreamSpeed) return;
        const prev = currentStreamSpeed;
        currentStreamSpeed = mode;
        syncButtons(mode);
        try {
          const res = await bridge.setStreamSpeed!(mode);
          if (!res?.ok) {
            currentStreamSpeed = prev;
            syncButtons(prev);
            showListNotice("保存流式输出速度失败，请稍后重试。", "err");
            return;
          }
          if (res.streamSpeed) {
            currentStreamSpeed = normalizeStreamSpeedMode(res.streamSpeed);
            syncButtons(currentStreamSpeed);
          }
          showListNotice(`流式输出速度已切换为「${STREAM_SPEED_PRESETS[currentStreamSpeed].label}」`, "ok");
        } catch {
          currentStreamSpeed = prev;
          syncButtons(prev);
          showListNotice("保存流式输出速度失败，请稍后重试。", "err");
        }
      });
      buttons.push(btn);
      seg.appendChild(btn);
    }

    card.append(meta, seg);
    return card;
  }

  function openEditView(p: ProviderPublicView | null): void {
    showListNotice("");
    fillFormFromProvider(p);
    editTopbarTag.textContent = p ? `编辑 · ${p.name}` : "添加新供应商";
    setView("edit");
  }

  function getEnteredModels(): string[] {
    return [
      ...new Set(
        modelsInput.value
          .split(/[,，\n]/)
          .map((s) => s.trim())
          .filter(Boolean)
      )
    ];
  }

  function applyCapabilityToEffortControl(
    modelId: string,
    cap: ModelReasoningCapability,
    preferred?: ReasoningEffortLevel,
    persistResolved = true
  ): void {
    const remembered = preferred ?? perModelEfforts[modelId] ?? "default";
    vendorBadge.textContent = modelId
      ? `原供应商：${cap.upstreamVendor}${cap.supported ? "" : "（无思考档位）"}`
      : "原供应商：未选择";
    vendorBadge.className = `pill ${cap.supported ? "green" : "blue"}`;

    effortSelect.replaceChildren();
    for (const opt of cap.options) {
      const el = document.createElement("option");
      el.value = opt.value;
      el.textContent = opt.label;
      effortSelect.appendChild(el);
    }
    effortSelect.disabled = !cap.supported;
    const effective: ReasoningEffortLevel = cap.options.some((o) => o.value === remembered)
      ? remembered
      : "default";
    effortSelect.value = effective;
    if (modelId && persistResolved) {
      perModelEfforts[modelId] = effective;
    }
    effortHint.textContent = cap.note;
  }

  function syncReasoningEffortOptions(preferred?: ReasoningEffortLevel): void {
    const modelId = activeModelSelect.value;
    const savedPreferred = preferred ?? (modelId ? perModelEfforts[modelId] : undefined);
    const localCap =
      fetchedCapabilities[modelId] ||
      resolveModelReasoningCapability(modelId, fetchedCatalog[modelId]);
    const willResolveAsync = Boolean(modelId && bridge.resolveCapability && !fetchedCapabilities[modelId]);
    // Do not overwrite a saved per-model effort back to "default" while async capability lookup is pending
    applyCapabilityToEffortControl(modelId, localCap, savedPreferred, !willResolveAsync);

    if (willResolveAsync && bridge.resolveCapability) {
      const reqId = ++capabilityReqSeq;
      void bridge
        .resolveCapability({ model: modelId, catalogEntry: fetchedCatalog[modelId] || null })
        .then((res) => {
          if (reqId !== capabilityReqSeq || activeModelSelect.value !== modelId) return;
          if (res?.ok && res.capability) {
            fetchedCapabilities[modelId] = res.capability;
            applyCapabilityToEffortControl(modelId, res.capability, savedPreferred, true);
          } else {
            applyCapabilityToEffortControl(modelId, localCap, savedPreferred, true);
          }
        })
        .catch(() => {
          if (reqId !== capabilityReqSeq || activeModelSelect.value !== modelId) return;
          applyCapabilityToEffortControl(modelId, localCap, savedPreferred, true);
        });
    }
  }

  function syncActiveModelDropdown(preferred?: string): void {
    const list = getEnteredModels();
    const prev = preferred || activeModelSelect.value;
    activeModelSelect.replaceChildren();
    if (!list.length) {
      const opt = document.createElement("option");
      opt.value = "";
      opt.textContent = "请先获取或输入至少一个模型 ID";
      activeModelSelect.appendChild(opt);
    } else {
      for (const m of list) {
        const opt = document.createElement("option");
        opt.value = m;
        opt.textContent = m;
        activeModelSelect.appendChild(opt);
      }
      activeModelSelect.value = list.includes(prev) ? prev : list[0];
    }
    syncReasoningEffortOptions();
  }

  function renderFetchedModelChips(): void {
    const kw = pickerFilter.value.trim().toLowerCase();
    const selected = new Set(getEnteredModels());
    modelPicker.replaceChildren();
    const filtered = availableFetchedIds
      .filter((id) => !kw || id.toLowerCase().includes(kw))
      .slice(0, 80);
    for (const id of filtered) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = `model-chip ${selected.has(id) ? "selected" : ""}`;
      chip.textContent = id;
      chip.addEventListener("click", () => {
        const next = new Set(getEnteredModels());
        if (next.has(id)) next.delete(id);
        else next.add(id);
        modelsInput.value = [...next].join(", ");
        syncActiveModelDropdown(next.has(id) ? id : undefined);
        renderFetchedModelChips();
      });
      modelPicker.appendChild(chip);
    }
  }

  function fillFormFromProvider(p: ProviderPublicView | null): void {
    editingId = p?.id || null;
    nameInput.value = p?.name || "";
    urlInput.value = p?.baseUrl || "https://www.bytehi.com/v1";
    keyInput.value = "";
    keyInput.type = "password";
    renderToggleKeyLabel(false);
    keyInput.placeholder = p?.hasApiKey
      ? `已保存 (${p.apiKeyPreview})；留空保留原密钥`
      : "粘贴 API 密钥";
    modelsInput.value = p?.models?.join(", ") || "";
    fetchedCatalog = { ...(p?.modelCatalog || {}) };
    fetchedCapabilities = {};
    perModelEfforts = { ...(p?.modelReasoningEfforts || {}) };
    if (p?.selectedModel && p.reasoningEffort && !perModelEfforts[p.selectedModel]) {
      perModelEfforts[p.selectedModel] = p.reasoningEffort;
    }
    availableFetchedIds = Object.keys(fetchedCatalog);
    pickerExpanded = false; // Default collapsed when opening edit form
    pickerFilter.value = "";
    probeResultsBox.replaceChildren();
    statusMsg.textContent = "";
    deleteBtn.hidden = !p;
    saveBtn.textContent = p ? "保存修改" : "添加";
    syncActiveModelDropdown(p?.selectedModel);
    syncPickerExpansionUI();
  }

  /* ==================== FORM EVENTS ==================== */
  backBtn.addEventListener("click", () => {
    setView("list");
    renderProviderCards();
  });

  cancelBtn.addEventListener("click", () => {
    setView("list");
    renderProviderCards();
  });

  pickerToggleBtn.addEventListener("click", () => {
    pickerExpanded = !pickerExpanded;
    syncPickerExpansionUI();
  });

  modelsInput.addEventListener("input", () => {
    syncActiveModelDropdown();
    if (pickerExpanded) renderFetchedModelChips();
  });
  activeModelSelect.addEventListener("change", () => syncReasoningEffortOptions());
  effortSelect.addEventListener("change", () => {
    const modelId = activeModelSelect.value;
    if (modelId) {
      capabilityReqSeq += 1;
      perModelEfforts[modelId] = (effortSelect.value as ReasoningEffortLevel) || "default";
    }
  });
  pickerFilter.addEventListener("input", renderFetchedModelChips);

  fetchModelsBtn.addEventListener("click", async () => {
    fetchModelsBtn.disabled = true;
    fetchModelsBtn.textContent = "获取中…";
    statusMsg.className = "status-msg";
    statusMsg.textContent = "正在从 OpenAI 兼容接口拉取模型并匹配原供应商思考能力…";
    try {
      const res = await bridge.fetchModels({
        providerId: editingId || undefined,
        baseUrl: urlInput.value.trim(),
        apiKey: keyInput.value.trim() || undefined
      });
      if (!res.ok || !res.models?.length) {
        statusMsg.className = "status-msg err";
        statusMsg.textContent = res.message || "获取模型列表失败。";
        return;
      }
      fetchedCatalog = {};
      fetchedCapabilities = {};
      availableFetchedIds = [];
      for (const item of res.models) {
        fetchedCatalog[item.entry.id] = item.entry;
        if (item.capability) fetchedCapabilities[item.entry.id] = item.capability;
        availableFetchedIds.push(item.entry.id);
      }
      pickerExpanded = true; // Auto-expand immediately after fetching
      syncPickerExpansionUI();
      statusMsg.className = "status-msg ok";
      statusMsg.textContent = `已拉取 ${availableFetchedIds.length} 个模型，点击勾选后将自动绑定对应原供应商支持的思考等级。`;
      syncReasoningEffortOptions();
    } catch (err) {
      statusMsg.className = "status-msg err";
      statusMsg.textContent = `获取模型列表异常：${err instanceof Error ? err.message : "请检查网络或配置"}`;
    } finally {
      fetchModelsBtn.disabled = false;
      fetchModelsBtn.replaceChildren(createIcon("refresh", 13), document.createTextNode("获取模型"));
    }
  });

  probeBtn.addEventListener("click", async () => {
    const models = getEnteredModels();
    if (!models.length) {
      statusMsg.className = "status-msg err";
      statusMsg.textContent = "请先获取或填写模型 ID。";
      return;
    }
    probeBtn.disabled = true;
    probeBtn.textContent = "检测中…";
    probeResultsBox.replaceChildren();
    try {
      const res = await bridge.probeModels({
        providerId: editingId || undefined,
        baseUrl: urlInput.value.trim(),
        apiKey: keyInput.value.trim() || undefined,
        models,
        reasoningEffort: (effortSelect.value as ReasoningEffortLevel) || "default",
        modelReasoningEfforts: perModelEfforts,
        modelCatalog: fetchedCatalog
      });
      for (const item of res?.results || []) {
        const row = document.createElement("div");
        row.className = `probe-row ${item.ok ? "ok" : "err"}`;
        const txt = document.createElement("span");
        txt.textContent = `${item.model} — ${item.message}`;
        row.append(createIcon(item.ok ? "check-circle" : "x-circle", 14), txt);
        probeResultsBox.appendChild(row);
      }
    } catch (err) {
      statusMsg.className = "status-msg err";
      statusMsg.textContent = `模型检测失败：${err instanceof Error ? err.message : "请检查网络或配置"}`;
    } finally {
      probeBtn.disabled = false;
      probeBtn.replaceChildren(createIcon("check-circle", 13), document.createTextNode("逐个检测已选模型"));
    }
  });

  saveBtn.addEventListener("click", async () => {
    saveBtn.disabled = true;
    statusMsg.className = "status-msg";
    statusMsg.textContent = "正在保存配置…";
    try {
      const models = getEnteredModels();
      const selectedModel = activeModelSelect.value || models[0] || "";
      const selectedEffort = (effortSelect.value as ReasoningEffortLevel) || "default";
      if (selectedModel) perModelEfforts[selectedModel] = selectedEffort;

      // Prune modelCatalog and modelReasoningEfforts to only configured models to prevent storage bloat
      const keptSet = new Set(models);
      if (selectedModel) keptSet.add(selectedModel);
      const prunedCatalog: Record<string, ModelCatalogEntry> = {};
      const prunedEfforts: Record<string, ReasoningEffortLevel> = {};
      for (const mid of keptSet) {
        if (fetchedCatalog[mid]) prunedCatalog[mid] = fetchedCatalog[mid];
        if (perModelEfforts[mid]) prunedEfforts[mid] = perModelEfforts[mid];
      }

      const res = await bridge.upsertProvider({
        id: editingId || undefined,
        name: nameInput.value.trim(),
        baseUrl: urlInput.value.trim(),
        apiKey: keyInput.value.trim() || undefined,
        models,
        selectedModel,
        reasoningEffort: selectedEffort,
        modelReasoningEfforts: prunedEfforts,
        modelCatalog: prunedCatalog
      });
      if (!res?.ok) {
        const errMap: Record<string, string> = {
          PROVIDER_NAME_REQUIRED: "请填写供应商名称。",
          INVALID_BASE_URL: "Base URL 格式不正确（应以 http:// 或 https:// 开头）。",
          MODEL_REQUIRED: "请至少填写或选择一个模型 ID。",
          API_KEY_REQUIRED: "请粘贴 API 密钥。"
        };
        statusMsg.className = "status-msg err";
        statusMsg.textContent = errMap[res?.code || ""] || `保存失败（${res?.code || "未知错误"}）。`;
        return;
      }
      const savedName = nameInput.value.trim();
      await loadLatestSettings();
      setView("list");
      renderProviderCards();
      showListNotice(`已保存「${savedName}」的模型与思考等级配置`, "ok");
      bridge.onSaved?.();
    } catch (err) {
      statusMsg.className = "status-msg err";
      statusMsg.textContent = `保存异常：${err instanceof Error ? err.message : "请重试"}`;
    } finally {
      saveBtn.disabled = false;
    }
  });

  deleteBtn.addEventListener("click", async () => {
    if (!editingId) return;
    deleteBtn.disabled = true;
    const deletedName = nameInput.value.trim();
    try {
      const res = await bridge.deleteProvider(editingId);
      if (res && !res.ok) {
        statusMsg.className = "status-msg err";
        statusMsg.textContent = "删除供应商失败，请重试。";
        return;
      }
      editingId = null;
      await loadLatestSettings();
      setView("list");
      renderProviderCards();
      showListNotice(deletedName ? `已删除供应商「${deletedName}」` : "已删除该供应商配置", "ok");
      bridge.onSaved?.();
    } catch (err) {
      statusMsg.className = "status-msg err";
      statusMsg.textContent = `删除异常：${err instanceof Error ? err.message : "后台未响应"}`;
    } finally {
      deleteBtn.disabled = false;
    }
  });

  async function loadLatestSettings(): Promise<void> {
    const settings = await bridge.getSettings().catch(() => null);
    providers = Array.isArray(settings?.providers) ? settings.providers : [];
    activeProviderId = typeof settings?.activeProviderId === "string" ? settings.activeProviderId : null;
    currentStreamSpeed = normalizeStreamSpeedMode(settings?.streamSpeed);
  }

  async function refresh(): Promise<void> {
    try {
      await loadLatestSettings();
      showListNotice("");
      setView("list");
      renderProviderCards();
    } catch (err) {
      showListNotice(`加载模型配置失败：${err instanceof Error ? err.message : "请重试"}`, "err");
    }
  }

  void refresh();
  return { refresh };
}
