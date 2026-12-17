import type { DraftRecoveryKind, TemplateAutoSavePreview } from "./constants.js";
import {
  decompilePlatformTemplateToIR,
  type TemplateDesignDraftIR,
  type TemplateDesignFieldIR
} from "./template-builder.js";

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function countFieldsRecursive(fields: readonly TemplateDesignFieldIR[] | undefined): number {
  if (!Array.isArray(fields) || fields.length === 0) return 0;
  let total = 0;
  for (const field of fields) {
    total += 1;
    if (field.item) total += countFieldsRecursive([field.item]);
    if (field.columns) total += countFieldsRecursive(field.columns);
    if (field.children) total += countFieldsRecursive(field.children);
    if (field.choices) total += countFieldsRecursive(field.choices);
  }
  return total;
}

export function countTemplateDesignIRFields(ir: TemplateDesignDraftIR): number {
  if (ir.templateType === "1") {
    return countFieldsRecursive(ir.templatePart?.fields);
  }
  let total = countFieldsRecursive(ir.object?.fields);
  for (const sec of ir.operations || []) {
    total += countFieldsRecursive(sec.fields);
  }
  for (const sec of ir.results || []) {
    total += countFieldsRecursive(sec.fields);
  }
  return total;
}

/**
 * Summarizes a raw `template` or `fragment` record from `GET /dynamics/template/getStorageTemplate`
 * and reconstructs a `TemplateDesignDraftIR` (reusing `decompilePlatformTemplateToIR`) so subsequent
 * chat turns can refine the resumed draft directly without starting over.
 */
export function summarizeTemplateAutoSaveRecord(
  raw: unknown,
  fallbackType: "0" | "1"
): { preview: TemplateAutoSavePreview; ir: TemplateDesignDraftIR } | null {
  if (!isPlainRecord(raw) || Object.keys(raw).length === 0) return null;

  const templateType: "0" | "1" = String(raw.templateType ?? fallbackType) === "1" ? "1" : "0";
  const templateName = typeof raw.templateName === "string" ? raw.templateName.trim() : "";
  const fullDesc = typeof raw.templateDescription === "string" ? raw.templateDescription.trim() : "";
  const descChars = Array.from(fullDesc);
  const shortDesc = descChars.length > 90 ? `${descChars.slice(0, 90).join("")}…` : fullDesc;
  const visibility: "0" | "1" = String(raw.visibility ?? "1") === "0" ? "0" : "1";
  const isConsent: "1" | "0" = String(raw.isConsent ?? "1") === "0" ? "0" : "1";
  const dirIds = Array.isArray(raw.directoryIds) ? raw.directoryIds : [];
  const rawDir = raw.directoryId ?? dirIds[0];
  const directoryId = rawDir !== null && rawDir !== undefined ? String(rawDir).trim() : "";

  const decompiled = decompilePlatformTemplateToIR(raw.templateJson, {
    templateName: templateName || (templateType === "1" ? "未命名模板片段" : "未命名数据模板"),
    templateDescription: fullDesc || undefined,
    visibility,
    isConsent,
    directoryId: directoryId || undefined
  });

  const ir: TemplateDesignDraftIR = decompiled
    ? {
        ...decompiled,
        templateType,
        templateName: templateName || decompiled.templateName,
        ...(fullDesc ? { templateDescription: fullDesc } : {}),
        visibility,
        isConsent,
        ...(directoryId ? { directoryId } : {})
      }
    : templateType === "1"
      ? {
          templateType: "1",
          templateName: templateName || "未命名模板片段",
          ...(fullDesc ? { templateDescription: fullDesc } : {}),
          visibility,
          isConsent,
          templatePart: { id: "templatePart", label: "模板片段", fields: [] }
        }
      : {
          templateType: "0",
          templateName: templateName || "未命名数据模板",
          ...(fullDesc ? { templateDescription: fullDesc } : {}),
          visibility,
          isConsent,
          ...(directoryId ? { directoryId } : {}),
          object: { id: "object", label: "对象", fields: [] },
          operations: [],
          results: []
        };

  const fieldCount = countTemplateDesignIRFields(ir);
  return {
    preview: {
      templateType,
      templateName: templateName || (templateType === "1" ? "未命名模板片段" : "未命名数据模板"),
      ...(shortDesc ? { templateDescription: shortDesc } : {}),
      visibility,
      isConsent,
      ...(directoryId ? { directoryId } : {}),
      fieldCount,
      hasTemplateJson: Boolean(decompiled && fieldCount > 0)
    },
    ir
  };
}

/**
 * Parses `datasetName` and `createTime` out of the platform's `/create/upload-data`
 * `"发现暂存数据"` dialog body text.
 */
