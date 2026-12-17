请根据以下文件预检报告、确定性匹配档位判定与平台真实候选，向用户输出客观简洁的识别结论：

【文件预检】
{{filePreview}}

【校验统计】
阻断错误数：{{blockingCount}}；警告提示数：{{warningCount}}

【确定性匹配档位与阈值结论】
{{matchTierSummary}}
{{allColumnsSection}}
【当前账号可上传候选（含真实 templateJson 字段比对得分）】
{{writableCandidatesJson}}
{{referenceSection}}{{userNoteSection}}
请严格遵守确定性档位结论作答（未匹配 < 40 分时直接停止推荐下一步，不编造不存在的按钮）。
