#!/usr/bin/env node
// OHOS 快速迭代环：bundle（dev，未签名）→ sign（dev）→ 全量装机；
// 显式 --hqf 走增量热推，失败回退全量（spec 01）。
import { join, resolve } from "node:path";
import process from "node:process";

import {
  CliError,
  createLog,
  fail,
  listHdcTargets,
  parseCli,
  pathExists,
  printHelp,
  runHdc,
  runProcess,
} from "./ohos-cli.ts";
import { applyOhosDotEnv, resolveCltHdc, resolveCltTool } from "./ohos-env.ts";
import { requireCommandLineTools } from "./ohos-clt.ts";
import {
  applyHqf,
  baselinePath,
  changedBytes,
  diffManifest,
  installedModuleName,
  isAppInstalled,
  loadBaseline,
  planHqf,
  saveBaseline,
  scanManifest,
} from "./ohos-hqf.ts";
import { OHOS_DEV_PRODUCT, OHOS_MODULE_NAME, resolveProductBuild } from "./ohos-product.ts";
import type { OhosProductBuild } from "./ohos-product.ts";
import { DEV_SIGNING_CONFIG } from "./ohos-signing.ts";
import { readOhosReleaseIdentity } from "./ohos-version.ts";

const PREFIX = "ohos:run";
const log = createLog(PREFIX);
const desktopRoot = resolve(import.meta.dirname, "..");
const ohosRoot = join(desktopRoot, "ohos");
const repoRoot = resolve(desktopRoot, "..", "..");

interface DevOptions {
  device: string | null;
  signing: string;
  build: boolean;
  agent: boolean;
  resign: boolean;
  hqf: boolean;
  help: boolean;
}

let options: DevOptions;
try {
  options = parseCli(process.argv.slice(2), {
    values: { "--device": "device", "--signing": "signing" },
    booleans: {
      "--build": "build",
      "--agent": "agent",
      "--resign": "resign",
      "--hqf": "hqf",
    },
    defaults: {
      device: null,
      signing: DEV_SIGNING_CONFIG,
      build: false,
      agent: false,
      resign: false,
      hqf: false,
    },
  });
} catch (error) {
  fail(PREFIX, error instanceof CliError ? error.message : String(error));
}

if (options.help) {
  printHelp(`OHOS 开发装机：bundle(dev) → sign(dev) → 装机启动

用法：
  pnpm ohos:run [选项]

选项：
  --build          重建 desktop JS 产物
  --agent          重建 Agent bundle
  --device <sn>    只部署到指定设备
  --signing <name> 签名组（默认 dev）
  --resign         强制重新生成 dev 签名材料
  --hqf            增量热推（单设备）
  -h, --help       查看帮助`);
  process.exit(0);
}

await applyOhosDotEnv();

let cltInfo;
try {
  cltInfo = requireCommandLineTools();
} catch (error) {
  fail(PREFIX, error instanceof Error ? error.message : String(error));
}
const cltRoot = cltInfo.root;
process.env.DEVECO_CLI_CLT_PATH ??= cltRoot;
const hdcPath = resolveCltHdc(cltRoot);
if (!hdcPath) fail(PREFIX, `hdc 不在 CLT 预期位置（${cltRoot}）：安装不完整，请重装。`);
const hdc: string = hdcPath!;
const hvigorw = resolveCltTool(cltRoot, "hvigorw");
if (!hvigorw) fail(PREFIX, `command-line-tools 缺少 hvigorw 入口：${cltRoot}`);

let moduleBuild: OhosProductBuild;
try {
  moduleBuild = resolveProductBuild({
    ohosRoot,
    product: OHOS_DEV_PRODUCT,
    releaseIdentity: readOhosReleaseIdentity(repoRoot),
  });
} catch (error) {
  fail(PREFIX, error instanceof Error ? error.message : String(error));
}

function resolveDeviceSerials() {
  const targets = listHdcTargets(hdc);
  return options.device ? targets.filter((target) => target === options.device) : targets;
}

const devices = resolveDeviceSerials();
if (devices.length === 0) {
  fail(
    PREFIX,
    options.device
      ? `--device ${options.device} 不在 hdc list targets 中。`
      : "hdc list targets 为空——没有可用设备。",
  );
}
if (options.hqf && devices.length > 1) {
  fail(PREFIX, "hqf 热推一次只支持一台设备——用 --device 指定，或去掉 --hqf。");
}
const serial = devices[0];

function bundleArgs() {
  const args = ["--product", OHOS_DEV_PRODUCT];
  if (!options.build) args.push("--skip-build");
  if (!options.agent && !options.build) args.push("--skip-agent");
  return args;
}

async function runBundle() {
  const args = bundleArgs();
  log("bundle", `bundle-ohos.ts ${args.join(" ")}`);
  const result = await runProcess(process.execPath, ["scripts/bundle-ohos.ts", ...args], {
    cwd: desktopRoot,
    stdio: "inherit",
  });
  if (result.status !== 0) fail(PREFIX, "bundle-ohos.ts 失败（看上方输出）。");
}

