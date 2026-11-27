// OHOS Computer Use producer（impl-06）：闭源 Helper 的鸿蒙等价物。
// 语义全部收在本文件——14 工具映射、op 编排、键表；ArkTS 侧（entry/computerControl）
// 只按白名单解释 op 列表。桥协议与时序见 specs/ohos-port/impl/impl-06 D2。
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// host/agent 进程视角的桥目录；ArkTS 侧为 context.filesDir/computer-control（同一文件，
// impl-05 双视图先例）。
export const OHOS_COMPUTER_CONTROL_BRIDGE_DIR =
  "/data/storage/el2/base/haps/zcode/files/computer-control";

const TOKEN_FILE = "token.json";
const STATUS_FILE = "status.json";
// 截图子通道（main 进程 desktopCapturer 拥有，impl-06）：req/res/shot 三类文件。
const CMD_PREFIX = "cmd-";
const ACK_PREFIX = "ack-";
const DEFAULT_BRIDGE_TIMEOUT_MS = 10_000;
const POLL_INTERVAL_MS = 25;
// op 数量与文本长度上限：桥命令面保持有界（impl-06 D6）。
const MAX_OPS_PER_COMMAND = 500;
const MAX_TEXT_LENGTH = 5000;
// 滚轮一页折算的轴步数（inputEventClient 轴单位未在文档中定义，真机校准值，impl-06 D4）。
const WHEEL_NOTCHES_PER_PAGE = 3;

// 截图通道的会话级状态缓存：request_access 报告用。
const captureState = { last: undefined };
// 真屏截图可能被 ArkTS 缩到 1280 宽；模型坐标基于图片，注入前要乘回显示坐标。
const shotCoordinateScale = { x: 1, y: 1 };

function updateShotCoordinateScale(shot) {
  const width = Number(shot?.width);
  const height = Number(shot?.height);
  const displayWidth = Number(shot?.display_width);
  const displayHeight = Number(shot?.display_height);
  if (width > 0 && height > 0 && displayWidth > 0 && displayHeight > 0) {
    shotCoordinateScale.x = displayWidth / width;
    shotCoordinateScale.y = displayHeight / height;
  } else {
    shotCoordinateScale.x = 1;
    shotCoordinateScale.y = 1;
  }
}

function scalePoint(point) {
  return {
    x: Math.round(point.x * shotCoordinateScale.x),
    y: Math.round(point.y * shotCoordinateScale.y),
  };
}

// 公开 SDK 没有 bundle 枚举 API（getAllBundleInfo 不存在，queryAbilityInfo 需系统权限）。
// 这里列出真机已确认的启动入口，仅作为“可拉起候选”，不冒充完整应用列表。
const CURATED_APPS = [
  { name: "Default Browser", bundle_id: "com.huawei.hmos.browser" },
  { name: "Chromium", bundle_id: "com.huawei.ohos_chromium" },
  { name: "Settings", bundle_id: "com.huawei.hmos.settings", ability: "com.huawei.hmos.settings.MainAbility" },
  { name: "Files", bundle_id: "com.huawei.hmos.files" },
  { name: "Notepad", bundle_id: "com.huawei.hmos.notepad" },
  { name: "Calculator", bundle_id: "com.huawei.hmos.calculator" },
];

// 显示名别名 → bundle：模型常按“默认浏览器/browser”这类名字要应用（impl-06 P0）。
const APP_ALIASES = new Map(
  [
    ["default browser", "com.huawei.hmos.browser"],
    ["browser", "com.huawei.hmos.browser"],
    ["浏览器", "com.huawei.hmos.browser"],
    ["默认浏览器", "com.huawei.hmos.browser"],
    ["chromium", "com.huawei.ohos_chromium"],
    ["settings", "com.huawei.hmos.settings"],
    ["设置", "com.huawei.hmos.settings"],
    ["files", "com.huawei.hmos.files"],
    ["文件", "com.huawei.hmos.files"],
    ["notepad", "com.huawei.hmos.notepad"],
    ["notes", "com.huawei.hmos.notepad"],
    ["记事本", "com.huawei.hmos.notepad"],
    ["calculator", "com.huawei.hmos.calculator"],
    ["计算器", "com.huawei.hmos.calculator"],
    ["harmonyos desktop", "ohos.desktop"],
    ["desktop", "ohos.desktop"],
    ["桌面", "ohos.desktop"],
  ].map(([name, bundleId]) => [name, bundleId]),
);

function isOhosPlatform(platform = process.platform) {
  return platform === "ohos" || platform === "openharmony" || platform === "harmonyos";
}

