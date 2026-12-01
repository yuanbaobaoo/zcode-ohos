# impl-05 显示、主题与性能

> 状态：已实现 · 模拟器渲染降级、系统栏深浅跟随、真机渲染基线、消息行动栏 hover 显隐

本模块覆盖画面怎么出来：模拟器上的软件合成降级、系统栏颜色如何跟随应用主题、消息行动栏的 hover 显隐，以及真机渲染的实测基线与残余风险。

## 模拟器检测与软件渲染降级

### 背景

DevEco 模拟器（平板和 2in1 都实测过）的 GPU 直通扛不住 Chromium GPU 进程的用法：

- 现象：GPU 直通是 express_gpu → 宿主 Metal，上下文一创建就丢
  （`SharedImageStub: context already lost` → `RasterDecoderImpl: Context lost`），GPU 进程每几百毫秒
  崩一次重启，一帧都没提交，应用窗口纯黑。系统 UI 走客户机自己的合成器，所以看起来是「桌面正常、
  ZCode 窗口黑」。
- 对策：模拟器上把 GL 后端切到 ANGLE + SwiftShader（纯 CPU，编译在 libelectron.so 里）。呈现通道
  `skia_output_device_buffer_queue` 写 `OH_NativeWindow` buffer，本来就不依赖 GPU。
- 实测：注入 `use-gl=angle` + `use-angle=swiftshader` 后 GPU 进程稳定、登录页完整、可交互，CPU 约 8%。

### 判据

| 环境                         | const.product.model | const.product.name  | hardwareversion | 判定   |
| ---------------------------- | ------------------- | ------------------- | --------------- | ------ |
| 平板模拟器 MatePad Pro 13    | emulator            | emulator            | emulator        | 模拟器 |
| 2in1 模拟器 MateBook Pro     | emulator            | emulator            | emulator        | 模拟器 |
| 真机 MateBook Pro（HAD-W32） | HAD-W32             | HUAWEI MateBook Pro | L1001           | 真机   |

- 主判据：`deviceInfo.productModel === 'emulator'`。ArkTS 的 `@ohos.deviceInfo` 是免权限公开 API，
  映射到 const.product.model；再辅以 `hardwareModel`。这几个字面量是模拟器镜像写死的，真机不可能
  出现，所以零误判。
- 没采用的旁路：`ohos.qemu.hvd.name` 只在模拟器里存在，但只有 shell 能读；`/proc/cpuinfo` 和
  device-tree 在模拟器里连 shell 都没权限。app 通道用不了。

### 所有权与事件顺序

```
ArkTS 页面 aboutToAppear（NodeHandleWindow / Index 二选一被加载，均接入）
  → 同步写 <context.filesDir>/device-profile.json     [唯一写者：DeviceProfileWriter]
      （filesDir 为 haps 形态；写失败仅告警不阻断）
XComponent 创建 → adapter 拉起 electron runtime → main/index.js 顶部 import 链
  desktopEarlyOhosEnvBootstrap（修好 HOME）
  → desktopEarlyChromiumHardwareAccelerationBootstrap
  → desktopOhosRenderCompatBootstrap                   [唯一读者+决策者]
      读 device-profile.json（flat + haps 双候选）+ setting.json 三态设置
      → 决策注入 appendSwitch(use-gl=angle, use-angle=swiftshader)
      → GPU 子进程继承开关（appendSwitch 需在 app ready 前，模块顶层即满足）
```

- 顺序是保证过的：页面 `aboutToAppear` 先于 XComponent 构建（同步写盘），早于 electron main。
- 读不到 profile 一律按真机处理、不注入。这个极性是故意的：误判漏网最多回到「模拟器黑屏」的现状，
  绝不会把真机降级成软件渲染。
- profile 每次启动覆盖写，幂等，不用考虑版本迁移。

### 三态设置

`setting.json` 里加了 `desktopOhosRenderCompat`：

| 取值           | 行为             |
| -------------- | ---------------- |
| `auto`（默认） | 按上面的判据走   |
| `software`     | 强制 SwiftShader |
| `hardware`     | 强制硬件 GL      |

