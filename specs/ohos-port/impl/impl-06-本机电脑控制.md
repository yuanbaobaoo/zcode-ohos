# impl-06 本机电脑控制（CUA）

> 状态：已实现（真机验证）· 执行端：随包 ArkTS HAR，跑在独立 `:cua` 进程
> 上游接口：`computer-use` 工具面；本文是该能力在鸿蒙上的**唯一**规格

ZCode 在鸿蒙本机上做 Computer Use：截图、点击/拖拽/滚动、输入、按键、窗口与应用状态、跨应用拉起、帧流录屏，并在屏幕上显示 Agent 指针。

- 执行端是随包的 **ArkTS 服务**（`ohos/cua` HAR），不经 hdcd，也不需要开发者模式。
- 前提只有两个产品权限：**辅助操作**（`CONTROL_DEVICE`）+ **截屏**（`CUSTOM_SCREEN_CAPTURE`）。
- 控制发生在**真实屏**（`displayId = 0`）。

## 1 目标与非目标

|        | 内容                                                                                                                                            |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| 目标   | 复用上游 CUA 的工具面与调用链，只在 runtime 实现层接一个 OHOS 后端；设置页可门控、状态可回流、权限丢了能回收；Agent 操作在屏幕上可见            |
| 非目标 | 不做审批 UI（沿用上游 CUA 授权流程）；不提供 dev 档的 hdcd 控制动作；不实现原生 AVScreenCapture 录屏（要 manual_settings 加指纹，三方代劳不了） |

## 2 架构

```text
Renderer（CUA 插件 / 设置页）
  │  IPC：zcode:ohos-computer-control-status / -request（preload → main）
  ▼
main（desktopOhosComputerControlPermission.ts）
  │  读 status.json、watch 目录；写 permission.request
  ▼
文件桥 <haps>/zcode/files/computer-control/
  │  token.json / status.json / permission.request / start.request / cmd-*.json / ack-*.json
  ▼
:cua 进程（CuaHelperAbility → cua HAR 的 ComputerControlService，1s 轮询）
  │  screenshot.capture、inputEventClient、bundleManager、startAbility、
  │  window.createWindow(TYPE_FLOAT) 指针
  ▼
系统能力
```

Agent 侧的调用链（与上游同构）：`mcp__node_repl__js` → node_repl host → cua-broker（UDS，socket 落 `ZCODE_OHOS_SOCKET_DIR`）→ `packages/zcode-cua/ohos-computer-use.js` → 上面的文件桥。

三条约定：

- **唯一写入方**：ArkTS 写 `token.json` 与 `status.json`，main 只读，并通过目录 watch 把状态推给 renderer。
- **命令协议**：main / Node 侧写 `cmd-<id>.json`（带 token），ArkTS 校验 token、执行、写 `ack-<id>.json`。文件即协议，不用 socket（沙箱对 UDS bind 有限制）。
- **路径单一来源**：`packages/desktop/src/main/ohos/paths.ts` 的 `OHOS_BRIDGE_PATHS`，ArkTS 侧用同样的目录名，契约测试钉着（不变量 3）。

### 2.1 模块与进程

| 位置                                       | 角色                                                                   |
| ------------------------------------------ | ---------------------------------------------------------------------- |
| `packages/desktop/ohos/cua/`（HAR）        | 执行端：文件桥、截图、输入、指针、窗口布局。只依赖系统 Kit 与自身资源  |
| `entry/ets/cuahelper/CuaHelperAbility.ets` | `:cua` 进程宿主，`process: ":cua"`；只做初始化与销毁，窗口创建后最小化 |
| `entry/ets/entryability/EntryAbility.ets`  | 消费 `start.request` 拉起 Helper；不创建 `ComputerControlService`      |
| `entry/ets/pages/CursorOverlay.ets`        | 指针页面壳（`@Entry`），实际图标在 HAR 资源里                          |
| `packages/zcode-cua/ohos-computer-use.js`  | Node 侧工具编排（工具名 → 桥命令 → 结果整形）                          |

CUA HAR 的边界：不 import `EntryAbility`、workspace、项目/会话 UI、Electron renderer；权限、ability、process 声明仍留在 entry 的 `module.json5`。

## 3 权限与门禁