// 平台身份（impl-11）：显式信号 ∨ 平台名。ZCODE_OHOS_RUNTIME=1 由 host 引导注入、随 env
// 继承到 MCP 子进程——子进程即便改由用户环境 node 启动（platform 报 linux）仍自证是鸿蒙。
export function isOhosIdentity(platform = process.platform) {
  return process.env?.ZCODE_OHOS_RUNTIME?.trim() === "1" || isOhosPlatform(platform);
}

function readJsonFile(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ————————————————————————— 文件桥客户端 —————————————————————————

class BridgeCommandError extends Error {
  constructor(message, code) {
    super(message);
    this.name = "BridgeCommandError";
    this.code = code ?? "internal";
  }
}

async function ensureBridgeToken(bridgeDir, timeoutMs, allowStart = true) {
  let token = readJsonFile(join(bridgeDir, TOKEN_FILE))?.token;
  if (typeof token === "string" && token.length > 0) {
    return token;
  }
  if (allowStart) {
    // Helper 在 stop 后退出；主进程 watcher 会消费 start.request 并重新拉起 :cua。
    // 所有工具入口都要先走这里，request_access 不能只读 status 就判死。
    try {
      mkdirSync(bridgeDir, { recursive: true });
      writeFileSync(join(bridgeDir, "start.request"), `${Date.now()}\n`, "utf8");
    } catch {
      // 目录不可写时下沉到统一错误
    }
    const deadline = Date.now() + Math.min(timeoutMs, 4000);
    while (Date.now() < deadline) {
      await sleep(50);
      token = readJsonFile(join(bridgeDir, TOKEN_FILE))?.token;
      if (typeof token === "string" && token.length > 0) {
        return token;
      }
    }
  }
  throw new BridgeCommandError(
    "Computer Use bridge is unavailable: ArkTS service did not start",
    "helper_unavailable",
  );
}

async function callBridge(bridgeDir, type, args = {}, options = {}) {
  const timeoutMs = options.timeoutMs ?? DEFAULT_BRIDGE_TIMEOUT_MS;
  const token = await ensureBridgeToken(bridgeDir, timeoutMs, type !== "shutdown");
  const id = `${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`;
  const cmdPath = join(bridgeDir, `${CMD_PREFIX}${id}.json`);
  const ackPath = join(bridgeDir, `${ACK_PREFIX}${id}.json`);
  // 串行由 ArkTS 单飞行队列保证；这里再限一次命令的 op 规模。
  if (Array.isArray(args.ops) && args.ops.length > MAX_OPS_PER_COMMAND) {
    throw new BridgeCommandError(`op list exceeds ${MAX_OPS_PER_COMMAND} entries`, "invalid_request");
  }
  mkdirSync(bridgeDir, { recursive: true });
  writeFileSync(cmdPath, `${JSON.stringify({ id, token, type, args })}\n`, "utf8");
  const deadline = Date.now() + timeoutMs;
  try {
    // 只轮询不 watch：跨进程 watch 在 el2 上的事件语义未实证，轮询上限 25ms 粒度。
    while (Date.now() < deadline) {
      await sleep(POLL_INTERVAL_MS);
      const ack = readJsonFile(ackPath);
      if (ack && ack.id === id) {
        if (ack.ok === true) return ack.data ?? {};
        throw new BridgeCommandError(
          typeof ack.error?.message === "string" ? ack.error.message : "bridge command failed",
          ack.error?.code,
        );
      }
    }
    // 注入类动作可能已发出：交给上层以 action_sent 语义报 TIMEOUT（impl-06 D2 不自动重试）。
    throw new BridgeCommandError(`Computer Use bridge timed out after ${timeoutMs}ms`, "timeout");
  } finally {
    rmSync(cmdPath, { force: true });
    rmSync(ackPath, { force: true });
  }
}

// 截图（impl-06）：唯一路径是 ArkTS 的公开截屏 API（@ohos.screenshot.capture）。
// 历史上的 native desktopCapturer / hdcd 回退已删除 —— 本厂商端口 AVScreenCapture 被系统拒绝，
// hdcd 又要求开发者模式，两者都不是产品路径（真机实证，见 specs/ohos-port/impl/impl-06）。
// 失败时如实报 unavailable，由设置页引导用户授权。
async function captureScreenshot(bridgeDir, timeoutMs, displayId = 0) {
  try {
    const shot = await callBridge(bridgeDir, "screenshot", { displayId }, { timeoutMs });
    const path = typeof shot?.path === "string" ? shot.path : undefined;
    if (!path) {
      throw new BridgeCommandError("screenshot: bridge returned no path", "helper_unavailable");
    }
    const bytes = readFileSync(path).length;
    if (bytes === 0) {
      throw new BridgeCommandError("screenshot produced an empty file", "helper_unavailable");
    }
    const result = {
      id: `arkts-${Date.now()}`,
      ok: true,
      path,
      bytes,
      width: typeof shot?.width === "number" ? shot.width : undefined,
      height: typeof shot?.height === "number" ? shot.height : undefined,
      display_width: typeof shot?.display_width === "number" ? shot.display_width : undefined,
      display_height: typeof shot?.display_height === "number" ? shot.display_height : undefined,
      provider: "arkts-screenshot",
    };
    updateShotCoordinateScale(result);
    return result;
  } catch (error) {
    throw error;
  }
}

function readShotBase64(res) {
  const buffer = readFileSync(res.path);
  return { base64: buffer.toString("base64"), bytes: buffer.length };
}

// ————————————————————————— 键表（Node 侧唯一事实源） —————————————————————————

// 单字符 → 基键 + 是否 shift（US 布局）。ArkTS 侧按基键名映射 KeyCode。
const CHAR_KEY_TABLE = (() => {
  const table = new Map();
  for (let code = 97; code <= 122; code += 1) {
    const lower = String.fromCharCode(code);
    table.set(lower, { key: lower, shift: false });
    table.set(lower.toUpperCase(), { key: lower, shift: true });
  }
  for (let code = 48; code <= 57; code += 1) {
    const digit = String.fromCharCode(code);
    table.set(digit, { key: digit, shift: false });
  }
  const pairs = [
    [" ", "space", false],
    ["`", "`", false],
    ["~", "`", true],
    ["-", "-", false],
    ["_", "-", true],
    ["=", "=", false],
    ["+", "=", true],
    ["[", "[", false],
    ["{", "[", true],
    ["]", "]", false],
    ["}", "]", true],
    ["\\", "\\", false],
    ["|", "\\", true],
    [";", ";", false],
    [":", ";", true],
    ["'", "'", false],
    ['"', "'", true],
    [",", ",", false],
    ["<", ",", true],
    [".", ".", false],
    [">", ".", true],
    ["/", "/", false],
    ["?", "/", true],
    ["!", "1", true],
    ["@", "2", true],
    ["#", "3", true],
    ["$", "4", true],
    ["%", "5", true],
    ["^", "6", true],
    ["&", "7", true],
    ["*", "8", true],
    ["(", "9", true],
    [")", "0", true],
  ];
  for (const [char, key, shift] of pairs) table.set(char, { key, shift });
  return table;
})();

// 修饰键别名 → 统一基键名（cmd 映射 meta，与 mac 习惯对齐）。
const MODIFIER_ALIASES = new Map([
  ["ctrl", "ctrl_left"],
  ["control", "ctrl_left"],
  ["alt", "alt_left"],
  ["option", "alt_left"],
  ["shift", "shift_left"],
  ["win", "meta_left"],
  ["meta", "meta_left"],
  ["cmd", "meta_left"],
  ["command", "meta_left"],
  // 上游文档/模型常用 mac 键名；OHOS 没有右修饰键区分，统一落到左键。
  ["control_l", "ctrl_left"],
  ["ctrl_l", "ctrl_left"],
  ["shift_l", "shift_left"],
  ["alt_l", "alt_left"],
  ["option_l", "alt_left"],
  ["meta_l", "meta_left"],
  ["cmd_l", "meta_left"],
  ["command_l", "meta_left"],
  ["super", "meta_left"],
]);

// 命名键别名（key 工具的 token）。
const NAMED_KEY_ALIASES = new Map([
  ["enter", "enter"],
  ["return", "enter"],
  ["esc", "escape"],
  ["escape", "escape"],
  ["tab", "tab"],
  ["backspace", "backspace"],
  ["delete", "delete"],
  ["del", "delete"],
  ["space", "space"],
  ["up", "dpad_up"],
  ["down", "dpad_down"],
  ["left", "dpad_left"],
  ["right", "dpad_right"],
  ["arrowup", "dpad_up"],
  ["arrowdown", "dpad_down"],
  ["arrowleft", "dpad_left"],
  ["arrowright", "dpad_right"],
  ["home", "move_home"],
  ["end", "move_end"],
  ["pageup", "page_up"],
  ["pagedown", "page_down"],
  ["ctrl", "ctrl_left"],
  ["control", "ctrl_left"],
  ["alt", "alt_left"],
  ["option", "alt_left"],
  ["shift", "shift_left"],
  ["win", "meta_left"],
  ["meta", "meta_left"],
  ["cmd", "meta_left"],
  ["command", "meta_left"],
  ["control_l", "ctrl_left"],
  ["ctrl_l", "ctrl_left"],
  ["shift_l", "shift_left"],
  ["alt_l", "alt_left"],
  ["option_l", "alt_left"],
  ["meta_l", "meta_left"],
  ["cmd_l", "meta_left"],
  ["command_l", "meta_left"],
  ["super", "meta_left"],
  ["up_arrow", "dpad_up"],
  ["down_arrow", "dpad_down"],
  ["left_arrow", "dpad_left"],
  ["right_arrow", "dpad_right"],
]);

// 解析 key 工具的 text（"ctrl+shift+t"）为基键名数组；未知 token 报错。
function parseKeyChord(text) {
  return String(text)
    .split("+")
    .map((token) => token.trim().toLowerCase())
    .filter((token) => token.length > 0)
    .map((token) => {
      const named = NAMED_KEY_ALIASES.get(token);
      if (named) return named;
      const char = CHAR_KEY_TABLE.get(token);
      if (char) return char.key;
      throw invalidRequest(`unknown key token: ${token}`);
    });
}

function charToKeyOps(char) {
  const entry = CHAR_KEY_TABLE.get(char);
  if (!entry) return undefined;
  const ops = [];
  if (entry.shift) ops.push({ op: "key_down", key: "shift_left" });
  ops.push({ op: "key_down", key: entry.key });
  ops.push({ op: "key_up", key: entry.key });
  if (entry.shift) ops.push({ op: "key_up", key: "shift_left" });
  return ops;
}

// ————————————————————————— CallToolResult 组装 —————————————————————————

// broker snake 错误码 → SDK 的 ERROR_CODE_BY_BROKER 全部可映射（computer-use-client.mjs）。
function okResult(payload) {
  return { content: [{ type: "text", text: JSON.stringify(payload) }] };
}

function errorResult(code, message, extra = {}) {
  return {
    content: [{ type: "text", text: JSON.stringify({ code, message, ...extra }) }],
    isError: true,
  };
}

function invalidRequest(message) {
  const error = new BridgeCommandError(message, "invalid_request");
  return error;
}

function actionSentOf(error) {
  // 桥超时的动作可能已发出；其余桥错误按未发出处理（ArkTS 端原子执行单个 op 前的失败）。
  return error.code === "timeout";
}

// ————————————————————————— 工具实现 —————————————————————————

// 应用模型（impl-06）：list_apps 读设备真实安装列表，get_app_state(appRef) 负责拉起。
// 上游把"启动/激活"并进了 get_app_state 的透明拉起（computer-use-client 头注），所以这里
// 不新增第 15 个工具，只补 ArkTS 侧的 list_apps / launch 两个 op。

// 兜底模型：枚举不可用时仍给模型一个可操作目标（整屏），而不是让它直接失败。
function pseudoApp() {
  return {
    name: "HarmonyOS Desktop",
    bundle_id: "ohos.desktop",
    running: true,
    display_id: 0,
  };
}

function requireCoordinateTarget(target, toolName) {
  if (!target || typeof target !== "object") {
    throw invalidRequest(`${toolName} needs a target object`);
  }
  if (target.type === "coordinate") {
    const { x, y } = target;
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      throw invalidRequest(`${toolName} coordinate target needs numeric x/y`);
    }
    return { x: Math.trunc(x), y: Math.trunc(y) };
  }
  if (target.type === "element") {
    throw new BridgeCommandError(
      `${toolName}: element targets are not available on this platform; use {type:"coordinate", x, y}`,
      "element_unavailable",
    );
  }
  throw invalidRequest(`${toolName}: unsupported target type ${String(target.type)}`);
}

