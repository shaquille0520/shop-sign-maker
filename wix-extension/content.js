// Wix Auto-Fill panel. Runs on manage.wix.com and shows a button on the Wix Stores product page.
// Flow: pick a product from the Sign Maker app -> check the values -> Fill all fields -> pick photos -> import
//       -> optionally keep the panel open to import your own real photos.
(() => {
  if (window.top !== window || window.__wixFillPanel) return;
  window.__wixFillPanel = true;

  /* ---------------- small helpers ---------------- */
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const r2 = n => Math.round(n * 100) / 100;
  const money = n => (n == null || isNaN(n)) ? '' : Number(n).toFixed(2);
  const num = s => { const v = parseFloat(String(s ?? '').replace(/[£,\s]/g, '')); return isFinite(v) && v > 0 ? r2(v) : null; };
  const norm = s => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
  const visible = el => { if (!el || !el.isConnected) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'; };
  const textOf = el => (el ? (el.innerText || el.textContent || '') : '').replace(/\s+/g, ' ').trim();

  function send(msg) {
    return new Promise((resolve, reject) => {
      try {
        chrome.runtime.sendMessage(msg, r => {
          if (chrome.runtime.lastError) return reject(new Error('The extension was updated - reload this Wix page (F5).'));
          if (r && r.ok) resolve(r.data !== undefined ? r.data : r);
          else reject(new Error(r ? r.error : 'No answer from the extension'));
        });
      } catch { reject(new Error('The extension was updated - reload this Wix page (F5).')); }
    });
  }
  async function waitFor(fn, ms = 5000, step = 120) {
    const end = Date.now() + ms;
    while (Date.now() < end) { const v = fn(); if (v) return v; await sleep(step); }
    return null;
  }

  /* ---------------- pricing (same rules as the Sign Maker) ---------------- */
  const PRICING = { ceilingFromRrp: 900, ceilingPrice: 689.99, midFrom: 400, midPct: 0.16, lowPct: 0.18, lowMinOff: 20, capAll: true };
  const down99 = x => r2(Math.max(0.99, Math.floor(x - 0.99 + 1e-9) + 0.99));
  function autoSale(rrp) {
    if (!(rrp > 0)) return null;
    let p;
    if (rrp >= PRICING.ceilingFromRrp) p = PRICING.ceilingPrice;
    else if (rrp >= PRICING.midFrom) p = down99(rrp * (1 - PRICING.midPct));
    else p = down99(Math.min(rrp * (1 - PRICING.lowPct), rrp - PRICING.lowMinOff));
    if (PRICING.capAll) p = Math.min(p, PRICING.ceilingPrice);
    return r2(p);
  }

  /* ---------------- turning a Sign Maker listing into Wix values ---------------- */
  function descToText(w) {
    const out = []; let prev = null;
    for (const b of (w.description || [])) {
      if (b.t === 'li') out.push((prev === 'li' ? '' : '\n') + '- ' + b.x);
      else out.push('\n' + (b.t === 'h' ? '## ' : '') + b.x);
      prev = b.t;
    }
    return out.join('\n').trim();
  }
  function textToHTML(text) {
    const out = []; let para = [], list = [];
    const flushP = () => { if (para.length) out.push(`<p>${para.map(esc).join('<br>')}</p>`); para = []; };
    const flushL = () => { if (list.length) out.push(`<ul>${list.map(x => `<li><p>${esc(x)}</p></li>`).join('')}</ul>`); list = []; };
    for (const raw of String(text || '').split('\n')) {
      const line = raw.trim();
      if (!line) { flushP(); flushL(); continue; }
      const h = line.match(/^#{1,3}\s*(.+)/), b = line.match(/^[-•*]\s+(.+)/);
      if (h) { flushP(); flushL(); out.push(`<h3>${esc(h[1])}</h3>`); }
      else if (b) { flushP(); list.push(b[1]); }
      else { flushL(); para.push(line); }
    }
    flushP(); flushL();
    return out.join('');
  }
  function specGroups(w) {
    const g = new Map();
    (w.specs || []).forEach((sp, i) => { if ((w.off || []).includes(i)) return; if (!g.has(sp.group)) g.set(sp.group, []); g.get(sp.group).push(sp); });
    return g;
  }
  const specsHTML = w => { let h = ''; for (const [grp, rows] of specGroups(w)) h += `<p><strong>${esc(grp)}</strong></p><ul>` + rows.map(r => `<li><p><strong>${esc(r.name)}:</strong> ${esc(r.value)}</p></li>`).join('') + '</ul>'; return h; };
  const specsText = w => { const p = []; for (const [grp, rows] of specGroups(w)) p.push(grp + '\n' + rows.map(r => `${r.name}: ${r.value}`).join('\n')); return p.join('\n\n'); };
  const fit = (t, max) => { t = String(t || '').replace(/\s+/g, ' ').trim(); if (t.length <= max) return t; const c = t.slice(0, max + 1).replace(/\s+\S*$/, ''); return (c || t.slice(0, max)).replace(/[\s\-–|,]+$/, ''); };

  function makeItem(sign, w) {
    const rrp = num(sign && sign.rrp) ?? num(w.rrp);
    const sale = num(sign && sign.sale) ?? autoSale(rrp);
    const descText = (w.ebayText ?? descToText(w)) || '';
    return {
      model: (sign && sign.model) || w.model,
      key: w.key, slug: w.slug || String(w.model || 'product').toLowerCase(),
      name: fit(w.name || w.title || (sign && sign.title) || w.model, 80),
      brand: w.brand || '',
      category: w.category || '',
      sku: fit(w.sku || (sign && sign.model) || w.model, 40),
      rrp, sale,
      ribbon: (sign && sign.condition) || 'NEW',
      weight: num(String(w.weight || '').match(/[\d.]+/)?.[0]),
      descText, descHTML: textToHTML(descText),
      specsText: specsText(w), specsHTML: specsHTML(w),
      images: (w.images || []).map(im => Object.assign({}, im, { on: !(w.imgOff || []).includes(im.file), path: `/api/wix/${w.key}/img/${im.file}?t=${w.fetchedAt || ''}` })),
      warnings: w.warnings || [],
    };
  }

  /* ---------------- filling Wix's fields ---------------- */
  const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  const areaSetter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
  function typeInto(el, value, { blur = true } = {}) {
    const set = el instanceof HTMLTextAreaElement ? areaSetter : valueSetter;
    el.scrollIntoView({ block: 'center' });
    el.focus();
    el.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    set.call(el, '');
    el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' }));
    set.call(el, String(value));
    el.dispatchEvent(new InputEvent('input', { bubbles: true, data: String(value), inputType: 'insertText' }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    if (blur) { el.blur(); el.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); }
  }
  function realClick(el) {
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect(), o = { bubbles: true, cancelable: true, view: window, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, button: 0 };
    el.dispatchEvent(new PointerEvent('pointerdown', o)); el.dispatchEvent(new MouseEvent('mousedown', o));
    el.dispatchEvent(new PointerEvent('pointerup', o)); el.dispatchEvent(new MouseEvent('mouseup', o));
    el.dispatchEvent(new MouseEvent('click', o));
  }
  function key(el, k) {
    const o = { key: k, code: k, keyCode: k === 'Enter' ? 13 : k === 'Escape' ? 27 : 0, which: k === 'Enter' ? 13 : 27, bubbles: true, cancelable: true };
    el.dispatchEvent(new KeyboardEvent('keydown', o)); el.dispatchEvent(new KeyboardEvent('keyup', o));
  }
  const byName = n => document.querySelector(`input[name="${n}"]`);
  const sameNum = (a, b) => Math.abs((num(a) ?? -1) - (num(b) ?? -2)) < 0.005;

  async function fillText(el, value, check) {
    if (!el) return { ok: false, note: 'field not found on this page' };
    for (let i = 0; i < 3; i++) {
      typeInto(el, value);
      await sleep(250);
      if (check ? check(el.value) : el.value === String(value)) return { ok: true };
    }
    return { ok: false, note: `Wix shows "${el.value}"` };
  }

  // Rich text (Wix's description editor and info-section editor): paste formatted text, like Ctrl+V
  async function pasteRich(editor, html, text) {
    if (!editor) return { ok: false, note: 'editor not found' };
    const want = norm(text).slice(0, 25);
    const has = () => want && norm(editor.innerText).includes(want);
    editor.scrollIntoView({ block: 'center' });
    editor.focus();
    for (let attempt = 0; attempt < 2 && !has(); attempt++) {
      const sel = window.getSelection(), range = document.createRange();
      range.selectNodeContents(editor); sel.removeAllRanges(); sel.addRange(range);
      await sleep(80);
      const dt = new DataTransfer();
      dt.setData('text/html', html); dt.setData('text/plain', text);
      editor.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      await sleep(400);
    }
    // fallback: put the caret inside the editor's paragraph and insert there
    const caretSpots = () => {
      const spots = [];
      for (const blk of editor.querySelectorAll('p, h1, h2, h3, li')) for (let i = blk.childNodes.length; i >= 0; i--) spots.push([blk, i]);
      spots.push([editor, 0]);
      return spots;
    };
    for (const cmd of [['insertHTML', html], ['insertText', text]]) {
      if (has()) break;
      for (const [node, off] of caretSpots()) {
        const sel = window.getSelection(), range = document.createRange();
        try { range.setStart(node, off); range.collapse(true); } catch { continue; }
        sel.removeAllRanges(); sel.addRange(range);
        if (document.execCommand(cmd[0], false, cmd[1])) break;
      }
      await sleep(300);
    }
    return has() ? { ok: true } : { ok: false, note: 'the editor did not take the text' };
  }

  function visibleOptions(root = document) {
    return [...root.querySelectorAll('[role="option"], [data-hook*="dropdown-item" i], [data-hook*="option" i], [data-hook="dropdown-layout-options"] > *')].filter(visible);
  }
  async function fillCombo(input, value) {
    if (!input) return { ok: false, note: 'field not found on this page' };
    if (!value) return { ok: true, note: 'nothing to set' };
    input.scrollIntoView({ block: 'center' });
    realClick(input);
    typeInto(input, value, { blur: false });
    await sleep(700);
    const want = norm(value);
    let opts = visibleOptions();
    let pick = opts.find(o => norm(textOf(o)) === want) ||
      opts.find(o => norm(textOf(o)).includes(want) && /add|create|new/i.test(textOf(o))) ||
      opts.find(o => norm(textOf(o)).includes(want));
    if (pick) realClick(pick); else key(input, 'Enter');
    await sleep(500);
    key(input, 'Escape'); input.blur();
    await sleep(200);
    const shown = norm(input.value) || norm(textOf(input.closest('[data-hook]')));
    return shown.includes(want) ? { ok: true } : { ok: false, note: `Wix shows "${input.value}" - pick "${value}" from the list` };
  }

  // finds the newest dialog/popover Wix opened after a click
  const OVERLAY = '[role="dialog"], [data-hook*="modal" i], .wds-modal, [data-hook*="popover-content"], [data-hook="side-panel"], [class*="Modal" i]';
  const overlays = () => [...document.querySelectorAll(OVERLAY)].filter(visible);
  async function openOverlay(button, test) {
    const before = new Set(overlays());
    realClick(button);
    return waitFor(() => overlays().reverse().find(o => !before.has(o) && (!test || test(o))), 5000);
  }
  function buttonIn(root, re) {
    const bs = [...root.querySelectorAll('button, [role="button"]')].filter(b => visible(b) && !b.disabled && re.test(textOf(b)));
    return bs.find(b => /primary/.test(b.className) || b.dataset.priority === 'primary') || bs[bs.length - 1];
  }
  const gone = el => !el.isConnected || !visible(el);

  async function fillInfoSection(item) {
    if (!item.specsText) return { ok: true, note: 'no specs to add' };
    const card = [...document.querySelectorAll('[data-hook]')].find(el => /AdditionalInfo/i.test(el.dataset.hook) && visible(el));
    const already = [...document.querySelectorAll('[data-hook*="AdditionalInfo" i], [data-hook*="InfoSection" i]')].some(el => /specifications/i.test(textOf(el)) && !/Display more relevant info/i.test(textOf(el)));
    if (already) return { ok: true, note: 'a Specifications section is already there' };
    const btn = document.querySelector('[data-hook="AdditionalInfoEmptyState.AddInfoSectionButton"]') ||
      buttonIn(card ? card.closest('.wds-card') || document : document, /add (an )?info section/i);
    if (!btn) return { ok: false, note: 'no "Add an Info Section" button (20 max?)' };
    const dlg = await openOverlay(btn, o => o.querySelector('input, [contenteditable="true"]'));
    if (!dlg) return { ok: false, note: 'the info section window did not open' };
    await sleep(500);
    const title = [...dlg.querySelectorAll('input')].find(i => visible(i) && !/checkbox|radio|file|hidden/.test(i.type));
    if (title) typeInto(title, 'Specifications');
    const ed = await waitFor(() => [...dlg.querySelectorAll('[contenteditable="true"]')].find(visible), 4000);
    const r = await pasteRich(ed, item.specsHTML, item.specsText);
    if (!r.ok) return { ok: false, note: 'window opened but the specs could not be typed in - paste them, then press Save' };
    await sleep(300);
    const save = buttonIn(dlg, /^(save|add|done|apply|create)$/i);
    if (!save) return { ok: false, note: 'filled in - press Save in the Wix window' };
    realClick(save);
    const closed = await waitFor(() => gone(dlg), 5000);
    return closed ? { ok: true } : { ok: false, note: 'filled in - press Save in the Wix window' };
  }

  async function fillCategory(item) {
    if (!item.category) return { ok: false, note: 'no category on this listing' };
    const card = document.querySelector('[data-hook="ProductPage.CategoriesCard"]');
    if (!card) return { ok: false, note: 'categories box not found' };
    const want = norm(item.category);
    const assigned = () => [...card.querySelectorAll('[data-hook^="CategoriesTable.CategoryNameAt"]')].some(el => norm(textOf(el)) === want);
    if (assigned()) return { ok: true, note: 'already assigned' };
    const btn = card.querySelector('[data-hook="toolbar-primary-action-button"]') || buttonIn(card, /assign/i);
    if (!btn) return { ok: false, note: '"Assign" button not found' };
    const dlg = await openOverlay(btn, o => !card.contains(o));
    if (!dlg) return { ok: false, note: 'the category window did not open' };
    await sleep(500);
    const search = [...dlg.querySelectorAll('input')].find(i => visible(i) && !/checkbox|radio/.test(i.type));
    if (search) { typeInto(search, item.category, { blur: false }); await sleep(900); }
    const rows = [...dlg.querySelectorAll('label, [role="option"], [role="row"], tr, li, [data-hook*="item" i], [data-hook*="row" i]')].filter(visible);
    const row = rows.filter(r => norm(textOf(r)) === want || norm(textOf(r)).startsWith(want + ' ')).sort((a, b) => textOf(a).length - textOf(b).length)[0];
    if (!row) { key(search || dlg, 'Escape'); const c = buttonIn(dlg, /^cancel$/i); if (c) realClick(c); return { ok: false, note: `no Wix category called "${item.category}" - pick one by hand or create it in Wix first` }; }
    const box = row.querySelector('input[type="checkbox"]') || row.closest('label, [role="row"], tr, li')?.querySelector('input[type="checkbox"]');
    if (box && !box.checked) realClick(box.closest('label') || box); else if (!box) realClick(row);
    await sleep(400);
    const ok = buttonIn(dlg, /^(assign|save|done|apply|add)$/i);
    if (ok) realClick(ok);
    await waitFor(() => gone(dlg), 4000);
    await waitFor(assigned, 3000);
    return assigned() ? { ok: true } : { ok: false, note: `check that "${item.category}" was ticked` };
  }

  async function fillAll(item, opts, onStep) {
    const results = [];
    const step = async (label, value, fn) => {
      onStep(results, label);
      let r;
      try { r = await fn(); } catch (e) { r = { ok: false, note: String(e.message || e) }; }
      results.push(Object.assign({ label, value }, r));
    };
    await step('Name', item.name, () => fillText(byName('product.name'), item.name));
    if (!item.descText) results.push({ label: 'Description', ok: false, note: 'none on the product page - write one in Wix or press its "Generate AI Text"' });
    else if (opts.desc) await step('Description', item.descText, () => item.descText ? pasteRich(
      document.querySelector('[data-hook="ProductPage.ProductInfoSection.Description.Editor"] [contenteditable="true"]') ||
      document.querySelector('[data-hook="ProductPage.ProductInfoSection"] [contenteditable="true"]'), item.descHTML, item.descText) : { ok: false, note: 'no description on this listing' });
    await step('Price', money(item.sale), () => item.sale ? fillText(byName('product.productDefaultVariant.price.actualPrice.amount'), money(item.sale), v => sameNum(v, item.sale)) : { ok: false, note: 'no price' });
    if (item.rrp && item.sale && item.rrp > item.sale)
      await step('Strikethrough price (RRP)', money(item.rrp), () => fillText(byName('product.productDefaultVariant.price.compareAtPrice.amount'), money(item.rrp), v => sameNum(v, item.rrp)));
    await step('SKU', item.sku, () => fillText(byName('product.productDefaultVariant.sku'), item.sku));
    if (item.weight) await step('Shipping weight (kg)', String(item.weight), () => fillText(byName('product.productDefaultVariant.physicalProperties.weight'), String(item.weight), v => sameNum(v, item.weight)));
    if (item.brand) await step('Brand', item.brand, () => fillCombo(document.querySelector('[data-hook="ProductPage.ProductInfoSection.BrandDropDown"] input') || document.querySelector('input[placeholder*="brand" i]'), item.brand));
    if (item.ribbon) await step('Ribbon', item.ribbon, () => fillCombo(document.querySelector('[data-hook="RibbonsCard.PrimaryRibbonField.AutoComplete"] input') || document.querySelector('input[placeholder*="ribbon" i]'), item.ribbon));
    if (opts.cat) await step('Category', item.category, () => fillCategory(item));
    if (opts.specs) await step('Specifications (info section)', item.specsText, () => fillInfoSection(item));
    return results;
  }

  /* ---------------- photos ---------------- */
  const mediaSection = () => document.querySelector('[data-hook="ProductPage.MediaGallerySection"]');
  function mediaCount() {
    const sec = mediaSection(); if (!sec) return -1;
    const badge = [...sec.querySelectorAll('[data-hook="counter-badge-content"]')].map(textOf).find(t => /\d+\s*\/\s*\d+/.test(t));
    if (badge) return parseInt(badge, 10);
    return sec.querySelectorAll('img').length;
  }
  function uploadButton() {
    const sec = mediaSection(); if (!sec) return null;
    return sec.querySelector('[data-hook="MediaImageActionsEmptyState.UploadTile"] button') ||
      [...sec.querySelectorAll('button, [role="button"]')].find(b => visible(b) && /^(upload|add( media| images?)?|\+)$/i.test(textOf(b))) ||
      sec.querySelector('[data-hook="additem"]');
  }
  const storage = {
    get: k => new Promise(r => chrome.storage.local.get(k, v => r(v[k]))),
    set: o => new Promise(r => chrome.storage.local.set(o, r)),
    remove: k => new Promise(r => chrome.storage.local.remove(k, r)),
  };
  const toFile = f => { const bin = atob(f.b64), a = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i); return new File([a], f.name, { type: f.type }); };

  // files: [{name, type, b64}]
  async function uploadToWix(files, onStatus) {
    const before = mediaCount();
    const id = 'u' + Date.now();
    await storage.remove('wixfill_result');
    // 1) press Wix's own Upload button and answer its file picker with our photos
    await storage.set({ wixfill_upload: { id, until: Date.now() + 20000, files } });
    const btn = uploadButton();
    // tell this page's hook straight away (other frames hear it through storage)
    window.postMessage({ __wixfill: 'toPage', type: 'armed', value: true }, '*');
    await sleep(250);
    const before0 = new Set(overlays());
    if (btn) { onStatus('Opening Wix\'s uploader…'); realClick(btn); }
    let res = null, pressed = false;
    const end = Date.now() + (btn ? 20000 : 0);
    while (Date.now() < end) {
      res = await storage.get('wixfill_result');
      if (res && (res.id === id || res.status === 'failed')) break;
      res = null;
      // Wix may first show a small menu or its media window: press its "upload from computer" choice once
      if (!pressed) {
        const menu = overlays().filter(o => !before0.has(o) && !host.contains(o));
        for (const o of menu) {
          const b = [...o.querySelectorAll('button, [role="button"], [role="menuitem"], li')].find(x => visible(x) && /^(\+\s*)?(upload( media| files| images?)?|upload from (your )?(computer|device)|from (your )?(computer|device))$/i.test(textOf(x)));
          if (b) { pressed = true; realClick(b); break; }
        }
      }
      await sleep(300);
    }
    await storage.remove('wixfill_upload');
    if (res && res.status === 'delivered') {
      if (res.frame === 'media') return { ok: true, media: true, note: 'Wix opened its Media Manager and the photos are uploading there. Tick them and press "Add to Product" (or "Add").' };
      onStatus('Uploading to Wix…');
      const grew = await waitFor(() => mediaCount() >= before + files.length ? true : null, 90000, 500);
      return grew ? { ok: true } : { ok: true, note: 'Sent to Wix. Some may still be uploading - check the Images box.' };
    }
    // 2) fall back to dropping the files onto the Images box
    const sec = mediaSection();
    if (sec) {
      onStatus('Trying drag-and-drop…');
      const target = sec.querySelector('[data-hook="additem"]') || sec;
      const dt = new DataTransfer(); files.forEach(f => dt.items.add(toFile(f)));
      for (const t of ['dragenter', 'dragover', 'drop']) target.dispatchEvent(new DragEvent(t, { bubbles: true, cancelable: true, dataTransfer: dt }));
      const grew = await waitFor(() => mediaCount() > before ? true : null, 15000, 500);
      if (grew) { await waitFor(() => mediaCount() >= before + files.length ? true : null, 60000, 500); return { ok: true }; }
    }
    return { ok: false, note: 'Wix didn\'t accept the photos automatically. Use "Save photos" and drag them into the Images box.' };
  }

  async function fetchPhotos(images, onStatus) {
    const out = []; let n = 0;
    for (const im of images) {
      onStatus(`Getting photo ${out.length + 1} of ${images.length}…`);
      const d = await send({ type: 'image', path: im.path });
      const name = im.kind === 'energy' ? `${item.slug}-energy-label.jpg` : `${item.slug}-${String(++n).padStart(2, '0')}.jpg`;
      out.push({ name, type: d.type, b64: d.b64 });
    }
    return out;
  }
  function saveFiles(files) {
    files.forEach((f, i) => setTimeout(() => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(toFile(f)); a.download = f.name;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    }, i * 250));
  }
  const readLocal = file => new Promise((res, rej) => {
    const fr = new FileReader();
    fr.onload = () => res({ name: file.name, type: file.type || 'image/jpeg', b64: String(fr.result).split(',')[1] });
    fr.onerror = () => rej(fr.error); fr.readAsDataURL(file);
  });

  /* ---------------- panel UI ---------------- */
  let host, root, item = null, appUrl = null, batches = [], currentBatch = null, results = null, realFiles = [];
  let view = 'pick'; // pick | review | filling | photos | ask | real
  const S = {};
  const CSS = `
  :host{all:initial}
  [hidden]{display:none!important}
  *{box-sizing:border-box;font-family:Segoe UI,Arial,sans-serif}
  .fab{position:fixed;right:22px;bottom:86px;z-index:2147483646;background:#0099ff;color:#fff;border:0;border-radius:24px;padding:11px 18px;font-size:14px;font-weight:600;box-shadow:0 4px 14px rgba(0,0,0,.25);cursor:pointer}
  .fab:hover{background:#0083db}
  .panel{position:fixed;right:16px;top:64px;bottom:16px;width:390px;z-index:2147483647;background:#fff;border-radius:10px;box-shadow:0 8px 30px rgba(0,0,0,.28);display:flex;flex-direction:column;color:#1a1a1a;font-size:13px}
  .hd{display:flex;align-items:center;gap:8px;padding:12px 14px;border-bottom:1px solid #e6ebf0;background:#0099ff;color:#fff;border-radius:10px 10px 0 0}
  .hd b{font-size:15px;flex:1}.hd button{background:transparent;border:0;color:#fff;font-size:18px;cursor:pointer;padding:0 4px}
  .bd{flex:1;overflow:auto;padding:12px 14px}
  .ft{padding:10px 14px;border-top:1px solid #e6ebf0;display:flex;gap:8px;flex-wrap:wrap}
  .btn{border:1px solid #c9d3dd;background:#fff;border-radius:6px;padding:7px 12px;font-size:13px;cursor:pointer;color:#1a1a1a}
  .btn:hover{background:#f2f6fa}.btn.p{background:#0099ff;border-color:#0099ff;color:#fff;font-weight:600}.btn.p:hover{background:#0083db}
  .btn[disabled]{opacity:.5;pointer-events:none}.btn.sm{padding:3px 8px;font-size:12px}
  .grow{flex:1}
  .muted{color:#667;font-size:12px}
  .err{background:#fdecec;color:#a11;border-radius:6px;padding:8px 10px;margin:6px 0}
  .warn{background:#fff8e6;border:1px solid #f3dca4;border-radius:6px;padding:6px 10px;margin:6px 0;font-size:12px}
  .ok{background:#e8f7ee;border-radius:6px;padding:8px 10px;margin:6px 0;color:#145c2e}
  select,input[type=text]{width:100%;padding:7px 8px;border:1px solid #c9d3dd;border-radius:6px;font-size:13px}
  label.f{display:block;margin:8px 0 2px;font-weight:600;font-size:12px;color:#445}
  .row{display:flex;gap:8px;align-items:center}
  .list{margin-top:8px;border:1px solid #e6ebf0;border-radius:6px;max-height:330px;overflow:auto}
  .it{padding:8px 10px;border-bottom:1px solid #eef2f5;cursor:pointer}.it:hover{background:#f2f8ff}
  .it .m{font-weight:600}.it .t{color:#556;font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .two{display:grid;grid-template-columns:1fr 1fr;gap:0 10px}
  .chk{display:flex;gap:6px;align-items:center;margin:6px 0}
  .res{display:flex;gap:8px;align-items:flex-start;padding:6px 0;border-bottom:1px solid #eef2f5}
  .res .i{width:18px;text-align:center}.res .l{flex:1}.res .n{color:#a15c00;font-size:12px}
  .grid{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-top:8px}
  .ph{position:relative;border:2px solid #d5dde5;border-radius:6px;overflow:hidden;cursor:pointer;background:#fff;aspect-ratio:1}
  .ph img{width:100%;height:100%;object-fit:contain}
  .ph.on{border-color:#0099ff}.ph .c{position:absolute;top:4px;left:4px;width:20px;height:20px;border-radius:50%;background:#fff;border:2px solid #9aa;display:flex;align-items:center;justify-content:center;font-size:12px}
  .ph.on .c{background:#0099ff;border-color:#0099ff;color:#fff}
  .ph .tag{position:absolute;bottom:3px;left:3px;background:#145c2e;color:#fff;font-size:10px;border-radius:3px;padding:1px 4px}
  .ph .n{position:absolute;top:4px;right:6px;font-weight:700;color:#0099ff;font-size:12px}
  .drop{border:2px dashed #9cc8ef;border-radius:8px;padding:18px;text-align:center;color:#3a6a90;margin-top:8px;cursor:pointer}
  .drop.over{background:#eaf5ff}
  .spin{display:inline-block;width:14px;height:14px;border:2px solid #cde;border-top-color:#0099ff;border-radius:50%;animation:s 0.8s linear infinite;vertical-align:-2px;margin-right:6px}
  @keyframes s{to{transform:rotate(360deg)}}
  h4{margin:12px 0 4px;font-size:13px}
  `;

  function mount() {
    if (host) return;
    host = document.createElement('div');
    host.id = 'wix-autofill-root';
    root = host.attachShadow({ mode: 'open' });
    root.innerHTML = `<style>${CSS}</style><button class="fab" id="fab">⚡ Auto-fill from Sign Maker</button><div class="panel" id="panel" hidden></div>`;
    document.documentElement.appendChild(host);
    root.getElementById('fab').onclick = () => openPanel();
    root.addEventListener('click', onClick);
    root.addEventListener('change', onChange);
    root.addEventListener('input', onInput);
    root.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter' && e.target.id === 'model') onClick({ target: root.getElementById('fetchModel') }); });
    root.addEventListener('dragover', e => { const d = e.target.closest && e.target.closest('.drop'); if (d) { e.preventDefault(); d.classList.add('over'); } });
    root.addEventListener('dragleave', e => { const d = e.target.closest && e.target.closest('.drop'); if (d) d.classList.remove('over'); });
    root.addEventListener('drop', e => { const d = e.target.closest && e.target.closest('.drop'); if (d) { e.preventDefault(); d.classList.remove('over'); addReal(e.dataTransfer.files); } });
  }
  const panel = () => root.getElementById('panel');
  const onProductPage = () => !!byName('product.name');

  function openPanel() { mount(); panel().hidden = false; root.getElementById('fab').hidden = true; if (view === 'pick' && !batches.length) connect(); else render(); }
  function closePanel() { panel().hidden = true; root.getElementById('fab').hidden = !onProductPage(); }

  async function connect(force) {
    S.busy = 'Looking for the Sign Maker app…'; S.error = ''; render();
    try {
      const r = await send({ type: 'findApp', force: !!force });
      appUrl = r.url;
      if (!appUrl) { S.busy = ''; S.error = 'APP'; return render(); }
      batches = await send({ type: 'api', path: '/api/batches' });
      if (batches.length) await loadBatch(batches[0].id); else currentBatch = null;
      S.busy = '';
    } catch (e) { S.busy = ''; S.error = e.message; }
    render();
  }
  async function loadBatch(id) { currentBatch = await send({ type: 'api', path: '/api/batches/' + encodeURIComponent(id) }); }

  async function choose(sign, model) {
    S.busy = `Getting ${esc(model || sign.model)} from the Sign Maker… (up to 30 seconds the first time)`; S.error = ''; render();
    try {
      let w = sign && sign.wix && sign.wix.ok !== false && sign.wix.key ? sign.wix : null;
      if (!w) {
        const pkg = await send({ type: 'api', path: '/api/wix', body: { model: (model || sign.model).toUpperCase(), url: sign && sign.url || '' } });
        if (!pkg.ok) throw new Error(pkg.error || 'The Sign Maker could not build this listing');
        w = Object.assign(pkg, { name: pkg.title, sku: pkg.model, off: [], imgOff: [] });
      }
      item = makeItem(sign, w);
      results = null; view = 'review';
    } catch (e) { S.error = e.message; }
    S.busy = ''; render();
  }

  function render() {
    if (!root) return;
    const p = panel(); if (p.hidden) return;
    let body = '', foot = '';
    const busy = S.busy ? `<p><span class="spin"></span>${S.busy}</p>` : '';
    const err = S.error === 'APP'
      ? `<div class="err"><b>The Sign Maker app isn't running.</b><br>Double-click <b>start.bat</b> in the shop-sign-maker folder, wait for it to open, then press Try again.</div>
         <label class="f">App address (only if you changed it)</label><div class="row"><input type="text" id="appUrl" placeholder="http://127.0.0.1:8642"><button class="btn sm" id="saveUrl">Use</button></div>`
      : S.error ? `<div class="err">${esc(S.error)}</div>` : '';
    const pageWarn = onProductPage() ? '' : `<div class="warn">Open a product in Wix (Store Products → <b>+ New Product</b> or click a product) to fill it in.</div>`;

    if (view === 'pick') {
      const signs = (currentBatch && currentBatch.signs || []).filter(s => s.model);
      body = `${pageWarn}${err}${busy}
        <label class="f">Model number</label>
        <div class="row"><input type="text" id="model" placeholder="e.g. C92GPX2" spellcheck="false"><button class="btn p" id="fetchModel">Get</button></div>
        ${batches.length ? `<label class="f">…or pick from a batch of signs</label>
        <select id="batch">${batches.map(b => `<option value="${esc(b.id)}" ${currentBatch && currentBatch.id === b.id ? 'selected' : ''}>${esc(b.name)} (${b.count})</option>`).join('')}</select>
        <div class="list">${signs.map((s, i) => `<div class="it" data-sign="${i}"><div class="m">${esc(s.model)} ${s.wix && s.wix.key ? '' : '<span class="muted">· not fetched yet</span>'}</div>
          <div class="t">${esc(s.wix && s.wix.name || s.title || '')}${s.sale ? ' · £' + money(s.sale) : ''} · ${esc(s.condition || '')}</div></div>`).join('') || '<p class="muted" style="padding:10px">No signs in this batch.</p>'}</div>` : (appUrl ? '<p class="muted">No saved batches yet - type a model number above.</p>' : '')}`;
      foot = `<span class="muted grow">${appUrl ? 'Connected to ' + esc(appUrl.replace('http://', '')) : ''}</span><button class="btn" id="retry">${appUrl ? 'Refresh' : 'Try again'}</button>`;
    }

    if (view === 'review' && item) {
      const f = (label, k, v) => `<div><label class="f">${label}</label><input type="text" data-k="${k}" value="${esc(v ?? '')}" spellcheck="false"></div>`;
      body = `${pageWarn}${err}${busy}${item.warnings.map(w => `<div class="warn">⚠ ${esc(w)}</div>`).join('')}
        ${f('Name', 'name', item.name)}
        <div class="two">${f('Price (sale) £', 'sale', money(item.sale))}${f('Strikethrough (RRP) £', 'rrp', money(item.rrp))}
        ${f('SKU', 'sku', item.sku)}${f('Weight (kg)', 'weight', item.weight)}
        ${f('Brand', 'brand', item.brand)}${f('Ribbon', 'ribbon', item.ribbon)}</div>
        ${f('Category', 'category', item.category)}
        <h4>Also fill</h4>
        <label class="chk"><input type="checkbox" data-o="desc" ${S.desc !== false ? 'checked' : ''} ${item.descText ? '' : 'disabled'}> Description ${item.descText ? `<span class="muted">(${item.descText.length} characters)</span>` : '<span class="muted">(none found)</span>'}</label>
        <label class="chk"><input type="checkbox" data-o="specs" ${S.specs !== false ? 'checked' : ''} ${item.specsText ? '' : 'disabled'}> Specifications as an info section</label>
        <label class="chk"><input type="checkbox" data-o="cat" ${S.cat !== false ? 'checked' : ''}> Assign the category</label>
        <p class="muted">Photos come last - you pick them after the fields are filled. Nothing is saved in Wix until you press Wix's <b>Save</b>.</p>`;
      foot = `<button class="btn" id="back">← Back</button><span class="grow"></span><button class="btn p" id="fill" ${onProductPage() ? '' : 'disabled'}>Fill all fields</button>`;
    }

    if (view === 'filling') {
      body = `${busy}${(results || []).map(resRow).join('')}`;
    }

    if (view === 'photos' && item) {
      const sel = item.images.filter(i => i.on);
      const order = new Map(sel.map((im, i) => [im.file, i + 1]));
      body = `${results ? `<h4>Fields</h4>${results.map(resRow).join('')}<p class="muted">Anything marked ⚠ has a Copy button - paste it in by hand.</p>` : ''}
        ${err}${busy}
        <h4>Photos - pick the stock photos to import (${sel.length} of ${item.images.length})</h4>
        <div class="row"><button class="btn sm" id="all">All</button><button class="btn sm" id="none">None</button><span class="muted">Numbers show the order in Wix. The first one is the main photo.</span></div>
        <div class="grid">${item.images.map(im => `<div class="ph ${im.on ? 'on' : ''}" data-img="${esc(im.file)}"><div class="c">${im.on ? '✓' : ''}</div>${im.on ? `<span class="n">${order.get(im.file)}</span>` : ''}
          <img src="${esc(S.thumbs && S.thumbs[im.file] || '')}" alt="">${im.kind === 'energy' ? '<span class="tag">Energy label</span>' : ''}</div>`).join('') || '<p class="muted">No stock photos for this product.</p>'}</div>`;
      foot = `<button class="btn" id="skipPhotos">Skip</button><span class="grow"></span><button class="btn" id="savePhotos" ${sel.length ? '' : 'disabled'}>Save photos</button><button class="btn p" id="importPhotos" ${sel.length && !S.busy ? '' : 'disabled'}>Import ${sel.length} photo${sel.length === 1 ? '' : 's'}</button>`;
      if (!S.thumbsLoading && !S.thumbs) loadThumbs();
    }

    if (view === 'ask') {
      body = `${S.upload ? (S.upload.ok ? `<div class="ok">✓ ${esc(S.upload.note || 'Stock photos imported.')}</div>` : `<div class="err">${esc(S.upload.note)}</div>`) : ''}
        <h4>Leave this open to import real photos?</h4>
        <p>If you've taken your own photos of this appliance (marks, the actual unit), keep the panel open and add them here. You can also check the stock photos first.</p>`;
      foot = `<button class="btn" id="done">No, I'm done</button><span class="grow"></span><button class="btn p" id="keepOpen">Yes, keep it open</button>`;
    }

    if (view === 'real') {
      body = `${S.upload && !S.upload.ok ? `<div class="err">${esc(S.upload.note)}</div>` : S.upload ? `<div class="ok">✓ ${esc(S.upload.note || 'Imported.')}</div>` : ''}${busy}
        <h4>Import your real photos</h4>
        <p class="muted">Take the photos, copy them to this computer, then drop them here or press Choose photos. They go in after the stock photos.</p>
        <div class="drop" id="drop">Drop photos here<br><span class="muted">or click to choose</span></div>
        <input type="file" id="realInput" accept="image/*" multiple hidden>
        ${realFiles.length ? `<div class="grid">${realFiles.map((f, i) => `<div class="ph on" data-real="${i}"><div class="c">✕</div><img src="data:${esc(f.type)};base64,${f.b64}" alt=""></div>`).join('')}</div><p class="muted">Click a photo to remove it.</p>` : ''}`;
      foot = `<button class="btn" id="done">Done - close</button><span class="grow"></span><button class="btn p" id="importReal" ${realFiles.length && !S.busy ? '' : 'disabled'}>Import ${realFiles.length || ''} real photo${realFiles.length === 1 ? '' : 's'}</button>`;
    }

    p.innerHTML = `<div class="hd"><b>Wix Auto-Fill${item && view !== 'pick' ? ' · ' + esc(item.model) : ''}</b>${view !== 'pick' && view !== 'filling' ? '<button id="newItem" title="Another product">↺</button>' : ''}<button id="close" title="Close">✕</button></div>
      <div class="bd">${body}</div>${foot ? `<div class="ft">${foot}</div>` : ''}`;
  }
  function resRow(r, i) {
    const icon = r.pending ? '<span class="spin"></span>' : r.ok ? '✓' : '⚠';
    return `<div class="res"><span class="i">${icon}</span><div class="l"><b>${esc(r.label)}</b>${r.note ? `<div class="n">${esc(r.note)}</div>` : ''}</div>${!r.ok && !r.pending && r.value ? `<button class="btn sm" data-copy="${i}">Copy</button>` : ''}</div>`;
  }

  async function loadThumbs() {
    S.thumbsLoading = true; S.thumbs = {};
    for (const im of item.images) {
      try { const d = await send({ type: 'image', path: im.path }); S.thumbs[im.file] = `data:${d.type};base64,${d.b64}`; } catch { /* keep blank */ }
      if (view === 'photos') render();
    }
    S.thumbsLoading = false;
  }

  async function addReal(fileList) {
    for (const f of [...fileList]) if (/^image\//.test(f.type)) realFiles.push(await readLocal(f));
    render();
  }

  async function onClick(e) {
    const t = e.target.closest ? e.target.closest('button, .it, .ph, .drop, [data-copy]') : e.target;
    if (!t) return;
    const id = t.id;
    if (id === 'close') return closePanel();
    if (id === 'retry') return connect(true);
    if (id === 'saveUrl') { const v = root.getElementById('appUrl').value.trim(); await send({ type: 'setAppUrl', url: v }); return connect(true); }
    if (id === 'fetchModel') { const m = root.getElementById('model').value.trim(); if (m) { const s = (currentBatch && currentBatch.signs || []).find(x => norm(x.model) === norm(m)); choose(s || null, m); } return; }
    if (t.dataset.sign != null) return choose(currentBatch.signs.filter(s => s.model)[+t.dataset.sign]);
    if (id === 'back' || id === 'newItem') { view = 'pick'; item = null; results = null; S.thumbs = null; S.upload = null; realFiles = []; S.error = ''; return render(); }
    if (id === 'fill') return runFill();
    if (t.dataset.copy != null) { const r = results[+t.dataset.copy]; try { await navigator.clipboard.writeText(r.value); t.textContent = 'Copied'; } catch { t.textContent = 'Copy failed'; } return; }
    if (t.dataset.img) { const im = item.images.find(x => x.file === t.dataset.img); im.on = !im.on; return render(); }
    if (id === 'all' || id === 'none') { item.images.forEach(im => (im.on = id === 'all')); return render(); }
    if (id === 'skipPhotos') { S.upload = null; view = 'ask'; return render(); }
    if (id === 'savePhotos') { S.busy = 'Getting photos…'; render(); try { saveFiles(await fetchPhotos(item.images.filter(i => i.on), m => { S.busy = m; render(); })); } catch (er) { S.error = er.message; } S.busy = ''; return render(); }
    if (id === 'importPhotos') return importStock();
    if (id === 'keepOpen') { S.upload = null; view = 'real'; return render(); }
    if (id === 'done') { view = 'pick'; item = null; results = null; S.thumbs = null; S.upload = null; realFiles = []; closePanel(); return; }
    if (id === 'drop') return root.getElementById('realInput').click();
    if (t.dataset.real != null) { realFiles.splice(+t.dataset.real, 1); return render(); }
    if (id === 'importReal') return importReal();
  }
  function onChange(e) {
    const t = e.target;
    if (t.id === 'batch') { (async () => { S.busy = 'Loading batch…'; render(); try { await loadBatch(t.value); } catch (er) { S.error = er.message; } S.busy = ''; render(); })(); }
    if (t.dataset.o) S[t.dataset.o] = t.checked;
    if (t.id === 'realInput') addReal(t.files);
  }
  function onInput(e) {
    const k = e.target.dataset && e.target.dataset.k; if (!k || !item) return;
    const v = e.target.value;
    if (k === 'sale' || k === 'rrp' || k === 'weight') item[k] = num(v);
    else item[k] = k === 'name' ? v.slice(0, 80) : k === 'sku' ? v.slice(0, 40) : v;
  }

  async function runFill() {
    if (!onProductPage()) { S.error = 'Open a Wix product page first.'; return render(); }
    view = 'filling'; results = []; S.error = ''; S.busy = 'Filling in Wix…'; render();
    const final = await fillAll(item, { desc: S.desc !== false && !!item.descText, specs: S.specs !== false && !!item.specsText, cat: S.cat !== false }, (done, label) => {
      results = done.concat([{ label, pending: true }]); S.busy = ''; render();
    });
    results = final; S.busy = '';
    window.scrollTo({ top: 0, behavior: 'smooth' });
    view = 'photos'; render();
    // put the Images box in view, ready for the last step
    setTimeout(() => mediaSection() && mediaSection().scrollIntoView({ block: 'center', behavior: 'smooth' }), 400);
  }

  async function importStock() {
    const sel = item.images.filter(i => i.on);
    if (!sel.length) return;
    S.error = ''; S.busy = 'Getting photos…'; render();
    try {
      const files = await fetchPhotos(sel, m => { S.busy = m; render(); });
      S.upload = await uploadToWix(files, m => { S.busy = m; render(); });
    } catch (e) { S.upload = { ok: false, note: e.message }; }
    S.busy = '';
    if (S.upload && !S.upload.ok) { S.error = S.upload.note; S.upload = null; view = 'photos'; return render(); }
    view = 'ask'; render();
  }
  async function importReal() {
    if (!realFiles.length) return;
    S.busy = 'Sending your photos to Wix…'; S.upload = null; render();
    try { S.upload = await uploadToWix(realFiles, m => { S.busy = m; render(); }); } catch (e) { S.upload = { ok: false, note: e.message }; }
    if (S.upload.ok) realFiles = [];
    S.busy = ''; render();
  }

  /* ---------------- show the button only on product pages (Wix is a single-page app) ---------------- */
  setInterval(() => {
    const on = onProductPage();
    if (on) mount();
    if (!host) return;
    const p = panel();
    root.getElementById('fab').hidden = !on || !p.hidden;
  }, 1000);
  chrome.runtime.onMessage.addListener(msg => {
    if (msg.type === 'togglePanel') { mount(); if (panel().hidden) openPanel(); else closePanel(); }
  });
})();
