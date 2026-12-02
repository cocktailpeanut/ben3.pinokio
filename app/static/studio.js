"use strict";
const $ = (id) => document.getElementById(id);
const all = (selector) => Array.from(document.querySelectorAll(selector));
const shapes = {
  sun: "M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5",
  moon: "M20.5 14A8.7 8.7 0 0 1 10 3.5 9 9 0 1 0 20.5 14Z",
  plus: "M12 5v14M5 12h14",
  minus: "M5 12h14",
  close: "m6 6 12 12M18 6 6 18",
  sliders: "M4 7h8m4 0h4M4 17h3m4 0h9M12 4v6M8 14v6",
  scan: "M4 9V5a1 1 0 0 1 1-1h4m6 0h4a1 1 0 0 1 1 1v4m0 6v4a1 1 0 0 1-1 1h-4m-6 0H5a1 1 0 0 1-1-1v-4",
  tune: "M4 6h5m4 0h7M4 12h10m4 0h2M4 18h2m4 0h10M9 4v4m5 2v4m-8 2v4",
  arrows: "m9 8-4 4 4 4m6-8 4 4-4 4",
  repeat: "M3 10a9 9 0 1 1 1 7M3 4v6h6",
  download: "M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4",
  upload: "M12 16V4m-5 5 5-5 5 5M4 16v4h16v-4",
  video: "M3 5h13v14H3zM16 10l5-3v10l-5-3",
  image: "M3 4h18v16H3zM3 16l6-6 4 4 3-3 5 5",
};
function icon(name) {
  const ns = "http://www.w3.org/2000/svg",
    svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("class", "glyph");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", shapes[name]);
  svg.append(path);
  return svg;
}
all("[data-icon]").forEach((el) => el.replaceWith(icon(el.dataset.icon)));
const form = $("settings-form"),
  controls = form.elements;
const sampleFolder = "/static/sample/";
const demo = {
  name: "Poppy study.jpg",
  kind: "image",
  original: sampleFolder + "poppy.jpg",
  sample: true,
  state: "ready",
  message: "Ready to export",
  dimensions: "1320 × 880",
  outputs: {
    cutout: sampleFolder + "cutout.png",
    mask: sampleFolder + "mask.png",
  },
};
let items = [],
  active = demo,
  view = "compare",
  backdrop = "check",
  zoom = 1,
  renderKey = "";
let defaults,
  config,
  selectedOutput = "cutout";
const isBusy = (item) =>
  ["queued", "processing", "uploading"].includes(item?.state);
const videos = /\.(mp4|mov|m4v|avi|mkv|webm)$/i;
const images = /\.(png|jpe?g|webp|bmp|tiff?)$/i;