设置页在 OHOS 平台可见，改完要重启生效。链路是 shared zod schema + protocol + SettingsPage，和
`desktopChromiumHardwareAccelerationEnabled` 同一套 plumbing。

> 设置文件跟随数据根（[impl-08](impl-08-开发包与数据根.md)）：`resolveOhosRenderCompatSettingsFile()` 用 `getZCodeDataRootDir()` 拼路径，dev 包读 `~/.zcode-dev/v2/setting.json`，正式包读 `~/.zcode/v2/setting.json`。引导顺序保证读它时数据根已确定（index.ts import 顺序）。

### 边界

- 只在 `isOhosRuntime()` 下生效；mac / win / linux 桌面构建零行为变化（文件和设置都不存在，天然 no-op）。
- 和 `app.disableHardwareAcceleration()` 独立并存：那是上游的全局禁硬加速能力。本机制在 v40
  模拟器的 `auto` / `software` 模式下也会调它作为稳定回退，`hardware` 模式不调。
- 平板模拟器整屏黑属于系统级图形栈崩溃，本机制只救应用窗口，系统 UI 恢复不在应用能力范围，按验收
  矩阵如实记录。

### v40 的策略

**现象**：模拟器主页交互或重绘时闪屏、黑屏，过几分钟自己恢复。hilog 里 GPU 初始化报
`libGLESv2_angle.so: No such file or directory`，随后系统 `render_service/DGLES` 持续输出
`createimage with ctx null` / `bind external with nullptr gbuffer`。

**约束有两条**：

1. v40 守卫必须按版本串的首个数字段判断 major。OHOS Electron 报的是 `v40.0.1-release`，
   `Number("v40")` 会得到 `NaN`；判错就会去注入 `use-gl=angle` + `use-angle=swiftshader`，而 HAP
   没带 ANGLE 拆分库，GPU 初始化失败后掉到软件合成。
2. 厂商的 `--use-gl=egl` 在这个模拟器上一直 `Context was lost`，GPU 进程约 0.8s 重启一次
   （`Restarting GPU process due to unrecoverable error`）；ANGLE 库又不在包内，两条 GPU 路径都不通。

**实现**：版本 major 取版本串首个数字段（`v40.0.1-release` → 40）。v40 模拟器的 `auto` /
`software` 模式调用 `app.disableHardwareAcceleration()`（Chromium 软件合成），`hardware` 模式保留
厂商 EGL（当前模拟器上仍会 Context lost，只作排查用）；pre-v40 注入 ANGLE + SwiftShader。单测覆盖
带 `v` 前缀和 `-release` 后缀的版本串、hardware 覆盖、pre-v40 注入三种情况。

**验收**：v40 下 `app.getGPUFeatureStatus().gpu_compositing` 为 `disabled_software`（预期如此），但
GPU 进程 PID 稳定、日志里没有 `Restarting GPU process`；没有 `libGLESv2_angle.so` 缺失；鼠标移动、
点击、按键连续触发重绘时设备截帧全部正常（干净重启后两轮实测 8/8 + 6/6 帧非黑）。

**别拿 DGLES 日志当判据**：系统 `render_service/DGLES` 的 `createimage with ctx null` 在正常运行
时也会以约 2Hz 出现。真正的判据是 GPU 进程重启循环，加上交互期间截帧出现整窗黑帧。另外 GPU 崩溃
循环之后，即使改回软件合成，也建议重启一次模拟器，把损坏的系统合成器状态清掉。

### 验收场景

