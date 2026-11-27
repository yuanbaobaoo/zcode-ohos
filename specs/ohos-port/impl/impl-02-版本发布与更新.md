# impl-02 版本发布与更新

> 状态：已实现（真机验证 patch5 → patch7 全链路）

鸿蒙版不能自更新。应用走 HAP 分发，桌面端那套 electron-updater（AppImage / deb）在 OHOS 沙箱里既没有 APPIMAGE 环境，也没有可以替换的安装通道。

所以策略是「**查询 + 引导外部下载**」：

- 应用内查 GitHub 最新 release；
- 发现新版本弹窗展示更新日志；
- 点「前往下载」用系统浏览器打开发布页，用户自己下载 HAP、签名、安装。

## 1 版本号规则

### 唯一来源

版本号**不从命令行传，也不从 git tag 读**，唯一来源是仓库根 `package.json`：

```json
{
  "version": "4.0.0", // zcode core，随上游同步
  "ohos": { "patch": 4 } // OHOS 补丁序号，本仓库维护
}
```

| 场景                     | versionName                 | versionCode   | 产物名                                          |
| ------------------------ | --------------------------- | ------------- | ----------------------------------------------- |
| `ohos:bundle`，patch = 4 | `4.0.0-ohos-patch4`         | 40,000,504    | `ZCode-4.0.0-patch4-ohos-arm64-unsigned.hap`    |
| `ohos:bundle`，patch = 0 | `4.0.0`（基线，不带补丁号） | 40,000,000    | `ZCode-4.0.0-ohos-arm64-unsigned.hap`           |
| `ohos:run`（dev）        | `4.0.0-ohos-patch4-dev`     | 1,000,000,000 | 不产资产，包名 `…zcode.dev`、桌面名 `ZCode-dev` |

- **versionCode 公式**：`(major*10000 + minor*100 + patch) * 1000 + seq`；seq 取值 base/dev = 0、fix = N（1–499）、patch = 500+N（501–999）。
- **单调性**：`4.0.0-ohos-patch4` = 40,000,504 < `4.0.1` = 40,010,000，跨基线恒增；int32 范围内（major ≤ 214）。
- **约束**：core 的 minor/patch ≤ 99、`ohos.patch` ≤ 499（versionCode 编码上限）；越界时构建脚本直接报错并提示先升 core。
- **开发态**：`ohos:run` 不读也不改 `package.json`：versionName 取 `<versionName>-dev`，versionCode 固定 1,000,000,000（不随 patch 变化，保证同一身份内 dev 装机恒为升级）。

### tag 与发版

发版 tag 按 `v<versionName>` 命名（如 `v4.0.0-ohos-patch4`、`v4.0.0`），CI 只从 `package.json` 读版本、**不校验 tag**。排序规则（`compareOhosReleaseVersions`）用于更新检查：

1. 先比 semver 基线 `X.Y.Z`；
2. 基线相同比后缀等级：**base = dev(0) < fix(1) < patch(2)**；
3. 等级相同比数字（数值比较，`patch10 > patch7`，避免字典序错序）。

历史 tag 里的 `-ohos-fixN` / `-ohos-patchN` 仍能解析；不认识的 tag（如 `-dev`）按 semver 基线参与排序（`shared/ohosReleaseVersion.ts`）。

发版流程：

1. 改 `package.json` 的 `ohos.patch`（同步上游后改 `version`，补丁序号按需归 1）；
2. 写 `.github/release-notes/v<versionName>.md`；
3. 提交代码，打同名 tag，push 代码与 tag；
4. GitHub CI 被 tag 触发 → `pnpm ohos:bundle` → 产物名与安装包版本都来自 `package.json`。

产物名用 `ohosArtifactVersionFromTag()` 把 tag 转成 `4.0.0-patch4` 形式，与 tag 里 `-ohos-` 的位置解耦。

### 客户端当前版本

main 运行时从 `out/metadata/build-meta.json` 的 `ohosReleaseVersion` 读（`about.ts` 的 `readBuildMetadata()` 是现成模式），**不用 `app.getVersion()`**——OHOS 的 Electron 移植层对这个值的行为没验证过：实测返回 `0.0.0-no-git-tag-found`。`ohos:bundle` 把 `package.json` 派生的 tag（如 `v4.0.0-ohos-patch4`）写进该字段，本地无 tag 构建同样有真实版本；`ohos:run` 的 dev 构建不写（保持 null）。

值为 null（开发态）时更新检查直接禁用；调试想强制一个版本，用 `ZCODE_OHOS_UPDATE_DEV_VERSION`。

## 2 更新检查

