import { Button, Modal, Space, Tag, Typography } from "antd";
import type { VerificationRecord } from "../domain/types";

/**
 * 只读回看一次验证：题目、验收标准、提交的代码/回答、运行结果、问答、判定。
 */
export function VerifyHistoryModal({
  record,
  onClose,
}: {
  record: VerificationRecord | null;
  onClose: () => void;
}) {
  if (!record) return null;
  const { task, verdict } = record;

  const label = (text: string) => (
    <div style={{ fontSize: 11, color: "#7d90ab", marginTop: 12, marginBottom: 4, letterSpacing: 0.4 }}>
      {text}
    </div>
  );
  const box: React.CSSProperties = {
    padding: "8px 10px",
    borderRadius: 8,
    background: "rgba(255,255,255,0.03)",
    border: "1px solid rgba(255,255,255,0.06)",
    fontSize: 12.5,
    lineHeight: 1.7,
    whiteSpace: "pre-wrap",
  };

  return (
    <Modal
      open
      onCancel={onClose}
      title={`验证记录 · ${new Date(record.at).toLocaleString("zh-CN", { hour12: false })}`}
      width={720}
      footer={
        <Button type="primary" onClick={onClose}>
          关闭
        </Button>
      }
      className="verify-modal"
      styles={{ body: { maxHeight: "64vh", overflowY: "auto", paddingRight: 6 } }}
    >
      <Space size={6} wrap>
        <Tag color={verdict.passed ? "green" : "red"}>{verdict.passed ? "通过" : "未通过"}</Tag>
        <Tag color={task.kind === "code" ? "blue" : "purple"}>
          {task.kind === "code" ? "代码类" : "理论类"}
        </Tag>
        <Typography.Text type="secondary" style={{ fontSize: 11.5 }}>
          {task.summary}
        </Typography.Text>
      </Space>

      {label("验收标准")}
      {task.criteria.map((c, i) => (
        <div key={i} style={{ fontSize: 12, lineHeight: 1.8, color: "#a9bbd4" }}>
          {i + 1}. {c}
        </div>
      ))}

      {label("题目")}
      <div style={box}>{task.task}</div>

      {task.kind === "code" && record.code !== undefined ? (
        <>
          {label("我提交的代码")}
          <pre style={{ ...box, margin: 0, fontSize: 11.5, fontFamily: "Consolas, 'Cascadia Mono', monospace" }}>
            {record.code}
          </pre>
        </>
      ) : null}

      {record.run ? (
        <>
          {label("运行结果")}
          <div style={box}>
            {record.run.ok ? "运行成功" : record.run.timedOut ? "运行超时" : "运行失败"} · 退出码 {record.run.exitCode ?? "—"}
            {"\n"}
            {record.run.output}
          </div>
        </>
      ) : null}

      {task.kind === "theory" && record.answer ? (
        <>
          {label("我的回答")}
          <div style={box}>{record.answer}</div>
        </>
      ) : null}

      {record.questions.length > 0 ? label("追问与回答") : null}
      {record.questions.map((qa, i) => (
        <div key={i} style={{ marginBottom: 8 }}>
          <div style={{ fontSize: 12, color: "#c7d4e6" }}>
            Q{i + 1}. {qa.q}
          </div>
          <div style={{ fontSize: 12, color: "#7d90ab", whiteSpace: "pre-wrap" }}>
            A{i + 1}. {qa.a || "（未作答）"}
          </div>
        </div>
      ))}

      {label("判定")}
      {verdict.criteria.map((c, i) => (
        <div key={i} style={{ fontSize: 12.5, lineHeight: 1.8 }}>
          <span style={{ color: c.pass ? "#6ee7b7" : "#fda4af" }}>{c.pass ? "✓" : "✗"}</span> {c.text}
          {c.note ? <span style={{ color: "#7d90ab" }}> — {c.note}</span> : null}
        </div>
      ))}
      <div style={{ marginTop: 8, fontSize: 12.5, color: "#c7d4e6", lineHeight: 1.7 }}>{verdict.feedback}</div>
      {!verdict.passed && verdict.missing ? (
        <div style={{ marginTop: 8, fontSize: 12, color: "#fbbf24", lineHeight: 1.7 }}>
          缺什么 / 该回看哪段：{verdict.missing}
        </div>
      ) : null}
    </Modal>
  );
}
