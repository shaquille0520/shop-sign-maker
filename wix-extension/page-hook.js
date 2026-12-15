// Runs inside the Wix page itself (MAIN world), in every Wix frame.
// While an upload is "armed" by the extension, the next file-picker Wix tries to open is answered
// with the chosen photos instead of showing Windows' file dialog. When nothing is armed it does nothing.
(() => {
  if (window.__wixFillHook) return;
  window.__wixFillHook = true;
  const TAG = '__wixfill';
  let armed = false;
  let waiting = null; // the <input type=file> Wix opened

  const isFile = el => el instanceof HTMLInputElement && (el.type || '').toLowerCase() === 'file';
  function intercept(el) {
    armed = false;
    waiting = el;
    window.postMessage({ [TAG]: 'toExt', type: 'wantFiles', multiple: !!el.multiple, accept: el.accept || '' }, '*');
  }

  const origClick = HTMLInputElement.prototype.click;
  HTMLInputElement.prototype.click = function () {
    if (armed && isFile(this)) return intercept(this);
    return origClick.apply(this, arguments);
  };
  if (HTMLInputElement.prototype.showPicker) {
    const origPicker = HTMLInputElement.prototype.showPicker;
    HTMLInputElement.prototype.showPicker = function () {
      if (armed && isFile(this)) return intercept(this);
      return origPicker.apply(this, arguments);
    };
  }
  // a click on a <label> or a real <input type=file> that isn't routed through .click()
  document.addEventListener('click', e => {
    if (!armed) return;
    let el = e.target;
    if (el instanceof HTMLLabelElement && el.control) el = el.control;
    if (isFile(el)) { e.preventDefault(); intercept(el); }
  }, true);

  window.addEventListener('message', e => {
    const d = e.data;
    if (e.source !== window || !d || d[TAG] !== 'toPage') return;
    if (d.type === 'armed') armed = !!d.value;
    if (d.type === 'files' && waiting) {
      const input = waiting; waiting = null;
      try {
        const dt = new DataTransfer();
        let list = d.files || [];
        if (!input.multiple) list = list.slice(0, 1);
        list.forEach(f => dt.items.add(f));
        input.files = dt.files;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
        window.postMessage({ [TAG]: 'toExt', type: 'delivered', count: list.length }, '*');
      } catch (err) {
        window.postMessage({ [TAG]: 'toExt', type: 'deliverFailed', error: String(err) }, '*');
      }
    }
  });
})();
