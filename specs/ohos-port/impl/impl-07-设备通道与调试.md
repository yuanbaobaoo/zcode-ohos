# impl-07 设备通道与调试

> 状态：已实现 · 随包 `hdc-direct` + 内置 `ohos-dev` skill；官方 hdc 仅作回退

设备调试走 **CLI**：Agent 在 Bash 里直接 `hdc-direct`，`bm`/`aa` 经 `hdc-direct shell` 执行。`hdc-direct` 由应用提供——
随包 `hdc-direct`（纯 JS，TCP 直连设备 `hdcd`），不依赖用户安装 CLT，也不要求本地
hdc server。应用内**没有** `ohos_hdc` 工具，也没有提示词工具段。

## 为什么由应用提供 `hdc`

- 官方 `hdc` 是 client/server：客户端先连本地 server，server 再转发到设备。沙箱起不了
  server，设备侧 hdc 又是 HiShell 裁剪版（`-m`/`-s` 均报 `Unsupport option`），所以
  官方客户端在应用内必然 `ConnectUds … status:-2`、`list targets` 空输出。
- 而 `$ZCODE_HDC_TARGET`（`127.0.0.1:<persist.hdc.port>`）就是设备端 `hdcd` 的 TCP
  端口，本身可达。`hdc-direct` 直连这个端口，因此 `list targets` / `shell` / `file` /
  `install` 在沙箱内可用。
- 取舍：`hdc-direct` 是协议实现，需要跟随 hdc 版本维护；但它是今天唯一能让「开发 →
  装机 → 调试」在应用内闭环的路径。官方 CLI 保留为**回退**：平台开放 hdc server 后，
  删掉随包资产即可回到官方实现。

## 使用面

| 使用面       | 入口                                                 | 说明                                                                                       |
| ------------ | ---------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Agent Bash   | `hdc-direct`（应用提供）                             | `hdc-direct list targets` / `-t <target> shell …` / `file send\|recv` / `install`          |
| 设备侧管理   | `hdc-direct shell "bm …"`、`hdc-direct shell "aa …"` | 安装、卸载、查询、启停都由设备侧命令完成                                                   |
| 开发自测豁免 | `hdc-direct shell "uitest …"` / `snapshot_display`   | 仅调试本工作区构建的应用（不变量 1 的豁免，见 [impl-11](impl-11-平台适配治理与不变量.md)） |

## host 注入（唯一 owner：`packages/services/src/ohos/ohosUserShellEnv.ts`）

host 启动时对 `process.env` 做以下注入，agent 与其 Bash 子进程继承：

| 变量                     | 值                                                             | 缺失时                                                   |
| ------------------------ | -------------------------------------------------------------- | -------------------------------------------------------- |
| `ZCODE_HDC_TARGET`       | `127.0.0.1:<persist.hdc.port>`                                 | 不注入，Skill 让 Agent 自己 `param get persist.hdc.port` |
| `PATH`                   | 前置桥目录 `~/.zcode/bridge/bin`，其中的 `hdc-direct` 是启动器 | 保持原 PATH                                              |
| `DEVECO_CLI_CLT_PATH`    | 用户已有的真实 CLT 根（`??=`，不覆盖）                         | 不注入                                                   |
| `COMMAND_LINE_TOOL_PATH` | 缺省时从 `DEVECO_CLI_CLT_PATH` 补齐（devecocli 只认前者）      | 不注入                                                   |

- 端口来源：`param get persist.hdc.port`，host 启动时解析一次；失败不阻断启动。解析逻辑
  是纯函数 `resolveOhosHdcTarget`，由 `packages/services/test/ohosHdcTarget.test.ts` 钉住。
- **应用只提供 `hdc-direct`，不接管用户的 `hdc`**：桥目录生成 `hdc-direct` 启动器：导出
  `HDC_KEY_DIR=<数据目录>/bridge/hdc`，从 PATH 解析 `node`，再执行
  `$ZCODE_BUNDLED_RESOURCE_DIR/node-runtime/hdc-direct/dist/src/cli.js "$@"`；缺 node 或随包
  资产时打印原因并退出 127。代码里没有任何 CLT 路径或安装布局假设。
- 用户自己的 `hdc`（HiShell PATH、`.zshrc`、CLT、brew、npm…）保持原样；Skill 说明它归
  用户所有，平台开放 hdc server 后可直接使用。
- 不在 PATH 里前置 toolchains：host 启动早于 home 可读时 `existsSync` 会失败，Agent 里裸 `hdc` 报 127；桥目录启动器绕开该时序。