| #   | 场景                     | 预期                                                          | 实测                                                                                                                                                                                                                                                           |
| --- | ------------------------ | ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | 2in1 模拟器，默认 auto   | UI 完整渲染，GPU 进程稳定、不重启循环                         | 通过：子进程命令行含 use-gl=angle / use-angle=swiftshader，截图亮度 101.1（132 基线）；v40 见上节                                                                                                                                                              |
| 2   | 平板模拟器，同上装机验证 | 如实记录，系统 UI 状态不影响应用窗口判定                      | **不支持**：进程级闪退 SIGTRAP(TRAP_BRKPT)@libelectron.so+0x667be24，崩溃线程 Chrome_InProcGp，app 存活 2~5s 后循环退出。成因是该镜像图形栈整体损坏（连系统桌面的合成输出都是坏的），且 GPU 走进程内线程（Chrome_InProcGpuThread），CHECK 一失败就带走整个 app |
| 3   | 真机，默认 auto          | 硬件 GL 不受影响，UI 正常                                     | 通过：零注入痕迹，UI 完整渲染                                                                                                                                                                                                                                  |
| 4   | 真机改 software 后重启   | SwiftShader 生效（证明开关通路），改回 auto 恢复              | —                                                                                                                                                                                                                                                              |
| 5   | profile 缺失或损坏       | 不注入，行为和现状一致（不崩、不降级真机）                    | —                                                                                                                                                                                                                                                              |
| 6   | 单测                     | parse 判废矩阵、emulator 判据、flat/haps 候选推导、三态决策表 | 4/4 通过；第 4 条的 UI 侧要登录态，自动化没覆盖，留人工验收                                                                                                                                                                                                    |

## 多窗口启动页

`BrowserWindow` 副窗口由 `AppWindowAdapter.createWindow()` 启动独立的 UIAbility（`kAbilityMap` 决定 Ability，默认 `EntryAbility`）。HarmonyOS 每个 UIAbility 都带 `startWindowIcon` / `startWindowBackground`，在 Ability 首帧前显示系统启动页；HAP 的所有 Ability 使用透明启动图标与透明背景，不在窗口创建时显示品牌启动页。About 不走副窗口：OHOS 帮助菜单用主 renderer 的 `AboutDialog`。

副窗口的 `StartOptions` 设置 `withAnimation: false`、`hideStartWindow: true` 与透明 `startWindowBackgroundColor`：关闭系统窗口动画、隐藏 Ability 启动页，并避免启动阶段残留不透明背景。资源管理器依赖透明启动窗，直接显示以缩短打开延迟；Endpoint 输入框使用 `show: false`，在 `ready-to-show` 后再展示。`LaunchHelper` 在状态栏挂载失败后的重试选项里保留这些字段。

验收：打开资源管理器、更新提示等副窗口时对话框直接出现，不出现整屏黑底或 `startIcon` 闪帧；主窗口冷启动也不显示品牌启动页。

## 系统栏主题跟随

鸿蒙 PC 的系统栏（顶部状态栏 + 底部 Dock/任务栏）颜色由桌面进程（sceneboard）渲染，
应用可控维度只有**深/浅/跟随系统三态**（`ApplicationContext.setColorMode`），不能自定义
任意颜色（`setWindowSystemBarProperties` 的颜色字段在 PC 形态调用成功但视觉无效）。

### 行为定义

- 启动时按**应用主题设置**（设置 → 外观）声明系统栏深浅：深色主题 → 深色系统栏，
  浅色 → 浅色，跟随系统 → 不声明（保持系统默认）。
- 运行期主题切换立即同步系统栏，不要求重启；EntryAbility 监听桥文件写入关闭事件并再次
  调用 `setColorMode`。
- 与窗口最大化/还原无关：主题变化是唯一触发源，最大化/还原不读写主题状态。

### 实现链路

```
renderer 主题（useDesktopNativeThemeSync）→ IPC SetTitleBarTheme
  → main: nativeTheme.themeSource（在 libelectron.so 内空转，不触达 ArkTS，埋点实证）
  → main（本特性新增）: 写沙箱桥文件 /data/storage/el2/base/haps/zcode/files/window-theme.json
       ↓ 同一文件（share-inbox 先例的沙箱双视图：Node 扁平路径 = ArkTS context.filesDir）
ArkTS EntryAbility.onCreate（窗口创建前，早于主窗渲染）
  → 监听 context.filesDir/window-theme.json 的 IN_CLOSE_WRITE
  → 读 context.filesDir/window-theme.json
  → setColorMode(DARK / LIGHT / NOT_SET)
  → WMS 按会话 colorMode 渲染系统栏（GetCallerSessionColorMode 实证）

运行期 SetTitleBarTheme 写入桥文件并关闭
  → 同一个 EntryAbility watcher 收到事件
  → 复用启动读取与 setColorMode 路径
```