function modifiersToKeyNames(modifiers) {
  if (!modifiers) return [];
  return String(modifiers)
    .split("+")
    .map((token) => token.trim().toLowerCase())
    .filter((token) => token.length > 0)
    .map((token) => {
      const named = MODIFIER_ALIASES.get(token) ?? NAMED_KEY_ALIASES.get(token);
      if (named) return named;
      const char = CHAR_KEY_TABLE.get(token);
      if (char) return char.key;
      throw invalidRequest(`unknown modifier: ${token}`);
    });
}

function buttonOf(mouseButton) {
  const value = mouseButton ?? "left";
  if (value === "left") return 0;
  if (value === "middle") return 1;
  if (value === "right") return 2;
  throw invalidRequest(`unsupported mouse_button: ${String(value)}`);
}

function wheelOps(direction, amount) {
  const pages = Math.min(Math.max(Number(amount) || 1, 0), 100);
  const notches = Math.round(pages * WHEEL_NOTCHES_PER_PAGE);
  if (notches === 0) return [];
  const axis = direction === "left" || direction === "right" ? "horizontal" : "vertical";
  // 轴值方向：垂直向下为正、水平向右为正（真机校准点，impl-06 实施记录）。
  const sign = direction === "up" || direction === "left" ? -1 : 1;
  return [{ op: "wheel", axis, value: sign * notches }];
}