## 随包资产与打包

- 依赖：`packages/desktop/package.json` 的 `hdc-direct`（固定 tgz URL）。
- staging：`packages/desktop/scripts/bundled-hdc-direct-assets.mjs`，由 `prepare-agent-node-bundle.mjs` 的
  `stageBundledHdcDirectRuntime()` 复制到 `bundled-agents/linux-arm64/glm/node-runtime/hdc-direct/`。
- 硬性校验：`bundle-ohos.mjs` 在 packaging 阶段校验入口存在，缺失时失败，不产出「能装但
  装不了应用」的 HAP。开关 `ZCODE_OHOS_HDC_BRIDGE=0` 时跳过（仅排障用）。

## 首次使用

`hdc-direct` 首次运行生成密钥 `~/.zcode/bridge/hdc/hdckey(.pub)`（`HDC_KEY_DIR`），设备弹一次「允许调试」对话框；
用户点允许后后续命令直接可用。密钥丢失/重装会再弹一次。

## 环境检查（写进内置 Skill）

硬性要求只有两个：`node` 与 `hdc`。

```sh
command -v node || echo MISSING:node
command -v hdc  || echo MISSING:hdc
command -v devecocli || echo OPTIONAL-MISSING:devecocli
```

- 缺 `node`/`hdc`：停下、报告缺失项、让用户补；不猜绝对路径、不继续硬写工程。
- `devecocli` 是可选项：用户可用 node/npm 安装，或直接用 `hvigorw` 构建。
- `python`、`ohos sdk` 同样是用户自备、可来自任意来源。

## SDK 自动发现（skill 内三级降级）

1. **扫 `PATH`**：对每个 PATH 目录及其上 1–3 级检查 `sdk/default/openharmony`；
   并先看 `DEVECO_CLI_CLT_PATH` / `COMMAND_LINE_TOOL_PATH` / `DEVECO_SDK_HOME` 提示。
2. **按可执行文件反推**：取 `hdc` / `hvigorw` / `ohpm` 的 `realpath`，剥离
   `/sdk/default/openharmony/...` 后缀，或向上最多 6 级找 SDK 根。
3. **问用户**：把 SDK 路径要过来，用 `OHOS_SDK=<path>`（hvigor 另需
   `DEVECO_SDK_HOME=$OHOS_SDK/sdk`）重跑构建。绝不编造路径。

这条策略降低 CLT 的硬依赖：CLT、DevEco Studio、brew、npm、手工解包都只是"用户提供
SDK 的方式"，Skill 负责发现而不是要求某一种安装。

## 内置 Skill

`apps/zcode-cli/packages/bundled-skills/skills/ohos-dev/SKILL.md` 是设备调试的唯一提示词
来源，随包内置、`priority: 1_000_000`、system scope。覆盖：

1. 环境检查与双端事实（沙箱内 create/build/sign/install 均可，依赖 tools 而非 CLT 绝对路径）。
2. TCP/目标写法：优先 `-t "$ZCODE_HDC_TARGET"`；`hdc tconn 127.0.0.1:$(param get persist.hdc.port)`。
3. `bm`/`aa` 配方：`hdc-direct install -r <hap> --launch <bundle> EntryAbility`、
   `hdc-direct shell "bm dump -n <bundle>"`、`hdc-direct shell "aa start -a EntryAbility -b <bundle>"`、
   `force-stop`、`hilog`。
4. 失败模式：`hdc: not found`、键未授权、端口漂移的判定与处理。
5. 权限边界：`install`/`bm`/`aa force-stop` 属破坏性操作，先确认目标。

## `devecocli` 设备命令拦截

devecocli 不读 PATH：它从 `DEVECO_CLI_CLT_PATH`（或其 auto-detect）推导
`<clt>/sdk/default/openharmony/toolchains/hdc` 再执行。因此应用生成一个**兼容 CLT 根**
（`~/.zcode/bridge/devecocli-clt`：`version.txt`、`sdk/default/sdk-pkg.json`、
`toolchains/oh-uni-package.json`，以及 `toolchains/hdc` → 随包 `hdc-direct`），并在桥
目录放一个 `devecocli` 分发启动器：

- `devecocli device|log|ui …` → `DEVECO_CLI_CLT_PATH=<兼容根>` 后执行真 devecocli，
  设备命令走 hdc-direct；
- 其它子命令（`build/create/signature/auth/run`）→ 用户原环境，构建继续用用户自己的
  SDK/CLT（`run` 需要构建，不拦截）。