| 权限                    | 类型 / 授予            | 作用                    | 缺失后果                        |
| ----------------------- | ---------------------- | ----------------------- | ------------------------------- |
| `CONTROL_DEVICE`        | manual_settings（ACL） | 输入注入、跨应用拉起    | 注入返回 201 / `not_authorized` |
| `CUSTOM_SCREEN_CAPTURE` | user_grant（normal）   | `@ohos.screenshot` 截图 | 截图 `unavailable`              |
| `SYSTEM_FLOAT_WINDOW`   | system_basic（ACL）    | Agent 指针透明覆盖层    | 指针窗口创建失败（不阻塞控制）  |

`status.json` 回传两项产品权限与聚合结果，聚合口径是 **`controlDevice && screenCapture`**：

```json
{
  "apiAvailable": true,
  "permission": "granted",
  "permissions": { "controlDevice": true, "screenCapture": true },
  "capture": "...",
  "recordings": "...",
  "updatedAt": 0
}
```

- `granted` 由 main 推导、UI 再判一次。缺任一项：设置页开关锁定、已启用的电脑控制被回收，点击弹授权对话框并列出缺项（`listMissingOhosPermissions`）。
- 授权入口按缺什么分流：
  - 缺截屏 → 跳应用信息页（`application_info_entry`）。该页同时有「截屏」「辅助操作」两个开关；PC 上 `requestPermissionsFromUser` 对截屏是一秒拒，`openPermissionOnSetting` 也不会为它弹面板。
  - 只缺辅助操作（manual_settings）→ 用 `openPermissionOnSetting` 打开专用设置页；不可用时回退应用信息页。
  - 分流必须落到真有对应开关的页面。截屏已授权时不要打开辅助操作页——`SelectedResult.GRANTED=1` 不弹任何界面，用户看到的就是「点了没反应」。
  - `requestPermissionOnSetting` 只接受 user_grant，传 manual_settings 必报 `12100014`，不用它（见 [impl-04](impl-04-权限文件与凭据.md)）。
- **启动不弹任何授权框**：应用启动、状态回流、权限变化都不弹，只在用户点「去开启」时才跳设置页。
- **权限丢了要回收**：`useOhosCuaPermissionReconcile` 在 App 挂载时读一次状态；缺一个权限且插件仍启用 → `setEnabled(false)` 加 toast，开关回到关闭。权限恢复不会自动重开。
- **录屏不需要第三个权限**：帧流复用截屏权限，不声明 `CUSTOM_SCREEN_RECORDING`。
- **门禁口径**：只有 `controlDevice && screenCapture` 两个权限。ArkTS 写入的 `permissions`、main 的解析与 UI 的判定是同一口径；`ACCESS_VIRTUAL_SCREEN` / `FLOAT_VIEW` 不声明、不参与门禁。

## 4 真屏控制与会话模型

P1 用「单应用前台」逼近 mac / win 上的 PiP 隔离：

1. `get_app_state(app_ref)` 拉起目标应用，由系统把它前置；ZCode 留在后面，但不最小化（避免异常退出后窗口恢复不了）。
2. `window_layout` 桥命令返回 `window.getAllWindowLayoutInfo(0, {excludeSystemWindows:true})` 的矩形和自身窗口矩形；排除自身后，取面积最大的那个当 `target_window`。真机实证（API 26）：这个 API 三方可用；`getVisibleWindowInfo` 除 `supportsFocus` 外不可用。
3. 截图是**整屏**，坐标也保持全屏坐标，不裁剪不偏移——避免 frame 状态丢失导致点击错位。`target_window` 只作为诊断和视觉参照返回给模型。
4. `stop_computer_control` 清掉会话缓存；下次 `get_app_state` 重新取窗口矩形。
5. 启发式只有「移除自身窗口 + 目标窗口是最大窗口」这一条。判定失败时 `target_window` 缺省，模型按整屏坐标操作（fail-open 到整屏，不误加偏移）。

## 5 截图与录屏

| 能力 | 做法                                                                                                                                                                                                                                                                    | 实测                                                               |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| 截图 | `@ohos.screenshot.capture({ displayId: 0 })` → `PixelMap` → 编码前画 Agent 指针标记（白环 + 中心点）→ 缩到 1280 宽、JPEG quality 60 → 落 `computer-control/shots/` → ack 返回路径；runtime 读文件转 base64，`provider: "arkts-screenshot"`，并回 `cursor:{x,y,clicked}` | 3120×2080 原图缩到 1280 宽后单帧约 100KB；失败如实报 `unavailable` |
| 录屏 | `record_start`（fps 1–5，maxFrames 默认 300）让 ArkTS 定时截图落 `computer-control/recordings/<id>/frame-*.jpg`；`record_stop` 返回 `{ id, frames, bytes, dir }`                                                                                                        | 当前唯一三方可用、又不需要生物识别的录屏实现                       |

