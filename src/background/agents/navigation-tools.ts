import { tool } from "@langchain/core/tools";
import { z } from "zod";
import type {
  AgentActionCard,
  PageNavigationCardData,
  PlatformNavCandidate
} from "../../shared/constants.js";
import {
  buildPlatformUrl,
  extractOfflineSearchHint,
  flattenBackendRouters,
  getCommonFallbackRoutes,
  isSamePlatformLocation,
  MAX_NAV_CANDIDATES,
  routeDefToNavCandidate,
  scorePlatformRoutes,
  VERIFIED_PLATFORM_ROUTES,
  type PlatformRouteDef
} from "../../shared/platform-routes.js";
import type { PlatformApiClient, PlatformDatasetItem } from "../platform-api.js";

export type NavTargetIntent = "view" | "manage" | "upload" | "create" | "edit" | "search";

export interface NavigationSuggestionInput {
  query: string;
  entityType?: "auto" | "page" | "dataset" | "template" | "search";
  entityKeyword?: string;
  datasetId?: string;
  routeIds?: string[];
  targetIntent?: NavTargetIntent;
  reasonByRouteId?: Record<string, string>;
  limit?: number;
}

export interface NavigationSessionCache {
  authorized?: boolean;
  permittedDynamicPaths?: Set<string> | null;
  permittedDynamicTitles?: Set<string> | null;
  isSearchBlacklisted?: boolean | null;
  catalog?: PlatformRouteDef[];
  writableDatasets?: PlatformDatasetItem[];
  userDatasets?: PlatformDatasetItem[];
  passedDatasets?: PlatformDatasetItem[];
}

export interface NavigationSuggestionResult {
  card: AgentActionCard;
  data: PageNavigationCardData;
  matchedDatasets: Array<{ datasetId: string; datasetName: string; owned: boolean }>;
  matchedTemplates: Array<{ templateId: string; templateName: string }>;
  discoveredDynamicRoutesCount: number;
}

async function ensureCatalogContext(
  api: PlatformApiClient,
  cache: NavigationSessionCache
): Promise<{
  authorized: boolean;
  permittedDynamicPaths: Set<string> | null;
  permittedDynamicTitles: Set<string> | null;
  isSearchBlacklisted: boolean | null;
  catalog: PlatformRouteDef[];
  discoveredDynamicRoutesCount: number;
}> {
  if (cache.catalog && cache.authorized !== undefined) {
    return {
      authorized: cache.authorized,
      permittedDynamicPaths: cache.permittedDynamicPaths ?? null,
      permittedDynamicTitles: cache.permittedDynamicTitles ?? null,
      isSearchBlacklisted: cache.isSearchBlacklisted ?? null,
      catalog: cache.catalog,
      discoveredDynamicRoutesCount: cache.catalog.length - VERIFIED_PLATFORM_ROUTES.length
    };
  }

  let authorized = false;
  try {
    const auth = await api.getAuthStatus();
    authorized = Boolean(auth.ok && auth.authorized);
  } catch {
    authorized = false;
  }

  let permittedDynamicPaths: Set<string> | null = null;
  let permittedDynamicTitles: Set<string> | null = null;
  let isSearchBlacklisted: boolean | null = null;
  let extraRoutes: PlatformRouteDef[] = [];
  if (authorized) {
    const [routersRes, blRes] = await Promise.all([
      api.getRouters().catch(() => ({ ok: false, routers: [] as unknown[] })),
      api.checkMenuSearchBlacklisted().catch(() => null)
    ]);
    isSearchBlacklisted = blRes;
    if (routersRes.ok && routersRes.routers.length > 0) {
      const flat = flattenBackendRouters(routersRes.routers);
      if (flat.permittedPaths.size > 0) {
        permittedDynamicPaths = flat.permittedPaths;
      }
      if (flat.permittedTitles.size > 0) {
        permittedDynamicTitles = flat.permittedTitles;
      }
      extraRoutes = flat.extraRoutes;
    }
  }

  const catalog = [...VERIFIED_PLATFORM_ROUTES, ...extraRoutes];
  cache.authorized = authorized;
  cache.permittedDynamicPaths = permittedDynamicPaths;
  cache.permittedDynamicTitles = permittedDynamicTitles;
  cache.isSearchBlacklisted = isSearchBlacklisted;
  cache.catalog = catalog;

  return {
    authorized,
    permittedDynamicPaths,
    permittedDynamicTitles,
    isSearchBlacklisted,
    catalog,
    discoveredDynamicRoutesCount: extraRoutes.length
  };
}

