import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { CookieJar } from 'tough-cookie';
import type { Drive } from '../drives';
import { DriveError } from './http';

export const rememberSeconds = 365 * 24 * 3600;
export type DriveSnapshot = NonNullable<ReturnType<CookieJar['serializeSync']>>;
export type Identity = { id: string; host: string };
const identifier = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const root = () => join(process.env.LTV_DATA || process.env.LIBRETV_DRIVE_DATA || join(homedir(), '.libretv'), 'DriveSessions-v1');
const label = 'libretv/drive/v1';
let nextSweep = 0;

function coordinates(who: Identity, drive: Drive) {
  const context = Buffer.from(JSON.stringify([label, who.host, drive]));
  const digest = createHash('sha256').update(context).update(who.id).digest('hex');
  return { context, file: join(root(), digest + '.bin') };
}

// The random device secret only lives in an HttpOnly cookie. No key or raw session
// identifier is written beside the ciphertext. A backup of the directory alone
// cannot restore an account. The authenticated context binds both host and drive.
function derive(id: string, salt: Buffer, context: Buffer) {
  return Buffer.from(hkdfSync('sha256', id, salt, context, 32));
}
function remove(file: string) {
  try { unlinkSync(file); }
  catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw new DriveError('无法清除本机保存的登录信息，请检查目录权限。');
  }
}
export function forget(who: Identity, drive: Drive) {
  if (identifier.test(who.id) && existsSync(root())) remove(coordinates(who, drive).file);
}
function sweep(dir: string) {
  if (Date.now() < nextSweep) return;
  nextSweep = Date.now() + 86400000;
  try {
    for (const filename of readdirSync(dir)) {
      if (!/^[a-f0-9]{64}\.bin$/.test(filename)) continue;
      const full = join(dir, filename);
      if (statSync(full).mtimeMs < Date.now() - rememberSeconds * 1000) remove(full);
    }
  } catch { /* Read still checks the authenticated expiry. */ }
}

export function recall(who: Identity, drive: Drive): DriveSnapshot | undefined {
  if (!identifier.test(who.id)) return;
  const {context, file} = coordinates(who, drive);
  if (!existsSync(file)) return;
  try {
    if (statSync(file).size > 512 * 1024) return;
    const blob = readFileSync(file);
    if (blob.length < 45) return;
    const dec = createDecipheriv('aes-256-gcm', derive(who.id, blob.subarray(0,16), context), blob.subarray(16,28));
    dec.setAAD(context);
    dec.setAuthTag(blob.subarray(28,44));
    const saved = JSON.parse(Buffer.concat([dec.update(blob.subarray(44)), dec.final()]).toString('utf8'));
    if (!Number.isFinite(saved.until) || Date.now() >= saved.until) { remove(file); return; }
    if (Array.isArray(saved.jar?.cookies)) return saved.jar as DriveSnapshot;
  } catch { /* Fail closed. Never log session bytes or paths. */ }
}

export function remember(who: Identity, drive: Drive, jar: DriveSnapshot) {
  if (!identifier.test(who.id)) throw new DriveError('本机登录标识无效，请重新打开网盘设置。');
  const {context, file} = coordinates(who, drive);
  const temp = file + '.' + randomBytes(12).toString('hex') + '.tmp';
  try {
    const dir = root();
    mkdirSync(dir, {recursive: true, mode: 0o700});
    if (process.platform !== 'win32') chmodSync(dir, 0o700);
    sweep(dir);
    const salt = randomBytes(16);
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', derive(who.id,salt,context), iv);
    cipher.setAAD(context);
    // Never persist share passwords, temporary file permissions, QR challenges or playback URLs.
    const minimal = {...jar, cookies: jar.cookies.filter((c) => c.key !== 'BDCLND')};
    const text = JSON.stringify({until: Date.now() + rememberSeconds * 1000, jar: minimal});
    const data = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
    if (data.length + 44 > 512 * 1024) throw new Error('size');
    writeFileSync(temp, Buffer.concat([salt, iv, cipher.getAuthTag(), data]), {flag:'wx', mode:0o600});
    renameSync(temp, file);
  } catch {
    try { remove(temp); } catch { /* best effort cleanup of encrypted temp */ }
    throw new DriveError('无法保存加密登录状态。请检查数据目录权限，或取消勾选「记住此设备」。');
  }
}
