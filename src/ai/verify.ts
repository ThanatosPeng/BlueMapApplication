import type {
  CriterionVerdict,
  GraphNode,
  RunResult,
  VerificationQuestion,
  VerificationTask,
  VerificationVerdict,
} from "../domain/types";

/**
 * 验证会话的三次 AI 调用：
 *   1) 现场生成验收标准 + 一道实战题
 *   2) 看过代码与运行结果后，现场追问「为什么」
 *   3) 按标准逐条判定
 * 所有输出都要求纯 JSON，解析器要能容忍模型包代码块/带寒暄。
 */

function stripFence(text: string): string {
  return text.replace(/```json/gi, "").replace(/```/g, "").trim();
}

function sliceJson(text: string, open: "{" | "["): string {
  const close = open === "{" ? "}" : "]";
  const start = text.indexOf(open);
  const end = text.lastIndexOf(close);
  return start >= 0 && end > start ? text.slice(start, end + 1) : text;
}

function tryParse(text: string): unknown | null {
  const cleaned = stripFence(text);
  const attempts = [cleaned];
  const arrIdx = cleaned.indexOf("[");
  const objIdx = cleaned.indexOf("{");
  // 先看哪个括号在前面，避免把 [ {"q":...} ] 先截成 {…} 而丢掉数组
  if (arrIdx >= 0 && (objIdx < 0 || arrIdx < objIdx)) attempts.push(sliceJson(cleaned, "["), sliceJson(cleaned, "{"));
  else if (objIdx >= 0) attempts.push(sliceJson(cleaned, "{"), sliceJson(cleaned, "["));
  for (const attempt of attempts) {
    try {
      return JSON.parse(attempt);
    } catch {
      /* try next */
    }
  }
  return null;
}

/** 把「标准」字段统一成字符串数组 */
function toStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => {
      if (typeof item === "string") return item.trim();
      if (item && typeof item === "object") {
        const obj = item as Record<string, unknown>;
        return String(obj.text ?? obj.criterion ?? obj.title ?? obj.q ?? obj.question ?? obj.content ?? "").trim();
      }
      return "";
    })
    .filter(Boolean);
}

export function buildTaskPrompt(
  node: Pick<GraphNode, "title" | "sub" | "desc" | "type">,
): string {
  return [
    "你在为一个学习规划应用现场生成一次「验证关卡」。",
    `节点：${node.title}`,
    `简介：${node.sub || "（无）"}`,
    node.desc ? `说明：${node.desc}` : "",
    `节点类型：${node.type}`,
    "",
    "先判断这个节点是「代码类」还是「理论类」：",
    "- 代码类：需要动手写出可运行代码才算会——给一道能在 Node.js 单文件里跑通的实战题（只用标准库，不要外部依赖，不要交互输入）。",
    "- 理论类：只需要能讲清概念——给一道要求口头解释的题。",
    "",
    "要求：",
    "1. criteria 给 2–4 条「可判标准」，每条一句话，改卷时能明确判对/错；",
    "2. task 是给学习者看的题目，具体、有验收点，不要问「你懂了吗」；",
    "3. 代码题给可选 starter（可运行的骨架，不用给答案）；",
    "4. 只输出 JSON，不要 Markdown、不要解释。",
    'JSON 结构：{"kind":"code|theory","summary":"这一关在验什么","criteria":["标准1","标准2"],"task":"题目","starter":"起始代码（可空）"}',
  ]
    .filter(Boolean)
    .join("\n");
}

export function parseTask(text: string): VerificationTask {
  const raw = tryParse(text);
  if (!raw || typeof raw !== "object") {
    throw new Error("AI 返回无法解析，请重试");
  }
  const obj = raw as Record<string, unknown>;
  const criteria = toStringList(obj.criteria);
  const task = String(obj.task ?? obj.question ?? "").trim();
  if (!task || criteria.length === 0) {
    throw new Error("AI 没有给出完整的题目或标准，请重试");
  }
  const kind: VerificationTask["kind"] = obj.kind === "theory" ? "theory" : "code";
  return {
    kind,
    summary: String(obj.summary ?? "").trim() || (kind === "code" ? "写出可运行代码并讲清思路" : "讲清楚这个节点"),
    criteria,
    task,
    starter: typeof obj.starter === "string" && obj.starter.trim() ? obj.starter : undefined,
    language: kind === "code" ? "node" : undefined,
  };
}