- **坐标换算**：模型读的是缩图坐标，`exec` 带 `coordSpace:"image"` 时 ArkTS 按 `display_width / width` 还原到显示坐标；不传则按显示坐标处理。
- **不降级到 native / hdcd**：截图失败就报 `unavailable`，由设置页引导授权。
- 缩图与降质量是为了让 Node 桥/Agent 连续观察时不被原图撑爆（3120×2080 原图单帧数 MB）。

## 6 Agent 指针

真机截图在注入 `move` 后看不到系统光标，所以指针由应用自己画：

- `window.createWindow({ name: "zcode-agent-cursor", windowType: TYPE_FLOAT })`，64×64、透明、无边框、`setWindowFocusable(false)` + `setWindowTouchable(false)`（不抢焦点、不拦输入），内容页 `pages/CursorOverlay`。
- 图标 `agent_cursor.png` 由本机 Mac CUA 的 `ax_native.node` 调 `ghostRenderPng("default",128,128)` 离屏渲染后落库（42pt），不用文字/Lucide 近似图。
- 命中点在 42×42 图标内约 (18,10)：窗口坐标 = 目标坐标 − 热点。首次动作从目标左上方 150/90 px 处滑入，14 步 / 240ms 缓动，避免「直接闪到终点再点击」。
- 点击时 `button_down` 置 `AppStorage.agentCursorPulse`，页面 160ms 放大反馈。
- 每次 move/click 重置 **20s idle 计时器**（对齐上游 activity lease）；超时只隐藏并销毁指针窗口，**不退出 Helper**。
- 指针是纯视觉能力：窗口创建/移动失败（多为 `SYSTEM_FLOAT_WINDOW` ACL 缺失）只丢指针并记一条 warn，输入注入继续；失败标记在 `reset` 时清除，允许下次重试。
- `reset` 隐藏并销毁指针窗口；`dispose()` 只停轮询与权限轮询（不碰窗口），真正回收靠 `shutdown` → `terminateSelf` 让 `:cua` 进程退出，窗口随进程消失。
- ACL 关键：`devecocli signature generate --force --product dev` 生成的 `dev_ohos_*.p7b` 的 `allowed-acls` 必须包含 `SYSTEM_FLOAT_WINDOW`；`app.json5` 的 bundleName 必须与 dev Profile 的 bundle-name 一致，否则 SignHap 报 bundleName mismatch。

真机验证（3120×2080 物理屏）：`move 800 500` 后截图在 (800,500) 见红色箭头；`move 1000 600` 返回 `{"done":true}` 且指针可见。

**否决过的做法**（不要再试）：

- 在 ZCode 主窗口内画指针：只覆盖 ZCode，用户在别的应用上看不到 Agent 点了哪；
- 用普通应用窗口（非 `TYPE_FLOAT`）做覆盖层：会抢焦点、拦截用户输入；
- 用系统悬浮窗（`FloatViewController`）做跟随指针：它没有 move API，只能当状态提示窗；
- 只在截图里画指针而不在屏幕上显示：用户只能在下一次截图里看到，不是实时反馈（当前是「屏幕上可见 + 截图里也标记」两件一起做）。

## 7 工具面与规则（P0）

沿用上游 CUA 的工具与语义：`request_access`、`stop_computer_control`、`list_apps`、`list_windows`、`get_app_state`、`left_click`、`left_click_drag`、`scroll`、`type`、`paste`、`key`、`perform_action`、`set_value`、`select_text`，加上 OHOS 接入的 `record_start` / `record_stop`。