| 项         | 值                                                                                                                                    |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| 数据源     | `GET https://api.github.com/repos/yuanbaobaoo/zcode-ohos/releases/latest`                                                             |
| 请求头     | `Accept: application/vnd.github+json` 加 `User-Agent`（GitHub API 必需）                                                              |
| 超时与上限 | 10s / 响应体 1MiB（对齐 forceUpdateGuard 的做法）                                                                                     |
| 节奏       | 启动查一次，之后轮询：窗口不可见 15 分钟、可见 2 分钟（复用 `AUTO_UPDATE_POLL_INTERVAL_MS` / `AUTO_UPDATE_VISIBLE_POLL_INTERVAL_MS`） |
| 字段映射   | `tag_name` → 版本，`body` → 更新日志 markdown，`published_at` → 发布日期，`html_url` → 「前往下载」目标                               |
| 判定       | `compareOhosReleaseTags(latestTag, 本地版本) > 0`（tag 版包装），且这个版本没被用户跳过                                               |
| 通道       | GitHub latest 只返回最新正式 release（自动排除 draft / prerelease），单通道；跳过记录存 `skippedElectronUpdateVersions["ohos"]`       |

### 状态与事件

所有者是 desktop main 的 `autoUpdater.ts`：

```
启动 → initAutoUpdater (production flavor)
 └─ OHOS 分支（替代 electron-updater 注册）
      ├─ 启动检查 + 15/2 分钟轮询，三级数据源依次降级：
      │    ① api.github.com /releases/latest（含更新日志）
      │    ② github.com /releases.atom（tag+日期，无日志正文）
      │    ③ gitcode.com 镜像 /info/refs?service=git-upload-pack（仅 tag 探测；
      │       git smart-http 纯协议无限流，镜像无 release 内容）
      │    所有源的跳转地址（htmlUrl）一律指向 GitHub release 页——镜像只做版本探测。
      │    ├─ 有新版且未跳过 → menuState = update-available
      │    │    { version, channel:"ohos", releaseNotes, externalDownload:true, downloadUrl }
      │    │    ├─ renderer 弹窗（复用 UpdateStatusDialog，仅 before-download 相位）
      │    │    │    「前往下载」→ IPC DownloadUpdate → main shell.openExternal 打开系统默认浏览器
      │    │    │    「跳过此版本」→ IPC SkipUpdateVersion → settings["ohos"] = tag
      │    │    └─ 打开成功 → 广播 idle（弹窗收口，入口消失）
      │    ├─ 无新版 → idle；手动检查回 up-to-date
      │    └─ 三源全失败：轮询仅 warn 日志（静默）；手动检查回 UpdateCheckResult error
      └─ 永不进入 download-progress / update-downloaded / quitAndInstall（OHOS 无自更新）
```

互斥复用现有的 `checkForUpdatesInFlight` / generation 机制，轮询只在 idle 或 update-available 态进入。

顺带记一条上游行为：electron-updater 的 Linux 系统包路径（AppImage 之外的 deb / 原生通道）会用 `sudo -n -v` 探授权，这是 v4.0.0 新增的。该调用在鸿蒙上会触发 main 的 libuv spawn 崩溃，所以 `isLinuxSystemPackageUpdate()` 里加了 `isOhosRuntime()` 短路；它本来还要求 `app.isPackaged`（OHOS 恒 false），两道检查之后不可达。

### 真机实证的平台事实（HAD-W32 / HarmonyOS 7）

1. **net.request 只认单参 options 形式**。写成 `net.request(url, {headers})` 会触发 `TypeError: "listener" argument must be function`；必须写成 `net.request({url, headers, session})`。
2. **更新请求必须直连**。main 从用户 zsh 环境（登录快照）拿到代理变量后，Chromium net 栈经代理访问 api.github.com 会被 404 拒绝；改用独立 partition 的 direct session（`setProxy({mode:"direct"})`）走 TUN 直连就正常。
3. **api.github.com 的匿名配额常态超限**。代理共享出口 IP，每小时 60 次的配额基本恒为 403 `rate limit exceeded`，所以常态路径是降级到 `github.com/.../releases.atom`：网页端点没有 API 限额，取首个 entry 的 tag 和时间，无更新日志正文。本仓库 CI 从不发 prerelease，首 entry 和 latest 语义一致。
4. **GitHub 整站不可达时用镜像兜底**。GitCode 镜像（gitcode.com/yuanbaobaoo/zcode-ohos）只有 tag 没有 release；它的 Gitee 风格 API 匿名配额不可靠（429），tags 页面是 SPA 空壳；可靠的探测端点是 git smart-http 公告 `/.git/info/refs?service=git-upload-pack`（纯协议、无限流，含全部 refs/tags，注解 tag 的 `^{}` peeled 行要跳过）。镜像只用来探版本，弹窗跳转和下载仍然走 GitHub。
5. **外链统一用系统浏览器**。`shell.openExternal` 拉起默认浏览器，「前往下载」「问题上报（GitHub issues）」都走 `platform.openExternal` → main `shell.openExternal`，不用应用内窗口承载外部网站。

