#!/usr/bin/env node
// OHOS terminal broker POC: owns /usr/bin/zsh and speaks ohos-pty JSON lines over stdio.
// Main starts this with the CLT Node runtime; Host connects through a relayed MessagePort.
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import { createServer } from "node:net";
import { writeFileSync } from "node:fs";

const shell = process.env.ZCODE_TERMINAL_SHELL || "/usr/bin/zsh";
interface BrokerMessage {
  type?: string;
  sessionId?: string;
  requestId?: string;
  env?: Record<string, string>;
  cwd?: string;
  data?: string;
  command?: string;
}

const sessions = new Map<string, ChildProcess>();
let nextId = 0;
function send(message: unknown): void {
  process.stdout.write(JSON.stringify(message) + "\n");
}
function echoTransform(chunk: string): { echo: string; toShell: string } {
  let echo = "";
  let toShell = "";
  for (const ch of chunk) {
    if (ch === "\r") {
      echo += "\r\n";
      toShell += "\n";
    } else if (ch === "\u007f") {
      echo += "\b \b";
    } else {
      echo += ch;
      toShell += ch;
    }
  }
  return { echo, toShell };
}
function startSession(message: BrokerMessage): void {
  const sessionId = String(++nextId);
  const env = Object.assign({}, message.env || {}, { SHELL: shell, TERM: "xterm-256color" });
  delete env.NODE_OPTIONS;
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_EXEC_PATH_OHOS;
  const child = spawn(shell, ["-il"], { cwd: message.cwd, env, stdio: ["pipe", "pipe", "pipe"] });
  let lastChar = "";
  const normalize = (chunk: string): string => {
    let output = "";
    for (const char of chunk) {
      if (char === "\n" && lastChar !== "\r") output += "\r";
      output += char;
      lastChar = char;
    }
    return output;
  };
  sessions.set(sessionId, child);
  child.stdout?.on("data", (chunk) =>
    send({ type: "ohos-pty/data", sessionId, data: normalize(chunk.toString()) }),
  );
  child.stderr?.on("data", (chunk) =>
    send({ type: "ohos-pty/data", sessionId, data: normalize(chunk.toString()) }),
  );
  child.on("spawn", () =>
    send({ type: "ohos-pty/spawned", requestId: message.requestId, sessionId, pid: child.pid }),
  );
  child.on("error", (error) => {
    send({ type: "ohos-pty/spawn-failed", requestId: message.requestId, message: String(error) });
    sessions.delete(sessionId);
  });
  child.on("close", (code) => {
    sessions.delete(sessionId);
    send({ type: "ohos-pty/exit", sessionId, exitCode: typeof code === "number" ? code : 1 });
  });
  sessions.set(sessionId + ":child", child);
}
// Agent Bash 的 exec 通道：wrapper 以本机 TCP 连接，broker 用系统 zsh -ilc 执行。
const execServer = createServer((socket) => {
  let buffer = "";
  socket.on("data", (chunk) => {
    buffer += chunk.toString();
    let index = buffer.indexOf("\n");
    while (index >= 0) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      index = buffer.indexOf("\n");
      if (!line.trim()) continue;
      let request: BrokerMessage;
      try {
        request = JSON.parse(line);
      } catch {
        socket.end();
        return;
      }
      if (!request || request.type !== "exec" || typeof request.command !== "string") {
        socket.end();
        return;
      }
      const env = Object.assign({}, request.env || {}, { SHELL: shell, TERM: "dumb" });
      delete env.NODE_OPTIONS;
      delete env.ELECTRON_RUN_AS_NODE;
      delete env.ELECTRON_EXEC_PATH_OHOS;
      const child = spawn(shell, ["-ilc", request.command], {
        cwd: request.cwd,
        env,
        stdio: ["ignore", "pipe", "pipe"],
      });
      const sendData = (data: Buffer): void => {
        if (!socket.destroyed)
          socket.write(JSON.stringify({ type: "data", data: data.toString() }) + "\n");
      };
      child.stdout.on("data", sendData);
      child.stderr.on("data", sendData);
      child.on("error", () => {
        if (!socket.destroyed) socket.write(JSON.stringify({ type: "exit", code: 127 }) + "\n");
        socket.end();
      });
      child.on("close", (code) => {
        if (!socket.destroyed)
          socket.write(
            JSON.stringify({ type: "exit", code: typeof code === "number" ? code : 1 }) + "\n",
          );
        socket.end();
      });
      return;
    }
  });
  socket.on("error", () => undefined);
});
const portFile = process.env.ZCODE_TERMINAL_PORT_FILE;
execServer.listen(0, "127.0.0.1", () => {
  const address = execServer.address();
  if (portFile && address && typeof address === "object") {
    try {
      writeFileSync(portFile, String(address.port) + "\n", "utf8");
    } catch {
      /* Main 会看到端口日志 */
    }
  }
});
const lines = createInterface({ input: process.stdin });
lines.on("line", (line) => {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  if (!message || typeof message !== "object") return;
  if (message.type === "ohos-pty/spawn") {
    startSession(message);
    return;
  }
  const child = sessions.get(message.sessionId ?? "");
  if (!child) return;
  if (message.type === "ohos-pty/write") {
    const { echo, toShell } = echoTransform(message.data || "");
    if (echo) send({ type: "ohos-pty/data", sessionId: message.sessionId, data: echo });
    if (toShell && child.stdin && !child.stdin.destroyed) child.stdin.write(toShell);
    return;
  }
  if (message.type === "ohos-pty/kill") child.kill("SIGTERM");
});
const shutdown = () => {
  for (const [key, value] of sessions)
    if (!key.endsWith(":child")) {
      try {
        value.kill("SIGTERM");
      } catch {}
    }
  process.exit(0);
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
lines.on("close", shutdown);
