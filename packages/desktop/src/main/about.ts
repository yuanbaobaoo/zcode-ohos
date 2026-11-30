import type { AboutPanelOptionsOptions, BrowserWindow, MessageBoxReturnValue } from "electron";
import { existsSync, readFileSync } from "node:fs";
import { arch, hostname, platform, release, type, version as osVersion } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_LOCALE,
  isOhosRuntime,
  OHOS_GITHUB_REPO_URL,
  SHOW_ABOUT_EVENT,
  toZhOrEnLocale,
  type Locale,
  ZCODE_BUILD_TIME,
  ZCODE_COMMIT,
  ZCODE_ENV,
  ZCODE_VERSION,
} from "@zcode/shared";
import { ABOUT_DIALOG_WIDTH, createCustomAboutDialogHtml } from "./aboutWindow.js";
import { logger } from "./logger.js";

interface DesktopBuildMetadata {
  appVersion?: string;
  buildCommitId?: string;
  buildTime?: string;
  electronBuilderVersion?: string;
  /** 鸿蒙发版 tag 版本（specs/ohos-port/impl/impl-02-版本发布与更新.md）；非 tag 构建为 null。 */
  ohosReleaseVersion?: string | null;
}

interface AboutSnapshot {
  appVersion: string;
  buildCommitId: string;
  buildTime: string;
  environment: string;
  electronVersion: string;
  electronBuilderVersion: string;
  chromiumVersion: string;
  nodeVersion: string;
  v8Version: string;
  osType: string;
  osPlatform: string;
  osRelease: string;
  osVersion: string;
  osArch: string;
  hostname: string;
}

interface AboutSnapshotOptions {
  appVersion?: string;
  buildMetadata?: DesktopBuildMetadata | null;
  environment?: string;
  runtimeVersions?: Pick<NodeJS.ProcessVersions, "electron" | "chrome" | "node" | "v8">;
  osInfo?: {
    type: string;
    platform: string;
    release: string;
    version: string;
    arch: string;
    hostname: string;
  };
}

const ABOUT_APPLICATION_NAME = "ZCode Desktop App";
// 内容本体高度是 280，宽度与卡片同值（ABOUT_DIALOG_WIDTH）；原生窗口如果同高会让内容贴满透明窗口边界。
// 这里给 BrowserWindow 额外留出背景呼吸空间，避免正式 About 看起来比 demo 更局促。
const ABOUT_WINDOW_HEIGHT = 312;
// 关于窗口只内置中英；其它界面语言用英文（以前回退 DEFAULT_LOCALE 会显示中文）。
const ABOUT_MESSAGES: Record<
  "zh-CN" | "en-US",
  {
    aboutTitle: string;
    versionLabel: string;
    okButtonLabel: string;
    optimizedForAppleSilicon: string;
    githubLabel: string;
  }
> = {
  "zh-CN": {
    aboutTitle: "关于 ZCode",
    versionLabel: "版本",
    okButtonLabel: "确定",
    optimizedForAppleSilicon: "已针对 Apple Silicon 优化。",
    githubLabel: "Github：",
  },
  "en-US": {
    aboutTitle: "About ZCode",
    versionLabel: "version",
    okButtonLabel: "OK",
    optimizedForAppleSilicon: "Optimized for Apple Silicon.",
    githubLabel: "Github: ",
  },
};

function normalizeValue(value: string | undefined | null): string {
  if (typeof value !== "string") {
    return "unknown";
  }

  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : "unknown";
}

function normalizePackageVersion(version: string | undefined): string {
  const normalized = normalizeValue(version);
  return normalized === "unknown" ? normalized : normalized.replace(/^[^\d]*/, "") || normalized;
}

function getAboutMessages(locale: Locale): (typeof ABOUT_MESSAGES)["en-US"] {
  return ABOUT_MESSAGES[toZhOrEnLocale(locale)];
}

function readJsonFile<T>(filePath: string): T | null {
  if (!existsSync(filePath)) {
    return null;
  }

  try {
    return JSON.parse(readFileSync(filePath, "utf-8")) as T;
  } catch {
    return null;
  }
}

function resolveBuildMetadataPath(): string {
  return join(import.meta.dirname, "../metadata/build-meta.json");
}

