const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const TIMEOUT_MS = 15000;
const MAX_OUTPUT = 20000;

/**
 * 找一个可写的临时目录。受限环境里系统 %TEMP% 可能不可写，
 * 退回到应用自己的数据目录（主进程通过 workRoot 传进来）。
 */
function makeRunDir(workRoot) {
  const roots = [os.tmpdir(), workRoot, path.join(process.cwd(), ".bluemap-run")].filter(Boolean);
  let lastError = null;
  for (const root of roots) {
    try {
      fs.mkdirSync(root, { recursive: true });
      return fs.mkdtempSync(path.join(root, "bluemap-run-"));
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError ?? new Error("找不到可写的临时目录");
}

/**
 * 在临时目录里运行学习者提交的 Node.js 单文件代码，收集 stdout/stderr/退出码。
 *
 * 注意：这不是安全沙箱 —— 只是「别弄脏仓库、别把主进程环境变量漏出去、别跑飞」的护栏。
 * 用 Electron 自带的 node（ELECTRON_RUN_AS_NODE=1）跑，不依赖系统 node 是否在 PATH 里。
 */
function runNodeCode(payload) {
  const code = typeof payload?.code === "string" ? payload.code : "";
  if (!code.trim()) {
    return Promise.resolve({ ok: false, exitCode: null, output: "没有可运行的代码", timedOut: false });
  }

  let dir;
  try {
    dir = makeRunDir(payload?.workRoot);
    const esm = /^\s*(import|export)\s/m.test(code);
    const file = path.join(dir, esm ? "main.mjs" : "main.cjs");
    fs.writeFileSync(file, code, "utf8");

    // 最小环境：不把主进程的环境变量（可能含密钥）传给用户代码
    const env = {
      ELECTRON_RUN_AS_NODE: "1",
      PATH: process.env.PATH || "",
      SYSTEMROOT: process.env.SYSTEMROOT || "",
      TEMP: process.env.TEMP || "",
      TMP: process.env.TMP || "",
      LANG: "zh_CN.UTF-8",
    };

    return new Promise((resolve) => {
      const child = spawn(process.execPath, [file], {
        cwd: dir,
        env,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });

      let out = "";
      let err = "";
      let timedOut = false;
      const append = (acc, chunk) => (acc + chunk).slice(-MAX_OUTPUT);

      child.stdout.on("data", (chunk) => {
        out = append(out, String(chunk));
      });
      child.stderr.on("data", (chunk) => {
        err = append(err, String(chunk));
      });

      const timer = setTimeout(() => {
        timedOut = true;
        try {
          if (process.platform === "win32") {
            spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
          } else {
            child.kill("SIGKILL");
          }
        } catch {
          /* ignore */
        }
      }, TIMEOUT_MS);

      const finish = (exitCode) => {
        clearTimeout(timer);
        try {
          fs.rmSync(dir, { recursive: true, force: true });
        } catch {
          /* 被占用就留给系统清理 */
        }
        const parts = [out, err ? `[stderr]\n${err}` : ""].filter(Boolean);
        resolve({
          ok: exitCode === 0 && !timedOut,
          exitCode,
          timedOut,
          output: parts.join("\n").trim() || "（没有输出）",
        });
      };

      child.on("error", (error) => {
        clearTimeout(timer);
        resolve({ ok: false, exitCode: null, output: `启动 Node 失败：${error.message}`, timedOut: false });
      });
      child.on("close", (code) => finish(code));
    });
  } catch (error) {
    if (dir) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
    return Promise.resolve({ ok: false, exitCode: null, output: `运行失败：${error.message}`, timedOut: false });
  }
}

module.exports = { runNodeCode, TIMEOUT_MS };
