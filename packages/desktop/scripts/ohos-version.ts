// OHOS 版本号唯一来源：package.json 的 version + ohos.patch（编码见 spec 02）。

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const OHOS_TAG_PATTERN = /^v?(\d+)\.(\d+)\.(\d+)(?:-ohos-(patch|fix)(\d+))?$/;
const LOOSE_TAG_PATTERN = /^v?(\d+)\.(\d+)\.(\d+)(?:-.+)?$/;
const CORE_VERSION_PATTERN = /^(\d+)\.(\d+)\.(\d+)$/;

// versionCode 编码上限：补丁序号 +500 不能越过 999，core 的 minor/patch 各 ≤ 99。
export interface OhosReleaseIdentity {
  coreVersion: string;
  patch: number;
  versionName: string;
  devVersionName: string;
  artifactVersion: string;
  releaseTag: string;
  versionCode: number;
}

interface ParsedOhosTag {
  major: number;
  minor: number;
  patch: number;
  kind: "patch" | "fix" | "dev" | "base";
  seq: number;
}

interface OhosPackageJson {
  version?: unknown;
  ohos?: { patch?: unknown };
}

interface AppJsonVersion {
  versionName: string;
  versionCode: number;
  log?: (message: string) => void;
}

export const OHOS_MAX_PATCH = 499;
// dev 装机版本固定大数：恒大于任何 release 编码，且不随 patch 变化 —— 已在装的 dev 包
// 不会因为补丁序号回退被判成降级。
export const OHOS_DEV_VERSION_CODE = 1_000_000_000;

function parseOhosTag(tag: string): ParsedOhosTag | null {
  const value = tag.trim();
  const strict = OHOS_TAG_PATTERN.exec(value);
  if (strict?.[4] !== undefined && strict[5] !== undefined) {
    return {
      major: Number(strict[1]),
      minor: Number(strict[2]),
      patch: Number(strict[3]),
      kind: strict[4] === "patch" ? "patch" : "fix",
      seq: Number(strict[5]),
    };
  }

  const loose = LOOSE_TAG_PATTERN.exec(value);
  if (loose) {
    return {
      major: Number(loose[1]),
      minor: Number(loose[2]),
      patch: Number(loose[3]),
      kind: value.includes("-") ? "dev" : "base",
      seq: 0,
    };
  }

  return null;
}

// (major*10000 + minor*100 + patch) * 1000 + seq；约束与单调性证明见 impl-02。
export function ohosVersionCodeFromTag(tag: string): number {
  const parsed = parseOhosTag(tag);
  if (!parsed) {
    throw new Error(`无法从 tag 推导 versionCode: ${tag}`);
  }
  if (parsed.minor > 99 || parsed.patch > 99) {
    throw new Error(`versionCode 编码不支持 minor/patch > 99: ${tag}`);
  }

  let seq = 0;
  if (parsed.kind === "fix") {
    seq = parsed.seq;
  } else if (parsed.kind === "patch") {
    seq = 500 + parsed.seq;
  }
  if (seq > 999) {
    throw new Error(`versionCode 编码不支持 fix/patch 序号 > 499: ${tag}`);
  }

  return (parsed.major * 10_000 + parsed.minor * 100 + parsed.patch) * 1_000 + seq;
}

// 从 package.json 派生 versionName/versionCode/产物名/tag（spec 02）。
export function resolveOhosReleaseIdentity(packageJson: OhosPackageJson): OhosReleaseIdentity {
  const core = String(packageJson?.version ?? "").trim();
  const match = CORE_VERSION_PATTERN.exec(core);
  if (!match) {
    throw new Error(`package.json 的 version 需要 X.Y.Z（当前：${core || "(空)"}）`);
  }
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const corePatch = Number(match[3]);
  // 归一前导零：返回的身份与 versionCode 编码、tag 解析必须同一个字符串。
  const coreVersion = `${major}.${minor}.${corePatch}`;
  if (minor > 99 || corePatch > 99) {
    throw new Error(`versionCode 编码不支持 minor/patch > 99（当前 ${coreVersion}）：请先升 major`);
  }

  const patchValue = packageJson?.ohos?.patch;
  if (typeof patchValue !== "number" || !Number.isInteger(patchValue) || patchValue < 0) {
    throw new Error(
      `package.json 缺少整数 ohos.patch（0..${OHOS_MAX_PATCH}），当前：${JSON.stringify(patchValue)}`,
    );
  }
  const patch = patchValue;
  if (patch > OHOS_MAX_PATCH) {
    throw new Error(
      `ohos.patch 不能超过 ${OHOS_MAX_PATCH}（versionCode 编码上限），当前 ${patch}：` +
        "先升 package.json 的 version",
    );
  }

  const versionName = patch === 0 ? coreVersion : `${coreVersion}-ohos-patch${patch}`;
  const releaseTag = `v${versionName}`;
  return {
    coreVersion,
    patch,
    versionName,
    devVersionName: `${versionName}-dev`,
    artifactVersion: patch === 0 ? coreVersion : `${coreVersion}-patch${patch}`,
    releaseTag,
    versionCode: ohosVersionCodeFromTag(releaseTag),
  };
}

