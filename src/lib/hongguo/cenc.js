// CENC-AES-CTR MP4 解密与容器重写（仅保留播放所需部分）。
// Vendored from zfdang/hongguo-open-player src/server/native/hongguo.js (AGPL-3.0), with logger removed.
/**
 * FFmpeg 兼容 Base64 解码
 */
import crypto from 'node:crypto';

function avBase64Decode(s) {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const table = {};
  for (let i = 0; i < chars.length; i++) table[chars.charCodeAt(i)] = i;
  const dst = [];
  let i = 0;
  while (i + 4 <= s.length) {
    const vals = [];
    let ok = true;
    for (let j = 0; j < 4; j++) {
      const c = s.charCodeAt(i + j);
      if (c in table) {
        vals.push(table[c]);
      } else {
        ok = false;
        break;
      }
    }
    if (!ok) {
      let v = 0;
      for (let j2 = 0; j2 < vals.length; j2++) {
        v = (v << 6) | vals[j2];
      }
      if (vals.length === 3) {
        dst.push((v >> 10) & 0xff);
        dst.push((v >> 2) & 0xff);
      } else if (vals.length === 2) {
        dst.push((v >> 4) & 0xff);
      }
      break;
    }
    const v = (vals[0] << 18) | (vals[1] << 12) | (vals[2] << 6) | vals[3];
    dst.push((v >> 16) & 0xff);
    dst.push((v >> 8) & 0xff);
    dst.push(v & 0xff);
    i += 4;
  }
  return Buffer.from(dst);
}

/**
 * spade_a -> 16 字节 AES Key
 */
function deriveKey(spadeA) {
  if (!spadeA) return null;
  const buf = avBase64Decode(spadeA);
  const L = buf.length;
  if (L < 3) return null;

  const key0 = buf[0] ^ buf[1] ^ buf[2];
  const x27 = key0 - 0x30;
  const w22 = L - key0 + 0x2f;
  if (x27 < 2 || w22 < 2 || w22 > L - 1) return null;

  const x21 = Buffer.from(buf.subarray(1, 1 + w22));
  let w11 = 0x55, w12 = 0xfa, w10 = 0xeb;
  for (let i = 0; i < x21.length; i++) {
    const w13 = x21[i];
    const pc = i.toString(2).split('1').length - 1;
    const w14 = (i & 1) === 0 ? w12 : w11;
    if ((i & 1) === 1) {
      w11 = w13;
    } else {
      w12 = w13;
    }
    const w13_xor = w14 ^ x21[i];
    const w14_sub = w10 - pc;
    x21[i] = (w14_sub + w13_xor) & 0xff;
  }

  const c0 = x21[0];
  let hval = 0;
  if (0x30 <= c0 && c0 <= 0x39) {
    hval = c0 - 0x30;
  } else if (0x61 <= c0 && c0 <= 0x7a) {
    hval = c0 - 0x57;
  } else {
    return null;
  }

  const w9 = w22 - hval;
  if (w9 < 2) return null;

  const strA = x21.subarray(1, 1 + w9 - 1).toString('ascii');
  if (strA.length !== 32) return null;

  try {
    return Buffer.from(strA, 'hex');
  } catch (e) {
    return null;
  }
}

/** CENC uses an eight-byte sample nonce followed by a zero counter. */
function decryptSample(key, nonce, cipher) {
  const iv = Buffer.alloc(16);
  nonce.copy(iv, 0);
  const decipher = crypto.createDecipheriv('aes-128-ctr', key, iv);
  return Buffer.concat([decipher.update(cipher), decipher.final()]);
}

/**
 * MP4 Box 结构解析
 */
function parseBoxes(data, start, end, depth = 0) {
  if (depth > 32) throw new Error('MP4 box nesting exceeds limit');
  const boxes = [];
  let off = start;
  while (off + 8 <= end) {
    let size = data.readUInt32BE(off);
    const typ = data.subarray(off + 4, off + 8).toString('latin1');
    let hdr = 8;
    if (size === 1) {
      if (off + 16 > end) throw new Error('Truncated MP4 box header');
      size = Number(data.readBigUInt64BE(off + 8));
      hdr = 16;
    } else if (size === 0) {
      size = end - off;
    }
    if (!Number.isSafeInteger(size) || size < hdr || off + size > end) throw new Error('Invalid MP4 box size');
    let children = null;
    if (['moov', 'trak', 'mdia', 'minf', 'stbl', 'edts', 'dinf', 'udta'].includes(typ)) {
      children = parseBoxes(data, off + hdr, off + size, depth + 1);
    }
    boxes.push({ typ, off, size, hdr, children });
    off += size;
  }
  if (off !== end) throw new Error('Truncated MP4 box');
  return boxes;
}