启动时 main 先写 `system` 占位，主题就绪后由 IPC 链覆盖为真实主题（首窗晚于 renderer
就绪，时序成立）。主题事实仍只由 main 的主题 IPC handler 写入，EntryAbility 不缓存第二份
主题状态。先启动 watcher 再执行首次读取，避免首次读取与监听建立之间漏掉一次主题切换；
`IN_CLOSE_WRITE` 保证只在写入关闭后消费，重复事件幂等。watcher 随 EntryAbility 销毁停止。

#### 平台事实（设备实证）

| 事实                                          | 证据                                                                        |
| --------------------------------------------- | --------------------------------------------------------------------------- |
| 系统栏颜色 = 应用 colorMode 三态              | WMS 日志 `GetCallerSessionColorMode`；PoC setColorMode(0) 使 Dock 由浅转深  |
| setColorMode 运行时可再次生效                 | watcher 直调后 DARK/LIGHT/NOT_SET 均即时改变 Dock，devecocli 截图与日志实证 |
| `setWindowSystemBarProperties` 颜色不生效     | 状态栏设红/导航栏设蓝，API resolve 成功但像素无变化                         |
| `nativeTheme.themeSource` setter 不触达 ArkTS | main 设 dark 后 ArkTS `setSystemNativeTheme/setAppColorMode` 埋点零输出     |
| 沙箱双视图                                    | Node `/data/storage/el2/base/haps/zcode/files` = ArkTS `context.filesDir`   |

### 文件桥格式

- 路径：`haps/zcode/files/window-theme.json`，内容 `{"theme":"dark"|"light"|"system"}`。
- 写方唯一：main 的 `SetTitleBarTheme` handler + 启动兜底（`desktopOhosWindowTheme.ts`）。
- 读方唯一：ArkTS `EntryAbility`（启动及 watcher 均复用 `applyWindowThemeFromBridge`）。
- 文件缺失 → 不声明；文件损坏 → 记录警告，启动时不声明，运行期保留当前系统栏模式。

### 验收场景

1. 深色主题 + 重启 → Dock/状态栏深 rgb(67,73,73)（与 DevEco Studio 一致）✓（真机实测）
2. 浅色主题 + 重启 → 系统栏回浅 rgb(207,213,212) ✓（真机实测）
3. 不重启执行深色 → 浅色 → 深色 → 跟随系统，Dock 均即时跟随 ✓（
   devecocli 标识为 MateBook Pro / emulator / 2in1 的测试设备）；日志依次为
   `light/colorMode:1`、`dark/colorMode:0`、`system/colorMode:-1`。
4. 场景 3 全程保持最大化（devecocli 布局边界 `[0,0,3120,1955]`），使用 devecocli 点击、
   截图并复核布局 ✓；不纳入普通窗口主题切换。
5. 文件缺失/损坏不导致入口生命周期异常；运行期损坏时保留当前系统栏模式（测试未主动破坏桥文件）。

## 真机渲染性能基线

真机 UI「卡」的定位结论与可复测基线。本文只记录**已实测**的事实与判定口径，不含优化承诺。

### 环境

HUAWEI MateBook Pro `HAD-W32` / `2in1` / HarmonyOS 7.0.0.115 / API 26 /
3120×2080 @ 60Hz / 系统缩放 1.9（小数缩放）/ Electron v40.0.1（Chromium 144）。

### 已确认结论

