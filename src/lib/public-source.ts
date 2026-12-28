import { fetchWithSafeRedirects } from './fetch-utils';
import { isValidProxyUrl } from './ssrf';

export async function publicText(raw: string, signal: AbortSignal) {
  const url = new URL(raw);
  if (url.username || url.password || !isValidProxyUrl(url.href) || url.href.length > 8192) {
    throw new Error('仅允许公网 HTTP(S) 地址');
  }
  const { res, finalUrl } = await fetchWithSafeRedirects(url.href, {
    signal, headers: { 'User-Agent': 'Mozilla/5.0 LibreTV', Accept: '*/*' },
  }, { publicOnly: true, headerTimeoutMs: 5000 });
  const reader = res.body?.getReader();
  let content = '';
  if (reader) {
    const decoder = new TextDecoder();
    let total = 0;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        total += value.length;
        if (total > 1024 * 1024) throw new Error('单次响应超过 1 MB');
        content += decoder.decode(value, { stream: true });
      }
      content += decoder.decode();
    } finally {
      await reader.cancel().catch(() => {});
    }
  }
  return { content, code: res.status, finalUrl };
}