function inferIntentFromQuery(rawQuery: string, explicit?: NavTargetIntent): NavTargetIntent {
  if (explicit) return explicit;
  const q = String(rawQuery || "").toLowerCase();
  if (/(?:上传|导入|传数据|批量上传|upload)/.test(q) && !/(?:记录|历史|日志)/.test(q)) return "upload";
  if (/(?:编辑|修改|改一下|调整)/.test(q)) return "edit";
  if (/(?:新建|创建|新增|建一个|建个)/.test(q)) return "create";
  if (/(?:审核|管理|提交审核|数据列表|明细|datalist)/.test(q)) return "manage";
  if (/(?:检索|搜索|搜一下|搜一搜|search)/.test(q)) return "search";
  return "view";
}

function scoreDatasetNameMatch(ds: PlatformDatasetItem, keyword: string): number {
  const kw = keyword.trim().toLowerCase();
  if (!kw) return 0;
  const name = ds.datasetName.toLowerCase();
  const tpl = (ds.templateName || "").toLowerCase();
  if (ds.datasetId === kw) return 120;
  if (name === kw) return 100;
  if (name.startsWith(kw)) return 85;
  if (name.includes(kw)) return 70;
  if (tpl && tpl.includes(kw)) return 52;
  // Sub-token fallback for multi-word queries (e.g. "骨结合 临床")
  const tokens = kw.split(/\s+/).filter((t) => t.length >= 2);
  if (tokens.length >= 2) {
    const hits = tokens.filter((t) => name.includes(t) || tpl.includes(t)).length;
    if (hits > 0) return Math.round((hits / tokens.length) * 60);
  }
  return 0;
}

function pushUniqueCandidate(
  bucket: PlatformNavCandidate[],
  seenPaths: Set<string>,
  candidate: PlatformNavCandidate | null,
  limit: number
): void {
  if (!candidate || bucket.length >= limit) return;
  const key = candidate.fullPath;
  if (seenPaths.has(key)) return;
  seenPaths.add(key);
  bucket.push(candidate);
}

/**
 * Shared verified navigation candidate builder used by BOTH:
 * 1. Workflow Agent's `suggest_navigation_pages` ReAct tool (with LLM semantic reasoning)
 * 2. Zero-LLM / offline fallback when no API key is configured.
 *
 * Guarantees:
 * - Zero fabricated URLs: every URL is constructed from verified platform routes & real API IDs.
 * - Strict same-origin `/database-code/*` canonicalization via `buildPlatformUrl` / `validatePlatformNavUrl`.
 * - Explicit `login_required` / `restricted` access badges (never silently dead-ends).
 * - Graceful degradation to closest list/search entry when entities match 0 records.
 */
