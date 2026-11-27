// spec：specs/ohos-port/impl/impl-06-本机电脑控制.md —— 桥文件解析容错（fail-closed 同 impl-04）
import { describe, expect, it } from "vitest";
import {
  parseOhosComputerControlPermission,
  parseOhosComputerControlStatus,
} from "../src/main/desktopOhosComputerControlPermission.js";

describe("parseOhosComputerControlPermission", () => {
  it("parses granted as true and needs-grant as false", () => {
    expect(
      parseOhosComputerControlPermission(
        '{"apiAvailable":true,"permission":"granted","bridgeAlive":true,"updatedAt":1}\n',
      ),
    ).toBe(true);
    expect(parseOhosComputerControlPermission('{"permission":"needs-grant"}')).toBe(false);
  });

  it("returns undefined for malformed JSON", () => {
    expect(parseOhosComputerControlPermission("{not json")).toBeUndefined();
  });

  it("returns undefined when permission is missing or unknown", () => {
    expect(parseOhosComputerControlPermission("{}")).toBeUndefined();
    expect(parseOhosComputerControlPermission('{"permission":"unknown"}')).toBeUndefined();
    expect(parseOhosComputerControlPermission('{"permission":true}')).toBeUndefined();
    expect(parseOhosComputerControlPermission("null")).toBeUndefined();
  });
});

// 聚合门禁（impl-06/impl-11）：granted 恒等于两权限全部授予，旧版只有 permission 字段时退化兼容。
describe("parseOhosComputerControlStatus", () => {
  it("ArkTS 实际写出的两字段 permissions 判为 granted（回归：曾按四项判死）", () => {
    expect(
      parseOhosComputerControlStatus(
        '{"apiAvailable":true,"permission":"granted","permissions":{"controlDevice":true,"screenCapture":true},"bridgeAlive":true,"updatedAt":1}',
      ),
    ).toEqual({
      supported: true,
      granted: true,
      permissions: { controlDevice: true, screenCapture: true },
    });
  });

  it("两权限缺一不 granted", () => {
    const partial = parseOhosComputerControlStatus(
      '{"permission":"needs-grant","permissions":{"controlDevice":true,"screenCapture":false}}',
    );
    expect(partial?.granted).toBe(false);
    expect(partial?.permissions).toEqual({ controlDevice: true, screenCapture: false });
  });

  it("旧版只有 permission 字段时按该字段兼容", () => {
    expect(parseOhosComputerControlStatus('{"permission":"granted"}')).toEqual({
      supported: true,
      granted: true,
    });
    expect(parseOhosComputerControlStatus('{"permission":"needs-grant"}')?.granted).toBe(false);
  });

  it("坏 JSON / 无有效字段返回 undefined（fail-closed）", () => {
    expect(parseOhosComputerControlStatus("{not json")).toBeUndefined();
    expect(parseOhosComputerControlStatus("{}")).toBeUndefined();
    expect(parseOhosComputerControlStatus('{"permission":"unknown"}')).toBeUndefined();
  });
});
