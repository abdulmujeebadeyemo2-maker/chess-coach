import { Chess } from "../vendor/chess.js";
import { loadCV, findBoard, warp, teach, read, gridToPlacement, placementToGrid, guessFen, whiteAtBottom } from "./vision.js";

const $ = (id) => document.getElementById(id);
const GLYPH = { k: "\u265A", q: "\u265B", r: "\u265C", b: "\u265D", n: "\u265E", p: "\u265F" };
const TEXT = "\uFE0E";
const MAX = 1400;

const st = { source: "photo", img: document.createElement("canvas"), corners: null, picking: null, stream: null, cv: null, grid: null, unsure: [], wab: true, sel: null, onPosition: () => {} };

const show = (name) => { for (const id of ["scanStart", "scanPick", "scanFix"]) $(id).classList.toggle("hidden", id !== name); };
const profileKey = () => "cc_profile_" + st.source;
const getProfile = () => { try { return JSON.parse(localStorage.getItem(profileKey())); } catch { return null; } };
const saveProfile = (p) => { try { const j = JSON.stringify(p); localStorage.setItem(profileKey(), j); if (window.__saveProfileNative) window.__saveProfileNative(st.source, j); return true; } catch { return false; } };

function stopStream() { if (st.stream) { st.stream.getTracks().forEach((t) => t.stop()); st.stream = null; } $("scanVideo").classList.add("hidden"); $("scanShot").classList.add("hidden"); }

function setImage(src, w, h) {
  const k = Math.min(1, MAX / Math.max(w, h));
  st.img.width = Math.round(w * k); st.img.height = Math.round(h * k);
  st.img.getContext("2d").drawImage(src, 0, 0, st.img.width, st.img.height);
  show("scanPick");
  detect();
}
async function detect() {
  $("scanMsg").textContent = "Looking for the board...";
  st.picking = null; st.corners = null; draw();
  try {
    st.cv = await loadCV();
    st.corners = findBoard(st.cv, st.img);
    $("scanMsg").textContent = st.corners ? "Found the board (the green outline). If it is wrong, use Rotate or pick the corners yourself." : "Could not find the board by itself. Tap its four corners: top-left, top-right, bottom-right, bottom-left (as you see them).";
    if (!st.corners) startPicking();
  } catch (e) { $("scanMsg").textContent = "The vision library did not load: " + e.message; }
  draw();
}
function startPicking() { st.picking = []; st.corners = null; $("scanMsg").textContent = "Tap the 4 corners: top-left, top-right, bottom-right, bottom-left."; draw(); }
function draw() {
  const cv = $("scanCanvas"), ctx = cv.getContext("2d");
  cv.width = st.img.width; cv.height = st.img.height;
  ctx.drawImage(st.img, 0, 0);
  const pts = st.corners || st.picking || [];
  ctx.lineWidth = Math.max(3, cv.width / 250); ctx.strokeStyle = "#22c55e"; ctx.fillStyle = "#22c55e";
  if (pts.length) { ctx.beginPath(); pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y))); if (pts.length === 4) ctx.closePath(); ctx.stroke(); }
  pts.forEach((p, i) => { ctx.beginPath(); ctx.arc(p.x, p.y, ctx.lineWidth * 2, 0, 7); ctx.fill(); ctx.fillStyle = "#fff"; ctx.font = `${ctx.lineWidth * 5}px sans-serif`; ctx.fillText(["TL", "TR", "BR", "BL"][i], p.x + ctx.lineWidth * 3, p.y - ctx.lineWidth * 3); ctx.fillStyle = "#22c55e"; });
}
$("scanCanvas").addEventListener("click", (e) => {
  if (!st.picking) return;
  const r = e.target.getBoundingClientRect(), k = e.target.width / r.width;
  st.picking.push({ x: (e.clientX - r.left) * k, y: (e.clientY - r.top) * k });
  if (st.picking.length === 4) { st.corners = st.picking; st.picking = null; $("scanMsg").textContent = "Corners set."; }
  draw();
});
$("scanCorners").onclick = startPicking;
$("scanRotate").onclick = () => { if (st.corners) { st.corners = [st.corners[1], st.corners[2], st.corners[3], st.corners[0]]; draw(); } };

async function go() {
  const orient = $("scanOrient").value;
  st.wab = orient !== "top";
  const saved = getProfile() || (st.session && st.session[st.source]);
  if ($("scanMode").value === "read" && $("scanSame").checked && saved && saved.corners) {
    st.corners = saved.corners.map((q) => ({ x: q.x * st.img.width, y: q.y * st.img.height })); draw();
  }
  if (!st.corners) { $("scanMsg").textContent = "Set the four corners first."; return; }
  const warped = warp(st.cv, st.img, st.corners);
  if ($("scanMode").value === "teach") {
    if (orient === "auto") { $("scanMsg").textContent = "To teach, say where the white pieces are: bottom or top."; return; }
    const p = teach(warped, st.wab);
    p.corners = st.corners.map((q) => ({ x: q.x / st.img.width, y: q.y / st.img.height }));
    const ok = saveProfile(p);
    $("scanMsg").textContent = ok ? `Learned your ${st.source} board. Now scan any position.` : "Learned, but this browser would not save it. It will be forgotten when you close the page.";
    $("scanMode").value = "read";
    st.session = st.session || {}; st.session[st.source] = p;
    return;
  }
  const profile = getProfile() || (st.session && st.session[st.source]);
  if (!profile) { $("scanMsg").textContent = `Teach the ${st.source} board first: take a picture of the starting position and set "This picture shows" to the starting position.`; return; }
  let res = read(warped, profile, true);
  if (orient === "auto") st.wab = whiteAtBottom(res.grid);
  else if (!st.wab) res = read(warped, profile, false);
  st.grid = res.grid.map((r) => [...r]); st.unsure = res.unsure.map(([r, c]) => r * 8 + c);
  renderFix();
  show("scanFix");
}

