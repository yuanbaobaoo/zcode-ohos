# impl-09 投送与语音输入

> 状态：已实现 · 华为分享投送、Composer 语音输入

两条外部输入通道：一条把手机/分享过来的文件变成输入框附件，一条把麦克风语音变成输入框文字。

## 碰一碰投送接收

手机（同华为账号、亮屏解锁）碰一下 ZCode 窗口，选中的图片或文档就通过华为分享投过来，ZCode 把它插进当前聚焦会话的输入框附件区，走的是和「粘贴 / 选择文件」同一条上传管线。

用的是华为 Share Kit 的《分享内容直达应用界面》：应用按 windowId 注册 `harmonyShare.on('dataReceive')`，文件先落沙箱。

| 项                           | 值                 |
| ---------------------------- | ------------------ |
| 能力起始版本                 | 6.0.0(20)          |
| 当前 compatibleSdk / target  | 6.0.2(22) / 26.0.0 |
| 新增权限 / module.json5 声明 | 没有               |

### 1 事件顺序与状态所有者

```
手机碰窗口（系统华为分享）
 → ① ArkTS ShareReceiveCoordinator（仅搬运，零业务状态）
      dataReceive 回调 → target.receive(<filesDir>/share-inbox/<batchId>/)
      onResult(SUCCESS) → 写 manifest.json（批次完整性的唯一事实）
 → ② main desktopOhosShareInbox（沙箱收件唯一所有者；幂等键=batchId）
      fs.watch（失败降级 2s 轮询）发现 manifest → 校验 → 整批移入
      <ZCODE_DATA_BASE_DIR>/share-inbox/<batchId>/ → 删沙箱批次
      → PlatformChannels.ExternalFilesReceived 发给聚焦窗口（发完即弃，不留状态）
 → ③ preload 接住并回放（与 ShareImport 同款冷启动保护）
 → ④ useRootPlatformEffects（onExternalFilesReceived）派发窗口 CustomEvent
 → ⑤ 聚焦 composer 的 useComposerAttachments 消费（preventDefault 认领，
      规则与白板 ADD_TO_CHAT 完全一致）→ addAttachmentLocalPaths
 → ⑥ composerAttachmentUploadStore 现有上传管线（零改动）
```

- 附件草稿所有者仍是 renderer composer scope；main 只搬运与转发。
- 全链路不新增 RPC、不碰 zcode-protocol、不影响手机远控/快照链路。
- 平台合同仅新增可选订阅 `onExternalFilesReceived?`（platform.ts 合法位置之一），Web 工厂不实现（可选成员），mac/win 将来可复用同链路接入「Open With / 拖 Dock」。
- 落位：沙箱收件箱在**应用沙箱**（`context.filesDir/share-inbox/<batchId>`，按包隔离）；数据侧收件箱在 `ZCODE_DATA_BASE_DIR/share-inbox/<batchId>`，即真实 home 根下的 `share-inbox/`，**不在数据根 `~/.zcode` 里**（base dir 与 data root 是两回事，见 [impl-08](impl-08-开发包与数据根.md)）。因此 dev 包与正式包共用同一个数据侧收件箱；批次投递后写 `DELIVERED_MARKER` 防重投，`batchId` 为 `share-<毫秒时间戳>`。

### 2 边界与降级（产品规则）

| 场景                                    | 行为                                                                             |
| --------------------------------------- | -------------------------------------------------------------------------------- |
| 类型不在能力声明（UTD 白名单）          | 系统自动回落文件管理器，应用无感（官方兜底，不写代码）                           |
| 数量超 maxSupportedCount                | 系统弹窗提示（系统行为）                                                         |
| 无聚焦 composer / 无匹配 workspace 消费 | 事件无人认领 → toast 提示，文件保留在数据根 inbox                                |
| 应用未运行（窗口不存在）                | 物理上无可碰窗口，系统默认收进文件管理器                                         |
| manifest 损坏/文件缺失                  | 丢弃该批（warn 日志），不部分注入                                                |
| 重复 manifest（同 batchId）             | 幂等，只注入一次（`shouldConsumeExternalFilesBatch`）                            |
| 收件目录残留                            | 启动扫描回收；无 manifest 的残批按 1 小时 TTL 回收，数据根 inbox 内批次 7 天 TTL |

### 3 实现位置

