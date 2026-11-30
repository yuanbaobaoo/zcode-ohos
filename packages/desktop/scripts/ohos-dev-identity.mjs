// 开发包（dev product）的展示身份：窗口标题与包内身份标记。
// bundleName/label 的派生与签名在 ohos-product.mjs / ohos-signing.mjs（specs/ohos-port/impl/impl-08）。

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// 用户可见名称后缀（label 与窗口标题）。
const DEV_NAME_SUFFIX = "-dev";

/**
 * 把打包好的渲染页标题改成开发名（`ZCode` → `ZCode-dev`）。
 *
 * 为什么需要：桌面窗口标题跟随页面的 `<title>`（Electron 默认行为），页面加载完成后会
 * 覆盖启动时的 ability label，导致开发包的 dock/任务预览从 `ZCode-dev` 变回 `ZCode`。
 * 只改 HAP 内组装副本，不碰本地 `out/`；正式打包不带该步骤。
 *
 * @param {string} appDir resfile 里组装好的 app 目录（.../resfile/resources/app）
 * @param {{log?: (message: string) => void}} [options]
 * @returns {boolean} 是否写入
 */
export function applyDevWindowTitle(appDir, { log } = {}) {
  const file = join(appDir, "out", "renderer", "index.html");
  let html;
  try {
    html = readFileSync(file, "utf-8");
  } catch {
    log?.(`窗口标题补丁跳过：找不到 ${file}`);
    return false;
  }
  const match = /<title>([^<]*)<\/title>/u.exec(html);
  if (!match) {
    log?.(`窗口标题补丁跳过：${file} 没有 <title>`);
    return false;
  }
  const title = match[1].trim();
  if (!title || title.endsWith(DEV_NAME_SUFFIX)) return false;
  writeFileSync(file, html.replace(match[0], `<title>${title}${DEV_NAME_SUFFIX}</title>`), "utf-8");
  log?.(`窗口标题改为 ${title}${DEV_NAME_SUFFIX}`);
  return true;
}

/**
 * 写开发包身份标记（impl-08）：main 启动时读它决定数据根 `~/.zcode-dev`。
 * 只写 HAP 内组装副本，正式打包不带该步骤；读不到即正式包。
 *
 * @param {string} appDir resfile 里组装好的 app 目录（.../resfile/resources/app）
 * @param {{log?: (message: string) => void}} [options]
 * @returns {boolean} 是否写入
 */
export function writeDevIdentityMarker(appDir, { log } = {}) {
  const dir = join(appDir, "config");
  const file = join(dir, "dev-identity.json");
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, `${JSON.stringify({ identity: "dev" }, null, 2)}\n`, "utf-8");
    log?.(`开发身份标记已写入 ${file}`);
    return true;
  } catch (error) {
    log?.(`开发身份标记写入失败：${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
}
