<div align="center">

<img src="public/logo/icons/1024x1024.png" alt="ZCode" width="120" />

# ZCode · HarmonyOS

[![OHOS HAP CI](https://github.com/yuanbaobaoo/zcode-ohos/actions/workflows/ohos-hap.yml/badge.svg)](https://github.com/yuanbaobaoo/zcode-ohos/actions/workflows/ohos-hap.yml)
[![Release](https://img.shields.io/github/v/release/yuanbaobaoo/zcode-ohos?style=flat-square)](https://github.com/yuanbaobaoo/zcode-ohos/releases)
[![Platform](https://img.shields.io/badge/platform-HarmonyOS%20PC%20%7C%20macOS%20%7C%20Linux-blue?style=flat-square)](#环境准备)
[![License](https://img.shields.io/badge/license-Apache--2.0-green?style=flat-square)](LICENSE)

桌面端功能跟随上游 · `apps/zcode-cli` 仅作为内置 Agent 运行时 · 适配不引入运行时补丁

[移植文档](specs/ohos-port/)

</div>

## 更新

| 日期       | 上游版本 | 主要内容                                                                                                                                                  |
| ---------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-11-23 | v4.0.0   | 预装工具链与文档转换、MCP 热重载与远程恢复、崩溃重启与会话活动关闭确认、草稿预热退役、Agent 回复语言                                                      |
| 2026-11-16 | v3.18.2  | 扩展宿主、会话控制、受管 worktree、系统凭据安全存储、语音输入、设计插件                                                                                   |
| 2026-11-05 | v3.17.2  | 子代理权限模式、自定义命令 shell handoff、MCP 失败指引与官方鉴权路由、浏览器本地 HTML 预览、会话远程草稿预热、打包平台依赖裁剪                            |
| 2026-10-30 | v3.17.1  | Electron 44 线、Data Sync 设备配置同步、手机远控输入预测与事件推送、conversation telemetry、会话任务重启、Sites 面板、App 单测退役为 engineering 工程测试 |
| 2026-10-21 | v3.16.2  | Bash 直执行与输出隔离、Side Pane 完整视图、项目存储 0007 迁移、动态工作流并发、远程 / Web 配对修复                                                        |
| 2026-10-16 | v3.16.1  | Project-first 项目模型、R3 Source Server 远程、Relay V2、Office viewer、ToolSearch、存储迁移与架构治理                                                    |
| 2026-10-10 | v3.15.1  | —                                                                                                                                                         |
| 2026-09-23 | v3.14.3  | 开始源码级移植                                                                                                                                            |

## 快速开始

三个平台（macOS / Linux / Windows）流程完全一致：`pnpm install` 之后两条命令覆盖绝大多数场景。
鸿蒙 PC 是部署目标，不是开发机。

```bash
pnpm install                 # 装依赖；只判断三类构建输入是否就绪，不下载、不改文件
pnpm ohos:setup              # 构建前跑一次：备齐 CLT（约 2.1–2.7GB）、运行时（368MB）、原生输入（13MB）
pnpm ohos:check              # 可选：同一套判断，缺任一输入时退出 1（CI / 预检用）
pnpm ohos:run                # 开发：bundle(dev) → sign(dev) → 装机启动（约 30s，独立包名 ZCode-dev）
pnpm ohos:bundle             # 打包：未签名正式包（product=release，production 后端）
pnpm ohos:sign               # 签名：默认签 dev 包；正式包用 --product release --signing release
pnpm ohos:release            # 正式发布（固定 production）：默认 default 组，无材料跳过签名
```

版本只在仓库根 `package.json` 里维护：`version` 是 zcode core（随上游同步），`ohos.patch` 是 OHOS
补丁序号。`pnpm ohos:bundle` 直接从这两个字段拼出 `4.0.0-ohos-patch8` / `ZCode-4.0.0-patch8-…`；
`pnpm ohos:run` 用同一来源加 `-dev`，都不改 package.json。默认后端环境也不在构建脚本里——
`ohos:bundle` 这行脚本自己带 `--env production`，要临时打测试后端就 `pnpm ohos:bundle -- --env test`。
发版 = 改字段 → 提交 → 打 `v<versionName>` tag → push，CI 收到 tag 后执行 `pnpm ohos:release`（默认 `default` 组无材料时出未签名包）。细节见
[specs/ohos-port/impl/impl-01](specs/ohos-port/impl/impl-01-构建与打包.md)「版本来源与后端环境」。

三类构建输入都不入库：`pnpm ohos:setup` 一次备齐 command-line-tools（写到 `packages/desktop/.cache/`，
逐卷校验 sha256，并把根目录写进 `.env`）、Electron 运行时（368MB，校验 sha256）与原生编译输入
（Node 头文件 + sqlite 源，约 13MB）。构建命令**只校验、不下载**——缺了会提示先跑它。
也可以自行下载后把 CLT 根目录写进 `.env` 的 `DEVECO_CLI_CLT_PATH`，不需要跑任何下载命令。

## 交付范围

| 交付面               | 状态        | 说明                                                                                     |
| -------------------- | ----------- | ---------------------------------------------------------------------------------------- |
| HarmonyOS 桌面 HAP   | 支持        | 本仓库构建、发布，在鸿蒙 PC 与模拟器上验收                                               |
| 内置 Agent CLI       | 随 HAP 分发 | `apps/zcode-cli` 构建成 `zcode.cjs`，由桌面 Host / Agent 调用；不安装独立的 `zcode` 命令 |
| 独立 CLI / TUI / SEA | 非目标      | 不移植独立命令行运行时，不发 `zcode` 的 npm / SEA / Harmonybrew 包                       |
| Web / Server         | 非目标      | 源码随上游保留，不作为鸿蒙上的独立部署面                                                 |

开发命令里的 `--agent` 指重建桌面内置的 Agent bundle，不是发布或运行独立 CLI。

## 下载

| 内容                | 链接                                                                                                                                            |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| 最新未签名 HAP      | [ZCode-latest-ohos-arm64-unsigned.hap](https://github.com/yuanbaobaoo/zcode-ohos/releases/latest/download/ZCode-latest-ohos-arm64-unsigned.hap) |
| 历史版本 / 校验文件 | [Releases](https://github.com/yuanbaobaoo/zcode-ohos/releases)（推 `v<versionName>` tag，CI 自动构建发布，附 sha256）                           |

装之前要先自己签名：Profile 必须带上面那 7 个受限权限的 ACL，否则装机报 9568289，见
[自行签名安装](#自行签名安装权限提示)。

## 环境准备

| 依赖                    | 要求                                                                 | 怎么准备                                                                                                                                                          |
| ----------------------- | -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Node.js + pnpm          | Node **24.14.0**、pnpm **10.33.2**（以 [mise.toml](mise.toml) 为准） | 装好后跑 `pnpm install`                                                                                                                                           |
| OHOS command-line-tools | 提供 hvigorw / ohpm / hdc（含 SDK）                                  | **`pnpm ohos:setup` 获取**（下载 2.1–2.7GB、解压后约 7.5GB，缓存到 `packages/desktop/.cache/ohos-clt/`）；也可以自行下载后写进 `.env`；缓存命中时不重复下载，见下 |
| Electron v40 运行时     | 三件 `.so`、启动器与 resfile 资源，**不入库**                        | 由 `pnpm ohos:setup` 获取（368MB 华为官方原包），校验 sha256                                                                                                      |

command-line-tools 的解析顺序（三平台一致，都不需要改脚本）：

1. `DEVECO_CLI_CLT_PATH` —— devecocli 的标准变量，在仓库根 `.env` 里（模板见
   [.env.example](.env.example)，真实环境变量优先）。CI 与已装 DevEco 的机器走这条。
2. PATH 反推 —— 把 `bin/`（或 `sdk/default/openharmony/toolchains`）加进 PATH，脚本从
   hvigorw 或 hdc 反推根目录。
3. 项目缓存 `packages/desktop/.cache/ohos-clt/` —— 自动下载的缓存包。
4. 都没有时下载（源与 CI 相同：GitCode `ohos-tools` Release，逐分卷校验 sha256）——
   **只有 `pnpm ohos:setup` 会下载**；`ohos:run` / `ohos:bundle` 缺工具链会直接报错并指向它。

`pnpm install` 结束时会跑一次 [scripts/ohos-env-setup.ts](scripts/ohos-env-setup.ts) 的 check 模式：
逐个报告三类输入是否就绪（CLT / Electron 运行时 / 原生编译输入），缺了给出下一步命令——不写盘、不下载，
CI 环境直接跳过。同一套判断加 `--check`（`pnpm ohos:check`）时缺任一输入退出 1，可当 CI / 预检门禁。

要落盘或提前下载用 `pnpm ohos:setup`：探测（PATH、项目缓存）→ 必要时下载 → 把路径写进 `.env`；
`.env` 不存在时先从 `.env.example` 生成。已显式 export `DEVECO_CLI_CLT_PATH` 时只报告、不改写 `.env`。

Electron 运行时从 [GitHub Release tools](https://github.com/yuanbaobaoo/zcode-ohos/releases/tag/tools)
的 `electron-ohos-v40.0.1.20260928.2.zip` 取（华为官方原包内容）。要换源设
`ZCODE_OHOS_ELECTRON_URL`，同样可以写进 `.env`。

## 打包与签名 HAP（开箱可构建）

```bash
pnpm ohos:bundle                                        # 未签名正式包 → packages/desktop/dist/
pnpm ohos:bundle -- --product dev                       # 未签名 dev 包（留在 ohos/entry/build/dev/）
pnpm ohos:sign -- --product release --signing release   # 用自备材料签正式包
```

- `ohos:bundle` 只出未签名包：hvigor 用 `-p properties.enableSignTask=false` 关掉签名。产物是
  `packages/desktop/dist/ZCode-<core>-patch<N>-ohos-arm64-unsigned.hap`（`ohos.patch = 0` 时是
  `ZCode-<core>-ohos-arm64-unsigned.hap`），包内 `versionName` 是 `<core>-ohos-patch<N>`；版本段来自
  `package.json` 的 `version` + `ohos.patch`（发版 tag 同样由这两个字段派生）。`build-profile.json5`
  缺失时会自动从模板复制并按 product 补齐条目。
- `ohos:sign` 再跑一次 `assembleHap`，命中增量后只重跑 SignHap（实测约 4s）。签名组与材料见[签名](#签名)；
  dev 组由 devecocli 生成，正式组由使用者自备（权限要求见[自行签名安装](#自行签名安装权限提示)）。
- 产物路径按 product 分：release 是 `entry/build/release/outputs/release/zcode-release-{signed|unsigned}.hap`，
  dev 是 `entry/build/dev/outputs/dev/zcode-dev-{signed|unsigned}.hap`。
- 内部流程：desktop 生产构建（tsup / vite，node20 兼容）→ 组装 resfile（含 io_uring 补丁，纯 Node）
  → 清 hvigor 缓存 → `assembleHap`（关签名）→ 落到 dist。
- 安装：`pnpm ohos:sign` 后 `hdc install -r <signed hap>`；或者推 `v<versionName>` tag 交给 CI 出未签名包发 Release
  （CI 从 `package.json` 读版本）。

## 开发部署到鸿蒙 PC

前置：设备连上（USB 或网络），`hdc list targets` 能看到。

默认是**全量覆盖**：不管设备上装没装、resfile 有没有变，都用这次的 dev 构建重打 HAP，再
`hdc install -r` 覆盖**所有**可见设备，装完自动启动（实测约 30s）。单台失败不影响其余设备，
最后汇总报错。

| 命令                                   | 作用                                                      |
| -------------------------------------- | --------------------------------------------------------- |
| `pnpm ohos:run`                        | 全量 HAP 覆盖所有设备（只改 ArkTS / .ets 时够用）         |
| `pnpm ohos:run -- --build`             | 连 JS 生产构建一起（改了 TS / React 源码，约 60s 全闭环） |
| `pnpm ohos:run -- --build --agent`     | 再把 Agent bundle（`apps/zcode-cli`）一起重建             |
| `pnpm ohos:run -- --device <sn>`       | 只部署到指定设备                                          |
| `pnpm ohos:run -- --signing <name>`    | 用指定签名组（默认 `dev`，dev 证书可换组）                |
| `pnpm ohos:run -- --hqf --device <sn>` | 增量热推，见下                                            |

**增量热推**（可选，约 8s）：`--hqf` 拿 resfile 的 hash 与设备上的基线比对，小改动（≤200 个文件、
≤50MB、没有删除）会生成签名 hqf 补丁，用 `bm quickfix` 装进运行中的应用并自动重启，不用重装整包。
只支持单设备，必须用 `--device` 指定；没有基线、应用已被卸载、有删除、改动超阈值时自动回退全量。

```bash
pnpm ohos:run -- --hqf --device 127.0.0.1:5555   # 改了构建产物（out/）后的快速迭代
```

三条容易忘的：

- `ohos:run` 默认**不重建** JS 产物（`out/`）和 Agent bundle
  （`bundled-agents/linux-arm64/glm/zcode.cjs`）。改了 `packages/*` 的 TS / React 要带 `--build`，
  改了 `apps/zcode-cli` 要带 `--agent`，否则设备上运行的仍是上一次构建；host 与 agent 的协议或配置
  格式一旦错位，agent 会启动即崩（实测报 "Bundled 与 Active ZCode Built-in Release 均不可用"）。
- UI 与业务开发和平台无关，照常 `pnpm dev:desktop`（带 HMR）。只有适配层（main 的 ohos 分支、
  终端中继、环境引导）需要上真机。
- 中文路径别用在鸿蒙工程里：`devecocli create` 与 hvigor 都只接受 ASCII 工程路径。工作区可以带
  中文，工程建在纯 ASCII 目录即可（详见 [specs/ohos-port/impl/impl-04](specs/ohos-port/impl/impl-04-权限文件与凭据.md)）。

## 自行签名安装（权限提示）

Release 里的 HAP 是未签名的，得自己签名才能装。包内申请了 7 个受限权限（`system_basic` / `manual_settings`），
**签名用的 Profile 必须在 `allowed-acls` 里逐条写上**，否则装机直接报 9568289。

| 受限权限                                            | 用途                                 | 备注                                                       |
| --------------------------------------------------- | ------------------------------------ | ---------------------------------------------------------- |
| `ohos.permission.kernel.ALLOW_WRITABLE_CODE_MEMORY` | 允许 V8 JIT / WASM                   | 运行刚需，缺了全程 jitless                                 |
| `ohos.permission.CUSTOM_SANDBOX`                    | 动态沙箱，可 exec 用户目录里的工具链 | 运行刚需，缺了终端 / agent 无法执行用户装好的工具          |
| `ohos.permission.ACCESS_USER_FULL_DISK`             | 全盘文件访问                         | 对应系统设置里的「访问全盘文件」，应用内有引导页与主页提示 |
| `ohos.permission.CONTROL_DEVICE`                    | 电脑控制（输入注入）                 | 缺了电脑控制不可用                                         |
| `ohos.permission.READ_WRITE_USER_FILE`              | 读写真实用户 home                    | 缺了用户 shell 环境注入失效                                |
| `ohos.permission.READ_PASTEBOARD`                   | 读取剪贴板                           |                                                            |
| `ohos.permission.READ_WRITE_DESKTOP_DIRECTORY`      | Desktop 目录读写                     | 未授予时 Desktop 报 EPERM，只有全盘权限不够                |

前两项是应用能跑起来的底线，**不要为了绕过安装限制删掉它们**——删了也照样卡在其余受限权限上。

### 签名

`pnpm ohos:bundle` 只出未签名 HAP；`pnpm ohos:sign` 负责签名（hvigor 的 SignHap）。签名组在
`build-profile.json5` 的 `signingConfigs[]` 里，product 的 `signingConfig` 选组；材料与密码由使用者维护。

| 签名组    | 谁生成                                                                                                                                                                              | 用途                                                                                                                                                              |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `dev`     | devecocli（`devecocli auth login` → `signature generate --product dev`）                                                                                                            | `ohos:run` 的 dev 包（包名 `…zcode.dev`、桌面名 `ZCode-dev`，见 [impl-08](specs/ohos-port/impl/impl-08-开发包与数据根.md)）；材料缺失/过期时 `ohos:sign` 自动生成 |
| `release` | 使用者自备：AGC 申请调试证书与 Profile 时勾上下列受限权限（ACL），再按 [`build-profile.template.json5`](packages/desktop/ohos/build-profile.template.json5) 的注释填 `release` 条目 | `pnpm ohos:release -- --signing release` / 正式包签名                                                                                                             |
| 其它      | 使用者自备                                                                                                                                                                          | `pnpm ohos:sign -- --product <p> --signing <name>`                                                                                                                |

- `storePassword` / `keyPassword` 必须是 DevEco/devecocli 生成的加密串（依赖 storeFile 同级的
  `material/` 目录），不能手写明文。
- Profile 与包名强绑定：dev 用 `….zcode.dev`、正式用 `…zcode`，不一致会停在 SignHap（00303074）。
- `ohos:release` 固定 production、只使用 `release` product（不产出 dev 包）。
- CI 跑 `pnpm ohos:release`，默认签名组 `default`（没有材料时跳过签名、只发未签名包）；
  配好 `signingConfigs.release` 后，把仓库 Variables 的 `OHOS_SIGNING_GROUP` 设为 `release`，CI 即产出签名包。

### 报错对照

| 设备报错                                          | 原因与处理                                                                                                  |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `9568320 no signature file`                       | 直接装了未签名包，先签名                                                                                    |
| `代码签名验证失败，请确保签名时 signCode 为 true` | 用第三方一键工具重签时没写原生库的代码签名。本包带 7 个原生库（含 `libelectron.so`），纯 ArkTS 应用不会踩到 |
| `9568289 ... grant request permissions failed`    | Profile 的 `allowed-acls` 少了包内受限权限，按上表重新生成对应签名组的材料                                  |
| `9568393 verify code signature failed`            | 手工解压重打包把原生库签名弄坏了。**别手工改包**，直接对原始 HAP 签名                                       |

小白调试助手、hotkit 这类一键安装工具目前装不了本包：它们的重签实现不写原生库代码签名，自动
申请的 Profile 也不带 ACL。用上面两种签名方式，或者等一键安装脚本。

## 运行时观测

| 端口 | 是什么                        | 怎么用                                                     |
| ---- | ----------------------------- | ---------------------------------------------------------- |
| 9229 | renderer 的 Chromium DevTools | `hdc fport tcp:9229 tcp:9229`，取 DOM 与 Performance trace |
| 9330 | main 进程的 Node inspector    | `hdc fport tcp:9330 tcp:9330` 后接调试器                   |

```bash
hdc fport tcp:9229 tcp:9229                                  # renderer DevTools
hdc fport tcp:9330 tcp:9330                                  # main 进程 Node inspector
hdc shell "hilog -G 16M" && hdc shell "hilog -x -T Electron" # 应用日志（main + host）
```

## 深入阅读

移植规格按状态分三个目录：`specs/ohos-port/impl/`（已实现，按功能模块）、`specs/ohos-port/plan/`（已规划·待实现）、`specs/ohos-port/defer/`（已规划·推迟实现）。放置与命名规则见 [specs/ohos-port/README.md](specs/ohos-port/README.md)；跨模块总览见 [summary-01 上游能力与鸿蒙新增](specs/ohos-port/summary/summary-01-上游能力与鸿蒙新增.md)。

### 已实现（`impl/`）

| 主题                                                                   | 文档                                                                                 |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| 环境要求、构建 / 热推命令、常见坑                                      | [impl-01 构建与打包](specs/ohos-port/impl/impl-01-构建与打包.md)                     |
| 版本号、更新检查、About/帮助菜单定制                                   | [impl-02 版本发布与更新](specs/ohos-port/impl/impl-02-版本发布与更新.md)             |
| 进程模型、22 个适配点、终端 broker、shell env                          | [impl-03 运行时与终端](specs/ohos-port/impl/impl-03-运行时与终端.md)                 |
| 平台事实：权限 / V8 ABI / 沙箱约束 / 文件授权 / 凭据（改适配层前必读） | [impl-04 权限、文件与凭据](specs/ohos-port/impl/impl-04-权限文件与凭据.md)           |
| 模拟器渲染降级、系统栏主题、真机性能基线                               | [impl-05 显示、主题与性能](specs/ohos-port/impl/impl-05-显示主题与性能.md)           |
| 电脑控制：真屏 CUA、工具面与链路排查                                   | [impl-06 本机电脑控制](specs/ohos-port/impl/impl-06-本机电脑控制.md)                 |
| 设备通道：随包 hdc-direct、devecocli 拦截、内置 skill                  | [impl-07 设备通道与调试](specs/ohos-port/impl/impl-07-设备通道与调试.md)             |
| 开发包身份与独立数据根                                                 | [impl-08 开发包与数据根](specs/ohos-port/impl/impl-08-开发包与数据根.md)             |
| 投送与语音输入                                                         | [impl-09 投送与语音输入](specs/ohos-port/impl/impl-09-投送与语音输入.md)             |
| 治理：单控制通道、15 条不变量、禁止恢复清单                            | [impl-11 平台适配治理与不变量](specs/ohos-port/impl/impl-11-平台适配治理与不变量.md) |

### 待实施（`plan/`）

| 主题                                   | 文档                                                                     |
| -------------------------------------- | ------------------------------------------------------------------------ |
| 交付加固、能力收尾、遗留问题、待验证项 | [plan-01 待实施与路线图](specs/ohos-port/plan/plan-01-待实施与路线图.md) |

### 推迟实现（`defer/`）

| 主题                                     | 文档                                                                                |
| ---------------------------------------- | ----------------------------------------------------------------------------------- |
| 虚拟屏 / 虚拟桌面的不采用理由与重启条件  | [defer-01 虚拟屏与虚拟桌面](specs/ohos-port/defer/defer-01-虚拟屏与虚拟桌面.md)     |
| 预装工具与文档环境：不做的理由、重启条件 | [defer-02 预装工具与文档环境](specs/ohos-port/defer/defer-02-预装工具与文档环境.md) |
