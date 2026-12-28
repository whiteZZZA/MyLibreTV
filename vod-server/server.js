/**
 * Local VOD Server - turns a video folder into an Apple CMS V10 API.
 * LibreTV adds: http://localhost:9005/api.php/provide/vod
 *
 * Env: VOD_DIR (default E:\002_file\video), VOD_PORT (default 9005)
 * Zero dependencies. Rescans the folder on every request (add files = refresh).
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const VIDEO_DIR = process.env.VOD_DIR || 'E:\\002_file\\video';
const PORT = Number(process.env.VOD_PORT) || 9005;
const EXT_RE = /\.(mp4|m4v|mkv|webm|mov|avi|flv|ts)$/i;
const PAGE_SIZE = 36;

function idOf(rel) {
  return parseInt(crypto.createHash('md5').update(rel.toLowerCase()).digest('hex').slice(0, 8), 16).toString(36);
}

function walk(dir, base, out) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    if (e.name.startsWith('.')) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full, base, out);
    else if (EXT_RE.test(e.name)) {
      const rel = path.relative(base, full);
      let size = 0;
      try { size = fs.statSync(full).size; } catch {}
      out.push({ rel, full, size });
    }
  }
}

let scanCache = null; // { at, list }
function scan() {
  // 5 秒扫描缓存：避免每次搜索/详情/播放都全量遍历磁盘（大库/机械盘时明显卡）
  const now = Date.now();
  if (scanCache && now - scanCache.at < 5000) return scanCache.list;
  const files = [];
  walk(VIDEO_DIR, VIDEO_DIR, files);
  files.sort((a, b) => a.rel.localeCompare(b.rel, 'zh'));
  const list = files.map(f => {
    const name = f.rel.replace(EXT_RE, '').replace(/\\/g, ' / ');
    const cat = f.rel.includes('\\') || f.rel.includes('/') ? f.rel.split(/[\\/]/)[0] : '本地视频';
    return {
      vod_id: idOf(f.rel),
      vod_name: name,
      type_id: 1,
      type_name: cat,
      vod_en: cat,
      vod_remarks: f.size > 0 ? `本地 · ${(f.size / 1073741824).toFixed(2)}GB` : '本地',
      vod_time: '',
      vod_area: '', vod_year: '', vod_actor: '', vod_director: '',
      vod_content: `本地视频：${f.rel}`,
      _full: f.full, _rel: f.rel, _size: f.size,
    };
  });
  scanCache = { at: now, list };
  return list;
}

function json(res, obj) {
  res.writeHead(200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
  });
  res.end(JSON.stringify(obj));
}

function publicItem(v, host) {
  const url = `http://${host}/v/${encodeURIComponent(v.vod_id)}/${encodeURIComponent(path.basename(v._rel))}`;
  const item = {
    vod_id: v.vod_id, vod_name: v.vod_name, type_id: 1, type_name: v.type_name,
    vod_en: v.vod_en, vod_remarks: v.vod_remarks, vod_time: v.vod_time,
    vod_area: v.vod_area, vod_year: v.vod_year,
    vod_actor: v.vod_actor, vod_director: v.vod_director, vod_content: v.vod_content,
    vod_pic: '',
    vod_play_from: '本地视频',
    // Apple CMS 格式：每集必须为 "标题$URL"，多集用 # 分隔
    vod_play_url: `${v.vod_name}$${url}`,
  };
  return item;
}

const MIME = {
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.webm': 'video/webm',
  '.mov': 'video/quicktime', '.mkv': 'video/x-matroska', '.avi': 'video/x-msvideo',
  '.flv': 'video/x-flv', '.ts': 'video/mp2t',
};

function streamFile(req, res, filePath) {
  let stat;
  try { stat = fs.statSync(filePath); } catch {
    res.writeHead(404); return res.end('not found');
  }
  const mime = MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
  const range = req.headers.range;
  const common = {
    'Accept-Ranges': 'bytes',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'public, max-age=3600',
  };
  // 1MB 高水位缓冲：减少磁盘小 IO，播放更顺滑
  const streamOpts = { highWaterMark: 1024 * 1024 };
  if (req.method === 'HEAD') {
    res.writeHead(200, { 'Content-Type': mime, 'Content-Length': stat.size, ...common });
    return res.end();
  }
  res.socket?.setNoDelay(true);
  if (range) {
    const m = /bytes=(\d*)-(\d*)/.exec(range);
    let start = m && m[1] ? parseInt(m[1]) : 0;
    let end = m && m[2] ? parseInt(m[2]) : stat.size - 1;
    if (end >= stat.size) end = stat.size - 1;
    res.writeHead(206, {
      'Content-Type': mime,
      'Content-Range': `bytes ${start}-${end}/${stat.size}`,
      'Content-Length': end - start + 1,
      ...common,
    });
    fs.createReadStream(filePath, { start, end, ...streamOpts }).pipe(res);
  } else {
    res.writeHead(200, { 'Content-Type': mime, 'Content-Length': stat.size, ...common });
    fs.createReadStream(filePath, streamOpts).pipe(res);
  }
}

const server = http.createServer((req, res) => {
  console.log(new Date().toISOString(), req.method, req.url, 'from', req.headers['user-agent'] || '-');
  const u = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const host = req.headers.host || `localhost:${PORT}`;

  // ---- video streaming ----
  if (u.pathname.startsWith('/v/')) {
    const id = decodeURIComponent(u.pathname.split('/')[2] || '');
    const list = scan();
    const v = list.find(x => x.vod_id === id);
    if (!v) { res.writeHead(404); return res.end('not found'); }
    return streamFile(req, res, v._full);
  }

  if (!u.pathname.startsWith('/api.php/provide/vod')) {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end(`Local VOD Server OK\nVideo dir: ${VIDEO_DIR}\nAPI: http://${host}/api.php/provide/vod?ac=videolist`);
  }

  const q = u.searchParams;
  const ac = (q.get('ac') || 'videolist').toLowerCase();
  const wd = (q.get('wd') || '').trim().toLowerCase();
  const pg = Math.max(1, parseInt(q.get('pg') || '1') || 1);
  const idsRaw = (q.get('ids') || '').trim();

  let list = scan();
  if (idsRaw) {
    const ids = new Set(idsRaw.split(',').map(s => s.trim()));
    list = list.filter(v => ids.has(v.vod_id));
    return json(res, { code: 1, msg: 'data list', page: 1, pagecount: 1, limit: list.length, total: list.length, list: list.map(v => publicItem(v, host)) });
  }
  if (wd) list = list.filter(v => v.vod_name.toLowerCase().includes(wd) || v._rel.toLowerCase().includes(wd));

  const total = list.length;
  const pagecount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const page = Math.min(pg, pagecount);
  const slice = list.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  if (ac === 'list') {
    // lightweight list: no play urls
    return json(res, {
      code: 1, msg: 'data list', page, pagecount, limit: PAGE_SIZE, total,
      list: slice.map(v => ({ vod_id: v.vod_id, vod_name: v.vod_name, type_id: 1, type_name: v.type_name, vod_remarks: v.vod_remarks, vod_time: '', vod_en: '', vod_added: '' })),
    });
  }
  return json(res, {
    code: 1, msg: 'data list', page, pagecount, limit: PAGE_SIZE, total,
    list: slice.map(v => publicItem(v, host)),
  });
});

server.listen(PORT, () => {
  console.log(`Local VOD Server`);
  console.log(`  Video dir : ${VIDEO_DIR}`);
  console.log(`  API       : http://localhost:${PORT}/api.php/provide/vod`);
  console.log(`  LAN       : use your machine IP instead of localhost for other devices`);
});
