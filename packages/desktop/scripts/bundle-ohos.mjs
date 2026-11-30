#!/usr/bin/env node
// OHOS 未签名 HAP 打包：build-ohos（产物 + resfile）→ 清 hvigor 缓存 → assembleHap（关签名）→ dist/。
// 签名不在这里：用 pnpm ohos:sign；两个命令由 ohos:run 串起来（spec 01）。
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import process from "node:process";

import { isHdcDirectBridgeEnabled } from "./bundled-hdc-direct-assets.mjs";
import { createLog, fail, pathExists, runProcess } from "./ohos-cli.mjs";
import { parseOhosBundleOptions, printOhosBundleHelp } from "./ohos-bundle-options.mjs";
import { applyOhosDotEnv, resolveCltTool, spawnCltTool } from "./ohos-env.mjs";
import { requireCommandLineTools } from "./ohos-clt.mjs";
import { requireOhosRuntime } from "./fetch-ohos-runtime.mjs";
import { distArtifactName, ensureProductProfile, resolveProductBuild } from "./ohos-product.mjs";
import { ensureOhosAppJson5, readOhosReleaseIdentity } from "./ohos-version.mjs";

await applyOhosDotEnv();

const PREFIX = "ohos:bundle";
const log = createLog(PREFIX);
const repoRoot = resolve(import.meta.dirname, "..", "..", "..");
const desktopRoot = resolve(import.meta.dirname, "..");
const ohosRoot = join(desktopRoot, "ohos");
const distRoot = join(desktopRoot, "dist");

let options;
try {
  options = parseOhosBundleOptions(process.argv.slice(2));
} catch (error) {
  fail(PREFIX, error instanceof Error ? error.message : String(error));
}
if (options.help) {
  printOhosBundleHelp();
  process.exit(0);
}
if (options.env) process.env.ZCODE_ENV = options.env;
log("env", `ZCODE_ENV=${process.env.ZCODE_ENV ?? "(未设置，按 test 处理)"}`);

let releaseIdentity;
let moduleBuild;
try {
  releaseIdentity = readOhosReleaseIdentity(repoRoot);
  moduleBuild = resolveProductBuild({
    ohosRoot,
    product: options.product,
    releaseIdentity,
  });
} catch (error) {
  fail(PREFIX, error instanceof Error ? error.message : String(error));
}
log(
  "product",
  `${moduleBuild.product}（target ${moduleBuild.target}，bundle ${moduleBuild.bundleName}，` +
    `versionName=${moduleBuild.version.versionName}）`,
);

const unsignedName = distArtifactName({ releaseIdentity, unsigned: true });

try {
  requireOhosRuntime();
} catch (error) {
  fail(PREFIX, error instanceof Error ? error.message : String(error));
}
let cltInfo;
try {
  cltInfo = requireCommandLineTools();
} catch (error) {
  fail(PREFIX, error instanceof Error ? error.message : String(error));
}
const cltRoot = cltInfo.root;
process.env.DEVECO_CLI_CLT_PATH ??= cltRoot;
const hvigorw = resolveCltTool(cltRoot, "hvigorw");
if (!hvigorw) fail(PREFIX, `command-line-tools 缺少 hvigorw 入口：${cltRoot}`);

if (!options.dryRun) {
  try {
    const profile = await ensureProductProfile(ohosRoot, options.product);
    if (profile.changed.length > 0) log("build-profile", `补齐 ${profile.changed.join("、")}`);
  } catch (error) {
    fail(PREFIX, error instanceof Error ? error.message : String(error));
  }
}

const ohModulesPath = resolve(ohosRoot, "oh_modules");
if (!(await pathExists(ohModulesPath))) {
  const ohpm = resolveCltTool(cltRoot, "ohpm");
  if (!ohpm)
    fail(PREFIX, `oh_modules 缺失且未找到 ohpm（${join(cltRoot, "bin")}）。请执行 ohpm install。`);
  log("ohpm", "oh_modules 缺失，执行 ohpm install --all");
  const ohpmResult = spawnCltTool(ohpm, ["install", "--all"], { cwd: ohosRoot, stdio: "inherit" });
  if (ohpmResult.status !== 0)
    fail(PREFIX, "ohpm install 失败（检查网络与 oh-package-lock.json5）。");
}

// 覆盖调用方可能残留的 ZCODE_TARGET_OS/ARCH：随包 agent 与工具链恒取 linux-arm64
//（OHOS 运行 Linux ABI），与构建宿主机无关（spec 01）。
const childEnv = {
  ...process.env,
  ZCODE_TARGET_OS: "linux",
  ZCODE_TARGET_ARCH: "arm64",
  ZCODE_OHOS_BUILD: "1",
};

