import {
  TARGET_ORIGIN,
  TARGET_PATH,
  type PlatformNavAccessStatus,
  type PlatformNavCandidate
} from "./constants.js";

export const MAX_NAV_CANDIDATES = 5;

export interface PlatformRouteDef {
  id: string;
  /** Vue Router path relative to /database-code (no trailing slash, strict: true) */
  routePath: string;
  title: string;
  module: string;
  description: string;
  /** Synonyms & colloquial Chinese/English cues for deterministic scoring */
  keywords: string[];
  /** False only for routes in platform router.beforeEach whiteList */
  requiresAuth: boolean;
  /** True for top-level routes dynamically mounted from GET /dynamics/getRouters */
  isDynamicMenu?: boolean;
  /** True for commonly used top-level entries shown in unmatched fallback */
  isCommonEntry?: boolean;
  /** Default query params if any */
  defaultQuery?: Record<string, string>;
  /** Discovered directly from GET /dynamics/getRouters at runtime */
  discoveredFromServer?: boolean;
}

export interface BackendRouterNode {
  path?: string;
  name?: string;
  hidden?: boolean;
  redirect?: string;
  meta?: {
    title?: string;
    icon?: string;
    activeMenu?: string;
    [key: string]: unknown;
  };
  children?: BackendRouterNode[];
}

/**
 * Verified Vue Router 4 route catalog for http://171.221.175.91:50003/database-code
 * (history mode, base="/database-code", strict=true — no trailing slash on sub-routes).
 * Note: bare `/database-code` returns nginx 404; homepage is `/database-code/home`.
 */