| 规则                     | 做法                                                                                                                                                   | 为什么                                                                                                                                   |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `app_ref` 才是 SDK 字段  | 解析顺序 `app_ref` → `app` / `app_id` / `target_app`；`{name}` 走内置别名（default browser / browser / 浏览器 → `com.huawei.hmos.browser`）            | 只读 `app` 系列会丢失 `app_ref`，`get_app_state` 落在伪桌面                                                                              |
| 拉起用 launcher want     | `{bundleName, action:"ohos.want.action.home", entities:["entity.system.home"]}`，失败再回退显式 `EntryAbility`                                         | 真机实证：浏览器 `com.huawei.hmos.browser` 用显式 `EntryAbility` 报 ability not found，launcher want 能成                                |
| 不枚举应用               | `list_apps` 返回伪桌面加内置候选（浏览器 / Chromium / 设置 / 文件 / 记事本 / 计算器），并明示"非完整列表"                                              | 公开 SDK 没有 bundle 列表 API：`getAllBundleInfo` 不存在，`getVisibleWindowInfo` 要 `VISIBLE_WINDOW_INFO`（201）。宁可给候选，不编造应用 |
| 文本输入默认走剪贴板     | `type` 与 `paste` 都落 `paste` op（pasteboard + KEYCODE_PASTE，Ctrl+V 兜底），ASCII 也一样                                                             | KeyCode 注入会被输入法截获：真机实证地址栏只落下 `wwwbai`、候选 `bai'du'com`。只有显式 `strategy:"event"` 才逐字符发 KeyCode             |
| 键名兼容 mac 写法        | `Control_L` / `Shift_L` / `Alt_L` / `Meta_L` / `Cmd_L` 归一成 `ctrl_left` / `shift_left` / `alt_left` / `meta_left`；`Return` / `Esc` / `Del` 同样归一 | 模型习惯 mac 命名                                                                                                                        |
| 没有 AX 也返回可动作状态 | `get_app_state` 恒返回 visual mode 加截图，附带 `display`、`windows`（窗口矩形）与 `target_window`                                                     | 缺 elements / window 时客户端会把结果拒掉；`getApp()` 不能因此失败                                                                       |
| 状态给真实值             | `bridge_alive` 读 token / status 文件；`screen_recording` 用最近一次截图结果；截图结果补 `width` / `height`                                            | 面板上的状态要能对上现实                                                                                                                 |

**发布时注意**：CUA 的工具面由 `node-repl-host` 插件的 `dist/mcp/server.js` 携带（`@zcode/zcode-cua` 构建时被打进这个 bundle）。只改 `packages/zcode-cua` 不会进 HAP，必须同时重建 `@zcode/node-repl-host`；设备上已有插件缓存时会复用，因此还要同时 bump `apps/zcode-cli/packages/node-repl-host/package.json`、同目录 `.zcode-plugin/plugin.json` 与 `bootstrap/src/app/official-plugin-definitions.ts` 里 `node-repl-host` 的 `version`（当前 `0.7.4`），使 seed marker 版本变化并重新 seed。

## 8 生命周期与清理

```text
Agent 首次调用任一工具
  → Node 侧 ensureBridgeToken 写 start.request
  → EntryAbility watcher 消费 → startAbility(CuaHelperAbility, process=":cua")
  → Helper onCreate 初始化 ComputerControlService → 写 token.json / status.json（bridge ready）
  → 工具执行（cmd/ack 往返）
Agent stop / reset
  → Helper 删 token/status → 100ms 后 terminateSelf → :cua 进程消失、指针窗口随之销毁
主进程异常退出
  → 随 app 一并清理；下次调用重新拉起
```

- Helper 的主窗口创建后立即 `minimize()`，不抢前台。
- 20s 无动作只隐藏指针，不误退出 Helper（退出由 stop/reset 或进程销毁驱动）。
- 不做「常驻 Helper」：`:cua` 进程按需拉起、空闲即退，避免长期占用输入/截屏权限。

## 9 失败模式

| 症状                                 | 原因                                       | 处理                                                               |
| ------------------------------------ | ------------------------------------------ | ------------------------------------------------------------------ |
| 工具返回 `not_authorized`            | 辅助操作或截屏没授予；注入返回 201         | 设置页「去开启」→ 系统设置页                                       |
| `unavailable`（截图）                | 权限被撤销，或截屏 API 失败                | 看 `checkScreenCapturePermission` 日志与权限状态                   |
| 开关锁定、点「去开启」跳到应用信息页 | 缺截屏（正常分流）                         | 在应用信息页同时打开「截屏」与「辅助操作」                         |
| 点击没反应                           | 坐标基于上一轮布局，或目标窗口失焦         | 先 `get_app_state` 重新取布局                                      |
| 拉起无效                             | bundle / ability 不匹配                    | 用 `launch` 校验 bundle，必要时回退 launcher want                  |
| `helper_unavailable`                 | 桥 token 缺失，或 `:cua` 没起来            | 重启应用；确认 `CuaHelperAbility onCreate` / `bridge ready`        |
| 指针不动 / 看不到                    | `SYSTEM_FLOAT_WINDOW` ACL 缺失或窗口被隐藏 | 查 hilog `create cursor window` / ACL 与签名，20s 空闲后本就会隐藏 |
| 录屏 0 帧                            | 截屏失败或权限被撤销                       | 先验证单张截图                                                     |

