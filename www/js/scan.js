import { Chess } from "../vendor/chess.js";
import { loadCV, findBoard, warp, gridToPlacement, placementToGrid, guessFen, whiteAtBottom } from "./vision.js";
import { readNet, patches, applyFixes, rememberFix } from "./recognise.js";
import { addSample } from "./samples.js";
import { snapToLast } from "./continuity.js";

const $ = (id) => document.getElementById(id);
const GLYPH = { k: "\u265A", q: "\u265B", r: "\u265C", b: "\u265D", n: "\u265E", p: "\u265F" };
const TEXT = "\uFE0E";
const MAX = 1400;

const st = { source: "photo", img: document.createElement("canvas"), corners: null, picking: null, stream: null, cv: null, grid: null, unsure: [], wab: true, sel: null, pinned: null, sidePref: null, warped: null, onPosition: () => {} };

const show = (name) => { for (const id of ["scanStart", "scanPick", "scanFix"]) $(id).classList.toggle("hidden", id !== name); };
const FIXES_KEY = "cc_fixes";
const getFixes = () => { try { return JSON.parse(localStorage.getItem(FIXES_KEY)) || []; } catch { return []; } };
const saveFixes = (f) => { try { const j = JSON.stringify(f); localStorage.setItem(FIXES_KEY, j); if (window.__saveProfileNative) window.__saveProfileNative("fixes", j); } catch { /* ignore */ } };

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
  const pin = st.pinned; st.pinned = null;
  try {
    st.cv = await loadCV();
    if (pin) {   // the corners you marked on the bubble: no searching
      st.corners = pin.map((q) => ({ x: q.x * st.img.width, y: q.y * st.img.height }));
      $("scanMsg").textContent = "Using the corners you marked. Reading it..."; draw(); setTimeout(go, 50); return;
    }
    st.corners = findBoard(st.cv, st.img);
    $("scanMsg").textContent = st.corners ? "Found the board (the green outline). Reading it..." : "Could not find the board by itself. Tap its four corners: top-left, top-right, bottom-right, bottom-left (as you see them).";
    if (!st.corners) startPicking();
  } catch (e) { $("scanMsg").textContent = "The vision library did not load: " + e.message; }
  draw();
  if (st.corners) setTimeout(go, 50);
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
  if (!st.corners) { $("scanMsg").textContent = "Set the four corners first."; return; }
  const orient = $("scanOrient").value;
  const warped = warp(st.cv, st.img, st.corners);
  const res = readNet(warped, getFixes());
  st.wab = orient === "auto" ? whiteAtBottom(res.grid) : orient !== "top";
  st.patches = res.patches; st.firstGrid = res.grid.map((r) => [...r]);
  let snapped = 0;
  try {   // the same game as last time? then this board is the last position plus a move or two, which settles doubtful squares
    const last = JSON.parse(localStorage.getItem("cc_last") || "null");
    if (last && last.fen && Date.now() - last.t < 30 * 60 * 1000) {
      const sn = snapToLast(res, st.wab, last.fen);
      if (sn) { snapped = sn.changed.length; if (snapped) res.grid = sn.grid; res.unsure = []; }
    }
  } catch (e) { /* no last position */ }
  if (snapped) $("scanMsg").textContent = "Used your last position to fix " + snapped + " square" + (snapped === 1 ? "" : "s") + ". Check the board below.";
  st.grid = res.grid.map((r) => [...r]); st.unsure = res.unsure.map(([r, c]) => r * 8 + c);
  st.warped = warped;
  const sp = st.sidePref; st.sidePref = null;
  $("fixSide").value = sp === "w" || sp === "b" ? sp : (st.wab ? "w" : "b");          // the player at the bottom of the picture is assumed to be the one to move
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
/** Throws if the position cannot happen in a real game: bad FEN, or the player who just moved left their own king in check. */
function checkPosition(fen) {
  const c = new Chess(fen), mover = fen.split(" ")[1], other = mover === "w" ? "b" : "w";
  { const rows = fen.split(" ")[0].split("/"); if (/[Pp]/.test(rows[0] + rows[7])) throw new Error("a pawn on the first or last row"); const all = rows.join(""); if ((all.match(/K/g) || []).length !== 1 || (all.match(/k/g) || []).length !== 1) throw new Error("each side needs exactly one king"); const cnt = (ch) => (all.match(new RegExp(ch, "g")) || []).length; for (const [P, Q, R, B, N] of [["P", "Q", "R", "B", "N"], ["p", "q", "r", "b", "n"]]) if (cnt(P) > 8 || cnt(P) + Math.max(0, cnt(Q) - 1) + Math.max(0, cnt(R) - 2) + Math.max(0, cnt(B) - 2) + Math.max(0, cnt(N) - 2) > 8) throw new Error("more pieces than a real game could have"); }
  const ks = []; for (const row of c.board()) for (const sq of row) if (sq && sq.type === "k") ks.push(sq.square);
  if (ks.length === 2 && Math.abs(ks[0].charCodeAt(0) - ks[1].charCodeAt(0)) <= 1 && Math.abs(Number(ks[0][1]) - Number(ks[1][1])) <= 1) throw new Error("the two kings are next to each other, so some squares are wrong");
  for (const col of ["w", "b"]) if (c.board().flat().filter((q) => q && q.color === col).length > 16) throw new Error("too many " + (col === "w" ? "white" : "black") + " pieces (more than 16)");
  for (const row of c.board()) for (const sq of row) if (sq && sq.type === "k" && sq.color === other && c.isAttacked(sq.square, mover)) throw new Error("the side that is not to move is in check, so the squares or the side to move are wrong");
}
function confirm() {
  try {   // what you confirmed is the truth: keep a picture of every piece (and every fix) so the next scan of the same board is easier
    const fixes = getFixes();
    for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) {
      if (!st.patches) break;
      const ch = st.grid[r][c], changed = ch !== st.firstGrid[r][c];
      if (changed) rememberFix(fixes, st.patches[r * 8 + c], ch, 0.01);
      else if (ch !== ".") rememberFix(fixes, st.patches[r * 8 + c], ch, 0.05);
    }
    saveFixes(fixes.slice(-400));
  } catch (e) { /* ignore */ }
  try {   // keep the board and the right answer so it can be used for training later
    if (st.warped) addSample({ t: Date.now(), source: st.source, wab: st.wab, side: $("fixSide").value,
      truth: st.grid.map((r) => r.join("")), read: st.firstGrid.map((r) => r.join("")), unsure: st.unsure.slice(), img: st.warped.toDataURL("image/jpeg", 0.85) });
  } catch (e) { /* ignore */ }
  const placement = gridToPlacement(st.grid, st.wab);
  const fen = guessFen(placement, $("fixSide").value);
  try { checkPosition(fen); } catch (e) {
    $("fixErr").textContent = "That position is not valid yet (" + String(e.message).replace(/^Invalid FEN: /, "") + "). Fix the squares and try again."; $("fixErr").classList.remove("hidden"); return;
  }
  try { const rec = JSON.stringify({ fen, t: Date.now() }); localStorage.setItem("cc_last", rec); if (window.__saveProfileNative) window.__saveProfileNative("last", rec); } catch (e) { /* ignore */ }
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
export function openWithImage(dataUrl, source, opts) {
  st.source = source;
  st.pinned = opts && Array.isArray(opts.corners) && opts.corners.length === 4 ? opts.corners : null;
  st.sidePref = opts && opts.side || null; $("scanDlg").classList.remove("hidden");
  const im = new Image(); im.onload = () => setImage(im, im.naturalWidth, im.naturalHeight); im.src = dataUrl;
}
export function openCamera() { $("scanDlg").classList.remove("hidden"); show("scanStart"); $("srcCamera").click(); }
