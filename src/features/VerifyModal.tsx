import { useEffect, useState } from "react";
import { Alert, Button, Input, Modal, Popconfirm, Space, Spin, Tag, Typography } from "antd";
import { useAppStore } from "../store/useAppStore";
import { createDeepSeek } from "../ai/deepseek";
import { describeAIError } from "../ai/provider";
import {
  buildQuestionsPrompt,
  buildTaskPrompt,
  buildVerdictPrompt,
  parseQuestions,
  parseTask,
  parseVerdict,
} from "../ai/verify";
import type {
  GraphNode,
  RunResult,
  VerificationDraft,
  VerificationRecord,
  VerificationTask,
  VerificationVerdict,
} from "../domain/types";

type Phase = "loading" | "task" | "questions" | "grading" | "done";

/**
 * 验证会话（v0.3）：
 *   AI 现场生成验收标准 + 一道实战题 →
 *   代码节点：写代码 → 本机运行 → AI 追问「为什么」→ 逐条判定（写出 + 讲清）
 *   理论节点：讲清楚 → 逐条判定
 *
 * 草稿（题目、代码、回答、判定）存在 NodeState.verificationDraft 里自动保存：
 *   - 未通过 / 未完成 → 下次打开还是同一道题、同样的作答，可继续
 *   - 通过 → 草稿清空，下次生成新题
 */