| 层      | 文件                                                                           | 作用                                 |
| ------- | ------------------------------------------------------------------------------ | ------------------------------------ |
| ArkTS   | `ohos/entry/src/main/ets/share/ShareReceiveCoordinator.ets`                    | 注册 dataReceive、接收、写 manifest  |
| ArkTS   | `ohos/entry/src/main/ets/pages/{Index,NodeHandleWindow}.ets`                   | 两个可能加载的主页面各注册一次       |
| 服务    | `packages/services/src/ohos/ohosShareInbox.ts`                                 | 纯逻辑：manifest 解析、批次校验、TTL |
| main    | `packages/desktop/src/main/desktopOhosShareInbox.ts`                           | 沙箱收件唯一所有者、搬运、转发       |
| shared  | `packages/shared/src/channels.ts`、`platform.ts`                               | 通道枚举 + 可选订阅                  |
| preload | `packages/desktop/src/preload/index.ts`                                        | 回放桥（照 ShareImport）             |
| UI      | `packages/ui/src/lib/externalFilesToChat.ts`、`root/useRootPlatformEffects.ts` | 认领与 toast                         |

### 4 平台要求

要让窗口级 `dataReceive` 真的送达，三件事都要对：

1. `targetSdkVersion: '26.0.0'`。不设的话华为分享根本不会把本应用的能力发布给手机侧；另外 hvigor 对 API 26+ 只认新格式 `'26.0.0'`，`'7.0.0(26)'` 这类写法会报 api version illegal。
2. 注册要挂在**实际加载的主页面**上。NodeHandle 形态的设备加载的是 `pages/NodeHandleWindow`（`WebBaseAbility.getContentPath` 按特性二选一），所以两个页面都接。
3. `receive()` 要传 `fileUri.getUriFromPath()` 得到的 URI，并且目标目录先建好（对齐 26 版官方示例）。

### 5 验收

1. 真机伪 manifest E2E（无需手机）：向沙箱 inbox 写批次 → 聚焦会话输入框出现附件并走完上传生命周期；
2. 真手机投图片 1..N 张 / 文档各一 → 同上（发布前人工项）；
3. 类型不符 → 落文件管理器；超量 → 系统弹窗；
4. 同批次重放 manifest → 仅一次注入；
5. 无会话投送 → toast，文件在数据根 inbox；
6. `ohosShareInbox.test.ts`（vitest）覆盖 manifest 解析/批次校验/幂等/TTL 演算。

### 6 已知边界

- `receive()` 落盘子目录命名/冲突行为沿用系统实现，未逐一验证；
- el2 沙箱 `fs.watch` 可用性未在所有机型确认，不可用时自动回退 2s 轮询（已实现）；
- 文档类 UTD 白名单目前用 IMAGE + FILE 泛型，收窄靠实测。

## 语音输入

Composer 麦克风输入在 HarmonyOS PC 上的可用化。产品语义（点击开始/停止、语音文字写入、用户接管即结算、不自动发送）沿用 [composer-voice-input](../../../docs/chat/composer-voice-input.md)，本文只记录 OHOS 的差异面、权限流程与已知缺口。

### 1 范围

- 仅桌面本机（`enabled: !isWebRemoteControl`），手机远控与 Web 不显示入口——沿用上游。
- 识别走 zcode-server 的 ASR realtime 接口（ticket + WebSocket），**不引入离线引擎**。理由：与 macOS/Windows 同一实现与同一失败语义，不做第二套识别协议。
- 采集在 renderer：`getUserMedia` + `AudioWorklet`，16kHz 单声道 PCM16、每 100ms 一块。OHOS Electron（ArkWeb）复用同一 Chromium 媒体管线，不在 ArkTS 侧另写采集。

### 2 OHOS 差异面（现状）

| 关注点   | 现状                                                                                                                                                                                                                         |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 平台开关 | `supportsMicrophoneCapture: true`（含 OHOS），入口与桌面一致，不置灰                                                                                                                                                         |
| 权限声明 | `entry/src/main/module.json5` 声明 `ohos.permission.MICROPHONE`（`user_grant`，reason `$string:microphone_reason`，`when: inuse`）                                                                                           |
| 权限申请 | main 的 `ensureMicrophoneAccess` 只处理 darwin/win32，OHOS 返回 `unsupported`（不阻断）；真正的授权弹窗由 ArkWeb 在 `getUserMedia` 时经适配层 `PermissionManagerAdapter` 触发（`'microphone' → ohos.permission.MICROPHONE`） |
| 设置页   | 没有 OHOS 的 `microphone.openSettings`，拒绝后不跳系统设置（见 §5）                                                                                                                                                          |
| 失败提示 | OHOS 的 UA 被识别成 linux（`resolveVoiceInputOs` 兜底），因此用 linux 文案、无「去设置」按钮                                                                                                                                 |

### 3 权限流程

