// OHOS hqf 增量热推：变更检测 → hqf 打包（hvigor 内签名）→ bm quickfix → 重启。
// hqf 的打包与签名在 hvigor 里不可拆，因此整段只归 ohos:run 的增量分支（spec 01）。
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import process from "node:process";

import { pathExists, runHdc } from "./ohos-cli.ts";
import { spawnCltTool } from "./ohos-env.ts";
import { OHOS_MODULE_NAME } from "./ohos-product.ts";
import type { OhosProductBuild } from "./ohos-product.ts";
import { withAppBundleName } from "./ohos-version.ts";

export const HFQ_MAX_FILES = 200;
export const HFQ_MAX_BYTES = 50 * 1024 * 1024;

// resfile 扫描根：HAP 里打包的 app 资源目录。
export function scanRoot(ohosRoot: string): string {
  return join(ohosRoot, "web_engine", "src", "main", "resources", "resfile", "resources");
}

export function baselinePath(ohosRoot: string, bundleName: string): string {
  return join(ohosRoot, "build", `zcode-dev-baseline-${bundleName}.json`);
}

export async function scanManifest(ohosRoot: string): Promise<Map<string, string>> {
  const manifest = new Map();
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.isFile()) {
        const rel = relative(ohosRoot, path);
        if (isScanIgnored(rel)) continue;
        manifest.set(
          rel,
          createHash("sha256")
            .update(await readFile(path))
            .digest("hex"),
        );
      }
    }
  };
  await walk(scanRoot(ohosRoot));
  return manifest;
}

// 每次构建必变但与运行无关的文件（build-ready 标记/构建元数据/.bin 符号链接）。
function isScanIgnored(rel: string): boolean {
  return (
    /\/out\/\.[a-z]+-build-ready$/.test(rel) ||
    rel.endsWith("out/metadata/build-meta.json") ||
    rel.endsWith("node_modules/.bin/electron")
  );
}

// tsup 的内容哈希 chunk 每次构建换名，旧 chunk 是无人引用的孤儿，不必整包重装。
function isChunkChurnRemoval(rel: string): boolean {
  return /\/out\/(main|host)\/chunk-[A-Z0-9]{8}\.(js|js\.map)$/.test(rel);
}

export async function loadBaseline(path: string): Promise<Map<string, string> | null> {
  if (!(await pathExists(path))) return null;
  try {
    return new Map(Object.entries(JSON.parse(await readFile(path, "utf8"))));
  } catch {
    return null;
  }
}

