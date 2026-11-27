// Copyright (c) 2024 Huawei Device Co., Ltd. All rights reserved.
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import window from '@ohos.window';
import Want from '@ohos.app.ability.Want';
import AbilityConstant from '@ohos.app.ability.AbilityConstant';
import { Configuration } from '@ohos.app.ability.Configuration';
import { BusinessError } from '@ohos.base';
import { abilityAccessCtrl, bundleManager, Permissions } from '@kit.AbilityKit';
import notificationManager from '@ohos.notificationManager';
import { hilog } from '@kit.PerformanceAnalysisKit';
import fs from '@ohos.file.fs';
import ConfigurationConstant from '@ohos.app.ability.ConfigurationConstant';

import { WebAbility } from 'web_engine';
import { ComputerControlService } from 'cua';

const TAG: string = 'EntryAbility';

// 用户全盘访问只能检测状态 + 拉起系统面板，启动路径不主动弹窗；入口见 spec 08。
const FULL_DISK_PERMISSION: Permissions = 'ohos.permission.ACCESS_USER_FULL_DISK';
const FULL_DISK_STATE_FILENAME: string = 'full-disk-access.json';
// 「去开启」请求文件：iframe/window.open 自定义 scheme 在 OHOS Electron 静默失败
// （真机实证，不进外部协议分发），改由 main 落此文件、本 ability 前台轮询消费（spec 08）。
const FULL_DISK_REQUEST_FILENAME: string = 'full-disk-access.request';
// 前台轮询间隔：请求文件消费延迟上限，肉眼近似即时。
const FULL_DISK_POLL_INTERVAL_MS: number = 1000;

// main 进程写入的主题桥文件结构（desktopOhosWindowTheme.ts，spec 07）。
interface WindowThemeBridge {
  theme?: string;
}

const WINDOW_THEME_CLOSE_WRITE_EVENT: number = 0x8;

// 授权状态桥文件结构：main 读取并 watch（spec 08）。ArkTS 要求对象字面量有显式类型。
interface FullDiskGrantState {
  granted: boolean;
  updatedAt: number;
}


// 启动时按应用主题声明系统栏深浅（读取 main 经沙箱桥写入的文件，spec 07）。
function applyWindowThemeFromBridge(context: Context): void {
  try {
    const bridgePath = `${context.filesDir}/window-theme.json`;
    if (!fs.accessSync(bridgePath)) {
      return;
    }
    const bridge: WindowThemeBridge = JSON.parse(fs.readTextSync(bridgePath));
    const colorMode = bridge.theme === 'dark'
      ? ConfigurationConstant.ColorMode.COLOR_MODE_DARK
      : bridge.theme === 'light'
        ? ConfigurationConstant.ColorMode.COLOR_MODE_LIGHT
        : ConfigurationConstant.ColorMode.COLOR_MODE_NOT_SET;
    context.getApplicationContext().setColorMode(colorMode);
    hilog.info(0x0000, TAG, 'apply window theme: %{public}s, colorMode: %{public}d',
      bridge.theme, colorMode);
  } catch (err) {
    hilog.warn(0x0000, TAG, 'read window-theme bridge failed: %{public}s', JSON.stringify(err));
  }
}

export default class EntryAbility extends WebAbility {
  private fullDiskRequestTimer: number = -1;
  private windowThemeWatcher: fs.Watcher | undefined = undefined;
  private cuaStartWatcher: fs.Watcher | undefined = undefined;
  private atManager: abilityAccessCtrl.AtManager = abilityAccessCtrl.createAtManager();
  private fullDiskTokenId: number = -1;
  // undefined=尚未探测：首查也落盘（冷启动即写初始状态）。
  private lastFullDiskGranted: boolean | undefined = undefined;

  onConfigurationUpdate(config: Configuration) {
    super.onConfigurationUpdate(config);
  }