/**
 * 重建 moov box
 */
function rebuildMoov(data, moovOff, moovSize, top, order = top, relocate) {
  const moovBox = top.find(b => b.typ === 'moov');
  if (!moovBox) throw new Error('no moov box');

  function clone(box) {
    return {
      typ: box.typ,
      off: box.off,
      size: box.size,
      hdr: box.hdr,
      children: box.children ? box.children.map(clone) : null
    };
  }

  function prune(box) {
    if (!box.children) return box;
    const keep = [];
    for (const c of box.children) {
      if (['senc', 'saio', 'saiz', 'sgpd', 'sbgp'].includes(c.typ)) continue;
      keep.push(prune(c));
    }
    box.children = keep;
    return box;
  }

  const tree = prune(clone(moovBox));

  function* walkChildren(box) {
    for (const c of (box.children || [])) {
      yield c;
      for (const x of walkChildren(c)) yield x;
    }
  }

  const patches = {};
  for (const b of walkChildren(tree)) {
    if (b.typ === 'stsd') {
      const content = b.off + 8;
      const count = data.readUInt32BE(content + 4);
      let p = content + 8;
      const entries = [];
      for (let i = 0; i < count; i++) {
        let esize = data.readUInt32BE(p);
        const etyp = data.subarray(p + 4, p + 8).toString('latin1');
        if (etyp === 'encv' || etyp === 'enca') {
          const hdrSize = etyp === 'encv' ? 78 : 28;
          const children = parseBoxes(data, p + 8 + hdrSize, p + esize);
          let newType;
          if (etyp === 'enca') {
            if (data.readUInt16BE(p + 16) !== 0) throw new Error('Unsupported audio sample entry version');
            const sinf = children.find(child => child.typ === 'sinf');
            const frma = sinf && parseBoxes(data, sinf.off + sinf.hdr, sinf.off + sinf.size).find(child => child.typ === 'frma');
            newType = frma && frma.size === frma.hdr + 4 ? data.toString('latin1', frma.off + frma.hdr, frma.off + frma.hdr + 4) : null;
            if (!['mp4a', 'ac-3', 'ec-3', 'Opus', 'fLaC'].includes(newType)) throw new Error('Unsupported protected audio codec');
          }
          if (etyp === 'encv') {
            const sinf = children.find(child => child.typ === 'sinf');
            const frma = sinf && parseBoxes(data, sinf.off + sinf.hdr, sinf.off + sinf.size).find(child => child.typ === 'frma');
            const original = frma && frma.size === frma.hdr + 4
              ? data.toString('latin1', frma.off + frma.hdr, frma.off + frma.hdr + 4) : null;
            const avc = children.some(child => child.typ === 'avcC');
            const hevc = children.some(child => child.typ === 'hvcC');
            newType = original || (avc && !hevc ? 'avc1' : hevc && !avc ? 'hvc1' : null);
            if (!['avc1', 'avc3', 'hvc1', 'hev1'].includes(newType)
              || (newType.startsWith('avc') ? !avc || hevc : !hevc || avc)) {
              throw new Error('无法确定加密视频的原始编码（codec），请更换片源重试。');
            }
          }
          const entry = Buffer.alloc(8 + hdrSize);
          entry.writeUInt32BE(0, 0);
          entry.write(newType, 4, 4, 'latin1');
          data.copy(entry, 8, p + 8, p + 8 + hdrSize);

          const entryExtra = Buffer.concat(children.filter(child => child.typ !== 'sinf')
            .map(child => data.subarray(child.off, child.off + child.size)));
          const fullEntry = Buffer.concat([entry, entryExtra]);
          fullEntry.writeUInt32BE(fullEntry.length, 0);
          entries.push(fullEntry);
        } else {
          entries.push(data.subarray(p, p + esize));
        }
        p += esize;
      }
      const stsdHdr = Buffer.alloc(16);
      data.copy(stsdHdr, 0, b.off, content + 8);
      stsdHdr.writeUInt32BE(entries.length, 12);
      const fullStsd = Buffer.concat([stsdHdr, ...entries]);
      fullStsd.writeUInt32BE(fullStsd.length, 0);
      patches[b.off] = fullStsd;
    }
  }

  function serialize(box) {
    if (!box.children) {
      return patches[box.off] || data.subarray(box.off, box.off + box.size);
    }
    const body = Buffer.concat(box.children.map(serialize));
    const hdrb = Buffer.alloc(box.hdr);
    data.copy(hdrb, 0, box.off, box.off + box.hdr);
    if (box.hdr === 8) {
      hdrb.writeUInt32BE(8 + body.length, 0);
    } else {
      hdrb.writeUInt32BE(1, 0);
      hdrb.writeBigUInt64BE(BigInt(16 + body.length), 8);
    }
    return Buffer.concat([hdrb, body]);
  }

  const first = serialize(tree);
  const destinations = new Map();
  let destination = 0;
  for (const box of order) {
    destinations.set(box.off, destination);
    destination += box.typ === 'moov' ? first.length : box.size;
  }
  for (const b of walkChildren(tree)) {
    if (b.typ === 'stco' || b.typ === 'co64') {
      const count = data.readUInt32BE(b.off + b.hdr + 4);
      const stride = b.typ === 'co64' ? 8 : 4;
      if (b.hdr + 8 + count * stride > b.size) throw new Error('Invalid MP4 chunk table');
      for (let i = 0; i < count; i++) {
        const position = b.off + b.hdr + 8 + i * stride;
        const old = stride === 8 ? Number(data.readBigUInt64BE(position)) : data.readUInt32BE(position);
        if (relocate) {
          const updated = relocate(old, first.length);
          if (stride === 8) data.writeBigUInt64BE(BigInt(updated), position);
          else data.writeUInt32BE(updated, position);
          continue;
        }
        const source = top.find(box => old >= box.off && old < box.off + box.size);
        if (!Number.isSafeInteger(old) || !source) throw new Error('Invalid MP4 chunk offset');
        const updated = old + destinations.get(source.off) - source.off;
        if (stride === 8) data.writeBigUInt64BE(BigInt(updated), position);
        else data.writeUInt32BE(updated, position);
      }
    }
  }

  return serialize(tree);
}