async function runSign() {
  const args = ["--product", OHOS_DEV_PRODUCT, "--signing", options.signing];
  if (options.resign) args.push("--resign");
  if (options.device) args.push("--device", options.device);
  log("sign", `sign-ohos.ts ${args.join(" ")}`);
  const result = await runProcess(process.execPath, ["scripts/sign-ohos.ts", ...args], {
    cwd: desktopRoot,
    stdio: "inherit",
  });
  if (result.status !== 0) fail(PREFIX, "sign-ohos.ts 失败（看上方输出）。");
}

async function fullPath() {
  await runBundle();
  await runSign();

  const hap = moduleBuild.hapPath(true);
  if (!(await pathExists(hap))) {
    fail(PREFIX, `未找到签名产物 ${hap}。确认 dev 签名材料可用；异常时加 --resign 重新生成。`);
  }

  const failedDevices: string[] = [];
  for (const target of devices) {
    const installedModule = installedModuleName(hdc, target, moduleBuild.bundleName);
    if (installedModule && installedModule !== OHOS_MODULE_NAME) {
      log("migrate", `模块名 ${installedModule} → ${OHOS_MODULE_NAME}：先卸载旧开发包`);
      runHdc(hdc, ["-t", target, "uninstall", moduleBuild.bundleName]);
    }
    log("install", `hdc install -r + aa start → ${target}（${hap.split("/").pop()}）`);
    runHdc(hdc, ["-t", target, "shell", `aa force-stop ${moduleBuild.bundleName}`], {
      inherit: false,
    });
    if (!runHdc(hdc, ["-t", target, "install", "-r", hap])) {
      failedDevices.push(target);
      continue;
    }
    if (installedModuleName(hdc, target, moduleBuild.bundleName) !== OHOS_MODULE_NAME) {
      failedDevices.push(target);
      continue;
    }
    runHdc(hdc, ["-t", target, "shell", `aa start -a EntryAbility -b ${moduleBuild.bundleName}`]);
  }
  if (failedDevices.length > 0) {
    fail(PREFIX, `hdc install 失败的设备：${failedDevices.join(", ")}（看上方输出）。`);
  }
}

if (!options.hqf) {
  await fullPath();
  await saveBaseline(baselinePath(ohosRoot, moduleBuild.bundleName), await scanManifest(ohosRoot));
  log("done", "dev HAP 已装到所有目标设备");
  process.exit(0);
}

const buildArgs = ["--dev-identity"];
if (!options.build) buildArgs.push("--skip-build");
if (!options.agent && !options.build) buildArgs.push("--skip-agent");
log("stage", `build-ohos.ts ${buildArgs.join(" ")}`);
const stageResult = await runProcess(process.execPath, ["scripts/build-ohos.ts", ...buildArgs], {
  cwd: desktopRoot,
  stdio: "inherit",
  env: {
    ...process.env,
    ZCODE_TARGET_OS: "linux",
    ZCODE_TARGET_ARCH: "arm64",
    ZCODE_OHOS_BUILD: "1",
  },
});
if (stageResult.status !== 0) fail(PREFIX, "build-ohos.ts 失败（看上方输出）。");

log("scan", "hashing resfile …");
const manifest = await scanManifest(ohosRoot);
const baseline = await loadBaseline(baselinePath(ohosRoot, moduleBuild.bundleName));
const { changed, removed, churned } = diffManifest(manifest, baseline);
if (baseline) {
  log(
    "scan",
    `${manifest.size} 个文件，${changed.length} 处变更，${removed} 处删除` +
      (churned > 0 ? `（另 ${churned} 个 tsup chunk 换名豁免）` : ""),
  );
} else {
  log("scan", `${manifest.size} 个文件；无基线`);
}

const plan = baseline
  ? planHqf({
      changed,
      removed,
      bytes: await changedBytes(ohosRoot, changed),
      installed: isAppInstalled(hdc, serial, moduleBuild.bundleName),
      installedModule: installedModuleName(hdc, serial, moduleBuild.bundleName),
    })
  : { mode: "full", reason: "无基线" };

if (plan.mode === "up-to-date") {
  log("apply", "无变更——设备已是最新（要强制装机去掉 --hqf）");
  await saveBaseline(baselinePath(ohosRoot, moduleBuild.bundleName), manifest);
  process.exit(0);
}

let applied = false;
if (plan.mode === "hqf") {
  log("apply", `增量条件满足：${plan.reason}`);
  applied = await applyHqf({
    ohosRoot,
    hdc: hdc,
    hvigorw,
    cltRoot,
    serial,
    moduleBuild,
    changed,
    log: (message) => log("apply", message),
  });
} else {
  log("apply", `走全量：${plan.reason}`);
}

if (!applied) await fullPath();
await saveBaseline(baselinePath(ohosRoot, moduleBuild.bundleName), manifest);
log("done", `基线已更新（${manifest.size} 文件）`);
