import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { MessagePortMain } from "electron";
import { isOhosRuntime } from "@zcode/shared";
import { isOhosEmulatorRuntime } from "./desktopOhosDeviceProfile.js";
import type {
  OhosPtyHostToMainMessage,
  OhosPtyMainToHostMessage,
} from "@zcode/services/terminal/ohosTerminalPty";

// OHOS 终端 broker（spec 02 §9）：Main 只启动 CLT Node 子进程并转发消息，zsh 由 broker 持有。
// Host 仍是 utilityProcess（看不到 /usr/bin），经 MessagePort 使用原 ohos-pty 协议。

interface BrokerDependencies {
  logger: {
    info: (...args: unknown[]) => void;
    warn: (...args: unknown[]) => void;
    error: (...args: unknown[]) => void;
  };
}

const BROKER_SOURCE = "#!/usr/bin/env node\n// OHOS terminal broker POC: owns /usr/bin/zsh and speaks ohos-pty JSON lines over stdio.\n// Main starts this with the CLT Node runtime; Host connects through a relayed MessagePort.\nimport { spawn } from \"node:child_process\";\nimport { createInterface } from \"node:readline\";\nimport { createServer } from \"node:net\";\nimport { writeFileSync } from \"node:fs\";\n\nconst shell = process.env.ZCODE_TERMINAL_SHELL || '/usr/bin/zsh';\nconst sessions = new Map();\nlet nextId = 0;\nfunction send(message) { process.stdout.write(JSON.stringify(message) + '\\n'); }\nfunction echoTransform(chunk) {\n  let echo = ''; let toShell = '';\n  for (const ch of chunk) {\n    if (ch === '\\r') { echo += '\\r\\n'; toShell += '\\n'; }\n    else if (ch === '\\u007f') { echo += '\\b \\b'; }\n    else { echo += ch; toShell += ch; }\n  }\n  return { echo, toShell };\n}\nfunction startSession(message) {\n  const sessionId = String(++nextId);\n  const env = Object.assign({}, message.env || {}, { SHELL: shell, TERM: 'xterm-256color' });\n  delete env.NODE_OPTIONS; delete env.ELECTRON_RUN_AS_NODE; delete env.ELECTRON_EXEC_PATH_OHOS;\n  const child = spawn(shell, ['-il'], { cwd: message.cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });\n  let lastChar = '';\n  const normalize = (chunk) => {\n    let output = '';\n    for (const char of chunk) {\n      if (char === '\\n' && lastChar !== '\\r') output += '\\r';\n      output += char; lastChar = char;\n    }\n    return output;\n  };\n  sessions.set(sessionId, child);\n  child.stdout.on('data', (chunk) => send({ type: 'ohos-pty/data', sessionId, data: normalize(chunk.toString()) }));\n  child.stderr.on('data', (chunk) => send({ type: 'ohos-pty/data', sessionId, data: normalize(chunk.toString()) }));\n  child.on('spawn', () => send({ type: 'ohos-pty/spawned', requestId: message.requestId, sessionId, pid: child.pid }));\n  child.on('error', (error) => { send({ type: 'ohos-pty/spawn-failed', requestId: message.requestId, message: String(error) }); sessions.delete(sessionId); });\n  child.on('close', (code) => { sessions.delete(sessionId); send({ type: 'ohos-pty/exit', sessionId, exitCode: typeof code === 'number' ? code : 1 }); });\n  sessions.set(sessionId + ':child', child);\n}\n// Agent Bash 的 exec 通道：wrapper 以本机 TCP 连接，broker 用系统 zsh -ilc 执行。\nconst execServer = createServer((socket) => {\n  let buffer = '';\n  socket.on('data', (chunk) => {\n    buffer += chunk.toString();\n    let index = buffer.indexOf('\\n');\n    while (index >= 0) {\n      const line = buffer.slice(0, index);\n      buffer = buffer.slice(index + 1);\n      index = buffer.indexOf('\\n');\n      if (!line.trim()) continue;\n      let request;\n      try { request = JSON.parse(line); } catch { socket.end(); return; }\n      if (!request || request.type !== 'exec' || typeof request.command !== 'string') { socket.end(); return; }\n      const env = Object.assign({}, request.env || {}, { SHELL: shell, TERM: 'dumb' });\n      delete env.NODE_OPTIONS; delete env.ELECTRON_RUN_AS_NODE; delete env.ELECTRON_EXEC_PATH_OHOS;\n      const child = spawn(shell, ['-ilc', request.command], { cwd: request.cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });\n      const sendData = (data) => { if (!socket.destroyed) socket.write(JSON.stringify({ type: 'data', data: data.toString() }) + '\\n'); };\n      child.stdout.on('data', sendData);\n      child.stderr.on('data', sendData);\n      child.on('error', () => { if (!socket.destroyed) socket.write(JSON.stringify({ type: 'exit', code: 127 }) + '\\n'); socket.end(); });\n      child.on('close', (code) => { if (!socket.destroyed) socket.write(JSON.stringify({ type: 'exit', code: typeof code === 'number' ? code : 1 }) + '\\n'); socket.end(); });\n      return;\n    }\n  });\n  socket.on('error', () => undefined);\n});\nconst portFile = process.env.ZCODE_TERMINAL_PORT_FILE;\nexecServer.listen(0, '127.0.0.1', () => {\n  const address = execServer.address();\n  if (portFile && address && typeof address === 'object') {\n    try { writeFileSync(portFile, String(address.port) + '\\n', 'utf8'); } catch { /* Main 会看到端口日志 */ }\n  }\n});\nconst lines = createInterface({ input: process.stdin });\nlines.on('line', (line) => {\n  let message;\n  try { message = JSON.parse(line); } catch { return; }\n  if (!message || typeof message !== 'object') return;\n  if (message.type === 'ohos-pty/spawn') { startSession(message); return; }\n  const child = sessions.get(message.sessionId);\n  if (!child) return;\n  if (message.type === 'ohos-pty/write') {\n    const { echo, toShell } = echoTransform(message.data || '');\n    if (echo) send({ type: 'ohos-pty/data', sessionId: message.sessionId, data: echo });\n    if (toShell && !child.stdin.destroyed) child.stdin.write(toShell);\n    return;\n  }\n  if (message.type === 'ohos-pty/kill') child.kill('SIGTERM');\n});\nconst shutdown = () => { for (const [key, value] of sessions) if (!key.endsWith(':child')) { try { value.kill('SIGTERM'); } catch {} } process.exit(0); };\nprocess.on('SIGTERM', shutdown);\nprocess.on('SIGINT', shutdown);\nlines.on('close', shutdown);";

