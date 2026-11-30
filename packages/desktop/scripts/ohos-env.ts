import { spawnSync } from "node:child_process";
import type { SpawnSyncOptions } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { parseEnv } from "node:util";

const repoRoot = resolve(import.meta.dirname, "..", "..", "..");

// OHOS 工具链变量的 .env 支持：真实环境变量优先，仅白名单键可进构建（spec 01）。
const OHOS_DOTENV_KEYS = ["DEVECO_CLI_CLT_PATH", "ZCODE_OHOS_ELECTRON_URL"];

export async function applyOhosDotEnv({ root = repoRoot }: { root?: string } = {}) {
  const values: Record<string, string> = {};
  for (const name of [".env", ".env.local"]) {
    try {
      Object.assign(values, parseEnv(await readFile(resolve(root, name), "utf8")));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  for (const key of OHOS_DOTENV_KEYS) {
    const value = values[key]?.trim();
    if (value && process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
  return process.env;
}

export function resolveOhosDotEnvPath({ root = repoRoot }: { root?: string } = {}): string {
  return resolve(root, ".env");
}

// 读取仓库根 .env 里的单个键（不存在返回 null）。用于“是否已配置”的判断，
// 不写 process.env，避免调用方隐式改变全局环境。
export function readOhosDotEnvValue(
  key: string,
  { root = repoRoot }: { root?: string } = {},
): string | null {
  const dotEnvPath = resolveOhosDotEnvPath({ root });
  if (!existsSync(dotEnvPath)) return null;
  const value = parseEnv(readFileSync(dotEnvPath, "utf8"))[key]?.trim();
  return value ? value : null;
}

// 幂等写入仓库根 .env：已存在同名键就原地替换，否则追加；保留其余注释与顺序。
// 用于把首次解析/下载到的 CLT 路径落盘，让后续所有 OHOS 命令都从 .env 读。
export function persistOhosDotEnvValue(
  key: string,
  value: string,
  { root = repoRoot }: { root?: string } = {},
): string {
  const dotEnvPath = resolveOhosDotEnvPath({ root });
  const current = existsSync(dotEnvPath) ? readFileSync(dotEnvPath, "utf8") : "";
  const line = `${key}=${value}`;
  const keyPattern = new RegExp(`^[ \\t]*${key}[ \\t]*=.*$`, "mu");
  let next;
  if (keyPattern.test(current)) {
    next = current.replace(keyPattern, line);
  } else {
    const separator = current.length > 0 && !current.endsWith("\n") ? "\n" : "";
    next = `${current}${separator}${line}\n`;
  }
  if (next !== current) writeFileSync(dotEnvPath, next, "utf8");
  return dotEnvPath;
}

// CLT 的 bin 入口按平台不同：Windows 只有 .bat/.cmd，POSIX 无扩展名。
const CLT_TOOL_EXTENSIONS = Object.freeze({
  win32: [".bat", ".cmd", ""],
  posix: [""],
});

function toolExtensions(platform: NodeJS.Platform): readonly string[] {
  return platform === "win32" ? CLT_TOOL_EXTENSIONS.win32 : CLT_TOOL_EXTENSIONS.posix;
}

export function cltToolCandidateNames(
  name: string,
  platform: NodeJS.Platform = process.platform,
): string[] {
  return toolExtensions(platform).map((extension) => `${name}${extension}`);
}

// 以 bin/ 下的工具入口为锚点定位 CLT 根；找不到返回 null，由调用方给出各自的设置指引。
export function resolveCltTool(
  cltRoot: string | null | undefined,
  name: string,
  platform: NodeJS.Platform = process.platform,
): string | null {
  if (!cltRoot) return null;
  for (const candidate of cltToolCandidateNames(name, platform)) {
    const toolPath = join(cltRoot, "bin", candidate);
    if (existsSync(toolPath)) return toolPath;
  }
  return null;
}

// hdc 不在 bin/：POSIX 是 toolchains/hdc，Windows 是 toolchains/hdc.exe。
export function resolveCltHdc(
  cltRoot: string | null | undefined,
  platform: NodeJS.Platform = process.platform,
): string | null {
  if (!cltRoot) return null;
  const toolchains = join(cltRoot, "sdk", "default", "openharmony", "toolchains");
  for (const name of platform === "win32" ? ["hdc.exe"] : ["hdc"]) {
    const hdcPath = join(toolchains, name);
    if (existsSync(hdcPath)) return hdcPath;
  }
  return null;
}

// Windows 没有 sh：PATH 反查改用 where.exe（同样的 command -v 语义，遵守 PATHEXT），
// 否则原实现里的 `sh -c` 会直接 ENOENT，导致「装了 CLT 却报找不到」。
function captureCommand(command: string, platform: NodeJS.Platform = process.platform): string {
  const result =
    platform === "win32"
      ? spawnSync("where.exe", [command], { encoding: "utf8" })
      : spawnSync("sh", ["-c", `command -v ${command}`], { encoding: "utf8" });
  if (result.status !== 0) return "";
  return (
    (result.stdout ?? "")
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? ""
  );
}

// CLT 根候选：DEVECO_CLI_CLT_PATH → PATH 反推 hvigorw/hdc；均失配交由 ohos-clt.ts 下载。
export function commandLineToolCandidates(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string[] {
  const candidates: string[] = [];
  if (env.DEVECO_CLI_CLT_PATH) {
    candidates.push(env.DEVECO_CLI_CLT_PATH);
  }
  const hvigorw = captureCommand("hvigorw", platform);
  if (hvigorw) candidates.push(resolve(dirname(hvigorw), ".."));
  const hdc = captureCommand("hdc", platform);
  if (hdc) candidates.push(resolve(dirname(hdc), "..", "..", "..", ".."));
  return candidates;
}

// 每个候选都经存在性校验，显式声明的 DEVECO_CLI_CLT_PATH 无效时按 tesslo 语义顺延
// 后续候选而非报错。锚点同时接受 POSIX 的 hvigorw 与 Windows 的 hvigorw.bat。
export function resolveCommandLineToolsRoot(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string | null {
  return (
    commandLineToolCandidates(env, platform).find((candidate) =>
      Boolean(resolveCltTool(candidate, "hvigorw", platform)),
    ) ?? null
  );
}

const WINDOWS_BATCH_PATTERN = /\.(?:bat|cmd)$/iu;

function quoteWindowsArgument(value: string): string {
  return /\s/u.test(value) ? `"${value}"` : value;
}

// Windows .bat 必须经 cmd.exe 并逐参引号；POSIX 直接 spawn。
export function spawnCltTool(
  commandPath: string,
  args: string[] = [],
  options: SpawnSyncOptions = {},
  platform: NodeJS.Platform = process.platform,
): ReturnType<typeof spawnSync> {
  if (platform !== "win32" || !WINDOWS_BATCH_PATTERN.test(commandPath)) {
    return spawnSync(commandPath, args, options);
  }

  const commandLine = [commandPath, ...args].map(quoteWindowsArgument).join(" ");
  return spawnSync(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", `"${commandLine}"`], {
    ...options,
    windowsVerbatimArguments: true,
  });
}
