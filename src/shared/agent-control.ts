import type { PageStateSnapshot } from "./constants.js";
import { TARGET_PATH } from "./constants.js";

export interface ParsedPlatformUrlContext {
  routePath: string;
  routeTitle: string;
  urlDatasetId: string | null;
  urlDatasetName: string | null;
  urlTemplateId: string | null;
  urlRecordId: string | null;
  urlDirectoryId: string | null;
}

const ROUTE_TITLES: Readonly<Record<string, string>> = Object.freeze({
  "/home": "首页",
  "/create/upload-data": "上传数据",
  "/create/create-data-set": "创建数据集",
  "/create-template-manage": "模板创建",
  "/create-template-manage/editor": "模板编辑器",
  "/template-rule-config": "模板规则配置",
  "/data-set": "数据发布",
  "/templateLibrary": "模板库",
  "/data-lib": "数据库",
  "/search-home": "数据检索",
  "/search": "数据检索结果",
  "/user-info/data-set": "我的数据集",
  "/user-info/data-set/datalist": "数据集管理",
  "/user-info/user-template": "我的模板",
  "/user-info/user-template-fragments": "我的模板片段",
  "/user-info/upload-file-list": "上传下载记录",
  "/user-info/user-collection": "我的收藏",
  "/user-info/user-literature": "我的文献集",
  "/create/check-data-info": "数据集审核明细",
  "/create/check-data-info-pass": "数据集已通过明细",
  "/create/check-data-info-pass-fb": "数据集预发布明细",
  "/create/check-data-info-stop": "数据集停用明细",
  "/create/data-view": "单条数据详情",
  "/create/data-view-history": "历史数据版本",
  "/create/data-operation-history": "数据操作历史"
});

function pickNumericId(v: string | null | undefined, minDigits = 5): string | null {
  const s = String(v || "").trim();
  return s.length >= minDigits && s.length <= 30 && /^\d+$/.test(s) ? s : null;
}

/**
 * Pure URL parser matching the real platform Vue Router conventions verified from `dist-node`.
 */
export function parsePlatformUrlContext(rawUrl: string): ParsedPlatformUrlContext {
  try {
    const u = new URL(rawUrl);
    let routePath = u.pathname || "/";
    if (routePath.startsWith(TARGET_PATH)) {
      routePath = routePath.slice(TARGET_PATH.length) || "/";
    }
    if (routePath.length > 1) routePath = routePath.replace(/\/+$/, "");

    const q = u.searchParams;
    const isTemplateRoute =
      routePath.startsWith("/create-template-manage") || routePath === "/template-rule-config";
    const isDataRecordRoute =
      routePath === "/create/data-view" || routePath === "/create/data-view-history";

    const urlDatasetId = pickNumericId(q.get("dataset_id") || q.get("datasetId"));
    const rawDsName = (q.get("dataset_name") || q.get("datasetName") || "").trim();
    const urlDatasetName = rawDsName || null;
    const urlTemplateId =
      pickNumericId(q.get("template_id") || q.get("templateId")) ||
      (isTemplateRoute ? pickNumericId(q.get("id")) : null);
    const urlRecordId = isDataRecordRoute ? pickNumericId(q.get("id")) : null;
    const rawDir = (q.get("directoryIds") || q.get("directoryId") || "").split(",")[0];
    const urlDirectoryId = pickNumericId(rawDir, 1);

    const routeTitle =
      ROUTE_TITLES[routePath] ||
      Object.entries(ROUTE_TITLES).find(([prefix]) => prefix !== "/" && routePath.startsWith(`${prefix}/`))?.[1] ||
      "材料数据平台";

    return {
      routePath,
      routeTitle,
      urlDatasetId,
      urlDatasetName,
      urlTemplateId,
      urlRecordId,
      urlDirectoryId
    };
  } catch {
    return {
      routePath: "/",
      routeTitle: "材料数据平台",
      urlDatasetId: null,
      urlDatasetName: null,
      urlTemplateId: null,
      urlRecordId: null,
      urlDirectoryId: null
    };
  }
}

