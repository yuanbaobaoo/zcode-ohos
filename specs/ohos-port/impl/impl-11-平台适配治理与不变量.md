# impl-11 平台适配治理与不变量

> 状态：治理规则（长期有效）· 改适配层前先对照本文；本文是**禁止恢复清单与不变量**的唯一出处（推迟项见 `defer/`）

平台适配最容易腐化的不是代码，而是**边界**：同一能力出现两条通道、平台身份靠猜、桥路径各自拼、不采用的方案又被"顺手"加回来。本文固定这些边界。

## 1 背景：三个问题

| 问题               | 说明                                                                                                                                                             |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 两条控制通道并存   | 原型期 `ohos_hdc` 有 `ui_input` / `dump_layout` / `screenshot`（dev 档，依赖开发者模式），产品化的 CUA 又走 ArkTS 桥。同一个能力两套语义、两套审批、两套失败模式 |
| 平台身份是隐式全局 | `process.platform === "ohos"` 只在 Electron 拉起的进程里成立；MCP 子进程跑在用户环境的 Linux node 里，平台判定失效，CUA 就退化成占位实现                         |
| 适配面没有边界     | 文件桥路径、状态所有者、请求协议散在多个文件里，改一处漏一处                                                                                                     |

## 2 决策

| 决策                                | 内容                                                                                                                                                                                                                                                      |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **D1 单控制通道（含开发自测豁免）** | 产品级桌面控制只保留 CUA → ArkTS 桥；设备调试只经 `hdc-direct` CLI + skill，不提供工具面。豁免：调试 workspace 自建应用时允许经 `shell` 用 `uitest`/`snapshot_display`（边界见 [impl-07](impl-07-设备通道与调试.md)；CUA 跨应用注入失效期间的开发环保障） |
| **D2 平台身份显式化**               | `ZCODE_OHOS_RUNTIME=1` 为权威信号（host 引导注入、env 继承）；`isOhosRuntime()` 只做加法，缺省判定不变                                                                                                                                                    |
| **D3 一个事实源**                   | 路径、状态、请求协议各有唯一所有者；main 只读/写请求，ArkTS 只写状态；路径常量由契约测试钉住                                                                                                                                                              |

## 3 目标架构

```text
控制（唯一通道）
  Renderer / Agent ──IPC / 文件桥──▶ :cua 进程（cua HAR）──▶ 系统能力
  设备调试（旁路，不控制）
  agent Bash（hdc-direct）/ devecocli（device 子命令经兼容 CLT）──TCP target──▶ hdcd
```

- **控制**：CUA runtime（`packages/zcode-cua/ohos-computer-use.js`）编排，`:cua` 进程里的 ArkTS 执行；审批沿用上游 CUA 流程（[impl-06](impl-06-本机电脑控制.md)）。
- **调试**：agent 经 Bash 的 `hdc-direct`/`bm`/`aa` 只做 list/shell/file/install/设备信息，不提供 UI 控制；提示词由内置 skill `ohos-dev` 承担（[impl-07](impl-07-设备通道与调试.md)）。

## 4 不变量

