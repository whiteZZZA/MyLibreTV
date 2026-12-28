import { createHash } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { DriveError, DriveSignedOut, DriveHttp, homes, record, rows, str, urlWith, type Data } from './http';

export interface Account {
  http: DriveHttp;
  token: string;
}
export interface Share {
  id: string;
  key: string;
  owner?: string;
  shareId?: string;
}
export interface Item {
  name: string;
  fid: string;
  size: number;
  token: string;
  directory?: string;
  folder: boolean;
}
export interface Saved {
  ref: string;
  name: string;
}
export interface Media {
  url: string;
  hls: boolean;
  /** 部分 CDN dlink 只接受特定 UA，播放代理必须原样转发。 */
  ua?: string;
}
const pageSize = 80;
const bdParams = { channel: 'chunlei', web: 1, app_id: 250528, clienttype: 0 };
const isVideo = /\.(?:mp4|m4v|mov|mkv|avi|webm|ts|m2ts|wmv|flv|mpg|mpeg|rmvb)$/i;

function requireOk(result: Data, context: string) {
  const code = Number(result.errno ?? result.code ?? 0);
  const status = Number(result.status ?? 200);
  if (code === 0 && [0, 200].includes(status)) return;
  if ([-6, -100, 401].includes(code) || status === 401)
    throw new DriveSignedOut('网盘授权已失效，请重新登录。');
  throw new DriveError(`${context}（平台返回 ${code || status}）。`);
}

function cloudApi(account: Account, path: string, params: Record<string, string | number> = {}, body?: Data) {
  const uc = account.http.drive === 'uc';
  const origin = uc ? 'https://pc-api.uc.cn' : 'https://drive-pc.quark.cn';
  return account.http.json(
    urlWith(origin + '/1/clouddrive/' + path, {
      pr: uc ? 'UCBrowser' : 'ucpro',
      fr: 'pc',
      uc_param_str: '',
      ...params,
    }),
    body,
  );
}

function baidu(
  account: Account,
  path: string,
  params: Record<string, string | number> = {},
  form?: Record<string, string>,
  referer?: string,
) {
  return account.http.json(
    urlWith(homes.baidu + path, { ...bdParams, bdstoken: account.token, ...params }),
    form ? new URLSearchParams(form) : undefined,
    12000,
    referer,
  );
}

export async function accessShare(account: Account, id: string, pwd: string): Promise<Share> {
  if (pwd.length > 32 || /[\s\0]/.test(pwd)) throw new DriveError('提取码格式不正确。');
  if (account.http.drive === 'baidu') {
    if (!pwd) return { id, key: '' };
    const data = await baidu(
      account,
      '/share/verify',
      { surl: id, t: Date.now() },
      { pwd, vcode: '', vcode_str: '' },
      homes.baidu + '/share/init?surl=' + id,
    );
    requireOk(data, '请检查提取码或使用网盘官方页面完成验证');
    const key = str(data.randsk);
    if (!key) throw new DriveError('未取得分享访问权限。');
    return { id, key: key.includes('%') ? decodeURIComponent(key) : key };
  }
  const res = await cloudApi(account, 'share/sharepage/token', {}, { pwd_id: id, passcode: pwd });
  requireOk(res, '请检查提取码与分享有效期');
  const key = str(record(res.data).stoken);
  if (!key) throw new DriveError('无法访问分享，请检查提取码。');
  return { id, key };
}

function applyShareKey({ http }: Account, share: Share) {
  if (http.drive !== 'baidu') return;
  // 不复用上一个分享的提取授权。
  http.jar.setCookieSync(
    'BDCLND=' +
      encodeURIComponent(share.key) +
      '; Path=/; Domain=pan.baidu.com; Secure' +
      (share.key ? '' : '; Max-Age=0'),
    homes.baidu,
    { ignoreError: true },
  );
}

