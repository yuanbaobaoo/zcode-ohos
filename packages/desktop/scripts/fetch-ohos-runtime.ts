#!/usr/bin/env node
// 从 GitHub Release tools 提取华为官方 Electron v40 运行时（.so/pak 不入库）。
// ZCODE_OHOS_ELECTRON_URL 可换源；目录布局与源码兜底见 specs/ohos-port/impl/impl-01。

import {
  chmodSync,
  copyFileSync,
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import process from "node:process";
import { dirname, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { applyOhosDotEnv } from "./ohos-env.ts";

const desktopRoot = resolve(import.meta.dirname, "..");
const ohosRoot = resolve(desktopRoot, "ohos");

const ZIP_SHA256 = "5caab8b2ad33a1b9389abdc3d1d171c84e9dd66670adaf14c632ef1d0e95240a";
const DEFAULT_URL =
  "https://github.com/yuanbaobaoo/zcode-ohos/releases/download/tools/electron-ohos-v40.0.1.20260928.2.zip";

// zip 内 tar.gz 的路径前缀与各文件 sha256；启动器必须与 .so 同源（spec 01）。
const TAR_PREFIX = "libelectron/ohos_hap/electron/libs/arm64-v8a";
const TAR_RESFILE_PREFIX = "libelectron/ohos_hap/web_engine/src/main/resources/resfile";
interface RuntimeAsset {
  name: string;
  sha256: string;
  tarPrefix?: string;
  resfile?: boolean;
  path?: string;
}

const FILES: RuntimeAsset[] = [
  {
    name: "libelectron.so",
    sha256: "961fb4719a17eb56821bc7505762d538ca49d60a3f03efba80ebafa9ca78d63f",
  },
  {
    name: "libadapter.so",
    sha256: "fbc96bd91e547a31bcaa2d5641d8cecdf51e442c90686be657fb47d96816bf3f",
  },
  {
    name: "libffmpeg.so",
    sha256: "9e1d6a49393c29f8040fde039819eba0ae652dca89fc5f47fb4997a6111fb1b8",
  },
  {
    name: "electron",
    tarPrefix: TAR_RESFILE_PREFIX,
    sha256: "4e93b86e6f3b94520131a8bc43227aae3ad2cea64635cd084e7a982d86770de4",
  },
];
const DEST_DIRS = [
  resolve(ohosRoot, "entry/libs/arm64-v8a"),
  resolve(ohosRoot, "hnp/lib/arm64-v8a"),
];
// 启动器只进活跃布局的 libs（module.json5 元数据路径）；不进休眠的 hnp/lib。
const LAUNCHER_DEST_DIRS = [resolve(ohosRoot, "entry/libs/arm64-v8a")];
const RESFILE_DIR = resolve(ohosRoot, "web_engine/src/main/resources/resfile");

// 与 .so 同源的 Chromium 资源；由本脚本从同一个 zip 提取，不入库。
const RESFILE_FILES: RuntimeAsset[] = [
  {
    name: "chrome_100_percent.pak",
    resfile: true,
    sha256: "b0ca385453ca1adc15f34b3d18b50dbd56cd8305ef7964dc83506849e5ccffe5",
  },
  {
    name: "chrome_200_percent.pak",
    resfile: true,
    sha256: "093ca6b723ab5807fea7073a1bdbeff796ff0d5f61415e4baca905af494fcdad",
  },
  {
    name: "electron",
    resfile: true,
    sha256: "4e93b86e6f3b94520131a8bc43227aae3ad2cea64635cd084e7a982d86770de4",
  },
  {
    name: "icudtl.dat",
    resfile: true,
    sha256: "1cf67874b5a87a8363a86fb3f81e3cbbed54d389062dab8fb52308d5cf8c8612",
  },
  {
    name: "locales/en-US.pak",
    resfile: true,
    sha256: "e5e068850f65e69f06066c8c63c8083557de2a60a68f351a87550d2367fd4e5e",
  },
  {
    name: "locales/zh-CN.pak",
    resfile: true,
    sha256: "6d786b64f41f55a1c0632c6ff8c653da660f6f2ca427354cd8e7b047ea4fc2c9",
  },
  {
    name: "resources.pak",
    resfile: true,
    sha256: "d47559c9930a4b557f9e09c4bfe5c190af929473101cb287a26bb74348f67b29",
  },
  {
    name: "snapshot_blob.bin",
    resfile: true,
    sha256: "03c600ee3bc481dc0b60d75c07407ec27973f73f885d04354a90cf205f4e2a49",
  },
  {
    name: "v8_context_snapshot.bin",
    resfile: true,
    sha256: "8f98ba05fba760e292cc08d8afcf8dbb6451835b9afb0b494b782c9f1f46caf4",
  },
  {
    name: "vulkan/icd.d/vk_swiftshader_icd.json",
    resfile: true,
    sha256: "34d4d9ebcd8841f2c34ccdbdcc00442bce76fae9b4de1da24c03c0ffb4e60503",
  },
];
const ALL_FILES: RuntimeAsset[] = [...FILES, ...RESFILE_FILES];

function tarPrefixFor(file: RuntimeAsset): string {
  return file.tarPrefix ?? (file.resfile ? TAR_RESFILE_PREFIX : TAR_PREFIX);
}

function destDirsFor(file: RuntimeAsset): string[] {
  if (file.resfile) return [RESFILE_DIR];
  return file.name === "electron" ? LAUNCHER_DEST_DIRS : DEST_DIRS;
}

async function digestFile(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

// 本地文件全部就位且哈希匹配才算有效；任一缺失/不符即整组重取（三件套必须同源）。
// 不做尺寸下限门槛——哈希即完整性证据（启动器仅 6.5KB，尺寸门槛会误判）。
async function localFilesValid() {
  for (const file of ALL_FILES) {
    for (const dir of destDirsFor(file)) {
      const path = resolve(dir, file.name);
      if (!existsSync(path)) return false;
      if ((await digestFile(path)) !== file.sha256) return false;
    }
  }
  return true;
}

async function download(url: string, tempPath: string): Promise<void> {
  console.log(`[fetch-ohos-runtime] downloading ${url}`);
  if (url.startsWith("file://")) {
    const source = fileURLToPath(url);
    try {
      copyFileSync(source, tempPath);
    } catch (error) {
      throw new Error(
        `file:// 复制失败：${source}（${error instanceof Error ? error.message : error}）`,
      );
    }
    return;
  }
  const response = await fetch(url, { redirect: "follow" });
  if (!response.ok || !response.body) {
    throw new Error(`下载失败 HTTP ${response.status}（检查镜像地址与网络）`);
  }
  const total = Number(response.headers.get("content-length")) || 0;
  let received = 0;
  let lastReportMb = 0;
  const body = Readable.fromWeb(response.body);
  body.on("data", (chunk) => {
    received += chunk.length;
    const mb = Math.floor(received / (64 * 1024 * 1024));
    if (mb > lastReportMb) {
      lastReportMb = mb;
      console.log(
        `[fetch-ohos-runtime] ${(received / 1024 / 1024).toFixed(0)}${total > 0 ? `/${(total / 1024 / 1024).toFixed(0)}` : ""}MB`,
      );
    }
  });
  await pipeline(body, createWriteStream(tempPath));
}

// 外层 zip 按平台解压（Windows 用 bsdtar），内层 tar.gz 统一用 tar（spec 01）。
function extract(zipPath: string, workDir: string): Array<RuntimeAsset & { path: string }> {
  mkdirSync(workDir, { recursive: true });
  const toArchivePath = (value: string): string =>
    process.platform === "win32" ? value.replaceAll("\\", "/") : value;
  const unpackZip =
    process.platform === "win32"
      ? spawnSync("tar", ["-xf", toArchivePath(zipPath), "-C", toArchivePath(workDir)])
      : spawnSync("unzip", ["-o", "-q", zipPath, "-d", workDir]);
  if (unpackZip.status !== 0) {
    throw new Error(
      `zip 解包失败（${process.platform === "win32" ? "tar" : "unzip"}）：${unpackZip.error?.message ?? `退出码 ${unpackZip.status}`}`,
    );
  }
  const tarGz = resolve(workDir, "libelectron_144.tar.gz");
  if (!existsSync(tarGz)) throw new Error("zip 内未找到 libelectron_144.tar.gz（包结构变更？）");
  const members = [...new Set(ALL_FILES.map((f) => `${tarPrefixFor(f)}/${f.name}`))];
  const unpackTar = spawnSync("tar", [
    "xzf",
    toArchivePath(tarGz),
    "-C",
    toArchivePath(workDir),
    ...members,
  ]);
  if (unpackTar.status !== 0) {
    throw new Error(
      `tar.gz 解包失败（tar 内层）：${unpackTar.error?.message ?? `退出码 ${unpackTar.status}`}`,
    );
  }
  return ALL_FILES.map((f) => ({ ...f, path: resolve(workDir, tarPrefixFor(f), f.name) }));
}

// 存在性检查（不做哈希，供构建期与 check 复用）：三件 .so 与 resfile 资源都在、
// 且 .so 不是半截文件。哈希校验由 ensureOhosRuntime 在跳过下载前做一次。
export function hasOhosRuntimeFiles() {
  for (const file of ALL_FILES) {
    for (const dir of destDirsFor(file)) {
      const path = resolve(dir, file.name);
      if (!existsSync(path)) return false;
      if (!file.resfile && file.name.endsWith(".so") && statSync(path).size < 1024 * 1024) {
        return false;
      }
    }
  }
  return true;
}

// 构建期只做检查：缺了指向 ohos:setup，不在构建中途下载 368MB。
// 检查函数可注入，用例才能覆盖"缺失"分支而不动真实资源目录。
export function requireOhosRuntime(has = hasOhosRuntimeFiles) {
  if (!has()) {
    throw new Error(
      "OHOS Electron 运行时或 resfile 资源缺失。先运行 pnpm ohos:setup 一次备齐，" +
        "或运行 packages/desktop/scripts/fetch-ohos-runtime.ts 单独获取。",
    );
  }
}

export async function ensureOhosRuntime() {
  // 镜像地址可来自仓库根 .env/.env.local（白名单见 ohos-env.ts；真实环境变量优先）。
  await applyOhosDotEnv();
  if (await localFilesValid()) {
    console.log("[fetch-ohos-runtime] 运行时文件已存在且哈希匹配，跳过");
    return { skipped: true };
  }

  const url = process.env.ZCODE_OHOS_ELECTRON_URL || DEFAULT_URL;
  const tempZip = resolve(ohosRoot, "entry/libs/arm64-v8a/.runtime-download.zip");
  const workDir = resolve(ohosRoot, "entry/libs/arm64-v8a/.runtime-work");
  try {
    await download(url, tempZip);
    const zipHash = await digestFile(tempZip);
    if (zipHash !== ZIP_SHA256) {
      throw new Error(`zip sha256 不匹配：期望 ${ZIP_SHA256}，实得 ${zipHash}（镜像内容被换？）`);
    }
    const extracted = extract(tempZip, workDir);
    for (const file of extracted) {
      const got = await digestFile(file.path);
      if (got !== file.sha256) {
        throw new Error(`${file.name} sha256 不匹配：期望 ${file.sha256}，实得 ${got}`);
      }
      for (const dir of destDirsFor(file)) {
        const target = resolve(dir, file.name);
        mkdirSync(dirname(target), { recursive: true });
        // 先复制到同目录临时文件再原子改名，避免半截文件被误判为就位。
        // 用 Node 的 copyFileSync 而不是 `cp`：Windows 没有 cp，复制语义两者一致。
        const tempTarget = `${target}.tmp`;
        copyFileSync(file.path, tempTarget);
        renameSync(tempTarget, target);
        // 启动器须带执行位（utilityProcess 经它 re-exec）；resfile 副本不执行。
        // Windows 无 POSIX 权限位，执行位由 HAP 打包阶段决定（见 specs/ohos-port/impl/impl-01 Windows 节）。
        if (file.name === "electron" && !file.resfile && process.platform !== "win32") {
          chmodSync(target, 0o755);
        }
      }
      console.log(`[fetch-ohos-runtime] ${file.name}${file.resfile ? " (resfile)" : ""} OK`);
    }
  } finally {
    if (existsSync(tempZip)) rmSync(tempZip, { force: true });
    if (existsSync(workDir)) rmSync(workDir, { recursive: true, force: true });
  }
  return { skipped: false };
}

const isEntrypoint = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint) {
  ensureOhosRuntime().catch((error) => {
    console.error(`[fetch-ohos-runtime] ERROR: ${error instanceof Error ? error.message : error}`);
    process.exit(1);
  });
}