export async function buildNavigationSuggestion(
  input: NavigationSuggestionInput,
  deps: {
    api: PlatformApiClient;
    currentUrl?: string | null;
    cache?: NavigationSessionCache;
  }
): Promise<NavigationSuggestionResult> {
  const cache = deps.cache || {};
  const limit = Math.max(1, Math.min(MAX_NAV_CANDIDATES, Math.floor(input.limit ?? MAX_NAV_CANDIDATES)));
  const rawQuery = String(input.query || "").trim();
  const intent = inferIntentFromQuery(rawQuery, input.targetIntent);

  const ctx = await ensureCatalogContext(deps.api, cache);
  const {
    authorized,
    permittedDynamicPaths,
    permittedDynamicTitles,
    isSearchBlacklisted,
    catalog,
    discoveredDynamicRoutesCount
  } = ctx;
  const byId = new Map(catalog.map((r) => [r.id, r]));
  const byPath = new Map(catalog.map((r) => [r.routePath, r]));
  const routeOpts = {
    authorized,
    permittedDynamicPaths,
    permittedDynamicTitles,
    isSearchBlacklisted,
    currentUrl: deps.currentUrl
  };

  const candidates: PlatformNavCandidate[] = [];
  const seen = new Set<string>();
  const matchedDatasets: Array<{ datasetId: string; datasetName: string; owned: boolean }> = [];
  const matchedTemplates: Array<{ templateId: string; templateName: string }> = [];
  const notes: string[] = [];
  let fallbackUsed = false;

  const isExternalMention =
    /(?:https?:\/\/(?!171\.221\.175\.91:50003\b)|百度|淘宝|知乎|谷歌|google|github|bilibili|b站|微信|微博|youtube)/i.test(
      rawQuery
    );

  // Resolve entity type & keyword (auto mode checks lightweight hints without false positives)
  let entityType = input.entityType || "auto";
  let entityKeyword = String(input.entityKeyword || "").trim();
  const explicitDatasetId = String(input.datasetId || "").trim();

  if (entityType === "auto" && !explicitDatasetId && !entityKeyword) {
    const hint = extractOfflineSearchHint(rawQuery);
    if (hint.kind && hint.keyword) {
      entityType = hint.kind;
      entityKeyword = hint.keyword;
    }
  } else if (entityType === "auto" && explicitDatasetId) {
    entityType = "dataset";
  }

  // 1. Dataset entity deep links (verified route.query params from live SPA bundle)
  if (entityType === "dataset" && (explicitDatasetId || entityKeyword)) {
    if (!authorized) {
      fallbackUsed = true;
      notes.push("当前未登录，无法实时查询具体数据集 ID；以下为相关入口（登录后即可直达具体数据集）。");
      const dataLib = byId.get("data-lib");
      const myDs = byId.get("my-datasets");
      const searchHome = byId.get("search-home");
      if (dataLib) {
        pushUniqueCandidate(
          candidates,
          seen,
          routeDefToNavCandidate(dataLib, {
            ...routeOpts,
            kind: "fallback",
            reason: `登录后可在「数据库」中浏览或查找${entityKeyword ? `「${entityKeyword}」` : "目标数据集"}。`
          }),
          limit
        );
      }
      if (myDs) {
        pushUniqueCandidate(
          candidates,
          seen,
          routeDefToNavCandidate(myDs, {
            ...routeOpts,
            kind: "fallback",
            reason: "登录后可查看并管理自己有权限的数据集。"
          }),
          limit
        );
      }
      if (searchHome) {
        pushUniqueCandidate(
          candidates,
          seen,
          routeDefToNavCandidate(searchHome, {
            ...routeOpts,
            kind: "fallback",
            reason: "公开检索入口，无需登录即可打开。"
          }),
          limit
        );
      }
    } else {
      const dsPool = new Map<string, { ds: PlatformDatasetItem; owned: boolean; score: number }>();

      if (explicitDatasetId) {
        const det = await deps.api.getDatasetDetail(explicitDatasetId);
        if (det.ok && det.detail) {
          dsPool.set(det.detail.datasetId, { ds: det.detail, owned: true, score: 130 });
        }
      }

      if (entityKeyword || dsPool.size === 0) {
        const [wRes, uRes, pRes] = await Promise.all([
          cache.writableDatasets
            ? Promise.resolve({ ok: true, datasets: cache.writableDatasets })
            : deps.api.getWritableDatasets().then((r) => {
                if (r.ok) cache.writableDatasets = r.datasets;
                return r;
              }),
          cache.userDatasets
            ? Promise.resolve({ ok: true, datasets: cache.userDatasets })
            : deps.api.getUserDatasets(1, 50).then((r) => {
                if (r.ok) cache.userDatasets = r.datasets;
                return r;
              }),
          cache.passedDatasets
            ? Promise.resolve({ ok: true, datasets: cache.passedDatasets })
            : deps.api.getPlatformPassedDatasets(1, 50).then((r) => {
                if (r.ok) cache.passedDatasets = r.datasets;
                return r;
              })
        ]);

        const kw = entityKeyword || explicitDatasetId;
        const mergeRows = (rows: PlatformDatasetItem[], owned: boolean) => {
          for (const ds of rows) {
            const sc = scoreDatasetNameMatch(ds, kw);
            if (sc <= 0) continue;
            const prev = dsPool.get(ds.datasetId);
            const mergedDs: PlatformDatasetItem = prev
              ? {
                  ...prev.ds,
                  ...ds,
                  dataCount: ds.dataCount ?? prev.ds.dataCount,
                  templateId: ds.templateId || prev.ds.templateId,
                  templateName: ds.templateName || prev.ds.templateName,
                  reviewStatus: ds.reviewStatus ?? prev.ds.reviewStatus,
                  writable: prev.ds.writable || ds.writable
                }
              : ds;
            const isOwned = Boolean(prev?.owned || owned);
            const boosted = sc + (isOwned && (intent === "manage" || intent === "upload" || intent === "edit") ? 8 : 0);
            dsPool.set(ds.datasetId, {
              ds: mergedDs,
              owned: isOwned,
              score: Math.max(prev?.score ?? 0, boosted)
            });
          }
        };

        if (wRes.ok) mergeRows(wRes.datasets, true);
        if (uRes.ok) mergeRows(uRes.datasets, true);
        if (pRes.ok) mergeRows(pRes.datasets, false);
      }

      const ranked = [...dsPool.values()].sort((a, b) => b.score - a.score).slice(0, 3);
      if (ranked.length > 0) {
        const uploadRoute = byId.get("upload-data");
        const createDsRoute = byId.get("create-data-set");
        for (const { ds, owned } of ranked) {
          matchedDatasets.push({ datasetId: ds.datasetId, datasetName: ds.datasetName, owned });
          const countHint = ds.dataCount != null ? ` · ${ds.dataCount.toLocaleString()} 条数据` : "";

          if (intent === "upload" && uploadRoute) {
            pushUniqueCandidate(
              candidates,
              seen,
              routeDefToNavCandidate(uploadRoute, {
                ...routeOpts,
                kind: "dataset",
                titleOverride: `上传至：${ds.datasetName}`,
                entityLabel: `ID ${ds.datasetId}`,
                query: { dataset_id: ds.datasetId },
                reason: owned
                  ? `直达上传数据页并携带目标数据集参数（${ds.templateName || "已绑定模板"}${countHint}）。`
                  : `进入上传数据页（提示：当前账号可能对该公开数据集无写入权限${countHint}）。`
              }),
              limit
            );
          } else if (intent === "edit" && createDsRoute) {
            pushUniqueCandidate(
              candidates,
              seen,
              routeDefToNavCandidate(createDsRoute, {
                ...routeOpts,
                kind: "dataset",
                titleOverride: `编辑数据集：${ds.datasetName}`,
                entityLabel: `ID ${ds.datasetId}`,
                query: { datasetId: ds.datasetId },
                reason: `打开数据集配置页修改「${ds.datasetName}」基本信息与可见范围。`
              }),
              limit
            );
          } else if (owned && intent === "manage") {
            const built = buildPlatformUrl("/user-info/data-set/datalist", {
              dataset_id: ds.datasetId,
              template_id: ds.templateId,
              dataset_name: ds.datasetName,
              reviewStatus: ds.reviewStatus,
              dataCount: ds.dataCount
            });
            if (built) {
              pushUniqueCandidate(
                candidates,
                seen,
                {
                  id: `ds-manage:${ds.datasetId}`,
                  title: `管理数据：${ds.datasetName}`,
                  module: "个人中心 / 数据集管理",
                  url: built.url,
                  fullPath: built.fullPath,
                  routePath: built.routePath,
                  kind: "dataset",
                  accessStatus: "accessible",
                  entityLabel: `ID ${ds.datasetId}`,
                  reason: `进入该数据集的数据明细列表与审核提交页${countHint}。`,
                  isCurrent: isSamePlatformLocation(deps.currentUrl, built.url)
                },
                limit
              );
            }
          } else if (owned) {
            const infoUrl = buildPlatformUrl("/user-info/check-data-set-info", {
              dataset_id: ds.datasetId,
              template_id: ds.templateId,
              dataCount: ds.dataCount,
              type: "home",
              view: "1"
            });
            if (infoUrl) {
              pushUniqueCandidate(
                candidates,
                seen,
                {
                  id: `ds-info:${ds.datasetId}`,
                  title: `查看数据集：${ds.datasetName}`,
                  module: "个人中心 / 我的数据集",
                  url: infoUrl.url,
                  fullPath: infoUrl.fullPath,
                  routePath: infoUrl.routePath,
                  kind: "dataset",
                  accessStatus: "accessible",
                  entityLabel: `ID ${ds.datasetId}`,
                  reason: `查看「${ds.datasetName}」详情与数据记录${countHint}。`,
                  isCurrent: isSamePlatformLocation(deps.currentUrl, infoUrl.url)
                },
                limit
              );
            }
            // When exactly 1 dataset matched, also surface its management/upload companion cards
            if (ranked.length === 1) {
              const listUrl = buildPlatformUrl("/user-info/data-set/datalist", {
                dataset_id: ds.datasetId,
                template_id: ds.templateId,
                dataset_name: ds.datasetName,
                reviewStatus: ds.reviewStatus,
                dataCount: ds.dataCount
              });
              if (listUrl) {
                pushUniqueCandidate(
                  candidates,
                  seen,
                  {
                    id: `ds-datalist:${ds.datasetId}`,
                    title: `管理/提交审核：${ds.datasetName}`,
                    module: "个人中心 / 数据集管理",
                    url: listUrl.url,
                    fullPath: listUrl.fullPath,
                    routePath: listUrl.routePath,
                    kind: "dataset",
                    accessStatus: "accessible",
                    entityLabel: `ID ${ds.datasetId}`,
                    reason: "查看入库条目、批量管理或提交审核。",
                    isCurrent: isSamePlatformLocation(deps.currentUrl, listUrl.url)
                  },
                  limit
                );
              }
            }
          } else {
            const passUrl = buildPlatformUrl("/create/check-data-info-pass", {
              dataset_id: ds.datasetId,
              template_id: ds.templateId,
              dataCount: ds.dataCount,
              type: "home"
            });
            if (passUrl) {
              pushUniqueCandidate(
                candidates,
                seen,
                {
                  id: `ds-pass:${ds.datasetId}`,
                  title: `查看公开数据集：${ds.datasetName}`,
                  module: "数据库 / 数据集详情",
                  url: passUrl.url,
                  fullPath: passUrl.fullPath,
                  routePath: passUrl.routePath,
                  kind: "dataset",
                  accessStatus: "accessible",
                  entityLabel: `ID ${ds.datasetId}`,
                  reason: `直达数据库公开数据集详情页${countHint}。`,
                  isCurrent: isSamePlatformLocation(deps.currentUrl, passUrl.url)
                },
                limit
              );
            }
          }
        }
      } else {
        fallbackUsed = true;
        const label = entityKeyword || explicitDatasetId;
        notes.push(`未查到名称或 ID 匹配「${label}」的数据集，已降级推荐最接近的列表与检索入口。`);
        const dataLib = byId.get("data-lib");
        const myDs = byId.get("my-datasets");
        if (dataLib) {
          pushUniqueCandidate(
            candidates,
            seen,
            routeDefToNavCandidate(dataLib, {
              ...routeOpts,
              kind: "fallback",
              reason: `进入全站数据库目录浏览查找「${label}」。`
            }),
            limit
          );
        }
        if (myDs) {
          pushUniqueCandidate(
            candidates,
            seen,
            routeDefToNavCandidate(myDs, {
              ...routeOpts,
              kind: "fallback",
              reason: `在「我的数据集」中查看自己创建的或待审核的数据集。`
            }),
            limit
          );
        }
        if (entityKeyword) {
          const searchBuilt = buildPlatformUrl("/search", { search: entityKeyword });
          if (searchBuilt) {
            const searchBlocked = isSearchBlacklisted === true;
            pushUniqueCandidate(
              candidates,
              seen,
              {
                id: `search:${entityKeyword}`,
                title: `检索「${entityKeyword}」`,
                module: "数据检索 / 搜索结果",
                url: searchBuilt.url,
                fullPath: searchBuilt.fullPath,
                routePath: searchBuilt.routePath,
                kind: "search",
                accessStatus: searchBlocked ? "restricted" : "accessible",
                ...(searchBlocked ? { accessNote: "当前账号已被限制访问数据检索" } : {}),
                entityLabel: entityKeyword,
                reason: searchBlocked
                  ? "平台检测到当前账号处于检索黑名单限制状态，暂无法使用全站数据检索。"
                  : `直接带关键词「${entityKeyword}」进入全站数据检索结果页。`,
                isCurrent: isSamePlatformLocation(deps.currentUrl, searchBuilt.url)
              },
              limit
            );
          }
        }
      }
    }
  }

  // 2. Template entity resolution (platform opens template preview in modal — NO dedicated detail URL!)
  if (entityType === "template" && entityKeyword) {
    const wantsMine = /(?:我的|我建|个人|自建)/.test(rawQuery);
    const tplLib = byId.get("template-library");
    const myTpl = byId.get("my-templates");
    const tplEditor = byId.get("template-editor");

    if (!authorized) {
      fallbackUsed = true;
      notes.push("当前未登录，无法实时检索模板库；且平台模板详情以页内弹窗展示（无独立详情链接）。");
      if (tplLib) {
        pushUniqueCandidate(
          candidates,
          seen,
          routeDefToNavCandidate(tplLib, {
            ...routeOpts,
            kind: "fallback",
            reason: `登录后进入模板库，在搜索框输入「${entityKeyword}」点击弹窗查看详情。`
          }),
          limit
        );
      }
    } else {
      const tRes = await deps.api.searchAccessibleTemplates(entityKeyword, 1, 6, "0");
      const hits = tRes.ok ? tRes.templates : [];
      const myHits = hits.filter((t) => t.sourceScope === "mine_private" || t.sourceScope === "mine_public");
      const pubHits = hits.filter((t) => t.sourceScope === "public_warehouse");
      for (const t of hits.slice(0, 3)) {
        matchedTemplates.push({ templateId: t.templateId, templateName: t.templateName });
      }

      if (hits.length > 0 && intent === "edit" && tplEditor) {
        for (const t of hits.slice(0, 2)) {
          pushUniqueCandidate(
            candidates,
            seen,
            routeDefToNavCandidate(tplEditor, {
              ...routeOpts,
              kind: "template",
              titleOverride: `编辑模板：${t.templateName}`,
              entityLabel: `ID ${t.templateId}`,
              query: { templateId: t.templateId, templateType: "is_template", editorType: "1" },
              reason: `在模板编辑器中打开「${t.templateName}」（仅对该模板有编辑权限时可保存）。`
            }),
            limit
          );
        }
      }

      if (hits.length > 0) {
        if ((myHits.length > 0 || wantsMine) && myTpl) {
          const mineSummary = myHits
            .slice(0, 2)
            .map((t) => `「${t.templateName}」(${t.visibility === "1" ? "私有" : "公开"}, ID ${t.templateId})`)
            .join("、");
          pushUniqueCandidate(
            candidates,
            seen,
            routeDefToNavCandidate(myTpl, {
              ...routeOpts,
              kind: "template",
              entityLabel: myHits.length > 0 ? `我的模板命中 ${myHits.length} 个` : entityKeyword,
              reason:
                myHits.length > 0
                  ? `已在「我的模板」命中 ${mineSummary}，点击查看或管理详情。`
                  : `在「我的模板」中查找「${entityKeyword}」并弹窗查看详情。`
            }),
            limit
          );
        }
        if (tplLib && (pubHits.length > 0 || myHits.length === 0)) {
          const topNames = (pubHits.length > 0 ? pubHits : hits)
            .slice(0, 2)
            .map((t) => `「${t.templateName}」`)
            .join("、");
          const suffix = pubHits.length > 2 || tRes.publicCount > 2 ? ` 等 ${Math.max(pubHits.length, tRes.publicCount)} 个公开模板` : "";
          const modalNote = `已命中 ${topNames}${suffix}。平台模板详情以页内弹窗打开且不支持 URL 搜索参数，进入后请在搜索框输入「${entityKeyword}」查看。`;
          pushUniqueCandidate(
            candidates,
            seen,
            routeDefToNavCandidate(tplLib, {
              ...routeOpts,
              kind: "template",
              entityLabel: `命中 ${Math.max(pubHits.length, tRes.publicCount || hits.length)} 个`,
              reason: modalNote
            }),
            limit
          );
        }
      } else {
        fallbackUsed = true;
        notes.push(`「我的模板」与公开模板库均未检索到包含「${entityKeyword}」的模板，以下为模板相关入口。`);
        if (wantsMine && myTpl) {
          pushUniqueCandidate(candidates, seen, routeDefToNavCandidate(myTpl, { ...routeOpts, kind: "fallback" }), limit);
        }
        if (tplLib) {
          pushUniqueCandidate(
            candidates,
            seen,
            routeDefToNavCandidate(tplLib, {
              ...routeOpts,
              kind: "fallback",
              reason: `进入模板库手动浏览或换关键词搜索（不支持 URL 关键词参数）。`
            }),
            limit
          );
        }
        if (!wantsMine && myTpl) {
          pushUniqueCandidate(candidates, seen, routeDefToNavCandidate(myTpl, { ...routeOpts, kind: "fallback" }), limit);
        }
        const createTpl = byId.get("create-template-manage");
        if (createTpl) {
          pushUniqueCandidate(
            candidates,
            seen,
            routeDefToNavCandidate(createTpl, {
              ...routeOpts,
              kind: "fallback",
              reason: `若平台尚无「${entityKeyword}」模板，可前往新建自定义模板。`
            }),
            limit
          );
        }
      }
    }
  }

  // 3. Data search deep link (`/search?search=...` — note `/search` requires auth; `/search-home` is public)
  if (entityType === "search" && entityKeyword) {
    const searchBuilt = buildPlatformUrl("/search", { search: entityKeyword });
    if (searchBuilt) {
      const searchBlocked = isSearchBlacklisted === true;
      pushUniqueCandidate(
        candidates,
        seen,
        {
          id: `search:${entityKeyword}`,
          title: `检索数据：${entityKeyword}`,
          module: "数据检索 / 搜索结果",
          url: searchBuilt.url,
          fullPath: searchBuilt.fullPath,
          routePath: searchBuilt.routePath,
          kind: "search",
          accessStatus: searchBlocked
            ? "restricted"
            : authorized
              ? "accessible"
              : "login_required",
          ...(searchBlocked
            ? { accessNote: "当前账号已被限制访问数据检索" }
            : authorized
              ? {}
              : { accessNote: "需先登录" }),
          entityLabel: entityKeyword,
          reason: searchBlocked
            ? "平台检测到当前账号处于检索黑名单限制状态，暂无法使用全站数据检索。"
            : authorized
              ? `直接带关键词「${entityKeyword}」打开全站数据检索结果页。`
              : `带关键词「${entityKeyword}」的搜索结果页需登录后访问，也可先打开下方公开检索首页。`,
          isCurrent: isSamePlatformLocation(deps.currentUrl, searchBuilt.url)
        },
        limit
      );
    }
    const searchHome = byId.get("search-home");
    if (searchHome) {
      pushUniqueCandidate(
        candidates,
        seen,
        routeDefToNavCandidate(searchHome, {
          ...routeOpts,
          reason: "打开数据检索首页，可切换高级条件或化学式检索。"
        }),
        limit
      );
    }
  }

  // 4. Explicit routeIds recommended by LLM (strictly looked up in verified catalog — zero arbitrary URLs!)
  if (Array.isArray(input.routeIds) && input.routeIds.length > 0) {
    for (const ridRaw of input.routeIds) {
      const rid = String(ridRaw || "").trim();
      if (!rid) continue;
      const route = byId.get(rid) || byPath.get(rid) || byPath.get(rid.startsWith("/") ? rid : `/${rid}`);
      if (!route) continue;
      const customReason = input.reasonByRouteId?.[route.id] || input.reasonByRouteId?.[rid];
      pushUniqueCandidate(
        candidates,
        seen,
        routeDefToNavCandidate(route, {
          ...routeOpts,
          reason: customReason ? String(customReason).slice(0, 140) : undefined
        }),
        limit
      );
    }
  }

  // 5. Deterministic menu/route synonym scoring (skipped only when we already filled limit with entity hits)
  if (candidates.length < limit && rawQuery && !isExternalMention) {
    const remaining = limit - candidates.length;
    const scored = scorePlatformRoutes(rawQuery, catalog, remaining + 2);
    for (const { route } of scored) {
      // Avoid crowding a specific entity deep-link result with low-value unrelated pages
      if (candidates.length > 0 && (matchedDatasets.length > 0 || matchedTemplates.length > 0)) {
        if (candidates.length >= Math.min(limit, 4)) break;
      }
      const customReason = input.reasonByRouteId?.[route.id];
      pushUniqueCandidate(
        candidates,
        seen,
        routeDefToNavCandidate(route, {
          ...routeOpts,
          reason: customReason ? String(customReason).slice(0, 140) : undefined
        }),
        limit
      );
    }
  }

  // 6. Unmatched / external-site graceful fallback (NEVER fabricate URLs)
  if (candidates.length === 0) {
    fallbackUsed = true;
    notes.push(
      isExternalMention
        ? "当前助手仅支持材料平台内（/database-code/*）同源页面跳转，不支持跳转到外部网站；以下为平台常用入口："
        : `未找到与「${rawQuery || "当前描述"}」精确匹配的平台页面，以下为常用入口供选择：`
    );
    for (const route of getCommonFallbackRoutes(catalog, limit)) {
      pushUniqueCandidate(
        candidates,
        seen,
        routeDefToNavCandidate(route, {
          ...routeOpts,
          kind: "fallback"
        }),
        limit
      );
    }
  }

  const data: PageNavigationCardData = {
    query: rawQuery,
    ...(notes.length > 0 ? { summaryNote: notes.join(" ") } : {}),
    fallbackUsed,
    authorized,
    candidates
  };

  const card: AgentActionCard = {
    kind: "page_navigation",
    title: fallbackUsed ? "常用页面入口（兜底推荐）" : "候选跳转页面",
    data: data as unknown as Record<string, unknown>
  };

  return {
    card,
    data,
    matchedDatasets,
    matchedTemplates,
    discoveredDynamicRoutesCount
  };
}

