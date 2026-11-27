import { UIAbility } from '@kit.AbilityKit';
import { window } from '@kit.ArkUI';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { ComputerControlService } from 'cua';

const TAG: string = 'CuaHelperAbility';

// CUA 独立进程宿主（impl-06）：process=":cua"。
// 只初始化文件桥与 TYPE_FLOAT 指针；窗口创建后立即最小化，避免抢前台。
export default class CuaHelperAbility extends UIAbility {
  onCreate(): void {
    hilog.info(0x0000, TAG, 'onCreate');
    ComputerControlService.getInstance().init(this.context);
  }

  onWindowStageCreate(windowStage: window.WindowStage): void {
    try {
      windowStage.getMainWindowSync().minimize();
    } catch (err) {
      hilog.warn(0x0000, TAG, 'minimize helper window failed: %{public}s', JSON.stringify(err));
    }
  }

  onDestroy(): void {
    hilog.info(0x0000, TAG, 'onDestroy');
    ComputerControlService.getInstance().dispose();
  }
}