| #   | 不变量                                                                                                                                                                                                                                   | 钉住方式                                                                             |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| 1   | 控制动作只在 ArkTS 桥实现；设备调试只经 hdc CLI，不提供 UI 控制                                                                                                                                                                          | skill 文档 + code review                                                             |
| 2   | 平台身份以 env 信号为准，缺省行为沿用平台名判定                                                                                                                                                                                          | `ohosRuntimeIdentity.test.ts`                                                        |
| 3   | 桥路径唯一来源 `ohos/paths.ts`；ArkTS 与 Node 常量一致                                                                                                                                                                                   | `ohosBridgePathsContract.test.ts`                                                    |
| 4   | `status.json` 只由 ArkTS 写；main 只读并推送                                                                                                                                                                                             | `desktopOhosComputerControlPermission.test.ts`                                       |
| 5   | 权限门禁 = `controlDevice && screenCapture` 两个权限；缺一不放行                                                                                                                                                                         | `computerUseAvailability.test.ts` + 设置页 gate 测试                                 |
| 6   | 启动不弹任何授权框；只有用户点「去开启」才跳设置页                                                                                                                                                                                       | 冷启动真机日志                                                                       |
| 7   | 权限丢失且插件仍启用 → 自动关闭并提示                                                                                                                                                                                                    | `ohosCuaPermissionReconcile.test.ts`                                                 |
| 8   | 截图唯一路径 `@ohos.screenshot`；失败如实 `unavailable`                                                                                                                                                                                  | CUA 测试 + 真机日志                                                                  |
| 9   | manual_settings 权限只用 `openPermissionOnSetting`，不用 `requestPermissionOnSetting`                                                                                                                                                    | [impl-04](impl-04-权限文件与凭据.md) 的 API 契约                                     |
| 10  | 文件桥原语（原子写、坏文件 fail-closed）集中在 `fileBridge.ts`                                                                                                                                                                           | `ohosFileBridge.test.ts`                                                             |
| 11  | 包名只有两类来源：正式名在 `AppScope/app.template.json5` 与 `entry/.../resources/base/profile/shortcuts_config.json`；dev 名由脚本派生并写入本机 `build-profile.json5`（模板里的 dev 字面量与 `resources_dev` 的快捷方式必须等于派生值） | `ohos-version.test.mjs` 钉正式名一致；`ensureDevProduct` 校验 dev 名，不一致直接报错 |
| 12  | node_repl 的三个 broker socket（`znr` bootstrap / `znrc` CUA / `znrb` 浏览器代理）都落 host 下发的 `ZCODE_OHOS_SOCKET_DIR`，不跟随 `tmpdir()`                                                                                            | `browser-broker-ohos-socket.test.ts`、`cua-broker-ohos-socket.test.ts`               |
| 13  | OHOS 截图不得走 CDP `Page.captureScreenshot`（端口 SIGTRAP）；viewport/clip 走 `capturePage`，fullPage 滚动分段 `capturePage` 后 main 行拼接，其它平台保持 CDP                                                                           | `browserScreenshotCapture`/`browserGuestManager` 平台分支 + 真机验收                 |
| 14  | 终端 shell 只由 terminal broker 持有；Main 不创建 zsh，Host 不 forkpty                                                                                                                                                                   | `desktopMainChildProcessGuard.test.ts` + `ohosTerminalPtyRelayGuard.test.ts`         |
| 15  | CUA 执行端只在 `:cua` 进程；主进程不实例化 `ComputerControlService`                                                                                                                                                                      | code review + `ps` 验收（[impl-06](impl-06-本机电脑控制.md)）                        |

## 5 自动检查

| 检查                                   | 作用                                                                                      |
| -------------------------------------- | ----------------------------------------------------------------------------------------- |
| `pnpm architecture:check -- --changed` | OHOS 适配文件必须在 policy 例外清单里，新文件要登记                                       |
| `ohosPlatformReadGuard.test.ts`        | main 在 OHOS 上不能读白名单以外的路径                                                     |
| `desktopMainChildProcessGuard.test.ts` | main 的同步 spawn 必须登记；异步只允许登录 shell 采集与终端 broker 两条路径               |
| `browser-broker-ohos-socket.test.ts`   | 浏览器代理 socket 在 OHOS 身份下落 `ZCODE_OHOS_SOCKET_DIR`，非 OHOS 仍走 tmpdir           |
| `ohosTerminalPtyRelayGuard.test.ts`    | 终端中继只走登记过的路径                                                                  |
| 测试文件登记                           | 必须进 `scripts/engineering-test-files.json`，否则被 `retired-app-unit-evidence` 判成退役 |
| 文档里的测试引用                       | 要和清单一致，`test:architecture` 会扫                                                    |

## 6 不存在与禁止恢复的组件

以下组件/方案在当前实现中不存在，不要"顺手"加回来；要恢复先改本文并说明新证据。