// 读取仓库根 package.json 并派生身份；构建与 dev 都走这一条。
export function readOhosReleaseIdentity(root: string): OhosReleaseIdentity {
  return resolveOhosReleaseIdentity(JSON.parse(readFileSync(join(root, "package.json"), "utf-8")));
}

// 脚本侧包名唯一来源：按行跳过注释读模板，避免引入 json5（spec 01）。
export function readOhosBundleName(ohosRoot: string): string {
  const templatePath = join(ohosRoot, "AppScope/app.template.json5");
  for (const line of readFileSync(templatePath, "utf-8").split(/\r?\n/)) {
    if (line.trim().startsWith("//")) continue;
    const match = /bundleName:\s*"([^"]+)"/.exec(line);
    if (match) return match[1];
  }
  throw new Error(`AppScope/app.template.json5 未找到 bundleName: ${templatePath}`);
}

// devecocli 与 hqf 的 patch.json 只认 app.json5 的 bundleName；临时改写后还原（spec 01）。
export function withAppBundleName<T>(ohosRoot: string, name: string, action: () => T): T {
  const appJsonPath = join(ohosRoot, "AppScope/app.json5");
  const original = readFileSync(appJsonPath, "utf-8");
  const releaseBundleName = readOhosBundleName(ohosRoot);
  const from = `bundleName: "${releaseBundleName}"`;
  if (!original.includes(from)) {
    throw new Error(`AppScope/app.json5 中未找到 ${from}（可能上次生成被中断，先重跑构建自愈）`);
  }
  const keepAlive = () => {};
  process.on("SIGINT", keepAlive);
  process.on("SIGTERM", keepAlive);
  writeFileSync(appJsonPath, original.replace(from, `bundleName: "${name}"`), "utf-8");
  try {
    return action();
  } finally {
    writeFileSync(appJsonPath, original, "utf-8");
    process.off("SIGINT", keepAlive);
    process.off("SIGTERM", keepAlive);
  }
}

// 由模板生成 app.json5；内容不变不写盘，避免打掉 hvigor 增量（spec 01）。
export function ensureOhosAppJson5(
  ohosRoot: string,
  { versionName, versionCode, log }: AppJsonVersion,
): { versionName: string; versionCode: number } {
  if (!versionName || !Number.isInteger(versionCode)) {
    throw new Error(
      "ensureOhosAppJson5 需要 versionName 与整数 versionCode（见 resolveOhosReleaseIdentity）",
    );
  }
  const templatePath = join(ohosRoot, "AppScope/app.template.json5");
  const outputPath = join(ohosRoot, "AppScope/app.json5");

  const generated = readFileSync(templatePath, "utf-8")
    .replace('"__OHOS_VERSION_NAME__"', JSON.stringify(versionName))
    .replace('"__OHOS_VERSION_CODE__"', String(versionCode));
  // 内容未变不写盘：bundle 与 sign 前后各调一次，改写会刷新 mtime 并打掉 hvigor 增量。
  const current = existsSync(outputPath) ? readFileSync(outputPath, "utf-8") : null;
  if (current !== generated) writeFileSync(outputPath, generated, "utf-8");
  log?.(`AppScope/app.json5 versionName=${versionName} versionCode=${versionCode}`);
  return { versionName, versionCode };
}

function formatIdentity(identity: OhosReleaseIdentity): string {
  return [
    `core          ${identity.coreVersion}`,
    `ohos.patch    ${identity.patch}`,
    `versionName   ${identity.versionName}`,
    `versionCode   ${identity.versionCode}`,
    `tag           ${identity.releaseTag}`,
    `产物版本段    ${identity.artifactVersion}`,
    `dev 版本      ${identity.devVersionName}（versionCode ${OHOS_DEV_VERSION_CODE}）`,
  ].join("\n");
}

const entrypoint = process.argv[1];
const isEntrypoint =
  entrypoint !== undefined && resolve(entrypoint) === fileURLToPath(import.meta.url);
if (isEntrypoint) {
  try {
    const identity = readOhosReleaseIdentity(resolve(import.meta.dirname, "..", "..", ".."));
    console.log(formatIdentity(identity));
  } catch (error) {
    console.error(`[ohos-version] ERROR: ${error instanceof Error ? error.message : error}`);
    process.exitCode = 1;
  }
}