| 维度           | 实测                                                                 | 判定                                      |
| -------------- | -------------------------------------------------------------------- | ----------------------------------------- |
| GPU 合成       | `gpu_compositing=enabled`、`rasterization=enabled`、`webgl2=enabled` | 硬件加速正常，**不是软件渲染**            |
| GPU 进程       | 启动 1 次、无 `Restarting GPU process`                               | 图形栈稳定                                |
| V8 JIT         | `--js-flags` 为空、WASM 可编译                                       | **不是 jitless**                          |
| 空闲帧节奏     | 60.3fps、p95 16.7ms、0 长任务                                        | 空闲管线准时                              |
| 空闲 CPU       | renderer 1.5%、GPU 2.7%、0 个运行中动画                              | 无持续重绘                                |
| 渲染线程优先级 | `nice=-8`                                                            | 未被降级调度                              |
| 纯 JS 计算     | numeric 128.5k / strings 3.5k / objects 386 ops/ms                   | 比 M 系列 Mac **慢 2.4–3.4x**（硬件差）   |
| 12000 节点 DOM | build 99ms、首次 layout **652ms**、滚动最差帧 283ms                  | 比同基准下 Mac（8ms / 47ms）**慢 10–14x** |
| 真实会话首屏   | 890 个 DOM 节点、打开会话 0 长任务                                   | 常规会话**不存在**首屏大布局问题          |

**结论**：管线健康；瓶颈是 Blink 的 style/layout 吞吐（同一份 DOM 比 Mac 慢 10–14x，
其中 2.4–3.4x 由 CPU 解释，其余 3–5x 归因未定，属厂商 Chromium 移植层，本文不给结论）。
显示器 60Hz 是观感上限，应用侧不可改。

### 虚拟滚动现状（勿重复实现）

会话列表**已有**虚拟滚动：`packages/ui/src/v4/ConversationTimeline.tsx` 以
`ConversationTurnRenderUnit`（一轮）为虚拟单位，`@tanstack/react-virtual`，
`ROW_OVERSCAN = 2`，动态高度经 `measureElement` 回写。详见
[docs/ui/chat-virtual-scroll.md](../../../docs/ui/chat-virtual-scroll.md)。

因此「首屏一次性挂载整段会话历史」不成立，**不引入第二套虚拟化**。

### 残余风险

单轮内部（一条 assistant 回复里的全部 tool 块）不做虚拟化，元素量随工具调用数线性增长。
这是唯一可能触发 652ms 量级布局的形态。上线前若要治理，**另开 spec**：需明确单轮挂载上限、
折叠/分页的交互契约与 E2E，不能在 OHOS 分支里单独做（违反「平台差异只在适配层」）。

### 复测方法

真机 CDP（`9229` = renderer，见 [impl-01](impl-01-构建与打包.md)）就绪后：

```bash
hdc fport tcp:9229 tcp:9229
node packages/desktop/scripts/ohos-device-cdp.ts info
```

- GPU/JIT/显示器：main 里 `app.getGPUFeatureStatus()`、`screen.getPrimaryDisplay()`、
  renderer 里 `new WebAssembly.Module(...)`；
- 布局吞吐：在 renderer 注入固定 DOM 规模的前后对比基准，量 `offsetHeight` 强制 layout 与
  rAF 帧间隔；对照必须在同规模、同窗口宽度下进行。

验收口径：常规会话打开时不应出现 >50ms 长任务；出现即回到本文定位残余风险。

## 消息行动栏的 hover 显隐

用户消息的复制/编辑、助手消息的复制/重试/分叉、轮级行动栏与其它平台一致：默认隐藏，鼠标悬停到
对应消息行/轮或焦点进入时显示；bot 投递卡片常显。Tailwind 的 `group-hover` 只在 `(hover: hover)`
下生成；真机 HAD-W32 主指针报 `hover: none`，鼠标/触控板仍会产生 `:hover`，因此 `styles.css` 用
`.conversation-user-actions` / `.conversation-assistant-actions` 直接按 `:hover` / `:focus-within`
显隐，不默认常显。验收：真机鼠标移入 `opacity` 0→1、移出 1→0；鼠标设备与其它平台一致。
