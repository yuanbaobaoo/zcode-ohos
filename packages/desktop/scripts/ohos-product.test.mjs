import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  devBundleNameFrom,
  ensureProductProfile,
  isDevBundleName,
  resolveProductBuild,
} from "./ohos-product.mjs";

const fixtures = [];
afterEach(async () => {
  await Promise.all(fixtures.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const RELEASE = "io.github.example.app";
const DEV = `${RELEASE}.dev`;
const identity = {
  versionName: "4.0.0-ohos-patch4",
  versionCode: 40_000_504,
  devVersionName: "4.0.0-ohos-patch4-dev",
};

async function makeOhosRoot({ withProfile = false } = {}) {
  const root = await mkdtemp(join(tmpdir(), "ohos-product-"));
  fixtures.push(root);
  await mkdir(join(root, "AppScope"), { recursive: true });
  await writeFile(
    join(root, "AppScope/app.template.json5"),
    `{\n  app: {\n    bundleName: "${RELEASE}",\n  },\n}\n`,
  );
  if (withProfile) {
    await writeFile(
      join(root, "build-profile.template.json5"),
      `{
  app: {
    products: [
      { name: 'default', compatibleSdkVersion: '6.0.2(22)' },
    ],
  },
  modules: [
    {
      name: 'zcode',
      srcPath: './entry',
      targets: [
        {
          name: 'default',
          applyToProducts: ['default'],
        },
      ],
    },
  ],
}
`,
    );
  }
  return root;
}

describe("dev 包名派生", () => {
  it("只允许点号分段，且必须精确相等", () => {
    expect(devBundleNameFrom(RELEASE)).toBe(DEV);
    expect(isDevBundleName(DEV, RELEASE)).toBe(true);
    expect(isDevBundleName(RELEASE, RELEASE)).toBe(false);
    expect(isDevBundleName(`${RELEASE}.dev2`, RELEASE)).toBe(false);
  });
});

describe("product 构建身份", () => {
  it("release 用正式包名、正式版本，产物落 release 目录", async () => {
    const ohosRoot = await makeOhosRoot();
    const build = resolveProductBuild({ ohosRoot, product: "release", releaseIdentity: identity });
    expect(build).toMatchObject({
      product: "release",
      target: "release",
      dev: false,
      dist: true,
      bundleName: RELEASE,
      defaultSigning: "release",
      version: { versionName: identity.versionName, versionCode: identity.versionCode },
    });
    expect(build.outputDir.endsWith(join("entry", "build", "release", "outputs", "release"))).toBe(
      true,
    );
    expect(build.hapName(false)).toBe("zcode-release-unsigned.hap");
    expect(build.hapName(true)).toBe("zcode-release-signed.hap");
  });

  it("dev 用 .dev 包名与固定大版本号，不进 dist", async () => {
    const ohosRoot = await makeOhosRoot();
    const build = resolveProductBuild({ ohosRoot, product: "dev", releaseIdentity: identity });
    expect(build).toMatchObject({
      product: "dev",
      target: "dev",
      dev: true,
      dist: false,
      bundleName: DEV,
      defaultSigning: "dev",
      version: { versionName: identity.devVersionName, versionCode: 1_000_000_000 },
    });
    expect(build.outputDir.endsWith(join("entry", "build", "dev", "outputs", "dev"))).toBe(true);
    expect(build.hapName(true)).toBe("zcode-dev-signed.hap");
  });

  it("default 只保留占位身份", async () => {
    const ohosRoot = await makeOhosRoot();
    const build = resolveProductBuild({ ohosRoot, product: "default", releaseIdentity: identity });
    expect(build).toMatchObject({ target: "default", dist: false, defaultSigning: null });
  });

  it("未知 product 直接报错", async () => {
    const ohosRoot = await makeOhosRoot();
    expect(() =>
      resolveProductBuild({ ohosRoot, product: "beta", releaseIdentity: identity }),
    ).toThrow(/未知 product/u);
  });
});

describe("本机 build-profile 补齐", () => {
  it("缺文件时从模板复制，并补出 release product/target", async () => {
    const ohosRoot = await makeOhosRoot({ withProfile: true });
    const profilePath = join(ohosRoot, "build-profile.json5");
    expect(existsSync(profilePath)).toBe(false);

    const result = await ensureProductProfile(ohosRoot, "release");
    expect(result.changed).toEqual(["release product", "release target"]);
    const text = await readFile(profilePath, "utf-8");
    expect(text).toContain("name: 'release'");
    expect(text).toMatch(/applyToProducts:\s*\[\s*'release'/u);
  });

  it("dev 补 dev 条目并校验包名；二次调用幂等", async () => {
    const ohosRoot = await makeOhosRoot({ withProfile: true });
    await ensureProductProfile(ohosRoot, "release");
    const first = await ensureProductProfile(ohosRoot, "dev");
    expect(first.changed).toEqual(["dev product", "dev target"]);
    expect(first.bundleName).toBe(DEV);

    const second = await ensureProductProfile(ohosRoot, "dev");
    expect(second.changed).toEqual([]);
  });
});
