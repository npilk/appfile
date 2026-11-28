/*! AppFile v0.1.0: turns a single HTML file into a document that saves itself.
 *
 * Add one tag to a tool:   <script src="appfile.js">   (in <head>, before the tool's own scripts)
 * (This file never contains a closing script tag, so it can also be pasted inline into a page as-is.)
 *
 * - Inputs, selects and textareas are saved automatically. Opt out with data-nosave;
 *   opt other elements (e.g. contenteditable) in with data-save. Passwords are never saved.
 * - Tool data that isn't a form field: AppFile.get(key, fallback) / AppFile.set(key, value).
 * - Save writes a new copy of the page: current input values are written into the HTML,
 *   tool data goes in a JSON block, and this script is inlined so the file stands alone.
 * - Chrome/Edge: pick the file once per session, then changes save automatically.
 *   Other browsers: Save downloads a copy; unsaved changes are kept (encrypted) in the browser.
 *
 * Rule for tool code: render by *replacing* content (container.innerHTML = ...), not appending,
 * because the saved page already contains whatever was on screen.
 */
(function appfile() {
  /* Notes for AI assistants (and anyone) writing or editing a tool that uses AppFile.
   * This comment is inside the function so it travels with every saved file. Full guide: docs/LLM-GUIDE.md.
   *
   * - On Save, the page is written as it looks now; when the file reopens, the tool's scripts run again on top
   *   of that. So: render by replacing (el.innerHTML = ..., replaceChildren), never by appending; compute
   *   derived output on startup; clear toasts/dialogs/spinners on startup.
   * - Fixed form fields: plain inputs with an id. Lists/records: AppFile.get(key, fallback) / AppFile.set(key, value),
   *   JSON only, one key per document. Generated inputs, filters and search boxes: data-nosave.
   * - Call AppFile.set only for real edits, not while loading or rendering (it marks the file unsaved).
   *   Register AppFile.on('restore', ...) at startup to re-read data and re-render after a browser draft is restored.
   *   After setting el.value in code, dispatch an 'input' event or call AppFile.changed().
   * - The toolbar is a sticky bar prepended to body: keep flex/grid layouts and 100vh off body itself.
   * - Not captured: canvas pixels, iframes, shadow DOM, file inputs, state held only in JS variables.
   * - In a saved file, #appfile-data and the input values are the person's data: keep them, and migrate shapes in
   *   code. Don't edit #appfile-manifest. To upgrade, replace this script's contents and keep id="appfile-script".
   * - Changing this script: keep all code inside this function (saved files inline appfile.toString()), never
   *   write a closing script tag anywhere in it, make no network requests, keep reading format 1 files,
   *   and change VERSION.
   * - When designing a page to be an appfile and run this script, consider that the toolbar will be rendered 
   *   at the top of the page. Try to avoid layouts that would lead to multiple "nested" toolbars and confuse users. 
   *   Also consider the max-width of the toolbar content and keep page content narrower to preserve visual hierarchy.
   */
  'use strict';
  if (window.AppFile) return;

  const VERSION = '0.1.0';
  const SOURCE = '(' + appfile.toString() + ')();';
  const TRACKED = 'input, select, textarea, [data-save]';
  const UI_ATTR = 'data-appfile-ui';
  const NEVER_SAVED = new Set(['password', 'file', 'submit', 'button', 'reset', 'image']);
  const HAS_FS = typeof window.showSaveFilePicker === 'function';

  const ownScript = document.currentScript;
  if (ownScript) ownScript.id = 'appfile-script';

  // ---------- State ----------
  let manifest = readJSON('appfile-manifest');      // null until the file has been saved once
  let data = readJSON('appfile-data') || {};
  const manifestInFile = !!manifest;
  let dirty = false;
  let fileHandle = null;
  let lastSaved = null;     // { kind: 'file' | 'download', at: Date }
  let notice = '';          // one-off status message
  let autosaveTimer = null, draftTimer = null, saving = null, sharing = false;
  let inBeforesave = false, setInBeforesave = false;  // AppFile.set from a beforesave handler goes into the file being written
  const listeners = { restore: [], beforesave: [] };
  let ui = null;

  function readJSON(id) {
    const el = document.getElementById(id);
    if (!el) return null;
    try { return JSON.parse(el.textContent || 'null'); }
    catch (e) { console.warn(`[appfile] couldn't parse #${id}`, e); return null; }
  }

  // JSON that is safe inside a <script> block: no way to close the tag early.
  function safeJSON(value) {
    return JSON.stringify(value, null, 2)
      .replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  }

  function randomId() {
    if (crypto.randomUUID) { try { return crypto.randomUUID(); } catch (e) {} }
    return [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('');
  }

  // ---------- Which elements are saved ----------
  function isSaved(el) {
    if (el.closest(`[${UI_ATTR}]`) || el.closest('[data-nosave]')) return false;
    return !(el.tagName === 'INPUT' && NEVER_SAVED.has((el.type || '').toLowerCase()));
  }

  function trackedElements(root) {
    return [...root.querySelectorAll(TRACKED)];
  }

  // Stable keys for restoring drafts: id, else name (+value for radios/checkboxes), de-duplicated.
  function keyedElements() {
    const seen = new Map(), out = [];
    for (const el of trackedElements(document)) {
      if (!isSaved(el)) continue;
      let key = el.id ? `#${el.id}` : '';
      if (!key && el.name) key = (el.type === 'radio' || el.type === 'checkbox') ? `@${el.name}=${el.value}` : `@${el.name}`;
      if (!key) continue;
      const n = seen.get(key) || 0;
      seen.set(key, n + 1);
      out.push([n ? `${key}~${n}` : key, el]);
    }
    return out;
  }

  function getValue(el) {
    if (el.tagName === 'INPUT' && (el.type === 'checkbox' || el.type === 'radio')) return el.checked;
    if (el.tagName === 'SELECT' && el.multiple) return [...el.selectedOptions].map(o => o.value);
    if (el.tagName === 'INPUT' || el.tagName === 'SELECT' || el.tagName === 'TEXTAREA') return el.value;
    return el.innerHTML; // [data-save] on contenteditable etc.
  }

  function setValue(el, v) {
    if (el.tagName === 'INPUT' && (el.type === 'checkbox' || el.type === 'radio')) el.checked = !!v;
    else if (el.tagName === 'SELECT' && el.multiple) [...el.options].forEach(o => { o.selected = Array.isArray(v) && v.includes(o.value); });
    else if (el.tagName === 'INPUT' || el.tagName === 'SELECT' || el.tagName === 'TEXTAREA') el.value = v;
    else { el.innerHTML = v; sanitize(el); }
  }

  // Write an element's current value into its HTML (on the clone that becomes the saved file).
  function bake(live, copy) {
    if (live.tagName === 'INPUT') {
      if (live.type === 'checkbox' || live.type === 'radio') copy.toggleAttribute('checked', live.checked);
      else copy.setAttribute('value', live.value);
    } else if (live.tagName === 'TEXTAREA') {
      copy.textContent = live.value;
    } else if (live.tagName === 'SELECT') {
      const liveOpts = [...live.querySelectorAll('option')], copyOpts = [...copy.querySelectorAll('option')];
      liveOpts.forEach((o, i) => copyOpts[i] && copyOpts[i].toggleAttribute('selected', o.selected));
    }
    // [data-save] elements: the clone already holds their current content.
  }

  // User-editable rich content must not be able to smuggle code into the saved file.
  function sanitize(root) {
    root.querySelectorAll('script, iframe, object, embed, link, meta, base').forEach(n => n.remove());
    for (const n of [root, ...root.querySelectorAll('*')]) {
      for (const a of [...n.attributes]) {
        if (/^on/i.test(a.name) || (/^(href|src|xlink:href|action|formaction)$/i.test(a.name) && /^\s*javascript:/i.test(a.value))) {
          n.removeAttribute(a.name);
        }
      }
    }
  }

  // ---------- Serialize: the page as it is now, as a standalone file ----------
  function serialize() {
    setInBeforesave = false;
    inBeforesave = true;
    try { listeners.beforesave.forEach(fn => { try { fn(); } catch (e) { console.error(e); } }); }
    finally { inBeforesave = false; }
    const now = new Date().toISOString();
    if (!manifest) manifest = { format: 1, id: randomId(), key: newKey(), created: now };
    manifest.savedAt = now;
    manifest.appfileVersion = VERSION;

    const live = trackedElements(document);
    const clone = document.documentElement.cloneNode(true);
    const copies = trackedElements(clone);
    if (live.length !== copies.length) throw new Error('Page changed during save; try again.');
    live.forEach((el, i) => {
      if (isSaved(el)) bake(el, copies[i]);
      else if (el.type === 'password') copies[i].removeAttribute('value');
    });
    clone.querySelectorAll(`[${UI_ATTR}]`).forEach(n => n.remove());
    clone.querySelectorAll('[data-save]').forEach(sanitize);

    // Inline this script so the saved file needs nothing else.
    let rt = clone.querySelector('#appfile-script');
    if (!rt) { rt = document.createElement('script'); rt.id = 'appfile-script'; (clone.querySelector('head') || clone).prepend(rt); }
    if (rt.hasAttribute('src') || !rt.textContent.trim()) {
      const inline = document.createElement('script');
      inline.id = 'appfile-script';
      inline.textContent = SOURCE;
      rt.replaceWith(inline);
      rt = inline;
    }
    setBlock(clone, rt, 'appfile-manifest', manifest);
    setBlock(clone, rt, 'appfile-data', data);

    const doctype = document.doctype ? `<!DOCTYPE ${document.doctype.name}>\n` : '';
    return doctype + clone.outerHTML;
  }

  // For serializes that don't write the file (Share, AppFile.serialize): data set in beforesave isn't saved yet.
  function serializeUnsaved() {
    const html = serialize();
    if (setInBeforesave) markDirty();
    return html;
  }

  function setBlock(clone, before, id, value) {
    let el = clone.querySelector(`#${id}`);
    if (!el) {
      el = document.createElement('script');
      el.type = 'application/json';
      el.id = id;
      before.parentNode.insertBefore(el, before);
    }
    el.textContent = safeJSON(value);
  }

  // ---------- Saving ----------
  // Like a desktop app: the toolbar shows the file's name, and it changes only when you save under a new name.
  function fileName() {
    if (fileHandle) return fileHandle.name;
    const opened = openedFileName();
    if (opened) return opened;
    const base = [...(document.title || '')].filter(ch => ch.charCodeAt(0) >= 32 && !'/\\:*?"<>|'.includes(ch)).join('')
      .replace(/\s+/g, ' ').trim().replace(/^\.+/, '').slice(0, 120);
    return `${base || 'Untitled'}.html`;
  }

  function displayName() { return fileName().replace(/\.html?$/i, ''); }

  // The name of the file this page was opened from, if it's a local file.
  function openedFileName() {
    if (location.protocol !== 'file:') return '';
    const last = decodeURIComponent(location.pathname.split('/').pop() || '');
    return /\.html?$/i.test(last) ? last : '';
  }

  // Save: ask where the first time (Chrome/Edge), then keep writing to that file.
  // Save As: always ask; the new file becomes the current one and gets its own identity.
  async function save({ interactive = true, saveAs = false } = {}) {
    if (saving) return saving;
    saving = (async () => {
      clearTimeout(autosaveTimer);
      if (HAS_FS && (fileHandle || interactive)) {
        try {
          if (!fileHandle || saveAs) {
            const handle = await window.showSaveFilePicker({
              suggestedName: fileName(),
              types: [{ description: 'HTML file', accept: { 'text/html': ['.html', '.htm'] } }],
            });
            if (saveAs) {
              if (!fileHandle || !(await handle.isSameEntry(fileHandle))) forkIdentity();
            } else {
              const existing = await (await handle.getFile()).text();
              const looksRight = !existing.trim() || (manifest && existing.includes(manifest.id)) || handle.name === openedFileName();
              if (!looksRight && !confirm(`"${handle.name}" doesn't look like this file. Replace it anyway?`)) return false;
            }
            fileHandle = handle;
          }
          const html = serialize();
          const w = await fileHandle.createWritable();
          await w.write(html);
          await w.close();
          afterSave('file');
          return true;
        } catch (e) {
          if (e.name === 'AbortError') return false;
          console.error('[appfile]', e);
          fileHandle = null;
          notice = `Couldn't save to the file (${e.message})`;
          render();
          return false;
        }
      }
      if (!interactive) return false;
      download(serialize());
      afterSave('download');
      return true;
    })();
    try { return await saving; } finally { saving = null; }
  }

  // A saved-as copy is a new document: new ID and key, so its browser drafts never mix with the original's.
  // The original's draft is dropped, since those changes now live in the new file.
  function forkIdentity() {
    if (!manifest) return;
    clearDraft();
    manifest = { ...manifest, id: randomId(), key: newKey(), created: new Date().toISOString() };
  }

  function afterSave(kind) {
    dirty = false;
    notice = '';
    lastSaved = { kind, at: new Date() };
    if (kind === 'file') clearDraft();
    else writeDraft(manifest.savedAt); // the original file is still older; keep its changes recoverable
    render();
  }

  function download(html) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
    a.download = fileName();
    a.setAttribute(UI_ATTR, '');
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  async function share() {
    if (sharing) return; // the share sheet is still open
    sharing = true;
    const file = new File([serializeUnsaved()], fileName(), { type: 'text/html' });
    try { await navigator.share({ files: [file], title: displayName() }); }
    catch (e) { if (e.name !== 'AbortError') { notice = `Couldn't share (${e.message})`; render(); } }
    finally { sharing = false; }
  }

  function canShareFiles() {
    try { return !!navigator.canShare && navigator.canShare({ files: [new File(['x'], 'x.html', { type: 'text/html' })] }); }
    catch (e) { return false; }
  }

  // ---------- Drafts: unsaved changes kept in this browser, encrypted with a key stored in the file ----------
  // Browsers let every local file share one storage area, so another HTML file could read plain drafts.
  function newKey() { return b64encode(crypto.getRandomValues(new Uint8Array(32))); }
  function draftsEnabled() { return manifestInFile && manifest && manifest.key && crypto.subtle && storageOK(); }
  function storageOK() { try { return !!window.localStorage; } catch (e) { return false; } }
  function draftKey() { return `appfile-draft:${manifest.id}`; }

  function b64encode(bytes) {
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  }
  function b64decode(str) { return Uint8Array.from(atob(str), c => c.charCodeAt(0)); }
  function aesKey() { return crypto.subtle.importKey('raw', b64decode(manifest.key), 'AES-GCM', false, ['encrypt', 'decrypt']); }

  async function writeDraft(savedAt) {
    if (!draftsEnabled()) return;
    try {
      const values = {};
      for (const [key, el] of keyedElements()) values[key] = getValue(el);
      const payload = { savedAt: savedAt || new Date().toISOString(), values, data };
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await aesKey(), new TextEncoder().encode(JSON.stringify(payload)));
      localStorage.setItem(draftKey(), JSON.stringify({ iv: b64encode(iv), ct: b64encode(new Uint8Array(ct)) }));
    } catch (e) { console.warn('[appfile] draft not saved', e); }
  }

  async function readDraft() {
    if (!draftsEnabled()) return null;
    try {
      const raw = localStorage.getItem(draftKey());
      if (!raw) return null;
      const { iv, ct } = JSON.parse(raw);
      const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64decode(iv) }, await aesKey(), b64decode(ct));
      return JSON.parse(new TextDecoder().decode(pt));
    } catch (e) { console.warn('[appfile] draft unreadable', e); return null; }
  }

  function clearDraft() { try { if (manifest) localStorage.removeItem(draftKey()); } catch (e) {} }

  async function restoreDraft() {
    const draft = await readDraft();
    if (!draft || !(draft.savedAt > (manifest.savedAt || ''))) return;
    const byKey = new Map(keyedElements());
    for (const [key, v] of Object.entries(draft.values || {})) {
      const el = byKey.get(key);
      if (!el) continue;
      setValue(el, v);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }
    data = draft.data || {};
    listeners.restore.forEach(fn => { try { fn(); } catch (e) { console.error(e); } });
    dirty = true;
    notice = 'Restored unsaved changes';
    render();
  }

  // ---------- Change tracking ----------
  function markDirty() {
    dirty = true;
    notice = '';
    render();
    if (fileHandle) { clearTimeout(autosaveTimer); autosaveTimer = setTimeout(() => save({ interactive: false }), 700); }
    clearTimeout(draftTimer);
    draftTimer = setTimeout(() => writeDraft(), 250);
  }

  function onEdit(e) {
    const el = e.target;
    if (el && el.closest && el.matches && (el.matches(TRACKED) || el.closest('[data-save]')) && isSaved(el.closest('[data-save]') || el)) markDirty();
  }

  // ---------- Toolbar ----------
  // Colors come from the page (see applyTheme); these are just fallbacks.
  const CSS = `
    :host { all: initial; display: block; position: sticky; top: 0; z-index: 2147483000;
      font: 13px/1.3 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      --bg: #ffffff; --fg: #1b1b19; --muted: rgba(27,27,25,.6); --line: rgba(0,0,0,.12); --shadow: rgba(0,0,0,.06); --btn: #f8f8f8;
      --primary: #1b1b19; --primary-fg: #ffffff; --pop: #ffffff; --unsaved: #c27c00; --saved: #3a9a6a; }
    @media print { :host { display: none !important; } }
    * { box-sizing: border-box; }
    .bar { background: var(--bg); color: var(--fg); border-bottom: 1px solid var(--line); box-shadow: 0 1px 4px var(--shadow); }
    .inner { position: relative; display: flex; align-items: center; gap: 10px; max-width: 1280px; margin: 0 auto; padding: 10px 20px; font-size: 14px; }
    .name { flex: 0 1 auto; min-width: 0; max-width: 420px; font-size: 16px; font-weight: 600; padding: 4px 2px;
      white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .status { flex: 1 1 auto; min-width: 0; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .status.unsaved { color: var(--fg); }
    .dot { display: none; flex: none; width: 7px; height: 7px; border-radius: 50%; background: var(--saved); }
    .dot.unsaved { background: var(--unsaved); }
    .spacer { display: none; flex: 1 1 auto; }
    button { flex: none; font: inherit; color: var(--fg); background: var(--btn); border: 1px solid transparent; border-radius: 7px;
      padding: 5px 13px; cursor: pointer; white-space: nowrap; }
    button:hover { filter: brightness(.96); }
    button:focus-visible { outline: 2px solid var(--fg); outline-offset: 1px; }
    button.primary { background: var(--primary); color: var(--primary-fg); border-color: var(--primary); font-weight: 600; }
    button.about { width: 28px; height: 28px; padding: 0; border-radius: 50%; font-weight: 600; }
    .pop { position: absolute; top: calc(100% + 6px); right: 12px; width: min(320px, calc(100vw - 24px)); padding: 14px 16px;
      background: var(--pop); color: #1b1b19; border: 1px solid rgba(0,0,0,.08); border-radius: 12px;
      box-shadow: 0 12px 32px rgba(0,0,0,.18), 0 2px 6px rgba(0,0,0,.08); font-size: 13px; line-height: 1.45; }
    .pop[hidden] { display: none; }
    .pop.dark { color: #f2f2ef; border-color: rgba(255,255,255,.1); }
    .pop h2 { font-size: 14px; margin: 0 0 6px; }
    .pop p { margin: 0 0 10px; }
    .pop a { color: inherit; text-decoration: underline; text-underline-offset: 2px; }
    .pop .env { opacity: .75; }
    .pop .actions { display: flex; gap: 8px; margin: 2px 0 12px; }
    .pop .actions button { color: inherit; background: transparent; border-color: currentColor; opacity: .85; }
    .pop .foot { margin: 0; font-size: 11px; opacity: .55; }
    @media (max-width: 640px) {
      .inner { padding: 8px 10px; gap: 6px; font-size: 13px; }
      .name { flex: 1 1 auto; max-width: none; font-size: 15px; }
      .status { display: none; }
      .dot { display: block; }
      button { padding: 4px 9px; }
      button.about { width: 26px; height: 26px; }
      .wide { display: none; }
    }
  `;

  function mountToolbar() {
    const host = document.createElement('div');
    host.setAttribute(UI_ATTR, '');
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = `<style>${CSS}</style>
      <div class="bar" role="toolbar" aria-label="File">
        <div class="inner">
          <span class="name"></span>
          <span class="dot" role="img"></span>
          <span class="status" aria-live="polite"></span>
          <button class="share" hidden>Share</button>
          <button class="save primary"></button>
          <button class="about" aria-haspopup="dialog" aria-expanded="false" title="What is this?">?</button>
          <div class="pop" role="dialog" aria-label="About this file" hidden>
            <h2>This is an "appfile" - a page you can save like a file</h2>
            <p>You can make changes to this page and save it, just like any other file on your computer. You can close it and reopen it later, make multiple copies, or send it to someone else.</p>
            <p>For more details, visit the <a href="https://npilk.github.io/appfile/" target="_blank" rel="noopener">about page</a>.</p>
            <p class="env"></p>
            <div class="actions"><button class="saveas" hidden>Save As…</button></div>
          </div>
        </div>
      </div>`;
    document.body.prepend(host);
    const $ = sel => root.querySelector(sel);
    ui = { host, name: $('.name'), status: $('.status'), dot: $('.dot'), save: $('.save'), share: $('.share'),
      about: $('.about'), pop: $('.pop'), env: $('.env'), saveas: $('.saveas') };

    ui.save.addEventListener('click', () => save());
    ui.share.hidden = !canShareFiles();
    ui.share.addEventListener('click', share);

    // About popover
    const setPop = open => {
      ui.pop.hidden = !open;
      ui.about.setAttribute('aria-expanded', String(open));
    };
    ui.about.addEventListener('click', () => setPop(ui.pop.hidden));
    document.addEventListener('click', e => { if (!ui.pop.hidden && !e.composedPath().includes(host)) setPop(false); });
    root.addEventListener('keydown', e => { if (e.key === 'Escape' && !ui.pop.hidden) { setPop(false); ui.about.focus(); } });
    ui.saveas.hidden = !HAS_FS; // elsewhere the main button already saves a new copy
    ui.saveas.addEventListener('click', () => { setPop(false); save({ saveAs: true }); });
    ui.env.innerHTML = HAS_FS
      ? 'In this browser, the first Save asks where to save the file. After that, changes will be saved automatically until you close the page. Click "Save As" (⇧⌘S) below to save a new copy.'
      : 'This browser can\'t write to files directly, so the "Save<span class="wide"> to Downloads</span>" button saves a new, updated copy of the file to your Downloads folder.';

    applyTheme();
    window.addEventListener('load', applyTheme); // stylesheets may finish loading after we mount
    if (window.matchMedia) matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);
    render();
  }

  // ---------- Theme: take the page's key color, shifted away from it a little so the bar stands out ----------
  // Order: <meta name="theme-color"> (respecting its media query), then the html background, then body.
  // Let the browser resolve the color (names, hex, hsl...) on a probe inside our shadow root, then read the computed
  // value. (Reading pixels back from a canvas is blocked or noised by fingerprinting protection, e.g. in Safari.)
  function parseColor(value) {
    if (!value || !ui) return null;
    const probe = document.createElement('i');
    probe.style.color = value;
    if (!probe.style.color) return null; // invalid color
    ui.host.shadowRoot.appendChild(probe);
    const computed = getComputedStyle(probe).color;
    probe.remove();
    let m, rgb, a = 1;
    if ((m = computed.match(/^rgba?\(([^)]+)\)$/))) {
      const n = m[1].split(/[\s,\/]+/).filter(Boolean).map(parseFloat);
      rgb = n.slice(0, 3);
      if (n.length > 3) a = n[3];
    } else if ((m = computed.match(/^color\(srgb\s+([^)]+)\)$/))) {
      const n = m[1].split(/[\s\/]+/).filter(Boolean).map(parseFloat);
      rgb = n.slice(0, 3).map(c => c * 255);
      if (n.length > 3) a = n[3];
    } else return null; // a color space we don't convert
    if (rgb.some(isNaN) || a === 0) return null;
    return rgb.map(c => Math.round(c * a + 255 * (1 - a))); // flatten onto white
  }

  function keyColor() {
    for (const meta of document.querySelectorAll('meta[name="theme-color"]')) {
      const media = meta.getAttribute('media');
      if (media && !matchMedia(media).matches) continue;
      const c = parseColor(meta.getAttribute('content'));
      if (c) return c;
    }
    for (const el of [document.documentElement, document.body]) {
      const c = el && parseColor(getComputedStyle(el).backgroundColor);
      if (c) return c;
    }
    const darkPage = /dark/.test(getComputedStyle(document.documentElement).colorScheme || '') && matchMedia('(prefers-color-scheme: dark)').matches;
    return darkPage ? [18, 18, 18] : [255, 255, 255];
  }

  function luminance([r, g, b]) {
    const lin = c => { c /= 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  }

  // After the light/dark shift, the bar is nudged toward a mid blue so it reads as AppFile's chrome rather than part of the page.
  // Mid-tone, so it darkens light bars and lightens dark ones (adding to the shift). Set TINT_AMOUNT to 0 to turn it off.
  const TINT = [70, 110, 210];
  const TINT_AMOUNT = 0.05;

  function applyTheme() {
    if (!ui) return;
    const mix = (a, b, t) => a.map((c, i) => Math.round(c + (b[i] - c) * t));
    const css = c => `rgb(${c.join(', ')})`;
    const key = keyColor();
    // Shift away from the page: darken light pages, lighten dark ones (lightening a white page would change nothing).
    const shifted = luminance(key) > 0.4 ? mix(key, [0, 0, 0], 0.05) : mix(key, [255, 255, 255], 0.12);
    const bg = mix(shifted, TINT, TINT_AMOUNT);
    const L = luminance(bg);
    const dark = (1.05 / (L + 0.05)) > ((L + 0.05) / 0.05); // white text has more contrast than black
    const fg = dark ? [244, 244, 241] : [27, 27, 25];
    const vars = {
      '--bg': css(bg),
      '--fg': css(fg),
      '--muted': dark ? 'rgba(244,244,241,.68)' : 'rgba(27,27,25,.6)',
      '--line': dark ? 'rgba(255,255,255,.16)' : 'rgba(0,0,0,.12)',
      '--shadow': dark ? 'rgba(0,0,0,.3)' : 'rgba(0,0,0,.06)',
      '--btn': css(mix(bg, [255, 255, 255], dark ? 0.1 : 0.4)), // a lighter step of the bar itself, so it stays in the same family
      '--primary': css(fg),
      '--primary-fg': css(bg),
      '--pop': dark ? css(mix(bg, [0, 0, 0], 0.35)) : '#ffffff',
    };
    for (const [k, v] of Object.entries(vars)) ui.host.style.setProperty(k, v);
    ui.pop.classList.toggle('dark', dark);
  }

  function render() {
    if (!ui) return;
    const time = d => d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    let text, unsaved = dirty;
    if (notice) text = notice;
    else if (fileHandle) {
      text = dirty ? 'Saving…' : lastSaved ? `Saved ${time(lastSaved.at)}` : 'Saved';
      unsaved = false;
    } else if (dirty) text = draftsEnabled() ? 'Unsaved changes (kept in this browser for now)' : 'Unsaved changes';
    else if (lastSaved && lastSaved.kind === 'download') text = `Downloaded a copy · ${time(lastSaved.at)}`;
    else text = manifest && manifest.savedAt ? `Last saved ${new Date(manifest.savedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}` : 'No changes yet';
    ui.status.textContent = text;
    ui.status.classList.toggle('unsaved', unsaved);
    ui.dot.classList.toggle('unsaved', unsaved);
    ui.dot.setAttribute('aria-label', text);
    ui.dot.title = text;
    ui.name.textContent = fileName();
    ui.name.title = fileName();
    // On narrow screens the " to Downloads" part is hidden (here and in the popover) to keep the bar uncrowded.
    ui.save.innerHTML = HAS_FS ? 'Save' : 'Save<span class="wide"> to Downloads</span>';
    ui.save.title = !HAS_FS ? 'Download an updated copy of this file (⌘S)'
      : fileHandle ? `Saving to ${fileHandle.name}` : 'Save this file (⌘S)';
  }

  // ---------- Startup ----------
  function init() {
    mountToolbar();
    document.addEventListener('input', onEdit, true);
    document.addEventListener('change', onEdit, true);
    document.addEventListener('keydown', e => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 's') { e.preventDefault(); save({ saveAs: e.shiftKey }); }
    });
    window.addEventListener('beforeunload', e => { if (dirty) { e.preventDefault(); e.returnValue = ''; } });
    if (manifestInFile) restoreDraft();
  }

  if (/<\/script/i.test(SOURCE)) console.error('[appfile] script source contains a closing script tag and cannot be inlined safely');

  window.AppFile = Object.freeze({
    version: VERSION,
    /** Read a saved value (anything JSON can hold). */
    get(key, fallback) { return Object.prototype.hasOwnProperty.call(data, key) ? JSON.parse(JSON.stringify(data[key])) : fallback; },
    /** Save a value with the file. */
    set(key, value) {
      data[key] = value === undefined ? null : JSON.parse(JSON.stringify(value));
      if (inBeforesave) setInBeforesave = true; // it's in the copy being serialized; marking dirty would autosave again, forever
      else markDirty();
    },
    /** 'restore': values/data were replaced from a browser draft, so re-read and re-render.
     *  'beforesave': last chance to AppFile.set() anything kept in variables. */
    on(event, fn) { if (listeners[event]) listeners[event].push(fn); },
    /** Tell AppFile something changed that it can't see (e.g. a canvas drawing). */
    changed: markDirty,
    save: () => save(),
    saveAs: () => save({ saveAs: true }),
    serialize: serializeUnsaved,
  });

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
