# defer-01 虚拟屏与虚拟桌面

> 状态：推迟实现（现阶段不做）· 虚拟屏 + PiP 曾在 2026-11 实现过，2026-11-27 整体删除；虚拟桌面只做到 POC

本文只记录「为什么现在不做、什么条件下重启」。当前 CUA 的事实以 [impl-06](../impl/impl-06-本机电脑控制.md) 为准：只有真实屏 `display 0`，没有虚拟屏。

## 1 当初想解决什么

- **隔离**：把目标应用放进虚拟屏/PiP 窗口，Agent 的点击不落到用户真实桌面上，也不会碰到应用之外的窗口。
- **可见**：用户能看见 Agent 在操作哪个窗口，而不是只看到光标在真实桌面上跳。
- **可回放**：虚拟屏有独立 surface，截图/录屏不依赖真实屏的窗口叠放。

## 2 虚拟屏 + PiP 的实现与结论

实现形态：`:cua` 进程通过 `virtual_screen_start` / `virtual_screen_stop` 桥命令创建虚拟屏，把目标应用 `startAbility(displayId)` 上去，再用 `FLOAT_VIEW` 做 PiP 缩略窗；输入带 `displayId`，截图取虚拟屏。

真机结论（2026-11，HAD-W32 / HarmonyOS 7 / API 26）：

- 采集必须走 `ImageReceiver` 消费者 surface；`screenshot.capture` 对虚拟屏恒返回 `1400003`。
- 虚拟屏只支持 1280×800，帧约 46KB，画质与帧率都明显低于真实屏。
- PiP 不能当全局指针：`FloatViewController` 没有 move API，只能做状态提示窗。
- 多吃 `ACCESS_VIRTUAL_SCREEN` + `FLOAT_VIEW` 两个受限权限；dev Profile 要额外申请 ACL，正式签名审核成本更高。
- 目标应用在虚拟屏上的行为与真实桌面有差异（窗口尺寸、输入法、部分应用拒绝启动）。

**停止原因**：真屏 + `TYPE_FLOAT` 指针已经能满足「用户可见」；虚拟屏带来的隔离收益抵不过采集质量、权限与兼容性成本。2026-11-27 删除 `virtual_screen_*`、`FLOAT_VIEW`、`ACCESS_VIRTUAL_SCREEN` 与相关 ArkTS 代码，CUA 回到 `display 0`。

## 3 虚拟桌面（扩展屏语义）的 POC

目标：像桌面扩展屏一样，把应用放到一块独立显示区域，支持缩放/拖动，而不是 PiP 小窗。

- 三方 `display.createVirtualScreen` 只能拿到裸 display + surface；套一层 `CustomScbScreen` 后仍然是纯白空屏。
- 系统级 `@ohos.screen.createVirtualScreen` 不在公开 SDK，三方编译失败。
- `screen.makeExpand` 返回 `202`（接受但无效果）；`ExtendWindowAbility` 报 `10107102`；DMS 日志 `no virtual screen group listeners`。
- 结论：需要系统签名或 SceneBoard 注册接口，三方应用当前做不到。

## 4 什么条件下重启

满足任一条件再评估，且必须重新做 POC（不要直接恢复旧代码）：

1. 系统开放可用的虚拟屏/扩展屏 API（公开 SDK、三方签名可用），或 SceneBoard 提供注册接口；
2. 系统提供可移动、无焦点的全局指针窗口，PiP 不再需要自绘指针；
3. 产品明确要求「Agent 操作与真实桌面强隔离」，且接受多两个受限权限与采集质量下降。

重启时先改本文与 [impl-11](../impl/impl-11-平台适配治理与不变量.md) 的禁止恢复清单，再按 [impl-06](../impl/impl-06-本机电脑控制.md) 的桥协议扩展；权限回到 [impl-04](../impl/impl-04-权限文件与凭据.md) 重新评审。

## 5 现状锚点

- 代码里没有 `virtual_screen_start` / `virtual_screen_stop`、`VirtualScreenSession`、`FloatViewController`、`FLOAT_VIEW`、`ACCESS_VIRTUAL_SCREEN`。
- CUA 截图/输入/录屏全部走真实屏（`displayId=0`），截图由 ArkTS 写 `computer-control/shots/` 供 runtime 读回。
- 相关测试只剩真屏回归：`packages/zcode-cua/test/ohos-computer-use.test.ts`。

## 相关

- 电脑控制现状：[impl-06](../impl/impl-06-本机电脑控制.md)
- 权限矩阵：[impl-04](../impl/impl-04-权限文件与凭据.md)
- 禁止恢复清单：[impl-11](../impl/impl-11-平台适配治理与不变量.md)