function message(text = "") {
  $("notice").textContent = text;
  $("notice").hidden = !text;
}
async function responseJSON(response) {
  if (response.ok) return response.json();
  const body = await response.json().catch(() => ({}));
  throw new Error(
    body.error || "The local server could not complete the request.",
  );
}
function selectedSettings(item) {
  return { ...config, ...item?.settings, ...item?.edits };
}
function processed(item) {
  if (!item?.outputs) return false;
  if (!item.original) return true;
  const opts = selectedSettings(item);
  return Object.keys(opts).every(key => opts[key] === item.settings[key]);
}
function defaultView(item) {
  if (!item?.outputs) return "original";
  return item.kind === "image" && item.original ? "compare" : "cutout";
}
function choose(item) {
  active = item;
  rememberSelection();
  zoom = 1;
  $("split").value = 50;
  view = defaultView(item);
  renderKey = "";
  render();
}
function setBackdrop(value) {
  backdrop = value;
  $("canvas").className = "canvas " + value;
  all("[data-bg]").forEach((el) =>
    el.setAttribute("aria-pressed", el.dataset.bg === value),
  );
}
function comparePosition() {
  const pct = Number($("split").value),
    area = $("viewport");
  $("canvas").style.setProperty("--split", pct + "%");
  const x = area.scrollLeft + (area.clientWidth * pct) / 100;
  $("art").style.setProperty(
    "--split",
    (100 * x) / Math.max(1, $("art").clientWidth) + "%",
  );
}
function zoomTo(value) {
  const previous = zoom,
    area = $("viewport");
  const cx = (area.scrollLeft + area.clientWidth / 2) / previous,
    cy = (area.scrollTop + area.clientHeight / 2) / previous;
  zoom = value;
  $("art").style.width = value * 100 + "%";
  $("art").style.height = value * 100 + "%";
  area.scrollLeft = cx * value - area.clientWidth / 2;
  area.scrollTop = cy * value - area.clientHeight / 2;
  $("fit").textContent = value === 1 ? "Fit" : Math.round(100 * value) + "%";
  $("minus").disabled = value <= 1 || !active;
  $("plus").disabled = value >= 4 || !active;
  comparePosition();
}
function drawMedia() {
  const key = [
    active?.original,
    view,
    active?.outputs?.cutout,
    active?.outputs?.video,
  ].join("|");
  if (key === renderKey) return;
  renderKey = key;
  const art = $("art");
  art.replaceChildren();
  art.classList.toggle("sample", !!active?.sample);
  $("empty").hidden = !!active;
  $("compare-tools").hidden = !active || view !== "compare";
  if (!active) return;
  const item = active;
  function media(src, layer = false) {
    const el = document.createElement(item.kind === "video" ? "video" : "img");
    if (el.tagName === "VIDEO") {
      el.controls = true;
      el.playsInline = true;
      el.preload = "metadata";
    } else
      el.alt = layer
        ? "Original " + item.name
        : view + " preview of " + item.name;
    if (layer) el.className = "original-side";
    const loaded = () => {
      const w = el.naturalWidth || el.videoWidth,
        h = el.naturalHeight || el.videoHeight;
      if (w && h && (src === item.original || !item.original)) {
        item.dimensions = w + " × " + h;
        if (active === item) $("dimensions").textContent = item.dimensions;
      }
    };
    el.addEventListener("load", loaded);
    el.addEventListener("loadedmetadata", loaded);
    el.addEventListener("error", () => {
      if (active === item && el.isConnected)
        message(
          "Your browser cannot preview this file. You can still process it and download the export.",
        );
    });
    el.src = src;
    art.append(el);
  }
  if (view === "compare") {
    media(item.outputs.cutout);
    media(item.original, true);
  } else if (view === "original") { if (item.original) media(item.original); }
  else media(item.outputs[item.kind === "video" ? "video" : view]);
  zoomTo(zoom);
}
function statusText(item) {
  if (item.state === "queued") return "Waiting · #" + item.position;
  if (item.state === "processing" && item.frame) {
    if (!item.total) return "Frame " + item.frame.toLocaleString();
    return "Frame " + item.frame.toLocaleString() + " of " + item.total.toLocaleString()
      + " · " + Math.floor(100 * item.frame / item.total) + "%";
  }
  if (item.state === "ready") return "Completed";
  if (item.state === "error") return "Failed";
  if (item.state === "cancelled") return "Cancelled";
  if (item.state === "draft") return "Ready to process";
  return item.message;
}
function orderQueue() {
  const rank = { processing: 0, queued: 1, uploading: 2, draft: 3, ready: 4, error: 4, cancelled: 4 };
  items.sort((a, b) => {
    const priority = rank[a.state] - rank[b.state];
    if (priority) return priority;
    const byTime = a.order - b.order;
    return (rank[a.state] === 4 ? -byTime : byTime) || a.index - b.index;
  });
  let position = 0;
  for (const item of items) {
    if (item.state === "queued") item.position = ++position;
  }
}
function actionButton(label, glyph, onClick) {
  const button = document.createElement("button");
  button.className = "queue-action";
  button.title = label;
  button.setAttribute("aria-label", label);
  button.append(icon(glyph));
  button.onclick = onClick;
  return button;
}
function buildRow(item) {
  const row = document.createElement("li");
  row.className = "queue-row";
  const select = document.createElement("button");
  select.className = "file-select";
  select.onclick = () => choose(item);
  const source = item.kind === "image" && (item.original || item.outputs?.cutout);
  const thumb = document.createElement(source ? "img" : "span");
  thumb.className = "thumb";
  if (source) {
    thumb.src = source;
    thumb.alt = "";
    thumb.loading = "lazy";
  } else thumb.append(icon(item.kind));
  const labels = document.createElement("span");
  labels.className = "queue-labels";
  const name = document.createElement("strong");
  name.textContent = item.name;
  name.title = item.name;
  const detail = document.createElement("small");
  const progress = document.createElement("progress");
  progress.setAttribute("aria-label", "Processing " + item.name);
  labels.append(name, detail, progress);
  select.append(thumb, labels);
  row.append(select);
  const download = actionButton("Download " + item.name, "download", () => downloadItem(item));
  const remove = actionButton("Remove " + item.name + " from queue", "close", () => hideItem(item));
  const cancel = document.createElement("button");
  cancel.className = "queue-cancel";
  cancel.textContent = "Cancel";
  cancel.setAttribute("aria-label", "Cancel " + item.name);
  cancel.onclick = () => cancelItem(item);
  row.append(cancel, download, remove);
  return { row, select, detail, progress, cancel, download, remove };
}
function drawQueue() {
  const list = $("queue-list");
  const focused = list.contains(document.activeElement) ? document.activeElement : null;
  const scroll = list.scrollTop;
  let anchor, offset;
  if (scroll > 0 && (items.length !== list.children.length ||
      items.some((item, index) => item.ui?.row !== list.children[index]))) {
    // Keep the same file in view when jobs enter or leave the rows above it.
    anchor = Array.from(list.children).find(row => row.offsetTop + row.offsetHeight > scroll);
    if (anchor) offset = anchor.offsetTop - scroll;
  }
  const rows = new Set();
  items.forEach((item, index) => {
    const ui = item.ui || (item.ui = buildRow(item));
    rows.add(ui.row);
    if (list.children[index] !== ui.row) list.insertBefore(ui.row, list.children[index] || null);
    ui.row.classList.toggle("current", item === active);
    ui.select.setAttribute("aria-pressed", item === active);
    const detail = statusText(item);
    if (ui.detail.textContent !== detail) ui.detail.textContent = detail;
    ui.progress.hidden = item.state !== "processing";
    if (item.frame && item.total) {
      ui.progress.max = item.total;
      ui.progress.value = item.frame;
    } else ui.progress.removeAttribute("value");
    ui.remove.hidden = isBusy(item);
    ui.download.hidden = !item.outputs;
    ui.cancel.hidden = !item.job || !["queued", "processing"].includes(item.state);
    ui.cancel.disabled = !!item.cancelling;
  });
  for (const row of Array.from(list.children)) {
    if (!rows.has(row)) row.remove();
  }
  if (focused?.isConnected && focused !== document.activeElement) focused.focus({ preventScroll: true });
  if (anchor) list.scrollTop = anchor.isConnected ? anchor.offsetTop - offset : scroll;
  $("queue-empty").hidden = !!items.length;
  $("count").textContent = items.length;
  const toggle = $("queue-toggle");
  toggle.hidden = items.length <= 3;
  if (toggle.hidden) list.classList.remove("expanded");
  const expanded = list.classList.contains("expanded");
  toggle.setAttribute("aria-expanded", expanded);
  toggle.textContent = expanded ? "Show less" : "View all (" + items.length + ")";
}
$("queue-toggle").onclick = () => {
  $("queue-list").classList.toggle("expanded");
  drawQueue();
};
function updateControls() {
  const video = active?.kind === "video",
    busy = isBusy(active),
    valid = processed(active);
  $("image-settings").hidden = video;
  $("video-settings").hidden = !video;
  $("video-settings").disabled = busy || !active?.original;
  $("video-options").hidden = !video;
  $("video-options").disabled = $("video-settings").disabled;
  if (video) {
    const v = selectedSettings(active);
    all("[name=video-format]").forEach(
      (el) => (el.checked = el.value === v.format),
    );
    $("color-row").hidden = v.format !== "mp4";
    $("color").value = v.color;
    $("audio").checked = v.audio;
  }
  $("file-name").textContent = active?.name || "—";
  $("file-name").title = active?.name || "";
  $("dimensions").textContent = active?.dimensions || "—";
  $("status").textContent = busy
    ? statusText(active)
    : active?.state === "error"
      ? active.message
      : active?.outputs && !valid
        ? "Settings changed"
        : valid ? "" : active?.message || "";
  $("status").dataset.state = valid && !busy ? "ready" : active?.state || "";
  $("export").disabled = !active || busy || !!active.submitting || !config || (!valid && !active.original);
  const label = busy
    ? ({ processing: "Processing…", queued: "Queued", uploading: "Importing…" })[active.state]
    : valid
      ? video
        ? "Download " + active.format.toUpperCase()
        : "Download PNG"
      : active?.state === "cancelled" ? "Retry"
      : video
        ? "Process video"
        : "Remove background";
  $("export").replaceChildren(
    icon(valid && !busy ? "download" : "scan"),
    document.createTextNode(label),
  );
  $("rerun").hidden = !valid || busy || !active?.original;
  $("rerun").disabled = !!active?.submitting;
  for (const btn of all("[data-view]")) {
    const mode = btn.dataset.view;
    btn.hidden = video && ["compare", "mask"].includes(mode);
    btn.textContent =
      mode === "cutout" && video
        ? "Result"
        : mode.charAt(0).toUpperCase() + mode.slice(1);
    btn.disabled = !active || (mode !== "original" && !active.outputs)
      || (["compare", "original"].includes(mode) && !active.original);
    btn.setAttribute("aria-pressed", mode === view);
  }
}
function render() {
  updateControls();
  drawMedia();
  drawQueue();
  setBackdrop(backdrop);
  zoomTo(zoom);
}
function save(url, filename) {
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
}
function downloadItem(item = active) {
  const video = item.kind === "video",
    variant = video ? "video" : selectedOutput;
  const name =
    item.name.replace(/\.[^.]+$/, "") +
    "-" +
    variant +
    "." +
    (video ? item.format : "png");
  save(item.outputs[variant] + (item.job ? "?download=1" : ""), name);
}
async function postJSON(url, body) {
  return responseJSON(await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }));
}
let sequence = 0;
let selectedKey;
try {
  selectedKey = sessionStorage.getItem("ben3-selection");
} catch {
  // An embedded browser may disable per-tab storage.
}
function rememberSelection() {
  try {
    if (active?.job) sessionStorage.setItem("ben3-selection", active.key);
  } catch {}
}
async function refresh() {
  const version = ++sequence;
  const jobs = await responseJSON(await fetch("/api/jobs", { cache: "no-store" }));
  if (version !== sequence) return;
  $("connection").hidden = true;
  const existing = new Map(items.map(item => [item.key, item]));
  const next = items.filter(item => !item.job);
  for (const job of jobs) {
    for (const part of job.items) {
      if (part.hidden) continue;
      const key = job.id + ":" + part.index;
      const base = "/api/jobs/" + job.id + "/" + part.index + "/";
      const item = existing.get(key) || { key };
      const becameReady = item.state !== "ready" && part.state === "ready";
      Object.assign(item, part, {
        key, job: job.id, order: job.submitted ?? job.created,
        settings: job.settings, format: job.format,
        original: part.has_original ? base + "original" : null,
      });
      if (becameReady) {
        item.outputs = item.kind === "video" ? { video: base + "video" }
          : { cutout: base + "cutout", mask: base + "mask" };
        if (item === active) view = defaultView(item);
      }
      next.push(item);
    }
  }
  items = next;
  orderQueue();
  const key = selectedKey;
  const target = key && items.find(item => item.key === key);
  selectedKey = null;
  if (target && target !== active) choose(target);
  else if (!items.includes(active) && (active !== demo || items.length)) choose(items[0] || demo);
  else render();
  rememberSelection();
}
async function poll() {
  try { await refresh(); }
  catch { $("connection").hidden = false; }
  setTimeout(poll, items.some(isBusy) ? 800 : 1800);
}
async function upload(group, draft) {
  try {
    const body = new FormData();
    for (const item of group) body.append("files", item.file, item.name);
    body.append("settings", JSON.stringify(selectedSettings(group[0])));
    if (draft) body.append("draft", "true");
    const { id } = await responseJSON(await fetch("/api/jobs", { method: "POST", body }));
    ++sequence;
    for (const [index, item] of group.entries()) {
      // A concurrent poll can see the server's new job before the upload response arrives.
      const key = id + ":" + index;
      items = items.filter(other => other === item || other.key !== key);
      item.job = id;
      item.index = index;
      item.key = key;
      delete item.ui;
      URL.revokeObjectURL(item.original);
      item.original = "/api/jobs/" + id + "/" + index + "/original";
      delete item.file;
      item.state = draft ? "draft" : "queued";
      item.message = draft ? "Ready to process" : "Queued";
    }
    rememberSelection();
  } catch (err) {
    for (const item of group) Object.assign(item, { state: "error", message: err.message });
  }
  orderQueue();
  render();
  try { await refresh(); } catch { $("connection").hidden = false; }
}
function importFiles(list, opts = config) {
  if (!config) return;
  const files = Array.from(list);
  const added = [];
  const invalid = [];
  for (const file of files) {
    if (!images.test(file.name) && !videos.test(file.name)) {
      invalid.push(file.name);
      continue;
    }
    const original = URL.createObjectURL(file);
    added.push({ key: original, original, file, name: file.name, kind: videos.test(file.name) ? "video" : "image",
      state: "uploading", message: "Importing", settings: { ...opts }, order: Date.now() / 1000, index: added.length });
  }
  message(invalid.length ? "Unsupported file type: " + invalid.join(", ") : "");
  if (!added.length) return;
  items.push(...added);
  orderQueue();
  choose(added[0]);
  // Preserve import order and group consecutive images for model batching.
  const groups = [];
  for (const item of added) {
    const previous = groups[groups.length - 1];
    if (item.kind === "image" && previous?.[0].kind === "image") previous.push(item);
    else groups.push([item]);
  }
  for (const group of groups) uploads = uploads.then(() => upload(group, group[0].kind === "video"));
}
let uploads = Promise.resolve();
async function submitItem(item) {
  if (item.submitting || isBusy(item)) return;
  item.submitting = true;
  updateControls();
  message();
  try {
    if (!item.job) {
      const file = item.file || new File([await (await fetch(item.original)).blob()], item.name);
      if (!item.sample) items = items.filter(other => other !== item);
      importFiles([file], selectedSettings(item));
      if (item.file) URL.revokeObjectURL(item.original);
      return;
    }
    const base = "/api/jobs/" + item.job;
    const url = item.state === "draft" ? base + "/start" : base + "/" + item.index + "/rerun";
    if (item.saving) await item.saving;
    const { id } = await postJSON(url, selectedSettings(item));
    selectedKey = id + ":" + (item.state === "draft" ? item.index : 0);
    await refresh();
  } catch (err) { message(err.message); }
  finally { item.submitting = false; updateControls(); }
}
async function cancelItem(item) {
  if (item.cancelling) return;
  item.cancelling = true;
  drawQueue();
  try {
    const result = await fetch("/api/jobs/" + item.job + "/" + item.index + "/cancel", { method: "POST" });
    if (!result.ok) await responseJSON(result);
    await refresh();
  } catch (err) { message(err.message); }
  finally { item.cancelling = false; drawQueue(); }
}
async function hideItem(item) {
  try {
    if (item.job) {
      const result = await fetch("/api/jobs/" + item.job + "/" + item.index + "/hide", { method: "POST" });
      if (!result.ok) await responseJSON(result);
    } else URL.revokeObjectURL(item.original);
    ++sequence;
    items = items.filter(other => other !== item);
    if (active === item) choose(items[0] || demo);
    else render();
  } catch (err) { message(err.message); }
}
function fillSettings(values) {
  for (const [key, value] of Object.entries(values)) {
    const el = controls.namedItem(key);
    if (!el) continue;
    if (el.type === "checkbox") el.checked = value;
    else el.value = value ?? "";
  }
  settingsRows();
}
function settingsRows() {
  for (const el of all("[data-source]")) {
    el.hidden = controls.source.value !== el.dataset.source;
    el.querySelector("input").required = !el.hidden;
  }
  $("compile-row").hidden = !controls.compile.checked;
}
function saveDraftSettings(item) {
  if (!item?.job || item.state !== "draft") return;
  const edits = item.edits;
  const opts = selectedSettings(item);
  item.saving = (item.saving || Promise.resolve()).then(async () => {
    if (item.edits !== edits || item.state !== "draft") return;
    try {
      await postJSON("/api/jobs/" + item.job + "/settings", opts);
      if (item.edits === edits) {
        ++sequence;
        item.settings = opts;
        delete item.edits;
      }
    } catch (err) { message(err.message); }
  });
}
function changeVideo() {
  active.edits = { ...active.edits,
    format: document.querySelector("[name=video-format]:checked").value,
    color: $("color").value,
    audio: $("audio").checked,
  };
  saveDraftSettings(active);
  updateControls();
}
const importButtons = all(".import-files, #empty");
for (const button of importButtons) button.onclick = () => $("files").click();
$("files").onchange = () => {
  importFiles($("files").files);
  $("files").value = "";
};
let depth = 0;
document.addEventListener("dragenter", (e) => {
  if (e.dataTransfer.types.includes("Files")) {
    e.preventDefault();
    depth++;
    $("drop-hint").hidden = false;
  }
});
document.addEventListener("dragover", (e) => e.preventDefault());
document.addEventListener("dragleave", () => {
  if (--depth <= 0) {
    depth = 0;
    $("drop-hint").hidden = true;
  }
});
document.addEventListener("drop", (e) => {
  e.preventDefault();
  depth = 0;
  $("drop-hint").hidden = true;
  importFiles(e.dataTransfer.files);
});
all("[data-view]").forEach(
  (btn) =>
    (btn.onclick = () => {
      message();
      view = btn.dataset.view;
      updateControls();
      drawMedia();
    }),
);
all("[data-bg]").forEach(
  (btn) => (btn.onclick = () => setBackdrop(btn.dataset.bg)),
);
$("split").oninput = comparePosition;
$("viewport").onscroll = comparePosition;
const divider = $("divider");
divider.onpointerdown = (e) => {
  divider.setPointerCapture(e.pointerId);
  $("split").focus({ preventScroll: true });
};
divider.onpointermove = (e) => {
  if (!divider.hasPointerCapture(e.pointerId)) return;
  const rect = $("canvas").getBoundingClientRect();
  $("split").value = Math.round((100 * (e.clientX - rect.left)) / rect.width);
  comparePosition();
};
new ResizeObserver(comparePosition).observe($("viewport"));
$("plus").onclick = () => zoomTo(Math.min(4, zoom + 0.5));
$("minus").onclick = () => zoomTo(Math.max(1, zoom - 0.5));
$("fit").onclick = () => zoomTo(1);
all("[name=output]").forEach(
  (el) =>
    (el.onchange = () => {
      selectedOutput = el.value;
    }),
);
all("[name=video-format], #audio, #color").forEach(
  (el) => (el.onchange = changeVideo),
);
$("export").onclick = () =>
  processed(active) ? downloadItem() : submitItem(active);
$("rerun").onclick = () => submitItem(active);
$("advanced").onclick = () => {
  fillSettings(selectedSettings(active));
  $("dialog").showModal();
};
$("close").onclick = () => $("dialog").close();
$("defaults").onclick = () => fillSettings(defaults);
controls.source.onchange = settingsRows;
controls.compile.onchange = settingsRows;
form.onsubmit = (e) => {
  e.preventDefault();
  for (const key of Object.keys(config)) {
    const el = controls.namedItem(key);
    if (!el) continue;
    const value =
      el.type === "checkbox"
        ? el.checked
        : el.type === "number"
          ? el.value === ""
            ? null
            : el.valueAsNumber
          : el.value.trim();
    config[key] = value;
    active.edits = { ...active.edits, [key]: value };
  }
  saveDraftSettings(active);
  $("dialog").close();
  updateControls();
};
async function init() {
  try {
    defaults = await responseJSON(await fetch("/api/settings"));
    config = { ...defaults };
    demo.settings = { ...defaults };
    poll();
  } catch (err) {
    message(err.message);
    $("advanced").disabled = true;
    for (const button of importButtons) button.disabled = true;
  }
  render();
}
init();