export function readBuildMetadata(
  filePath = resolveBuildMetadataPath(),
): DesktopBuildMetadata | null {
  // 之前 About 直接读取编译时注入的常量，commit/time 只能代表 tsup 那一刻。
  // 问题原因：构建和打包是分步执行的，安装包里的 about 需要的是“最终产物”的统一元数据，而不是某个编译子步骤的快照。
  // 这里优先读打包前生成的 build-meta.json；只有缺文件时才回退到编译时常量。
  return readJsonFile<DesktopBuildMetadata>(filePath);
}

function resolveElectronBuilderVersion(buildMetadata: DesktopBuildMetadata | null): string {
  if (buildMetadata?.electronBuilderVersion) {
    return normalizeValue(buildMetadata.electronBuilderVersion);
  }

  const packageJson = readJsonFile<{ devDependencies?: Record<string, string> }>(
    join(import.meta.dirname, "../../package.json"),
  );
  return normalizePackageVersion(packageJson?.devDependencies?.["electron-builder"]);
}

export function createAboutSnapshot(options: AboutSnapshotOptions = {}): AboutSnapshot {
  const buildMetadata = options.buildMetadata ?? null;
  const runtimeVersions = options.runtimeVersions ?? process.versions;
  const osInfo = options.osInfo ?? {
    type: type(),
    platform: platform(),
    release: release(),
    version: osVersion(),
    arch: arch(),
    hostname: hostname(),
  };

  return {
    appVersion: normalizeValue(options.appVersion ?? buildMetadata?.appVersion ?? ZCODE_VERSION),
    buildCommitId: normalizeValue(buildMetadata?.buildCommitId ?? ZCODE_COMMIT),
    buildTime: normalizeValue(buildMetadata?.buildTime ?? ZCODE_BUILD_TIME),
    environment: normalizeValue(options.environment ?? ZCODE_ENV),
    electronVersion: normalizeValue(runtimeVersions.electron),
    electronBuilderVersion: resolveElectronBuilderVersion(buildMetadata),
    chromiumVersion: normalizeValue(runtimeVersions.chrome),
    nodeVersion: normalizeValue(runtimeVersions.node),
    v8Version: normalizeValue(runtimeVersions.v8),
    osType: normalizeValue(osInfo.type),
    osPlatform: normalizeValue(osInfo.platform),
    osRelease: normalizeValue(osInfo.release),
    osVersion: normalizeValue(osInfo.version),
    osArch: normalizeValue(osInfo.arch),
    hostname: normalizeValue(osInfo.hostname),
  };
}

export function formatAboutDetail(snapshot: AboutSnapshot): string {
  return [
    `Version: ${snapshot.appVersion}`,
    `Commit: ${snapshot.buildCommitId}`,
    `Build Time: ${snapshot.buildTime}`,
    `Environment: ${snapshot.environment}`,
    "",
    `Electron: ${snapshot.electronVersion}`,
    `Electron Builder: ${snapshot.electronBuilderVersion}`,
    `Chromium: ${snapshot.chromiumVersion}`,
    `Node.js: ${snapshot.nodeVersion}`,
    `V8: ${snapshot.v8Version}`,
    "",
    `OS Type: ${snapshot.osType}`,
    `OS Platform: ${snapshot.osPlatform}`,
    `OS Release: ${snapshot.osRelease}`,
    `OS Version: ${snapshot.osVersion}`,
    `OS Arch: ${snapshot.osArch}`,
    `Hostname: ${snapshot.hostname}`,
  ].join("\n");
}

/**
 * OHOS 上 `app.getVersion()` 返回移植层占位符（实测 `0.0.0-no-git-tag-found`），
 * 不是真实版本。About 版本与 HAP versionName 同源：优先 build-meta 的
 * `ohosReleaseVersion`（CI tag 构建），开发态（null）回退 `0.0.0-dev`
 * （ohos:run 装机的 versionName，见 impl-02）。
 */
export function resolveOhosAboutVersion(
  buildMetadata: DesktopBuildMetadata | null,
  fallback = "0.0.0-dev",
): string {
  const release = buildMetadata?.ohosReleaseVersion?.trim();
  if (!release) {
    return fallback;
  }
  return release.replace(/^v/, "") || release;
}

