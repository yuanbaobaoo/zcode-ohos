import { describe, expect, it } from "vitest";

import { CliError, parseCli } from "./ohos-cli.mjs";

const spec = {
  values: { "--product": "product", "--signing": "signing" },
  booleans: { "--resign": "resign", "--dry-run": "dryRun" },
  defaults: { product: "dev", signing: null, resign: false, dryRun: false },
};

describe("parseCli", () => {
  it("解析值参数（空格与等号两种写法）与布尔参数", () => {
    expect(parseCli(["--product", "release", "--signing=release", "--resign"], spec)).toEqual({
      help: false,
      product: "release",
      signing: "release",
      resign: true,
      dryRun: false,
    });
  });

  it("缺省值保留，--help 映射为 help", () => {
    expect(parseCli(["--help"], spec)).toMatchObject({ help: true, product: "dev" });
    expect(parseCli(["-h"], spec).help).toBe(true);
  });

  it("未知参数与缺值抛 CliError", () => {
    expect(() => parseCli(["--nope"], spec)).toThrow(CliError);
    expect(() => parseCli(["--product"], spec)).toThrow(/需要一个值/u);
    expect(() => parseCli(["--product", "--resign"], spec)).toThrow(/需要一个值/u);
  });
});