export function parseUploadDraftDialogMeta(bodyText: string): {
  datasetName: string;
  createTime: string;
} {
  const cleaned = String(bodyText || "").replace(/\r\n?/g, "\n");
  const dsMatch = /数据集[：:]\s*([^\n]+?)(?=\s+暂存时间[：:]|\s+是否继续填写|\n|$)/.exec(cleaned);
  const timeMatch = /暂存时间[：:]\s*([^\n]+?)(?=\s+是否继续填写|\n|$)/.exec(cleaned);
  return {
    datasetName: (dsMatch?.[1] || "").trim() || "未知数据集",
    createTime: (timeMatch?.[1] || "").trim()
  };
}

export function buildDraftRecoverySignature(params: {
  kind: DraftRecoveryKind;
  pathname: string;
  hasTemplateOption?: boolean;
  hasFragmentOption?: boolean;
  editTemplateId?: string | null;
  datasetName?: string;
  createTime?: string;
  pendingNewTemplateName?: string;
}): string {
  const path = params.pathname.replace(/\/+$/, "");
  const conflict = params.pendingNewTemplateName ? `:new=${params.pendingNewTemplateName.trim()}` : "";
  if (params.kind === "template_autosave") {
    const opts = `${params.hasTemplateOption ? "T" : ""}${params.hasFragmentOption ? "F" : ""}`;
    const edit = params.editTemplateId ? `:id=${params.editTemplateId}` : "";
    return `template_autosave:${path}:${opts}${edit}${conflict}`;
  }
  return `upload_form_draft:${path}:${(params.datasetName || "").trim()}:${(params.createTime || "").trim()}`;
}

/**
 * Classifies what Step 2 continuation stage to present once the editor page finishes settling.
 */
export function resolveEditorStepStage(params: {
  widgetCount: number;
  uninjectedFieldCount?: number;
}): {
  step: "editor_empty" | "editor_ready";
  hasUninjectedDraftFields: boolean;
} {
  if (params.widgetCount > 0) {
    return { step: "editor_ready", hasUninjectedDraftFields: false };
  }
  return {
    step: "editor_empty",
    hasUninjectedDraftFields: (params.uninjectedFieldCount || 0) > 0
  };
}

/**
 * Builds a structured Chinese prompt for `template_design_agent` from the current Step 1 / editor
 * metadata so users landing on an empty (or partially filled) Step 2 canvas can generate fields
 * in one click without retyping their template name and description.
 */
export function buildEditorDesignPromptFromMeta(meta: {
  templateType: "0" | "1";
  templateName: string;
  visibility: "0" | "1";
  directoryId?: string;
  directoryName?: string;
  templateDescription?: string;
  existingWidgetCount?: number;
  missingSections?: readonly string[];
}): string {
  const isFrag = meta.templateType === "1";
  const typeLabel = isFrag ? "模板片段" : "数据模板";
  const visLabel = meta.visibility === "0" ? "公开" : "私有";
  const name = meta.templateName.trim() || (isFrag ? "未命名模板片段" : "未命名数据模板");
  const lines = [
    `请基于当前第 1 步已填写的基础设置，帮我设计该${typeLabel}的第 2 步字段结构草案：`,
    `- 模板类型：${typeLabel}`,
    `- 模板名称：${name}`,
    `- 可见范围：${visLabel}`
  ];
  if (!isFrag && (meta.directoryName || meta.directoryId)) {
    const tagText =
      meta.directoryName && meta.directoryId
        ? `${meta.directoryName}（directoryId: ${meta.directoryId}）`
        : meta.directoryName || `directoryId: ${meta.directoryId}`;
    lines.push(`- 模板标签：${tagText}`);
  }
  if (meta.templateDescription?.trim()) {
    lines.push(`- 模板说明：${meta.templateDescription.trim()}`);
  }

  const missing = (meta.missingSections || []).filter(Boolean);
  if ((meta.existingWidgetCount || 0) > 0 && missing.length > 0) {
    lines.push(
      `当前画布已有 ${meta.existingWidgetCount} 个控件，但以下必填区域仍为空：${missing.join("、")}。请保留原有基础设置并输出完整可用的字段草案卡，重点补齐缺失区域，供我预览确认后再填入画布。`
    );
  } else {
    lines.push(
      isFrag
        ? "当前第 2 步片段画布为空，请保留上述名称与基础设置，设计完整的字段结构并输出草案预览卡，供我确认后再一键铺入画布。"
        : "当前第 2 步画布为空，请保留上述名称与基础设置，设计完整的字段结构（确保「对象」「操作」「结果」三个区域均非空）并输出草案预览卡，供我确认后再一键铺入画布。"
    );
  }
  return lines.join("\n");
}
