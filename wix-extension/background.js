// Talks to the Shop Sign Maker app running on this computer (http://127.0.0.1:8642 or the next free port).
// Content scripts on https://manage.wix.com can't call http://127.0.0.1 themselves (mixed content), so they ask here.

const FIRST_PORT = 8642;
const PORTS = Array.from({ length: 40 }, (_, i) => FIRST_PORT + i);
let base = null;

async function ping(url, ms = 700) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(url + '/api/health', { signal: ctl.signal, cache: 'no-store' });
    if (!r.ok) return false;
    const j = await r.json();
    return j && j.ok === true && 'playwright' in j; // the sign maker's own health answer
  } catch { return false; } finally { clearTimeout(t); }
}

async function findApp(force = false) {
  if (base && !force && await ping(base)) return base;
  const { appUrl } = await chrome.storage.local.get('appUrl');
  const tries = [];
  if (appUrl) tries.push(appUrl.replace(/\/+$/, ''));
  for (const p of PORTS) tries.push(`http://127.0.0.1:${p}`);
  // check the saved one first, then the rest in small parallel groups
  if (tries.length && await ping(tries[0])) return (base = tries[0]);
  for (let i = 1; i < tries.length; i += 8) {
    const group = tries.slice(i, i + 8);
    const ok = await Promise.all(group.map(u => ping(u)));
    const hit = group[ok.indexOf(true)];
    if (hit) { base = hit; await chrome.storage.local.set({ appUrl: hit }); return hit; }
  }
  base = null;
  return null;
}

async function api(path, body, method) {
  const url = await findApp();
  if (!url) throw new Error('APP_NOT_RUNNING');
  const r = await fetch(url + path, {
    method: method || (body ? 'POST' : 'GET'),
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store',
  });
  if (!r.ok) throw new Error(`The app answered ${r.status} for ${path}`);
  return r.json();
}

async function imageData(path) {
  const url = await findApp();
  if (!url) throw new Error('APP_NOT_RUNNING');
  const r = await fetch(url + path, { cache: 'no-store' });
  if (!r.ok) throw new Error(`Photo ${path} answered ${r.status}`);
  const buf = new Uint8Array(await r.arrayBuffer());
  let bin = '';
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
  return { type: r.headers.get('content-type') || 'image/jpeg', b64: btoa(bin) };
}

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  (async () => {
    try {
      if (msg.type === 'findApp') return reply({ ok: true, url: await findApp(!!msg.force) });
      if (msg.type === 'setAppUrl') { await chrome.storage.local.set({ appUrl: msg.url || '' }); base = null; return reply({ ok: true, url: await findApp(true) }); }
      if (msg.type === 'api') return reply({ ok: true, data: await api(msg.path, msg.body, msg.method) });
      if (msg.type === 'image') return reply({ ok: true, data: await imageData(msg.path) });
      reply({ ok: false, error: 'unknown message' });
    } catch (e) {
      reply({ ok: false, error: String(e && e.message || e) });
    }
  })();
  return true; // async reply
});

// Toolbar button: open/close the panel on the Wix tab
chrome.action.onClicked.addListener(async tab => {
  try { await chrome.tabs.sendMessage(tab.id, { type: 'togglePanel' }); }
  catch { chrome.tabs.create({ url: 'https://manage.wix.com/account/sites' }); }
});
