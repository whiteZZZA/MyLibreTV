// Entrypoint for the installed Next standalone app. No private configuration is bundled.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const data = process.env.LTV_DATA;
// Reuse compiled production modules per user. The launcher stops Node directly,
// so explicitly persist the populated cache once after startup.
const modules = require('node:module');
if (typeof modules.enableCompileCache === 'function' && data) {
  const cache = modules.enableCompileCache(path.join(data, 'NodeCache'));
  if (cache.directory && typeof modules.flushCompileCache === 'function') {
    setTimeout(() => modules.flushCompileCache(), 8000).unref();
  }
}
const sources = [];
const folder = path.join(data,'Videos');
if (fs.existsSync(folder) && fs.statSync(folder).isDirectory()) {
  process.env.LIBRETV_LOCAL_LIBRARY = folder;
  sources.push({name:'本地媒体库',url:'https://library.libretv.invalid'});
}
const config = path.join(data,'sources.json');
try {
  const value = fs.existsSync(config) ? fs.readFileSync(config,'utf8') : process.env.DEFAULT_SOURCES || '[]';
  const configured = JSON.parse(value.replace(/^\uFEFF/,''));
  if (Array.isArray(configured)) {
    for (const s of configured) {
      if (s && typeof s.name === 'string' && s.name.trim() && typeof s.url === 'string' && /^https?:\/\//.test(s.url)) sources.push(s);
    }
  }
} catch { console.warn('Invalid sources.json'); }

// Optional preset subscriptions; format matches the web DEFAULT_SUBSCRIPTIONS env var.
const subsPath = path.join(data,'subscriptions.json');
try {
  if (fs.existsSync(subsPath)) {
    const subs = JSON.parse(fs.readFileSync(subsPath,'utf8').replace(/^\uFEFF/,''));
    if (Array.isArray(subs) && subs.length) process.env.DEFAULT_SUBSCRIPTIONS = JSON.stringify(subs);
  }
} catch { console.warn('Invalid subscriptions.json'); }
process.env.DEFAULT_SOURCES = JSON.stringify(sources);

// On machines denying loopback TCP, keep the same HTTP handlers on an app-private pipe.
if (process.env.LTV_PIPE) {
  const listen = http.Server.prototype.listen;
  http.Server.prototype.listen = function(port, host) {
    if (String(port) !== process.env.PORT || host !== '127.0.0.1') return listen.apply(this,arguments);
    http.Server.prototype.listen = listen;
    return listen.call(this, '\\\\.\\pipe\\' + process.env.LTV_PIPE);
  };
}
require('./server.js');