// 无窗口身份：按面积挑最大的非自身窗口作为视觉参照；全屏坐标不做偏移。
function pickTargetWindow(rects) {
  let best;
  let bestArea = 0;
  for (const rect of Array.isArray(rects) ? rects : []) {
    if (!rect || !Number.isFinite(rect.left) || !Number.isFinite(rect.top)) continue;
    if (!Number.isFinite(rect.width) || !Number.isFinite(rect.height)) continue;
    const area = rect.width * rect.height;
    if (area > bestArea) {
      bestArea = area;
      best = rect;
    }
  }
  return best ?? null;
}

function normalizeAppEntry(raw) {
  if (!raw || typeof raw !== "object") return undefined;
  const bundleId = typeof raw.bundle_id === "string" && raw.bundle_id.trim() ? raw.bundle_id.trim() : undefined;
  const name = typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : undefined;
  if (!bundleId && !name) return undefined;
  return { name: name ?? bundleId, ...(bundleId ? { bundle_id: bundleId } : {}) };
}

// SDK 的 app ref 形状：{bundle_id} / {name} / 裸字符串（客户端已按 bundleId 启发式归一）。
function resolveAppRef(args) {
  // SDK 实际字段是 app_ref（computer-use-client.mjs 发送 {app_ref, include_screenshot}）；
  // 旧代码只读 app/app_id/target_app，拉起路径因此从未执行（真机会话 sess_d642b25a）。
  const direct = args.app_ref ?? args.app ?? args.app_id ?? args.target_app;
  let raw;
  if (typeof direct === "string" && direct.trim()) {
    raw = { bundle_id: direct.trim() };
  } else if (direct && typeof direct === "object") {
    raw = normalizeAppEntry(direct);
  }
  if (!raw && typeof args.bundle_id === "string" && args.bundle_id.trim()) {
    raw = { bundle_id: args.bundle_id.trim() };
  }
  if (!raw) return undefined;
  const bundleId = raw.bundle_id ?? APP_ALIASES.get(String(raw.name ?? "").trim().toLowerCase());
  if (!bundleId) {
    throw invalidRequest(
      `app "${raw.name}" has no bundle alias on this platform; ` +
        `use one of ${CURATED_APPS.map((app) => app.bundle_id).join(", ")}, ` +
        'or discover it with hdc-direct shell: bm dump -a | grep <keyword>',
    );
  }
  const ability = CURATED_APPS.find((app) => app.bundle_id === bundleId)?.ability;
  return { bundle_id: bundleId, name: raw.name ?? bundleId, ...(ability ? { ability } : {}) };
}

