# 真屏 CUA 与虚拟鼠标（OHOS）

> 状态：2026-11-27 设计记录。虚拟桌面（方案 A）暂搁置，等华为开放系统级扩展屏权限。

## 1. 目标调整

- CUA 不再依赖虚拟屏：直接在当前可用屏幕（display 0）上截图、点击、输入。
- 用户必须能看到 Agent 的指针位置/点击反馈，避免“黑箱操作”。
- 不要求虚拟桌面、不要求同一用户扩展屏；现有虚拟屏代码保留，仅作为可选隔离模式。

## 2. 现状

- 真屏截图：公开 `@ohos.screenshot.capture({ displayId: 0 })` 可用。
- 真屏输入：`inputEventClient` 的 MouseController moveTo/press/release(displayId=0) 可用。
- 真屏无系统指针：真机截图在注入 move 后看不到鼠标指针（2026-11-27 验证），因此需要虚拟指针。
- 虚拟屏的指针是 FloatView 里的 `Text('➤')`，只存在于虚拟屏预览，不覆盖真屏。

## 3. 虚拟指针方案

### 3.1 首选：全局 TYPE_FLOAT 透明覆盖层

- `window.createWindow({ type: WindowType.TYPE_FLOAT, ... })` 创建透明、无边框、点击穿透的覆盖层；
- 用 `moveWindowTo(x, y)` 跟随 Agent 的 move/click 坐标；
- 用 `setWindowFocusable(false)`、`setWindowTouchable(false)` 保证不抢焦点、不拦截输入；
- 点击时在覆盖层绘制脉冲/圆圈，约 300ms 后恢复箭头；
- 需要 `ohos.permission.SYSTEM_FLOAT_WINDOW`（system_basic），当前三方 HAP 未验证；若 201，则此方案不可用。

### 3.2 次选：把指针画进截图

- CUA 每次 `screenshot` 返回前，把最后一次 move/click 坐标画成箭头/圆圈；
- 优点：不需要系统覆盖层权限；缺点：用户只能在下一次截图里看到，不是实时桌面指针。

### 3.3 备选：FloatView 指示器

- 用现有 `FloatViewController` 创建一个小的状态窗，显示“Agent 正在点击 (x,y)”；
- FloatViewController 没有 move API，不能精确跟随坐标；只能作为状态提示，不作为指针。

### 3.4 拒绝方案

- 在 ZCode 主窗口内画指针：只覆盖 ZCode，无法提示其他应用上的点击；
- 用普通应用窗口做覆盖层：会抢焦点/拦截输入。

## 4. 验收

- 真屏启动 CUA 后，执行 move 能在用户屏幕上看到指针移动到目标坐标；
- 点击时出现可见的点击反馈；
- 指针不抢焦点、不拦截用户输入；
- 关闭 CUA 后指针窗口销毁；
- 截图与坐标使用同一坐标系（display 0 px；高密度屏需按 density 换算）。

## 5. 状态（2026-11-27）

- 真屏 CUA 默认已落地：`get_app_state` 不再自动建虚拟屏，默认 display 0。
- 实时指针已落地：
  - `window.createWindow(TYPE_FLOAT)` 创建透明、无焦点、点击穿透的 48×48 覆盖层；
  - `moveWindowTo(x-8,y-8)` 跟随 CUA move；
  - `button_down` 触发 AppStorage `agentCursorPulse`，页面放大 160ms；
  - 每次 move/click 重置 20s idle timer（对齐上游 activity lease），超时自动销毁；
  - `reset` / `closeSession` / `dispose` 销毁窗口；
  - `virtual_screen_start` 默认拒绝，必须显式 `allowVirtual: true`，防止 Agent 习惯性隔离桌面。
  - 图标直接从本机 Mac CUA 的 `ax_native.node` 调用
    `ghostRenderPng("default",128,128)` 离屏渲染出原始 PNG，
    保存为 `resources/base/media/agent_cursor.png`；鸿蒙用同一张 42pt 资源，
    不再用文字/Lucide 近似图。
  - 真机验证：`move 800 500` 后物理屏截图在 `(800,500)` 可见红色箭头。
- ACL 关键：`devecocli signature generate --force --product dev` 生成的
  `dev_ohos_*.p7b` 的 `allowed-acls` 包含 `SYSTEM_FLOAT_WINDOW`；
  `app.json5` 的 bundleName 必须与 dev Profile 的 bundle-name 一致
  （当前为 `io.github.yuanbaobaoo.zcode.dev`），否则 SignHap 报 bundleName mismatch。
- 截图内指针仍在：`captureScreen` 编码前画白色环 + 中心点，结果带
  `cursor:{x,y,clicked}`，作为记录/回放辅助。
- 真屏 3120×2080 截图缩到 1280 宽、JPEG quality 60：单帧约 100KB，
  避免 Node 桥/Agent 连续观察卡住；模型坐标是图片坐标，exec 带
  `coordSpace:"image"`，由 ArkTS 按 `display_width / width` 还原到显示坐标。
- 仍待办：点击脉冲的视觉回归；`stop()` 后确认窗口销毁的自动化断言。

## 5.1 真机验证（2026-11-27）

```text
move 800 500 → TYPE_FLOAT window id=736 / 48×48 / x=800 y=500
物理屏截图 (3120×2080) 在 (800,500) 可见红色箭头
```

## 6. 待办

- 若拿到 SYSTEM_FLOAT_WINDOW ACL，实现 3.1 的实时覆盖层；
- 截图指针样式按品牌色调整，并在 CUA skill 中说明“截图里会看到 Agent 指针”。
