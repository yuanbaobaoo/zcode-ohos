import { isOhosRuntime } from "@zcode/shared";
import { resolveOhosRealHome } from "./ohosUserShellEnv.js";

// OHOS 进程 cwd 可能是沙箱根 `/`；登录 shell 的工具链初始化要求 cwd 对 uid 可读（impl-03/impl-04）。
export function resolveDefaultSpawnCwd(platform: string = process.platform): string {
  if (!isOhosRuntime(platform)) return process.cwd();
  return resolveOhosRealHome() ?? process.cwd();
}