function renderFix() {
  const el = $("fixBoard"); el.innerHTML = "";
  for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) {
    const d = document.createElement("div"), i = r * 8 + c;
    const light = st.wab ? (c + (8 - r)) % 2 === 0 : ((7 - c) + (r + 1)) % 2 === 0;
    d.className = "sq " + (light ? "l" : "d") + (st.unsure.includes(i) ? " unsure" : "") + (st.sel === i ? " pick" : "");
    const ch = st.grid[r][c];
    if (ch !== ".") { const s = document.createElement("span"); s.className = "pc " + (ch === ch.toUpperCase() ? "w" : "b"); s.textContent = GLYPH[ch.toLowerCase()] + TEXT; d.appendChild(s); }
    d.onclick = () => { st.sel = i; renderFix(); showPalette(); };
    el.appendChild(d);
  }
}
function showPalette() {
  const pal = $("fixPalette"); pal.innerHTML = ""; pal.classList.remove("hidden");
  const opts = [".", ..."KQRBNPkqrbnp"];
  for (const o of opts) {
    const b = document.createElement("button"); b.className = "pcbtn " + (o === "." ? "" : o === o.toUpperCase() ? "w" : "b");
    b.textContent = o === "." ? "Empty" : GLYPH[o.toLowerCase()] + TEXT;
    if (o === ".") b.style.fontSize = "14px";
    b.onclick = () => { const r = Math.floor(st.sel / 8), c = st.sel % 8; st.grid[r][c] = o; st.unsure = st.unsure.filter((x) => x !== st.sel); st.sel = null; pal.classList.add("hidden"); renderFix(); };
    pal.appendChild(b);
  }
}
function confirm() {
  const placement = gridToPlacement(st.grid, st.wab);
  const fen = guessFen(placement, $("fixSide").value);
  try { new Chess(fen); } catch (e) {
    $("fixErr").textContent = "That position is not valid yet (" + String(e.message).replace(/^Invalid FEN: /, "") + "). Fix the squares and try again."; $("fixErr").classList.remove("hidden"); return;
  }
  $("fixErr").classList.add("hidden"); close(); st.onPosition(fen);
}

/* ---------- sources ---------- */
$("srcCamera").onclick = async () => {
  st.source = "camera";
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { alert("This browser cannot open the camera here. Use Photo instead."); return; }
  try {
    st.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 } }, audio: false });
    const v = $("scanVideo"); v.srcObject = st.stream; v.classList.remove("hidden"); await v.play();
    $("scanShot").classList.remove("hidden");
  } catch (e) { alert("The camera did not open: " + e.message); }
};
$("scanShot").onclick = () => { const v = $("scanVideo"); const w = v.videoWidth, h = v.videoHeight; setImage(v, w, h); stopStream(); };
$("srcScreen").onclick = async () => {
  st.source = "screen";
  if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) { alert("Screen sharing is not available in this browser. On Android, use the floating bubble instead."); return; }
  try {
    const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
    const v = document.createElement("video"); v.srcObject = stream; v.muted = true; await v.play();
    await new Promise((r) => setTimeout(r, 400));
    setImage(v, v.videoWidth, v.videoHeight);
    stream.getTracks().forEach((t) => t.stop());
  } catch (e) { /* cancelled */ }
};
$("srcFile").onchange = (e) => {
  const f = e.target.files[0]; if (!f) return;
  st.source = "photo";
  const url = URL.createObjectURL(f), im = new Image();
  im.onload = () => { setImage(im, im.naturalWidth, im.naturalHeight); URL.revokeObjectURL(url); };
  im.src = url; e.target.value = "";
};
$("scanGo").onclick = go;
$("scanBack").onclick = () => { show("scanStart"); };
$("fixBack").onclick = () => show("scanPick");
$("fixGo").onclick = confirm;
function close() { stopStream(); $("scanDlg").classList.add("hidden"); }
$("scanClose").onclick = close;

export function initScan(onPosition) { st.onPosition = onPosition; $("btnScan").onclick = () => { show("scanStart"); $("scanDlg").classList.remove("hidden"); }; }
/** Used by the Android bubble: open the dialog with a picture that was already taken. */
export function openWithImage(dataUrl, source, teachMode) {
  st.source = source; $("scanDlg").classList.remove("hidden");
  if (teachMode) { $("scanMode").value = "teach"; $("scanOrient").value = "bottom"; }
  const im = new Image(); im.onload = () => setImage(im, im.naturalWidth, im.naturalHeight); im.src = dataUrl;
}
export function openCamera() { $("scanDlg").classList.remove("hidden"); show("scanStart"); $("srcCamera").click(); }
