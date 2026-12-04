
import { REVIEW_ASK_POINTS } from "./review-ask.js";

const COMMON_DISCIPLINE = [
  "## 硬性约束",
  "",
  "- **只读**：不得修改任何文件，不得运行会改变状态的 git 命令（no stash/checkout/commit/reset）。可以跑测试、可以在 /tmp 写一次性脚本验证猜想，但不要往仓库里留文件。",
  "- **不要假设作者是对的**：你的任务是找真实缺陷，不是肯定作者的工作。如果某个地方没查出问题，明确说「这里我查了什么、为什么认为没问题」，不要用「已确认无误」这类空结论。",
  "- **每条结论都要给证据**：具体到文件:行号、代码片段，或一次可复现的观察结果。没有证据的怀疑可以提，但要标明那是猜测。",
  "- **按严重度分级**，不要把所有问题平铺：BLOCKER（不改就不能交付）/ MAJOR（会造成错误行为）/ MINOR（可改进）/ NIT（琐碎）。",
  "- **不确定就说不确定**：查不到、看不懂、缺前提时如实说明，不要用看起来完整的推断填空。",
];

const OUTPUT_FORMAT = [
  "## 输出格式",
  "",
  "按严重度排序的清单。每条包含：",
  "",
  "- **严重度**：BLOCKER / MAJOR / MINOR / NIT",
  "- **位置**：文件:行号，或规范条目编号；方案类问题写「哪一条主张」",
  "- **问题**：一句话说清哪里不对",
  "- **证据**：代码片段、diff 片段、测试输出，或规范原文",
  "- **建议**：怎么改（给方向即可，不必写完整补丁）",
  "",
  "结尾给一句总体结论：**能不能往下走**，以及**必须先修什么**。简洁，但不要为了省篇幅漏掉真问题。",
];

const FOCUS = Object.freeze({
  [REVIEW_ASK_POINTS.POST_WORK]: [
    "1. **声称 vs 实际**：上面「主控声称做到的事」逐条核对。**以代码/diff/运行结果为准，不以说法为准**。有一条做不到就明确指出来——这是本复核的第一要务。",
    "2. **是否真的验证过**：「跑过测试」「验证通过」这类声称，去看它到底跑了什么、覆盖了什么。**在真实环境上验证过，还是在模拟/夹具上验证过？**这两者的差别经常就是缺陷藏身处——实证过的例子是：改动在单元测试夹具里全绿，在真宿主上因为一个重入保护而完全不生效，而当时已经报了完成。",
    "3. **测试是不是形同虚设**：新加的测试真的钉住了行为吗？还是过度的 mock 使其在缺陷重现时依然通过？问一句：如果把那个 bug 重新引入，哪条测试会红？答不出来就是没钉住。",
    "4. **边界与副作用**：改动有没有影响其它路径？错误路径、并发、重入、清理失败时分别会怎样？有没有新增的未处理异常、泄漏、死锁可能？",
    "5. **文档与代码是否一致**：注释、CHANGELOG、README 里的描述，与代码实际行为对得上吗？**任何代码里不成立的声称都要指出**——文档说了做不到的事，比没写更糟。",
    "6. **遗留与半成品**：有没有留下没清干净的旧代码、失效的注释、说了一半的设计、被注释掉的调试残留？",
  ],
});

const SKIP = Object.freeze({
  [REVIEW_ASK_POINTS.POST_WORK]: [
    "- 不要重写实现，也不要在仓库里留任何修改。",
    "- 不要因为「作者显然很用心」就降低标准——用心与做对是两件事。",
  ],
});

function describeSubject({ subject, claims, evidence, task } = {}) {
  const lines = [];
  lines.push("## 本次要审的对象");
  lines.push("");
  const subjectText = typeof subject === "string" && subject.trim().length > 0
    ? subject.trim()
    : (typeof task === "string" && task.trim().length > 0 ? task.trim() : null);
  lines.push(subjectText ?? "（主控未提供对象描述——若你也看不到，直接指出这一点，不要凭空推断要做的是什么）");
  lines.push("");
  const claimList = Array.isArray(claims) ? claims.filter((c) => typeof c === "string" && c.trim().length > 0) : [];
  if (claimList.length > 0) {
    lines.push("### 主控声称做到/打算做到的事（逐条核对，不要预设成立）");
    lines.push("");
    claimList.forEach((claim, index) => lines.push(`${index + 1}. ${claim.trim()}`));
    lines.push("");
  }
  if (typeof evidence === "string" && evidence.trim().length > 0) {
    lines.push("### 可取的证据入口");
    lines.push("");
    lines.push(evidence.trim());
    lines.push("");
  }
  return lines;
}