async function listInstalledApps(bridgeDir, timeoutMs) {
  const data = await callBridge(bridgeDir, "list_apps", {}, { timeoutMs });
  const apps = Array.isArray(data?.apps)
    ? data.apps.map(normalizeAppEntry).filter((entry) => entry !== undefined)
    : [];
  const reason = typeof data?.reason === "string" && data.reason.trim() ? data.reason.trim() : undefined;
  return { apps, reason };
}

// startAbility 拉起：已在栈顶时只会前置，不重启（幂等）。
async function launchApp(bridgeDir, timeoutMs, appRef) {
  return await callBridge(
    bridgeDir,
    "launch",
    { bundleName: appRef.bundle_id, ...(appRef.ability ? { ability: appRef.ability } : {}) },
    { timeoutMs },
  );
}

// 输入只指向真实桌面（display 0）；虚拟屏已下线。
function execOps(bridgeDir, ops, timeoutMs, coordSpace) {
  const args = { ops, ...(coordSpace ? { coordSpace } : {}) };
  return callBridge(bridgeDir, "exec", args, { timeoutMs });
}

async function executeTool(bridgeDir, timeoutMs, toolName, args = {}) {
  // 任何工具调用前先确保 Helper 在跑；stop 之后下一次调用会自动拉起 :cua。
  await ensureBridgeToken(bridgeDir, timeoutMs, toolName !== "stop_computer_control");
  switch (toolName) {
    case "request_access": {
      const status = readJsonFile(join(bridgeDir, STATUS_FILE)) ?? {};
      // 上游状态报告映射（impl-06 D4）：accessibility↔CONTROL_DEVICE，screen_recording↔capture。
      const accessibility =
        status.permission === "granted"
          ? "granted"
          : status.permission === "needs-grant"
            ? "unknown"
            : "denied";
      // capture 由 ArkTS 的 screenshot 通道提供；首调前未知，成败后缓存（不为此付取屏成本）。
      const screenRecording =
        captureState.last === "ready"
          ? "granted"
          : captureState.last === "denied"
            ? "denied"
            : "unknown";
      const tokenAlive =
        typeof readJsonFile(join(bridgeDir, TOKEN_FILE))?.token === "string";
      return okResult({
        accessibility,
        screen_recording: screenRecording,
        // status.json 可能晚于首调写入；token 存在即服务已装配，避免误报 bridge 死亡。
        bridge_alive: status.bridgeAlive === true || tokenAlive,
        api_available: status.apiAvailable !== false,
        note: "input injection needs accessibility granted; screenshots are served by the ArkTS screenshot bridge",
      });
    }
    case "stop_computer_control": {
      await callBridge(bridgeDir, "exec", { ops: [{ op: "reset" }] }, { timeoutMs });
      try {
        await callBridge(bridgeDir, "shutdown", {}, { timeoutMs });
      } catch {
        // Helper 可能已被系统回收
      }
      return okResult({ stopped: true });
    }
    case "list_apps": {
      let reason;
      try {
        ({ reason } = await listInstalledApps(bridgeDir, timeoutMs));
      } catch (error) {
        reason = error instanceof Error ? error.message : String(error);
      }
      // 公开 SDK 没有枚举 API：返回伪桌面 + 内置候选（真机确认的入口），并明示不是完整列表。
      return okResult({
        apps: [
          pseudoApp(),
          ...CURATED_APPS.map((app) => ({ ...app, running: false, display_id: 0 })),
        ],
        note:
          `app enumeration is unavailable on this platform (${reason ?? "no public bundle listing API"}). ` +
          "The listed entries are known launch targets, not the full installed set; " +
          'get_app_state({app_ref:{name:"default browser"}}) also resolves aliases.',
      });
    }
    case "list_windows": {
      // 公开 SDK 没有窗口身份，但 getAllWindowLayoutInfo 能给出矩形（P1 诊断/视觉参照）。
      let layout;
      try {
        layout = await callBridge(bridgeDir, "window_layout", {}, { timeoutMs });
      } catch {
        layout = undefined;
      }
      const rects = Array.isArray(layout?.windows) ? layout.windows : [];
      return okResult({
        windows: [{ ...pseudoApp(), window_id: 0, focused: true, bounds: "full-display" }],
        window_rects: rects,
        own_window_rect: layout?.ownWindowRect ?? null,
        note:
          rects.length > 0
            ? "window_rects are diagnostic only: window identity is unavailable on this platform"
            : "window layout unavailable; use full-display coordinates",
      });
    }
    // 录屏（impl-06）：帧流录制，桥命令由 ArkTS 连续调用截屏 API 实现。
    // 上游工具集若不暴露这两个名字，也仍可由应用侧直接经桥调用。
    case "record_start": {
      return okResult(await callBridge(bridgeDir, "record_start", args, { timeoutMs }));
    }
    case "record_stop": {
      return okResult(await callBridge(bridgeDir, "record_stop", {}, { timeoutMs }));
    }
    case "get_app_state": {
      const includeScreenshot = args.include_screenshot === true;
      const appRef = resolveAppRef(args);
      let app = pseudoApp();
      let launched;
      if (appRef && appRef.bundle_id !== "ohos.desktop") {
        // 真屏模式（impl-06）：直接在 display 0 拉起；虚拟屏已下线。
        launched = await launchApp(bridgeDir, timeoutMs, appRef);
        app = {
          name: appRef.name ?? appRef.bundle_id,
          bundle_id: appRef.bundle_id ?? appRef.name,
          running: true,
          display_id: 0,
        };
        await sleep(400);
      }
      let layout;
      try {
        layout = await callBridge(bridgeDir, "window_layout", {}, { timeoutMs });
      } catch {
        layout = undefined;
      }
      const rects = Array.isArray(layout?.windows) ? layout.windows : [];
      const target = pickTargetWindow(rects);
      const visualMode =
        "visual mode: this platform has no accessibility tree; observe with screenshots and act on coordinates";
      const payload = {
        app,
        state_id: `ohos-desktop-${Date.now()}`,
        ...(launched ? { launched } : {}),
        elements: [],
        window: target
          ? {
              window_id: 1,
              title: "",
              bounds: `[${target.left}, ${target.top}, ${target.width}, ${target.height}]`,
              display_id: 0,
            }
          : {
              window_id: 0,
              title: "full display",
              bounds: "full-display",
              display_id: 0,
            },
        tree: visualMode,
        text: visualMode,
        display: { display_id: 0 },
        windows: rects,
        target_window_rect: target,
        own_window_rect: layout?.ownWindowRect ?? null,
        coordinate_space: "display",
        note: "coordinates are full-display pixels; target_window_rect is a diagnostic hint, do not subtract it",
      };
      if (!includeScreenshot) return okResult(payload);
      try {
        const shotRes = await captureScreenshot(bridgeDir, timeoutMs, 0);
        const shot = readShotBase64(shotRes);
        captureState.last = "ready";
        return {
          content: [
            {
              type: "text",
              // provider 必须可观测：真机上曾出现"到底哪条取屏路径在工作"完全看不出来的情况。
              text: JSON.stringify({
                ...payload,
                capture: {
                  provider: shotRes.provider ?? "unknown",
                  bytes: shotRes.bytes,
                  width: shotRes.width,
                  height: shotRes.height,
                  mime_type: "image/jpeg",
                },
                image: {
                  mime_type: "image/jpeg",
                  width: shotRes.width,
                  height: shotRes.height,
                },
                coordinate_scale: { x: shotCoordinateScale.x, y: shotCoordinateScale.y },
                screenshot_hint:
                  "image may be downscaled to 1280 wide; coordinates you read from the image " +
                  "are mapped back to display pixels by the runtime; use capture.width/height " +
                  "instead of parsing image headers",
              }),
            },
            { type: "image", data: shot.base64, mimeType: "image/jpeg" },
          ],
        };
      } catch (error) {
        captureState.last = "denied";
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                ...payload,
                screenshot: `unavailable: ${error instanceof Error ? error.message : String(error)}`,
              }),
            },
          ],
        };
      }
    }
    case "left_click": {
      const { x, y } = requireCoordinateTarget(args.target, toolName);
      const button = buttonOf(args.mouse_button);
      const count = Math.min(Math.max(Number(args.click_count) || 1, 1), 3);
      const mods = modifiersToKeyNames(args.modifiers);
      const ops = [];
      if (args.strategy === "a11y") {
        throw new BridgeCommandError("a11y strategy is not available on this platform", "action_unavailable");
      }
      ops.push({ op: "move", x, y });
      for (const key of mods) ops.push({ op: "key_down", key });
      for (let i = 0; i < count; i += 1) {
        ops.push({ op: "button_down", button });
        ops.push({ op: "button_up", button });
      }
      for (const key of mods.reverse()) ops.push({ op: "key_up", key });
      await execOps(bridgeDir, ops, timeoutMs, "image");
      return okResult({ action_sent: true });
    }
    case "left_click_drag": {
      const from = requireCoordinateTarget(args.from_target, toolName);
      const to = requireCoordinateTarget(args.to ?? args.to_target, toolName);
      const mods = modifiersToKeyNames(args.modifiers);
      const ops = [{ op: "move", x: from.x, y: from.y }];
      for (const key of mods) ops.push({ op: "key_down", key });
      ops.push({ op: "button_down", button: 0 }, { op: "move", x: to.x, y: to.y }, { op: "button_up", button: 0 });
      for (const key of mods.reverse()) ops.push({ op: "key_up", key });
      await execOps(bridgeDir, ops, timeoutMs, "image");
      return okResult({ action_sent: true });
    }
    case "scroll": {
      const { x, y } = requireCoordinateTarget(args.target, toolName);
      const direction = String(args.scroll_direction ?? "down");
      if (!["up", "down", "left", "right"].includes(direction)) {
        throw invalidRequest(`unsupported scroll_direction: ${direction}`);
      }
      const ops = [{ op: "move", x, y }, ...wheelOps(direction, args.scroll_amount)];
      await execOps(bridgeDir, ops, timeoutMs, "image");
      return okResult({ action_sent: true });
    }
    case "type": {
      const text = String(args.text ?? "");
      if (text.length === 0) return okResult({ action_sent: false });
      if (text.length > MAX_TEXT_LENGTH) {
        throw invalidRequest(`text exceeds ${MAX_TEXT_LENGTH} characters`);
      }
      if (args.target) requireCoordinateTarget(args.target, toolName);
      // 默认走剪贴板：KeyCode 注入必被输入法截获（真机：地址栏只剩 wwwbai）。
      // 显式 strategy:"event" 才逐字符发键，且只支持 US 布局 ASCII。
      if (args.strategy !== "event") {
        await execOps(bridgeDir, [{ op: "paste", text }], timeoutMs);
        return okResult({
          action_sent: true,
          method: "paste",
          verify_hint: "take a screenshot to confirm the text landed; paste overwrites the clipboard",
        });
      }
      for (const char of text) {
        if (!CHAR_KEY_TABLE.has(char)) {
          throw new BridgeCommandError(
            `type strategy=event only supports ASCII on this platform; omit strategy to paste`,
            "invalid_request",
          );
        }
      }
      const ops = [];
      for (const char of text) ops.push(...charToKeyOps(char));
      await execOps(bridgeDir, ops, timeoutMs);
      return okResult({ action_sent: true, method: "event" });
    }
    case "paste": {
      const text = String(args.text ?? "");
      if (text.length === 0 || text.length > MAX_TEXT_LENGTH) {
        throw invalidRequest(`paste text must be 1..${MAX_TEXT_LENGTH} characters`);
      }
      // 剪贴板会被覆盖：工具描述已明示（impl-06 D6）。ArkTS 侧优先发 KEYCODE_PASTE，
      // 失败才退回 Ctrl+V（IME 可能吞组合键）；结果仍带核查指引。
      await execOps(bridgeDir, [{ op: "paste", text }], timeoutMs);
      return okResult({
        action_sent: true,
        verify_hint:
          "ctrl+v may be swallowed by the IME; take a screenshot to confirm, and if the text did not land use right_click then click the 粘贴 menu item",
      });
    }
    case "key": {
      const names = parseKeyChord(args.text);
      if (names.length === 0) throw invalidRequest("key needs a non-empty text chord");
      if (names.length > 5) {
        throw new BridgeCommandError("at most 5 keys can be held simultaneously", "invalid_request");
      }
      const repeat = Math.min(Math.max(Number(args.repeat) || 1, 1), 100);
      const holdMs = Math.min(Math.max(Number(args.hold_seconds) || 0, 0), 10) * 1000;
      const ops = [];
      for (let i = 0; i < repeat; i += 1) {
        for (const key of names) ops.push({ op: "key_down", key });
        if (holdMs > 0) ops.push({ op: "sleep", ms: Math.trunc(holdMs) });
        for (const key of [...names].reverse()) ops.push({ op: "key_up", key });
      }
      await execOps(bridgeDir, ops, timeoutMs);
      return okResult({ action_sent: true });
    }
    case "perform_action":
      throw new BridgeCommandError(
        "perform_action needs accessibility elements, unavailable on this platform; use left_click on coordinates",
        "action_unavailable",
      );
    case "set_value":
      throw new BridgeCommandError(
        "set_value needs accessibility elements, unavailable on this platform; use click + type or paste",
        "not_settable",
      );
    case "select_text":
      throw new BridgeCommandError(
        "select_text needs accessibility elements, unavailable on this platform; use drag",
        "not_selectable",
      );
    default:
      throw new BridgeCommandError(`unknown Computer Use tool: ${toolName}`, "invalid_request");
  }
}

