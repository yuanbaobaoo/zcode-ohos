// build-profile.json5 的文本级读写：product/target 补齐、signingConfig 选择。
// 本机文件不入库（机器相关），模板入库；脚本只做增量与纠正，不覆盖用户已填的签名材料
// （specs/ohos-port/impl/impl-01、impl-08）。
//
// 为什么不用 JSON5 解析器：文件含注释与单/双引号混用，重写会丢注释与用户的排版；
// 这里只在目标位置做文本插入/替换，保持其余内容原样。

// 从 `openIndex` 处的 `[` 或 `{` 找到配对的收括号下标；跳过字符串与注释。
function findMatchingBracket(text, openIndex) {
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

function skipString(text, quoteIndex) {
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
function maskNonCode(text) {
  const chars = text.split("");
  const blank = (from, to) => {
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
function findArrayForKey(text, key, from = 0) {
  const masked = maskNonCode(text);
  const pattern = new RegExp(`(^|[^\\w])${key}\\s*:\\s*\\[`, "u");
  const match = pattern.exec(masked.slice(from));
  if (!match) return -1;
  return from + match.index + match[0].lastIndexOf("[");
}

// 把 `entry` 追加到数组末尾（保留原有缩进与尾逗号风格）。
function appendArrayEntry(text, arrayOpenIndex, entry) {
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
function listArrayObjects(text, arrayOpenIndex) {
  const close = findMatchingBracket(text, arrayOpenIndex);
  if (close === -1) return [];
  const objects = [];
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

export function readStringField(block, key) {
  const pattern = new RegExp(`(^|[^\\w])${key}\\s*:\\s*(['"])((?:\\\\.|(?!\\2).)*)\\2`, "u");
  const match = pattern.exec(block);
  return match ? match[3] : undefined;
}

function readName(block) {
  return readStringField(block, "name");
}

function blockOf(text, range) {
  return text.slice(range.start, range.end + 1);
}

function productsArray(text) {
  const productsOpen = findArrayForKey(text, "products");
  if (productsOpen === -1) throw new Error("build-profile.json5: 未找到 app.products");
  return productsOpen;
}

// entry 模块（`srcPath: './entry'`，兼容旧模块名 electron）在 modules 数组里的对象区间。
function entryModuleRange(text) {
  const modulesOpen = findArrayForKey(text, "modules");
  if (modulesOpen === -1) throw new Error("build-profile.json5: 未找到 modules");
  const entry = listArrayObjects(text, modulesOpen).find((range) => {
    const block = blockOf(text, range);
    return readStringField(block, "srcPath") === "./entry" || readName(block) === "electron";
  });
  if (!entry) throw new Error("build-profile.json5: modules 里没有 zcode 模块");
  return entry;
}

function moduleTargetsOpen(text) {
  const entry = entryModuleRange(text);
  const block = blockOf(text, entry);
  const relative = findArrayForKey(block, "targets");
  if (relative === -1) throw new Error("build-profile.json5: zcode 模块没有 targets");
  return entry.start + relative;
}

function findProductBlock(text, productName) {
  const blocks = listArrayObjects(text, productsArray(text));
  const range = blocks.find((item) => readName(blockOf(text, item)) === productName);
  return range ? blockOf(text, range) : undefined;
}

function findTargetBlock(text, targetName) {
  const blocks = listArrayObjects(text, moduleTargetsOpen(text));
  const range = blocks.find((item) => readName(blockOf(text, item)) === targetName);
  return range ? blockOf(text, range) : undefined;
}

// product 在 build-profile 里声明的 bundleName；缺省返回 undefined（回落到 AppScope）。
export function readProductBundleName(text, productName) {
  const block = findProductBlock(text, productName);
  return block ? readStringField(block, "bundleName") : undefined;
}

export function findSigningConfigBlock(text, name) {
  const open = findArrayForKey(text, "signingConfigs");
  if (open === -1) return undefined;
  const range = listArrayObjects(text, open).find((item) => readName(blockOf(text, item)) === name);
  return range ? blockOf(text, range) : undefined;
}

export function readProductSigningConfig(text, productName) {
  const block = findProductBlock(text, productName);
  return block ? readStringField(block, "signingConfig") : undefined;
}

// `app.signingConfigs[].name` 清单；文件缺 signingConfigs 时为空数组。
export function listSigningConfigNames(text) {
  const open = findArrayForKey(text, "signingConfigs");
  if (open === -1) return [];
  return listArrayObjects(text, open)
    .map((range) => readName(blockOf(text, range)))
    .filter(Boolean);
}

function insertIntoArray(arrayText, product) {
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

function ensureApplyProduct(text, targetRange, product, changed, label) {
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

function removeProductFromTarget(text, targetRange, product, changed, label) {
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

export function buildReleaseProductBlock({ bundleName } = {}) {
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

export function buildDevProductBlock({ bundleName }) {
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

export function buildTargetBlock(name) {
  return `{
  name: '${name}',
  applyToProducts: [
    '${name}',
  ],
}`;
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * 补齐 product 与对应的 entry target（幂等）：缺 product 就追加，缺 target 就追加，
 * target 的 applyToProducts 补上 product，并把同一 product 从其它 target 的
 * applyToProducts 移除（一个 product 只能命中一个 target）。
 *
 * @param {string} text 本机 build-profile.json5 原文
 * @param {{products: Array<{name: string, targetName: string, productBlock: string, targetBlock: string}>}} options
 * @returns {{text: string, changed: string[]}}
 */
export function ensureProductEntries(text, { products }) {
  const changed = [];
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

  // 模块名统一：旧 checkout 的模块名可能是 electron。
  const entry = entryModuleRange(next);
  const block = blockOf(next, entry);
  const renamed = block.replace(/(\bname\s*:\s*)(['"])(?:electron|entry)\2/u, "$1'zcode'");
  if (renamed !== block) {
    next = next.slice(0, entry.start) + renamed + next.slice(entry.end + 1);
    changed.push("module name zcode");
  }

  return { text: next, changed };
}

/**
 * 把 product 的 signingConfig 指向指定组；`null` 表示移除该字段。
 * 只改选中 product 的字段，signingConfigs 里的材料保持原样（用户维护）。
 *
 * @returns {{text: string, changed: boolean}}
 */
export function setProductSigningConfig(text, productName, signingName) {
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