## 10 安全边界

- 桥目录在应用沙箱内，只有应用自己读写；token 每次启动重新生成，ArkTS 校验通过才执行。
- 设备调试由 agent 走 `hdc-direct` CLI；CUA 仍是唯一能改设备状态的产品通道（[impl-11](impl-11-平台适配治理与不变量.md)）。
- 截图、录屏、指针都不越出应用沙箱；模型只拿到当次的 base64 或路径。

## 11 验收

| 场景                         | 期望                                         | 证据                                                            |
| ---------------------------- | -------------------------------------------- | --------------------------------------------------------------- |
| 两权限齐 → 开电脑控制        | 开关可开、插件启用                           | `bridge ready: api=true permission=granted`                     |
| 缺截屏 → 开电脑控制 → 去开启 | 开关锁定，对话框列出「截屏」，跳到应用信息页 | `permission panel: control=true capture=false` 加应用信息页     |
| 撤销权限 → 重启 ZCode        | 开关自动关闭并 toast                         | `permissions refreshed` 两个字段都有变化                        |
| 截图                         | 1280 宽 JPEG，带指针标记                     | `screenshot ok: 1280x853 <bytes>`、`provider: arkts-screenshot` |
| 录屏                         | N 帧、字节数                                 | `record stopped: frames=5 bytes=…`                              |
| 拉起                         | 目标进程出现                                 | `launch dispatched: <bundle>` 加 `ps`                           |
| 指针                         | 真屏上可见箭头，点击有放大反馈               | `move 800 500` 后物理屏截图在 (800,500) 有箭头                  |
| 独立进程                     | `ps` 见 `…:cua`，stop 后消失                 | `ps: o.zcode.dev:cua`、`CuaHelperAbility onDestroy`             |
| 启动                         | 不弹任何授权框                               | 冷启动日志里没有权限请求                                        |

## 12 自动化链路与排查

Agent 的自动化能力是一条多层链路，任何一层断开都表现为「Agent 说做不了」，但根因完全不同：

```text
模型
 └ mcp__node_repl__js（MCP 工具）
    └ node_repl host 进程（stdio MCP server）
       └ cua-broker（UDS + token，socket 落 ZCODE_OHOS_SOCKET_DIR）
          └ OhosComputerUseRuntime（packages/zcode-cua/ohos-computer-use.js）
             └ 文件桥 → :cua 进程（cua HAR 的 ComputerControlService）
                └ screenshot / inputEventClient / startAbility / TYPE_FLOAT 指针

旁路（调试/部署，不依赖 MCP）：
  agent Bash 的 hdc-direct（随包 CLI，TCP target）
```

CUA 的每一层都经由 `mcp__node_repl__js`；该工具缺席时，技能加载、插件开关、权限授予全部正常也无济于事。

### 12.1 症状速查

| 症状                                                   | 根因                                                                        | 处置                                                                                                   |
| ------------------------------------------------------ | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| MCP 面板全红「MCP 进程启动失败」，`ps` 无 `server.mjs` | bundle 树 ELF 无执行位 → `execve` EACCES                                    | 运行时用 `resolveOhosSpawnableNodeExecPath` 解析可执行 node                                            |
| 会话工具面无 `mcp__node_repl__js`（面板可能绿）        | ① 同上；② MCP 服务器启动晚于本轮工具表生成                                  | ① 由 `resolveOhosSpawnableNodeExecPath` 处理；② 下一轮 `initializeMcp` 会补注册；持续缺失按 §12.2 取证 |
| Agent 在 Bash 里翻 socket、自造 bridge                 | 没拿到 `mcp__node_repl__js`，退化为旁路探索                                 | 拿到 `mcp__node_repl__js` 后即恢复；别按它猜的路径排查                                                 |
| 开关能开，但会话里没有 `agent.computerUse` 工具        | 插件未启用，或 `node_repl` 宿主没注册（Browser Use 与 Computer Use 都关时） | 查插件启用态与 `ps` 里的 `server.mjs`；见本文 §2                                                       |
| 截图 `unavailable`                                     | 权限被撤销 / 截屏 API 失败                                                  | 查 `checkScreenCapturePermission` 日志                                                                 |
| 录屏 0 帧                                              | 截屏失败 / 权限撤销                                                         | 先验证单张截图；帧流复用截屏权限                                                                       |
| CUA 报 "runtime bridge is unavailable"                 | ① runtime 标记被 env 清洗；② broker UDS 落真实 home 被拦                    | 由 `ZCODE_OHOS_CUA_RUNTIME` + `ZCODE_OHOS_SOCKET_DIR` 保证                                             |
| 模型说 "no window bound"，转去 `list_windows`          | `list_apps` 只给内置候选（公开 SDK 无法枚举应用）                           | `list_apps` 标注「非完整列表」；`get_app_state(appRef)` 透明拉起                                       |
| 应用启动后开关仍 ON、权限其实已撤销                    | 插件启用态持久化                                                            | `useOhosCuaPermissionReconcile` 启动回收（见本文 §3）                                                  |
| 工具能执行但屏幕上没有指针                             | 指针窗口依赖 `SYSTEM_FLOAT_WINDOW` ACL；20s 空闲后会隐藏                    | 查 hilog `cursor overlay unavailable`；确认 dev Profile 的 `allowed-acls` 含该权限                     |
| CUA 首次调用超时 / `helper_unavailable`                | `:cua` 没被拉起，或 token 未生成                                            | 看 `start.request` 是否被消费、`CuaHelperAbility onCreate` 与 `bridge ready`                           |