export function formatAboutOptimizationLine(
  snapshot: Pick<AboutSnapshot, "osPlatform" | "osArch">,
  locale: Locale = DEFAULT_LOCALE,
): string {
  if (snapshot.osPlatform === "darwin" && snapshot.osArch === "arm64") {
    return getAboutMessages(locale).optimizedForAppleSilicon;
  }

  return "";
}

function resolveAboutIconPath(isPackaged: boolean): string {
  // OHOS 的 app.isPackaged 恒 false；HAP 安装包把图标 staged 到 resources 根（impl-02）。
  return isPackaged || isOhosRuntime()
    ? join(process.resourcesPath, "icon.png")
    : join(import.meta.dirname, "../../build/icon.png");
}

export async function showAboutDialog(
  parentWindow?: BrowserWindow,
  locale: Locale = DEFAULT_LOCALE,
): Promise<MessageBoxReturnValue> {
  const { app, BrowserWindow, shell } = await import("electron");
  if (isOhosRuntime()) {
    const target =
      parentWindow && !parentWindow.isDestroyed() ? parentWindow : BrowserWindow.getFocusedWindow();
    if (target) {
      void target.webContents
        .executeJavaScript(`window.dispatchEvent(new Event(${JSON.stringify(SHOW_ABOUT_EVENT)}))`)
        .catch((error: unknown) => {
          logger.warn("[about] failed to request renderer About dialog:", error);
        });
    }
    return { response: 0, checkboxChecked: false };
  }
  const buildMetadata = readBuildMetadata();
  // OHOS 上 app.getVersion() 是移植层占位符（0.0.0-no-git-tag-found），
  // 不能当真实版本展示；改用与 HAP versionName 同源的 ohosReleaseVersion。
  const appVersion = isOhosRuntime() ? resolveOhosAboutVersion(buildMetadata) : app.getVersion();
  const snapshot = createAboutSnapshot({
    appVersion,
    buildMetadata,
  });
  const aboutMessages = getAboutMessages(locale);
  // 之前只有 macOS 使用自绘 About，Windows/Linux 仍走原生 message box。
  // 问题原因：各平台原生消息框的排版、图标和按钮样式差异很大，无法复用 macOS 参考样式。
  // 这里统一使用自绘 modal，保证 About 的品牌展示和多语言文案在三端一致。
  const iconPath = resolveAboutIconPath(app.isPackaged);
  const aboutWindow = new BrowserWindow({
    width: ABOUT_DIALOG_WIDTH,
    height: ABOUT_WINDOW_HEIGHT,
    parent: parentWindow && !parentWindow.isDestroyed() ? parentWindow : undefined,
    modal: Boolean(parentWindow && !parentWindow.isDestroyed()),
    frame: false,
    transparent: true,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    show: false,
    title: aboutMessages.aboutTitle,
    icon: existsSync(iconPath) ? iconPath : undefined,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  aboutWindow.setMenuBarVisibility(false);
  const githubUrl = OHOS_GITHUB_REPO_URL;
  const openGithub = () => {
    void shell.openExternal(githubUrl).catch((error: unknown) => {
      logger.warn("[about] failed to open GitHub in system browser:", error);
    });
  };
  // About 是静态 data URL；链接不能把窗口导航走，也不能开新 Electron 窗口。
  aboutWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url === githubUrl) {
      openGithub();
    }
    return { action: "deny" };
  });
  aboutWindow.webContents.on("will-navigate", (event, url) => {
    if (url.startsWith("data:text/html")) {
      return;
    }
    event.preventDefault();
    if (url === githubUrl) {
      openGithub();
    }
  });
  aboutWindow.once("ready-to-show", () => {
    aboutWindow.show();
  });
  void aboutWindow.loadURL(
    `data:text/html;charset=utf-8,${encodeURIComponent(
      createCustomAboutDialogHtml({
        applicationName: ABOUT_APPLICATION_NAME,
        appVersion: snapshot.appVersion,
        githubLabel: aboutMessages.githubLabel,
        githubUrl,
        optimizationLine: formatAboutOptimizationLine(snapshot, locale),
        versionLabel: aboutMessages.versionLabel,
        okButtonLabel: aboutMessages.okButtonLabel,
      }),
    )}`,
  );
  return { response: 0, checkboxChecked: false };
}