function mp4TrackInfo(data, top, total) {
  const getBox = (boxes, type) => (boxes || []).find(box => box.typ === type);
  function* walkBoxes(boxes) {
    for (const box of boxes) { if (box.children) yield* walkBoxes(box.children); yield box; }
  }
  if (top.some(box => box.typ === 'moof')) throw new Error('Fragmented MP4 is not supported');
  const stbls = Array.from(walkBoxes(top)).filter(b => b.typ === 'stbl');
  const trackInfo = [];
  let sampleBudget = 0;
  for (const stbl of stbls) {
    const stsz = getBox(stbl.children, 'stsz');
    const stco = getBox(stbl.children, 'stco') || getBox(stbl.children, 'co64');
    const stsc = getBox(stbl.children, 'stsc');
    const senc = getBox(stbl.children, 'senc');
    const stsd = getBox(stbl.children, 'stsd');
    let encrypted = false;
    if (stsd) {
      let cursor = stsd.off + 16;
      const count = data.readUInt32BE(stsd.off + 12);
      for (let i = 0; i < count; i++) {
        if (cursor + 8 > stsd.off + stsd.size) throw new Error('Truncated MP4 sample description');
        const size = data.readUInt32BE(cursor);
        if (size < 8 || cursor + size > stsd.off + stsd.size) throw new Error('Invalid MP4 sample description');
        const type = data.toString('latin1', cursor + 4, cursor + 8);
        encrypted ||= type === 'encv' || type === 'enca';
        cursor += size;
      }
    }
    if (encrypted && (!stsz || !stco || !stsc || !senc)) throw new Error('Unsupported encrypted MP4 track layout');
    if (!stsz || !stco || !stsc) continue;

    const ss = data.readUInt32BE(stsz.off + 12);
    const n = data.readUInt32BE(stsz.off + 16);
    sampleBudget += n;
    if (sampleBudget > 100000) throw new Error('MP4 sample count exceeds budget');
    if (n > 100000 || (ss === 0 && 20 + n * 4 > stsz.size)) throw new Error('Invalid MP4 sample sizes');
    let sizes = [];
    if (ss === 0) {
      for (let i = 0; i < n; i++) {
        sizes.push(data.readUInt32BE(stsz.off + 20 + i * 4));
      }
    } else {
      sizes = new Array(n).fill(ss);
    }

    const nc = data.readUInt32BE(stco.off + 12);
    const chunkStride = stco.typ === 'co64' ? 8 : 4;
    if (16 + nc * chunkStride > stco.size) throw new Error('Invalid MP4 chunk offsets');
    const chunkOffs = [];
    for (let i = 0; i < nc; i++) {
      const position = stco.off + 16 + i * chunkStride;
      const offset = chunkStride === 8 ? Number(data.readBigUInt64BE(position)) : data.readUInt32BE(position);
      if (!Number.isSafeInteger(offset)) throw new Error('Unsafe MP4 chunk offset');
      chunkOffs.push(offset);
    }

    const ns = data.readUInt32BE(stsc.off + 12);
    if (16 + ns * 12 > stsc.size) throw new Error('Invalid MP4 sample-to-chunk table');
    const stscTab = [];
    for (let i = 0; i < ns; i++) {
      stscTab.push([
        data.readUInt32BE(stsc.off + 16 + i * 12),
        data.readUInt32BE(stsc.off + 20 + i * 12),
        data.readUInt32BE(stsc.off + 24 + i * 12),
      ]);
    }

    const ivs = [];
    if (senc) {
      const sc = data.readUInt32BE(senc.off + 12);
      if (data.readUInt32BE(senc.off + 8) !== 0 || sc !== n || senc.size !== 16 + sc * 8) {
        throw new Error('Unsupported CENC encryption layout (requires full samples and 8-byte IVs)');
      }
      for (let i = 0; i < sc; i++) {
        ivs.push(data.subarray(senc.off + 16 + i * 8, senc.off + 24 + i * 8));
      }
    }

    if (!senc && stbl.children.some(box => ['saio', 'saiz'].includes(box.typ))) throw new Error('Unsupported external CENC auxiliary data');
    if (n > 0 && (!stscTab.length || stscTab[0][0] !== 1)) throw new Error('Invalid first MP4 chunk');
    for (let i = 0; i < stscTab.length; i++) {
      const [first, samples] = stscTab[i];
      if (first < 1 || first > nc || samples < 1 || samples > n || (i && first <= stscTab[i - 1][0])) throw new Error('Invalid MP4 chunk mapping');
    }
    const chunkSpc = {};
    for (let i = 0; i < stscTab.length; i++) {
      const fc = stscTab[i][0];
      const spc = stscTab[i][1];
      const nxt = (i + 1 < stscTab.length) ? stscTab[i + 1][0] : (nc + 1);
      for (let ci = fc - 1; ci < nxt - 1; ci++) {
        chunkSpc[ci] = spc;
      }
    }

    const sampleOffs = [];
    let si = 0;
    for (let ci = 0; ci < nc; ci++) {
      let off = chunkOffs[ci];
      const spc = chunkSpc[ci] || 1;
      for (let s = 0; s < spc; s++) {
        if (si >= n) break;
        sampleOffs.push(off);
        off += sizes[si];
        si++;
      }
    }

    if (si !== n) throw new Error('MP4 sample-to-chunk count mismatch');
    trackInfo.push({ sizes, offs: sampleOffs, ivs, stco, encrypted });
  }

  return trackInfo;
}