真 devecocli 通过扫描 PATH（排除桥目录自身）发现，用户用哪种方式安装都可以；不存在时
启动器退出 127。限制：devecocli 若在某版本改变 hdc 推导方式，拦截会失效，届时回到
skill 的「直接用 hdc-direct」路径。

## hdc-direct 认证状态机修复（0.3.1）

daemon 在公钥已受信任时，提交公钥后**直接返回 `AUTH_OK`（4）**，既不下发签名挑战，也不发收尾 `CHANNEL_CLOSE`；pubkey 阶段收到 OK 即视为认证完成。签名路径的收尾 CLOSE 用可选短等待。

本仓库依赖 **v0.3.1** tgz（`packages/desktop/package.json`），无本地 patch；同步维护回归测试（伪造已信任公钥的 daemon）。

## 失败模式

| 症状                          | 原因                                     | 处理                                                                       |
| ----------------------------- | ---------------------------------------- | -------------------------------------------------------------------------- |
| `hdc-direct: not found` / 127 | 桥目录启动器未生成，且用户环境没有 `hdc` | 检查 `~/.zcode/bridge/bin/hdc-direct`；确认随包资产存在                    |
| `hdc-direct list targets` 空  | 未传 target 或设备端 hdcd 未监听         | `echo $ZCODE_HDC_TARGET`；`hdc-direct -t "$ZCODE_HDC_TARGET" list targets` |
| 首次 `hdc` 弹「允许调试」     | 新密钥需要授权                           | 让用户点允许；密钥在 `~/.zcode/bridge/hdc/hdckey`                          |
| `[Fail]` 连接超时             | 端口漂移或无线调试关闭                   | 重新读 `persist.hdc.port`；`hdc tconn` 重连                                |
| 安装成功但启动失败            | bundle/ability 写错或签名不符            | `bm dump -n <bundle>` 核对；`aa start` 看返回码                            |
| devecocli 无设备              | 它内部仍调用官方 hdc（两段式）           | 设备操作改用 `hdc`；devecocli 只用于构建/签名                              |

## 验收场景

1. Agent 会话里 `hdc-direct -t "$ZCODE_HDC_TARGET" list targets` 能列出设备。
2. `hdc-direct install -r <hap>` 装机、`hdc-direct shell "aa start …"` 拉起、`hdc-direct shell "hilog …"` 看日志。
3. 缺 `node`/`devecocli` 时，Agent 停下报告缺失项，不写工程代码。
4. 随包 hdc-direct 缺失时打包失败，不产出半成品 HAP。
5. 关闭 `ZCODE_OHOS_HDC_BRIDGE` 时退回官方 hdc 回退链。

## 调试与排查

### 症状速查

| 症状                                           | 根因                                                         | 处置                                                         |
| ---------------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------ |
| `hdc-direct` 无 target / 端口漂移              | `persist.hdc.port` 可能变化；hdcd 也可能仍在 `0.0.0.0:46273` | 重读 `param get persist.hdc.port`；skill 里给了 `tconn` 配方 |
| Agent Bash 读不到 `/data/local/tmp` 的文件     | 应用沙箱的 `/data/local/tmp` 是独立空目录                    | 走工作区路径或直接贴命令文本                                 |
| `devecocli device list` 报 `No active devices` | 外置工具依赖官方 hdc；沙箱未获 hdc 权限时必然失败            | 预期失败，应用不兜底；设备命令改用 `hdc-direct`              |

### 取证命令

```bash
export DEVECO_CLI_CLT_PATH=/Users/Shared/local/ohos/command-line-tools_26.0.0_Release

# hdc-direct 的设备与 shell
hdc-direct list targets
hdc-direct -t "$ZCODE_HDC_TARGET" shell id

# 应用 hilog（含 main/host 转发；dev 包名）
devecocli log --bundle-name io.github.yuanbaobaoo.zcode.dev --from 2m

# 系统事件（MMI、ability、SELinux）；缓冲区有限，重启即丢
hdc-direct shell "hilog -x"
```

### UI 注入注意

中文 IME 会吞 ASCII；`uitest uiInput` 长文本容易截断（要分段输入）；组合键到不了 Electron；清空用循环 `keyEvent 2055`；`snapshot_display` 出来是 3120×2080，分析图缩放后要按比例换算坐标。

## 相关

- 运行时与终端：[impl-03](./impl-03-运行时与终端.md)
- 本机电脑控制：[impl-06](./impl-06-本机电脑控制.md)
- 治理与不变量：[impl-11](./impl-11-平台适配治理与不变量.md)
