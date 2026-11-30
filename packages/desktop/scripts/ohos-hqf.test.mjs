import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  HFQ_MAX_BYTES,
  HFQ_MAX_FILES,
  baselinePath,
  diffManifest,
  loadBaseline,
  planHqf,
  saveBaseline,
} from "./ohos-hqf.mjs";

const fixtures = [];
afterEach(async () => {
  await Promise.all(fixtures.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function makeRoot() {
  const root = await mkdtemp(join(tmpdir(), "ohos-hqf-"));
  fixtures.push(root);
  return root;
}

describe("变更比对", () => {
  it("区分修改、删除与 tsup chunk 换名", () => {
    const manifest = new Map([
      ["entry/out/main/index.js", "aaa"],
      ["entry/out/host/index.js", "bbb"],
    ]);
    const baseline = new Map([
      ["entry/out/main/index.js", "old"],
      ["entry/out/host/index.js", "bbb"],
      ["entry/out/host/chunk-ABCD1234.js", "gone"],
      ["entry/out/host/chunk-ABCD1234.js.map", "gone"],
      ["entry/out/main/removed.js", "gone"],
    ]);
    const diff = diffManifest(manifest, baseline);
    expect(diff.changed).toEqual(["entry/out/main/index.js"]);
    expect(diff.churned).toBe(2);
    expect(diff.removed).toBe(1);
  });

  it("没有基线时视为全量（不产生变更列表）", () => {
    const diff = diffManifest(new Map([["a", "1"]]), null);
    expect(diff).toEqual({ changed: [], removed: 0, churned: 0 });
  });
});

describe("增量条件", () => {
  const ok = {
    changed: ["a"],
    removed: 0,
    churned: 0,
    bytes: 1024,
    installed: true,
    installedModule: "zcode",
  };

  it("未安装或模块名不一致走全量", () => {
    expect(planHqf({ ...ok, installed: false }).mode).toBe("full");
    expect(planHqf({ ...ok, installedModule: "electron" }).mode).toBe("full");
  });

  it("无变更时早退，有删除或超阈值走全量", () => {
    expect(planHqf({ ...ok, changed: [] }).mode).toBe("up-to-date");
    expect(planHqf({ ...ok, removed: 1 }).mode).toBe("full");
    expect(
      planHqf({ ...ok, changed: Array.from({ length: HFQ_MAX_FILES + 1 }, (_, i) => `f${i}`) })
        .mode,
    ).toBe("full");
    expect(planHqf({ ...ok, bytes: HFQ_MAX_BYTES + 1 }).mode).toBe("full");
  });

  it("小改动走 hqf", () => {
    expect(planHqf(ok).mode).toBe("hqf");
  });
});

describe("基线文件", () => {
  it("按包名分文件并原样读回", async () => {
    const root = await makeRoot();
    const file = baselinePath(root, "io.github.example.app.dev");
    expect(file.endsWith("zcode-dev-baseline-io.github.example.app.dev.json")).toBe(true);
    const manifest = new Map([
      ["entry/a.js", "1"],
      ["entry/b.js", "2"],
    ]);
    await saveBaseline(file, manifest);
    expect(await loadBaseline(file)).toEqual(manifest);
    expect(JSON.parse(await readFile(file, "utf-8"))).toEqual({
      "entry/a.js": "1",
      "entry/b.js": "2",
    });
  });

  it("坏文件按无基线处理", async () => {
    const root = await makeRoot();
    const file = baselinePath(root, "x");
    await rm(file, { force: true });
    expect(await loadBaseline(file)).toBeNull();
  });
});
