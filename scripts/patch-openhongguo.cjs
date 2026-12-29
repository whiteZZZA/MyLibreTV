// openhongguo 在 index.js 里用 createRequire() 加载 dist/wasm_exec.js；
// 由于该包 package.json 声明了 "type": "module"，Node 18 下 require() ESM 作用域的 .js 会抛
// ERR_REQUIRE_ESM（Node 22 的 require(esm) 才允许）。这里改为动态 import，兼容 Node 18+。
// 由 package.json 的 postinstall 在 npm install / npm ci 后自动执行。
const fs = require('node:fs');
const path = require('node:path');

const file = path.join(__dirname, '..', 'node_modules', 'openhongguo', 'index.js');
if (!fs.existsSync(file)) process.exit(0);
let source = fs.readFileSync(file, 'utf8');
if (source.includes('pathToFileURL')) process.exit(0);
const oldText = "    const require = createRequire(import.meta.url);\n    require(join(here, 'dist', 'wasm_exec.js')); // 定义 globalThis.Go";
const newText = "    const { pathToFileURL } = await import('node:url');\n    await import(pathToFileURL(join(here, 'dist', 'wasm_exec.js')).href); // 定义 globalThis.Go（Node 18 需动态 import）";
if (!source.includes(oldText)) {
  console.warn('[patch-openhongguo] 未找到待替换片段，跳过（openhongguo 版本可能已更新）');
  process.exit(0);
}
source = source.replace(oldText, newText);
fs.writeFileSync(file, source);
console.log('[patch-openhongguo] patched for Node 18 compatibility');