  onCreate(want: Want, launchParam: AbilityConstant.LaunchParam) {
    super.onCreate(want, launchParam);
    this.startWindowThemeWatcher();
    applyWindowThemeFromBridge(this.context);
    // CUA 独立 Helper（spec 13）：桥/指针归 :cua 进程；主进程只负责启动和按需唤醒它。
    this.startCuaHelper();
    this.startCuaRequestWatcher();
    // 自检钩子（spec 15 M3 排查）：`aa start ... --ps zcode.selftest capture|launch:<bundle>`。
    // 无该参数时零副作用；有它时把"取屏 / 拉起"的每一步打到 hilog，供宿主侧免模型取证。
    this.runSelfTestIfRequested(want);
  }

  private runSelfTestIfRequested(want: Want): void {
    const raw = want.parameters?.['zcode.selftest'];
    if (typeof raw !== 'string' || raw.length === 0) {
      return;
    }
    const service = ComputerControlService.getInstance();
    hilog.info(0x0000, TAG, 'selftest requested: %{public}s', raw);
    if (raw === 'perm') {
      // onCreate 阶段 ability 尚未前台，user_grant 弹窗会被系统忽略；延迟到窗口就绪后再请求。
      setTimeout((): void => {
        service.runPermissionSelfTest().catch((err: Error) => {
          hilog.error(0x0000, TAG, 'selftest perm threw: %{public}s', err.message ?? String(err));
        });
      }, 4000);
      return;
    }
    if (raw === 'control') {
      setTimeout((): void => {
        service.runControlPermissionSelfTest().catch((err: Error) => {
          hilog.error(0x0000, TAG, 'selftest control threw: %{public}s', err.message ?? String(err));
        });
      }, 4000);
      return;
    }
    if (raw === 'record') {
      service.runRecordSelfTest().catch((err: Error) => {
        hilog.error(0x0000, TAG, 'selftest record threw: %{public}s', err.message ?? String(err));
      });
      return;
    }
    if (raw === 'screenshot') {
      service.runScreenshotSelfTest().catch((err: Error) => {
        hilog.error(0x0000, TAG, 'selftest screenshot threw: %{public}s', err.message ?? String(err));
      });
      return;
    }
    if (raw.startsWith('launch:')) {
      const bundleName = raw.slice('launch:'.length);
      service.runLaunchSelfTest(bundleName).catch((err: Error) => {
        hilog.error(0x0000, TAG, 'selftest launch threw: %{public}s', err.message ?? String(err));
      });
      return;
    }
    hilog.warn(0x0000, TAG, 'unknown selftest kind: %{public}s', raw);
  }

  private cuaStartRequestPath(): string {
    return `${this.context.filesDir}/computer-control/start.request`;
  }

  private startCuaRequestWatcher(): void {
    const dir = `${this.context.filesDir}/computer-control`;
    try {
      if (!fs.accessSync(dir)) {
        fs.mkdirSync(dir, true);
      }
      this.cuaStartWatcher = fs.createWatcher(dir, 0x8, (): void => {
        this.consumeCuaStartRequest();
      });
      this.cuaStartWatcher.start();
      this.consumeCuaStartRequest();
    } catch (err) {
      hilog.warn(0x0000, TAG, 'watch CUA start request failed: %{public}s', JSON.stringify(err));
    }
  }

  private consumeCuaStartRequest(): void {
    const request = this.cuaStartRequestPath();
    try {
      if (!fs.accessSync(request)) {
        return;
      }
      fs.unlinkSync(request);
      hilog.info(0x0000, TAG, 'CUA start request consumed');
      this.startCuaHelper();
    } catch (err) {
      hilog.warn(0x0000, TAG, 'consume CUA start request failed: %{public}s', JSON.stringify(err));
    }
  }

  private startCuaHelper(): void {
    const want: Want = {
      bundleName: this.context.abilityInfo.bundleName,
      abilityName: 'CuaHelperAbility',
    };
    this.context.startAbility(want).then((): void => {
      hilog.info(0x0000, TAG, 'CuaHelperAbility start requested');
    }).catch((err: BusinessError): void => {
      hilog.error(0x0000, TAG, 'CuaHelperAbility start failed: %{public}s', JSON.stringify(err));
    });
  }

  async onDestroy(): Promise<void> {
    try {
      this.cuaStartWatcher?.stop();
    } catch (err) {
      // watcher 可能已停止
    }
    this.cuaStartWatcher = undefined;
    ComputerControlService.getInstance().dispose();
    this.stopWindowThemeWatcher();
    await this.cancelAppNotificationsOnQuit();
    await super.onDestroy();
  }

