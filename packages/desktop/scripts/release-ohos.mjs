#!/usr/bin/env node
// OHOS 正式发布：bundle（release，未签名）→ 可选 sign（签名组）→ dist。
// 默认签名组 default：组缺失或材料为空时跳过签名；显式指定其它组时要求材料可用（spec 01）。
import { copyFile, mkdir, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import process from "node:process";

import { CliError, createLog, fail, parseCli, printHelp, runProcess } from "./ohos-cli.mjs";
import { applyOhosDotEnv } from "./ohos-env.mjs";
import {
  distArtifactName,
  ensureProductProfile,
  OHOS_RELEASE_PRODUCT,
  resolveProductBuild,
} from "./ohos-product.mjs";
import { readSigningMaterialState } from "./ohos-signing.mjs";
import { readOhosReleaseIdentity } from "./ohos-version.mjs";

await applyOhosDotEnv();

const PREFIX = "ohos:release";
const log = createLog(PREFIX);
const desktopRoot = resolve(import.meta.dirname, "..");
const repoRoot = resolve(desktopRoot, "..", "..");
const ohosRoot = join(desktopRoot, "ohos");
const distRoot = join(desktopRoot, "dist");
const DEFAULT_SIGNING_GROUP = "default";

const HELP = `OHOS 正式发布：bundle（release）→ 可选 sign（签名组）→ dist/

用法：
  pnpm ohos:release [选项]

选项：
  --signing <name>   签名组名（默认 ${DEFAULT_SIGNING_GROUP}）；组缺失/材料为空时跳过签名
  --skip-build       透传 bundle：跳过 JS 产物重建
  --skip-agent       透传 bundle：跳过 Agent bundle
  --dry-run          只打印步骤
  -h, --help         查看帮助`;

let options;
try {
  options = parseCli(process.argv.slice(2), {
    values: { "--signing": "signing" },
    booleans: {
      "--skip-build": "skipBuild",
      "--skip-agent": "skipAgent",
      "--dry-run": "dryRun",
    },
    defaults: { signing: DEFAULT_SIGNING_GROUP, skipBuild: false, skipAgent: false, dryRun: false },
  });
} catch (error) {
  fail(PREFIX, error instanceof CliError ? error.message : String(error));
}
if (options.help) {
  printHelp(HELP);
  process.exit(0);
}

// release 固定 production；产物身份与后端环境都不允许再覆盖。
process.env.ZCODE_ENV = "production";

let releaseIdentity;
let moduleBuild;
try {
  releaseIdentity = readOhosReleaseIdentity(repoRoot);
  moduleBuild = resolveProductBuild({
    ohosRoot,
    product: OHOS_RELEASE_PRODUCT,
    releaseIdentity,
  });
} catch (error) {
  fail(PREFIX, error instanceof Error ? error.message : String(error));
}

if (!options.dryRun) {
  try {
    await ensureProductProfile(ohosRoot, OHOS_RELEASE_PRODUCT);
  } catch (error) {
    fail(PREFIX, error instanceof Error ? error.message : String(error));
  }
}

const material = await readSigningMaterialState(ohosRoot, options.signing);
const willSign = material.state === "usable";
if (!willSign && options.signing !== DEFAULT_SIGNING_GROUP) {
  fail(
    PREFIX,
    `签名组 ${options.signing} 不可用（${material.state}：${material.missing.join("、") || "未知"}）；` +
      "在 build-profile.json5 的 signingConfigs 里补材料，或改用默认组跳过签名",
  );
}
log(
  "signing",
  willSign
    ? `签名组 ${options.signing} 可用：bundle 后会签名`
    : `签名组 ${options.signing} 未配置（${material.state}）：跳过签名，产出未签名包`,
);

const unsignedName = distArtifactName({ releaseIdentity, unsigned: true });
const signedName = distArtifactName({ releaseIdentity, unsigned: false });
const bundleArgs = ["--product", OHOS_RELEASE_PRODUCT, "--env", "production"];
if (options.skipBuild) bundleArgs.push("--skip-build");
if (options.skipAgent) bundleArgs.push("--skip-agent");
const signArgs = ["--product", OHOS_RELEASE_PRODUCT, "--signing", options.signing];

if (options.dryRun) {
  log("dry-run", `node packages/desktop/scripts/bundle-ohos.mjs ${bundleArgs.join(" ")}`);
  if (willSign) {
    log("dry-run", `node packages/desktop/scripts/sign-ohos.mjs ${signArgs.join(" ")}`);
    log("dry-run", `copy ${moduleBuild.hapPath(true)} → dist/${signedName}`);
  } else {
    log("dry-run", `跳过签名；dist/${unsignedName}`);
  }
  process.exit(0);
}

log("bundle", `bundle-ohos.mjs ${bundleArgs.join(" ")}`);
const bundle = await runProcess(process.execPath, ["scripts/bundle-ohos.mjs", ...bundleArgs], {
  cwd: desktopRoot,
  stdio: "inherit",
});
if (bundle.status !== 0) fail(PREFIX, "bundle-ohos.mjs 失败（看上方输出）。");

if (!willSign) {
  const unsignedPath = resolve(distRoot, unsignedName);
  log("done", `未签名包：${unsignedPath}`);
  process.exit(0);
}

log("sign", `sign-ohos.mjs ${signArgs.join(" ")}`);
const sign = await runProcess(process.execPath, ["scripts/sign-ohos.mjs", ...signArgs], {
  cwd: desktopRoot,
  stdio: "inherit",
});
if (sign.status !== 0) fail(PREFIX, "sign-ohos.mjs 失败（看上方输出）。");

const signedHap = moduleBuild.hapPath(true);
await mkdir(distRoot, { recursive: true });
const targetPath = resolve(distRoot, signedName);
await copyFile(signedHap, targetPath);
await writeFile(resolve(distRoot, "artifact-name.txt"), `${signedName}\n`);
log("artifact", `${signedName}（${((await stat(targetPath)).size / 1024 / 1024).toFixed(0)}MB）`);
log("done", `输出目录 ${distRoot}`);
