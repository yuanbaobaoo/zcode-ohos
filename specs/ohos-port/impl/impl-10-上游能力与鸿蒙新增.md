# impl-10 上游能力与鸿蒙新增

> 状态：清单 · 上游能力在鸿蒙上的可用性（A/B/C）与为鸿蒙新增的能力，两者互为对照

两份清单回答同一个问题的两面：上游原有的能力在鸿蒙上还剩多少（A/B/C），以及为了补洞新增了什么。

## 上游能力可用性清单

同步上游之后，很多代码"在"，但在鸿蒙上要么跑不起来，要么跑法变了。这份清单把三种情况分开记：直接用不了的、有入口但点不动的、能用但和上游不同的。排查问题时先来这里对照；上游下次同步时，也别把已经改过的地方当成原样代码。

清单按 A / B / C 分。C 再拆两半：C1 是用户能感觉到的限制，C2 是内部实现换了做法（动这些地方前先看 C2）。
标 ▲ 的是 v4.0.0 同步才出现的项。上游没有、为鸿蒙新加的能力见本文下一节 [鸿蒙新增能力](#鸿蒙新增能力)。

维护：上游同步后逐项核对一遍，A/B 有变化就改这里；只要是换了机制的实现都进 C2，并把"上游怎么做、我们怎么做、代价是什么"写清楚，免得下次同步照着上游把它改回去。

### A · 用不了

| 功能                            | 现状                                                       | 原因                                                                    |
| ------------------------------- | ---------------------------------------------------------- | ----------------------------------------------------------------------- |
| 自更新（下载、安装、重启）      | 整条链路关掉，只保留"查 GitHub Release → 浏览器打开发布页" | HAP 靠签名分发，没有 AppImage/deb 那种能自我替换的安装通道（impl-02）   |
| Windows 安装器、NSIS、入口 shim | 不出 NSIS 包，入口 shim 的路径一直是空的                   | 不是 Windows 目标（impl-03）                                            |
| Linux 系统包更新的 sudo 探测 ▲  | 判定恒为 false，永远走不到                                 | 平台报 linux 但不在 deb 通道上；而且 main 进程不能 fork+exec（impl-02） |
| 独立 CLI、TUI、SEA、npm 分发    | 都不做                                                     | 非交付面；`apps/zcode-cli` 在鸿蒙只作 HAP 内置的 agent 运行时           |
| Web、Server 独立部署            | 不打包也不发布                                             | 非交付面                                                                |
| iOS 模拟器插件                  | 插件装了，一跑预检就失败                                   | 预检要求 darwin 和 Xcode                                                |
| HNP（`electron.hnp`）           | `hnpPackages` 注释停用                                     | 随 HAP 安装 native package 报 9568407（见 impl-11「禁止恢复」）         |

### B · 有入口，但用不了

| 功能                               | 现状                                                                                 | 原因                                                                    |
| ---------------------------------- | ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------- |
| 预装工具链 ▲                       | 帮助菜单入口保留但置灰，点了没反应；后台进程照常起，五个工具都"没有可用目标"，装不了 | 清单只有 darwin/arm64 的五个资源，没有 linux-arm64/OHOS 目标（impl-03） |
| 文档转换（Office / PDF）           | 技能还在，真正执行时找不到托管 python 和 LibreOffice，报"预装未就绪"后停下           | 依赖上一条；系统里也没装这两样                                          |
| Chrome 数据导入                    | 设置里能点，但必然失败，报 `chrome_import_not_supported`                             | 探测只认 mac/win/linux 的 Chrome 安装路径                               |
| 桌面更新偏好（自动下载、预览通道） | 设置页这两项直接隐藏                                                                 | 没有自更新，留着也没用（impl-02）                                       |
| Docker 远程连接                    | 入口还在，选中就提示"鸿蒙设备不支持 Docker 连接"                                     | 设备上没有 docker CLI（impl-03）                                        |

> 2026-11-24 决策：预装工具链/文档转换**当前不适配、不排期**，B 档保持现状。调研摘要、与上游距离和未来重启条件见 [defer-02 预装工具与文档环境](../defer/defer-02-预装工具与文档环境.md)；不要按旧方案实施。

### C · 能用，但和上游不一样

#### C1 部分场景受限

| 功能                   | 还能用                                         | 受限                                                                                            |
| ---------------------- | ---------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| 终端                   | 系统 zsh，日常命令、登录环境、别名和历史都正常 | 没有 PTY：vim / top / less 这类全屏程序用不了，Ctrl-C 也中断不了，程序拿不到窗口尺寸（impl-03） |
| 会话活动时的关闭确认 ▲ | 关最后一个窗口会先弹确认                       | 走应用级 `before-quit` 的那条兜底在鸿蒙不执行，系统会直接终结进程（impl-03）                    |
| 裸 ssh / scp           | 能连                                           | 系统 ssh 的配置读不到，要靠引导期生成的 `-F` wrapper 把 PATH 垫在前面（impl-03）                |
| 窗口原生控件与标题栏   | 自绘控件，系统栏跟随深浅                       | 没有 macOS/Windows 那套原生 chrome，主题只有三态（impl-05）                                     |
| 原生"打开方式"列表     | 能用 `filemanager` 这个伪编辑器打开            | 系统应用列表探测是空的，第三方编辑器不会出现在列表里（impl-03）                                 |
| 语音输入权限引导       | 点麦克风会弹系统授权，拒绝后可重试             | 拒绝后没有「去设置」按钮（UA 走 linux 分支），要自己去系统设置开（impl-09）                     |

#### C2 实现换了机制

| 功能            | 上游怎么做                                                    | 鸿蒙怎么做                                                                                                    | 代价                                                                                                                   |
| --------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| 托盘/关闭驻留   | Linux 用 StatusNotifier/DBus；Windows 用 Tray                 | main 在 OHOS 创建 Tray（PNG 图标）并放行 `canHideToTray`；ArkTS 不再 addToStatusBar（扩展声明保留但无调用点） | 状态栏菜单由系统渲染；系统会追加一个"退出"，模板不再自带 quit（impl-03 §22）                                           |
| 系统钥匙链      | `@napi-rs/keyring`                                            | 自建 Asset Store 绑定，组件缺失时回退到同目录 0600 私钥文件                                                   | 回退时凭据标 `enc:v2:env:`（impl-04）                                                                                  |
| 数据库          | Node 内置 `node:sqlite`                                       | 自研 NAPI 绑定，外面加一层兼容层                                                                              | 超过 2^53 的整数会返回 BigInt；写语句的参数要内联进 SQL（impl-03）                                                     |
| agent 进程      | 独立子进程加 stdio 管道                                       | host 进程内的 Worker，用伪管道桥接                                                                            | agent 侧不能 `console.log`；worker 的 `exit` 有时不触发（impl-03）                                                     |
| 用户 shell 环境 | 直接继承登录 shell                                            | main 先采一份 `zsh -ilc env` 快照，host 启动时合并                                                            | 只有快照这一个来源；首窗最多等 4s（impl-03）                                                                           |
| 终端            | 各平台直接用 PTY                                              | main 起 broker（用户 CLT Node），broker 持有 `/usr/bin/zsh -il`；Host 经 MessagePort 走 `ohos-pty`            | 依赖用户 CLT Node（不可用就明确报错）；无 PTY；模拟器无终端（impl-03 §9）                                              |
| 脚本 shebang    | 系统自带 `/usr/bin/env`                                       | `LD_PRELOAD` exec shim 在执行时改写 shebang                                                                   | 只在 agent 视图生效（impl-03）                                                                                         |
| 临时目录        | `/tmp`                                                        | `~/.zcode/tmp`                                                                                                | 只对 host 和终端生效，main 还是原来的值（impl-03）                                                                     |
| unix socket     | 工作区里的路径                                                | el2 下的 socket 目录（`ZCODE_OHOS_SOCKET_DIR`）                                                               | 两套目录并存，别混用（impl-03）                                                                                        |
| io_uring        | libuv 默认打开                                                | 构建期给 `libelectron.so` 打二进制补丁关掉                                                                    | 换 Electron 端口要重新锚定（impl-03）                                                                                  |
| JIT 内存        | 沙箱允许 RWX                                                  | 靠 sqlite 原生绑定初始化时的 `prctl(jit)` 解锁                                                                | 解锁动作寄生在原生绑定里（impl-03）                                                                                    |
| 电脑控制        | macOS Helper 进程加 broker socket                             | ArkTS HAR 跑在独立 `:cua` 进程（按需拉起），文件桥通信；真屏截图/注入 + `TYPE_FLOAT` 指针                     | 指针是独立 `TYPE_FLOAT` 窗口（需 `SYSTEM_FLOAT_WINDOW` ACL），不是系统光标；权限按"辅助操作 + 截屏"两项聚合（impl-06） |
| 设备通道        | 官方 `hdc` server                                             | 随包的 `hdc-direct` CLI 直连 hdcd                                                                             | 自成仓库，单独发版（impl-07）                                                                                          |
| 更新检查        | electron-updater 下完自己装                                   | 查 GitHub Release（API → atom → 镜像三级降级），再开浏览器下载                                                | 不能自动装；请求必须直连（impl-02）                                                                                    |
| 目录与全盘授权  | macOS 的 TCC 授权框                                           | ArkTS 轮询 `checkAccessToken` 写桥文件，再推回 renderer                                                       | 先落沙箱保证能启动、授权后迁回；按需引导（impl-04）                                                                    |
| 系统栏主题      | `nativeTheme`                                                 | ArkTS `setColorMode` 三态，加窗口主题桥文件                                                                   | 只能深浅跟随，不随内容自适应（impl-05）                                                                                |
| 打开目录        | `shell.openPath`                                              | 改成 `shell.showItemInFolder` 定位                                                                            | 目录从"打开"变成"定位"（impl-03）                                                                                      |
| 麦克风权限      | `systemPreferences` 申请                                      | ArkWeb 在 `getUserMedia` 时经 PermissionManagerAdapter 申请                                                   | 授权时机从点按钮前挪到采集时；拒绝后没有"去设置"引导（impl-09）                                                        |
| 进程标题        | `process.title` / `app.setName`                               | 走共享的 `assignProcessTitle` guard，鸿蒙下不调 `setName`                                                     | 进程名不按上游逻辑设置                                                                                                 |
| 资源路径判定    | `app.isPackaged`                                              | 加一个 `isOhosRuntime()` 的兜底                                                                               | 鸿蒙的开发态也走打包路径                                                                                               |
| 版本号来源      | `app.getVersion()`                                            | 读构建产物 `build-meta.json` 里的 `ohosReleaseVersion`                                                        | 版本的事实源变成构建元数据（impl-02）                                                                                  |
| 退出清理        | `before-quit` / `will-quit`                                   | ArkTS `EntryAbility.onDestroy`                                                                                | 挂在 main 里的退出清理在鸿蒙不会跑（impl-03）                                                                          |
| 剪贴板图片      | Electron 44 的 `ClipboardItem`                                | 回退到 `clipboard.writeImage`；鸿蒙走 UDMF pixelmap                                                           | 已验证可用：`writeImage` 后 `availableFormats()=["image/png"]`、`readImage()` 可读回                                   |
| 浏览器控制桥    | node_repl 的浏览器代理 socket 用 `tmpdir()`（`~/.zcode/tmp`） | 与 `znr`/`znrc` 同规则落 `ZCODE_OHOS_SOCKET_DIR`（el2 tmp）                                                   | 真实 home 上 AF_UNIX bind 被拦；必须由 host 下发该目录                                                                 |
| 浏览器截图      | CDP `Page.captureScreenshot`                                  | main 直接 `webContents.capturePage()`：viewport/clip 直读；fullPage 滚动分段 capturePage + main 行拼接        | CDP 截图在端口上 SIGTRAP；CDP metrics override 不改变 guest surface（真机实测仍只返回视口），已改滚动分段 + 行拼接     |
| 官方插件缓存    | 按 `version` 目录 seed，内容变化靠版本号换目录                | 同步 bump `node-repl-host` 的 package/plugin/catalog 版本                                                     | 只改代码不 bump 版本时，旧缓存会被判定可用，修复不会下发（真机实证）                                                   |
| 模拟器渲染      | 直接用 GPU 加速                                               | 按设备判据切软件合成/ANGLE + SwiftShader，三态可配                                                            | 模拟器上是软件渲染，有性能代价（impl-05）                                                                              |

### 已解决的问题

| 事项                     | 结论                                                                                                                                                                     | 备注                                                                 |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------- |
| 会话索引偶发 BigInt 报错 | 已修：C 绑定改为语句级 `readBigInts`，加载期自检强制逐语句隔离；真机验证开启一条语句后同连接其它语句仍是 number                                                          | 保持默认超范围行为与 node:sqlite 对齐（后续可选 `ERR_OUT_OF_RANGE`） |
| 剪贴板图片               | 已验证：Electron 主进程 `clipboard.writeImage` 在鸿蒙可用（格式 `image/png`，可读回 1024×1024）                                                                          | —                                                                    |
| Browser Use 内嵌浏览器   | 已用 GLM-5.3-Flash 真机验证：载页、读正文、输入、点击、viewport/clip/fullPage 截图都可用。修复：`znrb` socket 落 el2；截图走 `capturePage`（fullPage 滚动分段 + 行拼接） | 端口升级后复验 CDP 截图；fullPage 有设备像素上限，超限明确报错       |
| Chrome 导入入口          | 已按决定实现：入口保留、按钮禁用、鸿蒙文案；main 直接返回 `chrome_import_not_supported`，不再探测 Chrome                                                                 | 已补单测；真机设置页可复验按钮置灰                                   |

### 真机验证记录（2026-11-23，HAD-W32 / HarmonyOS 7 / API 26）

| 项                  | 结果                                                                            |
| ------------------- | ------------------------------------------------------------------------------- |
| 预装工具进程        | 正常 fork 并初始化，五个工具都在，只是没有可用目标                              |
| 原生对话框          | 正常，ArkUI 对话框，Cancel / Clear All 两个键                                   |
| 崩溃重启（v4 新增） | 可用：`app.relaunch()` 加 `app.exit(0)` 之后主进程 PID 连续更换，应用自己起来了 |
| 侧栏会话列表        | 正常渲染，项目 test 下四条会话都在                                              |
| 语音输入按钮        | 没有被平台判定禁用（`supportsMicrophoneCapture` 为 true）                       |

### 真机验证记录（2026-11-24，同一台 / dev 包）

| 项                | 结果                                                                                                                                                                                               |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 托盘              | 端口支持：`new Tray(nativeImage)` 后状态栏出现图标，`click` 事件触发；`destroy()` 后图标消失                                                                                                       |
| 剪贴板图片        | `clipboard.writeImage` → `availableFormats()` 为 `image/png`，`readImage()` 可读回 1024×1024                                                                                                       |
| Browser Use       | GLM-5.3-Flash 完成：打开 example.com、读标题/正文、输入 zcode、点击 Run（#out 变 HELLO zcode）、截图 1280×720                                                                                      |
| CDP 截图          | `Page.captureScreenshot` 在 page/webview、`fromSurface` true/false 下均原生中断（SIGTRAP），不再使用                                                                                               |
| 浏览器控制 socket | 修复后 `znrb-*.sock` 落在 `/data/storage/el2/base/files/tmp`，内核可连；修复前落在 `~/.zcode/tmp`（bind 失败）                                                                                     |
| 托盘交互          | 关闭窗口后 `isVisible=false` 且进程存活；点击状态栏图标恢复（日志 `reused existing window (tray-show-current-window)`）；长按图标弹出完整菜单（打开 ZCode/新建任务/打开工作区/关于/导出日志/退出） |
| 托盘退出          | 系统会在 app 菜单末尾追加"退出"；OHOS 不再提供自己的 quit，菜单只剩一个"退出"，点击走 `app-quit`/`disposeHostProcess`（真机验证）                                                                  |
| fullPage 截图     | 1265×2511 PNG，顶部/底部标记都在；滚动分段 + 行拼接，设备像素上限内；滚动条已隐藏                                                                                                                  |
| BigInt（真机）    | 对绑定直接开一条语句 `setReadBigInts(true)` 后，同连接其它语句仍返回 `number`，自身返回 `bigint`                                                                                                   |
| Chrome 导入       | main 短路单测通过（24/24）；设置页按钮 `disabled` + 鸿蒙文案，入口保留                                                                                                                             |

### 自动检查

| 检查项                                                                              | 作用                                                       |
| ----------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `desktopMainChildProcessGuard.test.ts`                                              | main 里的 `child_process` 调用点要登记，并写明平台短路理由 |
| `ohosPlatformReadGuard.test.ts`                                                     | main 不能读白名单以外的路径                                |
| `ohosBridgePathsContract.test.ts`                                                   | ArkTS 与 Node 两边的桥路径常量保持一致                     |
| `ohosRuntimeIdentity.test.ts`                                                       | 平台身份判据                                               |
| `nodeSqliteCompat.test.ts`                                                          | sqlite 兼容层的语义                                        |
| `ohosFileBridge.test.ts`                                                            | 文件桥原语（原子写、坏文件 fail-closed）                   |
| `ohosTerminalPtyRelayGuard.test.ts`                                                 | 终端中继只走登记过的路径                                   |
| `desktopOhosFullDiskAccess.test.ts`、`desktopOhosComputerControlPermission.test.ts` | 权限校验与状态回流                                         |
| `check-document-libreoffice.mjs`、`check-document-python.mjs`                       | 文档工具的调用契约（v4 新增）                              |

## 鸿蒙新增能力

和 [上游能力可用性清单](#上游能力可用性清单) 的分工很简单：

- 把适配层整个删掉，上游功能会缺一块 → 记在 21（受限、或换了做法）。
- 删掉之后上游照旧、只是鸿蒙这边少了点什么 → 记在这里。

纯粹换实现、但没多出新能力的（比如终端从 PTY 改 broker），不在本文，见上一节「上游能力可用性清单」的 C2。

### 用户能用到

| 能力                     | 是什么                                                               | 为什么需要                                                                 | 出处    |
| ------------------------ | -------------------------------------------------------------------- | -------------------------------------------------------------------------- | ------- |
| 碰一碰投送               | 手机碰一碰或分享文件到电脑，直接变成输入框附件                       | 上游没有这个入口；鸿蒙的分享通道落在应用沙箱外，得自己建收件箱把文件搬进来 | impl-09 |
| 全盘文件权限引导         | 引导页说明、一键跳系统设置、桥文件把授权状态回传                     | 鸿蒙按权限授予目录访问，应用也不能自己弹系统授权框                         | impl-04 |
| Desktop 目录按需授权     | 全盘和 Desktop 两类目录各自按需申请，Desktop 由系统弹窗处理          | 首次启动时 home 往往不可写，不授权就只能待在沙箱里                         | impl-04 |
| 系统栏主题跟随           | 浅色 / 深色 / 跟随系统三态，运行期即时生效                           | 端口的 `nativeTheme` 是空转的，系统栏由 ArkTS 绘制                         | impl-05 |
| 电脑控制的权限校验       | 辅助操作和截屏两项权限聚合，缺一个就禁用，并在设置页给引导           | 鸿蒙的注入和截图不是点一下就有，要先拿系统权限                             | impl-06 |
| Agent 指针               | 屏幕上可见的箭头 + 点击脉冲，用户能看见 Agent 点了哪                 | 真屏注入 move 不会产生系统光标，用户否则是"黑箱操作"                       | impl-06 |
| CUA 独立进程             | `:cua` 进程按需拉起、stop 即退，与 app 生命周期解耦                  | 上游 Helper 是独立进程；鸿蒙侧把桥与指针关在单独进程里，权限边界更清楚     | impl-06 |
| 语音输入的权限桥         | ArkWeb 采集时向系统申请麦克风权限                                    | 端口的 `systemPreferences` 没实现，上游那套授权在鸿蒙拿不到麦克风          | impl-09 |
| 模拟器检测与软件渲染降级 | 识别模拟器、切软件合成（v40）/ ANGLE + SwiftShader，设置页留三态兜底 | 模拟器的 GPU 直通撑不住 Chromium EGL，会直接黑屏                           | impl-05 |
| 开发包独立身份           | dev 包名、桌面名、窗口标题带后缀，独立调试签名，和正式包同机共存     | 同一台机器既要装正式包，又要装自己构建的包                                 | impl-08 |
| 开发包独立数据根         | dev 包写 `~/.zcode-dev`，凭据与资产库条目互不作废                    | 资产库按 uid 隔离，共用数据根会互相清登录态                                | impl-08 |
| 设备通道                 | 随包的 `hdc-direct` CLI 加内置 skill，agent 能自己连设备、跑 shell   | 官方 hdc server 在应用沙箱里起不来                                         | impl-07 |

### Agent 与开发者向

| 能力                               | 是什么                                                                                   | 为什么需要                                           | 出处                                                    |
| ---------------------------------- | ---------------------------------------------------------------------------------------- | ---------------------------------------------------- | ------------------------------------------------------- |
| `ohos-dev` / `ohos-guide` 内置技能 | 告诉 agent 这台机器是鸿蒙、能用哪些命令、目录与权限怎么理解                              | 上游 agent 对鸿蒙一无所知，容易照着 macOS 的经验做事 | `apps/zcode-cli/packages/bundled-skills/skills/`        |
| 开发自测的 uitest 豁免             | 调试自己构建的应用时，允许在 `hdc shell` 里用 uitest、snapshot_display                   | 产品级控制只走 CUA，但开发环总得能自己点自己         | impl-07、impl-11                                        |
| 真机 CDP 自动化                    | 一个脚本连真机页面：枚举元素、求值、点击、截图；9229 给 renderer，9330 给 main inspector | 鸿蒙没有 Chromedriver，上游那套 E2E 跑不了           | `packages/desktop/scripts/ohos-device-cdp.mjs`、impl-01 |
| 快速迭代环 `ohos:run`              | 改完一键重装；小改动可走 hqf 增量热推                                                    | 鸿蒙装机比桌面上重，全量装一次几十秒                 | impl-01                                                 |
| 真机渲染性能基线                   | 实测帧率与卡顿的判定口径、可复测步骤                                                     | 上游的性能结论在鸿蒙不成立，得有自己的基线           | impl-05                                                 |

### 工程与发布

| 能力                  | 是什么                                                                          | 为什么需要                                                  | 出处                             |
| --------------------- | ------------------------------------------------------------------------------- | ----------------------------------------------------------- | -------------------------------- |
| HAP 构建与发布流水线  | push `v*` tag 自动构建未签名 HAP，发布 Release（带 latest 别名和 sha256）       | 上游发的是 mac/win/linux 包，鸿蒙产物只能自己出             | `.github/workflows/ohos-hap.yml` |
| 版本号与 HAP 版本规则 | `package.json` 单一来源，versionName / versionCode 的换算                       | 鸿蒙的 versionCode 必须单调递增，上游 semver 直接映射不够用 | impl-02                          |
| 原生绑定构建链        | 交叉编译 sqlite、asset keyring、exec shim 等 `.node`/`.so`，拷进 HAP 的两个位置 | 上游没有这些原生模块，鸿蒙的 loader 布局又特殊              | impl-03、impl-04                 |
| 终端 broker           | 用用户 CLT Node 起 broker 持有系统 zsh，Host 经 MessagePort 转发                | Host/nativespawn 域看不到 `/usr/bin`，又不能 forkpty        | impl-03 §9                       |

补一条判断口径，免得以后混淆：新增能力指的是用户在鸿蒙上能做、在 mac/win 上做不了的事（或在鸿蒙上必须多做一步才能做的事）。
如果只是"同一件事换了实现"，哪怕代码是新写的，也算「上游能力可用性清单」的 C2，不算这里。
