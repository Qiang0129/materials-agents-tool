export const SIMULATION_DEFAULT_ROWS = 2;
/** Per-field hold cadence (ms) after populating each simulation control ("舒缓清晰逐格演示"). */
export const SIMULATION_FIELD_HOLD_MS = 240;
/** Brief pause (ms) after clicking each "添加一项" footer so rows visibly unfold. */
export const SIMULATION_ADD_ROW_DELAY_MS = 160;

export type MockFieldInputKind = "text" | "number" | "range" | "date" | "textarea";

export interface MockValueRequest {
  label?: string;
  placeholder?: string;
  inputKind: MockFieldInputKind;
  rowIndex: number;
  rangeSlot?: "low" | "high" | "val" | "err";
}

function cleanLabelText(raw: string | undefined): string {
  return String(raw || "")
    .replace(/[*：:\s]+/g, " ")
    .replace(/\([^)]*\)|（[^）]*）/g, "")
    .trim();
}

/**
 * Generates deterministic, realistic domain-aware local mock values for the platform's
 * Step 3「数据模拟」dialog (zero network / LLM latency, zero server side effects).
 */
export function generateMockValueForField(req: MockValueRequest): string {
  const idx = Math.max(0, Math.floor(req.rowIndex || 0));
  const label = cleanLabelText(req.label);
  const ph = String(req.placeholder || "").trim();
  const cue = `${label} ${ph}`;

  if (req.inputKind === "range") {
    if (req.rangeSlot === "err" || /误差|偏差|±/.test(ph)) {
      return idx % 2 === 0 ? "0.5" : "0.8";
    }
    if (req.rangeSlot === "val" || /基准|均值|中心/.test(ph)) {
      return idx % 2 === 0 ? "15.0" : "22.5";
    }
    if (req.rangeSlot === "high" || /上限|最大|结束/.test(ph)) {
      return idx % 2 === 0 ? "20.0" : "28.5";
    }
    return idx % 2 === 0 ? "10.0" : "12.5";
  }

  if (
    req.inputKind === "date" ||
    (req.inputKind !== "number" &&
      /(?:日期|时间|送检|出生|入院|出院|手术时间|随访时间|采样|检测时间)/.test(cue))
  ) {
    if (/时间/.test(cue) && !/日期/.test(cue)) {
      return idx % 2 === 0 ? "2026-12-11 09:30" : "2026-12-12 14:20";
    }
    return idx % 2 === 0 ? "2026-12-11" : "2026-12-12";
  }

  const isNumericField =
    req.inputKind === "number" ||
    /^(?:请输入)?数字/.test(ph) ||
    /(?:温度|体温|年龄|身高|体重|心率|血压|呼吸|强度|模量|应力|应变|厚度|直径|长度|宽度|高度|重量|质量|密度|孔隙率|浓度|含量|比例|百分比|剂量|计数|评分|天数|次数|数量|精度|μm)|\b(?:pH|MPa|GPa|mm|nm|mg|mL)\b/i.test(
      label
    );

  if (isNumericField) {
    if (/\bpH\b/i.test(label)) return idx % 2 === 0 ? "7.35" : "7.42";
    if (/体温/.test(label)) return idx % 2 === 0 ? "36.6" : "36.8";
    if (/温度/.test(label)) return idx % 2 === 0 ? "37.0" : "25.0";
    if (/年龄/.test(label)) return idx % 2 === 0 ? "52" : "46";
    if (/身高/.test(label)) return idx % 2 === 0 ? "172" : "165";
    if (/体重/.test(label)) return idx % 2 === 0 ? "68.5" : "58.0";
    if (/心率/.test(label)) return idx % 2 === 0 ? "74" : "78";
    if (/呼吸/.test(label)) return idx % 2 === 0 ? "18" : "17";
    if (/孔隙率|百分比|比例|比率|率/.test(label)) return idx % 2 === 0 ? "68.5" : "72.4";
    if (/强度|模量|应力|\b(?:MPa|GPa)\b/i.test(label)) return idx % 2 === 0 ? "125.6" : "138.4";
    if (/天数|次数|数量|评分/.test(label)) return idx % 2 === 0 ? "3" : "5";
    return idx % 2 === 0 ? "6.42" : "8.15";
  }

  if (/参考范围|正常范围|参考区间|参考值/.test(label)) {
    return idx % 2 === 0 ? "3.5~9.5" : "0~10.0";
  }
  if (/检验套餐|检查套餐|套餐/.test(label)) {
    return idx % 2 === 0 ? "术前体液常规检查" : "术后复查生化套餐";
  }
  if (/检验项目|项目中文|项目名称|检测项目/.test(label)) {
    return idx % 2 === 0 ? "白细胞计数 (WBC)" : "C反应蛋白 (CRP)";
  }
  if (/检查项目|影像项目|检查名称/.test(label)) {
    return idx % 2 === 0 ? "骨盆及患侧髋关节 MRI 平扫" : "患侧骨植入区高分辨率 CT 复查";
  }
  if (/检查所见|影像所见|镜下所见|所见/.test(label)) {
    return idx % 2 === 0
      ? "植入体位置良好，骨界面贴合紧密，未见透亮带及松动征象"
      : "术后随访复查骨小梁连续性良好，周围软组织无明显水肿";
  }
  if (/^(?:检验|检测|实验|测试)?结果$/.test(label) || /测定值|检测值/.test(label)) {
    return idx % 2 === 0 ? "6.42" : "8.15";
  }
  if (/姓名|受试者|患者名/.test(label)) {
    return idx % 2 === 0 ? "模拟受试者A" : "模拟受试者B";
  }
  if (/性别/.test(label)) {
    return idx % 2 === 0 ? "男" : "女";
  }
  if (/编号|编码|ID|批号|样本号|病历号|住院号|代码/i.test(label)) {
    return idx % 2 === 0 ? "SIM-20261211-01" : "SIM-20261211-02";
  }
  if (/植入物|材料|样品|合金|陶瓷|试样/.test(label)) {
    return idx % 2 === 0 ? "多孔钛合金骨植入体-A1" : "羟基磷灰石涂层植入体-B2";
  }
  if (/诊断|疾病|症状|结论|意见|评价|印象/.test(label)) {
    return idx % 2 === 0 ? "植入界面骨整合良好，无松动征象" : "术后随访愈合稳定，未见不良反应";
  }
  if (/医院|单位|科室|机构|厂商|厂家|来源/.test(label)) {
    return idx % 2 === 0 ? "四川大学华西医院骨科" : "国家生物医学材料工程技术研究中心";
  }
  if (/部位|位置|解剖/.test(label)) {
    return idx % 2 === 0 ? "左侧股骨近端" : "右侧胫骨平台";
  }
  if (/方法|工艺|设备|仪器|型号|方式|类型/.test(label)) {
    return idx % 2 === 0 ? "标准测试方法-A" : "标准测试方法-B";
  }
  if (req.inputKind === "textarea" || /备注|说明|描述|经过|摘要|记录|详情/.test(label)) {
    return idx % 2 === 0
      ? "模拟测试记录第 1 条（纯本地示例，仅用于验证数据量统计规则）"
      : "模拟测试记录第 2 条（纯本地示例，仅用于验证数据量统计规则）";
  }

  const base = label ? label.slice(0, 14) : "模拟示例";
  return `${base}-示例${idx + 1}`;
}

