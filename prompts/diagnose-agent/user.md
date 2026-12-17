请针对以下失败的批量上传/解析任务进行专业诊断，并输出可执行的修复建议清单：

【任务基本信息】
- 文件名：{{fileName}}
- 文件 ID（fileId）：{{fileId}}
- 目标数据集：{{datasetName}}（ID: {{datasetId}}）
- 绑定模板：{{templateName}}（ID: {{templateId}}）
- 上传位置：{{sampleLabel}}
- 当前阶段：phase={{phase}}（{{phaseLabel}}）
- 失败摘要：{{failureReason}}

【本地文件预检摘要】
{{filePreview}}

【服务端解析错误明细（parseErrorDetail/list，共 {{errorTotal}} 条，展示前几条）】
{{errorItemsJson}}

【服务端解析日志摘录（parse/log/{{historyRecordId}}）】
{{logExcerpt}}
{{extraNotesSection}}
请按「核心结论 → 关键报错定位 → 修复步骤」输出简洁、准确的中文诊断报告。
