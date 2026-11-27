#!/usr/bin/env node
// 组装鸿蒙 HAP 的 resfile（resources/app = out/ + package.json + node_modules 闭包，
// glm/tools/config 同构映射）。用法：node build-ohos.mjs [--skip-agent|--skip-build]

import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { collectRuntimeModuleClosureEntries } from "./runtime-dependency-closure.mjs";
import { runDesktopProductionBuild } from "./run-production-build.mjs";
import { applyDevWindowTitle, writeDevIdentityMarker } from "./ohos-dev-identity.mjs";
import { applyOhosDotEnv } from "./ohos-env.mjs";
import { requireCommandLineTools } from "./ohos-clt.mjs";

// 工具链变量（DEVECO_CLI_CLT_PATH 等）可来自仓库根 .env/.env.local，真实环境变量优先；
// 必须在 CLT 根解析之前应用（bundle-ohos.mjs 派发时会带上已应用的变量，此处兜底独立执行）。
await applyOhosDotEnv();

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const desktopRoot = join(repoRoot, "packages", "desktop");
const ohosProjectRoot = join(desktopRoot, "ohos");
const resfileDir = join(ohosProjectRoot, "web_engine", "src", "main", "resources", "resfile");
const resResourcesDir = join(resfileDir, "resources");
const appDir = join(resResourcesDir, "app");

const args = new Set(process.argv.slice(2));
const skipAgent = args.has("--skip-agent");
const skipBuild = args.has("--skip-build");
// 发版 tag 由 bundle-ohos 从 package.json 派生后传入，只写进 build-meta（运行时更新检查与
// About 读它），不参与 versionName —— 那是 app.json5 的事。dev 构建不传，保持 null。
const releaseVersionFlagIndex = process.argv.indexOf("--ohos-release-version");
const ohosReleaseVersion =
  releaseVersionFlagIndex === -1 ? null : (process.argv[releaseVersionFlagIndex + 1] ?? null);
// dev 身份：仅 ohos:run 传入。影响打包进 HAP 的窗口标题（正式打包不传）。
const devIdentity = args.has("--dev-identity");

function log(step, message) {
  console.log(`[build-ohos] ${step}: ${message}`);
}

function run(command, cwd) {
  const result = spawnSync(command, {
    cwd,
    shell: true,
    stdio: "inherit",
    env: {
      ...process.env,
      NODE_ENV: "production",
      // agent bundle 与 native 工具按 <platform>-<arch> 落盘；OHOS 目标恒为
      // linux-arm64，不注入会按构建宿主平台落错目录，组装阶段取不到。
      ZCODE_TARGET_OS: process.env.ZCODE_TARGET_OS ?? "linux",
      ZCODE_TARGET_ARCH: process.env.ZCODE_TARGET_ARCH ?? "arm64",
      // 下游 staging 据此跳过桌面钥匙串原生包（OHOS 由 Main 的系统资产库负责，spec 16）。
      ZCODE_OHOS_BUILD: "1",
    },
  });
  if (result.status !== 0) {
    throw new Error(`command failed (${result.status}): ${command} (in ${cwd})`);
  }
}

// tsup 保持 node_modules 裸导入 external，运行时按 flat 布局从 app/node_modules 解析，
// 因此闭包根取 desktop dependencies 全集（不含 workspace 包与 electron 本体）。
function resolveDesktopRuntimeDependencyNames() {
  const packageJson = JSON.parse(readFileSync(join(desktopRoot, "package.json"), "utf8"));
  return Object.keys(packageJson.dependencies ?? {}).filter(
    (name) => name !== "electron" && !name.startsWith("@zcode/"),
  );
}

function moduleLookupRoots() {
  const root = join(repoRoot, "node_modules");
  return [
    repoRoot,
    desktopRoot,
    join(root, ".pnpm", "node_modules"),
    join(desktopRoot, "node_modules"),
  ];
}