function hasSampleEncryption(boxes) {
  return boxes.some(box => box.typ === 'senc' || (box.children && hasSampleEncryption(box.children)));
}

/**
 * 解密 CENC-AES-CTR 加密的 MP4（内存版）
 * 输入一个完整的加密 MP4 Buffer，返回解密并重建过 moov 的 Buffer。
 * 输入保持不变；整集兼容路径使用独立工作缓冲。
 */
function decryptMp4Buffer(input, key) {
  const data = Buffer.from(input);
  const total = data.length;
  const top = parseBoxes(data, 0, total);
  const moov = top.find(b => b.typ === 'moov');
  if (!moov) throw new Error('no moov box found in MP4');

  function getBox(boxes, typ) {
    return (boxes || []).find(b => b.typ === typ);
  }

  function* walkBoxes(boxes) {
    for (const b of boxes) {
      if (b.children) {
        for (const x of walkBoxes(b.children)) yield x;
      }
      yield b;
    }
  }

  const trackInfo = mp4TrackInfo(data, top, total);
  if ((hasSampleEncryption(top) || trackInfo.some(track => track.encrypted || track.ivs.length)) && (!Buffer.isBuffer(key) || key.length !== 16)) {
    throw new Error('Invalid CENC key');
  }

  for (const ti of trackInfo) {
    for (let i = 0; i < ti.offs.length; i++) {
      const off = ti.offs[i];
      const sz = ti.sizes[i];
      if (off + sz > total) throw new Error('MP4 sample exceeds file bounds');
      if (i < ti.ivs.length) {
        const nonce = ti.ivs[i].subarray(0, 8);
        const cipher = data.subarray(off, off + sz);
        const plain = decryptSample(key, nonce, cipher);
        plain.copy(data, off);
      }
    }
  }

  const order = [...top];
  const firstMedia = order.findIndex(box => box.typ === 'mdat');
  if (firstMedia >= 0 && order.indexOf(moov) > firstMedia) {
    order.splice(order.indexOf(moov), 1);
    order.splice(firstMedia, 0, moov);
  }
  const newMoov = rebuildMoov(data, moov.off, moov.size, top, order);
  const out = order.map(box => box.typ === 'moov'
    ? newMoov : data.subarray(box.off, box.off + box.size));
  const finalBuf = Buffer.concat(out);

  return finalBuf;
}

export { decryptMp4Buffer };
