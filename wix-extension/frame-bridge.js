// Runs in every Wix frame (extension side). Passes "armed" uploads from the panel to page-hook.js,
// and hands over the photo files when Wix opens its file picker in this frame.
(() => {
  if (window.__wixFillBridge) return;
  window.__wixFillBridge = true;
  const TAG = '__wixfill';
  const KEY = 'wixfill_upload';
  const isTop = window === window.top;
  let clickedUpload = false;

  const toPage = msg => window.postMessage(Object.assign({ [TAG]: 'toPage' }, msg), '*');
  const b64ToFile = f => {
    const bin = atob(f.b64), arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return new File([arr], f.name, { type: f.type || 'image/jpeg', lastModified: Date.now() });
  };

  let expiry = null;
  function apply(job) {
    const live = !!(job && job.until > Date.now());
    toPage({ type: 'armed', value: live });
    clearTimeout(expiry);
    if (live) {
      expiry = setTimeout(() => toPage({ type: 'armed', value: false }), job.until - Date.now());
      // Wix's media library (an inner frame) has its own "Upload" button: press it once for the user
      if (!isTop && !clickedUpload) setTimeout(() => clickUploadInFrame(job), 700);
    }
  }
  function clickUploadInFrame(job) {
    if (!(job.until > Date.now())) return;
    const btn = [...document.querySelectorAll('button, [role="button"]')].find(b => {
      const t = (b.innerText || b.textContent || '').trim();
      const r = b.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && /^(\+\s*)?upload( media| files| from (your )?computer)?$/i.test(t);
    });
    if (btn) { clickedUpload = true; btn.click(); }
  }

  try {
    chrome.storage.local.get(KEY, r => apply(r[KEY]));
    chrome.storage.onChanged.addListener((ch, area) => { if (area === 'local' && ch[KEY]) apply(ch[KEY].newValue); });
  } catch { /* extension reloaded: stay quiet */ }

  window.addEventListener('message', e => {
    const d = e.data;
    if (e.source !== window || !d || d[TAG] !== 'toExt') return;
    if (d.type === 'wantFiles') {
      chrome.storage.local.get(KEY, r => {
        const job = r[KEY];
        if (!job || !(job.until > Date.now())) return;
        const files = job.files.map(b64ToFile);
        toPage({ type: 'files', files });
        chrome.storage.local.set({ wixfill_result: { id: job.id, status: 'delivered', count: files.length, frame: isTop ? 'page' : 'media', at: Date.now() } });
        chrome.storage.local.remove(KEY);
      });
    }
    if (d.type === 'deliverFailed') chrome.storage.local.set({ wixfill_result: { status: 'failed', error: d.error, at: Date.now() } });
  });
})();