### 12.2 取证工具箱（按可靠性）

| 工具                                                                                | 用途                            | 注意                                                                    |
| ----------------------------------------------------------------------------------- | ------------------------------- | ----------------------------------------------------------------------- |
| `ps -ef \| grep 'server.mjs'`                                                       | 最硬证据：MCP 是否真的 spawn    | 比面板可信；进程活着 = spawn 正常                                       |
| `ps -ef \| grep ':cua'`                                                             | CUA Helper 是否在跑             | 只有调用过 CUA 才会出现；stop 后应消失                                  |
| `~/.zcode/cli/rollout/model-io-<sessionId>.jsonl`（开发态在 `cli/debug/`）          | 唯一能证明「模型发了什么」      | 区分模型能力问题与 harness 丢参                                         |
| MCP 面板                                                                            | 服务器连接状态                  | 面板与故障排查走独立进程；面板绿 ≠ 会话工具面有                         |
| `devecocli log --bundle-name io.github.yuanbaobaoo.zcode.dev --from 2m`             | 应用 hilog（含 main/host 转发） | 需 `DEVECO_CLI_CLT_PATH`；否则报 "DevEco Studio installation not found" |
| `aa start … --ps zcode.selftest perm\|control\|screenshot\|record\|launch:<bundle>` | 免模型自检                      | 先 `aa force-stop`，否则不触发 onCreate                                 |
| 应用内 Bash（让 Agent 执行）                                                        | 读应用命名空间 `~/.zcode/...`   | shell 域读不到应用命名空间；反之亦然                                    |

### 12.3 复现与自检命令

下例用 dev 包名；正式包去掉 `.dev`。

```bash
# MCP 与 CUA 进程是否真的起来
hdc-direct shell "ps -ef | grep -E 'node .*server.mjs' | grep -v grep"
hdc-direct shell "ps -ef | grep ':cua' | grep -v grep"

# 免模型自检（先 force-stop）
hdc-direct shell "aa force-stop io.github.yuanbaobaoo.zcode.dev"
hdc-direct shell "aa start -a EntryAbility -b io.github.yuanbaobaoo.zcode.dev --ps zcode.selftest screenshot"
devecocli log --bundle-name io.github.yuanbaobaoo.zcode.dev --from 1m | grep -E "screenshot ok|record stopped|launch dispatched|bridge ready"
```

### 12.4 排查经验

| 教训                 | 说明                                                                                                                                                         |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 先分类再归因         | 用 model-io 原文区分「模型没发工具 / 工具没注册 / 调用被拒」，别一上来就猜链路                                                                               |
| 日志要分域           | hilog（系统 + main/host console）、应用命名空间里的文件（CLI/agent 结构化日志）、ArkTS 的 `ComputerControl` tag 是三套；拿错工具会得出「没有日志」的错误结论 |
| 面板状态不是会话事实 | MCP 面板进程和会话 pool 不是一回事                                                                                                                           |
| 模型额度会打断验证   | 额度用尽时改走进程表、面板、自检命令这些不依赖模型的证据                                                                                                     |

## 13 相关

- 权限与 API 语义：[impl-04](./impl-04-权限文件与凭据.md)
- 设备通道与 `hdc-direct`：[impl-07](./impl-07-设备通道与调试.md)
- 平台适配治理与不变量：[impl-11](./impl-11-平台适配治理与不变量.md)
- 待实施与收尾：[plan-01](../plan/plan-01-待实施与路线图.md)
