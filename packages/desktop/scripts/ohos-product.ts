// OHOS product 身份：product → target / 包名 / 版本 / 产物路径的唯一推导点（spec 01、08）。
import { copyFile, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";

import { pathExists } from "./ohos-cli.ts";
import {
  buildDevProductBlock,
  buildReleaseProductBlock,
  buildTargetBlock,
  ensureProductEntries,
  readProductBundleName,
} from "./ohos-build-profile.ts";
import { resolveDesktopProductIdentity } from "./desktop-product-identity.mjs";
import { readOhosBundleName, OHOS_DEV_VERSION_CODE } from "./ohos-version.ts";
import type { OhosReleaseIdentity } from "./ohos-version.ts";

export const OHOS_MODULE_NAME = "zcode";
export const OHOS_DEV_PRODUCT = "dev";
export const OHOS_RELEASE_PRODUCT = "release";

// `default` 仅为满足 hvigor 的 NO_DEFAULT_PRODUCT 校验而保留，命令不使用。
export const OHOS_PRODUCTS = Object.freeze({
  default: Object.freeze({ name: "default", target: "default", signing: null, dev: false }),
  release: Object.freeze({ name: "release", target: "release", signing: "release", dev: false }),
  dev: Object.freeze({ name: "dev", target: "dev", signing: "dev", dev: true }),
});

// 正式包名 → 开发包名；bundleName 只允许点号分段。
export function devBundleNameFrom(releaseBundleName: string): string {
  return `${releaseBundleName}.dev`;
}

export interface OhosProductBuild {
  product: string;
  target: string;
  dev: boolean;
  dist: boolean;
  bundleName: string;
  releaseBundleName: string;
  version: { versionName: string; versionCode: number };
  outputDir: string;
  hapName: (signed: boolean) => string;
  hqfName: (signed: boolean) => string;
  hapPath: (signed: boolean) => string;
  hqfPath: (signed: boolean) => string;
  defaultSigning: string | null;
}

export function isDevBundleName(bundleName: unknown, releaseBundleName: string): boolean {
  return typeof bundleName === "string" && bundleName === devBundleNameFrom(releaseBundleName);
}

export function listProductNames() {
  return Object.keys(OHOS_PRODUCTS);
}

// product 身份与产物路径的唯一推导点；目录用 product，文件名用 target（spec 01）。
export function resolveProductBuild({
  ohosRoot,
  product,
  releaseIdentity,
}: {
  ohosRoot: string;
  product: string;
  releaseIdentity: OhosReleaseIdentity;
}): OhosProductBuild {
  const spec = OHOS_PRODUCTS[product as keyof typeof OHOS_PRODUCTS];
  if (!spec) {
    throw new Error(`未知 product: ${product}（可用：${listProductNames().join(" / ")}）`);
  }
  const releaseBundleName = readOhosBundleName(ohosRoot);
  const bundleName = spec.dev ? devBundleNameFrom(releaseBundleName) : releaseBundleName;
  const version = spec.dev
    ? { versionName: releaseIdentity.devVersionName, versionCode: OHOS_DEV_VERSION_CODE }
    : { versionName: releaseIdentity.versionName, versionCode: releaseIdentity.versionCode };
  const outputDir = join(ohosRoot, "entry", "build", spec.name, "outputs", spec.target);
  const artifact =
    (extension: string) =>
    (signed: boolean): string =>
      `${OHOS_MODULE_NAME}-${spec.target}-${signed ? "signed" : "unsigned"}${extension}`;

  return {
    product: spec.name,
    target: spec.target,
    dev: spec.dev,
    dist: spec.name === OHOS_RELEASE_PRODUCT,
    bundleName,
    releaseBundleName,
    version,
    outputDir,
    hapName: artifact(".hap"),
    hqfName: artifact(".hqf"),
    hapPath: (signed) => join(outputDir, artifact(".hap")(signed)),
    hqfPath: (signed) => join(outputDir, artifact(".hqf")(signed)),
    defaultSigning: spec.signing,
  };
}

// dist 交付名：bundle 与 release 共用同一条命名规则。
export function distArtifactName({
  releaseIdentity,
  unsigned,
}: {
  releaseIdentity: OhosReleaseIdentity;
  unsigned: boolean;
}): string {
  const identity = resolveDesktopProductIdentity(process.env);
  const suffix = unsigned ? "-unsigned.hap" : ".hap";
  return `${identity.productName}-${releaseIdentity.artifactVersion}-ohos-arm64${suffix}`;
}

// 幂等补齐本机 build-profile 的 product/target；不覆盖用户维护的 signingConfigs。
export async function ensureProductProfile(
  ohosRoot: string,
  product: string,
): Promise<{ profilePath: string; bundleName: string; changed: string[] }> {
  const spec = OHOS_PRODUCTS[product as keyof typeof OHOS_PRODUCTS];
  if (!spec) {
    throw new Error(`未知 product: ${product}（可用：${listProductNames().join(" / ")}）`);
  }
  const profilePath = join(ohosRoot, "build-profile.json5");
  const templatePath = join(ohosRoot, "build-profile.template.json5");
  if (!(await pathExists(profilePath))) {
    if (!(await pathExists(templatePath))) throw new Error("build-profile.template.json5 缺失");
    await copyFile(templatePath, profilePath);
  }

  const releaseBundleName = readOhosBundleName(ohosRoot);
  const devBundleName = devBundleNameFrom(releaseBundleName);
  const specs =
    spec.name === "dev"
      ? [
          {
            name: "dev",
            targetName: "dev",
            productBlock: buildDevProductBlock({ bundleName: devBundleName }),
            targetBlock: buildTargetBlock("dev"),
          },
        ]
      : spec.name === "release"
        ? [
            {
              name: "release",
              targetName: "release",
              productBlock: buildReleaseProductBlock(),
              targetBlock: buildTargetBlock("release"),
            },
          ]
        : [];

  let changed: string[] = [];
  if (specs.length > 0) {
    const original = await readFile(profilePath, "utf-8");
    const merged = ensureProductEntries(original, { products: specs });
    if (merged.text !== original) await writeFile(profilePath, merged.text, "utf-8");
    changed = merged.changed;
  }

  if (spec.name === "dev") {
    const text = await readFile(profilePath, "utf-8");
    const actual = readProductBundleName(text, "dev");
    if (actual !== devBundleName) {
      throw new Error(
        `build-profile.json5 中 dev product 的包名是 ${actual ?? "(未声明)"}，应为 ${devBundleName}`,
      );
    }
  }

  return { profilePath, bundleName: spec.dev ? devBundleName : releaseBundleName, changed };
}