export function hasCapturedPageEntity(pageState?: PageStateSnapshot | null): boolean {
  if (!pageState || pageState.contextIgnored) return false;
  return Boolean(pageState.urlDatasetId || pageState.urlTemplateId || pageState.urlRecordId);
}

export function formatPageContextBadgeText(pageState?: PageStateSnapshot | null): string {
  if (!pageState || pageState.contextIgnored) return "";
  const parts: string[] = [];
  if (pageState.urlDatasetId) {
    const nm = pageState.urlDatasetName || pageState.selectedDatasetName;
    parts.push(
      nm
        ? `数据集「${nm.slice(0, 14)}${nm.length > 14 ? "…" : ""}」`
        : `数据集 ${pageState.urlDatasetId.slice(-6)}`
    );
  }
  if (pageState.urlTemplateId) {
    parts.push(`模板 ${pageState.urlTemplateId.slice(-6)}`);
  }
  if (pageState.urlRecordId) {
    parts.push(`记录 ${pageState.urlRecordId.slice(-6)}`);
  }
  return parts.join(" · ");
}

/**
 * Formats active page context concisely for every sub-agent prompt so users never need to copy 19-digit IDs.
 */
export function formatPageContextForAgent(pageState?: PageStateSnapshot | null): string {
  if (!pageState) return "当前页面：未知";
  const base = `当前页面：${pageState.routeTitle || "平台页面"}（${pageState.routePath || pageState.url}）`;
  if (pageState.contextIgnored) {
    return `${base}（用户已主动解绑当前页面实体上下文，请勿自动假定页面中的数据集/模板 ID）`;
  }
  const bits: string[] = [];
  if (pageState.urlDatasetId) {
    bits.push(
      `当前页数据集 ID=${pageState.urlDatasetId}${
        pageState.urlDatasetName || pageState.selectedDatasetName
          ? `（${pageState.urlDatasetName || pageState.selectedDatasetName}）`
          : ""
      }`
    );
  }
  if (pageState.urlTemplateId) {
    bits.push(`当前页模板 ID=${pageState.urlTemplateId}`);
  }
  if (pageState.urlRecordId) {
    bits.push(`当前页单条记录 ID=${pageState.urlRecordId}`);
  }
  if (pageState.urlDirectoryId) {
    bits.push(`当前页一级模板标签 ID=${pageState.urlDirectoryId}`);
  }
  return bits.length > 0 ? `${base}；已自动感知上下文：${bits.join("，")}` : base;
}

export interface ContextualQuickChip {
  label: string;
  prompt: string;
  /** True = click sends immediately; false = fills composer and focuses so user can add details */
  sendImmediately: boolean;
}