```text
点击麦克风
  └─ useComposerVoiceInput.start
       └─ platform.microphone.ensureAccess()
            └─ main：OHOS 返回 unsupported（不阻断流程）
       └─ voiceInputService.start()（服务端 ticket + WS）
       └─ getUserMedia → ArkWeb PermissionManagerAdapter
            └─ 系统弹窗：允许 → 开始采集；拒绝 → getUserMedia 抛 NotAllowedError
```

- **入口可见性属于上游的入口判定，这一轮不改**：`visible = enabled && hasEntry && hasService && isLoggedIn`。未登录时按钮隐藏（真机实测：登出后入口消失、登录时出现）；会话 attachment 不可用时 Composer 还会再被 `remoteAvailable` 挡一层。排查「按钮不见了」时先看登录态与 attachment，不要改语音代码。
- `useComposerVoiceInput` 只拦截 `denied`，`unsupported` 继续走 `getUserMedia`；系统授权弹窗由 ArkWeb 适配层触发，不在 main 里预检。
- 不做「应用启动即弹授权」：只有用户点击麦克风才触发系统授权（[impl-04](impl-04-权限文件与凭据.md) 的平台纪律）。

### 4 端到端行为

- 已登录、在会话 Composer 点击麦克风 → 系统弹「允许"ZCode"访问你的麦克风？」，副文案正是 `$string:microphone_reason`（「录制语音以使用输入框语音输入」）→ 点「允许」后 Composer 进入录音胶囊态（波形 + 停止按钮），系统栏出现麦克风指示。
- 点停止 → `finish` 后回到空闲态，无错误提示（静音输入没有文字）。
- **ASR 端到端**：录音期间设备麦克风采集现场语音，停止后服务端识别出整段中文并写入 Composer（随后被发送进会话）。说明 `getUserMedia → PCM16 → voice-input WS → zcode-server ASR → 语音文字` 全链路在 OHOS 上成立。
- 识别结果不自动发送：需要用户确认后才会进入会话。

### 5 失败语义与已知缺口

沿用 `voice-input/domain/voiceInputFailure.ts` 的分类，鸿蒙不做单独分支：

| 现象                                                | 归类              | 实际提示（OHOS）                                     |
| --------------------------------------------------- | ----------------- | ---------------------------------------------------- |
| `getUserMedia` 抛 `NotAllowedError`/`SecurityError` | permission_denied | linux 文案「麦克风权限未开启」，**无「去开启」按钮** |
| `getUserMedia` 抛 `NotFoundError`/`Overconstrained` | no_device         | 「未找到可用麦克风」                                 |
| `getUserMedia` 抛 `NotReadableError`/其他           | device_busy       | 「麦克风被占用」                                     |
| 401                                                 | —                 | 由全局登录失效处理，本功能不提示（与上游一致）       |

已知缺口（进 [plan-01](../plan/plan-01-待实施与路线图.md)）：

- **拒绝授权后没有「去设置」引导**。要补需要 OHOS 版 `microphone.openSettings`（跳应用信息页）并在 `resolveVoiceInputFailureNotice` 里加 ohos 分支；当前只能靠用户自己去系统设置打开。
- 运行时侧已有音频输入实现：`libelectron.so` 内含 `OH_AudioCapturer_Start/Stop/Release` 与 Chromium `AudioInputDevice`（`strings` 取证），但**系统弹窗的文案/触发时机依赖 ArkWeb 端口行为**，换端口后需复验。

### 6 不变量

1. 语音文字只有编辑器 handle 一份；`useComposerVoiceInput` 不保存第二份。
2. 每次录音一个 attemptId，上一次 attempt 的事件与异步回调丢弃。
3. 录音中用户修改输入框 / 发送，与点击停止同一流程：flush 尾块 + finish + 等最终结果。
4. 不加客户端超时，依赖服务端；等待期间切换会话或卸载则中止发送。
5. 只有用户点击麦克风才请求系统权限；启动与状态回流不弹窗。

### 7 验收场景（真机）

1. **登录态**是前提：登录后主 Composer 出现麦克风；未登录时不出现（真机已确认两种状态各一次）。
2. 首次点击麦克风 → 系统弹「ZCode 使用麦克风」→ 允许 → 进入录音态，波形随输入变化。
3. 说话 → 输入框出现语音文字并随识别更新 → 再次点击停止 → 等 `completed` 后变为普通文本。
4. 拒绝授权 → 回到空闲，toast 提示失败；再次点击会重新触发系统授权。
5. 录音中打字 / 点发送 → 与点击停止行为一致；最终文本替换语音文字，用户追加内容保留。
6. 手机远控与 Web 不显示入口。
