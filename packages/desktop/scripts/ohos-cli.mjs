// OHOS 构建脚本共用：参数解析、日志前缀、失败出口、子进程执行（spec 01）。
import { spawn, spawnSync } from "node:child_process";
import { access } from "node:fs/promises";
import process from "node:process";

export class CliError extends Error {}

/**
 * 解析 `--flag value` / `--flag=value` / 布尔参数；未知参数抛 CliError。
 * `values`/`booleans` 是 `flag → option key` 映射，`defaults` 给默认值。
 */
export function parseCli(argv, { values = {}, booleans = {}, defaults = {} } = {}) {
  const options = { help: false, ...defaults };
  const valueFlags = new Map(Object.entries(values));
  const booleanFlags = new Map(Object.entries({ "--help": "help", "-h": "help", ...booleans }));

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--") continue;
    const separator = arg.startsWith("--") ? arg.indexOf("=") : -1;
    const flag = separator === -1 ? arg : arg.slice(0, separator);

    const booleanKey = booleanFlags.get(flag);
    if (booleanKey) {
      options[booleanKey] = true;
      continue;
    }

    const key = valueFlags.get(flag);
    if (!key) throw new CliError(`不支持的参数: ${arg}`);
    const raw = separator === -1 ? argv[(index += 1)] : arg.slice(separator + 1);
    if (!raw || raw.startsWith("-")) throw new CliError(`${flag} 需要一个值`);
    options[key] = raw;
  }

  return options;
}

// 统一日志前缀：`[<prefix>] <step>: <message>`。
export function createLog(prefix) {
  return (step, message) => console.log(`[${prefix}] ${step}: ${message}`);
}

export function fail(prefix, message) {
  console.error(`[${prefix}] ERROR: ${message}`);
  process.exit(1);
}

export function printHelp(text) {
  console.log(text);
}

// 异步执行子进程；用于脚本之间的串联（hvigor/hdc 等顺序步骤仍用 spawnCltTool）。
export function runProcess(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, options);
    child.on("error", reject);
    child.on("exit", (status, signal) => resolve({ status: status ?? 1, signal }));
  });
}

// 文件/目录是否存在（异步）。
export async function pathExists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

// `hdc list targets` 的设备序列号；查询失败返回空数组。
export function listHdcTargets(hdc) {
  const result = spawnSync(hdc, ["list", "targets"], { encoding: "utf8", stdio: "pipe" });
  if (result.status !== 0) return [];
  return (result.stdout ?? "")
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("["));
}

// 顺序执行 hdc 子命令；调用方按退出码决定后续动作。
export function runHdc(hdc, args, { inherit = true } = {}) {
  return spawnSync(hdc, args, { stdio: inherit ? "inherit" : "pipe" }).status === 0;
}