const buildArgs = [];
if (options.skipBuild) buildArgs.push("--skip-build");
if (options.skipAgent) buildArgs.push("--skip-agent");
if (moduleBuild.dev) buildArgs.push("--dev-identity");
if (!moduleBuild.dev) buildArgs.push("--ohos-release-version", releaseIdentity.releaseTag);

const assembleArgs = [
  "assembleHap",
  "--mode",
  "module",
  "-p",
  `product=${moduleBuild.product}`,
  "-p",
  "buildMode=debug",
  "-p",
  "properties.enableSignTask=false",
  "--no-daemon",
];

if (options.dryRun) {
  log("dry-run", `node packages/desktop/scripts/build-ohos.mjs ${buildArgs.join(" ")}`);
  log("dry-run", `rm -rf packages/desktop/ohos/{.hvigor,entry/build,web_engine/build}`);
  log("dry-run", `ensure AppScope/app.json5 versionName=${moduleBuild.version.versionName}`);
  log("dry-run", `${hvigorw} ${assembleArgs.join(" ")}（cwd=packages/desktop/ohos）`);
  log(
    "dry-run",
    moduleBuild.dist
      ? `copy → ${distRoot}/${unsignedName}`
      : `产物留在 ${moduleBuild.hapPath(false)}（dev 不进 dist）`,
  );
  process.exit(0);
}

log("build", `packages/desktop/scripts/build-ohos.mjs ${buildArgs.join(" ")}`);
const buildResult = await runProcess(process.execPath, ["scripts/build-ohos.mjs", ...buildArgs], {
  cwd: desktopRoot,
  stdio: "inherit",
  env: childEnv,
});
if (buildResult.status !== 0) fail(PREFIX, "build-ohos.mjs 失败（看上方输出）。");

const hdcDirectEnabled = isHdcDirectBridgeEnabled();
const hdcDirectEntry = resolve(
  desktopRoot,
  "bundled-agents",
  "linux-arm64",
  "glm",
  "node-runtime",
  "hdc-direct",
  "dist",
  "src",
  "cli.js",
);
if (hdcDirectEnabled && !(await pathExists(hdcDirectEntry))) {
  fail(
    PREFIX,
    `随包 hdc-direct 缺失（${hdcDirectEntry}）。用完整 agent bundle 打包（不要 --skip-agent）。`,
  );
}
log("hdc-direct", hdcDirectEnabled ? "bundled asset staged" : "bridge disabled, skipped");

for (const cache of [
  resolve(ohosRoot, ".hvigor"),
  resolve(ohosRoot, "entry/build"),
  resolve(ohosRoot, "web_engine/build"),
]) {
  await rm(cache, { recursive: true, force: true });
}

ensureOhosAppJson5(ohosRoot, {
  versionName: moduleBuild.version.versionName,
  versionCode: moduleBuild.version.versionCode,
  log: (message) => log("version", message),
});

log("assemble", `hvigorw ${assembleArgs.join(" ")}`);
const hvigorResult = spawnCltTool(hvigorw, assembleArgs, { cwd: ohosRoot, stdio: "inherit" });
if (hvigorResult.status !== 0) fail(PREFIX, "hvigor assembleHap 失败（看上方构建输出）。");

const unsignedHap = moduleBuild.hapPath(false);
if (!(await pathExists(unsignedHap))) {
  fail(PREFIX, `hvigor 未产出 ${unsignedHap}（目录 ${moduleBuild.outputDir}）。`);
}
log("artifact", `${unsignedHap}（${((await stat(unsignedHap)).size / 1024 / 1024).toFixed(0)}MB）`);

if (!moduleBuild.dist) {
  log("done", "dev 产物留在构建目录（不进 packages/desktop/dist）");
  process.exit(0);
}

await mkdir(distRoot, { recursive: true });
const targetPath = resolve(distRoot, unsignedName);
await copyFile(unsignedHap, targetPath);
await writeFile(resolve(distRoot, "artifact-name.txt"), `${unsignedName}\n`);
const digest = createHash("sha256")
  .update(await readFile(targetPath))
  .digest("hex");
log(
  "artifact",
  `${unsignedName}（${((await stat(targetPath)).size / 1024 / 1024).toFixed(0)}MB）sha256=${digest}`,
);
log("done", `输出目录 ${distRoot}`);
