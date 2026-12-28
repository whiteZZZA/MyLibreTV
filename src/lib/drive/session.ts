import { randomUUID } from 'node:crypto';
import { driveIds, type Drive, type DriveReply, type Listing, parseShare } from '../drives';
import { verifyAccount, type LoginAttempt, checkChallenge, connectUc, createChallenge } from './login';
import { DriveError, DriveHttp, DriveSignedOut, str, type Data } from './http';
import { CookieJar } from 'tough-cookie';
import { forget, recall, remember as saveLogin, rememberSeconds, type DriveSnapshot } from './drive-vault';
import {
  type Account,
  type Share,
  type Item,
  type Saved,
  type Media,
  accessShare,
  listShare,
  saveVideo,
  resolveMedia,
  itemKey,
} from './provider';

interface Directory {
  share: Share;
  path: string;
}
interface FileChoice {
  share: Share;
  item: Item;
}
export interface StreamGrant {
  expires: number;
  media: Map<string, Media>;
  paths: Map<string, string>;
  account: Account;
  owner: string;
  host: string;
  saved: Saved;
}
interface AccountState {
  account: Account;
  directories: Map<string, Directory>;
  choices: Map<string, FileChoice>;
  saved: Map<string, Saved>;
  tail: Promise<void>;
}
interface Session {
  connecting?: {id:string};
  id: string;
  host: string;
  expires: number;
  accounts: Map<Drive, AccountState>;
  pending: Map<Drive, LoginAttempt>;
}

function newDriveMemory(){
  return {
    sessions: new Map<string, Session>(),
    grants: new Map<string, StreamGrant>(),
    savedLogin: new WeakMap<Session, Map<Drive, DriveSnapshot>>(),
    activeLogin: new WeakMap<AccountState, {persist: boolean; verified: number}>(),
    loading: new WeakMap<Session, Map<Drive, Promise<void>>>(),
    eviction: new WeakMap<Session, ReturnType<typeof setTimeout>>()
  }
}
// Next.js may bundle the auth and drive routes separately. Both must see logout and renewal.
const globals = globalThis as typeof globalThis & { libreDriveMemoryV2?: ReturnType<typeof newDriveMemory> };
const {sessions, grants, savedLogin, activeLogin, loading, eviction} = (globals.libreDriveMemoryV2 ??= newDriveMemory());
const lifetime = 12 * 3600 * 1000; // Idle in-memory cache only.
function disconnect(s: Session, d: Drive) {
  s.accounts.delete(d);
  s.pending.delete(d);
  for (const [id, grant] of grants)
    if (grant.owner === s.id && grant.account.http.drive === d) grants.delete(id);
}
function release(s: Session) {
  clearTimeout(eviction.get(s));
  savedLogin.delete(s);
  loading.delete(s);
  for (const d of s.accounts.keys()) disconnect(s, d);
  s.pending.clear();
  sessions.delete(s.id);
}
function prune() {
  const now = Date.now();
  for (const [id, g] of grants) if (g.expires <= now) grants.delete(id);
  for (const s of sessions.values()) {
    if (s.expires <= now) release(s);
    for (const [d, q] of s.pending) if (now - q.issued > 150000) s.pending.delete(d);
  }
}
function cookieName(req: Request) {
  const host = req.headers.get('host') || '';
  return 'ltv_cloud_' + (host.match(/:(\d+)$/)?.[1] || 'default');
}
export function sessionId(req: Request) {
  const prefix = cookieName(req) + '=';
  return (
    req.headers
      .get('cookie')
      ?.split(';')
      .map((c) => c.trim())
      .find((c) => c.startsWith(prefix))
      ?.slice(prefix.length) || ''
  );
}
export function removeSession(req: Request) {
  const id = sessionId(req);
  const host = req.headers.get('host') || '';
  const s = sessions.get(id);
  if (s && s.host === host) release(s);
  for (const d of driveIds) forget({id,host},d);
}
export function isLocal(req: Request) {
  return /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(req.headers.get('host') || '');
}
// This timer only evicts inactive process memory. It never sets the lifetime of a saved login.
function scheduleEviction(s: Session) {
  const t = setTimeout(() => {
    if (sessions.get(s.id) === s) {
      if (s.expires <= Date.now()) release(s);
      else scheduleEviction(s);
    }
  }, Math.max(1, s.expires - Date.now()));
  t.unref();
  eviction.set(s, t);
}

export function sessionFor(req: Request) {
  prune();
  const host = req.headers.get('host') || '';
  const id = sessionId(req);
  let s = sessions.get(id);
  if (!s || s.host !== host) {
    if (sessions.size >= 128) throw new DriveError('网盘会话数已达上限，请稍后再试。');
    const records = new Map<Drive, DriveSnapshot>();
    if (!s && id) {
      for (const d of driveIds) {
        const jar = recall({id, host}, d);
        if (jar) records.set(d, jar);
      }
    }
    // Never adopt an unknown cookie as a new login ID.
    s = {
      id: records.size ? id : randomUUID(), host,
      expires: Date.now() + lifetime, accounts: new Map(), pending: new Map(),
    };
    sessions.set(s.id, s);
    savedLogin.set(s, records);
    loading.set(s, new Map());
    scheduleEviction(s);
  }
  s.expires = Date.now() + lifetime;
  return s;
}