  // Electron 的 will-quit 在 OHOS 不执行（关窗后进程由系统直接终结，process exit 钩子
  // 不跑，2026-11-06 实证）；任务通知归系统通知服务所有、不随进程消亡，滞留的顶部栏
  // 图标点击还会复活应用。onDestroy 是系统保证的清理挂点（spec 02）。
  private async cancelAppNotificationsOnQuit(): Promise<void> {
    try {
      await notificationManager.cancelAll();
    } catch (err) {
      hilog.warn(0x0000, TAG, 'cancel notifications on destroy failed: %{public}s', JSON.stringify(err));
    }
  }

  private startWindowThemeWatcher(): void {
    try {
      // 运行期主题只经桥文件通知 ArkTS；写入关闭后再读取，避免消费半截 JSON。
      this.windowThemeWatcher = fs.createWatcher(`${this.context.filesDir}/window-theme.json`,
        WINDOW_THEME_CLOSE_WRITE_EVENT, () => applyWindowThemeFromBridge(this.context));
      this.windowThemeWatcher.start();
    } catch (err) {
      hilog.warn(0x0000, TAG, 'watch window-theme bridge failed: %{public}s', JSON.stringify(err));
    }
  }

  private stopWindowThemeWatcher(): void {
    const watcher = this.windowThemeWatcher;
    this.windowThemeWatcher = undefined;
    try {
      watcher?.stop();
    } catch (err) {
      hilog.warn(0x0000, TAG, 'stop window-theme watcher failed: %{public}s', JSON.stringify(err));
    }
  }

  // 与厂商 v40 参考工程对齐（web_engine 源码不消费该方法，疑为厂商占位防御）。
  protected isAppEntry(): boolean {
    return true;
  }

  onWindowStageCreate(windowStage: window.WindowStage) {
    super.onWindowStageCreate(windowStage);
    windowStage.getMainWindow().then(async (): Promise<void> => {
      // v40 启动期 resizeAsync 会让 XComponent 黑屏，先停用；碰一碰注册需在主页加载后。
      this.refreshFullDiskGrantState();
      // 状态栏托盘由 Electron Tray 统一提供（spec 02 §22）。ArkTS 侧再 addToStatusBar 会
      // 覆盖端口的 tray item：图标还在，但 Tray 的 click/context menu 永远收不到（真机实证）。
      // 关闭驻留、托盘菜单、点击恢复都走 main 的 createDesktopTray。
      // 截屏权限状态（spec 15 M3+）：只在启动日志记录；缺权限时由首次截屏的 201 分支
      // 打开系统设置（PC 上 requestPermissionsFromUser 会秒拒，真机实证）。
      ComputerControlService.getInstance().checkScreenCapturePermission();
    });
    this.startFullDiskRequestPoll();
  }

  onForeground() {
    super.onForeground();
    // PC 上该回调不保证触发（窗口覆盖不走生命周期），状态回流主要靠轮询；这里兜底一次。
    this.refreshFullDiskGrantState();
    this.startFullDiskRequestPoll();
  }

  onBackground() {
    this.stopFullDiskRequestPoll();
    super.onBackground();
  }

  // PC 上窗口覆盖/切回不触发 onForeground/onBackground（真机实证），授权变化只能靠
  // 轮询发现：1s tick 同步查状态，值变化才写桥文件（main watch → renderer 刷新）。
  private queryFullDiskGrantedSync(): boolean {
    try {
      if (this.fullDiskTokenId === -1) {
        const bundleInfo: bundleManager.BundleInfo =
          bundleManager.getBundleInfoForSelfSync(bundleManager.BundleFlag.GET_BUNDLE_INFO_WITH_APPLICATION);
        this.fullDiskTokenId = bundleInfo.appInfo.accessTokenId;
      }
      const status: abilityAccessCtrl.GrantStatus =
        this.atManager.checkAccessTokenSync(this.fullDiskTokenId, FULL_DISK_PERMISSION);
      return status === abilityAccessCtrl.GrantStatus.PERMISSION_GRANTED;
    } catch (err) {
      hilog.warn(0x0000, TAG, 'query full-disk state failed: %{public}s',
        (err as BusinessError)?.message ?? JSON.stringify(err));
      return false;
    }
  }