export async function listShare(account: Account, share: Share, directory: string, page: number) {
  const bd = account.http.drive === 'baidu';
  let list: Data[];
  if (bd) {
    applyShareKey(account, share);
    const res = await baidu(
      account,
      '/share/list',
      {
        shorturl: share.id,
        root: directory ? 0 : 1,
        ...(directory ? { dir: directory } : {}),
        ...(share.owner && share.shareId ? { uk: share.owner, shareid: share.shareId } : {}),
        ...(share.key ? { sekey: share.key } : {}),
        page,
        num: pageSize,
        order: 'name',
        desc: 0,
      },
      undefined,
      homes.baidu + '/s/1' + share.id,
    );
    requireOk(res, '无法读取百度分享，请检查提取码及有效期');
    const payload = Array.isArray(res.list) ? res : record(res.data);
    share.owner = str(payload.share_uk || payload.uk) || share.owner;
    share.shareId = str(payload.share_id || payload.shareid) || share.shareId;
    list = rows(payload.list);
  } else {
    const res = await cloudApi(account, 'share/sharepage/detail', {
      pwd_id: share.id,
      stoken: share.key,
      pdir_fid: directory || '0',
      force: 0,
      _page: page,
      _size: pageSize,
      _fetch_banner: 0,
      _fetch_share: 0,
      _fetch_total: 1,
      _sort: 'file_type:asc,file_name:asc',
    });
    requireOk(res, '无法打开分享，请检查提取码及有效期');
    list = rows(record(res.data).list);
  }
  const files: Item[] = [];
  for (const file of list) {
    const folder = bd ? Number(file.isdir) === 1 : file.dir === true || Number(file.file_type) === 0;
    const name = str(bd ? file.server_filename || file.filename : file.file_name);
    const fid = str(bd ? file.fs_id : file.fid);
    if (!fid || !name || /[\/\\\0\r\n]/.test(name) || (!folder && !isVideo.test(name))) continue;
    const dir = bd ? str(file.path) : fid;
    if (folder && !dir) continue;
    files.push({
      fid,
      name,
      folder,
      token: str(file.share_fid_token),
      size: Number(file.size) || 0,
      directory: folder ? dir : undefined,
    });
  }
  files.sort(
    (a, b) => Number(b.folder) - Number(a.folder) || a.name.localeCompare(b.name, 'zh-CN', { numeric: true }),
  );
  return { files, more: list.length === pageSize };
}

export function itemKey(account: Account, share: Share, item: Item) {
  return createHash('sha256')
    .update(JSON.stringify([account.http.drive, share.id, item.fid, item.name, item.size]))
    .digest('hex')
    .slice(0, 24);
}

async function findCloudFile(account: Account, parent: string, name: string, folder: boolean, size = 0) {
  for (let page = 1; page <= 25; page++) {
    const data = await cloudApi(account, 'file/sort', {
      pdir_fid: parent,
      _page: page,
      _size: 100,
      _sort: 'file_type:asc,updated_at:desc',
    });
    requireOk(data, '读取转存目录失败');
    const list = rows(record(data.data).list);
    const existing = list.find((file) => file.file_name === name);
    if (existing) {
      if (
        (existing.dir === true || Number(existing.file_type) === 0) !== folder ||
        (size && Number(existing.size) !== size)
      )
        throw new DriveError('转存目录已有同名但不匹配的项目，已停止，未覆盖。');
      const id = str(existing.fid);
      if (!id) throw new DriveError('网盘没有返回文件编号。');
      return id;
    }
    if (list.length < 100) return '';
  }
  throw new DriveError('目录项目过多，请先在网盘中整理目录。');
}
async function ensureFolder(account: Account, parent: string, name: string) {
  const exists = await findCloudFile(account, parent, name, true);
  if (exists) return exists;
  const res = await cloudApi(
    account,
    'file',
    {},
    { pdir_fid: parent, file_name: name, dir_path: '', dir_init_lock: false },
  );
  const fid = str(record(res.data).fid);
  if (fid) return fid;
  throw new DriveError('创建转存目录失败，请确认网盘权限后重试。');
}
async function saveCloud(account: Account, share: Share, item: Item, key: string) {
  const root = await ensureFolder(account, '0', 'LibreTV');
  const folder = await ensureFolder(account, root, key);
  const existing = await findCloudFile(account, folder, item.name, false, item.size);
  if (existing) return existing;
  if (!item.token) throw new DriveError('分享未授权转存此文件。');
  const res = await cloudApi(
    account,
    'share/sharepage/save',
    {},
    {
      fid_list: [item.fid],
      fid_token_list: [item.token],
      to_pdir_fid: folder,
      pwd_id: share.id,
      stoken: share.key,
      pdir_fid: '0',
      scene: 'link',
    },
  );
  requireOk(res, '转存失败，请检查分享权限和剩余空间');
  const task = str(record(res.data).task_id);
  if (task) {
    for (let count = 0; count < 20; count++) {
      if (count) await wait(600);
      const check = await cloudApi(account, 'task', { task_id: task, retry_index: count });
      requireOk(check, '转存任务查询失败');
      const result = record(check.data);
      if (Number(result.status) === 3) throw new DriveError('网盘转存任务失败。');
      if (Number(result.status) !== 2) continue;
      const ids = record(result.save_as).save_as_top_fids;
      if (Array.isArray(ids) && str(ids[0])) return str(ids[0]);
      break;
    }
  }
  const fid = await findCloudFile(account, folder, item.name, false, item.size);
  if (!fid) throw new DriveError('暂未确认转存完成，请稍后重试。');
  return fid;
}
async function saveBaidu(account: Account, share: Share, item: Item, key: string) {
  if (!share.owner || !share.shareId || !/^\d+$/.test(item.fid))
    throw new DriveError('百度分享缺少转存所需的文件信息。');
  const dir = '/LibreTV/' + key;
  for (const path of ['/LibreTV', dir]) {
    const data = await baidu(account, '/api/create', { a: 'commit' }, { path, isdir: '1', block_list: '[]' });
    if (Number(data.errno) !== -8) requireOk(data, '创建百度网盘转存目录失败');
  }
  async function find() {
    const res = await baidu(account, '/api/list', { dir, num: 100, page: 1, order: 'name' });
    requireOk(res, '读取百度转存目录失败');
    const file = rows(res.list).find((f) => f.server_filename === item.name);
    if (!file) return '';
    if (Number(file.isdir) === 1 || (item.size && Number(file.size) !== item.size))
      throw new DriveError('已有同名项目，已停止，未覆盖。');
    return dir + '/' + item.name;
  }
  const saved = await find();
  if (saved) return saved;
  applyShareKey(account, share);
  const result = await baidu(
    account,
    '/share/transfer',
    {
      shareid: share.shareId,
      from: share.owner,
      ondup: 'newcopy',
      async: 1,
      ...(share.key ? { sekey: share.key } : {}),
    },
    { fsidlist: '[' + item.fid + ']', path: dir },
    homes.baidu + '/s/1' + share.id,
  );
  requireOk(result, '百度转存失败，请检查分享权限和剩余空间');
  for (let n = 0; n < 12; n++) {
    await wait(800);
    const path = await find();
    if (path) return path;
  }
  throw new DriveError('百度转存还未完成，请稍后重试。');
}