export function driveCookie(req:Request, s: Session) {
  const keep = savedLogin.get(s)?.size || [...s.accounts.values()].some(state => activeLogin.get(state)?.persist);
  return cookieName(req) + '=' + s.id + '; Path=/api; HttpOnly; SameSite=Strict' +
    (keep ? '; Max-Age=' + rememberSeconds : '') + (isLocal(req) ? '' : '; Secure');
}

function dropStored(s: Session, d: Drive) {
  if (d === 'uc') s.connecting = undefined;
  savedLogin.get(s)?.delete(d);
  loading.get(s)?.delete(d);
  disconnect(s, d);
  forget(s, d);
}

function persist(s: Session, d: Drive, state: AccountState) {
  const jar = state.account.http.jar.serializeSync();
  if (!jar) throw new DriveError('当前登录信息无法保存，请重新登录。');
  saveLogin(s, d, jar);
}

async function refreshOne(s: Session, d: Drive) {
  const current = s.accounts.get(d);
  const info = current && activeLogin.get(current);
  const remembered = savedLogin.get(s)?.get(d);
  if (current && (!info || Date.now() - info.verified < 30 * 60000)) return;
  if (!current && !remembered) return;
  const pending = loading.get(s);
  if (pending?.has(d)) return pending.get(d);
  const valid = () => sessions.get(s.id) === s && s.accounts.get(d) === current &&
    savedLogin.get(s)?.get(d) === remembered && !s.pending.has(d);
  const run = async () => {
    if (!valid()) return;
    try {
      const http = current?.account.http ?? new DriveHttp(d, CookieJar.deserializeSync(remembered!));
      const token = await verifyAccount(http);
      if (!valid()) return;
      const state: AccountState = current ?? {
        account: {http, token}, directories: new Map(), choices: new Map(), saved: new Map(), tail: Promise.resolve(),
      };
      state.account.token = token;
      const shouldSave = info?.persist ?? true;
      if (shouldSave) persist(s, d, state);
      activeLogin.set(state, {persist: shouldSave, verified: Date.now()});
      savedLogin.get(s)?.delete(d);
      s.accounts.set(d, state);
    } catch (err) {
      if (!valid()) return;
      if (err instanceof DriveSignedOut) {
        dropStored(s, d);
        return;
      }
      // Timeouts and provider maintenance must not erase the encrypted login.
      throw err;
    }
  };
  const job = run();
  pending?.set(d, job);
  try { await job; } finally { if (pending?.get(d) === job) pending.delete(d); }
}

export async function driveAction(s: Session, drive: Drive, body: Data, local: boolean): Promise<DriveReply> {
  const action = str(body.action);
  if (action === 'logout') {
    dropStored(s, drive);
    return {connected: Array.from(s.accounts.keys())};
  }
  if (action === 'status') {
    const results = await Promise.allSettled(driveIds.map((d) => refreshOne(s, d)));
    if (results.some(r => r.status === 'rejected')) {
      return { connected: Array.from(s.accounts.keys()), warning: '部分网盘暂时无法验证。已保留登录信息，请稍后重新打开网盘面板。' };
    }
  } else if (!['qr','uc','poll','cancel'].includes(action)) {
    await refreshOne(s, drive);
  }
  const before = s.accounts.get(drive);
  let result: DriveReply;
  try {
    result = await runDriveAction(s, drive, body, local);
  } catch (e) {
    if (e instanceof DriveSignedOut && before && s.accounts.get(drive) === before) dropStored(s,drive);
    throw e;
  }
  if (sessions.get(s.id) !== s) throw new DriveError('此设备已退出，请重新打开网盘设置。');
  const after = s.accounts.get(drive);
  if (after && after !== before && (action === 'poll' || action === 'uc')) {
    const save = body.remember === '1' || body.remember === true;
    savedLogin.get(s)?.delete(drive);
    loading.get(s)?.delete(drive);
    try {
      if (save) persist(s,drive,after);
      else forget(s,drive);
    } catch (e) {
      dropStored(s, drive);
      throw e;
    }
    activeLogin.set(after, {persist: save, verified: Date.now()});
  }
  return result;
}

