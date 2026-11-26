---
name: ohos-guide
description: "在鸿蒙 PC 上了解系统与文件位置、权限、终端环境，或安装/使用 Harmonybrew（brew）时使用：解释目录、PATH、命令找不到与包管理。"
when_to_use: "用户问鸿蒙系统怎么用、文件在哪、权限怎么开、终端命令为什么不生效，或要用 Harmonybrew 装工具时使用；鸿蒙应用开发（ArkTS/HAP、CLT、hdc）走 ohos-dev。"
---

# 鸿蒙 PC 使用指南

面向普通用户：系统怎么用、文件在哪、终端怎么工作、怎么用 Harmonybrew 装命令行工具。
应用自身功能（模型、主题、代理、会话）看应用内设置；鸿蒙应用开发（ArkTS/HAP、CLT、hdc）加载 `ohos-dev`。

## 1. 系统与文件

HarmonyOS 是华为的分布式操作系统；PC 版沿用应用沙箱和权限模型：应用默认只能访问自己的目录，
用户文件要授权，系统自带 HiShell 终端。ZCode 是 Electron 应用，跑在沙箱里。

- ZCode 运行在 HarmonyOS PC（aarch64）的应用沙箱里。真实用户目录是 `/storage/Users/currentUser`，
  `~` 通常指向这里；Documents、Downloads、Desktop 都在它下面。
- 应用私有目录在 `/data/storage/...`，属于应用自己，普通用户不用碰。
- 应用数据在 `~/.zcode`（正式包）或 `~/.zcode-dev`（开发包）：配置、会话库、日志、临时目录都在里面。
- 「访问全盘文件」是手动权限：系统设置 → 应用 → ZCode → 权限。开启后才能读写未授权目录；
  切换权限前要先停止应用（系统要求）。没有该权限时，把要处理的文件放到 Documents / Download。
- `Desktop` 需要单独的「Desktop 目录」权限（`ohos.permission.READ_WRITE_DESKTOP_DIRECTORY`，
  设置 → 应用 → ZCode → 权限）：已授予时可以正常读写；未授予时即使开了「访问全盘文件」也会
  EPERM，这时再换到 `~/Documents`。

## 2. 终端

ZCode 内置终端跑的是系统 `/usr/bin/zsh -il`，与 HiShell 同一套 shell 和 rc；但它是管道式的，没有 PTY。

- 日常命令、别名、`PATH`、历史都正常；`vim` / `top` / `less` 这类全屏 TUI 会降级或报
  `not a terminal`，需要全屏交互时用 HiShell。
- Ctrl-C / Ctrl-Z 不是终端驱动转信号，`fg` / `bg` 不适用；长任务用 `timeout`，或直接关掉会话。
- 终端和 Agent 的 Bash 共用「登录 shell 快照」：应用启动时执行一次 `zsh -ilc 'env -0'`，
  把 PATH 等变量固化。**改完 `.zshrc` 要重启 ZCode**，新 PATH 才会进终端和 Agent。
- 临时文件用 `$TMPDIR`（host/终端指向 `~/.zcode/tmp`，main 是沙箱 cache）；不要硬编码 `/tmp`。
  `/tmp` 是设备真实 userdata 目录，应用凭 `expert` 组可写，但会跨进程共享、不随应用清理，
  也可能被其他 expert 进程看到。
- 随包的 `rg` / `find` / `ugrep` 可能没有可执行位：临时用 `/bin/grep`、`/usr/bin/find`，
  常用就通过 Harmonybrew 装一份。

## 3. Harmonybrew（鸿蒙版 Homebrew）

Harmonybrew 是 Homebrew 的 OpenHarmony 移植，只支持 arm64，安装在 `~/.harmonybrew`。
官方文档：<https://harmonybrew.atomgit.com>

首次安装：

1. 卸载 GitNext、DevBox（与 Harmonybrew 冲突）。
2. 设置 → 系统 → 开发者选项：打开「开发者选项」。
3. 设置 → 隐私和安全 → 高级：打开「运行来自非应用市场的扩展程序」。
4. 在 HiShell 或 ZCode 终端执行：

   ```sh
   zsh -c "$(curl -fsSL https://harmonybrew.atomgit.com/install.sh)"
   ```

5. 按安装脚本提示把 brew 加入 PATH（通常写进 `.zshrc`，已有就跳过；绝对路径以脚本打印的为准）：

   ```sh
   echo 'eval "$(/storage/Users/currentUser/.harmonybrew/bin/brew shellenv)"' >> ~/.zshrc
   eval "$(/storage/Users/currentUser/.harmonybrew/bin/brew shellenv)"
   ```

   然后重启 ZCode，让登录快照带上新的 PATH。

常用命令：

```sh
brew --prefix                 # 安装根，通常是 ~/.harmonybrew
brew search <关键字>          # 找包
brew info <包名>
brew install <包名>
brew list                     # 已装
brew update && brew upgrade   # 更新索引并升级
brew uninstall <包名>
brew doctor                   # 自检
```

- 先 `brew search` 确认包在官方 core；没有的看第三方 tap：`brew tap <user>/<repo> <url>` 后
  `brew trust <user>/<repo>`，再 `brew install <user>/<repo>/<包名>`。
- 无 PTY 终端里进度条可能不刷新，命令仍在跑；不要因为没输出就中断，想看清进度可以用 HiShell。
- 装完 `command not found`：先确认 `~/.harmonybrew/bin/brew --prefix` 能跑，再把 shellenv
  写进 `.zshrc` 并重启 ZCode。
- 卸载：`zsh -c "$(curl -fsSL https://harmonybrew.atomgit.com/uninstall.sh)"`，
  再从 `.zshrc` 删掉 shellenv 行。

## 4. 常见问题

| 现象                      | 处理                                                                       |
| ------------------------- | -------------------------------------------------------------------------- |
| 命令找不到                | `echo $PATH` 看有没有 `~/.harmonybrew/bin`；改 `.zshrc` 后重启 ZCode       |
| `brew` 安装慢或看起来卡住 | 换网络；无 PTY 时进度条不刷新属正常，换 HiShell 观察                       |
| Permission denied         | 目录未授权：开「访问全盘文件」或换 Documents；可执行文件补 `chmod +x`      |
| 全屏程序花屏、按键错乱    | 无 PTY，换 HiShell                                                         |
| 装了工具仍不可用          | 确认 arm64 架构与依赖；跑 `brew doctor`；看命令是否在 `~/.harmonybrew/bin` |