export function buildContextualQuickChips(pageState?: PageStateSnapshot | null): ContextualQuickChip[] {
  const path = pageState?.routePath || "";
  const activeDs = !pageState?.contextIgnored ? pageState?.urlDatasetId : null;
  const activeTpl = !pageState?.contextIgnored ? pageState?.urlTemplateId : null;
  const activeRec = !pageState?.contextIgnored ? pageState?.urlRecordId : null;

  if (activeDs && activeRec) {
    return [
      { label: "收藏此记录", prompt: `收藏数据集 ${activeDs} 的记录 ${activeRec}`, sendImmediately: true },
      { label: "设为样例数据", prompt: `将数据集 ${activeDs} 的记录 ${activeRec} 复制为样例数据`, sendImmediately: true },
      { label: "撤销编辑/删除", prompt: `撤销数据集 ${activeDs} 中记录 ${activeRec} 的编辑或删除操作`, sendImmediately: true },
      { label: "查所属数据集", prompt: `查看数据集 ${activeDs} 的详情与审核记录`, sendImmediately: true }
    ];
  }

  if (activeDs) {
    return [
      { label: "查库内数据", prompt: `查一下当前数据集 ${activeDs} 里有多少条数据，抽样展示前 5 条`, sendImmediately: true },
      { label: "提交审核", prompt: `帮我将当前数据集 ${activeDs} 提交审核`, sendImmediately: true },
      { label: "官方分卷导出", prompt: `帮我把当前数据集 ${activeDs} 准备官方分卷导出`, sendImmediately: true },
      { label: "修改元信息", prompt: `修改数据集 ${activeDs} 的摘要/分类/标签：`, sendImmediately: false }
    ];
  }

  if (path === "/user-info/user-template" || path === "/user-info/user-template-fragments") {
    return [
      { label: "查我的模板", prompt: "列出我名下全部数据模板（含私有与审核状态）", sendImmediately: true },
      { label: "AI 新建模板", prompt: "帮我设计一个数据模板，主题是：", sendImmediately: false },
      { label: "编辑已有模板", prompt: "帮我修改我的模板：", sendImmediately: false },
      { label: "清理测试模板", prompt: "帮我删除我名下的测试模板：", sendImmediately: false }
    ];
  }

  if (path === "/user-info/data-set" || path === "/user-info/data-set/datalist") {
    return [
      { label: "查我的数据集", prompt: "列出我名下全部数据集及数据量、审核状态", sendImmediately: true },
      { label: "AI 建数据集", prompt: "帮我基于我的模板新建一个数据集：", sendImmediately: false },
      { label: "查我的收藏", prompt: "查一下我收藏了哪些数据集和模板", sendImmediately: true },
      { label: "批量导出/提审", prompt: "帮我把数据集导出或提交审核：", sendImmediately: false }
    ];
  }

  if (path === "/data-set") {
    return [
      { label: "查待预发布列表", prompt: "查一下当前有哪些待预发布或发布审核中的数据集", sendImmediately: true },
      { label: "预发布数据集", prompt: "帮我将以下数据集提交预发布至中心：", sendImmediately: false },
      { label: "同步审核状态", prompt: "帮我刷新中心最新审核状态，对象是：", sendImmediately: false }
    ];
  }

  if (path === "/user-info/upload-file-list") {
    return [
      { label: "查看最近上传", prompt: "查看我最近的上传与解析历史记录", sendImmediately: true },
      { label: "诊断失败任务", prompt: "请帮我拉取最近一次解析失败的错误明细与日志并给出修复方案", sendImmediately: true }
    ];
  }

  if (path === "/create/create-data-set") {
    return [
      {
        label: "AI 生成数据集草案",
        prompt: activeTpl
          ? `请基于模板 ${activeTpl} 帮我检索科学分类、产品分类与标签，生成规范的数据集创建草案`
          : "请结合我名下最新可用的模板，帮我起草一份数据集创建草案",
        sendImmediately: true
      },
      { label: "查我的模板", prompt: "列出我名下全部私有和公开数据模板", sendImmediately: true }
    ];
  }

  if (path.startsWith("/create-template-manage") || path === "/template-rule-config") {
    return [
      { label: "AI 设计新模板", prompt: "帮我设计一个数据模板，主题是：", sendImmediately: false },
      ...(activeTpl
        ? [{ label: "加载当前模板修改", prompt: `请加载模板 ${activeTpl} 进入编辑模式，我想调整：`, sendImmediately: false }]
        : []),
      { label: "查我的模板片段", prompt: "列出我名下全部模板片段", sendImmediately: true }
    ];
  }

  return [
    { label: "查我的模板", prompt: "列出我名下全部数据模板（含私有模板）", sendImmediately: true },
    { label: "查我的数据集", prompt: "列出我名下全部数据集及当前状态", sendImmediately: true },
    { label: "AI 建模板", prompt: "帮我设计一个数据模板，主题是：", sendImmediately: false },
    { label: "AI 建数据集", prompt: "帮我基于我的模板新建一个数据集：", sendImmediately: false }
  ];
}