export const VERIFIED_PLATFORM_ROUTES: readonly PlatformRouteDef[] = [
  // ---- Public whiteList routes ----
  {
    id: "home",
    routePath: "/home",
    title: "首页",
    module: "顶部导航",
    description: "平台总览首页，查看统计数据与三步入口（模板创建、数据上传、数据发布）。",
    keywords: ["首页", "主页", "home", "index", "大厅", "门户", "总览", "返回首页", "登录"],
    requiresAuth: false,
    isCommonEntry: true
  },
  {
    id: "search-home",
    routePath: "/search-home",
    title: "数据检索",
    module: "顶部导航",
    description: "全站材料数据检索入口页，支持关键词、化学式与高级条件检索。",
    keywords: ["数据检索", "检索", "搜索", "查询数据", "找数据", "search", "查资料", "高级检索", "化学检索"],
    requiresAuth: false,
    isCommonEntry: true
  },
  {
    id: "register",
    routePath: "/register",
    title: "注册用户",
    module: "账号",
    description: "新用户账号注册页面。",
    keywords: ["注册", "新账号", "register", "开户", "注册用户"],
    requiresAuth: false
  },

  // ---- Dynamic menu routes (mounted via GET /dynamics/getRouters after login) ----
  {
    id: "upload-data",
    routePath: "/create/upload-data",
    title: "上传数据",
    module: "数据上传",
    description: "选择科学分类与数据集，支持在线填写单条数据或批量分片上传 ZIP/Excel/JSON。",
    keywords: [
      "上传数据",
      "数据上传",
      "上传",
      "导入数据",
      "批量上传",
      "在线填写",
      "传数据",
      "upload",
      "提交数据",
      "入库",
      "导入"
    ],
    requiresAuth: true,
    isDynamicMenu: true,
    isCommonEntry: true
  },
  {
    id: "create-data-set",
    routePath: "/create/create-data-set",
    title: "创建数据集",
    module: "数据上传",
    description: "新建数据集并配置所属科学分类、绑定模板、公开/可见范围与简介。",
    keywords: [
      "创建数据集",
      "新建数据集",
      "建数据集",
      "新增数据集",
      "添加数据集",
      "create dataset",
      "建库"
    ],
    requiresAuth: true,
    isDynamicMenu: true
  },
  {
    id: "create-template-manage",
    routePath: "/create-template-manage",
    title: "模板创建",
    module: "顶部导航",
    description: "创建和管理自定义数据模板与模板片段的入口页。",
    keywords: [
      "模板创建",
      "创建模板",
      "新建模板",
      "设计模板",
      "模板管理",
      "做模板",
      "建模板",
      "模板片段创建"
    ],
    requiresAuth: true,
    isDynamicMenu: true
  },
  {
    id: "template-editor",
    routePath: "/create-template-manage/editor",
    title: "创建数据模板编辑器",
    module: "模板创建",
    description: "可视化字段设计器，用于直接新建或编辑数据模板结构。",
    keywords: ["模板编辑器", "编辑模板", "设计字段", "字段编辑器", "editor"],
    requiresAuth: true,
    defaultQuery: { templateType: "is_template" }
  },
  {
    id: "template-rule-config",
    routePath: "/template-rule-config",
    title: "模板规则配置",
    module: "模板创建",
    description: "配置模板字段校验规则与映射规则。",
    keywords: ["模板规则", "规则配置", "校验规则", "template rule"],
    requiresAuth: true
  },
  {
    id: "data-set-publish",
    routePath: "/data-set",
    title: "数据发布",
    module: "顶部导航",
    description: "查看和发布已通过审核的数据集至资源节点中心。",
    keywords: ["数据发布", "发布", "发布数据集", "公开数据", "publish", "上架"],
    requiresAuth: true,
    isDynamicMenu: true
  },
  {
    id: "template-library",
    routePath: "/templateLibrary",
    title: "模板库",
    module: "顶部导航",
    description: "浏览、检索全站公开标准数据模板（点击条目以页内弹窗查看模板详情）。",
    keywords: ["模板库", "公开模板", "标准模板", "找模板", "看模板", "查模板", "浏览模板", "template library"],
    requiresAuth: true,
    isDynamicMenu: true,
    isCommonEntry: true
  },
  {
    id: "data-lib",
    routePath: "/data-lib",
    title: "数据库",
    module: "顶部导航",
    description: "浏览全站已发布/已通过审核的公开数据集目录与数据量。",
    keywords: ["数据库", "数据集库", "公开数据集", "全部数据集", "浏览数据", "数据大厅", "data-lib"],
    requiresAuth: true,
    isDynamicMenu: true,
    isCommonEntry: true
  },

  // ---- Personal center (/user-info/*) static routes ----
  {
    id: "my-datasets",
    routePath: "/user-info/data-set",
    title: "我的数据集",
    module: "个人中心",
    description: "查看当前账号创建与有权限管理的数据集、审核状态及进入数据列表。",
    keywords: [
      "我的数据集",
      "个人数据集",
      "我建的数据集",
      "审核状态",
      "提交审核",
      "数据审核",
      "审核过了没",
      "数据集列表",
      "个人中心"
    ],
    requiresAuth: true,
    isCommonEntry: true
  },
  {
    id: "my-dataset-datalist",
    routePath: "/user-info/data-set/datalist",
    title: "数据集管理",
    module: "个人中心 / 我的数据集",
    description: "管理数据集内具体数据条目、查看入库数据并提交审核。",
    keywords: ["数据集管理", "数据管理", "管理数据", "提交审核", "数据明细", "datalist"],
    requiresAuth: true
  },
  {
    id: "upload-file-list",
    routePath: "/user-info/upload-file-list",
    title: "上传下载记录",
    module: "个人中心",
    description: "查看批量分片上传历史、服务端解析进度/失败日志及文件下载记录。",
    keywords: [
      "上传下载记录",
      "上传记录",
      "上传历史",
      "下载记录",
      "解析记录",
      "解析日志",
      "刚才传的",
      "传的文件",
      "失败记录",
      "历史记录",
      "任务列表"
    ],
    requiresAuth: true,
    isCommonEntry: true
  },
  {
    id: "my-literature",
    routePath: "/user-info/user-literature",
    title: "我的文献集",
    module: "个人中心",
    description: "查看与管理个人创建的文献数据集。",
    keywords: ["我的文献集", "文献集", "文献数据", "文献管理", "论文集", "literature"],
    requiresAuth: true
  },
  {
    id: "my-templates",
    routePath: "/user-info/user-template",
    title: "我的模板",
    module: "个人中心",
    description: "查看、管理当前账号创建的数据模板（页内弹窗查看详情）。",
    keywords: ["我的模板", "个人模板", "我建的模板", "自建模板", "user template"],
    requiresAuth: true
  },
  {
    id: "my-template-fragments",
    routePath: "/user-info/user-template-fragments",
    title: "我的模板片段",
    module: "个人中心",
    description: "查看与管理可复用的自定义模板片段。",
    keywords: ["我的模板片段", "模板片段", "片段", "组件片段", "fragment"],
    requiresAuth: true
  },
  {
    id: "my-collection",
    routePath: "/user-info/user-collection",
    title: "我的收藏",
    module: "个人中心",
    description: "查看已收藏的数据集、数据或模板。",
    keywords: ["我的收藏", "收藏", "收藏夹", "bookmark", "collection"],
    requiresAuth: true
  },
  {
    id: "personal-information",
    routePath: "/user-info/personal-information",
    title: "我的资料",
    module: "个人中心",
    description: "查看当前登录账号的个人信息、所属单位与角色权限。",
    keywords: ["我的资料", "个人信息", "账号信息", "个人资料", "profile", "个人中心", "我是谁"],
    requiresAuth: true
  },
  {
    id: "update-account",
    routePath: "/user-info/personal-information/update-account",
    title: "修改账号信息",
    module: "个人中心 / 我的资料",
    description: "编辑昵称、单位、联系方式等账号资料。",
    keywords: ["修改账号信息", "编辑资料", "完善资料", "改资料", "修改信息", "update account"],
    requiresAuth: true
  },
  {
    id: "password-update",
    routePath: "/user-info/personal-information/password-update",
    title: "修改密码",
    module: "个人中心 / 我的资料",
    description: "修改当前账号的登录密码。",
    keywords: ["修改密码", "改密码", "重置密码", "登录密码", "password"],
    requiresAuth: true
  },
  {
    id: "second-password-update",
    routePath: "/user-info/personal-information/second-password-update",
    title: "修改二级密码",
    module: "个人中心 / 我的资料",
    description: "设置或修改数据加密/敏感操作使用的二级密码。",
    keywords: ["二级密码", "修改二级密码", "设置二级密码", "安全密码", "second password"],
    requiresAuth: true
  }
];