// HAP 打包会过滤 resfile 里点开头的文件/目录（实证：.zcode-plugin、.mcp.json 进不了包），
// 官方插件协议依赖它们做存在性证据与 seed 清单。stage 时平铺成非点副本（zcode-flat/*），
// CLI 侧 flatFileCanonicalPath 反向还原（bundled-plugins.ts），缓存形态跨平台一致。
function stageFlatDotEntries(packagesDir) {
  if (!existsSync(packagesDir)) return;
  const dotEntries = [
    [join(".zcode-plugin", "plugin.json"), join("zcode-flat", "plugin.json")],
    [".mcp.json", join("zcode-flat", "mcp.json")],
  ];
  let staged = 0;
  for (const entry of readdirSync(packagesDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const packageDir = join(packagesDir, entry.name);
    for (const [dotPath, flatPath] of dotEntries) {
      const source = join(packageDir, dotPath);
      if (!existsSync(source)) continue;
      const target = join(packageDir, flatPath);
      mkdirSync(dirname(target), { recursive: true });
      copyFileSync(source, target);
      staged += 1;
    }
  }
  if (staged > 0) log("resources", `glm dot entries flattened (zcode-flat/*): ${staged}`);
}

function copyPruned(source, target, { pruneMaps = false } = {}) {
  cpSync(source, target, {
    recursive: true,
    filter: (sourcePath) => {
      if (pruneMaps && sourcePath.endsWith(".map")) return false;
      return true;
    },
  });
}

// Node 20.18.1 无 node:sqlite；把 ESM 静态 import 重写到惰性 shim，机制见 spec 02 §14。
// shim 自身及 createRequire 加载器不能被改写，否则兼容层不可加载。
function patchOhosNodeSqliteStaticImports(outRoot) {
  const files = collectJsFiles(outRoot);
  // 没有 sqlite 消费链的图（如 extension-host）无需 shim：tsup 侧已无静态 import，
  // 这里提前返回，避免把「本图不消费 sqlite」误报成重写失败。
  if (!files.some((file) => readFileSync(file, "utf8").includes("node:sqlite"))) {
    log("build", `${basename(outRoot)}: no node:sqlite consumer, rewrite skipped`);
    return;
  }
  // shim 符号从含 loadNodeSqlite 的参考 chunk 反查：优先从 export 块找本地绑定名
  // （普通 chunk），找不到时从函数定义直接拿名并重导出（ESM 入口 chunk 无 export
  // 块，loadNodeSqlite 定义就在入口里）。
  let refFile;
  let loadSymbol;
  let exportedName;
  let needsReexport = false;
  for (const file of files) {
    const content = readFileSync(file, "utf8");
    if (!content.includes("[ohos-sqlite] backend loaded")) continue;
    const exportBlock = content.match(/export\{([^}]+)\};?\s*$/m);
    const exportEntries = exportBlock
      ? exportBlock[1].split(",").map((x) => x.trim().split(/\s+as\s+/))
      : [];
    for (const parts of exportEntries) {
      const local = parts[0];
      if (!local) continue;
      // 可靠判别：minify 后 loadNodeSqlite 的控制流形状会变体（if-return / return-or /
      // 缓存链），但函数体必含 "node:sqlite" 字面量（非 OHOS 分支
      // nodeRequire("node:sqlite")）。getDataBaseDir 等同形态函数不含该字面量。
      const fn = content.match(
        new RegExp(`function\\s+${escapeRegExp(local)}\\s*\\(\\)\\{[^}]{0,500}`),
      );
      if (fn && fn[0].includes("node:sqlite")) {
        loadSymbol = local;
        exportedName = parts[1] ?? local;
        refFile = file;
        break;
      }
    }
    if (!loadSymbol) {
      // 入口 chunk：loadNodeSqlite 本地定义但不在 export 块里（同样按字面量判别）。
      for (const m of content.matchAll(/function\s+(\w+)\s*\(\)\{[^}]{0,500}/g)) {
        if (m[0].includes("node:sqlite")) {
          loadSymbol = m[1];
          refFile = file;
          needsReexport = true;
          break;
        }
      }
    }
    if (loadSymbol) break;
  }
  if (!refFile || !loadSymbol) {
    throw new Error(
      "ohos node:sqlite 构建期重写失败：未找到 loadNodeSqlite 定义 " +
        "（nodeSqliteCompat 聚合 chunk 缺失或形态漂移），无法生成 shim。",
    );
  }
  const refDir = dirname(refFile);
  const shimPath = join(refDir, "ohos-node-sqlite-shim.mjs");
  const refBase = basename(refFile).replace(/\.js$/, "");
  if (needsReexport) {
    // 给入口 chunk 追加重导出（幂等：重复构建不重复追加）；导出名统一固定。
    exportedName = "zcodeOhosLoadNodeSqlite";
    const reexportLine = `export { ${loadSymbol} as ${exportedName} };`;
    const content = readFileSync(refFile, "utf8");
    if (!content.includes(reexportLine)) {
      writeFileSync(refFile, `${content}\n${reexportLine}\n`);
    }
  }
  const shimContent = [
    "// OHOS build-time shim（由 build-ohos.mjs 写入）：桌面 ESM bundle 的 node:sqlite",
    "// 静态 import 在 OHOS Electron（Node 20.18.1）上无法解析，这里把消费模块的 import",
    "// 重写到此惰性 shim，内部经 loadNodeSqlite() 在 OHOS 落原生绑定。Node 20 运行期",
    "// 兼容（require 钩子 + polyfill）由入口引导与 Agent Worker preload 安装，不在此重挂。",
    `import { ${exportedName} as ${loadSymbol} } from "./${refBase}.js";`,
    "",
    `const __target = () => ${loadSymbol}().DatabaseSync;`,
    "export const DatabaseSync = new Proxy(function DatabaseSync() {}, {",
    "  apply() { throw new Error('node:sqlite DatabaseSync must be constructed'); },",
    "  construct(t, args) { return Reflect.construct(__target(), args); },",
    "  get(t, p, r) { return Reflect.get(__target(), p, r); },",
    "  set(t, p, v, r) { return Reflect.set(__target(), p, v, r); },",
    "  has(t, p) { return p in __target(); },",
    "  getPrototypeOf() { return Reflect.getPrototypeOf(__target()); },",
    "});",
    `export const backup = (source, destination) => ${loadSymbol}().backup(source, destination);`,
    `export { ${exportedName} as loadNodeSqlite } from "./${refBase}.js";`,
    "",
  ].join("\n");
  writeFileSync(shimPath, shimContent);
  // 写出即校验： shim 内容异常（如换行被转义成全行注释）会让消费模块在装机后
  // 才报 "does not provide an export"，构建期必须硬失败暴露。
  const writtenShim = readFileSync(shimPath, "utf8");
  if (!writtenShim.includes("export const DatabaseSync") || writtenShim.split("\n").length < 5) {
    throw new Error(`ohos node:sqlite shim 写出内容异常（${shimPath}），检查模板拼接。`);
  }
  const staticImport = /from\s*"node:sqlite"/g;
  let patched = 0;
  for (const file of files) {
    if (file === shimPath) continue;
    const content = readFileSync(file, "utf8");
    if (!staticImport.test(content)) {
      staticImport.lastIndex = 0;
      continue;
    }
    staticImport.lastIndex = 0;
    const relative = relativePath(dirname(file), shimPath);
    writeFileSync(file, content.replace(staticImport, `from "${relative}"`));
    patched += 1;
  }
  // 第二 pass：sourceServerWorkspaceAliasRepo / controllerRemoteIdentityMigration
  // 用 createRequire(import.meta.url)("node:sqlite") 取值，不走静态 import。
  // 解构形状 `{backup?:,DatabaseSync?:}=\w+("node:sqlite")` 在消费 chunk 出现。
  // 参考 chunk 与消费 chunk 可能不同（host/index.js 的 createRequire 落在入口
  // chunk，loadNodeSqlite 在另一 chunk），局部符号跨 chunk 不可见——必须经 shim
  // 的 loadNodeSqlite 命名导出（ESM import），不能用参考 chunk 的局部符号。
  let requirePatched = 0;
  const destructureRe = /(\{[^{}]*DatabaseSync[^{}]*\})\s*=\s*\w+\(\s*["']node:sqlite["']\s*\)/g;
  for (const file of files) {
    if (file === shimPath) continue;
    const content = readFileSync(file, "utf8");
    if (!destructureRe.test(content)) {
      destructureRe.lastIndex = 0;
      continue;
    }
    destructureRe.lastIndex = 0;
    const relative = relativePath(dirname(file), shimPath);
    const shimImport = `import { loadNodeSqlite as zcodeOhosNodeSqlite } from "${relative}";`;
    let next = content.replace(destructureRe, `$1=zcodeOhosNodeSqlite() /* ohos shim */`);
    if (next !== content) {
      if (!next.includes("zcodeOhosNodeSqlite")) {
        next = `${shimImport}\n${next}`;
      } else if (!next.includes(shimImport)) {
        next = `${shimImport}\n${next}`;
      }
      writeFileSync(file, next);
      requirePatched += 1;
    }
  }
  if (requirePatched > 0) {
    log("build", `node:sqlite createRequire call-sites rewritten in ${requirePatched} chunk(s)`);
  }
  patched += requirePatched;
  if (patched === 0) {
    // 幂等友好：上一轮已改写完（shim 存在且 chunk 无剩余静态 import）时只跳
    // 静态 import 重写；createRequire pass 可能还有残留（如新 chunk 引入），继续跑。
    const shimExists = existsSync(join(refDir, "ohos-node-sqlite-shim.mjs"));
    if (shimExists) {
      log("build", "node:sqlite static imports already rewritten; running createRequire pass only");
    } else {
      throw new Error(
        `ohos node:sqlite 构建期重写未命中任何 chunk（outRoot=${outRoot}）；` +
          "请检查桌面 ESM 产物结构与 sqlite 消费模块命名。",
      );
    }
  }
  log("build", `node:sqlite static imports rewritten to OHOS shim in ${patched} chunk(s)`);
  return patched;
}

function relativePath(fromDir, toFile) {
  const fromParts = fromDir.split(/[\\/]/).filter(Boolean);
  const toParts = toFile.split(/[\\/]/).filter(Boolean);
  while (fromParts.length && toParts.length && fromParts[0] === toParts[0]) {
    fromParts.shift();
    toParts.shift();
  }
  const up = fromParts.map(() => "..");
  return [...up, ...toParts].join("/").replace(/^(?!\.)/, "./");
}

function collectJsFiles(rootDir) {
  const files = [];
  const stack = [rootDir];
  while (stack.length) {
    const dir = stack.pop();
    let entries = [];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.name.endsWith(".js")) files.push(full);
    }
  }
  return files;
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function stageApp() {
  rmSync(appDir, { recursive: true, force: true });
  mkdirSync(appDir, { recursive: true });

  const desktopPackageJson = JSON.parse(readFileSync(join(desktopRoot, "package.json"), "utf8"));
  // package.json 只保留运行时需要的字段；main/type 决定 OHOS Electron 如何加载入口。
  const appPackageJson = {
    name: desktopPackageJson.name,
    version: desktopPackageJson.version,
    private: true,
    type: desktopPackageJson.type,
    main: desktopPackageJson.main,
  };
  writeFileSync(join(appDir, "package.json"), `${JSON.stringify(appPackageJson, null, 2)}\n`);

  log("app", "staging out/");
  for (const entry of readdirSync(join(desktopRoot, "out"))) {
    copyPruned(join(desktopRoot, "out", entry), join(appDir, "out", entry), { pruneMaps: true });
  }

  log("app", "collecting runtime node_modules closure");
  const dependencyNames = resolveDesktopRuntimeDependencyNames();
  const entries = collectRuntimeModuleClosureEntries(dependencyNames, moduleLookupRoots());
  mkdirSync(join(appDir, "node_modules"), { recursive: true });
  let copied = 0;
  for (const { moduleName: name, sourceModulePath: packageRoot } of entries) {
    // 桌面系统钥匙串没有 OHOS 产物；凭据只经系统资产库（spec 16），HAP 里不放其它平台 .node。
    if (name === "@napi-rs/keyring" || name.startsWith("@napi-rs/keyring-")) continue;
    const target = join(appDir, "node_modules", name);
    if (existsSync(target)) continue; // flat 布局先到先得，多版本同名以闭包首个为准
    if (!packageRoot || !statSync(packageRoot).isDirectory()) continue;
    cpSync(packageRoot, target, { recursive: true, filter: (p) => !p.endsWith(".map") });
    copied += 1;
  }
  log("app", `node_modules: ${copied} packages`);
}

// 原生产物统一走 build-ohos-native.mjs（POSIX 与 Windows 共用同一份编译参数）：CLT 根由
// 该脚本自己经 ohos-env.mjs 候选链解析，不再需要像过去那样把 DEVECO_CLI_CLT_PATH 注入 sh
// 子进程——Windows 没有 sh，且直调 clang.exe 时包装器里的 sysroot 不会自动生效。
function buildNativeArtifact(target) {
  const result = spawnSync(
    process.execPath,
    [resolve(desktopRoot, "scripts", "build-ohos-native.mjs"), "--target", target],
    { cwd: desktopRoot, stdio: "inherit" },
  );
  return result.status === 0;
}

function stageRuntimeResources() {
  // 与 electron-builder extraResources 映射一致（config/、glm/、tools/、icon）。
  copyPruned(join(repoRoot, "config"), join(resResourcesDir, "config"));
  copyFileSync(join(desktopRoot, "build", "icon.png"), join(resResourcesDir, "icon.png"));
  log("resources", "app icon staged");

  // OHOS 首选 sqlite 后端：双份复制（resfile app 根 + HAP libs，host 进程 require 有
  // loader 重定向必须后者）。产物缺失先自动编译，仍缺即硬失败（issue #1，详见 specs/ohos-port/implemented/02）。
  const zcodeSqliteNativeDir = join(desktopRoot, "native", "ohos-zcode-sqlite");
  const zcodeSqlite = join(zcodeSqliteNativeDir, "zcode_sqlite.node");
  if (!existsSync(zcodeSqlite)) {
    log("resources", "zcode_sqlite.node missing, building via build-ohos-native.mjs");
    if (!buildNativeArtifact("sqlite") || !existsSync(zcodeSqlite)) {
      throw new Error(
        "zcode_sqlite.node 缺失且自动编译失败（resfile 副本缺位会使 HarmonyOS 7 PC " +
          "装机即崩，不能跳过）。排查：① 看上方编译输出；② 需 OHOS SDK clang" +
          "（设 DEVECO_CLI_CLT_PATH 指向 command-line-tools，或把其 bin/ 加入 PATH）；" +
          "③ sqlite 融合源与 Node 头文件由 ohos-native-deps.mjs 自动取到 " +
          `${join(desktopRoot, ".cache", "ohos-native")}，可先单独跑 ` +
          "node packages/desktop/scripts/ohos-native-deps.mjs 预热并看具体报错。",
      );
    }
  }
  cpSync(zcodeSqlite, join(appDir, "zcode_sqlite.node"));
  cpSync(zcodeSqlite, join(ohosProjectRoot, "entry", "libs", "arm64-v8a", "zcode_sqlite.node"));
  log("resources", "zcode_sqlite.node staged (app root + HAP libs)");

  // 凭据主密钥走系统资产库（spec 16）：绑定与 sqlite 同布局双份复制；缺绑定会退回私钥文件，
  // 但默认构建必须带上，否则安全强度静默降级。
  const assetKeyringNativeDir = join(desktopRoot, "native", "ohos-asset-keyring");
  const assetKeyring = join(assetKeyringNativeDir, "ohos_asset_keyring.node");
  if (!existsSync(assetKeyring)) {
    log("resources", "ohos_asset_keyring.node missing, building via build-ohos-native.mjs");
    if (!buildNativeArtifact("asset-keyring") || !existsSync(assetKeyring)) {
      throw new Error(
        "ohos_asset_keyring.node 缺失且自动编译失败（凭据将只能退回私钥文件）。" +
          "排查：需 OHOS SDK clang（DEVECO_CLI_CLT_PATH 指向 command-line-tools）" +
          "与 Node 头文件（由 ohos-native-deps.mjs 自动取到 packages/desktop/.cache/ohos-native/）。",
      );
    }
  }
  cpSync(assetKeyring, join(appDir, "ohos_asset_keyring.node"));
  cpSync(
    assetKeyring,
    join(ohosProjectRoot, "entry", "libs", "arm64-v8a", "ohos_asset_keyring.node"),
  );
  log("resources", "ohos_asset_keyring.node staged (app root + HAP libs)");

  // agent 命令无缝（spec 03）：LD_PRELOAD exec shim，把缺失解释器的 shebang 脚本
  // 改写为 /bin/env（用户目录的预加载被加载器忽略，必须进 HAP libs）。
  const execShimNativeDir = join(desktopRoot, "native", "ohos-exec-shim");
  const execShim = join(execShimNativeDir, "libzcode_exec_shim.so");
  if (!existsSync(execShim)) {
    log("resources", "libzcode_exec_shim.so missing, building via build-ohos-native.mjs");
    if (!buildNativeArtifact("exec-shim") || !existsSync(execShim)) {
      throw new Error(
        "ohos-exec-shim 编译失败（agent 里 /usr/bin/env 脚本无法无缝执行）：" +
          "需 OHOS SDK clang（DEVECO_CLI_CLT_PATH 指向 command-line-tools）。",
      );
    }
  }
  cpSync(execShim, join(ohosProjectRoot, "entry", "libs", "arm64-v8a", "libzcode_exec_shim.so"));
  log("resources", "ohos-exec-shim staged (libzcode_exec_shim.so)");

  const glmSource = join(desktopRoot, "bundled-agents", "linux-arm64", "glm");
  if (existsSync(glmSource)) {
    rmSync(join(resResourcesDir, "glm"), { recursive: true, force: true });
    copyPruned(glmSource, join(resResourcesDir, "glm"));
    stageFlatDotEntries(join(resResourcesDir, "glm", "packages"));
    log("resources", "glm agent bundle staged");
  } else if (!skipAgent) {
    throw new Error("glm agent bundle missing; run prepare:desktop-runtime or use --skip-agent");
  }

  const stageTools = () => {
    const missing = [];
    for (const toolId of ["ripgrep", "bfs", "ugrep"]) {
      const toolSource = join(desktopRoot, "bundled-tools", "linux-arm64", toolId);
      if (existsSync(toolSource)) {
        copyPruned(toolSource, join(resResourcesDir, "tools", toolId));
        log("resources", `tools/${toolId} staged`);
      } else {
        missing.push(toolId);
      }
    }
    return missing;
  };

  let missingTools = stageTools();
  if (missingTools.length > 0) {
    log("resources", `bundled tools missing (${missingTools.join(", ")}), preparing linux-arm64`);
    run("pnpm prepare:native-search -- --platform linux --arch arm64", desktopRoot);
    missingTools = stageTools();
  }
  if (missingTools.length > 0) {
    throw new Error(`bundled tools missing: ${missingTools.join(", ")}`);
  }
}

async function main() {
  // 直接执行本脚本（不经 bundle-ohos）时也要拿到 CLT：只做发现（已装 > 项目缓存），
  // 缺了不在此处失败；原生编译子进程靠这个环境变量复用同一个 CLT。
  try {
    const cltInfo = requireCommandLineTools();
    process.env.DEVECO_CLI_CLT_PATH ??= cltInfo.root;
  } catch (error) {
    // 仅在需要原生编译时才必须；这里不提前失败，让具体步骤给出更贴切的报错。
    console.warn(
      `[build-ohos] command-line-tools 解析失败：${error instanceof Error ? error.message : error}`,
    );
  }

  // libelectron.so 的 io_uring 禁用补丁（seccomp 拒 syscall 425 → SIGSYS 击杀 NodeService）。
  // so 不入库（缺失自动获取）；v40 基线（Node 24 libuv）已移除 io_uring，补丁脚本自动跳过；
  // 其余失败必须硬失败——静默跳过会产出装机必崩的包。
  const { execFileSync } = await import("node:child_process");
  try {
    execFileSync(process.execPath, ["scripts/ohos-patch-libelectron.mjs"], {
      cwd: desktopRoot,
      stdio: "inherit",
    });
  } catch (error) {
    const reason =
      error instanceof Error ? error.message.split(String.fromCharCode(10))[0] : String(error);
    throw new Error(
      `libelectron io_uring 补丁失败（${reason}），该补丁不能跳过（缺失时产物装机即 SIGSYS）。` +
        "libelectron.so 缺失：先运行 pnpm ohos:setup（或 packages/desktop/scripts/fetch-ohos-runtime.mjs）；" +
        "其余失败见上方补丁脚本输出（通常为 libelectron 版本变更导致锚点不匹配）。",
    );
  }

  if (!skipBuild) {
    // workspace 包（@zcode/shared 等）的 exports 指向 src/*.ts，tsup 的 noExternal 能内联
    // TS 源，但 vite/原生 ESM 加载链不行；先构建 workspace dist（等价根目录 build:bootstrap）。
    log("build", "workspace packages (build:bootstrap)");
    run('pnpm -r --filter "./packages/*" --filter "!@zcode/desktop" build', repoRoot);

    log("build", "desktop production build (tsup + vite)");
    run(
      `node scripts/build-metadata.mjs${
        ohosReleaseVersion ? ` --ohos-release-version "${ohosReleaseVersion}"` : ""
      }`,
      desktopRoot,
    );
    await runDesktopProductionBuild({ cwd: desktopRoot });

    // 构建完成后把 out/ 的静态 node:sqlite import 重写到惰性 shim（spec 02 §14）。
  }

  if (!skipAgent) {
    log("agent", "building desktop agent bundle (zcode.cjs)");
    run("node scripts/build-desktop-agent-cli.mjs", repoRoot);
    // 为 zcode.cjs 生成 Node 20 兼容 preload，随 agent bundle 挂到 execArgv（spec 02 §14）。
    const agentDistDir = join(repoRoot, "apps/zcode-cli/packages/cli/dist");
    // pnpm 布局下 esbuild 只提升到仓库根 .bin（desktop 经 tsup 传递依赖，无本地入口）。
    // Windows 上 .bin/esbuild 是无扩展名的 shebang 脚本、cmd 无法执行，统一用 node 直接跑
    // esbuild 的 JS 入口（bin/esbuild），两端同一个文件。
    const esbuildBin = join(repoRoot, "node_modules", "esbuild", "bin", "esbuild");
    run(
      [
        JSON.stringify(process.execPath),
        JSON.stringify(esbuildBin),
        JSON.stringify(join(repoRoot, "packages/shared/src/ohosNodeCompatPreload.ts")),
        "--bundle",
        "--platform=node",
        "--format=cjs",
        "--target=node20",
        `--outfile=${JSON.stringify(join(agentDistDir, "ohos-node-compat.cjs"))}`,
      ].join(" "),
      repoRoot,
    );
    run("pnpm prepare:agent-bundle", desktopRoot);
  }

  stageApp();

  // 桌面产物重写必须在 stageApp() 之后：stageApp 会 rm 重建 appDir，提前打补丁
  // 会被覆盖清空（2026-10-20 实证：顺序颠倒导致 main 进程 ERR_UNKNOWN_BUILTIN_MODULE
  // 弹窗）。只改 resfile 里的组装副本，不碰本地 out/；--skip-build 迭代时同样生效。
  if (devIdentity) {
    const identityLog = (message) => log("identity", message);
    applyDevWindowTitle(appDir, { log: identityLog });
    writeDevIdentityMarker(appDir, { log: identityLog });
  }
  patchOhosNodeSqliteStaticImports(join(appDir, "out", "main"));
  for (const graph of ["host", "scheduler", "extension-host"]) {
    try {
      patchOhosNodeSqliteStaticImports(join(appDir, "out", graph));
    } catch (error) {
      // host/scheduler 的 sqlite 消费链可能不进入该图（main 已崩溃前置拦截）；
      // 缺位不是产物错误，跳过即可。
      log("build", `${graph} node:sqlite rewrite skipped: ${error.message.split("\n")[0]}`);
    }
  }
  stageRuntimeResources();

  log("done", `resfile staged at ${resfileDir}`);
  log(
    "next",
    "assemble HAP: pnpm ohos:bundle（或 cd packages/desktop/ohos && hvigorw assembleHap --mode module）",
  );
}

main().catch((error) => {
  console.error(`[build-ohos] failed: ${error instanceof Error ? error.stack : String(error)}`);
  process.exitCode = 1;
});