| 项                                                            | 原因                                                                                                       |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `ohos_hdc` 的 `ui_input`/`dump_layout`/`screenshot`           | dev 档控制动作不回工具面；开发自测走 `hdc shell` 内 `uitest`（D1 豁免），产品控制仍归 CUA                  |
| native `desktopCapturer` / hdcd 取屏回退 / main shots 子通道  | 被 `@ohos.screenshot` 取代；厂商端口不可用                                                                 |
| `CUSTOM_SCREEN_RECORDING` 声明与校验                          | 录屏走截屏帧流；该权限不需要                                                                               |
| `requestPermissionOnSetting` 请求 manual_settings             | 恒 `12100014`，API 用错                                                                                    |
| main 侧 shots 子通道（`pollJsonRequests` 与 main 版截图落盘） | main 不提供 shots 通道；截图由 ArkTS 写 `computer-control/shots/`，runtime 读回 base64                     |
| `ohos_hdc` 工具与迷你 CLT shim                                | 设备调试走随包 `hdc-direct` CLI + 内置 skill（[impl-07](impl-07-设备通道与调试.md)）；工具面与 shim 不提供 |
| `SYSTEM_FLOAT_WINDOW` 之外的第二套指针方案                    | 指针只有 `TYPE_FLOAT` 窗口一种实现（[impl-06](impl-06-本机电脑控制.md) §6）                                |
| HNP（`electron.hnp`）                                         | 装机报 9568407；`module.json5` 里 `hnpPackages` 保持注释状态，恢复需先解决打包                             |
| node-pty 与 Main 托管 zsh                                     | 用户明确否决；forkpty 不可用（[impl-03](impl-03-运行时与终端.md) §9/§10）                                  |
| 官方 hdc server 作为产品通道                                  | 沙箱内起不来，且 `list targets` 恒空（[impl-07](impl-07-设备通道与调试.md)）                               |
| electron-updater 自更新                                       | HAP 无自我替换通道（[impl-02](impl-02-版本发布与更新.md)）                                                 |

虚拟屏与虚拟桌面不在此列：它们是**推迟**而非永久否决，恢复条件见 [defer-01](../defer/defer-01-虚拟屏与虚拟桌面.md)。

## 7 不采用的方案与依据

不采用某方案时，最有价值的产出是**证据**。这里只保留当前有效的结论；虚拟屏/虚拟桌面属于「推迟实现」（[defer-01](../defer/defer-01-虚拟屏与虚拟桌面.md)），预装工具见 [defer-02](../defer/defer-02-预装工具与文档环境.md)。

| 方案                                             | 结论   | 依据                                                                                                       |
| ------------------------------------------------ | ------ | ---------------------------------------------------------------------------------------------------------- |
| hdc server 替代 hdc-direct                       | 不切换 | 沙箱内 server 能起但 `list targets` 恒空；hdc-direct 直连 hdcd 已验证可用，切换无收益                      |
| 指针画在 ZCode 主窗口内 / 用普通应用窗口做覆盖层 | 否决   | 前者只覆盖 ZCode、无法提示其它应用上的点击；后者会抢焦点/拦截输入（[impl-06](impl-06-本机电脑控制.md) §6） |

## 8 验收

| #   | 判定                                                                                                                                                                                              |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | 仓库里没有 `ohos_hdc` 工具；`hdc-direct` 只以随包 CLI 资产和桥目录启动器存在，设备命令由它承担，不存在任何 UI 控制工具调用                                                                        |
| 2   | `isOhosRuntime()` 在 Linux node 子进程里仍返回 true（靠 env 信号）                                                                                                                                |
| 3   | 桥路径契约测试通过，ArkTS 与 main 的目录名完全一致                                                                                                                                                |
| 4   | 两权限齐 → 开关可开；缺一个 → 锁定并在对话框列出缺项                                                                                                                                              |
| 5   | 冷启动零授权弹窗；撤销权限后启动自动关插件                                                                                                                                                        |
| 6   | `pnpm architecture:check -- --changed` 与相关单测全绿                                                                                                                                             |
| 7   | 改正式包名只动 `app.template.json5` 与 `shortcuts_config.json`；dev 名由脚本派生，模板与 `resources_dev` 的值必须与派生值一致，不一致构建直接报错（`ohos-version.test.mjs` + `ensureDevProduct`） |
