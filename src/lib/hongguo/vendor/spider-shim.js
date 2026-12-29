// 为 vendored hongguo.js 提供 FongMi "catvod" 模块的最小 Node 兼容层。
// 原脚本是 FongMi 新版 JS Spider（import {Spider} from "catvod"），这里只补齐它用到的宿主能力：
// - Spider 基类：绑定实例方法（脚本里会直接传 this.detailItem 作为 net.map 的回调）
// - htmlQuery：仅听书字幕使用，这里返回空结构（本接入不做听书）
// - randomX(n)：返回 n 字节随机数的 base64（听书章节密钥登记使用）
import { randomBytes } from 'node:crypto';

export class Spider {
  constructor() {
    let proto = Object.getPrototypeOf(this);
    while (proto && proto !== Object.prototype) {
      for (const name of Object.getOwnPropertyNames(proto)) {
        if (
          name !== 'constructor' &&
          typeof this[name] === 'function' &&
          !Object.prototype.hasOwnProperty.call(this, name)
        ) {
          this[name] = this[name].bind(this);
        }
      }
      proto = Object.getPrototypeOf(proto);
    }
  }
}

export async function htmlQuery() {
  return { blocks: [] };
}

export function randomX(n) {
  return randomBytes(Math.max(1, Number(n) || 16)).toString('base64');
}