export interface ParsedSimulationStats {
  count: number | null;
  modeLabel: string;
}

export function parseSimulationStatsHeader(
  titleText: string | null | undefined,
  modeText?: string | null | undefined
): ParsedSimulationStats {
  const title = String(titleText || "");
  const m = title.match(/数据量为\s*[：:]\s*(\d+)/);
  const count = m ? Number(m[1]) : null;
  const modeClean = String(modeText || "")
    .replace(/^统计模式\s*[：:]\s*/, "")
    .trim();
  return { count, modeLabel: modeClean };
}

export function formatSimulationOutcomeSummary(params: {
  addedItems: number;
  filledControls: number;
  skippedUploadControls: number;
  count: number | null;
  modeLabel: string;
  hasAnyRuleChecked: boolean;
}): { tone: "ok" | "warn"; message: string } {
  const parts: string[] = [];
  if (params.addedItems > 0 || params.filledControls > 0) {
    parts.push(
      `已自动生成模拟数据（新增 ${params.addedItems} 条记录、填充 ${params.filledControls} 项控件）`
    );
  } else {
    parts.push("已打开「数据模拟」弹窗");
  }

  if (params.count !== null) {
    parts.push(`当前算出数据量 = ${params.count}${params.modeLabel ? `（${params.modeLabel}）` : ""}`);
  }

  if (!params.hasAnyRuleChecked && (params.count === null || params.count === 0)) {
    const uploadHint =
      params.skippedUploadControls > 0
        ? `（另已跳过 ${params.skippedUploadControls} 处图片/文件上传控件以避免向服务器传测试文件）`
        : "";
    return {
      tone: "warn",
      message: `${parts.join("，")}。检测到尚未勾选任何统计规则，建议关闭弹窗后先点「一键按整个模板计入」或在左侧勾选具体控件再模拟验算。${uploadHint}`
    };
  }

  if (params.skippedUploadControls > 0) {
    parts.push(
      `已跳过 ${params.skippedUploadControls} 处图片/文件上传控件（不向服务器上传测试文件）`
    );
  }

  return {
    tone: "ok",
    message: `${parts.join("，")}。`
  };
}
