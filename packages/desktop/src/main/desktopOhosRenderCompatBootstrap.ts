/*
 * OHOS 兼容渲染引导：模拟器 GPU 直通撑不住 Chromium EGL（黑屏，specs/ohos-port/implemented/06），
 * 检测到模拟器时切 ANGLE + SwiftShader。须在 app ready 前执行（index.ts 顶部求值）；
 * 判据缺失一律按真机处理，绝不误降级真机。
 */

import { app } from "electron";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isOhosRuntime } from "@zcode/shared";
import { getZCodeDataRootDir } from "@zcode/services/node";
import {
  shouldUseOhosSoftwareRendering,
  type OhosRenderCompatMode,
} from "@zcode/services/ohos-device-profile";
import { readOhosDeviceProfileFromSandbox } from "./desktopOhosDeviceProfile.js";

/**
 * 渲染兼容设置跟随数据根（spec 24）：dev 包写 `~/.zcode-dev/v2/setting.json`，
 * 若固定读 `{HOME}/.zcode` 会静默忽略 dev 包的三态设置。须在
 * desktopEarlyOhosEnvBootstrap / desktopEarlyDataBaseDirBootstrap 之后调用
 * （index.ts import 顺序保证），此时数据根已经确定。
 */
export function resolveOhosRenderCompatSettingsFile(
  dataRoot: string = getZCodeDataRootDir(),
): string {
  return join(dataRoot, "v2", "setting.json");
}

export function readOhosRenderCompatModeFromDisk(
  settingsFile: string = resolveOhosRenderCompatSettingsFile(),
): OhosRenderCompatMode {
  try {
    const raw = JSON.parse(readFileSync(settingsFile, "utf-8")) as {
      desktopOhosRenderCompat?: unknown;
    };
    const mode = raw.desktopOhosRenderCompat;
    return mode === "software" || mode === "hardware" ? mode : "auto";
  } catch {
    return "auto";
  }
}

export function applyEarlyOhosRenderCompatBootstrap(): void {
  if (!isOhosRuntime()) return;
  const mode = readOhosRenderCompatModeFromDisk();
  const profile = readOhosDeviceProfileFromSandbox();
  if (!shouldUseOhosSoftwareRendering({ mode, profile })) return;
  // v40 的 ANGLE 拆分动态库未随运行时附带，厂商 EGL 在本模拟器上又会持续
  // Context lost（GPU 进程约 0.8s 重启一次）；这两条路都不可用，改走 Chromium
  // 软件合成。OHOS 报 "v40.0.1-release"，不能直接用 Number(split(".")[0])。
  const electronMajor = Number(process.versions.electron?.match(/\d+/)?.[0] ?? 0);
  if (electronMajor >= 40) {
    app.disableHardwareAcceleration();
    return;
  }
  app.commandLine.appendSwitch("use-gl", "angle");
  app.commandLine.appendSwitch("use-angle", "swiftshader");
}
