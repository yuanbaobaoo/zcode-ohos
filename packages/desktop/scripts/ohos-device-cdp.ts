#!/usr/bin/env node
// OHOS 真机 web 内容层自动化：需先启动应用并 hdc fport tcp:9229（spec 01）。
// 系统弹窗/锁屏不在 CDP 范围，走 uitest。

import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const repoRoot = new URL("../../..", import.meta.url);
const WebSocket = require(`${fileURLToPath(repoRoot)}/node_modules/ws/index.js`);

const CDP_BASE = process.env.ZCODE_CDP_BASE ?? "http://127.0.0.1:9229";

async function connect() {
  const targets = (await (await fetch(`${CDP_BASE}/json/list`)).json()) as Array<{
    type?: string;
    webSocketDebuggerUrl?: string;
  }>;
  const page = targets.find((t) => t.type === "page");
  if (!page) throw new Error("no page target (app not running?)");
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.once("open", resolve);
    ws.once("error", reject);
  });
  let seq = 0;
  interface CdpMessage {
    id?: number;
    error?: { message?: string };
    result?: unknown;
  }
  const pending = new Map<number, (message: CdpMessage) => void>();
  ws.on("message", (data: unknown) => {
    const msg = JSON.parse(String(data)) as CdpMessage;
    if (msg.id !== undefined && pending.has(msg.id)) {
      pending.get(msg.id)?.(msg);
      pending.delete(msg.id);
    }
  });
  const send = (method: string, params: Record<string, unknown> = {}) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, (msg: CdpMessage) =>
        msg.error ? reject(new Error(`${method}: ${msg.error.message}`)) : resolve(msg.result),
      );
      ws.send(JSON.stringify({ id, method, params }));
    });
  return { ws, send };
}

const KEY_MAP: Record<string, { keyCode: number; key: string; code: string; text?: string }> = {
  Enter: { keyCode: 13, key: "Enter", code: "Enter", text: "\r" },
  Escape: { keyCode: 27, key: "Escape", code: "Escape" },
  Tab: { keyCode: 9, key: "Tab", code: "Tab" },
  Backspace: { keyCode: 8, key: "Backspace", code: "Backspace" },
};

async function main() {
  const [cmd, ...args] = process.argv.slice(2);
  if (!cmd) {
    console.log("usage: device-cdp.ts <elements|eval|click|clicksel|type|key|info> …");
    process.exit(2);
  }
  if (cmd === "shot") {
    console.error(
      "[device-cdp] shot 已移除：OHOS 的 CDP Page.captureScreenshot 会触发原生 SIGTRAP；" +
        "CUA 截图走 @ohos.screenshot，调试自测用 hdc shell snapshot_display（spec 06/07/11）。",
    );
    process.exit(2);
  }
  const { ws, send } = await connect();
  interface EvaluateResponse {
    result?: { value?: unknown };
    exceptionDetails?: { exception?: { description?: string } };
  }
  const evalExpr = async <T = unknown>(expression: string, awaitPromise = false): Promise<T> => {
    const r = (await send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise,
    })) as EvaluateResponse;
    if (r.exceptionDetails)
      throw new Error(r.exceptionDetails.exception?.description ?? "eval failed");
    return r.result?.value as T;
  };

  try {
    if (cmd === "info") {
      console.log("readyState:", await evalExpr("document.readyState"));
      console.log("url:", await evalExpr("location.href.slice(0, 120)"));
      console.log(
        "root:",
        await evalExpr(
          "(() => { const r = document.getElementById('root'); return r ? `${r.childElementCount} elems` : 'none'; })()",
        ),
      );
      console.log(
        "bodyText:",
        await evalExpr("document.body.innerText.replace(/\\n+/g, ' | ').slice(0, 200)"),
      );
    } else if (cmd === "elements") {
      const list = await evalExpr<
        Array<{ tag: string; text: string; x: number; y: number; w: number; h: number }>
      >(`(() => {
        const seen = [];
        for (const el of document.querySelectorAll('button, a, [role="button"], input, [tabindex]:not([tabindex="-1"])')) {
          const r = el.getBoundingClientRect();
          if (r.width < 2 || r.height < 2) continue;
          seen.push({
            tag: el.tagName.toLowerCase(),
            text: (el.innerText || el.getAttribute('aria-label') || el.getAttribute('placeholder') || '').trim().slice(0, 40),
            x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2),
            w: Math.round(r.width), h: Math.round(r.height),
          });
        }
        return seen.slice(0, 60);
      })()`);
      for (const [i, e] of list.entries())
        console.log(`${String(i).padStart(2)}  (${e.x},${e.y}) ${e.w}x${e.h} <${e.tag}> ${e.text}`);
      console.log(`-- ${list.length} elements`);
    } else if (cmd === "eval") {
      console.log(JSON.stringify(await evalExpr(args[0], true)));
    } else if (cmd === "click") {
      const [x, y] = args.map(Number);
      for (const type of ["mousePressed", "mouseReleased"]) {
        await send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
      }
      console.log(`clicked (${x},${y})`);
    } else if (cmd === "clicksel") {
      const center = await evalExpr<{ x: number; y: number } | null>(`(() => {
        const el = document.querySelector(${JSON.stringify(args[0])});
        if (!el) return null;
        el.scrollIntoView({ block: "center" });
        const r = el.getBoundingClientRect();
        return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
      })()`);
      if (!center) throw new Error(`selector not found: ${args[0]}`);
      await new Promise((r) => setTimeout(r, 120));
      for (const type of ["mousePressed", "mouseReleased"]) {
        await send("Input.dispatchMouseEvent", {
          type,
          x: center.x,
          y: center.y,
          button: "left",
          clickCount: 1,
        });
      }
      console.log(`clicked ${args[0]} @ (${center.x},${center.y})`);
    } else if (cmd === "type") {
      for (const ch of args[0]) {
        await send("Input.dispatchKeyEvent", {
          type: "keyDown",
          text: ch,
          key: ch,
          unmodifiedText: ch,
        });
        await send("Input.dispatchKeyEvent", { type: "keyUp", key: ch });
      }
      console.log(`typed ${args[0].length} chars`);
    } else if (cmd === "key") {
      const k = KEY_MAP[args[0]] ?? { key: args[0], code: args[0] };
      // windowsVirtualKeyCode 必须显式给：缺它时 Radix 等监听 DOM keyCode 的库不响应
      // （真机实证：Escape 关不掉命令面板）。
      const vk = { ...k, windowsVirtualKeyCode: k.keyCode };
      await send("Input.dispatchKeyEvent", { type: "keyDown", ...vk });
      await send("Input.dispatchKeyEvent", { type: "keyUp", ...vk });
      console.log(`key ${args[0]}`);
    } else {
      throw new Error(`unknown command: ${cmd}`);
    }
  } finally {
    ws.close();
  }
}

main().catch((error) => {
  console.error(`[device-cdp] ${error.message}`);
  process.exit(1);
});
