// 对应原脚本里的 import 'assets://js/vendor/crypto-js.js'（FongMi 资源内脚本）。
// 这里复用本目录内置的 crypto-js 4.2.0（MIT），挂到 globalThis.CryptoJS 供 hongguo.js 读取。
import CryptoJS from './crypto-js.js';

const lib = CryptoJS && CryptoJS.default ? CryptoJS.default : CryptoJS;
globalThis.CryptoJS = lib;

export default lib;
