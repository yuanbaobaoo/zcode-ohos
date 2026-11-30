import { readFile } from "node:fs/promises";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { applyDevWindowTitle, writeDevIdentityMarker } from "./ohos-dev-identity.mjs";

const fixtures = [];
afterEach(async () => {
  await Promise.all(fixtures.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function makeRoot() {
  const root = await mkdtemp(join(tmpdir(), "ohos-dev-identity-"));
  fixtures.push(root);
  return root;
}

describe("dev 窗口标题", () => {
  async function makeStaged(appHtml) {
    const root = await makeRoot();
    const renderer = join(root, "out/renderer");
    await mkdir(renderer, { recursive: true });
    if (appHtml !== null) await writeFile(join(renderer, "index.html"), appHtml);
    return root;
  }

  it("把 <title> 改成 -dev，且幂等", async () => {
    const root = await makeStaged("<!doctype html><html><head><title>ZCode</title></head></html>");
    expect(applyDevWindowTitle(root)).toBe(true);
    expect(await readFile(join(root, "out/renderer/index.html"), "utf-8")).toContain(
      "<title>ZCode-dev</title>",
    );
    expect(applyDevWindowTitle(root)).toBe(false);
  });

  it("缺文件或没有 title 时跳过，不改写", async () => {
    const missing = await makeStaged(null);
    expect(applyDevWindowTitle(missing)).toBe(false);
    const noTitle = await makeStaged("<html><head></head></html>");
    expect(applyDevWindowTitle(noTitle)).toBe(false);
  });
});

describe("dev 身份标记", () => {
  it("写 config/dev-identity.json，只标识身份", async () => {
    const root = await makeRoot();
    expect(writeDevIdentityMarker(root)).toBe(true);
    const marker = JSON.parse(await readFile(join(root, "config/dev-identity.json"), "utf-8"));
    expect(marker).toEqual({ identity: "dev" });
  });
});
