import { finishBaiduLogin } from './baidu-confirm';
import { randomUUID } from 'node:crypto';
import QRCode from 'qrcode';
import type { Drive } from '../drives';
import { bounded, DriveError, DriveSignedOut, DriveHttp, homes, isAccountEndpoint, record, str, urlWith } from './http';

interface Challenge {
  http: DriveHttp;
  id: string;
  issued: number;
  secret: string;
  gid: string;
}
export type LoginAttempt = Challenge & { polling?: boolean };

const passport = 'https://passport.baidu.com';
const quarkCas = 'https://uop.quark.cn/cas/ajax/';
const quarkParams = () => ({ client_id: 532, v: '1.2', request_id: randomUUID() });

export async function createChallenge(drive: Drive) {
  const http = new DriveHttp(drive);
  const gid = randomUUID().toUpperCase();
  let secret: string, qr: string;
  if (drive === 'quark') {
    const result = await http.json(urlWith(quarkCas + 'getTokenForQrcodeLogin', quarkParams()));
    secret = str(record(record(result.data).members).token);
    if (Number(result.status) !== 2000000 || !secret)
      throw new DriveError('夸克二维码生成失败，请稍后重试。');
    qr = await QRCode.toDataURL(
      urlWith('https://su.quark.cn/4_eMHBJ', {
        token: secret,
        client_id: 532,
        ssb: 'weblogin',
        uc_param_str: '',
        uc_biz_str: 'S:custom|OPT:SAREA@0|OPT:IMMERSIVE@1|OPT:BACK_BTN_STYLE@0',
      }),
      { width: 264, margin: 3 },
    );
  } else if (drive === 'baidu') {
    const result = await http.json(
      urlWith(passport + '/v2/api/getqrcode', {
        lp: 'pc',
        qrloginfrom: 'pc',
        gid,
        apiver: 'v3',
        tt: Date.now(),
        tpl: 'netdisk',
      }),
    );
    secret = str(result.sign);
    const raw = str(result.imgurl).replace(/^(?:https?:)?\/\//i, '');
    if (Number(result.errno) !== 0 || !secret || !raw)
      throw new DriveError('百度二维码生成失败，请稍后重试。');
    const image = new URL('https://' + raw);
    if (!isAccountEndpoint('baidu', image)) throw new DriveError('百度登录图片地址异常。');
    const bytes = await bounded(await http.fetch(image.href), 256 * 1024);
    const mime = bytes[0] === 137 ? 'png' : bytes[0] === 255 ? 'jpeg' : bytes[0] === 71 ? 'gif' : '';
    if (!mime) throw new DriveError('百度登录图片无效，请刷新二维码。');
    qr = `data:image/${mime};base64,${bytes.toString('base64')}`;
  } else throw new DriveError('该平台暂不支持扫码。');
  const attempt: LoginAttempt = { id: randomUUID(), issued: Date.now(), http, gid, secret };
  return { attempt, qr };
}

export async function verifyAccount(http: DriveHttp) {
  if (http.drive === 'baidu') {
    const data = await http.json(
      urlWith(homes.baidu + '/api/gettemplatevariable', {
        fields: '["bdstoken","uk"]',
        channel: 'chunlei',
        web: 1,
        app_id: 250528,
        clienttype: 0,
      }),
    );
    if ([-6,-100].includes(Number(data.errno))) {
      throw new DriveSignedOut('百度网盘未接受此次授权，请用百度网盘 App 重新扫码并确认。');
    }
    const token = str(record(data.result).bdstoken || record(data.data).bdstoken);
    if (!http.jar.getCookiesSync(homes.baidu).some(c => c.key === 'BDUSS' && !!c.value)) {
      throw new DriveSignedOut('百度网盘会话已到期，请重新扫码。');
    }
    if (Number(data.errno) === 0 && token && !['0','null','undefined'].includes(token)) return token;
    throw new DriveError('百度网盘未返回可用的操作授权，请稍后重试或到官方客户端完成验证。');
  } else {
    const info = await http.json(homes[http.drive] + '/account/info?fr=pc&platform=pc');
    if ([401,-6,-100].includes(Number(info.code)) || Number(info.status) === 401) {
      throw new DriveSignedOut('网盘已撤销授权，请重新登录。');
    }
    const user = record(info.data);
    if (
      (user.nickname || user.nick_name || user.user_id || user.uid) &&
      http.jar.getCookieStringSync(homes[http.drive])
    )
      return '';
  }
  throw new DriveError('账号未登录或授权已失效，请重新登录。');
}

export async function checkChallenge(attempt: Challenge) {
  if (Date.now() - attempt.issued > 150000) throw new DriveError('二维码已过期，请重新获取。');
  const { http, secret, gid } = attempt;
  if (http.drive === 'quark') {
    const state = await http.json(
      urlWith(quarkCas + 'getServiceTicketByQrcodeToken', { ...quarkParams(), token: secret }),
    );
    const code = Number(state.status);
    if (code === 50004001 || code === 50004003) return { scanned: code === 50004003 };
    const st = str(record(record(state.data).members).service_ticket);
    if (code !== 2000000 || !st) throw new DriveError('夸克二维码过期或已取消，请重新获取。');
    const login = await http.fetch(urlWith(homes.quark + '/account/info', { st, lw: 'scan' }));
    await login.body?.cancel();
    const config = await http.fetch(
      'https://drive-pc.quark.cn/1/clouddrive/config?pr=ucpro&fr=pc&uc_param_str=',
    );
    await config.body?.cancel();
  } else {
    let res;
    try {
      res = await http.json(
        urlWith(passport + '/channel/unicast', {
          channel_id: secret,
          gid,
          tpl: 'netdisk',
          _sdkFrom: 1,
          apiver: 'v3',
          tt: Date.now(),
        }),
        undefined,
        4500,
      );
    } catch (e) {
      if (e instanceof Error && ['AbortError', 'TimeoutError'].includes(e.name)) return { scanned: false };
      throw e;
    }
    if (Number(res.errno) === 1) return { scanned: false };
    if (Number(res.errno) !== 0) throw new DriveError('百度二维码过期或已取消，请重新获取。');
    let raw = res.channel_v;
    if (!raw) return { scanned: false };
    if (typeof raw === 'string') raw = JSON.parse(raw);
    const channel = record(raw);
    if (Number(channel.status) === 1) return { scanned: true };
    if (Number(channel.status) !== 0 || !str(channel.v))
      throw new DriveError('手机端未确认授权，请重新扫码。');
    const tt = Date.now();
    const login = await http.fetch(
      urlWith(passport + '/v3/login/main/qrbdusslogin', {
        v: tt,
        bduss: str(channel.v),
        u: homes.baidu + '/disk/main',
        loginVersion: 'v4',
        qrcode: 1,
        tpl: 'netdisk',
        apiver: 'v3',
        tt,
      }),
    );
    await finishBaiduLogin(http, login);
  }
  return { account: { http, token: await verifyAccount(http) } };
}

// UC 没有复用其他平台的扫码协议。只接受本机用户主动提供的 UC 会话，不读取浏览器资料。
export async function connectUc(value: string) {
  if (!value || value.length > 8192 || /[\r\n\0]/.test(value)) throw new DriveError('UC 会话格式无效。');
  const http = new DriveHttp('uc');
  for (const part of value.split(';')) {
    const item = part.trim();
    if (/^[\w-]+=[^;\s]+$/.test(item))
      http.jar.setCookieSync(item + '; Domain=uc.cn; Path=/; Secure; HttpOnly', homes.uc, {
        ignoreError: true,
      });
  }
  if (!http.jar.getCookieStringSync(homes.uc)) throw new DriveError('请输入有效的 UC 网盘会话。');
  return { http, token: await verifyAccount(http) };
}
