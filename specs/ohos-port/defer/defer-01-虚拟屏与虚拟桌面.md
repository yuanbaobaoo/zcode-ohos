# defer-01 虚拟屏与虚拟桌面

> 状态：推迟实现（现阶段不做）· 虚拟屏/PiP 与虚拟桌面目前都没有可用实现

本文记录这两类方案的定位、平台依据与重启条件。当前 CUA 以真实屏 `display 0` 工作，事实见 [impl-06](../impl/impl-06-本机电脑控制.md)。

## 1 方案目标

- **隔离**：把目标应用放进虚拟屏/PiP 窗口，Agent 的点击不落到用户真实桌面上，也不会碰到应用之外的窗口。
- **可见**：用户能看见 Agent 在操作哪个窗口，而不是只看到光标在真实桌面上跳。
- **可回放**：虚拟屏有独立 surface，截图/录屏不依赖真实屏的窗口叠放。

## 2 虚拟屏 + PiP：平台事实与结论

方案形态：`:cua` 进程通过 `virtual_screen_start` / `virtual_screen_stop` 桥命令创建虚拟屏，把目标应用 `startAbility(displayId)` 上去，再用 `FLOAT_VIEW` 做 PiP 缩略窗；输入带 `displayId`，截图取虚拟屏。

平台事实（HAD-W32 / HarmonyOS 7 / API 26）：

- 采集必须走 `ImageReceiver` 消费者 surface；`screenshot.capture` 对虚拟屏恒返回 `1400003`。
- 虚拟屏只支持 1280×800，帧约 46KB，画质与帧率都明显低于真实屏。
- PiP 不能当全局指针：`FloatViewController` 没有 move API，只能做状态提示窗。
- 需要 `ACCESS_VIRTUAL_SCREEN` + `FLOAT_VIEW` 两个受限权限；dev Profile 要额外申请 ACL，正式签名审核成本更高。
- 目标应用在虚拟屏上的行为与真实桌面有差异（窗口尺寸、输入法、部分应用拒绝启动）。

**结论**：真屏输入（系统光标）已能满足基本可见性；虚拟屏的隔离收益抵不过采集质量、权限与兼容性成本，现阶段不采用。自定义 Agent 指针 overlay 当前不采用，原因见 [impl-06](../impl/impl-06-本机电脑控制.md) §6。

## 3 虚拟桌面（扩展屏语义）：平台事实

目标：像桌面扩展屏一样，把应用放到一块独立显示区域，支持缩放/拖动，而不是 PiP 小窗。

- 三方 `display.createVirtualScreen` 只能拿到裸 display + surface；套一层 `CustomScbScreen` 后仍然是纯白空屏。
- 系统级 `@ohos.screen.createVirtualScreen` 不在公开 SDK，三方编译失败。
- `screen.makeExpand` 返回 `202`（接受但无效果）；`ExtendWindowAbility` 报 `10107102`；DMS 日志 `no virtual screen group listeners`。
- 结论：需要系统签名或 SceneBoard 注册接口，三方应用当前做不到，现阶段不采用。

## 4 重启条件

满足任一条件再评估，实现前先用当前代码验证对应能力：

1. 系统开放可用的虚拟屏/扩展屏 API（公开 SDK、三方签名可用），或 SceneBoard 提供注册接口；
2. 系统提供可移动、无焦点的全局指针窗口，或明确重新引入 Agent 指针 overlay；
3. 产品明确要求「Agent 操作与真实桌面强隔离」，且接受两个额外受限权限与采集质量下降。

重启时先改本文与 [impl-11](../impl/impl-11-平台适配治理与不变量.md) 的禁止恢复清单，再按 [impl-06](../impl/impl-06-本机电脑控制.md) 的桥协议扩展；权限回到 [impl-04](../impl/impl-04-权限文件与凭据.md) 重新评审。

## 5 当前实现锚点

- 代码里没有 `virtual_screen_start` / `virtual_screen_stop`、`VirtualScreenSession`、`FloatViewController`、`FLOAT_VIEW`、`ACCESS_VIRTUAL_SCREEN`。
- CUA 截图/输入/录屏全部走真实屏（`displayId=0`），截图由 ArkTS 写 `computer-control/shots/` 供 runtime 读回。
- `packages/zcode-cua/test/ohos-computer-use.test.ts` 覆盖真实屏回归。

## 相关

- 电脑控制：[impl-06](../impl/impl-06-本机电脑控制.md)
- 权限矩阵：[impl-04](../impl/impl-04-权限文件与凭据.md)
- 禁止恢复清单：[impl-11](../impl/impl-11-平台适配治理与不变量.md)
