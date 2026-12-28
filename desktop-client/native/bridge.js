(() => {
  if (window !== top || location.origin !== '__LIBRETV_ORIGIN__') return;
  const pending = new Map();
  const updateActivity = () => document.documentElement?.toggleAttribute('data-inactive', document.hidden || !document.hasFocus());
  window.addEventListener('focus', updateActivity);
  window.addEventListener('blur', updateActivity);
  document.addEventListener('visibilitychange', updateActivity);
  document.addEventListener('DOMContentLoaded', updateActivity, { once: true });
  let next = 1;
  const channel = window.chrome.webview;
  channel.addEventListener('message', ({ data }) => {
    const p = pending.get(data.id);
    if (!p) return;
    pending.delete(data.id);
    clearTimeout(p.timeout);
    if (data.error) p.reject(new Error(data.error));
    else p.resolve(data.result);
  });
  const invoke = (command, args = {}) => new Promise((resolve, reject) => {
    if (command === 'layout') {
      channel.postMessage({ id: 0, command, args });
      return resolve();
    }
    const id = next++;
    const timeout = setTimeout(() => {
      pending.delete(id);
      reject(new Error('客户端响应超时'));
    }, command === 'open_file' ? 600000 : 15000);
    pending.set(id, { resolve, reject, timeout });
    channel.postMessage({ id, command, args });
  });
  Object.defineProperty(window, 'libreDesktop', { value: Object.freeze({ invoke }) });
})();
