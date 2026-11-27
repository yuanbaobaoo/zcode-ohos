# CUA 独立内部模块（OHOS）

状态：已实现并真机验证（2026-11-27）。

## 1. 目标

把 ArkTS CUA 执行端从 entry HAP 中拆出，形成独立维护的内部 HAR：

- 代码边界清晰：输入、截图、文件桥、指针归 CUA 模块；
- entry 只保留 HAP 必需项：manifest、权限、ability/page 注册、启动适配；
- 运行时仍由 `:cua` 进程隔离，由 `CuaHelperAbility` 承载；
- Node 侧 `packages/zcode-cua` 继续独立，ArkTS 与 Node 共享桥协议。

## 2. 模块结构

```text
packages/desktop/ohos/
  cua/                         # HAR，CUA 执行端
    Index.ets                  # 公共入口
    src/main/ets/
      computerControl/
        ComputerControlService.ets
      ui/CuaCursorOverlay.ets
    src/main/resources/base/media/agent_cursor.png
  entry/                       # HAP，薄适配
    ets/cuahelper/CuaHelperAbility.ets
    ets/pages/CursorOverlay.ets
  web_engine/                  # Electron/Chromium
```

entry 依赖：

```json
"cua": "file:../cua"
```

根 `build-profile.json5` 注册 `cua` 模块；新增依赖后执行
`ohpm install` 生成 entry/oh_modules/cua。

## 3. 边界

CUA HAR：

- 只依赖系统 Kit 和自身资源；
- 不 import `EntryAbility`、workspace、项目/会话 UI、Electron renderer；
- 公开 `ComputerControlService`、`CuaCursorOverlay`。

entry：

- `CuaHelperAbility` 只做 `:cua` 生命周期适配；
- `CursorOverlay` 只做 `@Entry` 页面壳；
- 权限、ability、process 声明仍在 entry `module.json5`。

## 4. 权限

本次同时移除：

- `ohos.permission.FLOAT_VIEW`
- `ohos.permission.ACCESS_VIRTUAL_SCREEN`
- `VirtualScreenSession`、`FloatView` 页面、Node 侧虚拟屏分支

虚拟屏代码已删除，不再保留入口。

保留：

- `SYSTEM_FLOAT_WINDOW`：Agent 指针 `TYPE_FLOAT`；
- `CONTROL_DEVICE`：输入注入；
- `CUSTOM_SCREEN_CAPTURE`：截图；
- 文件/网络/沙箱等产品权限。

## 5. 验证

```text
pnpm ohos:run -- --build → BUILD SUCCESSFUL / install bundle successfully
HAP module.json: FLOAT_VIEW / ACCESS_VIRTUAL_SCREEN absent
ps: o.zcode.dev:cua
move 1000 600 → {"done":true}
物理屏 1000,600 可见蓝色 Agent 指针
```
