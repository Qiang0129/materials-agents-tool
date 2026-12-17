# 提示词目录说明（`prompts/`）

本目录集中维护「材料数据多 Agent 上传助手」各子 Agent 的外部提示词模板，与 TypeScript 业务代码完全解耦。

## 运行与热更新机制

- 执行 `npm run build` 时，本目录会原样复制到 `dist/prompts/`，**不会内联打包进 `dist/background.js`**。
- 扩展后台（Service Worker）在运行时通过 `chrome.runtime.getURL("prompts/...")` 动态读取对应 `.md` 文件。
- **调试改提示词无需重新编译**：直接编辑 `dist/prompts/` 下对应 `.md` 文件后，在 `chrome://extensions/` 点击「重新加载（🔄）」即可立即生效（确认满意后同步回根目录 `prompts/`）。

## 目录结构与可用占位符

| 文件 | 角色 | 支持的变量占位符 |
| :--- | :--- | :--- |
| `shared/guardrails.md` | 全局公共安全护栏 | 自动注入到各子 Agent 的 `{{guardrails}}` 中 |
| `match-agent/system.md` | 数据集匹配推荐 Agent 系统提示词 | `{{guardrails}}` |
| `match-agent/user.md` | 数据集匹配推荐 Agent 任务模板 | `{{filePreview}}`、`{{blockingCount}}`、`{{warningCount}}`、`{{matchTierSummary}}`、`{{allColumnsSection}}`、`{{writableCandidatesJson}}`、`{{referenceSection}}`、`{{userNoteSection}}` |
| `workflow-agent/system.md` | 页面联动与对话 Agent 系统提示词 | `{{guardrails}}` |
| `workflow-agent/user.md` | 页面联动与对话 Agent 任务模板 | `{{contextSummary}}`、`{{userPrompt}}` |
| `diagnose-agent/system.md` | 上传与解析报错 AI 诊断系统提示词 | `{{guardrails}}` |
| `diagnose-agent/user.md` | 上传与解析报错 AI 诊断任务模板 | `{{fileName}}`、`{{fileId}}`、`{{datasetName}}`、`{{datasetId}}`、`{{templateName}}`、`{{templateId}}`、`{{sampleLabel}}`、`{{phase}}`、`{{phaseLabel}}`、`{{failureReason}}`、`{{filePreview}}`、`{{errorTotal}}`、`{{errorItemsJson}}`、`{{historyRecordId}}`、`{{logExcerpt}}`、`{{extraNotesSection}}` |
| `transform-agent/system.md` | 数据转换与在线填报 Agent 系统提示词 | `{{guardrails}}` |
| `transform-agent/user.md` | 数据转换与在线填报 Agent 任务模板 | `{{modeLabel}}`、`{{datasetInfo}}`、`{{templateInfo}}`、`{{compactSchema}}`、`{{sourceSummary}}`、`{{samplePreview}}`、`{{validationSummary}}`、`{{userPrompt}}` |
| `react/max-steps-fallback.md` | ReAct 达到最大工具步数时的收敛指令 | 无 |