export async function saveVideo(account: Account, share: Share, item: Item): Promise<Saved> {
  if (item.folder || !isVideo.test(item.name)) throw new DriveError('只能转存选中的视频。');
  const key = itemKey(account, share, item);
  const ref =
    account.http.drive === 'baidu'
      ? await saveBaidu(account, share, item, key)
      : await saveCloud(account, share, item, key);
  return { ref, name: item.name };
}

export async function resolveMedia(account: Account, file: Saved): Promise<Media> {
  if (account.http.drive === 'baidu') {
    // 网页接口的 dlink 是原始文件流，不依赖在线转码权限；MKV 等容器由 mpv 自己解封。
    // streaming HLS 接口仅作回退，因为它在无会员或转码未完成时经常返回 errno 133。
    try {
      const meta = await baidu(
        account,
        '/api/filemetas',
        { target: JSON.stringify([file.ref]), dlink: 1, web: 5, origin: 'dlna' },
        undefined,
        homes.baidu + '/disk/main',
      );
      requireOk(meta, '读取百度文件信息失败');
      const info = rows(meta.info)[0];
      const link = str(info?.dlink);
      if (link.startsWith('https://')) return { url: link, hls: false, ua: 'pan.baidu.com' };
    } catch (error) {
      if (!(error instanceof DriveError)) throw error;
    }
    return {
      url: urlWith(homes.baidu + '/api/streaming', { ...bdParams, path: file.ref, type: 'M3U8_AUTO_720' }),
      hls: true,
    };
  }
  // 优先原文件，网盘未提供时选用账号可用的在线预览。
  try {
    const direct = await cloudApi(
      account,
      'file/download',
      account.http.drive === 'uc' ? { entry: 'ft' } : {},
      { fids: [file.ref] },
    );
    const link = str(rows(direct.data)[0]?.download_url);
    if (link.startsWith('https://')) return { url: link, hls: false };
  } catch (error) {
    if (!(error instanceof DriveError)) throw error;
  }
  const play = await cloudApi(
    account,
    'file/v2/play',
    {},
    { fid: file.ref, resolutions: 'normal,low,high,super', supports: 'm3u8,mp4' },
  );
  const variants = rows(record(play.data).video_list);
  for (const tag of ['super', 'high', 'normal', 'low']) {
    const entry = variants.find((v) => v.resolution === tag);
    const url = str(record(entry?.video_info).url);
    if (url.startsWith('https://')) return { url, hls: !/\.mp4(?:[?#]|$)/i.test(url) };
  }
  throw new DriveError('已转存，但网盘没有返回可播放地址。请检查在线播放权限或稍后重试。');
}
