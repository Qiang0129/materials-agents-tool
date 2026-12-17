# 材料数据多 Agent 上传助手（`materials-agents-tool`）

**简体中文** | [English](./README.en.md)

面向 **材料数据库系统** 的纯 **Chrome / Edge Manifest V3** 多智能体协同扩展（当前版本 **`v1.7.7`**）。无需安装 Python、Node.js 或任何本地后台服务，下载约 **1.04 MB** 离线安装包即可开箱即用。

![材料数据多 Agent 协同助手工作流程](./docs/images/workflow.png)

---

## 核心架构：LangGraph Supervisor + 6 大专精 ReAct 子 Agent

由 `@langchain/langgraph/web` 的 `Supervisor` 中枢统一进行意图路由与状态编排，所有涉及写入、上传、新建、停用或删除的高影响操作均设有**人机协同确认门禁（Human-in-the-Loop）**：

| # | 专精智能体 | 核心职责 |
| :-: | :--- | :--- |
| 1 | **文件解析与校验 Agent**（`file_agent`） | `File.slice()` 零整包解压读取大体积 ZIP 中央目录（174 MB ~ 20 GB 秒级预检）、**19 位 Java Long ID 无损提取**、图片/附件引用完整性核对与致命/警告差异分级拦截 |
| 2 | **数据集与模板匹配推荐 Agent**（`match_agent`） | 精确 ID / 文件名 + 语义理解混合推荐；优先检索当前登录账号有上传权限的数据集，无权限时自动对照全站公开库给出原因说明 |
| 3 | **模板与数据集创建 Agent**（`template_design_agent`） | **双模式创建与画布直操**：自然语言/模板片段一键生成标准模板草案（支持直建或载入编辑器微调）；在模板画布通过原生 SortableJS **拟人化拖拽**完成全部 10 类控件及多级嵌套（容器 / 表格 / 数组 / 生成器）的增删改移与落点顺序自纠；自动联动「创建数据集」科学分类 / 产品分类 / 标签弹窗逐项回填 |
| 4 | **数据转换与在线填报 Agent**（`transform_agent`） | 官方 `.xlsx`/`.json` 模板下载与自主批量打包 ZIP、`apiType 1~10` 确定性校验、Excel/CSV/JSON 多格式草稿转换及在线填报原生暂存回填 |
| 5 | **页面联动与上传诊断 Agent**（`workflow_agent`） | SPA 无刷新页面跳转与表单引导、**官方 5 MiB 自适应并发分片上传引擎**（首片串行注册、1~5 动态并发、300~900s 动态超时、断点续传与 5 阶段进度条）及入库解析报错日志 AI 诊断 |
| 6 | **个人资产与全流程管理 Agent**（`asset_admin_agent`） | 在当前账号合法权限内透视个人模板（含私有模板）、模板片段、数据集与审核记录，经由人工确认卡安全执行收藏、停用/启用与清理操作 |

### 界面与交互亮点
- **悬浮 / 页内左右分屏双视图**：Shadow DOM 完全样式隔离，支持拖动调宽与**浅色 / 护眼深色**双主题一键切换。
- **人机协同交互澄清弹窗**：遇到需求歧义或平台嵌套规则冲突（如表格列内禁止嵌套容器型）时，主动弹出结构化多选方案卡供一键拍板。
- **三档平滑流式阅读 + 思考轨迹折叠**：支持 `柔和 / 标准 / 极速直出` 三档流式速度、折叠思考/工具协作步骤、回答一键复制（自动过滤思考区）与重做。
- **OpenAI 兼容多模型配置**：自动拉取模型列表并按供应商绑定思考等级（`reasoning_effort`），支持**脱敏配置导出/导入**（自动剥离 API Key，便于团队分享）。
- **按账号隔离的多会话历史**：持久化保存在 `chrome.storage.local`，支持关键词检索、时间分组与刷新恢复。

---

## 2 分钟快速安装与无损升级（面向普通用户）

### 1. 下载与安装
1. 前往本仓库右侧 **[Releases 页面](https://github.com/Qiang0129/materials-agents-tool/releases)**，下载最新离线包 `materials-agents-tool-v1.7.7.zip`（约 **1.04 MB**）。
2. 解压后得到 `materials-agents-extension` 文件夹与 `安装与升级说明.txt`；请将 `materials-agents-extension` 复制到本地固定目录（例如 `D:\materials-agents-extension`），**安装后请勿删除或移动该文件夹**。
3. 在浏览器地址栏访问 **`chrome://extensions/`**（Edge 为 **`edge://extensions/`**），开启右上角 **「开发者模式」**。
4. 点击 **「加载已解压的扩展程序」**，选中包含 `manifest.json` 的 **`materials-agents-extension`** 文件夹即可。

### 2. 配置模型供应商
1. 登录目标材料数据库系统页面。
2. 点击页面右下角入口或浏览器扩展图标打开助手，可点击顶栏「分屏切换」获得左右并排工作区。
3. 点击顶栏 **「设置（⚙）」** 进入模型配置页：
   - **自行配置**：点击「＋ 添加供应商」，填入 OpenAI 兼容 `Base URL`（如 `https://.../v1`）与个人 `API Key` → 拉取模型并勾选 → 选择默认思考等级 → 保存。
   - **团队快速导入**：点击 **「导入脱敏配置」** 导入同事分享的 `.sanitized.json`，仅需补填个人 `API Key` 即可使用。

### 3. 后续版本无损升级（保留配置与历史会话）
1. 下载新版 Release 压缩包，将其中的 `materials-agents-extension` 文件夹**直接覆盖**到之前存放的同一个目录。
2. 在 `chrome://extensions/`（或 `edge://extensions/`）中点击本插件的 **「刷新（↻）」** 按钮。
3. 只要插件目录路径不变，浏览器会保留同一扩展 ID，**API Key、模型参数与历史对话记录 100% 保留**。

---

## 提示词外部热更新（无需重新编译）

所有系统与用户提示词均以独立 Markdown 文件存放在 `prompts/` 目录（构建时原样复制至 `dist/prompts/`，不内联进 `background.js`）。修改 `dist/prompts/` 下的 `.md` 文件后，在扩展管理页点击「刷新」即可生效。

---

## 安全与隐私边界

- **凭证隔离**：平台登录态 Cookie 与用户 LLM `API Key` 严格保存在受信任扩展后台（Service Worker & `TRUSTED_CONTEXTS`），绝不注入宿主页面、绝不写入脱敏导出文件、绝不发送给大模型。
- **最小采样脱敏**：表格字段映射仅向大模型发送前 3 行轻量脱敏样本（自动遮蔽 18 位证件号与 11 位手机号），全量数据转换与 `apiType 1~10` 校验均在本地确定性执行。
- **零 `innerHTML` 注入**：所有 Markdown 渲染与交互卡片均采用安全 DOM 构造，严禁浏览器原生 `alert` / `confirm` / `prompt` 弹窗。
- **显式人工确认**：所有创建、修改提交、批量分片上传、停用及删除操作均需用户显式确认方可执行，全程严格受限于当前登录账号的合法平台权限。

---

## 开发者构建与测试

要求：Node.js `>= 20`

```bash
npm install
npm run typecheck   # TypeScript 严格类型检查
npm run build       # 构建自包含 dist/ 目录（含 prompts/ 与 icons/）
npm run package     # 构建并打包纯净离线分发包至 release/materials-agents-tool-v<version>.zip
```