export function shouldAttachOhosTerminalBroker(): boolean {
  if (!isOhosRuntime()) return false;
  return !isOhosEmulatorRuntime();
}

function resolveCltNodePath(): string | undefined {
  const roots: string[] = [];
  const configured = process.env.DEVECO_CLI_CLT_PATH?.trim();
  if (configured) roots.push(configured);
  // 用户环境未导出 DEVECO_CLI_CLT_PATH 时，按 CLT 默认安装位置补一次。
  const localRoot = join(process.env.HOME?.trim() || "", "local");
  try {
    for (const name of readdirSync(localRoot)) {
      if (name.startsWith("commandline-tools")) roots.push(join(localRoot, name));
    }
  } catch {
    // 用户目录不可读时只依赖 env
  }
  for (const root of roots) {
    for (const candidate of [
      join(root, "tool", "node", "bin", "node"),
      join(root, "node", "bin", "node"),
    ]) {
      if (existsSync(candidate)) return candidate;
    }
  }
  return undefined;
}

interface PreparedTerminalShell {
  nodePath: string;
  dataRoot: string;
  brokerDir: string;
  portFile: string;
  wrapperPath: string;
}

let preparedShell: PreparedTerminalShell | undefined;

function wrapperSource(nodePath: string, portFile: string): string {
  const lines = [
    "#!" + nodePath,
    'const fs = require("node:fs");',
    'const net = require("node:net");',
    "const command = process.argv.length > 2 ? process.argv[process.argv.length - 1] : '';",
    "let port = 0;",
    "for (let attempt = 0; attempt < 50 && !port; attempt += 1) {",
    "  try { port = Number(fs.readFileSync(" + JSON.stringify(portFile) + ", 'utf8').trim()); } catch { /* broker 启动中 */ }",
    "  if (!port) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);",
    "}",
    "if (!port) { process.stderr.write('zsh broker port unavailable\\n'); process.exit(127); }",
    "const socket = net.connect(port, '127.0.0.1');",
    "let buffer = '';",
    "socket.on('connect', () => socket.write(JSON.stringify({ type: 'exec', command, cwd: process.cwd(), env: process.env }) + '\\n'));",
    "socket.on('data', (chunk) => {",
    "  buffer += chunk.toString();",
    "  let index = buffer.indexOf('\\n');",
    "  while (index >= 0) {",
    "    const line = buffer.slice(0, index);",
    "    buffer = buffer.slice(index + 1);",
    "    try {",
    "      const message = JSON.parse(line);",
    "      if (message.type === 'data') process.stdout.write(message.data);",
    "      else if (message.type === 'exit') { socket.end(); process.exit(typeof message.code === 'number' ? message.code : 0); }",
    "    } catch { /* ignore */ }",
    "    index = buffer.indexOf('\\n');",
    "  }",
    "});",
    "socket.on('error', () => process.exit(127));",
    "",
  ];
  return lines.join("\n");
}