export function buildQuestionsPrompt(
  node: Pick<GraphNode, "title" | "sub">,
  task: VerificationTask,
  code: string,
  run: RunResult | null,
): string {
  return [
    `学习者正在验证节点「${node.title}」（${node.sub}）。`,
    `题目：${task.task}`,
    `验收标准：${task.criteria.map((c, i) => `${i + 1}. ${c}`).join("；")}`,
    "学习者的代码：",
    "```",
    code.slice(0, 6000),
    "```",
    run ? `运行结果：exitCode=${run.exitCode} ok=${run.ok}\n${run.output.slice(0, 2000)}` : "（未运行）",
    "",
    "针对学习者自己的实现，出 2–3 个追问，考他是否真的理解：为什么这样实现、解决了什么问题、边界情况怎么处理。",
    "问题要具体到他的代码，不要泛泛问概念。",
    '只输出 JSON 数组：["问题1","问题2"]，不要 Markdown、不要解释。',
  ].join("\n");
}

export function parseQuestions(text: string): string[] {
  const raw = tryParse(text);
  const list = Array.isArray(raw) ? toStringList(raw) : [];
  if (list.length > 0) return list.slice(0, 4);

  // 兜底：按行切
  return stripFence(text)
    .split("\n")
    .map((line) => line.replace(/^[\s\-*\d.、)）]+/, "").trim())
    .filter((line) => line.length > 4)
    .slice(0, 4);
}

export function buildVerdictPrompt(
  node: Pick<GraphNode, "title" | "sub">,
  task: VerificationTask,
  input: { code?: string; answer?: string; run?: RunResult | null; questions?: VerificationQuestion[] },
): string {
  const lines = [
    `你是严格的阅卷人，正在判定学习者是否「真的会」节点「${node.title}」（${node.sub}）。`,
    `题目：${task.task}`,
    `验收标准：${task.criteria.map((c, i) => `${i + 1}. ${c}`).join("；")}`,
  ];

  if (task.kind === "code") {
    lines.push("学习者的代码：", "```", (input.code ?? "").slice(0, 8000), "```");
    if (input.run) {
      lines.push(
        `运行结果：退出码 ${input.run.exitCode}，${input.run.ok ? "运行成功" : "运行失败"}${
          input.run.timedOut ? "（超时）" : ""
        }`,
        "输出：",
        input.run.output.slice(0, 2000),
      );
    } else {
      lines.push("（学习者没有运行代码）");
    }
    lines.push("", "关于实现的追问与回答：");
    for (const [i, qa] of (input.questions ?? []).entries()) {
      lines.push(`Q${i + 1}: ${qa.q}`, `A${i + 1}: ${qa.a || "（未作答）"}`);
    }
    lines.push(
      "",
      "判定规则（必须严格执行）：",
      "- 代码类节点必须同时满足：代码可运行并符合题目要求（写出）AND 能讲清为什么这样实现/解决了什么问题（讲清）；",
      "- 只要有一项不过，passed 就是 false；",
      "- 标准里任何一条不满足，pass 就是 false；",
      "- 没过时 missing 必须明确写出：缺哪条标准、应该回去看哪段知识；",
    );
  } else {
    lines.push("学习者的口头回答：", input.answer ?? "");
    lines.push(
      "",
      "判定规则：",
      "- 理论类节点只需讲清楚核心概念即可算会；",
      "- 标准里任何一条不满足，pass 就是 false；",
      "- 没过时 missing 必须明确写出：缺哪条标准、应该回去看哪段知识；",
    );
  }

  lines.push(
    "",
    "只输出 JSON，不要 Markdown、不要解释。结构：",
    '{"passed": true|false, "criteria": [{"text":"标准原文","pass":true|false,"note":"为什么过/没过"}], "feedback":"总体点评，一两句", "missing":"没过时写清楚缺什么、该回看哪段；过了就写空字符串"}',
  );
  return lines.join("\n");
}

export function parseVerdict(text: string, expectedCriteria: string[]): VerificationVerdict {
  const raw = tryParse(text);
  if (!raw || typeof raw !== "object") {
    throw new Error("AI 的判定结果无法解析，请重试");
  }
  const obj = raw as Record<string, unknown>;

  const rawCriteria = Array.isArray(obj.criteria) ? obj.criteria : [];
  const criteria: CriterionVerdict[] = rawCriteria.map((item, index) => {
    const c = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
    return {
      text: String(c.text ?? c.criterion ?? expectedCriteria[index] ?? `标准 ${index + 1}`).trim(),
      pass: c.pass === true || c.passed === true,
      note: String(c.note ?? c.reason ?? "").trim(),
    };
  });

  // 模型少给/多给标准时，以我们提出来的标准为准补齐
  if (criteria.length === 0) {
    for (const [index, expected] of expectedCriteria.entries()) {
      criteria.push({ text: expected, pass: obj.passed === true, note: "" });
    }
  }

  const allPass = criteria.length > 0 && criteria.every((c) => c.pass);
  return {
    passed: obj.passed === true && allPass,
    criteria,
    feedback: String(obj.feedback ?? obj.summary ?? "").trim() || "（无点评）",
    missing: String(obj.missing ?? "").trim(),
  };
}
