import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { appendSwitch, disableHardwareAcceleration, softwareRendering, dataRoot } = vi.hoisted(
  () => ({
    appendSwitch: vi.fn(),
    disableHardwareAcceleration: vi.fn(),
    softwareRendering: { value: true },
    // 模拟 getZCodeDataRootDir()：dev 包是 ~/.zcode-dev，正式包 ~/.zcode。
    dataRoot: { value: "/tmp/zcode-render-compat-root" },
  }),
);

vi.mock("electron", () => ({
  app: { commandLine: { appendSwitch }, disableHardwareAcceleration },
}));
vi.mock("@zcode/shared", () => ({ isOhosRuntime: () => true }));
vi.mock("@zcode/services/ohos-device-profile", () => ({
  parseOhosDeviceProfile: vi.fn(),
  resolveOhosDeviceProfilePaths: () => ({ profileCandidates: [] }),
  shouldUseOhosSoftwareRendering: () => softwareRendering.value,
}));
vi.mock("@zcode/services/node", () => ({
  getZCodeDataRootDir: () => dataRoot.value,
}));
vi.mock("../src/main/desktopEarlyOhosEnvBootstrap.js", () => ({
  OHOS_SANDBOX_FILES: "/tmp/zcode-render-compat-test",
}));

import {
  applyEarlyOhosRenderCompatBootstrap,
  readOhosRenderCompatModeFromDisk,
  resolveOhosRenderCompatSettingsFile,
} from "../src/main/desktopOhosRenderCompatBootstrap.js";

const originalElectronVersion = Object.getOwnPropertyDescriptor(process.versions, "electron");

function setElectronVersion(version: string | undefined): void {
  if (version === undefined) {
    delete (process.versions as Record<string, string | undefined>).electron;
    return;
  }
  Object.defineProperty(process.versions, "electron", {
    configurable: true,
    value: version,
  });
}

beforeEach(() => {
  appendSwitch.mockClear();
  disableHardwareAcceleration.mockClear();
  softwareRendering.value = true;
  dataRoot.value = "/tmp/zcode-render-compat-root";
});

afterEach(() => {
  if (originalElectronVersion) {
    Object.defineProperty(process.versions, "electron", originalElectronVersion);
  } else {
    delete (process.versions as Record<string, string | undefined>).electron;
  }
});

describe("applyEarlyOhosRenderCompatBootstrap", () => {
  it.each(["v40.0.1-release", "40.0.1"])(
    "uses software compositing instead of legacy switches on Electron %s",
    (version) => {
      setElectronVersion(version);

      applyEarlyOhosRenderCompatBootstrap();

      expect(disableHardwareAcceleration).toHaveBeenCalledOnce();
      expect(appendSwitch).not.toHaveBeenCalled();
    },
  );

  it("leaves hardware rendering untouched when the user forces hardware mode", () => {
    setElectronVersion("v40.0.1-release");
    softwareRendering.value = false;

    applyEarlyOhosRenderCompatBootstrap();

    expect(disableHardwareAcceleration).not.toHaveBeenCalled();
    expect(appendSwitch).not.toHaveBeenCalled();
  });

  it("injects ANGLE + SwiftShader on pre-v40 Electron", () => {
    setElectronVersion("39.2.0");

    applyEarlyOhosRenderCompatBootstrap();

    expect(disableHardwareAcceleration).not.toHaveBeenCalled();
    expect(appendSwitch.mock.calls).toEqual([
      ["use-gl", "angle"],
      ["use-angle", "swiftshader"],
    ]);
  });
});

describe("渲染兼容设置跟随数据根（impl-08）", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function writeSettings(mode: unknown): string {
    const dir = mkdtempSync(join(tmpdir(), "zcode-render-compat-"));
    tempDirs.push(dir);
    mkdirSync(join(dir, "v2"));
    writeFileSync(
      join(dir, "v2", "setting.json"),
      JSON.stringify({ desktopOhosRenderCompat: mode }),
    );
    return join(dir, "v2", "setting.json");
  }

  it("默认路径由 getZCodeDataRootDir 派生（dev 包读 ~/.zcode-dev）", () => {
    dataRoot.value = "/storage/Users/currentUser/.zcode-dev";
    expect(resolveOhosRenderCompatSettingsFile()).toBe(
      "/storage/Users/currentUser/.zcode-dev/v2/setting.json",
    );
  });

  it("从数据根设置文件读出三态", () => {
    for (const mode of ["software", "hardware"] as const) {
      expect(readOhosRenderCompatModeFromDisk(writeSettings(mode))).toBe(mode);
    }
  });

  it("未知取值与缺失文件回落 auto", () => {
    expect(readOhosRenderCompatModeFromDisk(writeSettings("nonsense"))).toBe("auto");
    expect(readOhosRenderCompatModeFromDisk("/nonexistent/zcode/v2/setting.json")).toBe("auto");
  });
});