// ————————————————————————— runtime 装配 —————————————————————————

export function createOhosComputerUseRuntime(options = {}) {
  const bridgeDir = options.bridgeDir ?? OHOS_COMPUTER_CONTROL_BRIDGE_DIR;
  const bridgeTimeoutMs = options.bridgeTimeoutMs ?? DEFAULT_BRIDGE_TIMEOUT_MS;
  const platform = options.platform ?? process.platform;
  if (!isOhosIdentity(platform)) {
    throw new Error("createOhosComputerUseRuntime is only available on OHOS");
  }
  return {
    async execute(input) {
      const toolName = String(input?.toolName ?? "");
      try {
        return await executeTool(bridgeDir, bridgeTimeoutMs, toolName, input?.arguments);
      } catch (error) {
        if (error instanceof BridgeCommandError) {
          return errorResult(error.code, error.message, { action_sent: actionSentOf(error) });
        }
        return errorResult("internal", error instanceof Error ? error.message : String(error), {
          action_sent: false,
        });
      }
    },
    async closeSession() {
      // 会话结束重置输入状态并关闭 Helper（上游 turn-end 清理的鸿蒙等价物）。
      try {
        await callBridge(bridgeDir, "exec", { ops: [{ op: "reset" }] }, { timeoutMs: bridgeTimeoutMs });
        await callBridge(bridgeDir, "shutdown", {}, { timeoutMs: bridgeTimeoutMs });
      } catch (error) {
        // 输入服务可能已退出
      }
    },
    async dispose() {
      await this.closeSession();
    },
  };
}