function connect(s: Session, account: Account) {
  const d = account.http.drive;
  disconnect(s, d);
  s.accounts.set(d, {
    account,
    directories: new Map(),
    choices: new Map(),
    saved: new Map(),
    tail: Promise.resolve(),
  });
}
function remember<T>(map: Map<string, T>, id: string, value: T, max = 1200) {
  if (map.size >= max && !map.has(id)) map.delete(map.keys().next().value!);
  map.set(id, value);
  return id;
}
export function grantFor(req: Request, id: string) {
  const grant = grants.get(id);
  if (!grant || grant.expires <= Date.now() || grant.host !== req.headers.get('host')) return;
  const owner = sessions.get(grant.owner);
  if (
    !owner ||
    owner.expires <= Date.now() ||
    owner.accounts.get(grant.account.http.drive)?.account !== grant.account
  )
    return;
  // mpv 只收到一个随机的、仅指向已选视频的播放地址，不接收用户登录 Cookie。
  if (!(process.env.LIBRETV_DESKTOP_INSTANCE && isLocal(req)) && sessionId(req) !== owner.id) return;
  return grant;
}
function grantStream(s: Session, account: Account, saved: Saved, media: Media) {
  const id = randomUUID();
  const grant: StreamGrant = {
    account,
    owner: s.id,
    host: s.host,
    saved,
    expires: Math.min(s.expires, Date.now() + 4 * 3600 * 1000),
    media: new Map([['main', media]]),
    paths: new Map(),
  };
  remember(grants, id, grant, 256);
  return `/api/drive/stream/${id}/main.${media.hls ? 'm3u8' : 'mp4'}`;
}
async function browse(state: AccountState, body: Data): Promise<Listing> {
  const { account, directories, choices } = state;
  let directory = str(body.directory);
  if (!directory) {
    const share = parseShare(str(body.url));
    if (!share || share.provider !== account.http.drive) throw new DriveError('不支持该平台或分享地址格式。');
    const info = await accessShare(account, share.id, str(body.pwd).trim() || share.pwd);
    directory = remember(directories, randomUUID(), { share: info, path: '' });
  }
  const dir = directories.get(directory);
  if (!dir) throw new DriveError('分享目录已失效，请重新打开链接。');
  const page = Number(body.page ?? 1);
  if (!Number.isInteger(page) || page < 1 || page > 1000) throw new DriveError('无效页码。');
  const { files, more } = await listShare(account, dir.share, dir.path, page);
  const entries = files.map((item) => {
    const id = item.folder
      ? remember(directories, randomUUID(), { share: dir.share, path: item.directory! })
      : remember(choices, itemKey(account, dir.share, item), { share: dir.share, item });
    return { id, name: item.name, size: item.size, folder: item.folder };
  });
  return { directory, page, entries, more };
}

async function runDriveAction(s: Session, drive: Drive, body: Data, local: boolean): Promise<DriveReply> {
  const respond = (extra: Partial<DriveReply> = {}): DriveReply => ({
    connected: [...s.accounts.keys()],
    ...extra,
  });
  const { action } = body;
  if (action === 'status') return respond();
  if (action === 'cancel') {
    if (s.pending.get(drive)?.id === body.challenge) s.pending.delete(drive);
    return respond();
  }
  if (action === 'qr') {
    const { attempt, qr } = await createChallenge(drive);
    s.pending.set(drive, attempt);
    return respond({ qr, challenge: attempt.id });
  }
  if (action === 'poll') {
    const attempt = s.pending.get(drive);
    if (!attempt || attempt.id !== body.challenge) throw new DriveError('请重新获取二维码。');
    if (attempt.polling) return respond();
    attempt.polling = true;
    try {
      const result = await checkChallenge(attempt);
      if (s.pending.get(drive) !== attempt) throw new DriveError('本次登录已取消。');
      if (result.account) connect(s, result.account);
      return respond({ scanned: result.scanned });
    } finally {
      attempt.polling = false;
    }
  }
  if (action === 'uc' && local && drive === 'uc') {
    const ticket = {id: randomUUID()};
    s.connecting = ticket;
    const account = await connectUc(str(body.session));
    if (s.connecting !== ticket || sessions.get(s.id) !== s) throw new DriveError('本次登录已取消。');
    s.connecting = undefined;
    connect(s, account);
    return respond();
  }
  const state = s.accounts.get(drive);
  if (!state) throw new DriveError('请先在「设置 → 源管理 → 网盘」登录对应平台。');
  const active = () => {
    if (s.accounts.get(drive) !== state || s.expires <= Date.now()) throw new DriveError('网盘会话已结束。');
  };
  // 按账号串行处理，避免并发点击重复转存或混用不同分享的提取授权。
  const work = state.tail.then(async () => {
    active();
    if (action === 'list') return respond({ listing: await browse(state, body) });
    const id = str(body.id);
    const { account, saved } = state;
    if (action === 'save') {
      const choice = state.choices.get(id);
      if (!choice) throw new DriveError('视频选择已过期，请重新打开分享。');
      if (!saved.has(id)) {
        const video = await saveVideo(account, choice.share, choice.item);
        active();
        remember(saved, id, video);
      }
      return respond({ saved: { id, name: saved.get(id)!.name } });
    }
    if (action === 'stream') {
      const video = saved.get(id);
      if (!video) throw new DriveError('本次播放会话已结束，请重新打开分享并选择视频。');
      const media = await resolveMedia(account, video);
      active();
      return respond({ stream: grantStream(s, account, video, media) });
    }
    throw new DriveError('不支持的网盘操作。');
  });
  state.tail = work.then(
    () => {},
    () => {},
  );
  return work;
}
