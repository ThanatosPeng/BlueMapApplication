import { describe, expect, it } from "vitest";
import { buildQuestionsPrompt, buildTaskPrompt, buildVerdictPrompt, parseQuestions, parseTask, parseVerdict } from "./verify";

const node = { title: "JavaScript 核心", sub: "作用域、闭包、原型、异步", desc: "理解闭包", type: "concept" as const };

describe("验证会话的 AI 输出解析", () => {
  it("parseTask 解析代码类题目、标准与起始代码", () => {
    const task = parseTask(
      JSON.stringify({
        kind: "code",
        summary: "用闭包实现计数器",
        criteria: ["计数器能独立累加", "能解释为什么用闭包"],
        task: "写一个 makeCounter()",
        starter: "function makeCounter() {\\n}",
      }),
    );
    expect(task.kind).toBe("code");
    expect(task.criteria).toHaveLength(2);
    expect(task.language).toBe("node");
    expect(task.starter).toContain("makeCounter");
  });

  it("parseTask 容忍代码块包裹；理论类没有 language", () => {
    const task = parseTask(
      '```json\n{"kind":"theory","criteria":["讲清 TDZ"],"task":"解释 let 与 var 的区别"}\n```',
    );
    expect(task.kind).toBe("theory");
    expect(task.language).toBeUndefined();
  });

  it("parseTask 在缺题目或缺标准时抛错", () => {
    expect(() => parseTask('{"kind":"code","criteria":[],"task":"x"}')).toThrow();
    expect(() => parseTask("不是 JSON")).toThrow();
  });

  it("parseQuestions 解析数组、对象数组，并按行兜底", () => {
    expect(parseQuestions('["你为什么用闭包？","边界情况呢？"]')).toHaveLength(2);
    expect(parseQuestions('[{"q":"为什么？"}]')).toEqual(["为什么？"]);
    expect(parseQuestions("1. 为什么用闭包？\n2. 边界情况？")).toHaveLength(2);
  });

  it("parseVerdict 要求 passed 且所有标准都通过才算通过", () => {
    const v = parseVerdict(
      JSON.stringify({
        passed: true,
        criteria: [
          { text: "能独立写出", pass: true, note: "运行通过" },
          { text: "能讲清", pass: false, note: "答非所问" },
        ],
        feedback: "code 对了但没讲清",
        missing: "回看闭包",
      }),
      ["能独立写出", "能讲清"],
    );
    expect(v.passed).toBe(false);
    expect(v.missing).toBe("回看闭包");
    expect(v.criteria).toHaveLength(2);
  });

  it("parseVerdict 在模型漏给标准时按期望标准补齐", () => {
    const v = parseVerdict('{"passed":true,"feedback":"ok"}', ["A", "B"]);
    expect(v.criteria.map((c) => c.text)).toEqual(["A", "B"]);
    expect(v.passed).toBe(true);
  });

  it("prompt 里带上标准、代码与运行结果", () => {
    const task = { kind: "code" as const, summary: "", criteria: ["c1"], task: "写个函数" };
    const verdictPrompt = buildVerdictPrompt(node, task, {
      code: "console.log(1)",
      run: { ok: true, exitCode: 0, output: "1" },
      questions: [{ q: "为什么", a: "因为" }],
    });
    expect(verdictPrompt).toContain("console.log(1)");
    expect(verdictPrompt).toContain("退出码 0");
    expect(verdictPrompt).toContain("为什么");

    const taskPrompt = buildTaskPrompt(node);
    expect(taskPrompt).toContain("JavaScript 核心");
    expect(taskPrompt).toContain("criteria");

    const qPrompt = buildQuestionsPrompt(node, task, "code", null);
    expect(qPrompt).toContain("写个函数");
  });
});
