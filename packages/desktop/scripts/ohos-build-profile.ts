// build-profile.json5 的文本级读写：只增改目标条目，保留注释与用户排版（spec 01）。

// 从 `openIndex` 处的 `[` 或 `{` 找到配对的收括号下标；跳过字符串与注释。
interface Range {
  start: number;
  end: number;
}

interface ProductSpec {
  name: string;
  targetName: string;
  productBlock: string;
  targetBlock: string;
}

function findMatchingBracket(text: string, openIndex: number): number {
  const open = text[openIndex];
  if (open !== "[" && open !== "{") {
    throw new Error(`findMatchingBracket: 期望 [ 或 {，实际 ${JSON.stringify(open)}`);
  }
  const close = open === "[" ? "]" : "}";
  let depth = 0;
  for (let index = openIndex; index < text.length; index += 1) {
    const char = text[index];
    const next = text[index + 1];
    if (char === "/" && next === "/") {
      index = text.indexOf("\n", index);
      if (index === -1) return -1;
      continue;
    }
    if (char === "/" && next === "*") {
      index = text.indexOf("*/", index + 2);
      if (index === -1) return -1;
      index += 1;
      continue;
    }
    if (char === '"' || char === "'") {
      index = skipString(text, index);
      continue;
    }
    if (char === open) depth += 1;
    else if (char === close) {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

function skipString(text: string, quoteIndex: number): number {
  const quote = text[quoteIndex];
  for (let index = quoteIndex + 1; index < text.length; index += 1) {
    if (text[index] === "\\") {
      index += 1;
      continue;
    }
    if (text[index] === quote) return index;
  }
  return text.length;
}

// 把注释与字符串内容替换成空格（保持长度），用于只在代码上做结构定位。
function maskNonCode(text: string): string {
  const chars = text.split("");
  const blank = (from: number, to: number): void => {
    for (let index = from; index < to; index += 1) {
      if (chars[index] !== "\n") chars[index] = " ";
    }
  };
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    const next = text[index + 1];
    if (char === "/" && next === "/") {
      const end = text.indexOf("\n", index);
      const stop = end === -1 ? text.length : end;
      blank(index, stop);
      index = stop - 1;
      continue;
    }
    if (char === "/" && next === "*") {
      const close = text.indexOf("*/", index + 2);
      const stop = close === -1 ? text.length : close + 2;
      blank(index, stop);
      index = stop - 1;
      continue;
    }
    if (char === '"' || char === "'") {
      const end = skipString(text, index);
      blank(index, end + 1);
      index = end;
    }
  }
  return chars.join("");
}

// 在 `from` 之后找到代码里 `<key>:` 后的 `[` 下标（注释/字符串里的同名文本不算）。
function findArrayForKey(text: string, key: string, from = 0): number {
  const masked = maskNonCode(text);
  const pattern = new RegExp(`(^|[^\\w])${key}\\s*:\\s*\\[`, "u");
  const match = pattern.exec(masked.slice(from));
  if (!match) return -1;
  return from + match.index + match[0].lastIndexOf("[");
}

// 把 `entry` 追加到数组末尾（保留原有缩进与尾逗号风格）。
function appendArrayEntry(text: string, arrayOpenIndex: number, entry: string): string {
  const close = findMatchingBracket(text, arrayOpenIndex);
  if (close === -1) throw new Error("appendArrayEntry: 数组未闭合");
  const before = text.slice(0, close);
  const trimmed = before.replace(/\s+$/u, "");
  const needsComma = !trimmed.endsWith(",") && !trimmed.endsWith("[");
  const trailing = before.slice(trimmed.length);
  const closingIndent = trailing.includes("\n")
    ? trailing.slice(trailing.lastIndexOf("\n") + 1)
    : "";
  const entryIndent = `${closingIndent}  `;
  const body = entry
    .split("\n")
    .map((line) => (line.length > 0 ? `${entryIndent}${line}` : line))
    .join("\n");
  const insertion = `${needsComma ? "," : ""}\n${body}\n${closingIndent}`;
  return `${trimmed}${insertion}${text.slice(close)}`;
}

// 拆出数组里顶层 `{...}` 对象的区间。
function listArrayObjects(text: string, arrayOpenIndex: number): Range[] {
  const close = findMatchingBracket(text, arrayOpenIndex);
  if (close === -1) return [];
  const objects: Array<{ start: number; end: number }> = [];
  for (let index = arrayOpenIndex + 1; index < close; index += 1) {
    const char = text[index];
    const next = text[index + 1];
    if (char === "/" && next === "/") {
      index = text.indexOf("\n", index);
      if (index === -1) break;
      continue;
    }
    if (char === '"' || char === "'") {
      index = skipString(text, index);
      continue;
    }
    if (char === "{") {
      const end = findMatchingBracket(text, index);
      if (end === -1) break;
      objects.push({ start: index, end });
      index = end;
    }
  }
  return objects;
}

export function readStringField(block: string, key: string): string | undefined {
  const pattern = new RegExp(`(^|[^\\w])${key}\\s*:\\s*(['"])((?:\\\\.|(?!\\2).)*)\\2`, "u");
  const match = pattern.exec(block);
  return match ? match[3] : undefined;
}

function readName(block: string): string | undefined {
  return readStringField(block, "name");
}

function blockOf(text: string, range: Range): string {
  return text.slice(range.start, range.end + 1);
}

function productsArray(text: string): number {
  const productsOpen = findArrayForKey(text, "products");
  if (productsOpen === -1) throw new Error("build-profile.json5: 未找到 app.products");
  return productsOpen;
}

// entry 模块（`srcPath: './entry'`，兼容旧模块名 electron）在 modules 数组里的对象区间。
function entryModuleRange(text: string): Range {
  const modulesOpen = findArrayForKey(text, "modules");
  if (modulesOpen === -1) throw new Error("build-profile.json5: 未找到 modules");
  const entry = listArrayObjects(text, modulesOpen).find((range) => {
    const block = blockOf(text, range);
    return readStringField(block, "srcPath") === "./entry" || readName(block) === "electron";
  });
  if (!entry) throw new Error("build-profile.json5: modules 里没有 zcode 模块");
  return entry;
}

function moduleTargetsOpen(text: string): number {
  const entry = entryModuleRange(text);
  const block = blockOf(text, entry);
  const relative = findArrayForKey(block, "targets");
  if (relative === -1) throw new Error("build-profile.json5: zcode 模块没有 targets");
  return entry.start + relative;
}

function findProductBlock(text: string, productName: string): string | undefined {
  const blocks = listArrayObjects(text, productsArray(text));
  const range = blocks.find((item) => readName(blockOf(text, item)) === productName);
  return range ? blockOf(text, range) : undefined;
}

// product 在 build-profile 里声明的 bundleName；缺省返回 undefined（回落到 AppScope）。
export function readProductBundleName(text: string, productName: string): string | undefined {
  const block = findProductBlock(text, productName);
  return block ? readStringField(block, "bundleName") : undefined;
}

export function findSigningConfigBlock(text: string, name: string): string | undefined {
  const open = findArrayForKey(text, "signingConfigs");
  if (open === -1) return undefined;
  const range = listArrayObjects(text, open).find((item) => readName(blockOf(text, item)) === name);
  return range ? blockOf(text, range) : undefined;
}

export function readProductSigningConfig(text: string, productName: string): string | undefined {
  const block = findProductBlock(text, productName);
  return block ? readStringField(block, "signingConfig") : undefined;
}

// `app.signingConfigs[].name` 清单；文件缺 signingConfigs 时为空数组。
export function listSigningConfigNames(text: string): string[] {
  const open = findArrayForKey(text, "signingConfigs");
  if (open === -1) return [];
  return listArrayObjects(text, open)
    .map((range) => readName(blockOf(text, range)))
    .filter((name): name is string => Boolean(name));
}

function insertIntoArray(arrayText: string, product: string): string {
  const inner = arrayText.slice(1, -1);
  if (!inner.includes("\n")) {
    const trimmed = inner.trim();
    return trimmed ? `[${trimmed}, '${product}']` : `['${product}']`;
  }
  const trailing = /\n([ \t]*)$/u.exec(inner);
  const closingIndent = trailing ? trailing[1] : "";
  const body = inner.replace(/\s+$/u, "");
  const lastLine = body.split("\n").pop() ?? "";
  const entryIndent = /^\s*/u.exec(lastLine)?.[0] || `${closingIndent}  `;
  const needsComma = !body.trimEnd().endsWith(",");
  return `[${body}${needsComma ? "," : ""}\n${entryIndent}'${product}',\n${closingIndent}]`;
}

function ensureApplyProduct(
  text: string,
  targetRange: Range,
  product: string,
  changed: string[],
  label: string | undefined,
): string {
  const block = blockOf(text, targetRange);
  const relative = findArrayForKey(block, "applyToProducts");
  if (relative === -1) throw new Error(`build-profile.json5: target ${label} 缺少 applyToProducts`);
  const absolute = targetRange.start + relative;
  const rest = text.slice(absolute);
  const open = rest.indexOf("[");
  const close = findMatchingBracket(rest, open);
  const arrayText = rest.slice(open, close + 1);
  if (new RegExp(`(['"])${escapeRegExp(product)}\\1`, "u").test(arrayText)) return text;
  changed.push(`target ${label} 覆盖 ${product}`);
  return (
    text.slice(0, absolute) +
    rest.slice(0, open) +
    insertIntoArray(arrayText, product) +
    rest.slice(close + 1)
  );
}

function removeProductFromTarget(
  text: string,
  targetRange: Range,
  product: string,
  changed: string[],
  label: string | undefined,
): string {
  const block = blockOf(text, targetRange);
  const relative = findArrayForKey(block, "applyToProducts");
  if (relative === -1) return text;
  const absolute = targetRange.start + relative;
  const rest = text.slice(absolute);
  const open = rest.indexOf("[");
  const close = findMatchingBracket(rest, open);
  const arrayText = rest.slice(open, close + 1);
  const pattern = new RegExp(`,\\s*(['"])${escapeRegExp(product)}\\1(?=\\s*[,\\]])`, "u");
  const cleaned = arrayText.replace(pattern, "");
  if (cleaned === arrayText) return text;
  changed.push(`从 target ${label} 移除 ${product}`);
  return text.slice(0, absolute) + rest.slice(0, open) + cleaned + rest.slice(close + 1);
}

export function buildReleaseProductBlock({ bundleName }: { bundleName?: string } = {}) {
  const bundleLine = bundleName ? `\n  bundleName: '${bundleName}',` : "";
  return `{
  name: 'release',
  compatibleSdkVersion: '6.0.2(22)',
  targetSdkVersion: '26.0.0',
  runtimeOS: 'HarmonyOS',${bundleLine}
  signingConfig: 'release',
  buildOption: {
    nativeLib: {
      collectAllLibs: true,
    },
  },
}`;
}

export function buildDevProductBlock({ bundleName }: { bundleName: string }) {
  return `{
  name: 'dev',
  bundleName: '${bundleName}',
  label: '$string:app_name_dev',
  compatibleSdkVersion: '6.0.2(22)',
  targetSdkVersion: '26.0.0',
  runtimeOS: 'HarmonyOS',
  buildOption: {
    nativeLib: {
      collectAllLibs: true,
    },
  },
}`;
}

export function buildTargetBlock(name: string): string {
  return `{
  name: '${name}',
  applyToProducts: [
    '${name}',
  ],
}`;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// 幂等补齐 product/target，并保证一个 product 只命中一个 target（spec 01）。
export function ensureProductEntries(
  text: string,
  { products }: { products: ProductSpec[] },
): { text: string; changed: string[] } {
  const changed: string[] = [];
  let next = text;

  for (const spec of products) {
    const existing = findProductBlock(next, spec.name);
    if (!existing) {
      next = appendArrayEntry(next, productsArray(next), spec.productBlock);
      changed.push(`${spec.name} product`);
    }
  }

  for (const spec of products) {
    let targetsOpen = moduleTargetsOpen(next);
    let targetRanges = listArrayObjects(next, targetsOpen);
    let target = targetRanges.find((range) => readName(blockOf(next, range)) === spec.targetName);
    if (!target) {
      next = appendArrayEntry(next, targetsOpen, spec.targetBlock);
      changed.push(`${spec.targetName} target`);
      targetsOpen = moduleTargetsOpen(next);
      targetRanges = listArrayObjects(next, targetsOpen);
      target = targetRanges.find((range) => readName(blockOf(next, range)) === spec.targetName);
    }
    for (const range of listArrayObjects(next, moduleTargetsOpen(next))) {
      const label = readName(blockOf(next, range));
      if (label === spec.targetName) continue;
      next = removeProductFromTarget(next, range, spec.name, changed, label);
    }
    const current = listArrayObjects(next, moduleTargetsOpen(next)).find(
      (range) => readName(blockOf(next, range)) === spec.targetName,
    );
    if (!current) throw new Error(`build-profile.json5: 追加 target ${spec.targetName} 失败`);
    next = ensureApplyProduct(next, current, spec.name, changed, spec.targetName);
  }

  // 模块名统一：兼容旧模块名 electron。
  const entry = entryModuleRange(next);
  const block = blockOf(next, entry);
  const renamed = block.replace(/(\bname\s*:\s*)(['"])(?:electron|entry)\2/u, "$1'zcode'");
  if (renamed !== block) {
    next = next.slice(0, entry.start) + renamed + next.slice(entry.end + 1);
    changed.push("module name zcode");
  }

  return { text: next, changed };
}

// 只改选中 product 的 signingConfig，不碰 signingConfigs 材料（spec 01）。
export function setProductSigningConfig(
  text: string,
  productName: string,
  signingName: string | null,
): { text: string; changed: boolean } {
  const block = findProductBlock(text, productName);
  if (!block) throw new Error(`build-profile.json5: 未找到 product ${productName}`);
  const current = readStringField(block, "signingConfig");
  if (current === (signingName ?? undefined)) return { text, changed: false };

  const start = productsArray(text);
  const range = listArrayObjects(text, start).find(
    (item) => readName(blockOf(text, item)) === productName,
  );
  if (!range) throw new Error(`build-profile.json5: 未找到 product ${productName}`);
  const body = text.slice(range.start, range.end + 1);

  let nextBody;
  if (current !== undefined) {
    nextBody = signingName
      ? body.replace(/(\bsigningConfig\s*:\s*)(['"])(?:\\.|(?!\2).)*\2/u, `$1'${signingName}'`)
      : body
          .replace(/\n\s*signingConfig\s*:\s*(['"])(?:\\.|(?!\1).)*\1,?/u, "")
          .replace(/signingConfig\s*:\s*(['"])(?:\\.|(?!\1).)*\1,?\s*/u, "");
  } else {
    if (!signingName) return { text, changed: false };
    const nameLine = new RegExp(
      `(\\bname\\s*:\\s*(['"])${escapeRegExp(productName)}\\2\\s*,)`,
      "u",
    );
    nextBody = body.replace(nameLine, `$1\n  signingConfig: '${signingName}',`);
    if (nextBody === body) {
      // 内联对象（没有独立 name 行）时插到开括号后。
      nextBody = body.replace(/\{\s*/u, `{ signingConfig: '${signingName}', `);
    }
  }

  return {
    text: text.slice(0, range.start) + nextBody + text.slice(range.end + 1),
    changed: nextBody !== body,
  };
}
