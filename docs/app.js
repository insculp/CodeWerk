"use strict";
(() => {
/* ---------- Helfer ---------- */
const $ = id => document.getElementById(id);
const el = (t, c, ...k) => { const e = document.createElement(t); if (c) e.className = c; e.append(...k.filter(x => x != null)); return e; };
const ico = n => el("span", "codicon codicon-" + n);
const ib = (n, title, fn) => { const b = el("button", "ib codicon codicon-" + n); b.title = title; b.setAttribute("aria-label", title); b.onclick = e => { e.stopPropagation(); fn(e); }; return b; };
const base = p => p.slice(p.lastIndexOf("/") + 1);
const dirOf = p => { const d = p.slice(0, p.lastIndexOf("/")); return /^[A-Za-z]:$/.test(d) || d === "" ? d + "/" : d; };
const join = (d, n) => d.endsWith("/") ? d + n : d + "/" + n;
const ext = p => (/\.([^./]+)$/.exec(p) || [, ""])[1].toLowerCase();
const store = { get(k, f) { try { return JSON.parse(localStorage.getItem("cw." + k)) ?? f; } catch { return f; } }, set(k, v) { try { localStorage.setItem("cw." + k, JSON.stringify(v)); } catch {} } };
const SKIP = new Set(["node_modules", ".git", ".svn", ".hg", "__pycache__"]);
const fmtKey = k => k.replace("Ctrl", "Strg").replace("Shift", "Umschalt");

const cfg = { theme: "dark", fontSize: 14, tabSize: 4, insertSpaces: true, wordWrap: "off", minimap: true, autoSave: false, formatOnSave: false, whitespace: "selection", shell: "powershell", ...store.get("cfg", {}) };
let sys = null, root = null, prov = null, gitInfo = null;

function toast(msg, err) {
  const t = el("div", "toast", el("span", "codicon " + (err ? "codicon-error e" : "codicon-info i")), el("div", "", String(msg)));
  t.append(ib("close", "Schließen", () => t.remove()));
  $("toasts").append(t); setTimeout(() => t.remove(), err ? 12000 : 5000);
}
const oops = e => { if (e?.name !== "AbortError") toast(e?.message || e, true); };
function ask(text, buttons) {
  return new Promise(ok => {
    const bt = el("div", "bt"), done = v => { $("modal").hidden = true; removeEventListener("keydown", esc, true); ok(v); };
    const esc = e => { if (e.key === "Escape") { e.stopPropagation(); done(null); } };
    buttons.forEach(([l, v], i) => { const b = el("button", i ? "s" : "", l); b.onclick = () => done(v); bt.append(b); });
    $("mBox").replaceChildren(el("div", "", text), bt); $("modal").hidden = false; setTimeout(() => bt.firstChild.focus()); addEventListener("keydown", esc, true);
  });
}

/* ---------- Dateizugriff: lokaler Helfer oder Browser ---------- */
async function call(url, opt = {}) {
  const r = await fetch(url, { ...opt, headers: { "X-CodeWerk": "1" } });
  if (!r.ok) { const e = new Error((await r.text()).trim() || r.statusText); e.status = r.status; if (r.status === 409) e.message = "Name existiert bereits"; throw e; }
  return r;
}
const post = async (url, b) => (await call(url, { method: "POST", body: JSON.stringify(b) })).json();
const op = (o, path, to) => post("/api/fs", { op: o, path, to });
const Local = {
  kind: "local", list: p => op("list", p), files: () => op("files", root), stat: async p => (await op("stat", p)).mtime,
  async read(p) { const r = await call("/api/file?path=" + encodeURIComponent(p)); return { bytes: new Uint8Array(await r.arrayBuffer()), mtime: r.headers.get("X-Mtime") }; },
  async write(p, b, mt) { return (await (await call(`/api/file?path=${encodeURIComponent(p)}&mtime=${mt || ""}`, { method: "PUT", body: b })).json()).mtime; },
  mkdir: p => op("mkdir", p), create: p => op("create", p), rename: (a, b) => op("rename", a, b), del: p => op("delete", p),
  search: q => post("/api/search", { path: root, ...q })
};
let rootHandle = null;
const Browser = {
  kind: "browser",
  async dir(p, create) { let h = rootHandle; for (const s of p.split("/").slice(2)) if (s) h = await h.getDirectoryHandle(s, { create }); return h; },
  async file(p, create) { return (await this.dir(dirOf(p))).getFileHandle(base(p), { create }); },
  async list(p) { const o = []; for await (const [name, h] of await this.dir(p)) o.push({ name, dir: h.kind === "directory" }); return o; },
  async files() { const o = []; const walk = async (h, p) => { for await (const [n, c] of h) { if (o.length > 20000) return; if (c.kind === "file") o.push(p + "/" + n); else if (!SKIP.has(n)) await walk(c, p + "/" + n); } }; await walk(rootHandle, root); return o; },
  async stat(p) { try { return String((await (await this.file(p)).getFile()).lastModified); } catch { return ""; } },
  async read(p) { const f = await (await this.file(p)).getFile(); return { bytes: new Uint8Array(await f.arrayBuffer()), mtime: String(f.lastModified) }; },
  async write(p, b, mt) { if (mt && await this.stat(p) !== mt) { const e = new Error("changed"); e.status = 412; throw e; } const w = await (await this.file(p, true)).createWritable(); await w.write(b); await w.close(); return this.stat(p); },
  async exists(p) { const d = await this.dir(dirOf(p)); for (const f of ["getFileHandle", "getDirectoryHandle"]) try { await d[f](base(p)); return true; } catch (e) { if (e.name === "TypeMismatchError") return true; } return false; },
  async mkdir(p) { if (await this.exists(p)) throw new Error("Name existiert bereits"); await this.dir(p, true); },
  async create(p) { if (await this.exists(p)) throw new Error("Name existiert bereits"); await this.file(p, true); },
  async rename(a, b) {
    if (await this.exists(b)) throw new Error("Name existiert bereits");
    const copy = async (h, to) => { if (h.kind === "file") { const w = await (await this.file(to, true)).createWritable(); await w.write(await h.getFile()); await w.close(); } else { await this.dir(to, true); for await (const [n, c] of h) await copy(c, to + "/" + n); } };
    const d = await this.dir(dirOf(a)); let h; try { h = await d.getFileHandle(base(a)); } catch { h = await d.getDirectoryHandle(base(a)); }
    await copy(h, b); await this.del(a);
  },
  async del(p) { await (await this.dir(dirOf(p))).removeEntry(base(p), { recursive: true }); },
  async search(q) {
    const files = []; let total = 0;
    for (const p of await this.files()) {
      const f = await (await this.file(p)).getFile(); if (f.size > 4e6) continue;
      const t = await f.text(); if (t.includes("\0")) continue;
      const hits = []; t.split(/\r?\n/).forEach((l, i) => { if (l.length < 20000) for (const m of l.matchAll(makeRe(q))) if (m[0]) hits.push({ line: i + 1, col: m.index + 1, len: m[0].length, text: l }); });
      if (hits.length) { files.push({ path: p, hits }); total += hits.length; } if (total >= 5000) break;
    }
    return { files, total, capped: total >= 5000 };
  }
};
function makeRe(q) { let s = q.regex ? q.text : q.text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); if (q.word) s = `\\b(?:${s})\\b`; return new RegExp(s, q.case ? "gu" : "giu"); }
const idb = () => new Promise((ok, no) => { const r = indexedDB.open("codewerk", 1); r.onupgradeneeded = () => r.result.createObjectStore("h"); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
const idbDo = async (m, f) => { const d = await idb(); return new Promise((ok, no) => { const r = f(d.transaction("h", m).objectStore("h")); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); }); };

/* ---------- Einzelne Dateien ohne Ordner ---------- */
const loose = new Map(); let looseNo = 0;
const io = {
  async read(p) { const h = loose.get(p); if (!h) return prov.read(p); const f = await h.getFile(); return { bytes: new Uint8Array(await f.arrayBuffer()), mtime: String(f.lastModified) }; },
  async stat(p) { const h = loose.get(p); if (!h) return prov ? prov.stat(p) : ""; try { return String((await h.getFile()).lastModified); } catch { return ""; } },
  async write(p, b, mt) {
    const h = loose.get(p); if (!h) return prov.write(p, b, mt);
    if (await h.queryPermission?.({ mode: "readwrite" }) === "prompt" && await h.requestPermission({ mode: "readwrite" }) !== "granted") throw new Error("Ohne Schreibzugriff kann die Datei nicht gespeichert werden.");
    if (mt && await this.stat(p) !== mt) { const e = new Error("changed"); e.status = 412; throw e; }
    const w = await h.createWritable(); await w.write(b); await w.close(); return this.stat(p);
  }
};
async function openLoose(h) {
  for (const [p, x] of loose) if (await x.isSameEntry(h)) return openFile(p, { keep: true });
  const p = `/~datei/${++looseNo}/${h.name}`; loose.set(p, h); await openFile(p, { keep: true });
}
async function openFiles() {
  if (!window.showOpenFilePicker) return toast("Dieser Browser kann keine Dateien öffnen. Nimm Chrome oder Edge.", true);
  try { for (const h of await showOpenFilePicker({ multiple: true })) await openLoose(h); } catch (e) { oops(e); }
}

/* ---------- Dateisymbole ---------- */
const FI = { js: ["JS", "#cbcb41"], mjs: ["JS", "#cbcb41"], cjs: ["JS", "#cbcb41"], jsx: ["⚛", "#519aba"], ts: ["TS", "#519aba"], tsx: ["⚛", "#519aba"], json: ["{}", "#cbcb41"], html: ["<>", "#e37933"], htm: ["<>", "#e37933"], xml: ["<>", "#8dc149"], css: ["#", "#519aba"], scss: ["#", "#f55385"], less: ["#", "#519aba"], py: ["PY", "#519aba"], go: ["GO", "#519aba"], java: ["J", "#cc3e44"], c: ["C", "#519aba"], h: ["H", "#a074c4"], cpp: ["C+", "#519aba"], cs: ["C#", "#519aba"], php: ["P", "#a074c4"], rb: ["RB", "#cc3e44"], rs: ["RS", "#9a9a9a"], sh: [">_", "#8dc149"], bat: [">_", "#519aba"], cmd: [">_", "#519aba"], ps1: [">_", "#519aba"], sql: ["S", "#f55385"], yml: ["!", "#a074c4"], yaml: ["!", "#a074c4"], md: ["M↓", "#519aba"], svg: ["◈", "#a074c4"], txt: ["≡", "#9a9a9a"] };
const IMG = /\.(png|jpe?g|gif|webp|bmp|ico|avif)$/i;
function fileIcon(n) { if (IMG.test(n)) { const i = ico("file-media"); i.classList.add("fi"); i.style.color = "#a074c4"; return i; } const f = FI[ext(n)]; if (!f) { const i = ico("file"); i.classList.add("fi"); return i; } const s = el("span", "fi", f[0]); s.style.color = f[1]; return s; }

/* ---------- Editor-Gruppen ---------- */
// Dokumente teilen sich ein Modell über alle Gruppen
const docs = new Map();       // path -> {path, model, savedV, mtime, bom, ro, untitled}
let groups = [], cur = null, untitled = 0;
const active = () => cur?.tabs.find(t => t.id === cur.on);
const activeDoc = () => docs.get(active()?.path);
const dirty = d => d && !d.ro && d.model.getAlternativeVersionId() !== d.savedV;
const edOpts = () => ({ fontSize: cfg.fontSize, wordWrap: cfg.wordWrap, minimap: { enabled: cfg.minimap }, renderWhitespace: cfg.whitespace });

function newGroup(after) {
  const g = { tabs: [], on: null, el: el("div", "group"), bar: el("div", "tabs"), acts: el("div", "acts"), crumbs: el("div", "crumbs"), view: el("div", "view"), mon: el("div", "mon"), custom: el("div", "custom"), states: new Map() };
  g.water = el("div", "water"); g.view.append(g.mon, g.custom, g.water);
  const im = el("img"); im.src = "icon-512.png"; im.alt = "";
  const tb = el("table"); for (const c of ["palette", "quickOpen", "openFile", "openFolder", "toggleTerm"]) { const r = el("tr", "", el("td", "", CMD[c][0].replace(/^.*?: /, "")), el("td", "", el("kbd", "", fmtKey(CMD[c][2] || "")))); tb.append(r); }
  g.water.append(im, tb);
  g.el.append(el("div", "tabbar", g.bar, g.acts), g.crumbs, g.view);
  g.ed = monaco.editor.create(g.mon, { model: null, automaticLayout: true, theme: monaco.editor.getTheme?.(), fontFamily: "Consolas, 'Courier New', monospace", scrollBeyondLastLine: true, smoothScrolling: false, contextmenu: true, fixedOverflowWidgets: true, ...edOpts() });
  g.ed.onDidFocusEditorText(() => focusGroup(g)); g.ed.onDidChangeCursorPosition(status); g.ed.onDidChangeCursorSelection(status);
  g.el.addEventListener("mousedown", () => focusGroup(g), true);
  g.bar.addEventListener("wheel", e => { g.bar.scrollLeft += e.deltaY; }, { passive: true });
  g.bar.ondblclick = e => { if (e.target === g.bar) newFile(); };
  if (after) { groups.splice(groups.indexOf(after) + 1, 0, g); after.el.after(g.el); } else { groups.push(g); $("groups").append(g.el); }
  paintGroup(g); return g;
}
function focusGroup(g) { if (cur === g) return; cur = g; groups.forEach(x => x.el.classList.toggle("focus", x === g)); status(); title(); }

function activate(g, id) {
  const old = g.tabs.find(t => t.id === g.on);
  if (old?.kind === "file") g.states.set(old.id, g.ed.saveViewState());
  g.on = id; paintGroup(g); focusGroup(g);
  const t = g.tabs.find(t => t.id === id);
  g.diff?.dispose(); g.diff = null; g.custom.replaceChildren(); g.orig?.dispose(); g.orig = null;
  g.mon.hidden = t?.kind !== "file"; g.custom.hidden = !t || t.kind === "file";
  if (!t) g.ed.setModel(null);
  else if (t.kind === "file") {
    const d = docs.get(t.path);
    g.ed.setModel(d.model); g.ed.updateOptions({ readOnly: !!d.ro }); const s = g.states.get(id); if (s) g.ed.restoreViewState(s); g.ed.focus();
  } else t.render(g.custom, g);
  status(); title(); session(); if (view === "explorer") paintTree();
}
function paintGroup(g) {
  g.el.classList.toggle("focus", g === cur); g.water.hidden = g.tabs.length > 0;
  g.bar.replaceChildren(...g.tabs.map(t => {
    const d = docs.get(t.path), e = el("div", "tab" + (t.id === g.on ? " on" : "") + (t.preview ? " prev" : "") + (t.kind === "file" && dirty(d) ? " dirty" : ""), t.kind === "file" ? fileIcon(t.title) : ico(t.icon || "file"), el("span", "nm", t.title), ib("close", "Schließen (Strg+W)", () => closeTab(g, t.id)));
    e.lastChild.classList.add("x"); e.title = t.path || t.title; e.draggable = true;
    e.onmousedown = ev => { if (ev.button === 1) { ev.preventDefault(); closeTab(g, t.id); } else if (ev.button === 0 && !ev.target.closest(".x") && g.on !== t.id) setTimeout(() => activate(g, t.id)); };
    e.ondblclick = () => { t.preview = false; paintGroup(g); };
    e.ondragstart = ev => { drag = { g, t }; ev.dataTransfer.setData("text/plain", t.title); };
    e.ondragover = ev => { if (drag) ev.preventDefault(); };
    e.ondrop = ev => { ev.preventDefault(); ev.stopPropagation(); moveTab(g, g.tabs.indexOf(t)); };
    e.oncontextmenu = ev => popup(ev, [["Schließen", () => closeTab(g, t.id), "Ctrl+W"], ["Andere schließen", () => closeMany(g, g.tabs.filter(x => x !== t))], ["Alle schließen", () => closeMany(g, [...g.tabs])], 0, ...(t.path && !d?.untitled && !loose.has(t.path) ? [["Pfad kopieren", () => copy(t.path)], ["Im Explorer anzeigen", () => reveal(t.path)], 0] : []), ["Rechts teilen", () => { activate(g, t.id); split(); }]]);
    return e;
  }));
  g.bar.ondragover = ev => { if (drag) ev.preventDefault(); }; g.bar.ondrop = ev => { ev.preventDefault(); moveTab(g, g.tabs.length); };
  const a = g.tabs.find(t => t.id === g.on); g.acts.replaceChildren();
  if (a?.kind === "file") { const x = ext(a.path); if (/^(html?|md|svg)$/.test(x)) g.acts.append(ib("open-preview", "Vorschau", () => { focusGroup(g); openPreview(); })); if (sys && RUN[x]) g.acts.append(ib("play", "Datei ausführen (F5)", () => { focusGroup(g); run(); })); }
  if (a) g.acts.append(ib("split-horizontal", "Rechts teilen (Strg+\\)", () => { focusGroup(g); split(); }));
  g.crumbs.hidden = !(a?.kind === "file"); if (a?.kind === "file") {
    const rel = root && a.path.startsWith(root) ? a.path.slice(root.length).replace(/^\//, "") : a.title;
    g.crumbs.replaceChildren(...rel.split("/").flatMap((s, i) => i ? [ico("chevron-right"), s] : [s]));
  }
  g.bar.querySelector(".on")?.scrollIntoView({ block: "nearest", inline: "nearest" });
}
let drag = null;
function moveTab(g, at) {
  if (!drag) return; const { g: from, t } = drag; drag = null;
  if (from === g) { const i = g.tabs.indexOf(t); g.tabs.splice(i, 1); g.tabs.splice(at > i ? at - 1 : at, 0, t); activate(g, t.id); return; }
  if (!g.tabs.some(x => x.id === t.id)) g.tabs.splice(at, 0, t);
  activate(g, t.id); dropTab(from, t.id);
}
const paintAll = () => groups.forEach(paintGroup);

function addTab(g, t, keep) {
  const ex = g.tabs.find(x => x.id === t.id);
  if (ex) { if (keep) ex.preview = false; if (t.render) ex.render = t.render; activate(g, t.id); return; }
  const p = g.tabs.findIndex(x => x.preview && !(x.kind === "file" && dirty(docs.get(x.path)))), at = g.tabs.findIndex(x => x.id === g.on) + 1;
  t.preview = !keep;
  let gone; if (!keep && p >= 0) { gone = g.tabs[p]; g.tabs[p] = t; } else g.tabs.splice(at, 0, t);
  activate(g, t.id); if (gone) release(gone);
}
const release = t => { const d = docs.get(t.path); if (t.kind === "file" && d && !groups.some(g => g.tabs.some(x => x.kind === "file" && x.path === t.path))) { d.model.dispose(); docs.delete(t.path); } };

function decode(bytes) {
  const bom = bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF;
  try { return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes), bom }; }
  catch { return { text: new TextDecoder("windows-1252").decode(bytes), ro: true }; }
}
const opening = new Map();
function loadDoc(path) {
  if (docs.has(path)) return docs.get(path);
  if (!opening.has(path)) opening.set(path, (async () => {
    const { bytes, mtime } = await io.read(path);
    if (bytes.subarray(0, 8000).includes(0)) throw new Error(base(path) + " ist eine Binärdatei und kann nicht als Text angezeigt werden.");
    const c = decode(bytes), uri = monaco.Uri.file(path); monaco.editor.getModel(uri)?.dispose();
    const model = monaco.editor.createModel(c.text, undefined, uri);
    const d = { path, model, mtime, bom: c.bom, ro: c.ro }; hook(d); docs.set(path, d);
    if (c.ro) toast(base(path) + " ist nicht UTF-8-kodiert und wird schreibgeschützt geöffnet.");
    return d;
  })().finally(() => opening.delete(path)));
  return opening.get(path);
}
let asTimer;
function hook(d) {
  if (!d.untitled) d.model.detectIndentation(cfg.insertSpaces, cfg.tabSize); else d.model.updateOptions({ tabSize: cfg.tabSize, insertSpaces: cfg.insertSpaces });
  d.savedV = d.model.getAlternativeVersionId(); let was = false;
  d.model.onDidChangeContent(() => {
    const n = dirty(d); if (n !== was) { was = n; if (n) groups.forEach(g => g.tabs.forEach(t => { if (t.path === d.path) t.preview = false; })); paintAll(); title(); badges(); }
    if (cfg.autoSave && n && !d.untitled) { clearTimeout(asTimer); asTimer = setTimeout(() => docs.forEach(x => dirty(x) && !x.untitled && save(x, true)), 1000); }
  });
}
async function openFile(path, { keep = false, line, col, len = 0, group = cur } = {}) {
  try {
    if (IMG.test(path)) return addTab(group, { id: path, kind: "image", path, title: base(path), icon: "file-media", render: async box => { const { bytes } = await io.read(path); const i = el("img"); i.src = URL.createObjectURL(new Blob([bytes])); i.onload = () => URL.revokeObjectURL(i.src); box.replaceChildren(el("div", "img", i)); } }, keep);
    await loadDoc(path); addTab(group, { id: path, kind: "file", path, title: base(path) }, keep);
    if (line) { const r = { startLineNumber: line, startColumn: col || 1, endLineNumber: line, endColumn: (col || 1) + len }; group.ed.setSelection(r); group.ed.revealRangeInCenter(r); group.ed.focus(); }
  } catch (e) { oops(e); }
}
function newFile() {
  const title = "Unbenannt-" + ++untitled, path = "untitled:" + title;
  const d = { path, untitled: true, model: monaco.editor.createModel("", "plaintext") }; hook(d); docs.set(path, d); addTab(cur, { id: path, kind: "file", path, title }, true);
}
async function save(d = activeDoc(), auto) {
  if (!d) return false; if (d.ro) { toast("Diese Datei ist schreibgeschützt geöffnet."); return false; }
  if (d.untitled) return saveAs(d);
  if (d.saving) return d.saving;
  return d.saving = (async () => {
    try {
      const g = groups.find(g => g.ed.getModel() === d.model);
      if (cfg.formatOnSave && !auto && g) await g.ed.getAction("editor.action.formatDocument")?.run();
      const v = d.model.getAlternativeVersionId(), bytes = new TextEncoder().encode((d.bom ? "\ufeff" : "") + d.model.getValue());
      try { d.mtime = await io.write(d.path, bytes, d.mtime); }
      catch (e) {
        if (e.status !== 412) throw e; if (auto) { if (!d.warned) toast(base(d.path) + " wurde außerhalb geändert und nicht automatisch gespeichert.", true); d.warned = true; return false; }
        const a = await ask(`„${base(d.path)}“ wurde außerhalb von CodeWerk geändert. Mit deiner Version überschreiben?`, [["Überschreiben", 1], ["Abbrechen", 0]]); if (!a) return false;
        d.mtime = await io.write(d.path, bytes, "");
      }
      d.warned = false; d.savedV = v; paintAll(); title(); badges(); gitSoon(); return true;
    } catch (e) { oops(e); return false; }
  })().finally(() => { d.saving = null; });
}
async function saveAs(d = activeDoc()) {
  if (!d) return false;
  if ((!root || loose.has(d.path)) && window.showSaveFilePicker) try {
    const h = await showSaveFilePicker({ suggestedName: d.untitled ? d.path.slice(9) + ".txt" : base(d.path) }), w = await h.createWritable();
    await w.write(new TextEncoder().encode(d.model.getValue())); await w.close(); d.savedV = d.model.getAlternativeVersionId();
    const g = cur, id = active()?.id; for (const [p, x] of loose) if (await x.isSameEntry(h) && docs.has(p)) await reload(docs.get(p));
    await openLoose(h); if (d.untitled && id) dropTab(g, id); paintAll(); badges(); return true;
  } catch (e) { oops(e); return false; }
  if (!root) { const a = el("a"); a.href = URL.createObjectURL(new Blob([d.model.getValue()])); a.download = d.untitled ? d.path.slice(9) + ".txt" : base(d.path); a.click(); toast("Kein Ordner geöffnet: Die Datei wurde heruntergeladen."); return true; }
  const start = d.untitled ? "" : d.path.slice(root.length).replace(/^\//, "");
  const n = await prompt_("Speichern als: Pfad im Ordner " + base(root), start); if (!n) return false;
  const p = join(root, n.replace(/\\/g, "/").replace(/^\/+/, ""));
  if (p === d.path) return save(d);
  try {
    if (await prov.stat(p) && !await ask(`„${n}“ existiert bereits. Überschreiben?`, [["Überschreiben", 1], ["Abbrechen", 0]])) return false;
    await prov.write(p, new TextEncoder().encode(d.model.getValue()), "");
    const open = docs.get(p); if (open) await reload(open);
    const g = cur, id = active()?.id; await openFile(p, { keep: true }); if (d.untitled && id) { d.savedV = d.model.getAlternativeVersionId(); dropTab(g, id); }
    refresh(); return true;
  } catch (e) { oops(e); return false; }
}
async function reload(d) { const r = await io.read(d.path), c = decode(r.bytes); d.mtime = r.mtime; if (c.text !== d.model.getValue()) d.model.pushEditOperations([], [{ range: d.model.getFullModelRange(), text: c.text }], () => null); d.savedV = d.model.getAlternativeVersionId(); paintAll(); }
function dropTab(g, id) {
  const i = g.tabs.findIndex(t => t.id === id); if (i < 0) return; const [t] = g.tabs.splice(i, 1);
  if (g.on === id) { g.on = null; if (!g.tabs.length && groups.length > 1) { groups.splice(groups.indexOf(g), 1); g.ed.dispose(); g.diff?.dispose(); g.el.remove(); cur = null; focusGroup(groups[0]); } else activate(g, g.tabs[Math.min(i, g.tabs.length - 1)]?.id ?? null); } else paintGroup(g);
  release(t); session();
}
async function closeTab(g = cur, id = g.on) {
  const t = g.tabs.find(t => t.id === id); if (!t) return true; const d = docs.get(t.path);
  if (t.kind === "file" && dirty(d) && !groups.some(x => x !== g && x.tabs.some(y => y.id === id))) {
    const a = await ask(`Änderungen an „${t.title}“ speichern?`, [["Speichern", 1], ["Nicht speichern", 2], ["Abbrechen", 0]]);
    if (!a || a === 1 && !await save(d)) return false;
  }
  dropTab(g, id); return true;
}
async function closeMany(g, ts) { for (const t of ts) if (!await closeTab(g, t.id)) return false; return true; }
async function closeAll() { for (const g of [...groups]) if (!await closeMany(g, [...g.tabs])) return false; return true; }
function split() { const t = active(); if (!t) return; const g = newGroup(cur); g.tabs.push({ ...t, preview: false }); const st = cur.ed.saveViewState(); g.states.set(t.id, st); activate(g, t.id); }
function session() { if (root) store.set("tabs:" + root, { on: cur?.on, tabs: [...new Set(groups.flatMap(g => g.tabs.filter(t => t.kind === "file" && !docs.get(t.path)?.untitled && !loose.has(t.path)).map(t => t.path)))] }); }
const copy = s => navigator.clipboard.writeText(s).catch(oops);

/* ---------- Ordner ---------- */
async function openRoot(p) {
  if (!await closeAll()) return;
  try { root = (await op("root", p)).path; prov = Local; store.set("root", root); store.set("recent", [root, ...store.get("recent", []).filter(x => x !== root)].slice(0, 8)); await afterOpen(); } catch (e) { oops(e); }
}
async function openHandle(h) {
  if (await h.requestPermission({ mode: "readwrite" }) !== "granted") return toast("Ohne Schreibzugriff kann der Ordner nicht geöffnet werden.", true);
  if (!await closeAll()) return; rootHandle = h; root = "/" + h.name; prov = Browser; idbDo("readwrite", s => s.put(h, "last")).catch(() => {}); await afterOpen();
}
async function afterOpen() {
  document.body.classList.remove("nofolder"); expanded = new Set(store.get("exp:" + root, [])); tree.clear(); filesCache = null; selected = null; results = null;
  await refresh(); show("explorer"); const s = store.get("tabs:" + root, null); if (s) { for (const p of s.tabs) if (await prov.stat(p)) await openFile(p, { keep: true }); if (s.on && cur.tabs.some(t => t.id === s.on)) activate(cur, s.on); } title(); status();
}
function openFolder() {
  if (sys) return pickFolder();
  if (!window.showDirectoryPicker) return toast("Dieser Browser kann keine Ordner öffnen. Nimm Edge oder Chrome, oder starte den CodeWerk-Helfer.", true);
  showDirectoryPicker({ mode: "readwrite" }).then(openHandle).catch(oops);
}
async function pickFolder() {
  const inp = el("input"), list = el("div"); list.id = "dirs"; let at = root || sys.home, n = 0, typed = false; inp.oninput = () => { typed = true; }; inp.type = "text"; inp.spellcheck = false;
  const go = async p => { const my = ++n; try { const es = await op("list", p); if (my !== n) return; at = p; if (!typed) inp.value = p; const up = dirOf(p);
    const rows = []; if (up !== p) rows.push(["..", up]); else (await op("drives")).forEach(d => d !== p && rows.push([d, d]));
    es.filter(e => e.dir && !e.name.startsWith("$")).sort((a, b) => a.name.localeCompare(b.name)).forEach(e => rows.push([e.name, join(p, e.name)]));
    list.replaceChildren(...rows.map(([l, q]) => { const r = el("button", "row", ico("folder"), el("span", "nm", l)); r.style.width = "100%"; r.onclick = () => { typed = false; go(q); }; return r; })); list.scrollTop = 0; } catch (e) { oops(e); } };
  const ok = el("button", "", "Ordner öffnen"), no = el("button", "s", "Abbrechen"), close = () => { $("modal").hidden = true; };
  ok.onclick = () => { close(); openRoot(inp.value.trim().replace(/\\/g, "/").replace(/(.)\/$/, (m, c) => c === ":" ? m : c)); }; no.onclick = close;
  inp.onkeydown = e => { if (e.key === "Enter") go(inp.value.trim().replace(/\\/g, "/")); if (e.key === "Escape") close(); };
  $("mBox").replaceChildren(el("div", "", "Ordner öffnen"), inp, list, el("div", "bt", ok, no)); inp.style.marginTop = "10px"; $("modal").hidden = false; await go(at); inp.focus();
}
async function closeFolder() { if (!await closeAll()) return; root = null; prov = null; rootHandle = null; gitInfo = null; store.set("root", null); document.body.classList.add("nofolder"); show("explorer"); title(); status(); }

/* ---------- Explorer ---------- */
const tree = new Map(); let expanded = new Set(), selected = null, edit = null, filesCache = null, secOpen = true;
async function loadDir(p) { const es = await prov.list(p); es.sort((a, b) => b.dir - a.dir || a.name.localeCompare(b.name, undefined, { numeric: true })); tree.set(p, es.filter(e => e.name !== ".git")); }
async function refresh() { if (!root) return; filesCache = null; try { await loadDir(root); } catch (e) { oops(e); } await Promise.all([...expanded].map(p => loadDir(p).catch(() => { expanded.delete(p); tree.delete(p); }))); if (view === "explorer") paintTree(); gitSoon(); }
function paintTree() {
  if (view !== "explorer" || edit?.drawn) return; if (edit) edit.drawn = true;
  const box = $("sideBody"); if (!root) { const b = el("button", "big", "Ordner öffnen"); b.onclick = openFolder; const f = el("button", "big", "Datei öffnen"); f.onclick = openFiles; box.replaceChildren(el("div", "pad", "Du hast noch keinen Ordner geöffnet.", b, f)); return; }
  const top = box.scrollTop, act = active()?.path, rows = [], st = gitInfo?.map || new Map();
  const input = (depth, dir, val) => { const r = el("div", "row"), i = el("input"); r.style.paddingLeft = 8 + depth * 8 + 16 + "px"; i.value = val || ""; i.type = "text"; r.append(dir ? ico("folder") : ico("file"), i); let done = false;
    const fin = async ok => { if (done) return; done = true; const ed = edit, v = i.value.trim(); edit = null; if (!ok || !v || v === val) return paintTree(); if (/[\\/:*?"<>|]/.test(v)) { toast("Ungültiger Name", true); return paintTree(); }
      try { const p = join(ed.in, v); if (ed.old) { await prov.rename(ed.old, p); moved(ed.old, p); } else { await prov[ed.dir ? "mkdir" : "create"](p); if (!ed.dir) openFile(p, { keep: true }); } selected = p; } catch (e) { oops(e); } refresh(); };
    i.onkeydown = e => { e.stopPropagation(); if (e.key === "Enter") fin(true); if (e.key === "Escape") fin(false); }; i.onblur = () => fin(true); r.init = () => { i.focus(); i.setSelectionRange(0, val && !dir && val.lastIndexOf(".") > 0 ? val.lastIndexOf(".") : 999); }; return r; };
  const walk = (d, depth) => {
    if (edit && !edit.old && edit.in === d) rows.push(input(depth, edit.dir));
    for (const e of tree.get(d) || []) {
      const p = join(d, e.name); if (edit?.old === p) { rows.push(input(depth, e.dir, e.name)); continue; }
      const open = e.dir && expanded.has(p), s = e.dir ? (gitInfo?.dirs.has(p) ? "M" : "") : st.get(p) || "", r = el("div", "row " + s);
      r.dataset.p = p; r.style.paddingLeft = 8 + depth * 8 + "px"; if (p === selected) r.classList.add("sel", "act"); else if (p === act) r.classList.add("sel");
      const tw = e.dir ? ico(open ? "chevron-down" : "chevron-right") : fileIcon(e.name); if (!e.dir) tw.style.marginLeft = "0"; r.append(tw, el("span", "nm", e.name)); if (s && !e.dir) r.append(el("span", "r", s));
      r.title = p; r.draggable = true; r.tabIndex = -1;
      r.onclick = async () => { selected = p; if (e.dir) { open ? expanded.delete(p) : expanded.add(p); store.set("exp:" + root, [...expanded]); if (!open) await loadDir(p).catch(oops); paintTree(); box.querySelector(".act")?.focus({ preventScroll: true }); } else await openFile(p); };
      r.ondblclick = () => { if (!e.dir) openFile(p, { keep: true }); };
      r.onkeydown = ev => { if (ev.key === "F2") startEdit({ old: p, in: d, dir: e.dir }); else if (ev.key === "Delete") del(p, e.dir); else if (ev.key === "Enter") r.click(); else if (ev.key === "ArrowDown" || ev.key === "ArrowUp") { const n = ev.key === "ArrowDown" ? r.nextElementSibling : r.previousElementSibling; if (n?.dataset.p) { selected = n.dataset.p; paintTree(); box.querySelector(".act")?.focus(); } } else return; ev.preventDefault(); ev.stopPropagation(); };
      r.oncontextmenu = ev => { selected = p; paintTree(); treeMenu(ev, p, e.dir, d); };
      r.ondragstart = ev => { dragP = p; ev.dataTransfer.setData("text/plain", p); };
      dropzone(r, e.dir ? p : d); rows.push(r); if (open) walk(p, depth + 1);
    }
  };
  const sec = el("div", "sec", ico(secOpen ? "chevron-down" : "chevron-right"), el("span", "t", base(root) || root), ib("new-file", "Neue Datei", () => startEdit({ dir: false })), ib("new-folder", "Neuer Ordner", () => startEdit({ dir: true })), ib("refresh", "Aktualisieren", refresh), ib("collapse-all", "Ordner zuklappen", () => { expanded.clear(); store.set("exp:" + root, []); paintTree(); }));
  sec.onclick = () => { secOpen = !secOpen; paintTree(); }; dropzone(sec, root); if (secOpen) walk(root, 0);
  const rest = el("div"); rest.style.minHeight = "80px"; rest.oncontextmenu = ev => treeMenu(ev, root, true, null); rest.onclick = () => { selected = null; paintTree(); }; dropzone(rest, root);
  box.replaceChildren(sec, ...rows, rest); box.scrollTop = top; rows.find(r => r.init)?.init();
}
let dragP = null;
function dropzone(r, dir) {
  r.ondragover = e => { if (dragP || e.dataTransfer.types.includes("Files")) { e.preventDefault(); r.classList.add("drop"); } }; r.ondragleave = () => r.classList.remove("drop");
  r.ondrop = async e => { e.preventDefault(); e.stopPropagation(); r.classList.remove("drop"); const p = dragP; dragP = null;
    try { if (p) { const to = join(dir, base(p)); if (to !== p && !(dir + "/").startsWith(p + "/") && await ask(`„${base(p)}“ nach „${base(dir)}“ verschieben?`, [["Verschieben", 1], ["Abbrechen", 0]])) { await prov.rename(p, to); moved(p, to); } }
      else for (const f of [...e.dataTransfer.files]) { const to = join(dir, f.name); if (await prov.stat(to) && !await ask(`„${f.name}“ existiert bereits. Überschreiben?`, [["Überschreiben", 1], ["Überspringen", 0]])) continue; await prov.write(to, new Uint8Array(await f.arrayBuffer()), ""); } } catch (x) { oops(x); } refresh(); };
}
async function startEdit(o) {
  if (!root) return openFolder(); show("explorer"); secOpen = true;
  if (!o.old && !o.in) { let d = selected; if (d && !tree.has(d) && !expanded.has(d)) { const e = (tree.get(dirOf(d)) || []).find(x => x.name === base(d)); if (!e?.dir) d = dirOf(d); } o.in = d && d.startsWith(root) ? d : root; }
  if (!o.old && o.in !== root) { expanded.add(o.in); await loadDir(o.in).catch(oops); } edit = o; paintTree();
}
function treeMenu(ev, p, dir, parent) {
  const at = dir ? p : parent;
  popup(ev, [["Neue Datei", () => startEdit({ in: at, dir: false })], ["Neuer Ordner", () => startEdit({ in: at, dir: true })], ...(sys ? [["Im Terminal öffnen", () => newTerm(at)]] : []), ...(dir ? [] : [["Zur Seite öffnen", () => { const g = newGroup(cur); openFile(p, { keep: true, group: g }); }]]), 0, ["Pfad kopieren", () => copy(p)], ["Relativen Pfad kopieren", () => copy(p.slice(root.length + 1))], ...(p === root ? [] : [0, ["Umbenennen", () => startEdit({ old: p, in: parent, dir }), "F2"], ["Löschen", () => del(p, dir), "Entf"]])]);
}
async function del(p, dir) { if (!await ask(`„${base(p)}“${dir ? " samt Inhalt" : ""} endgültig löschen? Das landet nicht im Papierkorb.`, [["Löschen", 1], ["Abbrechen", 0]])) return; try { await prov.del(p); for (const g of [...groups]) for (const t of [...g.tabs]) if (t.path === p || t.path?.startsWith(p + "/")) dropTab(g, t.id); } catch (e) { oops(e); } refresh(); }
// Nach Umbenennen: offene Dokumente auf den neuen Pfad umziehen, Inhalt und Änderungen bleiben
function moved(a, b) {
  for (const d of [...docs.values()]) if (d.path === a || d.path.startsWith(a + "/")) {
    const old = d.path, np = b + old.slice(a.length), was = dirty(d), m = monaco.editor.createModel(d.model.getValue(), undefined, monaco.Uri.file(np)), nd = { ...d, path: np, model: m }; docs.delete(old); hook(nd); if (was) nd.savedV = -1; docs.set(np, nd);
    for (const g of groups) { for (const t of g.tabs) if (t.path === old) { t.id = t.path = np; t.title = base(np); if (g.on === old) { g.on = np; if (t.kind === "file") g.ed.setModel(m); } } } d.model.dispose();
  }
  expanded = new Set([...expanded].map(p => p === a || p.startsWith(a + "/") ? b + p.slice(a.length) : p)); paintAll(); session();
}
async function reveal(p) { show("explorer"); let d = dirOf(p); const up = []; while (d.length > root.length) { up.push(d); d = dirOf(d); } for (const x of up.reverse()) { expanded.add(x); if (!tree.has(x)) await loadDir(x).catch(oops); } selected = p; paintTree(); $("sideBody").querySelector(".act")?.scrollIntoView({ block: "center" }); }

/* ---------- Suche ---------- */
const sq = { text: "", rep: "", case: false, word: false, regex: false, showRep: false }; let results = null, sTimer, sNo = 0;
function paintSearch() {
  const box = $("sideBody"), i = el("input", "w"), r = el("input"), out = el("div"); out.id = "sOut"; i.type = r.type = "text"; i.placeholder = "Suchen"; r.placeholder = "Ersetzen"; i.value = sq.text; r.value = sq.rep;
  const tg = (ic, t, k) => { const b = ib(ic, t, () => { sq[k] = !sq[k]; b.classList.toggle("on", sq[k]); search(); }); b.classList.toggle("on", sq[k]); return b; };
  const rl = el("div", "ln", r, ib("replace-all", "Alle ersetzen", replaceAll)); rl.hidden = !sq.showRep; const tog = ib(sq.showRep ? "chevron-down" : "chevron-right", "Ersetzen umschalten", () => { sq.showRep = !sq.showRep; paintSearch(); });
  i.oninput = () => { sq.text = i.value; clearTimeout(sTimer); sTimer = setTimeout(search, 300); }; i.onkeydown = e => { if (e.key === "Enter") { clearTimeout(sTimer); search(); } }; r.oninput = () => { sq.rep = r.value; paintHits(); };
  box.replaceChildren(el("div", "sbox", el("div", "tog", tog), el("div", "f", el("div", "ln", i, el("div", "in", tg("case-sensitive", "Groß-/Kleinschreibung", "case"), tg("whole-word", "Nur ganzes Wort", "word"), tg("regex", "Regulärer Ausdruck", "regex"))), rl)), out); paintHits(); setTimeout(() => { i.focus(); i.select(); });
}
async function search() {
  const my = ++sNo; if (!sq.text || !root) { results = null; return paintHits(); }
  try { makeRe(sq); const r = await prov.search({ text: sq.text, case: sq.case, word: sq.word, regex: sq.regex }); if (my === sNo) { results = r; paintHits(); } } catch (e) { if (my === sNo) { results = { err: e.message }; paintHits(); } }
}
function paintHits() {
  const out = $("sOut"); if (!out) return; if (!root) return out.replaceChildren(el("div", "pad", "Öffne zuerst einen Ordner.")); if (!results) return out.replaceChildren(); if (results.err) return out.replaceChildren(el("div", "pad", results.err));
  const k = [el("div", "pad", results.total ? `${results.total}${results.capped ? "+" : ""} Ergebnisse in ${results.files.length} Dateien` : "Keine Ergebnisse gefunden.")]; let n = 0;
  for (const f of results.files) { const rel = f.path.slice(root.length + 1), h = el("div", "row", ico(f.shut ? "chevron-right" : "chevron-down"), fileIcon(f.path), el("span", "nm", base(f.path)), el("span", "sub", rel.slice(0, -base(rel).length - 1)), el("span", "badge", String(f.hits.length))); h.onclick = () => { f.shut = !f.shut; paintHits(); }; k.push(h);
    if (!f.shut) for (const x of f.hits) { if (++n > 2000) break; const s = Math.max(0, x.col - 1 - 25), m = x.text.substr(x.col - 1, x.len), rp = sq.showRep && sq.rep, r = el("div", "row hit", el("span", "nm", (s ? "…" : "") + (s ? x.text.slice(s, x.col - 1) : x.text.slice(0, x.col - 1).trimStart()), el(rp ? "del" : "mark", "", m), ...(rp ? [el("ins", "", sq.regex ? m.replace(makeRe({ ...sq, word: false }), sq.rep) : sq.rep)] : []), x.text.substr(x.col - 1 + x.len, 160))); r.onclick = () => openFile(f.path, { line: x.line, col: x.col, len: x.len }); k.push(r); } }
  out.replaceChildren(...k);
}
async function replaceAll() {
  await search(); if (!results?.total) return; if (!await ask(`${results.total}${results.capped ? "+" : ""} Treffer in ${results.files.length} Dateien ersetzen? Dateien werden direkt gespeichert.`, [["Ersetzen", 1], ["Abbrechen", 0]])) return;
  let n = 0; for (const f of results.files) try {
    const d = docs.get(f.path), rd = d ? null : await prov.read(f.path), c = d ? { text: d.model.getValue() } : decode(rd.bytes); if (c.ro || d?.ro) continue;
    const re = makeRe(sq), t = c.text.split(/(\r?\n)/).map((l, i) => i % 2 ? l : l.replace(re, sq.regex ? sq.rep : () => sq.rep)).join(""); if (t === c.text) continue;
    if (d) { d.model.pushEditOperations([], [{ range: d.model.getFullModelRange(), text: t }], () => null); if (!await save(d, true)) continue; } else await prov.write(f.path, new TextEncoder().encode((c.bom ? "\ufeff" : "") + t), rd.mtime); n++;
  } catch (e) { oops(e); } toast(n + " Dateien geändert"); search(); gitSoon();
}

/* ---------- Git ---------- */
const git = (...args) => post("/api/git", { cwd: gitInfo?.top || root, args }); let gTimer, gitMsg = "", gitBusy = false;
function gitSoon() { clearTimeout(gTimer); gTimer = setTimeout(gitLoad, 250); }
async function gitLoad() {
  if (!sys?.git || !root || prov !== Local) { gitInfo = null; return gitPaint(); } const was = root;
  try {
    const t = await post("/api/git", { cwd: root, args: ["rev-parse", "--show-toplevel"] }); if (t.code) { gitInfo = null; return gitPaint(); }
    let top = t.out.trim(); const sub = (await post("/api/git", { cwd: root, args: ["rev-parse", "--show-prefix"] })).out.trim(); const rs = root + "/"; if (sub && rs.endsWith("/" + sub)) top = rs.slice(0, -sub.length - 1); else if (!sub) top = root;
    const s = await post("/api/git", { cwd: top, args: ["status", "--porcelain=v1", "-z", "-b", "-uall"] }); if (was !== root) return; if (s.code) throw new Error(s.err);
    const parts = s.out.split("\0"), head = parts.shift().slice(3), g = { top, branch: head.replace(/^No commits yet on /, "").split("...")[0], ahead: +(/ahead (\d+)/.exec(head) || [, 0])[1], behind: +(/behind (\d+)/.exec(head) || [, 0])[1], up: head.includes("..."), fresh: head.startsWith("No commits"), staged: [], work: [], map: new Map(), dirs: new Set() };
    while (parts.length) { const l = parts.shift(); if (!l) continue; const x = l[0], y = l[1], f = l.slice(3), p = join(top, f); let from = f; if (x === "R" || x === "C") from = parts.shift();
      if (x === "U" || y === "U" || x + y === "AA" || x + y === "DD") g.work.push({ f, p, s: "!", from }); else { if (x !== " " && x !== "?") g.staged.push({ f, p, s: x, from }); if (y !== " ") g.work.push({ f, p, s: y === "?" ? "U" : y, from: f }); }
      g.map.set(p, x === "?" ? "U" : x === "A" ? "A" : x === "D" || y === "D" ? "D" : "M"); let d = dirOf(p); while (d.length > root.length) { g.dirs.add(d); d = dirOf(d); } }
    gitInfo = g;
  } catch (e) { gitInfo = null; oops(e); } gitPaint();
}
function gitPaint() { badges(); status(); if (view === "scm" && document.activeElement?.id !== "gMsg") paintScm(); if (view === "explorer" && !edit) paintTree(); }
async function g$(...a) { if (gitBusy) return; gitBusy = true; status(); try { const r = await git(...a); log("> git " + a.join(" ") + "\n" + r.out + r.err); if (r.code) toast("Git: " + (r.err || r.out).trim(), true); await gitLoad(); return !r.code; } catch (e) { oops(e); } finally { gitBusy = false; status(); } }
function paintScm() {
  const box = $("sideBody"), msg = (t, b, f) => { const k = el("div", "pad", t); if (b) { const x = el("button", "big", b); x.onclick = f; k.append(x); } box.replaceChildren(k); };
  if (!sys) return msg("Git braucht den lokalen Helfer. Starte den CodeWerk-Helfer und lade die App neu."); if (!root) return msg("Öffne zuerst einen Ordner.", "Ordner öffnen", openFolder); if (!sys.git) return msg("Git ist nicht installiert. Installieren: sudo apt install git; danach den CodeWerk-Helfer neu starten."); if (prov !== Local) return msg("Öffne den Ordner über „Ordner öffnen“, damit Git verfügbar ist.");
  if (!gitInfo) return msg("Der Ordner hat noch kein Git-Repository.", "Repository initialisieren", () => g$("init"));
  const g = gitInfo, ta = el("input"); ta.type = "text"; ta.id = "gMsg"; ta.placeholder = `Nachricht (Strg+Enter für Commit auf „${g.branch}“)`; ta.value = gitMsg; ta.oninput = () => { gitMsg = ta.value; }; ta.onkeydown = e => { if (e.key === "Enter") commit(); }; const k = [el("div", "pad", ta)];
  const sec = (name, list, acts) => { const s = el("div", "sec", ico("chevron-down"), el("span", "t", name), ...acts, el("span", "badge", String(list.length))); k.push(s); };
  const row = (c, st) => { const rel = c.f, r = el("div", "row " + c.s, fileIcon(c.f), el("span", "nm", base(c.f)), el("span", "sub", rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : ""), el("span", "hov", ...(st ? [ib("remove", "Aus Staging nehmen", () => unstage(c.f))] : [ib("discard", "Änderungen verwerfen", () => discard([c])), ib("add", "Stagen", () => g$("add", "-A", "--", c.f))])), el("span", "r", c.s)); r.style.paddingLeft = "18px"; r.onclick = () => openDiff(c, st); k.push(r); };
  if (g.staged.length) { sec("Gestagete Änderungen", g.staged, [ib("remove", "Alle aus Staging nehmen", () => unstage("."))]); g.staged.forEach(c => row(c, true)); }
  sec("Änderungen", g.work, g.work.length ? [ib("discard", "Alle verwerfen", () => discard(g.work)), ib("add", "Alle stagen", () => g$("add", "-A"))] : []); g.work.slice(0, 1000).forEach(c => row(c, false)); box.replaceChildren(...k);
}
const unstage = f => gitInfo.fresh ? g$("rm", "--cached", "-r", "-q", "--", f) : g$("reset", "-q", "HEAD", "--", f);
async function discard(list) { const nw = list.filter(c => c.s === "U"), old = list.filter(c => c.s !== "U"); if (!await ask(`Änderungen an ${list.length === 1 ? "„" + base(list[0].f) + "“" : list.length + " Dateien"} unwiderruflich verwerfen?${nw.length ? " Neue Dateien werden gelöscht." : ""}`, [["Verwerfen", 1], ["Abbrechen", 0]])) return; if (old.length) await g$("checkout", "--", ...old.map(c => c.f)); if (nw.length) await g$("clean", "-fq", "--", ...nw.map(c => c.f)); await external(); refresh(); }
async function commit() { if (!gitInfo) return; if (!gitMsg.trim()) return toast("Gib zuerst eine Commit-Nachricht ein."); if (!gitInfo.staged.length) { if (!gitInfo.work.length) return toast("Es gibt keine Änderungen."); if (!await ask("Nichts ist gestaged. Alle Änderungen stagen und committen?", [["Ja", 1], ["Abbrechen", 0]])) return; if (!await g$("add", "-A")) return; } if (await g$("commit", "-m", gitMsg)) { gitMsg = ""; paintScm(); } }
const push = () => gitInfo && (gitInfo.up ? g$("push") : g$("push", "-u", "origin", gitInfo.branch));
const pull = async () => { await g$("pull"); external(); refresh(); };
async function branches() { if (!gitInfo) return; const r = await git("branch", "--format=%(refname:short)"); pick("Branch auswählen", [{ label: "+ Neuen Branch erstellen…", run: async () => { const n = await prompt_("Name des neuen Branches"); if (n) g$("checkout", "-b", n); } }, ...r.out.split("\n").filter(Boolean).map(b => ({ label: b, icon: "git-branch", sub: b === gitInfo.branch ? "aktuell" : "", run: async () => { await g$("checkout", b); await external(); refresh(); } }))]); }
async function openDiff(c, st) {
  if (c.s === "U") return openFile(c.p); const show_ = async r => { const x = await git("show", r); return x.code ? "" : x.out; };
  const left = await show_(st ? "HEAD:" + c.from : ":" + c.f), id = "diff:" + st + c.p;
  let right = null, d = null; if (st) right = await show_(":" + c.f); else if (c.s !== "D") try { d = await loadDoc(c.p); } catch (e) { return oops(e); }
  addTab(cur, { id, kind: "diff", path: c.p, icon: "git-compare", title: base(c.f) + (st ? " (Staging)" : " (Arbeitsbereich)"), render: (box, g) => { const lang = docs.get(c.p)?.model.getLanguageId() || langOf(c.f), o = monaco.editor.createModel(left, lang), own = !st && c.s !== "D" && docs.get(c.p), m = own ? own.model : monaco.editor.createModel(right || "", lang); const h = el("div"); h.style.height = "100%"; box.append(h); const de = monaco.editor.createDiffEditor(h, { automaticLayout: true, originalEditable: false, readOnly: !own || own.ro, fontFamily: "Consolas, 'Courier New', monospace", ...edOpts() }); de.setModel({ original: o, modified: m }); g.diff = de; g.orig = { dispose() { o.dispose(); if (!own) m.dispose(); } }; } });
}
const langOf = f => monaco.languages.getLanguages().find(l => l.extensions?.some(x => f.toLowerCase().endsWith(x)))?.id || "plaintext";

/* ---------- Seitenleiste ---------- */
let view = "explorer", sideOn = store.get("sideOn", true);
const VIEWS = { explorer: ["files", "Explorer", "Ctrl+Shift+E", paintTree], search: ["search", "Suchen", "Ctrl+Shift+F", paintSearch], scm: ["source-control", "Quellcodeverwaltung", "Ctrl+Shift+G", () => { paintScm(); gitSoon(); }], run: ["play-circle", "Ausführen", "Ctrl+Shift+D", paintRun] };
function show(v, toggle) { if (toggle && sideOn && v === view) sideOn = false; else { sideOn = true; view = v; } store.set("sideOn", sideOn); $("side").hidden = $("sashSide").hidden = !sideOn; $("sideHead").firstChild.textContent = VIEWS[view][1];
  $("sideHead").lastChild.replaceChildren(...(view === "scm" ? [ib("check", "Commit", commit), ib("refresh", "Aktualisieren", gitLoad), ib("ellipsis", "Weitere Aktionen", e => popup(e, [["Pull", pull], ["Push", push], ["Fetch", () => g$("fetch")], 0, ["Branch wechseln…", branches]]))] : view === "search" ? [ib("refresh", "Aktualisieren", search), ib("clear-all", "Leeren", () => { sq.text = ""; results = null; paintSearch(); })] : []));
  if (sideOn) VIEWS[view][3](); paintActivity(); }
function paintActivity() { $("activity").replaceChildren(...Object.entries(VIEWS).map(([k, [i, t, key]]) => { const b = el("button", sideOn && view === k ? "on" : "", ico(i)); b.title = `${t} (${fmtKey(key)})`; b.onclick = () => show(k, true); const n = k === "explorer" ? [...docs.values()].filter(dirty).length : k === "scm" && gitInfo ? new Set([...gitInfo.staged, ...gitInfo.work].map(c => c.p)).size : 0; if (n) b.append(el("span", "num", n > 99 ? "99+" : String(n))); return b; }), el("div", "gap"), (() => { const b = el("button", "", ico("gear")); b.title = "Verwalten"; b.onclick = e => popup(e, [cm("palette"), 0, cm("settings"), cm("keys"), cm("theme"), 0, cm("about")], true); return b; })()); }
const badges = () => paintActivity();
function paintRun() { const k = el("div", "pad"), x = ext(activeDoc()?.path || ""), b = el("button", "big", "Datei ausführen"); b.onclick = run; k.append(el("p", "", sys ? "Führt die aktive Datei im Terminal aus (F5)." : "Ohne den CodeWerk-Helfer geht hier nur die HTML-Vorschau."), b, el("p", "", "Unterstützt: " + Object.keys(RUN).join(", ") + ", html, md. Die jeweilige Sprache muss installiert sein."), el("p", "", "Ein Debugger mit Haltepunkten ist nicht enthalten.")); $("sideBody").replaceChildren(k); void x; }

/* ---------- Ausführen und Vorschau ---------- */
const RUN = { py: "python", js: "node", mjs: "node", cjs: "node", ts: "npx ts-node", go: "go run", php: "php", rb: "ruby", java: "java", ps1: "powershell -ExecutionPolicy Bypass -File", sh: "bash", bat: "", cmd: "" };
async function run() {
  const d = activeDoc(); if (!d) return toast("Öffne zuerst eine Datei."); const x = ext(d.path); if (/^(html?|md|svg)$/.test(x)) return openPreview(); if (!(x in RUN)) return toast("Für diesen Dateityp gibt es keinen Startbefehl."); if (loose.has(d.path)) return toast("Zum Ausführen bitte den Ordner der Datei öffnen."); if (!sys) return toast("Zum Ausführen muss der CodeWerk-Helfer laufen.", true); if (dirty(d) && !await save(d)) return;
  const win = sys.os === "windows", sh = win ? cfg.shell : "posix", p = win && sh !== "bash" ? d.path.replace(/\//g, "\\") : d.path; if (win && sh !== "bash" && /["%$`]/.test(p) || /[\r\n]/.test(p)) return toast("Dateien mit Sonderzeichen im Pfad bitte von Hand im Terminal starten.", true);
  const q = sh === "cmd" ? `"${p}"` : sh === "powershell" ? `'${p.replace(/'/g, "''")}'` : `'${p.replace(/'/g, "'\\''")}'`; const c = RUN[x] ? (x === "py" && !win ? "python3" : RUN[x]) + " " + q : (sh === "powershell" ? "& " : "") + q;
  if (!terms.some(t => t.live)) await newTerm(); showPanel("terminal"); termOn.send(c + "\r");
}
function openPreview() {
  const d = activeDoc(); if (!d) return; const x = ext(d.path), id = "preview:" + d.path, path = d.path; if (!/^(html?|md|svg)$/.test(x)) return toast("Vorschau gibt es für HTML, SVG und Markdown.");
  const render = box => { const f = el("iframe"); box.replaceChildren(f); let tm; const doc = docs.get(path); const paint = () => { const src = doc.model.getValue(); if (x === "md") { f.sandbox = ""; f.srcdoc = `<meta charset=utf-8><style>body{font:15px/1.6 Segoe UI,sans-serif;max-width:860px;margin:20px auto;padding:0 24px;color:${cfg.theme === "light" ? "#333" : "#d4d4d4"};background:${cfg.theme === "light" ? "#fff" : "#1e1e1e"}}code,pre{font-family:Consolas,monospace;background:#8883;padding:2px 4px}pre{padding:12px;overflow:auto}pre code{background:none;padding:0}a{color:#3794ff}table{border-collapse:collapse}td,th{border:1px solid #8886;padding:4px 10px}blockquote{border-left:4px solid #007acc88;margin:0;padding:0 14px}img{max-width:100%}</style>` + marked.parse(src); }
      else if (prov === Local && sys?.preview && path.startsWith(root)) { if (!dirty(doc)) f.src = sys.preview + path.slice(root.length + 1).split("/").map(encodeURIComponent).join("/") + "?t=" + Date.now(); } else { f.sandbox = "allow-scripts allow-modals allow-forms"; f.srcdoc = src; } };
    if (!doc) return box.replaceChildren(el("div", "pad", "Die Datei ist geschlossen.")); paint(); let v = doc.savedV; const iv = setInterval(() => { if (!f.isConnected) { clearInterval(iv); l.dispose(); return; } if (doc.savedV !== v) { v = doc.savedV; paint(); } }, 400); const l = doc.model.onDidChangeContent(() => { clearTimeout(tm); tm = setTimeout(paint, 400); }); };
  const go = () => { let g = groups[groups.indexOf(cur) + 1]; if (!g) g = newGroup(cur); addTab(g, { id, kind: "preview", icon: "open-preview", title: "Vorschau " + base(path), render }, true); };
  if (dirty(d) && !d.untitled && x !== "md") save(d).then(go); else go();
}

/* ---------- Panel: Probleme, Ausgabe, Terminal ---------- */
let panelOn = false, ptab = "terminal", terms = [], termOn = null, logs = ""; const PT = { problems: "Probleme", output: "Ausgabe", terminal: "Terminal" }, pv = {};
for (const k in PT) { pv[k] = el("div", k === "output" ? "out" : ""); $("panelBody").append(pv[k]); }
const log = s => { logs = (logs + s + "\n").slice(-100000); pv.output.textContent = logs; };
function showPanel(t) { if (t) ptab = t; panelOn = true; paintPanel(); if (ptab === "terminal") { if (!terms.length) newTerm(); else { fit(); termOn?.x.focus(); } } }
function togglePanel(t) { if (panelOn && (!t || ptab === t)) { panelOn = false; paintPanel(); cur?.ed.focus(); } else showPanel(t); }
function paintPanel() {
  $("panel").hidden = $("sashPanel").hidden = !panelOn; if (!panelOn) return; const mk = markers();
  $("panelTabs").replaceChildren(...Object.entries(PT).map(([k, l]) => { const b = el("button", k === ptab ? "on" : "", l); if (k === "problems" && mk.length) b.append(" ", el("span", "badge", String(mk.length))); b.onclick = () => showPanel(k); return b; })); for (const k in pv) pv[k].hidden = k !== ptab;
  const a = $("panelHead").lastChild; a.replaceChildren(); if (ptab === "terminal" && sys) { const s = el("select"); s.title = "Terminal wählen"; terms.forEach((t, i) => { const o = el("option", "", `${i + 1}: ${t.name}`); o.selected = t === termOn; s.append(o); }); s.onchange = () => { termOn = terms[s.selectedIndex]; termShow(); }; if (terms.length) a.append(s); a.append(ib("add", "Neues Terminal", () => newTerm())); if (sys.os === "windows") a.append(ib("chevron-down", "Shell wählen", e => popup(e, [["powershell", "PowerShell"], ["cmd", "Eingabeaufforderung"], ["bash", "Git Bash"]].map(([k, l]) => [l, () => { setCfg("shell", k); newTerm(); }, "", cfg.shell === k])))); a.append(ib("trash", "Terminal beenden", () => termOn && killTerm(termOn))); } if (ptab === "output") a.append(ib("clear-all", "Ausgabe leeren", () => { logs = ""; pv.output.textContent = ""; })); a.append(ib("close", "Panel schließen", () => togglePanel()));
  if (ptab === "problems") pv.problems.replaceChildren(...(mk.length ? mk.slice(0, 500).map(m => { const p = [...docs.values()].find(d => d.model.uri.toString() === m.resource.toString()); const er = m.severity === 8, i = ico(er ? "error" : m.severity === 4 ? "warning" : "info"); i.style.color = er ? "#f48771" : m.severity === 4 ? "#cca700" : "#75beff"; const r = el("div", "row", i, el("span", "nm", m.message.split("\n")[0]), el("span", "sub", `${base(p.path)}  [${m.startLineNumber}, ${m.startColumn}]`)); r.style.paddingLeft = "20px"; r.onclick = () => p.untitled ? activate(cur, p.path) : openFile(p.path, { line: m.startLineNumber, col: m.startColumn }); return r; }) : [el("div", "pad", "In den geöffneten Dateien wurden keine Probleme erkannt.")]));
}
const markers = () => monaco.editor.getModelMarkers({}).filter(m => m.severity >= 2 && [...docs.values()].some(d => d.model.uri.toString() === m.resource.toString())).sort((a, b) => b.severity - a.severity);
const termTheme = () => cfg.theme === "light" ? { background: "#ffffff", foreground: "#333333", cursor: "#333333", selectionBackground: "#add6ff" , brightWhite: "#a5a5a5", white: "#555555", yellow: "#949800", brightYellow: "#b5ba00"} : { background: cfg.theme === "hc" ? "#000000" : "#1e1e1e", foreground: "#cccccc", cursor: "#cccccc", selectionBackground: "#264f78", black: "#000000", red: "#cd3131", green: "#0dbc79", yellow: "#e5e510", blue: "#2472c8", magenta: "#bc3fbc", cyan: "#11a8cd", white: "#e5e5e5" };
async function newTerm(cwd) {
  if (!sys) { pv.terminal.replaceChildren(el("div", "pad", "Das Terminal braucht den lokalen Helfer: Starte den CodeWerk-Helfer und lade die App neu. Eine Webseite allein darf keine Programme starten.")); panelOn = true; ptab = "terminal"; return paintPanel(); }
  const x = new Terminal({ fontFamily: "Consolas, 'Courier New', monospace", fontSize: cfg.fontSize, theme: termTheme(), cursorBlink: false, scrollback: 5000 }), f = new FitAddon.FitAddon(), h = el("div", "term"); x.loadAddon(f); pv.terminal.append(h);
  const t = { x, f, h, live: true, name: sys.os === "windows" ? cfg.shell : "bash" }; terms.push(t); termOn = t; panelOn = true; ptab = "terminal"; paintPanel(); termShow(); x.open(h); f.fit();
  const ws = new WebSocket(`ws://${location.host}/api/term?cols=${x.cols}&rows=${x.rows}&shell=${cfg.shell}&cwd=${encodeURIComponent(cwd || (prov === Local && root) || sys.home)}`); ws.binaryType = "arraybuffer"; t.ws = ws; const enc = new TextEncoder(); t.send = s => ws.readyState === 1 && ws.send(enc.encode(s));
  x.onData(t.send); x.onBinary(s => ws.readyState === 1 && ws.send(Uint8Array.from(s, c => c.charCodeAt(0)))); x.onResize(s => ws.readyState === 1 && ws.send(JSON.stringify({ cols: s.cols, rows: s.rows }))); ws.onmessage = e => x.write(new Uint8Array(e.data)); ws.onclose = () => { t.live = false; if (terms.includes(t)) x.write("\r\n\x1b[2m[Prozess beendet]\x1b[0m\r\n"); }; 
  x.attachCustomKeyEventHandler(e => { if (e.type !== "keydown" || !e.ctrlKey) return true; if (e.code === "KeyC" && (e.shiftKey || x.hasSelection())) { copy(x.getSelection()); x.clearSelection(); e.preventDefault(); return false; } if (e.code === "KeyV") return false; return true; });
  h.oncontextmenu = async e => { e.preventDefault(); if (x.hasSelection()) { copy(x.getSelection()); x.clearSelection(); } else try { x.paste(await navigator.clipboard.readText()); } catch (z) { oops(z); } };
  await new Promise(r => { ws.addEventListener("open", r); ws.addEventListener("close", r); }); x.focus();
}
function termShow() { terms.forEach(t => { t.h.hidden = t !== termOn; }); fit(); termOn?.x.focus?.(); }
function fit() { if (panelOn && ptab === "terminal" && termOn?.h.clientWidth) try { termOn.f.fit(); } catch {} }
function killTerm(t) { terms = terms.filter(x => x !== t); t.ws.close(); t.x.dispose(); t.h.remove(); termOn = terms.at(-1) || null; if (termOn) { paintPanel(); termShow(); } else { panelOn = false; paintPanel(); } }

/* ---------- Schnellauswahl ---------- */
let qItems = [], qOn = 0, qSrc = null, qDone = null;
function fuzzy(q, s) { if (!q) return [0, []]; const a = q.toLowerCase(), b = s.toLowerCase(), i = b.indexOf(a); if (i >= 0) return [1000 - i - s.length * .1 + (i === 0 || /[\s/_.-]/.test(b[i - 1]) ? 50 : 0), [...a].map((_, k) => i + k)]; const pos = []; let j = 0, sc = 0; for (const c of a) { if (c === " ") continue; const k = b.indexOf(c, j); if (k < 0) return null; sc -= k - j; pos.push(k); j = k + 1; } return [sc - s.length * .1, pos]; }
function pick(ph, items, { value = "", onInput, free } = {}) { const i = $("qIn"); i.placeholder = ph; i.value = value; $("quick").hidden = false; qSrc = { items, onInput, free }; qPaint(); i.focus(); }
function qClose(v) { if ($("quick").hidden) return; $("quick").hidden = true; const d = qDone; qDone = null; d?.(v ?? null); if (!v) cur?.ed.focus(); }
const prompt_ = (ph, val) => new Promise(ok => { pick(ph, [], { value: val || "", free: true }); qDone = ok; $("qIn").select(); });
async function qPaint() {
  const v = $("qIn").value, src = qSrc; let items = src.items, q = v; if (src.onInput) { const r = await src.onInput(v); if (src !== qSrc || $("qIn").value !== v) return; items = r.items; q = r.q; }
  if (src.free) { qItems = []; $("qList").replaceChildren(el("div", "pad", "Enter zum Bestätigen, Esc zum Abbrechen")); return; }
  qItems = items.map(it => { const m = fuzzy(q, it.label) || (it.sub && (x => x && [x[0] - 500, []])(fuzzy(q, it.sub))); return m && { it, s: m[0], p: new Set(m[1]) }; }).filter(Boolean); if (q) qItems.sort((a, b) => b.s - a.s); qItems = qItems.slice(0, 200); qOn = 0;
  $("qList").replaceChildren(...(qItems.length ? qItems.map((m, i) => { const r = el("div", "row" + (i ? "" : " on"), m.it.file ? fileIcon(m.it.label) : m.it.icon ? ico(m.it.icon) : null, el("span", "nm", ...[...m.it.label].map((c, k) => m.p.has(k) ? el("b", "", c) : c)), el("span", "sub", m.it.sub || ""), m.it.key ? el("span", "r", el("kbd", "", fmtKey(m.it.key))) : null); r.onmousedown = e => { e.preventDefault(); qOn = i; qRun(); }; return r; }) : [el("div", "pad", "Keine übereinstimmenden Ergebnisse")]));
}
function qRun() { if (qSrc.free) return qClose($("qIn").value.trim()); const m = qItems[qOn]; if (!m) return; $("quick").hidden = true; cur?.ed.focus(); m.it.run(); }
$("qIn").oninput = qPaint; $("qIn").onblur = () => setTimeout(() => { if (document.activeElement !== $("qIn")) qClose(); }, 100);
$("qIn").onkeydown = e => { e.stopPropagation(); const mv = { ArrowDown: 1, ArrowUp: -1, PageDown: 15, PageUp: -15 }[e.key]; if (mv) { e.preventDefault(); const r = $("qList").children; r[qOn]?.classList.remove("on"); qOn = Math.abs(mv) === 1 ? (qOn + mv + qItems.length) % (qItems.length || 1) : Math.max(0, Math.min(qItems.length - 1, qOn + mv)); r[qOn]?.classList.add("on"); r[qOn]?.scrollIntoView({ block: "nearest" }); } else if (e.key === "Enter") { e.preventDefault(); qRun(); } else if (e.key === "Escape") qClose(); };
const cmdItems = () => [...Object.entries(CMD).map(([k, c]) => ({ label: c[0], key: c[2], run: () => c[1]() })), ...(active()?.kind === "file" ? cur.ed.getSupportedActions().filter(a => a.label && a.id !== "editor.action.quickCommand").map(a => ({ label: a.label, run: () => { cur.ed.focus(); a.run(); } })) : [])];
function quick(start) {
  pick("Dateien nach Namen suchen ( > Befehle, : Zeile )", [], { value: start, onInput: async v => {
    if (v[0] === ">") return { items: cmdItems(), q: v.slice(1).trim() }; if (v[0] === ":") { const n = +v.slice(1); return { q: "", items: [{ label: n ? `Zu Zeile ${n} wechseln` : "Zeilennummer eingeben", run: () => { if (n && active()?.kind === "file") { cur.ed.setPosition({ lineNumber: n, column: 1 }); cur.ed.revealLineInCenter(n); } } }] }; }
    if (!root) return { items: [], q: v }; filesCache ||= prov.files().catch(e => { oops(e); filesCache = null; return []; }); const open = new Set(cur.tabs.map(t => t.path)), f = await filesCache; return { q: v.trim().replace(/\\/g, "/"), items: [...f].sort((a, b) => open.has(b) - open.has(a)).map(p => ({ label: base(p), sub: p.slice(root.length + 1), file: 1, run: () => openFile(p, { keep: true }) })) }; } });
}

/* ---------- Seiten ---------- */
function welcome() { addTab(cur, { id: "welcome", kind: "page", icon: "info", title: "Willkommen", render: async box => {
  const a = (t, f) => { const x = el("a", "", t); x.onclick = f; x.tabIndex = 0; x.onkeydown = e => e.key === "Enter" && f(); return el("div", "", x); }, rec = []; if (sys) store.get("recent", []).forEach(p => rec.push(a(p, () => openRoot(p)))); else { const h = await idbDo("readonly", s => s.get("last")).catch(() => null); if (h) rec.push(a(h.name, () => openHandle(h).catch(oops))); }
  box.replaceChildren(el("div", "page", el("h1", "", "CodeWerk"), el("p", "lead", "Bearbeiten weiterentwickelt"), el("div", "cols", el("div", "", el("h2", "", "Starten"), a("Neue Datei", newFile), a("Datei öffnen…", openFiles), a("Ordner öffnen…", openFolder), el("h2", "", "Zuletzt verwendet"), ...(rec.length ? rec : ["Noch keine Ordner"])), el("div", "", el("h2", "", "Anpassen"), a("Farbdesign", CMD.theme[1]), a("Einstellungen", settings), a("Tastenkombinationen", keys), el("h2", "", "Lokaler Helfer"), el("div", "", sys ? "Verbunden: Terminal, Git und Ausführen sind verfügbar." : "Nicht verbunden: Bearbeiten und Suchen gehen, für Terminal, Git und Ausführen den CodeWerk-Helfer starten."))))); } }, true); }
function settings() { const S = [["fontSize", "Schriftgröße", "Editor und Terminal, in Pixeln.", 8, 40], ["tabSize", "Tabulatorgröße", "Leerzeichen pro Tabulator, falls die Datei nichts anderes vorgibt.", 1, 8], ["insertSpaces", "Leerzeichen statt Tabs", "Beim Drücken von Tab Leerzeichen einfügen."], ["wordWrap", "Zeilenumbruch", "Lange Zeilen umbrechen.", { off: "Aus", on: "Ein" }], ["minimap", "Minimap", "Übersicht rechts im Editor anzeigen."], ["whitespace", "Leerzeichen anzeigen", "Wann Leerzeichen sichtbar sind.", { none: "Nie", selection: "In der Auswahl", all: "Immer" }], ["autoSave", "Automatisch speichern", "Eine Sekunde nach der letzten Änderung."], ["formatOnSave", "Beim Speichern formatieren", "Für HTML, CSS, JSON, JavaScript und TypeScript."], ["theme", "Farbdesign", "Aussehen der App.", THEMES]];
  addTab(cur, { id: "settings", kind: "page", icon: "settings-gear", title: "Einstellungen", render: box => box.replaceChildren(el("div", "page", el("h1", "", "Einstellungen"), ...S.map(([k, n, t, a, b]) => { let i; if (typeof a === "object") { i = el("select"); for (const o in a) { const x = el("option", "", a[o]); x.value = o; x.selected = cfg[k] === o; i.append(x); } i.onchange = () => setCfg(k, i.value); } else if (a) { i = el("input"); i.type = "number"; i.min = a; i.max = b; i.value = cfg[k]; i.onchange = () => { const v = Math.min(b, Math.max(a, +i.value || cfg[k])); i.value = v; setCfg(k, v); }; } else { i = el("input"); i.type = "checkbox"; i.checked = cfg[k]; i.onchange = () => setCfg(k, i.checked); } i.setAttribute("aria-label", n); return el("div", "set", el("b", "", n), el("p", "", t), i); }))) }, true); }
function keys() { addTab(cur, { id: "keys", kind: "page", icon: "keyboard", title: "Tastenkombinationen", render: box => { const t = el("table"); t.style.borderSpacing = "0 6px"; for (const [n, k] of [...Object.values(CMD).filter(c => c[2]).map(c => [c[0], c[2]]), ["Mehrfachauswahl: nächstes Vorkommen", "Ctrl+D"], ["Cursor darüber/darunter", "Ctrl+Alt+↑/↓"], ["Zeile verschieben", "Alt+↑/↓"], ["Zeile kommentieren", "Ctrl+#"], ["Vorschläge anzeigen", "Ctrl+Leertaste"], ["Symbol umbenennen", "F2"], ["Zur Definition", "F12"]]) { const r = el("tr", "", el("td", "", n), el("td", "", el("kbd", "", fmtKey(k)))); r.firstChild.style.width = "420px"; t.append(r); } box.replaceChildren(el("div", "page", el("h1", "", "Tastenkombinationen"), el("p", "", "Strg+N und Strg+W fängt der Browser im normalen Tab selbst ab; in der installierten App gehen sie."), t)); } }, true); }
const THEMES = { dark: "Dunkel+ (Standard)", light: "Hell+", hc: "Hoher Kontrast" };
function setCfg(k, v) { cfg[k] = v; store.set("cfg", cfg); apply(); }
function apply() { document.body.classList.toggle("light", cfg.theme === "light"); monaco.editor.setTheme({ dark: "cw-dark", light: "cw-light", hc: "hc-black" }[cfg.theme]); document.querySelector("meta[name=theme-color]").content = cfg.theme === "light" ? "#dddddd" : "#3c3c3c"; groups.forEach(g => { g.ed.updateOptions(edOpts()); g.diff?.updateOptions(edOpts()); }); terms.forEach(t => { t.x.options.theme = termTheme(); t.x.options.fontSize = cfg.fontSize; }); fit(); status(); }

/* ---------- Befehle, Menüs, Tasten ---------- */
const act = id => () => { const e = cur?.ed; if (active()?.kind !== "file") return; e.focus(); id === "undo" || id === "redo" ? e.trigger("menu", id) : id === "selectAll" ? e.setSelection(e.getModel().getFullModelRange()) : e.getAction(id)?.run(); };
const CMD = {
  palette: ["Ansicht: Befehlspalette…", () => quick(">"), "Ctrl+Shift+P"], quickOpen: ["Gehe zu: Datei…", () => quick(""), "Ctrl+P"], gotoLine: ["Gehe zu: Zeile…", () => quick(":"), "Ctrl+G"], symbol: ["Gehe zu: Symbol im Editor…", act("editor.action.quickOutline"), "Ctrl+Shift+O"],
  newFile: ["Datei: Neue Datei", () => newFile(), "Ctrl+N"], openFile: ["Datei: Datei öffnen…", () => openFiles(), "Ctrl+O"], openFolder: ["Datei: Ordner öffnen…", () => openFolder(), "Ctrl+Alt+O"], save: ["Datei: Speichern", () => save(), "Ctrl+S"], saveAs: ["Datei: Speichern unter…", () => saveAs(), "Ctrl+Shift+S"], saveAll: ["Datei: Alles speichern", async () => { for (const d of [...docs.values()]) if (dirty(d)) await save(d); }], closeTab: ["Ansicht: Editor schließen", () => closeTab(), "Ctrl+W"], closeAll: ["Ansicht: Alle Editoren schließen", () => closeAll()], closeFolder: ["Datei: Ordner schließen", () => closeFolder()],
  find: ["Bearbeiten: Suchen", act("actions.find"), "Ctrl+F"], replace: ["Bearbeiten: Ersetzen", act("editor.action.startFindReplaceAction"), "Ctrl+H"], search: ["Ansicht: In Dateien suchen", () => { const s = active()?.kind === "file" && cur.ed.getModel()?.getValueInRange(cur.ed.getSelection()); if (s && !s.includes("\n")) { sq.text = s; search(); } show("search"); }, "Ctrl+Shift+F"], replaceIn: ["Ansicht: In Dateien ersetzen", () => { sq.showRep = true; show("search"); }, "Ctrl+Shift+H"], format: ["Dokument formatieren", act("editor.action.formatDocument"), "Shift+Alt+F"],
  explorer: ["Ansicht: Explorer", () => show("explorer"), "Ctrl+Shift+E"], scm: ["Ansicht: Quellcodeverwaltung", () => show("scm"), "Ctrl+Shift+G"], runView: ["Ansicht: Ausführen", () => show("run"), "Ctrl+Shift+D"], toggleSide: ["Ansicht: Seitenleiste umschalten", () => sideOn ? show(view, true) : show(view), "Ctrl+B"], togglePanel: ["Ansicht: Panel umschalten", () => togglePanel(), "Ctrl+J"], toggleTerm: ["Terminal: Terminal umschalten", () => togglePanel("terminal"), "Ctrl+Ö"], newTerm: ["Terminal: Neues Terminal", () => newTerm(), "Ctrl+Shift+Ö"], problems: ["Ansicht: Probleme", () => togglePanel("problems"), "Ctrl+Shift+M"], output: ["Ansicht: Ausgabe", () => showPanel("output"), "Ctrl+Shift+U"], split: ["Ansicht: Editor teilen", () => split(), "Ctrl+\\"],
  run: ["Ausführen: Aktive Datei ausführen", () => run(), "F5"], preview: ["Vorschau: Zur Seite öffnen", () => openPreview(), "Ctrl+Shift+V"],
  wrap: ["Ansicht: Zeilenumbruch umschalten", () => setCfg("wordWrap", cfg.wordWrap === "on" ? "off" : "on"), "Alt+Z"], minimap: ["Ansicht: Minimap umschalten", () => setCfg("minimap", !cfg.minimap)], zoomIn: ["Ansicht: Schrift vergrößern", () => setCfg("fontSize", Math.min(40, cfg.fontSize + 1))], zoomOut: ["Ansicht: Schrift verkleinern", () => setCfg("fontSize", Math.max(8, cfg.fontSize - 1))], full: ["Ansicht: Vollbild", () => document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()],
  settings: ["Einstellungen: Öffnen", () => settings(), "Ctrl+,"], keys: ["Einstellungen: Tastenkombinationen", () => keys()], theme: ["Einstellungen: Farbdesign", () => pick("Farbdesign auswählen", Object.entries(THEMES).map(([k, l]) => ({ label: l, sub: k === cfg.theme ? "aktuell" : "", run: () => setCfg("theme", k) })))], autoSave: ["Datei: Automatisch speichern umschalten", () => setCfg("autoSave", !cfg.autoSave)], lang: ["Sprachmodus ändern", () => { const m = cur?.ed.getModel(); if (m) pick("Sprachmodus auswählen", monaco.languages.getLanguages().map(l => ({ label: l.aliases?.[0] || l.id, sub: l.id, run: () => { monaco.editor.setModelLanguage(m, l.id); status(); } }))); }],
  commit: ["Git: Commit", () => { show("scm"); setTimeout(() => $("gMsg")?.focus()); }], pull: ["Git: Pull", () => pull()], push: ["Git: Push", () => push()], branch: ["Git: Branch wechseln…", () => branches()],
  welcome: ["Hilfe: Willkommen", () => welcome()], about: ["Hilfe: Info", () => ask("CodeWerk 1.0. Editor: Monaco (MIT, Microsoft). Symbole: Codicons (CC BY 4.0, Microsoft). Terminal: xterm.js (MIT). Kein Produkt von Microsoft.", [["OK", 1]])], install: ["Als App installieren", () => install()], quit: ["Lokalen Helfer beenden", async () => { if (!sys) return; if (await ask("Den CodeWerk-Helfer im Hintergrund beenden? Terminals werden geschlossen.", [["Beenden", 1], ["Abbrechen", 0]])) { await post("/api/quit", {}).catch(() => {}); sys = null; status(); toast("Helfer beendet."); } }]
};
const cm = (k, on) => [CMD[k][0].replace(/^[^ ]+: /, ""), CMD[k][1], CMD[k][2], on];
const MENU = { Datei: () => [cm("newFile"), 0, cm("openFile"), cm("openFolder"), ...(sys ? store.get("recent", []).filter(p => p !== root).slice(0, 4).map(p => [p, () => openRoot(p)]) : []), 0, cm("save"), cm("saveAs"), cm("saveAll"), ["Automatisch speichern", CMD.autoSave[1], "", cfg.autoSave], 0, cm("settings"), 0, cm("closeTab"), cm("closeFolder"), ...(sys ? [0, cm("quit")] : [])],
  Bearbeiten: () => [["Rückgängig", act("undo"), "Ctrl+Z"], ["Wiederholen", act("redo"), "Ctrl+Y"], 0, cm("find"), cm("replace"), 0, cm("search"), cm("replaceIn"), 0, ["Zeilenkommentar umschalten", act("editor.action.commentLine"), "Ctrl+#"], ["Blockkommentar umschalten", act("editor.action.blockComment"), "Shift+Alt+A"], cm("format")],
  Auswahl: () => [["Alles auswählen", act("selectAll"), "Ctrl+A"], ["Auswahl erweitern", act("editor.action.smartSelect.expand"), "Shift+Alt+→"], 0, ["Zeile nach oben kopieren", act("editor.action.copyLinesUpAction"), "Shift+Alt+↑"], ["Zeile nach unten kopieren", act("editor.action.copyLinesDownAction"), "Shift+Alt+↓"], ["Zeile nach oben verschieben", act("editor.action.moveLinesUpAction"), "Alt+↑"], ["Zeile nach unten verschieben", act("editor.action.moveLinesDownAction"), "Alt+↓"], 0, ["Cursor oberhalb hinzufügen", act("editor.action.insertCursorAbove"), "Ctrl+Alt+↑"], ["Cursor unterhalb hinzufügen", act("editor.action.insertCursorBelow"), "Ctrl+Alt+↓"], ["Nächstes Vorkommen hinzufügen", act("editor.action.addSelectionToNextFindMatch"), "Ctrl+D"], ["Alle Vorkommen auswählen", act("editor.action.selectHighlights"), "Ctrl+Shift+L"]],
  Anzeigen: () => [cm("palette"), 0, cm("explorer"), ["Suchen", () => show("search"), "Ctrl+Shift+F"], cm("scm"), cm("runView"), 0, cm("problems"), cm("output"), cm("toggleTerm"), 0, cm("toggleSide"), cm("togglePanel"), cm("split"), 0, ["Zeilenumbruch", CMD.wrap[1], "Alt+Z", cfg.wordWrap === "on"], ["Minimap", CMD.minimap[1], "", cfg.minimap], cm("zoomIn"), cm("zoomOut"), cm("full"), 0, cm("theme")],
  "Gehe zu": () => [cm("quickOpen"), cm("symbol"), cm("gotoLine"), 0, ["Zur Definition", act("editor.action.revealDefinition"), "F12"], ["Zu Verweisen", act("editor.action.goToReferences"), "Shift+F12"], 0, ["Nächstes Problem", act("editor.action.marker.nextInFiles"), "F8"]],
  Ausführen: () => [cm("run"), cm("preview")], Terminal: () => [cm("newTerm"), cm("toggleTerm")], Hilfe: () => [cm("welcome"), cm("keys"), ...(standalone() ? [] : [cm("install")]), 0, cm("about")] };
function popup(ev, items, above) {
  ev.preventDefault(); ev.stopPropagation(); const m = $("ctx"); m.replaceChildren(...items.map(i => { if (!i) return el("hr"); const b = el("button", "", el("span", i[3] ? "ck" : "", i[0]), el("span", "", fmtKey(i[2] || ""))); b.onclick = () => { closeMenu(); i[1](); }; return b; })); m.hidden = false;
  const r = ev.currentTarget?.getBoundingClientRect?.(), click = ev.type !== "contextmenu" && r, x = click ? (above ? r.right : r.left) : ev.clientX, y = click ? (above ? r.bottom - m.offsetHeight : r.bottom) : ev.clientY; m.style.left = Math.max(0, Math.min(x, innerWidth - m.offsetWidth - 4)) + "px"; m.style.top = Math.max(0, Math.min(y, innerHeight - m.offsetHeight - 4)) + "px";
}
const closeMenu = () => { $("ctx").hidden = true; $("menu").querySelector(".on")?.classList.remove("on"); };
addEventListener("mousedown", e => { if (!e.target.closest("#ctx,#menu")) closeMenu(); }, true); addEventListener("blur", closeMenu);
for (const k in MENU) { const b = el("button", "", k), open = e => { closeMenu(); popup(e, MENU[k]()); b.classList.add("on"); }; b.onclick = e => b.classList.contains("on") ? closeMenu() : open(e); b.onmouseenter = e => { if ($("menu").querySelector(".on") && !b.classList.contains("on")) open(e); }; $("menu").append(b); }
addEventListener("keydown", e => {
  if (!$("modal").hidden) return; if (e.key === "Escape") { closeMenu(); return; } const inTerm = e.target.closest?.(".term");
  const k = (e.ctrlKey || e.metaKey ? "Ctrl+" : "") + (e.shiftKey ? "Shift+" : "") + (e.altKey ? "Alt+" : "") + (e.key.length === 1 ? e.key.toUpperCase() : e.key); let id = null;
  if (e.getModifierState("AltGraph") && e.key !== "\\") return;
  if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.code === "Backquote" || e.key === "`" || /^ö$/i.test(e.key))) id = e.shiftKey ? "newTerm" : "toggleTerm"; else if (e.key === "F1") id = "palette"; else if (e.ctrlKey && (e.key === "\\" || e.code === "Backslash" && e.key !== "#")) id = "split";
  else if (k === "Ctrl+Tab") { if (cur?.tabs.length) { e.preventDefault(); activate(cur, cur.tabs[(cur.tabs.findIndex(t => t.id === cur.on) + 1) % cur.tabs.length].id); } return; } else id = Object.keys(CMD).find(c => CMD[c][2] === k);
  if (!id || ["find", "replace", "symbol", "format"].includes(id)) { if (e.ctrlKey && e.key === "#" && active()?.kind === "file" && !inTerm && e.target.closest?.(".mon")) { e.preventDefault(); e.stopPropagation(); act("editor.action.commentLine")(); } return; }
  if (inTerm && !["toggleTerm", "newTerm", "palette", "togglePanel", "quickOpen"].includes(id)) return; e.preventDefault(); e.stopPropagation(); if (!$("quick").hidden) $("quick").hidden = true; CMD[id][1]();
}, true);

// Dateien aus dem Dateimanager in den Editor ziehen
$("groups").addEventListener("dragover", e => { if (!drag && e.dataTransfer.types.includes("Files")) { e.preventDefault(); e.stopPropagation(); } }, true);
$("groups").addEventListener("drop", e => {
  if (drag || !e.dataTransfer.types.includes("Files")) return; e.preventDefault(); e.stopPropagation();
  Promise.all([...e.dataTransfer.items].filter(i => i.kind === "file").map(i => i.getAsFileSystemHandle())).then(async hs => { for (const h of hs) if (h?.kind === "file") await openLoose(h); }).catch(oops);
}, true);

/* ---------- Status, Titel, Größen ---------- */
function status() {
  const L = $("stL"), R = $("stR"), b = (t, f, i, c, ti) => { const x = el("button", c || "", i ? ico(i) : null, t); if (ti) x.title = ti; x.onclick = f || null; return x; }; const mk = window.monaco ? markers() : [], er = mk.filter(m => m.severity === 8).length;
  L.replaceChildren(b("", welcome, sys ? "remote" : "debug-disconnect", "remote", sys ? "Lokaler Helfer verbunden" : "Lokaler Helfer nicht verbunden"), ...(gitInfo ? [b(gitInfo.branch + ([...gitInfo.map.values()].some(s => s !== "U") ? "*" : ""), branches, "git-branch", "", "Branch wechseln"), b(gitInfo.up ? `${gitInfo.behind}↓ ${gitInfo.ahead}↑` : "", async () => { if (gitInfo.up) { if (await g$("pull")) await push(); external(); refresh(); } else push(); }, gitBusy ? "loading codicon-modifier-spin" : gitInfo.up ? "sync" : "cloud-upload", "", "Synchronisieren")] : []), b(String(er), () => togglePanel("problems"), "error"), b(String(mk.filter(m => m.severity === 4).length), () => togglePanel("problems"), "warning"));
  const m = active()?.kind === "file" && cur.ed.getModel(); R.replaceChildren(); if (!m) return; const p = cur.ed.getPosition(), s = cur.ed.getSelection(), n = s && !s.isEmpty() ? m.getValueInRange(s).length : 0, o = m.getOptions(), d = activeDoc(), crlf = m.getEOL() === "\r\n";
  R.append(b(`Zeile ${p?.lineNumber}, Spalte ${p?.column}${n ? ` (${n} ausgewählt)` : ""}`, () => quick(":")), b((o.insertSpaces ? "Leerzeichen: " : "Tabgröße: ") + o.tabSize, () => pick("Einzug auswählen", [2, 4, 8].flatMap(n => [true, false].map(sp => ({ label: (sp ? "Leerzeichen: " : "Tabs: ") + n, run: () => { m.updateOptions({ tabSize: n, insertSpaces: sp }); status(); } }))))), b(d?.ro ? "Windows-1252 (nur lesen)" : d?.bom ? "UTF-8 mit BOM" : "UTF-8"), b(crlf ? "CRLF" : "LF", () => { m.pushEOL(crlf ? 0 : 1); status(); }), b(monaco.languages.getLanguages().find(l => l.id === m.getLanguageId())?.aliases?.[0] || "Klartext", CMD.lang[1]), b("", () => showPanel("output"), "bell"));
}
function title() { const t = active(), d = docs.get(t?.path), s = [t && (dirty(d) ? "● " : "") + t.title, root && base(root), "CodeWerk"].filter(Boolean).join(" - "); document.title = s; $("ttext").textContent = s; }
function sash(h, size, vert) { h.onpointerdown = e => { h.setPointerCapture(e.pointerId); h.onpointermove = m => { size(m); fit(); }; h.onpointerup = () => { h.onpointermove = null; }; e.preventDefault(); }; void vert; }
const setW = w => { $("side").style.width = Math.max(170, Math.min(innerWidth - 250, w)) + "px"; store.set("sideW", w); }, setH = h => { $("panel").style.height = Math.max(80, Math.min(innerHeight - 180, h)) + "px"; store.set("panelH", h); };
sash($("sashSide"), e => setW(e.clientX - 48)); sash($("sashPanel"), e => setH(innerHeight - 22 - e.clientY)); setW(store.get("sideW", 300)); setH(store.get("panelH", 240)); new ResizeObserver(fit).observe($("panelBody"));

// Änderungen von außen übernehmen, eigene ungespeicherte nie überschreiben
async function external() { for (const d of [...docs.values()]) if (!d.untitled && !dirty(d) && !d.saving) try { const m = await io.stat(d.path); if (m && m !== d.mtime) await reload(d); } catch {} }
addEventListener("focus", () => { external(); if (root && !edit) refresh(); });
addEventListener("beforeunload", e => { if ([...docs.values()].some(dirty)) e.preventDefault(); });

/* ---------- Installation und Start ---------- */
let bip = null; const standalone = () => matchMedia("(display-mode: standalone),(display-mode: window-controls-overlay)").matches;
addEventListener("beforeinstallprompt", e => { e.preventDefault(); bip = e; $("install").hidden = false; }); addEventListener("appinstalled", () => { $("install").hidden = true; if (sys) post("/api/installed", {}).catch(() => {}); toast("CodeWerk ist installiert und steht im Launcher."); });
async function install() { if (bip) { bip.prompt(); await bip.userChoice; bip = null; $("install").hidden = true; } else toast(standalone() ? "CodeWerk läuft bereits als App." : "In Chrome: Menü ⋮ → Streamen, speichern und teilen → Seite als App installieren, oder das Symbol rechts in der Adressleiste."); } $("install").onclick = install;
if ("serviceWorker" in navigator && isSecureContext) navigator.serviceWorker.register("sw.js").catch(() => {});

require.config({ paths: { vs: new URL("lib/vs", document.baseURI).href }, "vs/nls": { availableLanguages: { "*": "de" } } });
require(["vs/editor/editor.main"], async () => {
  monaco.editor.defineTheme("cw-dark", { base: "vs-dark", inherit: true, rules: [{ token: "keyword", foreground: "C586C0" }, { token: "keyword.json", foreground: "569CD6" }, { token: "type.identifier", foreground: "4EC9B0" }, { token: "identifier", foreground: "9CDCFE" }, { token: "delimiter", foreground: "D4D4D4" }], colors: {} });
  monaco.editor.defineTheme("cw-light", { base: "vs", inherit: true, rules: [{ token: "keyword", foreground: "AF00DB" }, { token: "identifier", foreground: "001080" }], colors: {} });
  const ts = monaco.languages.typescript, o = { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.NodeJs, allowJs: true, allowNonTsExtensions: true, jsx: ts.JsxEmit.React, esModuleInterop: true };
  // Module liegen nicht im Editor: "Cannot find module" wäre ein Fehlalarm
  const quiet = { diagnosticCodesToIgnore: [2307, 2792, 7016, 2580, 2591, 2304, 2686, 1259, 17004] }; ts.javascriptDefaults.setCompilerOptions(o); ts.typescriptDefaults.setCompilerOptions(o); ts.typescriptDefaults.setDiagnosticsOptions(quiet); ts.javascriptDefaults.setDiagnosticsOptions({ ...quiet, noSemanticValidation: true });
  try { const s = await op("info"); if (s.codewerk) sys = s; } catch {}
  document.body.classList.add("nofolder"); cur = newGroup(); cur.el.classList.add("focus"); apply(); let mt; monaco.editor.onDidChangeMarkers(() => { clearTimeout(mt); mt = setTimeout(() => { status(); if (panelOn) paintPanel(); }, 200); });
  show("explorer"); if (!sideOn) show("explorer"); paintPanel(); title(); const r = store.get("root", null); if (sys && standalone()) post("/api/installed", {}).catch(() => {});
  if (sys && r) { await openRoot(r); } if (!cur.tabs.length && !root) welcome();
  // "Öffnen mit" im Dateimanager
  window.launchQueue?.setConsumer(async l => { for (const h of l.files || []) if (h.kind === "file") await openLoose(h).catch(oops); });
});
})();
