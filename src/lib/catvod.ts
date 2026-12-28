import variant from '@jitl/quickjs-singlefile-cjs-release-sync';
import { newQuickJSWASMModuleFromVariant } from 'quickjs-emscripten-core';
import type { SourceConfig } from './types';
import { publicText } from './public-source';

// 仅复用 WASM 模块。每次调用创建独立运行时、全局对象、请求队列，不注入任何宿主对象。
let wasm: ReturnType<typeof newQuickJSWASMModuleFromVariant> | undefined;
let running = 0;
const MAX_GUEST_BYTES = 16 * 1024 * 1024;
const MAX_REQUESTS = 6;
const bootstrap = `
globalThis.module = { exports: {} };
globalThis.exports = module.exports;
globalThis.__requests = [];
globalThis.req = (url, opts = {}) => new Promise((resolve, reject) => {
  if (String(opts.method || 'GET').toUpperCase() !== 'GET' || opts.body || opts.data) {
    return reject(Error('当前仅支持 GET'));
  }
  __requests.push({ url: String(url), resolve });
});
globalThis.__out = '';
globalThis.__error = '';
globalThis.__run = async (ns, config, op, args) => {
  try {
    const api = await (globalThis.__factory || ns.default || (ns.search ? ns : module.exports));
    if (api.init) await api.init(config);
    if (op === 'play' && !api.play && /^https?:/.test(args[1])) {
      __out = JSON.stringify({ url: args[1] });
      return;
    }
    if (typeof api[op] !== 'function') throw Error('缺少 ' + op + ' 方法');
    const result = await api[op](...args);
    __out = JSON.stringify(result === undefined ? null : result);
  } catch (error) {
    __error = String(error).slice(0, 128) || '执行失败';
  }
};
`;

// 支持静态相对 ESM 依赖。加载器只返回已检查过的脚本，不回退到本地文件系统。
export async function loadModules(url: string, signal: AbortSignal) {
  const modules = new Map<string, string>();
  let size = 0;
  async function load(path: string) {
    if (modules.has(path)) return;
    if (modules.size >= 6) throw new Error('猫源依赖过多');
    const { code, content, finalUrl } = await publicText(path, signal);
    if (code !== 200) throw new Error(`猫源返回 HTTP ${code}`);
    size += content.length;
    if (size > 1024 * 1024) throw new Error('猫源脚本过大');
    modules.set(path, content);
    const imports = content.matchAll(/(?:^|[;\n])\s*(?:import|export)\s+(?:[^;'"]{0,1024}?\s+from\s*)?['"](\.{1,2}\/[^'"]+|\/[^/'"][^'"]*)['"]/g);
    for (const match of imports) {
      const dep = new URL(match[1], finalUrl);
      if (dep.origin !== new URL(url).origin) throw new Error('猫源依赖必须同源');
      await load(dep.href);
    }
  }
  await load(url);
  return modules;
}

export async function runCat(source: SourceConfig, op: 'search' | 'detail' | 'play', args: unknown[], signal: AbortSignal, loaded?: Map<string, string>): Promise<unknown> {
  if (running >= 4) throw new Error('猫源繁忙，请稍后重试');
  if (source.ext && (typeof source.ext !== 'string' || source.ext.length > 4096)) throw new Error('猫源 ext 参数无效或过长');
  const url = new URL(source.url).href;
  const modules = loaded ?? await loadModules(url, signal);
  const mod = await (wasm ??= newQuickJSWASMModuleFromVariant(variant));
  signal.throwIfAborted();
  if (running >= 4) throw new Error('猫源繁忙，请稍后重试');
  const vm = mod.newContext();
  running++;
  try {
    vm.runtime.setMemoryLimit(MAX_GUEST_BYTES);
    vm.runtime.setMaxStackSize(512 * 1024);
    let until = Date.now() + 180;
    const expired = () => Date.now() > until || signal.aborted;
    vm.runtime.setInterruptHandler(expired);
    vm.runtime.setModuleLoader(name => {
      const code = modules.get(name);
      if (!code) throw new Error('不支持的模块');
      return name === url ? code + '\n;if(typeof __jsEvalReturn === "function") globalThis.__factory = __jsEvalReturn();' : code;
    }, (base, name) => new URL(name, base).href);
    function evaluate(code: string, type: 'global' | 'module' = 'global') {
      if (expired()) throw new Error('猫源执行超时');
      const result = vm.evalCode(code, url + '#entry', { type });
      if (result.error) {
        result.error.dispose();
        throw new Error(expired() ? '猫源执行超时' : '猫源脚本或依赖不兼容');
      }
      try {
        return vm.typeof(result.value) === 'string' ? vm.getString(result.value) : '';
      } finally { result.value.dispose(); }
    }
    const config = { skey: source.siteKey || source.key, stype: 3, ext: source.ext || '' };
    evaluate(bootstrap);
    evaluate(`import * as ns from ${JSON.stringify(url)}; globalThis.__run(ns, ${JSON.stringify(config)}, ${JSON.stringify(op)}, ${JSON.stringify(args)});`, 'module');
    for (let i = 0; i <= MAX_REQUESTS; i++) {
      const jobs = vm.runtime.executePendingJobs(256);
      if (jobs.error) { jobs.error.dispose(); throw new Error('猫源任务执行失败'); }
      const error = evaluate('__error');
      if (error) throw new Error('猫源执行失败 ' + error.slice(0, 128));
      const result = evaluate('__out');
      if (result) {
        if (result.length > 1024 * 1024) throw new Error('猫源结果过大');
        const data = JSON.parse(result);
        if (typeof data === 'string' && /^\s*[{[]/.test(data)) return JSON.parse(data);
        return data;
      }
      const target = evaluate('__requests.length && __requests[0].url');
      if (!target || i === MAX_REQUESTS) throw new Error('猫源未返回结果或请求过多');
      const { code, content } = await publicText(new URL(target, url).href, signal);
      until = Date.now() + 100;
      evaluate(`__requests.shift().resolve(${JSON.stringify({ code, content, headers: {} })})`);
    }
    throw new Error('猫源请求过多');
  } finally {
    running--;
    vm.dispose();
  }
}