## 3 与桌面更新流的差异

| 能力                  | Win / mac / Linux                    | OHOS                                             |
| --------------------- | ------------------------------------ | ------------------------------------------------ |
| 查询源                | zcode.z.ai manifest（YAML）          | GitHub latest API，失败降级 atom                 |
| stable / preview 通道 | 设置项 + API 参数                    | 没有（单通道），设置项隐藏                       |
| 自动下载              | `autoDownloadAndInstallUpdates` 设置 | 不适用，设置项隐藏                               |
| 下载安装              | 应用内下载 → 重启安装                | 系统浏览器打开发布页，用户手动装                 |
| 强更 gate             | client/configs 的 minimalVersion     | **跳过**（官方阈值指上游桌面版，对 OHOS 没意义） |

## 4 验收场景

| 场景         | 预期                                                                                                                                                                                                | 状态                                                        |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| 版本同步     | CI 打 tag 构建后，`hdc-direct shell "bm dump -n io.github.yuanbaobaoo.zcode"` 的 versionName 等于 tag 版本，versionCode 按公式递增                                                                  | 已验证：v3.14.3-ohos-patch5 → 3.14.3-ohos-patch5 / 31403505 |
| 发现更新     | 真机装旧 tag 版本，启动或手动「检查更新」，弹窗显示新版本号与日期；点「前往下载」由系统浏览器打开 release 页，弹窗收口、更新入口消失                                                                | 已验证：patch5 检出 patch7 全链路                           |
| 跳过版本     | 点「跳过此版本」后，轮询不再提示该版本；手动检查清除跳过记录后重新可见                                                                                                                              | —                                                           |
| 已是最新     | 装最新 tag，手动检查提示已是最新                                                                                                                                                                    | —                                                           |
| 失败韧性     | 断网时轮询静默（只记日志），手动检查弹错误提示，应用功能不受影响                                                                                                                                    | —                                                           |
| 设置隐藏     | 设置 → 常规里没有「接受提前收到预览版更新」「自动下载并安装更新」；更新弹窗没有「以后自动下载并安装更新」勾选框                                                                                     | —                                                           |
| dev 装机版本 | `ohos:run` 全量装机的 versionName 带 `-dev`、versionCode 是 1e9（同一身份内覆盖安装不受版本比较阻碍）。dev 包是独立 bundleName（`.dev`，见 [impl-08](impl-08-开发包与数据根.md)），和正式包互不覆盖 | —                                                           |

## 5 帮助菜单与 About 定制

帮助入口（问号菜单）和 About 弹窗按 zcode-ohos 的产品形态定制：

| 入口             | 行为                                                                           |
| ---------------- | ------------------------------------------------------------------------------ |
| 用户社群         | 不提供（上游社群渠道和 zcode-ohos 无关）                                       |
| 给产品提需求     | 不提供（站内反馈表单指向上游渠道）                                             |
| 问题上报         | `openExternal` 用系统浏览器打开 GitHub issues（常量 `OHOS_GITHUB_ISSUES_URL`） |
| 前往下载（更新） | 同一条链路，`shell.openExternal` 打开 release 页（见 §2「真机实证」第 5 条）   |

About 弹窗（`about.ts` / `aboutWindow.ts`）三条规则：

1. **版本与 HAP 的 versionName 同源**：`resolveOhosAboutVersion(buildMeta)` 优先取 `ohosReleaseVersion`（tag 构建去掉 `v` 前缀），开发态（null）回退 `0.0.0-dev`。
2. **不显示版权行**：版权声明指向上游主体，zcode-ohos 不展示。
3. **仓库行**：meta 区展示 `Github：<仓库地址>`（`OHOS_GITHUB_REPO_URL`，中英文都显示）。前缀和地址各占一行，地址用 `white-space: nowrap` 强制单行；卡片宽度 `ABOUT_DIALOG_WIDTH`（320px）按地址在 13px 下的实测字宽（SF Pro 约 273px、HarmonyOS Sans 约 260px）加上内容区余量反推，`BrowserWindow` 直接用同一常量。验收：`help-menu-about.test.ts` 读真实窗口里 `.github-link` 的 `getClientRects().length`，必须为 1。

图标另有一条：HAP 打包时会把 `build/icon.png` staged 到 resources 根，而 OHOS 上 `app.isPackaged` 恒 false，所以 About 与窗口图标改用 `isOhosRuntime()` 选择 packaged 路径。