  private writeFullDiskGrantState(granted: boolean): void {
    try {
      const state: FullDiskGrantState = {
        granted: granted,
        updatedAt: Date.now(),
      };
      // @ohos.file.fs 无 writeTextSync（读有 readTextSync，写必须 fd）。
      const stateFile: fs.File = fs.openSync(`${this.context.filesDir}/${FULL_DISK_STATE_FILENAME}`,
        fs.OpenMode.READ_WRITE | fs.OpenMode.CREATE | fs.OpenMode.TRUNC);
      fs.writeSync(stateFile.fd, JSON.stringify(state));
      fs.closeSync(stateFile);
      this.lastFullDiskGranted = granted;
    } catch (err) {
      hilog.warn(0x0000, TAG, 'write full-disk state failed: %{public}s',
        (err as BusinessError)?.message ?? JSON.stringify(err));
    }
  }

  private startFullDiskRequestPoll(): void {
    if (this.fullDiskRequestTimer !== -1) {
      return;
    }
    this.fullDiskRequestTimer = setInterval((): void => {
      this.refreshFullDiskGrantState();
      this.consumeFullDiskAccessRequest();
    }, FULL_DISK_POLL_INTERVAL_MS);
  }

  private stopFullDiskRequestPoll(): void {
    if (this.fullDiskRequestTimer !== -1) {
      clearInterval(this.fullDiskRequestTimer);
      this.fullDiskRequestTimer = -1;
    }
  }

  private refreshFullDiskGrantState(): void {
    const granted: boolean = this.queryFullDiskGrantedSync();
    if (granted !== this.lastFullDiskGranted) {
      this.writeFullDiskGrantState(granted);
    }
  }

  private consumeFullDiskAccessRequest(): void {
    try {
      const reqPath = `${this.context.filesDir}/${FULL_DISK_REQUEST_FILENAME}`;
      if (!fs.accessSync(reqPath)) {
        return;
      }
      fs.unlinkSync(reqPath);
      this.openFullDiskAccessPanel();
    } catch (err) {
      hilog.warn(0x0000, TAG, 'consume full-disk request failed: %{public}s',
        (err as BusinessError)?.message ?? JSON.stringify(err));
    }
  }

  private openFullDiskAccessPanel(): void {
    // manual_settings 权限的正确入口是 openPermissionOnSetting（API 22+，直接打开该权限的
    // 系统设置页）。requestPermissionOnSetting 只接受 user_grant 且被撤销的权限，传
    // manual_settings 必报 12100014（SDK @ohos.abilityAccessCtrl.d.ts），不能用它。
    const fallback = (reason: string): void => {
      hilog.warn(0x0000, TAG, 'openPermissionOnSetting unavailable: %{public}s', reason);
      this.context.startAbility({
        bundleName: 'com.huawei.hmos.settings',
        abilityName: 'com.huawei.hmos.settings.MainAbility',
        uri: 'application_info_entry',
        // 包名取运行时 applicationInfo.name（即 app.json5 的 bundleName），不写死字面量。
        parameters: { pushParams: this.context.applicationInfo.name },
      }).catch((settingsErr: BusinessError): void => {
        hilog.error(0x0000, TAG, 'jump to app settings failed: %{public}s',
          JSON.stringify(settingsErr));
      });
    };
    try {
      this.atManager.openPermissionOnSetting(this.context, FULL_DISK_PERMISSION)
        .then((result: abilityAccessCtrl.SelectedResult): void => {
          hilog.info(0x0000, TAG, 'ACCESS_USER_FULL_DISK setting result: %{public}s',
            JSON.stringify(result));
          this.refreshFullDiskGrantState();
        })
        .catch((err: BusinessError): void => {
          fallback(`code=${err.code}`);
        });
    } catch (err) {
      fallback(JSON.stringify(err));
    }
  }

  onWindowStageDestroy() {
    this.stopFullDiskRequestPoll();
    super.onWindowStageDestroy();
  }
};
