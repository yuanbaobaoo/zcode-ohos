import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

import {
  buildDevProductBlock,
  buildReleaseProductBlock,
  buildTargetBlock,
  ensureProductEntries,
  listSigningConfigNames,
  readProductBundleName,
  readProductSigningConfig,
  setProductSigningConfig,
} from "./ohos-build-profile.mjs";

const RELEASE = "io.github.example.app";
const DEV = `${RELEASE}.dev`;

// 精简但结构真实的 build-profile（含注释、单/双引号混用），覆盖 products/modules 两个数组。
const PROFILE = `{
  app: {
    products: [
      {
        name: 'default',
        compatibleSdkVersion: '6.0.2(22)',
      },
    ],
    buildModeSet: [
      { name: 'debug' },
    ],
  },
  modules: [
    {
      name: 'zcode',
      srcPath: './entry',
      targets: [
        {
          name: 'default',
          applyToProducts: [
            'default',
            'dev',
          ],
        },
      ],
    },
  ],
}
`;

function devSpec() {
  return {
    name: "dev",
    targetName: "dev",
    productBlock: buildDevProductBlock({ bundleName: DEV }),
    targetBlock: buildTargetBlock("dev"),
  };
}

function releaseSpec() {
  return {
    name: "release",
    targetName: "release",
    productBlock: buildReleaseProductBlock(),
    targetBlock: buildTargetBlock("release"),
  };
}

describe("build-profile 合并", () => {
  it("补齐 dev product/target，并把 dev 从 default target 移除", () => {
    const { text, changed } = ensureProductEntries(PROFILE, { products: [devSpec()] });
    expect(changed).toEqual(["dev product", "dev target", "从 target default 移除 dev"]);
    expect(text).toContain(`bundleName: '${DEV}'`);
    expect(text).toContain("name: 'dev'");
    const targets = text.slice(text.indexOf("targets:"));
    expect(targets).toMatch(/'dev',\s*\]/u);
  });

  it("模块名不是 zcode 时统一", () => {
    const legacy = PROFILE.replace("name: 'zcode'", "name: 'electron'");
    const { changed } = ensureProductEntries(legacy, { products: [devSpec()] });
    expect(changed).toContain("module name zcode");
  });

  it("补齐 release product/target，并保持 default target 只覆盖 default", () => {
    const { text, changed } = ensureProductEntries(PROFILE, { products: [releaseSpec()] });
    expect(changed).toEqual(["release product", "release target"]);
    expect(text).toContain("name: 'release'");
    expect(text).toContain("signingConfig: 'release'");
    const targets = text.slice(text.indexOf("targets:"));
    const defaultStart = targets.indexOf("name: 'default',");
    const releaseStart = targets.indexOf("name: 'release',");
    const defaultTarget = targets.slice(defaultStart, releaseStart);
    expect(defaultTarget).not.toContain("'release'");
  });

  it("重复合并是幂等的（注释/中文不影响定位）", () => {
    const once = ensureProductEntries(PROFILE, { products: [devSpec(), releaseSpec()] });
    const twice = ensureProductEntries(once.text, { products: [devSpec(), releaseSpec()] });
    expect(twice.changed).toEqual([]);
    expect(twice.text).toBe(once.text);
  });

  it("真实模板已含 dev/release 条目，合并不产生改动", async () => {
    const template = await readFile(
      new URL("../ohos/build-profile.template.json5", import.meta.url),
      "utf-8",
    );
    const { changed, text } = ensureProductEntries(template, {
      products: [devSpec(), releaseSpec()],
    });
    expect(changed).toEqual([]);
    expect(text).toBe(template);
  });

  it("target 文本块只声明 applyToProducts", () => {
    expect(buildTargetBlock("release")).toContain("applyToProducts");
    expect(buildTargetBlock("release")).not.toContain("bundleName");
  });
});

describe("signingConfig 选择", () => {
  const WITH_CONFIGS = `{
  app: {
    products: [
      { name: 'release', signingConfig: 'release' },
      { name: 'dev' },
    ],
    signingConfigs: [
      { name: 'release', type: 'HarmonyOS' },
      { name: 'dev', type: 'HarmonyOS' },
    ],
  },
  modules: [],
}`;

  it("列出已有签名组", () => {
    expect(listSigningConfigNames(WITH_CONFIGS)).toEqual(["release", "dev"]);
  });

  it("设置/替换/移除 product 的 signingConfig", () => {
    const set = setProductSigningConfig(WITH_CONFIGS, "dev", "release");
    expect(set.changed).toBe(true);
    expect(readProductSigningConfig(set.text, "dev")).toBe("release");

    const replaced = setProductSigningConfig(set.text, "release", "dev");
    expect(readProductSigningConfig(replaced.text, "release")).toBe("dev");

    const cleared = setProductSigningConfig(replaced.text, "dev", null);
    expect(readProductSigningConfig(cleared.text, "dev")).toBeUndefined();
    expect(cleared.text).not.toContain("signingConfig: 'release',\n      {\n        name: 'dev'");
  });

  it("值未变时不改文本", () => {
    const same = setProductSigningConfig(WITH_CONFIGS, "release", "release");
    expect(same.changed).toBe(false);
    expect(same.text).toBe(WITH_CONFIGS);
  });
});

describe("文本工具", () => {
  it("readProductBundleName 只读 product 级 bundleName", () => {
    const text = `{
  app: {
    products: [
      { name: 'release' },
      { name: 'dev', bundleName: '${DEV}' },
    ],
  },
  modules: [],
}`;
    expect(readProductBundleName(text, "dev")).toBe(DEV);
    expect(readProductBundleName(text, "release")).toBeUndefined();
  });
});