// Host fork 之前调用：把 Agent Bash 的 SHELL 指向 wrapper（wrapper 再连 broker 的 zsh）。
export function prepareOhosAgentShell(): string | undefined {
  if (!shouldAttachOhosTerminalBroker()) return undefined;
  if (preparedShell) return preparedShell.wrapperPath;
  const nodePath = resolveCltNodePath();
  if (!nodePath) return undefined;
  const dataRoot =
    process.env.ZCODE_DATA_ROOT_DIR?.trim() ||
    join(process.env.HOME?.trim() || "/data/storage/el2/base/files", ".zcode");
  // Host/Agent 与 Main 的 uid 不同，用户 home 下的 wrapper 可能不可执行；
  // 放到应用沙箱（同 bundle 共享）保证 Agent Bash 能 exec。
  const sandboxDir = "/data/storage/el2/base/files/zcode-terminal";
  const portFile = join(sandboxDir, "broker-port.txt");
  const wrapperPath = join(sandboxDir, "zsh");
  try {
    mkdirSync(sandboxDir, { recursive: true });
    writeFileSync(wrapperPath, wrapperSource(nodePath, portFile), { mode: 0o755 });
  } catch {
    return undefined;
  }
  preparedShell = {
    nodePath,
    dataRoot,
    brokerDir: join(dataRoot, "terminal"),
    portFile,
    wrapperPath,
  };
  process.env.ZCODE_OHOS_AGENT_SHELL = wrapperPath;
  return wrapperPath;
}

export function attachOhosTerminalBroker(
  port: MessagePortMain,
  dependencies: BrokerDependencies,
): () => void {
  const nodePath = preparedShell?.nodePath ?? resolveCltNodePath();
  if (!nodePath) {
    dependencies.logger.error(
      "[ohos-terminal] CLT Node not found; terminal broker unavailable (set DEVECO_CLI_CLT_PATH)",
    );
    // 没有运行时也不回退 Main zsh：把 spawn 明确拒掉，终端提示失败而不是静默挂起。
    port.on("message", (event: Electron.MessageEvent) => {
      const message = event.data as OhosPtyHostToMainMessage;
      if (message.type === "ohos-pty/spawn") {
        port.postMessage({
          type: "ohos-pty/spawn-failed",
          requestId: message.requestId,
          message: "OHOS terminal broker runtime unavailable (CLT Node not found)",
        });
      }
    });
    port.start();
    return () => {};
  }
  const dataRoot =
    preparedShell?.dataRoot ??
    (process.env.ZCODE_DATA_ROOT_DIR?.trim() ||
      join(process.env.HOME?.trim() || "/data/storage/el2/base/files", ".zcode"));
  const brokerDir = preparedShell?.brokerDir ?? join(dataRoot, "terminal");
  const brokerPath = join(brokerDir, "ohos-terminal-broker.mjs");
  try {
    mkdirSync(brokerDir, { recursive: true });
    writeFileSync(brokerPath, BROKER_SOURCE, "utf8");
  } catch (error) {
    dependencies.logger.error("[ohos-terminal] cannot write broker script", error);
    return () => {};
  }
  const child: ChildProcessWithoutNullStreams = spawn(nodePath, [brokerPath], {
    cwd: dataRoot,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: "1",
      ZCODE_OHOS_RUNTIME: "1",
      ...(preparedShell ? { ZCODE_TERMINAL_PORT_FILE: preparedShell.portFile } : {}),
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  dependencies.logger.info(
    "[ohos-terminal] broker started pid=" + String(child.pid) + " node=" + nodePath,
  );
  child.stderr.on("data", (chunk: Buffer) => {
    dependencies.logger.warn("[ohos-terminal] broker stderr: " + chunk.toString().trim());
  });
  let buffer = "";
  child.stdout.on("data", (chunk: Buffer) => {
    buffer += chunk.toString();
    let index = buffer.indexOf("\n");
    while (index >= 0) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      if (line.trim().length > 0) {
        try {
          port.postMessage(JSON.parse(line) as OhosPtyMainToHostMessage);
        } catch {
          dependencies.logger.warn("[ohos-terminal] invalid broker message");
        }
      }
      index = buffer.indexOf("\n");
    }
  });
  port.on("message", (event: Electron.MessageEvent) => {
    const message = event.data as OhosPtyHostToMainMessage;
    if (!child.stdin.destroyed) child.stdin.write(JSON.stringify(message) + "\n");
  });
  port.start();
  const dispose = (): void => {
    try {
      child.stdin.end();
    } catch {
      // 已退出
    }
    try {
      child.kill("SIGTERM");
    } catch {
      // 已退出
    }
  };
  child.once("exit", (code) => {
    dependencies.logger.warn("[ohos-terminal] broker exited code=" + String(code ?? -1));
  });
  return dispose;
}