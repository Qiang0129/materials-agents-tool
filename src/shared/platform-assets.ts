/**
 * Shared platform status enums, personal asset formatters, and zero-dependency
 * intent routing helpers for the 6th sub-agent (`asset_admin_agent`).
 *
 * Verified against `dict-BFnoHybQ.js` and `dynamics-2.6.2.jar`:
 * - `reviewStatus`: "0"=待审核, "1"=已通过, "2"=未通过, "3"=待提交, "4"=审核中, "5"=已完成
 * - `disableStatus`: "1"=正常(启用), "2"=停用, "0"=不可停用
 * - Template `visibility`: "0"=公开, "1"=私有
 * - Dataset `dataVisibility`: "0"=公益, "1"=私有, "2"=高值
 */

export const REVIEW_STATUS_LABELS: Readonly<Record<string, string>> = Object.freeze({
  "0": "待审核",
  "1": "已通过",
  "2": "未通过",
  "3": "待提交",
  "4": "审核中",
  "5": "已完成"
});

export const DISABLE_STATUS_LABELS: Readonly<Record<string, string>> = Object.freeze({
  "0": "不可停用",
  "1": "正常",
  "2": "已停用"
});

export const TEMPLATE_VISIBILITY_LABELS: Readonly<Record<string, string>> = Object.freeze({
  "0": "公开",
  "1": "私有"
});

export const DATASET_VISIBILITY_LABELS: Readonly<Record<string, string>> = Object.freeze({
  "0": "公益",
  "1": "私有",
  "2": "高值"
});

export function formatReviewStatus(code: unknown): string {
  const s = String(code ?? "").trim();
  return REVIEW_STATUS_LABELS[s] || (s ? `状态(${s})` : "未知");
}

export function formatDisableStatus(code: unknown): string {
  const s = String(code ?? "").trim();
  return DISABLE_STATUS_LABELS[s] || (s ? `状态(${s})` : "正常");
}

export function formatTemplateVisibility(code: unknown): string {
  const s = String(code ?? "").trim();
  return TEMPLATE_VISIBILITY_LABELS[s] || (s ? `可见(${s})` : "未知");
}

export function formatDatasetVisibility(code: unknown): string {
  const s = String(code ?? "").trim();
  return DATASET_VISIBILITY_LABELS[s] || (s ? `级别(${s})` : "未知");
}

const PURE_NAV_ASSET_RE =
  /^(?:帮我|请|我想|我要|带我)?(?:去往?|前往|跳转(?:到|去)?|切(?:换)?到|打开|进入|回到|返回)\s*[「“"']?(?:我的模板|我的模板片段|我的数据集|我的收藏|我的资料|个人中心|数据发布|审核记录)[」”"']?(?:页面?|界面|入口)?[。！!]?$/i;

const ASSET_ADMIN_ACTION_RE =
  /(?:(?:删掉?|删除|清理|清除|移除|作废).{0,40}(?:我(?:名下|刚刚?(?:新建|建|创建)|新建|建|创建)?的|测试|私有|这个|该|当前|这几条|指定|部分)?(?:模板片段|数据模板|模板|空?数据集|业务数据|数据记录|记录)|(?:停用|禁用|下架|重新启用|恢复启用|启用).{0,40}(?:模板片段|模板|数据集)|(?:取消)?收藏.{0,40}(?:数据集|模板片段|模板|数据|记录)|(?:提交|发起|送去?|召回|撤回).{0,16}审核|提审.{0,32}(?:数据集|数据)|(?:预发布|发布到?(?:中心|主平台)).{0,32}(?:数据集|模板片段|模板)?|(?:刷新|同步).{0,16}(?:中心)?(?:审核|发布)状态|撤销.{0,80}(?:编辑|删除)|(?:复制|设|标记).{0,80}为?样例(?:数据)?|(?:分卷)?(?:导出|下载).{0,32}(?:这个|该|当前|我的)?数据集(?:里|内|中)?(?:的?(?:全部|业务)?数据|附件)?|数据集.{0,40}(?:分卷)?(?:导出|下载)|(?:查看|查询|列出|查一?下|查不到|看看|搜一?下|找一?下|检索|有哪些|有多少|有没有).{0,32}(?:我(?:名下|刚刚?(?:新建|建|创建)|新建|建|创建|保存)?的?(?:全部|所有)?(?:私有|公开|测试|私有和公开)?(?:模板片段|数据模板|模板|数据集|收藏)|(?:私有|个人)(?:模板片段|数据模板|模板|数据集)|(?:数据集|模板).{0,36}(?:审核(?:记录|日志|进度|状态|驳回)|预发布(?:记录|日志|列表|状态)|驳回原因)|(?:数据集|库)(?:里|内|中)?的?(?:业务)?(?:数据|记录|条目|统计))|(?:这?个|该|当前)?数据集(?:\s*\d{5,30}\s*)?(?:里|内|中)?(?:有几条|有多少条?|有哪些|存了什么|查一下|抽样看).{0,16}(?:数据|记录))/i;

/**
 * Classifies prompts that belong to the dedicated 6th sub-agent `asset_admin_agent`
 * (personal asset inspection, review logs, dataset business records/stats, collections,
 * controlled delete/disable lifecycle actions).
 */
export function isExplicitAssetAdminPrompt(rawPrompt: string): boolean {
  const prompt = String(rawPrompt || "").trim();
  if (!prompt || PURE_NAV_ASSET_RE.test(prompt)) return false;
  // Never hijack explicit download/packaging requests or draft conversion requests
  if (/(?:打包|zip|下载.{0,12}(?:公开|所有|全部|前\d+个?)模板|导出.{0,8}模板)/i.test(prompt)) {
    return false;
  }
  return ASSET_ADMIN_ACTION_RE.test(prompt);
}