/** Public Vue Router paths listed in router.beforeEach whiteList */
const PUBLIC_WHITE_LIST = new Set(["/home", "/search-home", "/register"]);

/**
 * Normalizes a Vue Router sub-path (relative to `/database-code`), removing duplicate/trailing slashes
 * (Vue Router 4 `strict: true`). Returns null for unsafe or empty segments.
 */
export function normalizeSubRoutePath(raw: string): string | null {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return null;
  if (/[\r\n\0\t]/.test(trimmed)) return null;
  if (/^(?:javascript|data|vbscript|blob|file):/i.test(trimmed)) return null;
  if (trimmed.startsWith("//")) return null;

  let pathOnly = trimmed;
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      if (parsed.origin !== TARGET_ORIGIN) return null;
      pathOnly = parsed.pathname;
    } catch {
      return null;
    }
  }

  // Strip `/database-code` prefix if provided
  if (pathOnly === TARGET_PATH || pathOnly === `${TARGET_PATH}/`) {
    return "/home";
  }
  if (pathOnly.startsWith(`${TARGET_PATH}/`)) {
    pathOnly = pathOnly.slice(TARGET_PATH.length);
  }
  if (!pathOnly.startsWith("/")) {
    pathOnly = `/${pathOnly}`;
  }

  // Disallow dot-segment traversal and backslashes
  if (pathOnly.includes("\\") || /(?:^|\/)\.\.?(?:\/|$)/.test(pathOnly)) {
    return null;
  }

  // Collapse double slashes and strip trailing slash (strict: true)
  const cleaned = pathOnly.replace(/\/{2,}/g, "/").replace(/\/+$/, "");
  return cleaned || "/home";
}