export async function saveBaseline(path: string, manifest: Map<string, string>): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(Object.fromEntries(manifest))}\n`);
}

// 与基线比对，得到变更/删除；tsup chunk 换名单独计数。
export function diffManifest(
  manifest: Map<string, string>,
  baseline: Map<string, string> | null,
): { changed: string[]; removed: number; churned: number } {
  const changed: string[] = [];
  let removed = 0;
  let churned = 0;
  if (!baseline) return { changed, removed, churned };
  for (const [rel, hash] of manifest) {
    if (baseline.get(rel) !== hash) changed.push(rel);
  }
  for (const rel of baseline.keys()) {
    if (manifest.has(rel)) continue;
    if (isChunkChurnRemoval(rel)) churned += 1;
    else removed += 1;
  }
  return { changed, removed, churned };
}

export async function changedBytes(ohosRoot: string, changed: string[]): Promise<number> {
  let total = 0;
  for (const rel of changed) {
    try {
      total += (await stat(join(ohosRoot, rel))).size;
    } catch {
      total += 0;
    }
  }
  return total;
}

export function planHqf({
  changed,
  removed,
  bytes,
  installed,
  installedModule,
}: {
  changed: string[];
  removed: number;
  bytes: number;
  installed: boolean;
  installedModule: string | null;
}): { mode: "full" | "up-to-date" | "hqf"; reason: string } {
  if (!installed) return { mode: "full", reason: "应用未安装" };
  if (installedModule && installedModule !== OHOS_MODULE_NAME) {
    return { mode: "full", reason: `模块名 ${installedModule} → ${OHOS_MODULE_NAME}` };
  }
  if (changed.length === 0 && removed === 0) return { mode: "up-to-date", reason: "无变更" };
  if (removed > 0) return { mode: "full", reason: `有 ${removed} 处删除` };
  if (changed.length > HFQ_MAX_FILES) {
    return { mode: "full", reason: `${changed.length} 个文件超阈值 ${HFQ_MAX_FILES}` };
  }
  if (bytes > HFQ_MAX_BYTES) {
    return { mode: "full", reason: `${(bytes / 1024 / 1024).toFixed(1)}MB 超阈值 50MB` };
  }
  return { mode: "hqf", reason: `${changed.length} 个文件（${(bytes / 1024).toFixed(0)}KB）` };
}

// 应用是否安装在设备上；bm dump 对未装应用的退出码可能仍是 0，按输出判定。
export function isAppInstalled(hdc: string, serial: string, bundleName: string): boolean {
  const result = spawnSync(hdc, ["-t", serial, "shell", "bm", "dump", "-n", bundleName], {
    encoding: "utf8",
    stdio: "pipe",
  });
  const escaped = bundleName.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  return (
    result.status === 0 &&
    new RegExp(`"bundleName"\\s*:\\s*"${escaped}"`, "u").test(result.stdout ?? "")
  );
}

export function installedModuleName(
  hdc: string,
  serial: string,
  bundleName: string,
): string | null {
  const result = spawnSync(hdc, ["-t", serial, "shell", "bm", "dump", "-n", bundleName], {
    encoding: "utf8",
    stdio: "pipe",
  });
  if (result.status !== 0) return null;
  return /"moduleName"\s*:\s*"([^"]+)"/u.exec(result.stdout ?? "")?.[1] ?? null;
}

// 写 hvigor PrepareQuickfix 约定的编译配置与变更清单（每次重写）。
async function writePatchInputs({
  ohosRoot,
  cltRoot,
  changed,
  log,
}: {
  ohosRoot: string;
  cltRoot: string;
  changed: string[];
  log?: (step: string, message: string) => void;
}): Promise<void> {
  const moduleDir = join(ohosRoot, "entry");
  const buildDir = join(moduleDir, "build", "dev");
  const intermediates = join(buildDir, "intermediates");
  const loaderOut = join(intermediates, "loader_out", "dev");
  const resDir = join(intermediates, "res", "dev");
  const buildConfigPath = join(moduleDir, "build", "config", "buildConfig.json");
  await mkdir(dirname(buildConfigPath), { recursive: true });
  await writeFile(
    buildConfigPath,
    JSON.stringify(
      {
        compileConfig: {
          deviceType: "default",
          buildMode: "debug",
          compilerType: "ark",
          note: "false",
          logLevel: "3",
          hapMode: "false",
          img2bin: "true",
          Path: `${join(cltRoot, "tool", "node", ...(process.platform === "win32" ? [] : ["bin"]))}${sep}`,
          projectProfilePath: join(ohosRoot, "build-profile.json5"),
          localPropertiesPath: join(ohosRoot, "local.properties"),
          appResource: join(resDir, "ResourceTable.txt"),
          cachePath: join(buildDir, "cache", "dev", "dev@CompileArkTS", "esmodule", "debug"),
          aceBuildJson: join(intermediates, "loader", "dev", "loader.json"),
          aceModuleJsonPath: join(resDir, "module.json"),
          aceSoPath: join(loaderOut, "nativeDependencies.txt"),
          aceModuleRoot: join(moduleDir, "src", "main", "ets"),
          aceModuleBuild: join(loaderOut, "ets"),
          aceProfilePath: join(resDir, "resources", "base", "profile"),
          aceSuperVisualPath: join(moduleDir, "src", "main", "supervisual"),
          watchMode: "true",
        },
        patchConfig: {
          enableMap: "true",
          mode: "hotReload",
          oldMapFilePath: join(loaderOut, "ets"),
          changedFileList: join(intermediates, "patch", "dev", "changedFileList.json"),
          patchAbcPath: join(intermediates, "patch", "dev", "ets"),
          removeChangedFileListInSdk: "true",
        },
      },
      null,
      2,
    ),
  );

  const patchList = join(intermediates, "patch", "dev", "changedFileList.json");
  await mkdir(dirname(patchList), { recursive: true });
  const resourceRoot = join(ohosRoot, "web_engine/src/main/resources");
  await writeFile(
    patchList,
    JSON.stringify({
      resources: {
        resFile: changed.map((rel) => ({
          filePath: join(ohosRoot, rel),
          resourcePath: resourceRoot,
        })),
        rawFile: [],
      },
      modifiedFiles: [],
    }),
  );
  const hotReloadList = join(intermediates, "hotReload", "changedFileList.json");
  await mkdir(dirname(hotReloadList), { recursive: true });
  await writeFile(hotReloadList, JSON.stringify({ modifiedFilesV2: [] }, null, 2));
  log?.("patch", `变更清单已写入（${changed.length} 个文件）`);
}

// 执行 hqf 增量；任一步失败返回 false，由调用方回退全量。
export async function applyHqf({
  ohosRoot,
  hdc,
  hvigorw,
  cltRoot,
  serial,
  moduleBuild,
  changed,
  log,
}: {
  ohosRoot: string;
  hdc: string;
  hvigorw: string;
  cltRoot: string;
  serial: string;
  moduleBuild: OhosProductBuild;
  changed: string[];
  log?: (step: string, message: string) => void;
}): Promise<boolean> {
  await writePatchInputs({ ohosRoot, cltRoot, changed, log });

  log?.("apply", `hvigor assembleDevHqf（${changed.length} 个文件）`);
  // patch.json 的 bundleName 取自 AppScope/app.json5（hvigor 不认 product 覆盖）。
  const buildHqf = () =>
    spawnCltTool(
      hvigorw,
      [
        "--mode",
        "module",
        "-p",
        `module=${OHOS_MODULE_NAME}@${moduleBuild.target}`,
        "-p",
        `product=${moduleBuild.product}`,
        "-p",
        "debuggable=true",
        "assembleDevHqf",
        "--analyze=normal",
        "--parallel",
        "--incremental",
        "--no-daemon",
      ],
      { cwd: ohosRoot, stdio: "inherit" },
    );
  const result =
    moduleBuild.dev && moduleBuild.bundleName !== moduleBuild.releaseBundleName
      ? withAppBundleName(ohosRoot, moduleBuild.bundleName, buildHqf)
      : buildHqf();
  const hqf = moduleBuild.hqfPath(true);
  if (result.status !== 0 || !(await pathExists(hqf))) {
    log?.("apply", "hqf 生成失败，回退全量");
    return false;
  }

  log?.("apply", `bm quickfix → ${serial}`);
  runHdc(hdc, ["-t", serial, "shell", `aa force-stop ${moduleBuild.bundleName}`], {
    inherit: false,
  });
  const devicePath = `/data/local/tmp/zcode-dev-${Date.now()}.hqf`;
  const pushed = runHdc(hdc, ["-t", serial, "file", "send", hqf, devicePath], { inherit: false });
  const quickfix = pushed
    ? spawnSync(
        hdc,
        ["-t", serial, "shell", "bm", "quickfix", "-a", "-f", devicePath, "-d", "-o"],
        { encoding: "utf8", stdio: "pipe" },
      )
    : null;
  const quickfixOutput = `${quickfix?.stdout ?? ""}${quickfix?.stderr ?? ""}`;
  if (quickfixOutput) process.stdout.write(quickfixOutput);
  const applied = quickfix !== null && quickfix.status === 0 && !/fail/iu.test(quickfixOutput);
  runHdc(hdc, ["-t", serial, "shell", "rm", "-f", devicePath], { inherit: false });
  if (!applied) {
    log?.("apply", "quickfix 安装失败，回退全量");
    return false;
  }

  runHdc(hdc, ["-t", serial, "shell", `aa start -a EntryAbility -b ${moduleBuild.bundleName}`]);
  log?.("apply", "hqf 热推完成");
  return true;
}
