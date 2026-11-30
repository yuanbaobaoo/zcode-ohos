// 开发包（dev product）的展示身份：窗口标题与包内身份标记。
// bundleName/label 的派生与签名在 ohos-product.ts / ohos-signing.ts（specs/ohos-port/impl/impl-08）。

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// 用户可见名称后缀（label 与窗口标题）。
const DEV_NAME_SUFFIX = "-dev";

// 窗口标题会被页面 <title> 覆盖；dev 包在组装副本里改写标题（spec 08）。
interface DevIdentityOptions {
  log?: (message: string) => void;
}

export function applyDevWindowTitle(appDir: string, { log }: DevIdentityOptions = {}): boolean {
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

// dev 身份标记：main 据此使用 ~/.zcode-dev 数据根（spec 08）。
export function writeDevIdentityMarker(appDir: string, { log }: DevIdentityOptions = {}): boolean {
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