/**
 * Creates the read-only LangChain ReAct navigation tool for Workflow Agent.
 * Whenever invoked, emits/updates a single verified `page_navigation` candidate card.
 */
export function createReadOnlyNavigationTools(deps: {
  api: PlatformApiClient;
  currentUrl?: string | null;
  onTrace?: (msg: string) => void;
  onNavigationCard: (card: AgentActionCard) => void;
}) {
  const sessionCache: NavigationSessionCache = {};

  const routeIdHint = VERIFIED_PLATFORM_ROUTES.map((r) => `${r.id}(${r.title})`).join(", ");

  const suggestNavigationPagesTool = tool(
    async ({ query, entityType, entityKeyword, datasetId, routeIds, targetIntent, reasonByRouteId, limit }) => {
      const result = await buildNavigationSuggestion(
        {
          query,
          entityType,
          entityKeyword,
          datasetId,
          routeIds,
          targetIntent,
          reasonByRouteId,
          limit
        },
        {
          api: deps.api,
          currentUrl: deps.currentUrl,
          cache: sessionCache
        }
      );

      deps.onNavigationCard(result.card);
      deps.onTrace?.(
        `[页面导航工具] 生成 ${result.data.candidates.length} 个已核验候选页面（登录=${result.data.authorized ? "是" : "否"}，兜底=${result.data.fallbackUsed ? "是" : "否"}${result.discoveredDynamicRoutesCount > 0 ? `，动态菜单+${result.discoveredDynamicRoutesCount}` : ""}）。`
      );

      return JSON.stringify({
        ok: true,
        authorized: result.data.authorized,
        fallbackUsed: result.data.fallbackUsed,
        summaryNote: result.data.summaryNote || null,
        cardAttached: true,
        matchedDatasets: result.matchedDatasets,
        matchedTemplates: result.matchedTemplates,
        candidates: result.data.candidates.map((c) => ({
          id: c.id,
          title: c.title,
          module: c.module,
          routePath: c.routePath,
          kind: c.kind,
          accessStatus: c.accessStatus,
          accessNote: c.accessNote || null,
          isCurrent: Boolean(c.isCurrent),
          reason: c.reason
        }))
      });
    },
    {
      name: "suggest_navigation_pages",
      description:
        `根据用户想去的功能页、具体数据集、模板或检索关键词，基于平台已核验 Vue 路由与实时权限（GET /dynamics/getRouters）生成最多 5 个可点击的同窗口跳转候选卡片（绝不自动跳转，也不编造 URL）。可选 routeIds：${routeIdHint}。`,
      schema: z.object({
        query: z.string().min(1).describe("用户的导航意图描述或原始请求"),
        entityType: z
          .enum(["auto", "page", "dataset", "template", "search"])
          .optional()
          .describe("目标类型：固定页面=page，具体数据集=dataset，具体模板=template，带关键词检索=search，不确定=auto"),
        entityKeyword: z
          .string()
          .optional()
          .describe("实体名称或检索关键词（如数据集名、模板名、材料关键词）"),
        datasetId: z.string().optional().describe("若已知精确数据集 ID（19 位字符串），可直接传入以直达"),
        routeIds: z
          .array(z.string())
          .max(5)
          .optional()
          .describe("建议优先展示的已知 route id 或 routePath 列表"),
        targetIntent: z
          .enum(["view", "manage", "upload", "create", "edit", "search"])
          .optional()
          .describe("用户到达目标后的动作意图（如 view 查看、manage 管理/提交审核、upload 上传、create 新建、edit 编辑）"),
        reasonByRouteId: z
          .record(z.string(), z.string())
          .optional()
          .describe("可选：为指定 route id 提供一句简短的中文推荐理由"),
        limit: z.number().int().min(1).max(5).optional().describe("最多返回候选数（1..5，默认 5）")
      })
    }
  );

  return [suggestNavigationPagesTool];
}
