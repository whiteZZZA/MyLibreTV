import { bounded, DriveError, DriveHttp, homes, isAccountEndpoint, record, str } from './http';

// Only the response from the user's own pending Baidu login is accepted here.
// Never execute passport's HTML, JSONP callback or arbitrary cross-domain scripts.
function readSession(body: string): Record<string, unknown> {
  const text = body.replace(/&quot;|&#34;|&#x22;/gi, '"').replace(/&#39;|&apos;/gi, "'");
  // Prefer structured JSON, including sessions nested in data. Some clients
  // instead get JSONP with a separately quoted, HTML-encoded session.
  try {
    const obj=record(JSON.parse(body));
    const data=record(obj.data);
    const raw=data.session ?? obj.session;
    const structured=record(typeof raw === 'string' ? JSON.parse(raw.replace(/&quot;|&#34;|&#x22;/gi,'"')) : raw);
    if (structured.bduss) return {...structured, stokenList:structured.stokenList ?? data.stokenList ?? obj.stokenList};
  } catch { /* parse only the session object below */ }
  const len = text.length;
  const field = /(?:^|[{\s,])["']?session["']?\s*:\s*/g;
  const match = field.exec(text);
  if (!match) return {};
  let start = field.lastIndex;
  const quote = text[start] === '"' || text[start] === "'" ? text[start++] : '';
  if (text[start] !== '{') return {};
  let value = '';
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < len; i++) {
    let ch = text[i];
    if (quote && ch === '\\' && (text[i+1] === '"' || text[i+1] === '\\' || text[i+1] === '/')) {
      ch = text[++i];
    }
    value += ch;
    if (escaped) { escaped = false; continue; }
    if (ch === '\\') { escaped = true; continue; }
    if (ch === '"') { inString = !inString; continue; }
    if (inString) continue;
    if (ch === '{') depth++;
    if (ch === '}' && --depth === 0) {
      try { return record(JSON.parse(value)); } catch { return {}; }
    }
  }
  return {};
}

function applyNetdiskSession(http: DriveHttp, body: string) {
  const session = readSession(body);
  const bduss = str(session.bduss);
  if (!/^[A-Za-z0-9._~+=/-]{16,2048}$/.test(bduss)) return;
  let entries: unknown = session.stokenList;
  if (typeof entries === 'string' && entries.startsWith('[')) {
    try { entries = JSON.parse(entries); } catch { entries = []; }
  }
  const list = Array.isArray(entries) ? entries : [entries];
  const scoped = list.map(str).find((item) => /^netdisk#[A-Za-z0-9._~+=/-]{16,1024}$/.test(item));
  // Set only on the HTTPS netdisk host. Do not forward credentials for other products.
  for (const [name, value] of [['BDUSS', bduss], ['STOKEN', scoped?.slice(8)]]) {
    if (!value) continue;
    for (const old of http.jar.getCookiesSync(homes.baidu)) {
      if (old.key === name && old.domain && old.path) {
        const domain = old.hostOnly ? '' : '; Domain=' + old.domain;
        http.jar.setCookieSync(name + '=; Max-Age=0; Secure; Path=' + old.path + domain, homes.baidu);
      }
    }
    http.jar.setCookieSync(name + '=' + value + '; Path=/; Secure; HttpOnly', homes.baidu);
  }
}

export async function finishBaiduLogin(http: DriveHttp, login: Response) {
  if (http.drive !== 'baidu') throw new DriveError('账号类型不匹配。');
  let response = login;
  let base = new URL('https://passport.baidu.com/v3/login/main/qrbdusslogin');
  for (let step = 0; step <= 3; step++) {
    const location = response.headers.get('location');
    if (response.status >= 300 && response.status < 400 && location) {
      await response.body?.cancel();
      const next = new URL(location, base);
      if (step === 3 || !isAccountEndpoint('baidu',next)) {
        throw new DriveError('百度登录需要额外确认，请在官方客户端完成验证后再扫码。');
      }
      base = next;
      response = await http.fetch(next.href);
      continue;
    }
    const body = (await bounded(response, 1024 * 1024)).toString('utf8');
    if (base.hostname === 'passport.baidu.com') applyNetdiskSession(http, body);
    break;
  }
  // A successful phone confirmation does not prove that the disk authorized this client.
  // verifyAccount performs the independent server-side check before marking it connected.
  if (!http.jar.getCookiesSync(homes.baidu).some(c => c.key === 'BDUSS' && !!c.value)) {
    throw new DriveError('已扫码确认，但百度未向网盘签发登录会话。请用百度网盘 App 重新扫码并确认。');
  }
}