/**
 * Strictly validates and canonicalizes any candidate navigation URL to a same-origin
 * `http://171.221.175.91:50003/database-code/<subpath>[?query]` URL.
 * Rejects cross-origin links, protocol-relative URLs (`//evil`), `javascript:`, `data:`,
 * path traversal (`..`), control characters, and bare `/database-code` (rewritten to `/home`).
 */
export function validatePlatformNavUrl(
  rawUrlOrPath: string
): { ok: true; url: string; fullPath: string; routePath: string; search: string } | { ok: false; reason: string } {
  const raw = String(rawUrlOrPath || "").trim();
  if (!raw) return { ok: false, reason: "EMPTY_URL" };
  if (/[\r\n\0\t]/.test(raw)) return { ok: false, reason: "UNSAFE_CONTROL_CHARS" };
  if (raw.includes("\\")) return { ok: false, reason: "UNSAFE_BACKSLASH" };
  if (/^(?:javascript|data|vbscript|blob|file|mailto):/i.test(raw)) {
    return { ok: false, reason: "DISALLOWED_SCHEME" };
  }
  if (raw.startsWith("//")) {
    return { ok: false, reason: "PROTOCOL_RELATIVE_URL" };
  }

  let candidateUrl: string;
  if (/^https?:\/\//i.test(raw)) {
    candidateUrl = raw;
  } else if (raw === TARGET_PATH || raw === `${TARGET_PATH}/`) {
    candidateUrl = `${TARGET_ORIGIN}${TARGET_PATH}/home`;
  } else if (raw.startsWith(`${TARGET_PATH}/`) || raw.startsWith(`${TARGET_PATH}?`)) {
    const rest = raw.slice(TARGET_PATH.length);
    candidateUrl = rest.startsWith("?")
      ? `${TARGET_ORIGIN}${TARGET_PATH}/home${rest}`
      : `${TARGET_ORIGIN}${raw}`;
  } else if (raw.startsWith("/")) {
    candidateUrl = `${TARGET_ORIGIN}${TARGET_PATH}${raw}`;
  } else {
    return { ok: false, reason: "RELATIVE_PATH_NOT_ALLOWED" };
  }

  // Check for raw dot-segment traversal before URL constructor resolves it away
  const pathSegmentRaw = candidateUrl.replace(/^https?:\/\/[^/?#]+/i, "").split(/[?#]/)[0] || "";
  if (/(?:^|\/)\.\.?(?:\/|$)/.test(pathSegmentRaw)) {
    return { ok: false, reason: "PATH_TRAVERSAL" };
  }

  let parsed: URL;
  try {
    parsed = new URL(candidateUrl);
  } catch {
    return { ok: false, reason: "INVALID_URL" };
  }

  if (parsed.origin !== TARGET_ORIGIN) {
    return { ok: false, reason: "CROSS_ORIGIN_BLOCKED" };
  }
  if (parsed.pathname !== TARGET_PATH && !parsed.pathname.startsWith(`${TARGET_PATH}/`)) {
    return { ok: false, reason: "OUTSIDE_PLATFORM_BASE" };
  }

  const subPath = normalizeSubRoutePath(parsed.pathname);
  if (!subPath) {
    return { ok: false, reason: "INVALID_SUB_PATH" };
  }

  const fullPath = `${TARGET_PATH}${subPath}${parsed.search}`;
  return {
    ok: true,
    url: `${TARGET_ORIGIN}${fullPath}`,
    fullPath,
    routePath: subPath,
    search: parsed.search
  };
}

/**
 * Builds a verified platform URL from a sub-route path + query params map.
 */
export function buildPlatformUrl(
  routePath: string,
  query?: Record<string, string | number | null | undefined>
): { url: string; fullPath: string; routePath: string } | null {
  const norm = normalizeSubRoutePath(routePath);
  if (!norm) return null;
  const params = new URLSearchParams();
  if (query) {
    for (const [k, v] of Object.entries(query)) {
      if (v === undefined || v === null) continue;
      const str = String(v).trim();
      if (!str) continue;
      params.set(k, str);
    }
  }
  const qs = params.toString();
  const validated = validatePlatformNavUrl(`${TARGET_PATH}${norm}${qs ? `?${qs}` : ""}`);
  if (!validated.ok) return null;
  return { url: validated.url, fullPath: validated.fullPath, routePath: validated.routePath };
}

/**
 * Compares a candidate URL against a live/current URL to mark 「当前页」 accurately.
 * Matches exact routePath; if candidate specifies entity/search query params (`dataset_id`,
 * `datasetId`, `templateId`, `search`, `id`), requires those query params to match too.
 */
export function isSamePlatformLocation(currentUrl: string | null | undefined, candidateUrl: string): boolean {
  if (!currentUrl) return false;
  const cur = validatePlatformNavUrl(currentUrl);
  const cand = validatePlatformNavUrl(candidateUrl);
  if (!cur.ok || !cand.ok) return false;
  if (cur.routePath !== cand.routePath) return false;

  const candParams = new URLSearchParams(cand.search);
  const curParams = new URLSearchParams(cur.search);
  const identityKeys = ["dataset_id", "datasetId", "templateId", "templateType", "search", "id"];
  for (const key of identityKeys) {
    const cv = (candParams.get(key) || "").trim();
    const rv = (curParams.get(key) || "").trim();
    if (cv !== rv) return false;
  }
  return true;
}

/**
 * Flattens RuoYi / Vue Router tree returned by `GET /dynamics/getRouters`
 * into normalized sub-route paths (`permittedPaths`) plus any extra role-specific
 * routes not already listed in `VERIFIED_PLATFORM_ROUTES`.
 */
export function flattenBackendRouters(nodes: unknown): {
  permittedPaths: Set<string>;
  permittedTitles: Set<string>;
  extraRoutes: PlatformRouteDef[];
} {
  const permittedPaths = new Set<string>();
  const permittedTitles = new Set<string>();
  const extraRoutes: PlatformRouteDef[] = [];
  const knownPaths = new Set(VERIFIED_PLATFORM_ROUTES.map((r) => r.routePath));

  if (!Array.isArray(nodes)) {
    return { permittedPaths, permittedTitles, extraRoutes };
  }

  const walk = (list: unknown[], parentPath: string, parentTitle: string) => {
    for (const raw of list) {
      if (!raw || typeof raw !== "object") continue;
      const node = raw as BackendRouterNode;
      const rawPath = typeof node.path === "string" ? node.path.trim() : "";
      if (/^https?:\/\//i.test(rawPath)) continue; // Ignore external links from backend menus

      let joined = parentPath;
      if (rawPath) {
        if (rawPath.startsWith("/")) {
          joined = rawPath;
        } else {
          joined = `${parentPath.replace(/\/+$/, "")}/${rawPath}`;
        }
      }
      const normPath = joined ? normalizeSubRoutePath(joined) : null;
      const title = typeof node.meta?.title === "string" ? node.meta.title.trim() : "";
      const hasChildren = Array.isArray(node.children) && node.children.length > 0;

      if (title) {
        permittedTitles.add(title);
      }
      if (normPath && normPath !== "/") {
        permittedPaths.add(normPath);
        const strippedIndex = normPath.replace(/\/index$/i, "");
        if (strippedIndex && strippedIndex !== "/") {
          permittedPaths.add(strippedIndex);
        }
      }

      if (hasChildren) {
        walk(node.children!, normPath || parentPath, title || parentTitle);
      } else if (normPath && title && !node.hidden && !knownPaths.has(normPath)) {
        knownPaths.add(normPath);
        extraRoutes.push({
          id: `dyn:${normPath}`,
          routePath: normPath,
          title,
          module: parentTitle || "系统菜单",
          description: `当前账号角色可见的平台功能页（${parentTitle ? `${parentTitle} / ` : ""}${title}）。`,
          keywords: [title, parentTitle, normPath.split("/").filter(Boolean).join(" ")].filter(Boolean),
          requiresAuth: !PUBLIC_WHITE_LIST.has(normPath),
          isDynamicMenu: true,
          discoveredFromServer: true
        });
      }
    }
  };

  walk(nodes, "", "");
  return { permittedPaths, permittedTitles, extraRoutes };
}

function hasPermittedPathInsensitive(permitted: Set<string>, routePath: string): boolean {
  if (permitted.has(routePath)) return true;
  const targetLower = routePath.replace(/\/index$/i, "").toLowerCase();
  for (const p of permitted) {
    if (p.replace(/\/index$/i, "").toLowerCase() === targetLower) return true;
  }
  return false;
}

export function resolveRouteAccessStatus(
  route: PlatformRouteDef,
  options: {
    authorized: boolean;
    permittedDynamicPaths?: Set<string> | null;
    permittedDynamicTitles?: Set<string> | null;
    isSearchBlacklisted?: boolean | null;
  }
): { accessStatus: PlatformNavAccessStatus; accessNote?: string } {
  if (options.isSearchBlacklisted === true && (route.id === "search-home" || route.id === "search-results")) {
    return { accessStatus: "restricted", accessNote: "系统当前已限制检索菜单" };
  }
  if (!options.authorized && route.requiresAuth) {
    return { accessStatus: "login_required", accessNote: "需先登录" };
  }
  if (
    options.authorized &&
    route.isDynamicMenu &&
    !route.discoveredFromServer &&
    options.permittedDynamicPaths &&
    options.permittedDynamicPaths.size > 0 &&
    !hasPermittedPathInsensitive(options.permittedDynamicPaths, route.routePath) &&
    !(options.permittedDynamicTitles && options.permittedDynamicTitles.has(route.title))
  ) {
    return { accessStatus: "restricted", accessNote: "当前账号菜单未授权" };
  }
  return { accessStatus: "accessible" };
}

export function routeDefToNavCandidate(
  route: PlatformRouteDef,
  options: {
    authorized: boolean;
    permittedDynamicPaths?: Set<string> | null;
    permittedDynamicTitles?: Set<string> | null;
    isSearchBlacklisted?: boolean | null;
    currentUrl?: string | null;
    reason?: string;
    kind?: PlatformNavCandidate["kind"];
    query?: Record<string, string | number | null | undefined>;
    titleOverride?: string;
    entityLabel?: string;
  }
): PlatformNavCandidate | null {
  const built = buildPlatformUrl(route.routePath, {
    ...(route.defaultQuery || {}),
    ...(options.query || {})
  });
  if (!built) return null;
  const access = resolveRouteAccessStatus(route, options);
  return {
    id: route.id,
    title: options.titleOverride || route.title,
    module: route.module,
    url: built.url,
    fullPath: built.fullPath,
    routePath: built.routePath,
    reason: options.reason || route.description,
    kind: options.kind || "menu",
    accessStatus: access.accessStatus,
    ...(access.accessNote ? { accessNote: access.accessNote } : {}),
    ...(options.entityLabel ? { entityLabel: options.entityLabel } : {}),
    isCurrent: isSamePlatformLocation(options.currentUrl, built.url)
  };
}

function normalizeQuery(text: string): string {
  return String(text || "")
    .toLowerCase()
    .replace(/[，。！？、；：“”‘’（）()【】[\]《》<>·,.!?;:'"`~]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function stripNavigationFillers(text: string): string {
  return text
    .replace(
      /(?:帮我|请你|请|我想|我要|想要|带我|把我|给我|能不能|可以|麻烦|直接|顺便|马上|立刻|一下|看看|看下|去看|去往|前往|跳转到|跳转|跳到|跳去|切到|切换到|打开|进入|回到|返回|到|去|页面|网页|界面|入口|菜单|哪里|在哪|怎么去|怎么找|的)/g,
      " "
    )
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Lightweight heuristic used ONLY in zero-LLM / offline fallback mode
 * to decide whether a user message is asking to navigate to a platform page.
 */
export function looksLikeNavigationQuery(rawText: string): boolean {
  const q = normalizeQuery(rawText);
  if (!q || q.length > 120) return false;
  if (
    /(?:带我去|去往|前往|跳转|跳到|跳去|切到|切换到|打开|进入|回到|返回|想去|要去|去看看|在哪|哪里看|哪里找|怎么去|导航)/.test(
      q
    )
  ) {
    return true;
  }
  // Exact or near-exact page title / keyword command (e.g. "上传记录" / "模板库" / "我的数据集")
  if (q.length <= 16) {
    for (const r of VERIFIED_PLATFORM_ROUTES) {
      if (q === r.title.toLowerCase()) return true;
      if (r.keywords.some((kw) => kw.length >= 2 && q === kw.toLowerCase())) return true;
    }
  }
  return false;
}

/**
 * Extracts an explicit search keyword if user says e.g. "搜索钛合金数据" / "检索骨植入" / "找钛合金模板".
 */
export function extractOfflineSearchHint(rawText: string): {
  kind: "search" | "template" | "dataset" | null;
  keyword: string;
} {
  const raw = String(rawText || "").trim();
  const tplMatch = raw.match(/(?:搜(?:索)?|查(?:询|看)?|找|打开|去(?:看)?)\s*[「“"']?([^\s，。！？「」“”"']{1,30})[」”"']?\s*(?:的)?模板/);
  if (tplMatch && tplMatch[1] && !/^(?:公开|标准|我的|全部|所有|数据|创建|新建|库|前\d+)$/.test(tplMatch[1])) {
    return { kind: "template", keyword: tplMatch[1] };
  }
  const dsMatch = raw.match(/(?:打开|进入|前往|去(?:看)?|跳转(?:到)?|查(?:看|找)?)\s*[「“"']?([^\s，。！？「」“”"']{2,36})[」”"']?\s*(?:的)?数据集/);
  if (dsMatch && dsMatch[1] && !/^(?:我的|个人|全部|公开|所有|创建|新建|上传|发布|管理|列表)$/.test(dsMatch[1])) {
    return { kind: "dataset", keyword: dsMatch[1] };
  }
  const searchMatch = raw.match(/(?:数据检索|检索|搜索|搜一下|搜一搜|查一下)\s*[「“"':：]?([^\s，。！？「」“”"']{1,30})[」”"']?(?:\s*数据)?$/);
  if (searchMatch && searchMatch[1] && !/^(?:页|页面|首页|入口|记录|模板库|数据库)$/.test(searchMatch[1])) {
    return { kind: "search", keyword: searchMatch[1] };
  }
  return { kind: null, keyword: "" };
}

/**
 * Deterministic synonym/keyword scorer over static + live dynamic platform routes.
 */
export function scorePlatformRoutes(
  rawQuery: string,
  catalog: readonly PlatformRouteDef[],
  limit = MAX_NAV_CANDIDATES
): Array<{ route: PlatformRouteDef; score: number; matchedCue: string }> {
  const full = normalizeQuery(rawQuery);
  const core = stripNavigationFillers(full);
  if (!full) return [];

  const tokens = [
    ...new Set(
      [core, ...core.split(" "), ...full.split(" ")]
        .map((t) => t.trim())
        .filter((t) => t.length >= 2)
    )
  ];

  const scored: Array<{ route: PlatformRouteDef; score: number; matchedCue: string }> = [];

  for (const route of catalog) {
    let score = 0;
    let matchedCue = "";
    const titleLower = route.title.toLowerCase();
    const modLower = route.module.toLowerCase();
    const descLower = route.description.toLowerCase();

    if (core && titleLower === core) {
      score += 100;
      matchedCue = route.title;
    } else if (full.includes(titleLower) && titleLower.length >= 2) {
      score += 80 + titleLower.length;
      matchedCue = route.title;
    } else if (core.length >= 2 && titleLower.includes(core)) {
      score += 65 + core.length;
      matchedCue = route.title;
    }

    for (const kwRaw of route.keywords) {
      const kw = kwRaw.toLowerCase();
      if (!kw) continue;
      if (core && kw === core) {
        if (score < 92) {
          score = 92;
          matchedCue = kwRaw;
        }
      } else if (full.includes(kw)) {
        const bonus = kw.length >= 4 ? 58 : kw.length === 3 ? 46 : 32;
        if (bonus > score) {
          score = bonus;
          matchedCue = kwRaw;
        } else {
          score += Math.min(10, kw.length * 2);
        }
      } else if (core.length >= 2 && kw.includes(core)) {
        const bonus = 36 + core.length;
        if (bonus > score) {
          score = bonus;
          matchedCue = kwRaw;
        }
      }
    }

    if (score === 0 && tokens.length > 0) {
      let partialHits = 0;
      for (const tok of tokens) {
        if (titleLower.includes(tok) || modLower.includes(tok)) {
          partialHits += 2;
          if (!matchedCue) matchedCue = tok;
        } else if (descLower.includes(tok)) {
          partialHits += 1;
          if (!matchedCue) matchedCue = tok;
        }
      }
      if (partialHits > 0) {
        score = Math.min(35, partialHits * 11);
      }
    }

    // Disambiguate "上传数据" vs "上传下载记录"
    if (route.id === "upload-file-list" && /(?:记录|历史|日志|失败|进度|刚才传|过了没)/.test(full)) {
      score += 24;
    }
    if (route.id === "create-data-set" && /(?:新建|创建|新增|建一个|建个).{0,4}数据集/.test(full)) {
      score += 32;
    }
    if (route.id === "my-datasets" && /(?:审核|提交审核|我建|我的|个人).{0,4}(?:数据|集)/.test(full)) {
      score += 22;
    }
    if (route.id === "second-password-update" && /二级/.test(full)) {
      score += 35;
    }
    if (route.id === "password-update" && /二级/.test(full)) {
      score -= 20;
    }

    if (score >= 22) {
      scored.push({ route, score, matchedCue });
    }
  }

  scored.sort((a, b) => b.score - a.score || Number(Boolean(b.route.isCommonEntry)) - Number(Boolean(a.route.isCommonEntry)));
  return scored.slice(0, Math.max(1, limit));
}

export function getCommonFallbackRoutes(catalog: readonly PlatformRouteDef[], limit = MAX_NAV_CANDIDATES): PlatformRouteDef[] {
  const preferredOrder = [
    "home",
    "upload-data",
    "my-datasets",
    "template-library",
    "search-home",
    "upload-file-list",
    "data-lib"
  ];
  const byId = new Map(catalog.map((r) => [r.id, r]));
  const result: PlatformRouteDef[] = [];
  for (const id of preferredOrder) {
    const item = byId.get(id);
    if (item) result.push(item);
    if (result.length >= limit) break;
  }
  return result;
}
