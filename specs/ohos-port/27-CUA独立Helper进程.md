# CUA 独立 Helper 进程（OHOS）

状态：已实现并真机验证（2026-11-27）。Helper 运行在 `:cua` 进程，
stop/reset 退出，start.request 自动拉起。执行端代码已拆入独立 HAR，
见 `28-CUA独立模块.md`。

## 1. 上游事实

Mac/Windows 的 CUA 是独立 Helper 进程：

- 文件桥/RPC 与 app 分离；
- ghost cursor 窗口归 Helper；
- turn-ended / session-closed 直接结束 Helper；
- 20s activity lease 只是兜底。

鸿蒙要跟随上游，必须让执行端拥有独立进程和生命周期，而不是让 app 进程里的
`TYPE_FLOAT` 子窗口靠 idle 回收。

## 2. 方案 A：隐藏 UIAbility（推荐）

新增 `CuaHelperAbility`：

```json
{
  "name": "CuaHelperAbility",
  "srcEntry": "./ets/cuahelper/CuaHelperAbility.ets",
  "launchType": "singleton",
  "excludeFromMissions": true,
  "removeMissionAfterTerminate": true,
  "exported": false,
  "process": ":cua"
}
```

职责：

- 在 `:cua` 进程启动 `ComputerControlService` 文件桥；
- 持有真屏指针 `TYPE_FLOAT` 窗口；
- 输入注入、截图、虚拟屏；
- 收到 `shutdown` 或 CUA stop 后 `terminateSelf()`。

主进程职责：

- Agent/node_repl 仍调用同一个文件桥；
- 不再创建 `ComputerControlService`；
- CUA 首调前通过 Want 启动 Helper，并等待 `status.json` ready。

## 3. 生命周期（已实现）

```text
Agent start
  → 主进程 startAbility(CuaHelperAbility)
  → Helper ready / token.json
  → CUA 动作
  → Agent stop / turn end
  → Helper shutdown → terminateSelf → 窗口随进程销毁
```

兜底与已验证行为：

- reset/stop 后 Helper 删除 token/status，100ms 后 `terminateSelf()`；
- Node 调 `ensureBridgeToken` 时写 `start.request`；
- 主进程 EntryAbility watcher 消费请求并拉起 `:cua`；
- Helper 20s 无动作只隐藏指针，不误退出；
- 主进程异常退出时随 app 一起清理。

真机验证：

```text
reset → CuaHelperAbility: onDestroy → :cua 进程消失
start.request → EntryAbility start requested → :cua onCreate → bridge ready
```

## 4. 风险

- `UIAbility` 隐藏启动可能被系统限制后台创建窗口；需真机验证
  `window.createWindow(TYPE_FLOAT)` 在无前台 page 的 UIAbility 中可用。
- 文件桥目录同一 app sandbox，跨进程可访问。
- ACL/签名沿用同一 bundle。
- 未验证前不删除主进程现有 CUA 路径，先双轨开关。

## 5. 验收

1. `ps` 能看到 `:cua` 独立进程；
2. stop 后进程消失，指针消失；
3. 主进程不创建 `zcode-agent-cursor` 窗口；
4. 同一真机场景（点击任务栏搜索框 → 输入 WLAN → 截图 → stop）通过。
