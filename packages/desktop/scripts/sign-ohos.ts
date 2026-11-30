#!/usr/bin/env node
// OHOS HAP 签名：选签名组 → 保证材料（dev 走 devecocli）→ hvigor assembleHap（签名开）。
// 先 pnpm ohos:bundle；本脚本只把 unsigned 变成 signed（spec 01）。
import { rm } from "node:fs/promises";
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
} from "./ohos-cli.ts";
import { applyOhosDotEnv, resolveCltHdc, resolveCltTool, spawnCltTool } from "./ohos-env.ts";
import { requireCommandLineTools } from "./ohos-clt.ts";
import {
  ensureProductProfile,
  listProductNames,
  OHOS_DEV_PRODUCT,
  resolveProductBuild,
} from "./ohos-product.ts";
import {
  applySigningSelection,
  DEV_SIGNING_CONFIG,
  ensureDevSigningMaterials,
} from "./ohos-signing.ts";
import { ensureOhosAppJson5, readOhosReleaseIdentity } from "./ohos-version.ts";

await applyOhosDotEnv();

const PREFIX = "ohos:sign";
const log = createLog(PREFIX);
const repoRoot = resolve(import.meta.dirname, "..", "..", "..");
const desktopRoot = resolve(import.meta.dirname, "..");
const ohosRoot = join(desktopRoot, "ohos");

const HELP = `OHOS 签名：把 build 目录里的 unsigned HAP 签成 signed HAP

用法：
  pnpm ohos:sign [选项]

选项：
  --product <dev|release|default>  product 身份（默认 dev）
  --signing <name>                 签名组名（默认取 product 的组）
  --device <sn>                    只用这台设备的 UDID 校验 dev profile
  --resign                         强制 devecocli 重新生成 dev 签名材料
  --dry-run                        只打印步骤
  -h, --help                       查看帮助

签名组材料由用户维护（build-profile.json5 的 signingConfigs）；dev 组可由 devecocli 生成。`;

interface SignOptions {
  product: string;
  signing: string | null;
  device: string | null;
  resign: boolean;
  dryRun: boolean;
  help: boolean;
}

let options: SignOptions;
try {
  options = parseCli(process.argv.slice(2), {
    values: {
      "--product": "product",
      "--signing": "signing",
      "--device": "device",
    },
    booleans: { "--resign": "resign", "--dry-run": "dryRun" },
    defaults: {
      product: OHOS_DEV_PRODUCT,
      signing: null,
      device: null,
      resign: false,
      dryRun: false,
    },
  });
} catch (error) {
  fail(PREFIX, error instanceof CliError ? error.message : String(error));
}
if (options.help) {
  printHelp(HELP);
  process.exit(0);
}
if (!listProductNames().includes(options.product)) {
  fail(PREFIX, `--product 只支持 ${listProductNames().join(" / ")}，收到 ${options.product}`);
}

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
const signingName = options.signing ?? moduleBuild.defaultSigning;
if (!signingName)
  fail(PREFIX, `product ${moduleBuild.product} 没有默认签名组，请用 --signing 指定`);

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
    await ensureProductProfile(ohosRoot, moduleBuild.product);
  } catch (error) {
    fail(PREFIX, error instanceof Error ? error.message : String(error));
  }
  // dev 材料生成内部会重生成 app.json5；其它组在这里补齐版本。
  if (signingName !== DEV_SIGNING_CONFIG) {
    try {
      ensureOhosAppJson5(ohosRoot, {
        versionName: moduleBuild.version.versionName,
        versionCode: moduleBuild.version.versionCode,
        log: (message) => log("version", message),
      });
    } catch (error) {
      fail(PREFIX, error instanceof Error ? error.message : String(error));
    }
  }
}

if (signingName === DEV_SIGNING_CONFIG) {
  const hdc = resolveCltHdc(cltRoot);
  if (!hdc)
    fail(PREFIX, `hdc 不在 CLT 预期位置（${cltRoot}）：安装不完整，请重装 command-line-tools`);
  const serials = resolveDeviceSerials(hdc);
  if (serials.length === 0 && options.device) {
    fail(PREFIX, `--device ${options.device} 不在 hdc list targets 中。`);
  }
  if (serials.length === 0) {
    log("sign", "hdc list targets 为空：只在现有 dev 材料可用时继续");
  }
  if (options.dryRun) {
    log(
      "dry-run",
      `ensureDevSigningMaterials(serials=${serials.join(",")}, force=${options.resign})`,
    );
  } else {
    try {
      await ensureDevSigningMaterials({
        ohosRoot,
        hdcPath: hdc,
        serials,
        force: options.resign,
        version: moduleBuild.version,
        log: (message) => log("sign", message),
      });
    } catch (error) {
      fail(PREFIX, error instanceof Error ? error.message : String(error));
    }
  }
}

const signedHap = moduleBuild.hapPath(true);
if (options.resign && (await pathExists(signedHap))) {
  if (!options.dryRun) await rm(signedHap, { force: true });
}

const assembleArgs = [
  "assembleHap",
  "--mode",
  "module",
  "-p",
  `product=${moduleBuild.product}`,
  "-p",
  "buildMode=debug",
  "--no-daemon",
];

if (options.dryRun) {
  log("dry-run", `applySigningSelection(${moduleBuild.product} → ${signingName})`);
  log("dry-run", `${hvigorw} ${assembleArgs.join(" ")}（cwd=packages/desktop/ohos）`);
  log("dry-run", `expected ${signedHap}`);
  process.exit(0);
}

try {
  await applySigningSelection({
    ohosRoot,
    product: moduleBuild.product,
    signingName,
    log: (message) => log("sign", message),
  });
} catch (error) {
  fail(PREFIX, error instanceof Error ? error.message : String(error));
}

log("assemble", `hvigorw ${assembleArgs.join(" ")}`);
const hvigorResult = spawnCltTool(hvigorw, assembleArgs, { cwd: ohosRoot, stdio: "inherit" });
if (hvigorResult.status !== 0) {
  fail(PREFIX, "hvigor assembleHap 失败（签名失败：检查 signingConfigs 的包名/材料/ACL）。");
}

if (!(await pathExists(signedHap))) {
  fail(
    PREFIX,
    `未产出签名产物 ${signedHap}。常见原因：材料不可用、Profile 的 bundle-name 与 product 包名不一致（00303074）。`,
  );
}
log("done", `已签名：${signedHap}`);

function resolveDeviceSerials(hdc: string): string[] {
  const targets = listHdcTargets(hdc);
  return options.device ? targets.filter((target) => target === options.device) : targets;
}
