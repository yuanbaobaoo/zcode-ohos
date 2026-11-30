import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { devSigningProblem, readDebugProfile, readSigningMaterialState } from "./ohos-signing.mjs";
import { withAppBundleName } from "./ohos-version.mjs";

const fixtures = [];
afterEach(async () => {
  await Promise.all(fixtures.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function makeRoot() {
  const root = await mkdtemp(join(tmpdir(), "ohos-signing-"));
  fixtures.push(root);
  return root;
}

const RELEASE = "io.github.example.app";
const DEV = `${RELEASE}.dev`;

describe("profile 解析", () => {
  it("从 .p7b 内嵌 JSON 读出包名/失效时间/设备", async () => {
    const root = await makeRoot();
    const file = join(root, "dev_ohos_x=.p7b");
    const payload = JSON.stringify({
      "bundle-info": { "bundle-name": DEV },
      validity: { "not-after": 2_000_000_000 },
      "debug-info": { "device-ids": ["a".repeat(64)] },
    });
    await writeFile(file, Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from(payload, "latin1")]));
    expect(await readDebugProfile(file)).toEqual({
      bundleName: DEV,
      notAfter: 2_000_000_000,
      deviceIds: ["A".repeat(64)],
    });
  });

  it("无法解析时返回 null", async () => {
    const root = await makeRoot();
    const file = join(root, "bad.p7b");
    await writeFile(file, "not a profile");
    expect(await readDebugProfile(file)).toBeNull();
    expect(await readDebugProfile(join(root, "missing.p7b"))).toBeNull();
  });
});

describe("dev 签名可用性", () => {
  async function writeProfile(dir, name, payload) {
    await writeFile(join(dir, name), Buffer.from(`x${JSON.stringify(payload)}`, "latin1"));
  }

  const udid = "A".repeat(64);

  it("目录为空、包名不符、过期、缺设备分别给出原因", async () => {
    const root = await makeRoot();
    expect(await devSigningProblem({ materialsDir: root, bundleName: DEV, udids: [] })).toMatch(
      /dev 签名材料/u,
    );

    // 正式 product 的材料不参与 dev 判定。
    await writeProfile(root, "default_ohos_x=.p7b", {
      "bundle-info": { "bundle-name": RELEASE },
      validity: { "not-after": 2_000_000_000 },
      "debug-info": { "device-ids": [] },
    });
    expect(await devSigningProblem({ materialsDir: root, bundleName: DEV, udids: [] })).toMatch(
      /dev 签名材料/u,
    );

    await writeProfile(root, "dev_ohos_x=.p7b", {
      "bundle-info": { "bundle-name": RELEASE },
      validity: { "not-after": 2_000_000_000 },
      "debug-info": { "device-ids": [] },
    });
    expect(await devSigningProblem({ materialsDir: root, bundleName: DEV, udids: [] })).toMatch(
      /没有绑定/u,
    );

    await writeProfile(root, "dev_ohos_x=.p7b", {
      "bundle-info": { "bundle-name": DEV },
      validity: { "not-after": 1 },
      "debug-info": { "device-ids": [udid] },
    });
    expect(await devSigningProblem({ materialsDir: root, bundleName: DEV, udids: [] })).toMatch(
      /过期/u,
    );

    await writeProfile(root, "dev_ohos_x=.p7b", {
      "bundle-info": { "bundle-name": DEV },
      validity: { "not-after": 2_000_000_000 },
      "debug-info": { "device-ids": [] },
    });
    expect(
      await devSigningProblem({ materialsDir: root, bundleName: DEV, udids: ["B".repeat(64)] }),
    ).toMatch(/未覆盖设备/u);
  });

  it("绑定开发包名且覆盖设备时可用", async () => {
    const root = await makeRoot();
    await writeProfile(root, "dev_ohos_x=.p7b", {
      "bundle-info": { "bundle-name": DEV },
      validity: { "not-after": 2_000_000_000 },
      "debug-info": { "device-ids": [udid] },
    });
    expect(
      await devSigningProblem({ materialsDir: root, bundleName: DEV, udids: [udid.toLowerCase()] }),
    ).toBeNull();
  });
});

describe("签名组材料可用性", () => {
  async function makeOhosRoot(profileText) {
    const root = await makeRoot();
    if (profileText !== null) await writeFile(join(root, "build-profile.json5"), profileText);
    return root;
  }

  function profileWith(materialLines) {
    return `{
  app: {
    products: [{ name: 'release' }],
    signingConfigs: [
      {
        name: 'default',
        type: 'HarmonyOS',
        material: {
          ${materialLines}
        },
      },
    ],
  },
  modules: [],
}`;
  }

  it("缺 build-profile 或签名组时返回 missing", async () => {
    const noProfile = await makeOhosRoot(null);
    expect(await readSigningMaterialState(noProfile, "default")).toEqual({
      state: "missing",
      missing: ["build-profile.json5"],
    });

    const noGroup = await makeOhosRoot(profileWith(""));
    expect(await readSigningMaterialState(noGroup, "release")).toEqual({
      state: "missing",
      missing: ["signingConfigs.release"],
    });
  });

  it("材料字段为空或文件不存在时返回 incomplete", async () => {
    const root = await makeOhosRoot(profileWith(""));
    const empty = await readSigningMaterialState(root, "default");
    expect(empty.state).toBe("incomplete");
    expect(empty.missing).toEqual(["certpath", "profile", "storeFile"]);

    const missingFiles = await makeOhosRoot(
      profileWith(`certpath: '/nope/a.cer',
          profile: '/nope/a.p7b',
          storeFile: '/nope/a.p12',`),
    );
    const result = await readSigningMaterialState(missingFiles, "default");
    expect(result.state).toBe("incomplete");
    expect(result.missing).toHaveLength(3);
  });

  it("三个材料文件都在时可用", async () => {
    const root = await makeRoot();
    for (const name of ["a.cer", "a.p7b", "a.p12"]) await writeFile(join(root, name), "x");
    await writeFile(
      join(root, "build-profile.json5"),
      profileWith(`certpath: '${join(root, "a.cer")}',
          profile: '${join(root, "a.p7b")}',
          storeFile: '${join(root, "a.p12")}',`),
    );
    expect(await readSigningMaterialState(root, "default")).toEqual({
      state: "usable",
      missing: [],
    });
  });
});

describe("app.json5 临时改写", () => {
  async function makeOhosRoot() {
    const root = await makeRoot();
    await mkdir(join(root, "AppScope"), { recursive: true });
    await writeFile(
      join(root, "AppScope/app.template.json5"),
      `{\n  app: {\n    bundleName: "${RELEASE}",\n  },\n}\n`,
    );
    await writeFile(
      join(root, "AppScope/app.json5"),
      `{\n  app: {\n    bundleName: "${RELEASE}",\n    versionName: "0.0.0-dev",\n  },\n}\n`,
    );
    return { root };
  }

  it("执行期间是开发包名，结束后还原", async () => {
    const { root } = await makeOhosRoot();
    const appJson = join(root, "AppScope/app.json5");
    withAppBundleName(root, DEV, () => {
      expect(readFileSync(appJson, "utf-8")).toContain(`bundleName: "${DEV}"`);
    });
    expect(await readFile(appJson, "utf-8")).toContain(`bundleName: "${RELEASE}"`);
  });

  it("返回 action 的结果（hqf 构建需要拿到 hvigor 的退出码）", async () => {
    const { root } = await makeOhosRoot();
    expect(withAppBundleName(root, DEV, () => 42)).toBe(42);
  });

  it("action 抛错也会还原", async () => {
    const { root } = await makeOhosRoot();
    expect(() =>
      withAppBundleName(root, DEV, () => {
        throw new Error("boom");
      }),
    ).toThrow(/boom/u);
    expect(await readFile(join(root, "AppScope/app.json5"), "utf-8")).toContain(
      `bundleName: "${RELEASE}"`,
    );
  });
});