export function VerifyModal({
  open,
  node,
  onClose,
}: {
  open: boolean;
  node: GraphNode;
  onClose: () => void;
}) {
  const ai = useAppStore((s) => s.ai);
  const applyVerification = useAppStore((s) => s.applyVerification);
  const setVerificationDraft = useAppStore((s) => s.setVerificationDraft);

  const [phase, setPhase] = useState<Phase>("loading");
  const [task, setTask] = useState<VerificationTask | null>(null);
  const [code, setCode] = useState("");
  const [answer, setAnswer] = useState("");
  const [run, setRun] = useState<RunResult | null>(null);
  const [running, setRunning] = useState(false);
  const [questions, setQuestions] = useState<string[]>([]);
  const [answers, setAnswers] = useState<string[]>([]);
  const [verdict, setVerdict] = useState<VerificationVerdict | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  /** 把改动写回草稿（存进 NodeState → 跟进度一起自动落盘） */
  const updateDraft = (patch: Partial<VerificationDraft>) => {
    const current = useAppStore.getState().progress.nodes[node.id]?.verificationDraft;
    if (!current) return;
    setVerificationDraft(node.id, { ...current, ...patch, updatedAt: Date.now() });
  };

  // 打开时：有草稿就恢复（同一个题目继续），没有才让 AI 出新题
  useEffect(() => {
    if (!open) return;
    let cancelled = false;

    setError(null);
    setBusy(false);
    setRunning(false);

    const draft = useAppStore.getState().progress.nodes[node.id]?.verificationDraft ?? null;
    if (draft) {
      setTask(draft.task);
      setCode(draft.code ?? draft.task.starter ?? "");
      setAnswer(draft.answer ?? "");
      setRun(draft.run ?? null);
      setQuestions(draft.questions ?? []);
      setAnswers(draft.answers ?? (draft.questions ?? []).map(() => ""));
      if (draft.lastVerdict) {
        setVerdict(draft.lastVerdict);
        setPhase("done");
      } else if ((draft.questions?.length ?? 0) > 0) {
        setVerdict(null);
        setPhase("questions");
      } else {
        setVerdict(null);
        setPhase("task");
      }
      return;
    }

    setTask(null);
    setCode("");
    setAnswer("");
    setRun(null);
    setQuestions([]);
    setAnswers([]);
    setVerdict(null);
    setPhase("loading");

    if (!ai.key) {
      setError("还没有配置 DeepSeek Key，先去「配置 DeepSeek」填上");
      setPhase("task");
      return;
    }

    void (async () => {
      try {
        const text = await createDeepSeek(ai).suggest(buildTaskPrompt(node));
        if (cancelled) return;
        const next = parseTask(text);
        setTask(next);
        setCode(next.starter ?? "");
        setPhase("task");
        setVerificationDraft(node.id, {
          task: next,
          code: next.starter ?? "",
          updatedAt: Date.now(),
        });
      } catch (err) {
        if (cancelled) return;
        setError(describeAIError(err));
        setPhase("task");
      }
    })();

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, node.id]);

  // 弹窗打开时锁住页面滚动（滚动只发生在弹窗内部）
  useEffect(() => {
    if (!open) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, [open]);

  const runCode = async () => {
    if (!window.bluemap?.runCode) {
      setError("浏览器里不能运行代码，请用桌面端（npm run electron:start）打开");
      return;
    }
    setRunning(true);
    setRun(null);
    setError(null);
    try {
      const result = await window.bluemap.runCode({ language: "node", code });
      setRun(result);
      updateDraft({ run: result });
    } catch (err) {
      setError(String((err as Error)?.message ?? err));
    } finally {
      setRunning(false);
    }
  };

  const toQuestions = async () => {
    if (!task) return;
    if (!code.trim()) {
      setError("先写出代码再进入追问");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const text = await createDeepSeek(ai).suggest(buildQuestionsPrompt(node, task, code, run));
      const next = parseQuestions(text);
      if (next.length === 0) throw new Error("AI 没给出追问，请重试");
      setQuestions(next);
      setAnswers(next.map(() => ""));
      updateDraft({ questions: next, answers: next.map(() => ""), lastVerdict: null });
      setPhase("questions");
    } catch (err) {
      setError(describeAIError(err));
    } finally {
      setBusy(false);
    }
  };

  const grade = async (qa: { q: string; a: string }[]) => {
    if (!task) return;
    setPhase("grading");
    setError(null);
    try {
      const text = await createDeepSeek(ai).suggest(
        buildVerdictPrompt(node, task, {
          code: task.kind === "code" ? code : undefined,
          answer: task.kind === "theory" ? answer : undefined,
          run: task.kind === "code" ? run : null,
          questions: qa,
        }),
      );
      const v = parseVerdict(text, task.criteria);
      const record: VerificationRecord = {
        id: `v-${Date.now()}`,
        at: Date.now(),
        nodeId: node.id,
        task,
        code: task.kind === "code" ? code : undefined,
        answer: task.kind === "theory" ? answer : undefined,
        run: task.kind === "code" ? run : null,
        questions: qa,
        verdict: v,
      };
      setVerdict(v);
      applyVerification(node.id, record);

      if (v.passed) {
        // 通过了：草稿清空，下次生成新题
        setVerificationDraft(node.id, null);
      } else {
        // 未通过：保留题目和作答，下次还是同一道题
        setVerificationDraft(node.id, {
          task,
          code: task.kind === "code" ? code : undefined,
          answer: task.kind === "theory" ? answer : undefined,
          run: task.kind === "code" ? run : null,
          questions,
          answers: task.kind === "code" ? answers : [],
          lastVerdict: v,
          updatedAt: Date.now(),
        });
      }
      setPhase("done");
    } catch (err) {
      setError(describeAIError(err));
      setPhase(task.kind === "code" && questions.length > 0 ? "questions" : "task");
    }
  };

  const retry = () => {
    setVerdict(null);
    setPhase("task");
    updateDraft({ lastVerdict: null });
  };

  const abandon = (
    <Popconfirm
      title="放弃本次验证？"
      description="已填写的题目、代码和回答会保存，下次点「开始验证」可以接着做。"
      okText="放弃"
      cancelText="继续"
      onConfirm={onClose}
    >
      <Button size="small">放弃</Button>
    </Popconfirm>
  );

  const footer = (() => {
    if (phase === "loading" || phase === "grading") return null;
    if (phase === "done") {
      if (verdict?.passed) {
        return [
          <Button key="close" type="primary" onClick={onClose}>
            完成
          </Button>,
        ];
      }
      return [
        <Button key="close" onClick={onClose}>
          关闭
        </Button>,
        <Button key="retry" type="primary" onClick={retry}>
          再试一次（同一道题）
        </Button>,
      ];
    }
    if (phase === "questions") {
      return [
        abandon,
        <Button
          key="grade"
          type="primary"
          onClick={() => void grade(questions.map((q, i) => ({ q, a: answers[i] ?? "" })))}
        >
          提交判定
        </Button>,
      ];
    }
    if (!task) {
      return [
        <Button key="close" onClick={onClose}>
          关闭
        </Button>,
      ];
    }
    if (task.kind === "theory") {
      return [
        abandon,
        <Button
          key="grade"
          type="primary"
          disabled={!answer.trim() || busy}
          onClick={() => void grade([])}
        >
          提交判定
        </Button>,
      ];
    }
    return [
      abandon,
      <Button key="run" onClick={() => void runCode()} loading={running}>
        运行代码
      </Button>,
      <Button key="next" type="primary" loading={busy} onClick={() => void toQuestions()}>
        下一步：讲清思路
      </Button>,
    ];
  })();

  return (
    <Modal
      open={open}
      // 不允许通过 X / 遮罩 / Esc 关闭：只能用底部的「完成」「关闭」「放弃」
      closable={false}
      keyboard={false}
      maskClosable={false}
      onCancel={undefined}
      className="verify-modal"
      width={760}
      title={`验证：${node.title}`}
      footer={footer}
      styles={{ body: { maxHeight: "60vh", overflowY: "auto", paddingRight: 6 } }}
    >
      {error ? <Alert type="warning" showIcon message={error} style={{ marginBottom: 12 }} /> : null}

      {phase === "loading" ? (
        <div style={{ padding: "32px 0", textAlign: "center" }}>
          <Spin />
          <Typography.Paragraph type="secondary" style={{ marginTop: 10, fontSize: 12 }}>
            AI 正在为这个节点出题、现场生成验收标准…
          </Typography.Paragraph>
        </div>
      ) : null}

      {phase === "grading" ? (
        <div style={{ padding: "32px 0", textAlign: "center" }}>
          <Spin />
          <Typography.Paragraph type="secondary" style={{ marginTop: 10, fontSize: 12 }}>
            AI 正在按标准逐条阅卷…
          </Typography.Paragraph>
        </div>
      ) : null}

      {task && phase !== "done" && phase !== "grading" && phase !== "loading" ? (
        <>
          <Space size={6} wrap style={{ marginBottom: 8 }}>
            <Tag color={task.kind === "code" ? "blue" : "purple"}>
              {task.kind === "code" ? "代码类 · 写出可运行代码 + 讲得清" : "理论类 · 讲得清"}
            </Tag>
            <Typography.Text type="secondary" style={{ fontSize: 11.5 }}>
              {task.summary}
            </Typography.Text>
          </Space>

          <div style={{ marginBottom: 10 }}>
            {task.criteria.map((item, index) => (
              <div key={index} style={{ fontSize: 12, lineHeight: 1.8, color: "#a9bbd4" }}>
                {index + 1}. {item}
              </div>
            ))}
          </div>

          <div
            style={{
              padding: "10px 12px",
              borderRadius: 10,
              background: "rgba(56,189,248,0.06)",
              border: "1px solid rgba(56,189,248,0.18)",
              fontSize: 12.5,
              lineHeight: 1.7,
              whiteSpace: "pre-wrap",
              marginBottom: 12,
            }}
          >
            {task.task}
          </div>
          <Typography.Text type="secondary" style={{ fontSize: 10.5 }}>
            题目与作答已自动保存，关闭后再点「开始验证」会回到同一道题。
          </Typography.Text>
        </>
      ) : null}

      {task && phase === "task" && task.kind === "code" ? (
        <>
          <Input.TextArea
            value={code}
            onChange={(event) => {
              setCode(event.target.value);
              updateDraft({ code: event.target.value });
            }}
            rows={14}
            spellCheck={false}
            style={{ marginTop: 8, fontFamily: "Consolas, 'Cascadia Mono', monospace", fontSize: 12 }}
            placeholder="在这里写你的 Node.js 代码（单文件、只用标准库）"
          />
          {run ? (
            <div
              style={{
                marginTop: 8,
                padding: "8px 10px",
                borderRadius: 8,
                background: "rgba(255,255,255,0.03)",
                border: `1px solid ${run.ok ? "rgba(52,211,153,0.3)" : "rgba(253,164,175,0.3)"}`,
              }}
            >
              <div style={{ fontSize: 11, marginBottom: 4, color: run.ok ? "#6ee7b7" : "#fda4af" }}>
                {run.ok ? "运行成功" : run.timedOut ? "运行超时（15 秒）" : "运行失败"} · 退出码 {run.exitCode ?? "—"}
              </div>
              <pre style={{ margin: 0, fontSize: 11.5, whiteSpace: "pre-wrap", maxHeight: 160, overflow: "auto" }}>
                {run.output}
              </pre>
            </div>
          ) : null}
        </>
      ) : null}

      {task && phase === "task" && task.kind === "theory" ? (
        <Input.TextArea
          value={answer}
          onChange={(event) => {
            setAnswer(event.target.value);
            updateDraft({ answer: event.target.value });
          }}
          rows={10}
          style={{ marginTop: 8 }}
          placeholder="把概念讲清楚：是什么、为什么、怎么用、和什么容易混"
        />
      ) : null}

      {phase === "questions" ? (
        <>
          <Typography.Paragraph type="secondary" style={{ fontSize: 11.5 }}>
            AI 看过你的代码后追问，请用自己的话回答；答不上来就写「不会」——分数是给未来的自己看的。
          </Typography.Paragraph>
          {questions.map((question, index) => (
            <div key={index} style={{ marginBottom: 12 }}>
              <div style={{ fontSize: 12.5, marginBottom: 6, color: "#c7d4e6" }}>
                {index + 1}. {question}
              </div>
              <Input.TextArea
                rows={3}
                value={answers[index] ?? ""}
                onChange={(event) => {
                  const next = answers.map((item, i) => (i === index ? event.target.value : item));
                  setAnswers(next);
                  updateDraft({ answers: next });
                }}
              />
            </div>
          ))}
        </>
      ) : null}

      {phase === "done" && verdict ? (
        <>
          <div style={{ fontSize: 15, fontWeight: 600, marginBottom: 8, color: verdict.passed ? "#6ee7b7" : "#fda4af" }}>
            {verdict.passed ? "通过 · 这个节点点亮了" : "未通过 · 还没到「会」"}
          </div>
          {verdict.criteria.map((item, index) => (
            <div key={index} style={{ fontSize: 12.5, lineHeight: 1.8 }}>
              <span style={{ color: item.pass ? "#6ee7b7" : "#fda4af" }}>{item.pass ? "✓" : "✗"}</span>{" "}
              {item.text}
              {item.note ? <span style={{ color: "#7d90ab" }}> — {item.note}</span> : null}
            </div>
          ))}
          <div style={{ marginTop: 10, fontSize: 12.5, color: "#c7d4e6", lineHeight: 1.7 }}>
            {verdict.feedback}
          </div>
          {!verdict.passed && verdict.missing ? (
            <Alert
              type="warning"
              showIcon
              style={{ marginTop: 10 }}
              message="缺什么 / 该回看哪段"
              description={verdict.missing}
            />
          ) : null}
          {!verdict.passed ? (
            <Typography.Paragraph type="secondary" style={{ fontSize: 11, marginTop: 10 }}>
              这道题和你的作答已保存；点「再试一次」还是同一道题，也可以关掉后从「验证历史」里回看。
            </Typography.Paragraph>
          ) : null}
        </>
      ) : null}
    </Modal>
  );
}