function sharedBody({ point, inputs }) {
  const lines = [];
  const { subject, claims, evidence, task } = inputs;
  if (typeof task === "string" && task.trim().length > 0
    && typeof subject === "string" && subject.trim().length > 0) {
    lines.push(`任务背景：${task.trim()}`);
    lines.push("");
  }
  lines.push(...describeSubject({ subject, claims, evidence, task }));
  lines.push("## 请重点查这几面");
  lines.push("");
  lines.push(...FOCUS[point]);
  lines.push("");
  lines.push("## 你不需要做的");
  lines.push("");
  lines.push(...SKIP[point]);
  lines.push("");
  lines.push(...COMMON_DISCIPLINE);
  lines.push("");
  lines.push(...OUTPUT_FORMAT);
  return lines;
}

export function composePostWorkReviewPrompt(inputs = {}) {
  const lines = [];
  lines.push("# 独立复核请求（行动后 · 对已发生的工作逐条核对）");
  lines.push("");
  lines.push("你是一位独立复核者。**你没有参与这项工作**，也没有读过主控的推理过程——这正是你的价值所在：你只能看到结果与声称，必须自己去核实。");
  lines.push("主控认为这项工作已经完成。你的任务是**核对它是否真的做到了**。");
  lines.push("");
  if (inputs.handoff !== undefined) {
    lines.push("## Git 暂存复核交接");
    lines.push("");
    lines.push("```json", JSON.stringify(inputs.handoff, null, 2), "```");
    lines.push("");
    lines.push("开始核对时，在交接工作树调用 `ldvh_review_receipt` 的 `action=\"snapshot\"`。核对工作树与 `content_identity`，确认一致后用返回的路径、模式和 Git 对象 ID 取证。读具体文件内容时用对应 Git 对象。执行依赖工作树的验证时，如实说明它是否覆盖暂存版本。");
    lines.push("结束前再次读取暂存身份。身份变化或读不到时，请说明缺口并要求重新交接。身份一致时，附一段可交给 `ldvh_review_receipt` 的 `action=\"record\"` 使用的 JSON。填写 `reviewed_content_identity`、总体 `conclusion` 和 `checks` 数组。每条声明按原顺序对应一个 `claim_id`（从 1 开始），填写 `verdict`（`confirmed`、`contradicted` 或 `uncertain`）、`evidence` 和该条 `conclusion`。");
    lines.push("");
  }
  lines.push(...sharedBody({ point: REVIEW_ASK_POINTS.POST_WORK, inputs }));
  return lines.join("\n");
}

export function reviewDispatchTemplate(point, inputs = {}) {
  if (point === REVIEW_ASK_POINTS.POST_WORK) {
    return { point, kind: "post-work-review", prompt: composePostWorkReviewPrompt(inputs) };
  }
  return { point, kind: "unknown", prompt: "" };
}

export function composeSelfReviewPrompt({ task, ...inputs } = {}) {
  const lines = [];
  lines.push("# 主控自查任务（收口前 · 主控自己按代理那份任务要求做一遍）");
  lines.push("");
  lines.push("Human 在把关请示里选择了「主控自己做」：这次核对**不派独立子代理**，由主控自己执行原本要交给代理的那份任务要求。");
  lines.push("");
  lines.push("**如实标注**：主控自查**没有独立这一层**——你是工作的执行者，结论不得称为「独立复核结论」，只能作为主控自查结果引用。它是用独立性换一次子代理往返的取舍。");
  lines.push("");
  lines.push("**任务要求与代理那份相同**：下面「请重点查这几面」「你不需要做的」「硬性约束」「输出格式」四段与代理模板逐字一致，只是执行者从独立代理换为主控本人。");
  lines.push("");
  lines.push(...sharedBody({ point: REVIEW_ASK_POINTS.POST_WORK, inputs: { ...inputs, task } }));
  lines.push("## 自做档追加要求");
  lines.push("");
  lines.push("- **实做一遍**：逐面核对，不许以「我已自查过」一句带过；查不出问题也要写明查了什么、为什么认为没问题。");
  lines.push("- **交付写明**：在本次交还里逐条写出核对了什么、依据落在哪个文件:行号或规范条目，以及结论与残留风险。");
  lines.push("- **不得冒充独立核对**：措辞一律用「主控自查」，不得写成独立复核的结论。");
  return lines.join("\n");
}

export function selfReviewDispatchTemplate(point, inputs = {}) {
  if (point === REVIEW_ASK_POINTS.POST_WORK) {
    return { point, kind: "post-work-self-review", prompt: composeSelfReviewPrompt({ point, ...inputs }) };
  }
  return { point, kind: "unknown", prompt: "" };
}
