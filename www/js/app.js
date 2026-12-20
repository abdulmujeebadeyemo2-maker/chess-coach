import { Chess } from "../vendor/chess.js";
import { Engine } from "./engine.js";
import { explain, describeScore, lineToSan } from "./explain.js";
import { initScan } from "./scan.js";
import { initNative } from "./native.js";

const $ = (id) => document.getElementById(id);
const GLYPH = { k: "\u265A", q: "\u265B", r: "\u265C", b: "\u265D", n: "\u265E", p: "\u265F" };
const TEXT = "\uFE0E";  // ask for the plain text form, not the emoji form

const S = { chess: new Chess(), sel: null, flip: false, last: null, snap: null, hint: false, engine: null, engineOk: false, depth: 14 };

/* ---------- opening: logo, then warning, then app (every launch) ---------- */
async function start() {
  const t0 = Date.now();
  try { S.engine = new Engine(); } catch (e) { S.engine = null; }
  if (S.engine) {
    S.engine.onUpdate = onUpdate; S.engine.onDone = onUpdate;
    S.engineOk = await Promise.race([S.engine.ready, new Promise((r) => setTimeout(() => r(false), 15000))]);
  }
  if (!S.engineOk) $("bootNote").textContent = "The engine did not start. See the README.";
  await new Promise((r) => setTimeout(r, Math.max(0, 1300 - (Date.now() - t0))));
  $("boot").classList.add("gone");
  $("warn").classList.remove("hidden");
}
$("warnOk").onclick = () => { $("warn").classList.add("hidden"); $("app").classList.remove("hidden"); render(); if (window.__afterWarn) { const f = window.__afterWarn; window.__afterWarn = null; f(); } };

/* ---------- board ---------- */
function render() {
  const c = S.chess, el = $("board");
  const legal = S.sel ? c.moves({ square: S.sel, verbose: true }) : [];
  const targets = new Map(legal.map((m) => [m.to, m]));
  const files = "abcdefgh";
  el.innerHTML = "";
  const inCheck = c.isCheck();
  const kingSq = inCheck ? findKing(c, c.turn()) : null;
  for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) {
    const rank = S.flip ? r + 1 : 8 - r, file = S.flip ? 7 - f : f;
    const sq = files[file] + rank;
    const d = document.createElement("div");
    d.className = "sq " + ((file + rank) % 2 === 0 ? "l" : "d");
    d.dataset.sq = sq;
    if (S.last && (S.last.from === sq || S.last.to === sq)) d.classList.add("last");
    if (S.sel === sq) d.classList.add("sel");
    if (kingSq === sq) d.classList.add("chk");
    const p = c.get(sq);
    if (p) { const s = document.createElement("span"); s.className = "pc " + p.color; s.textContent = GLYPH[p.type] + TEXT; d.appendChild(s); }
    if (targets.has(sq)) { const m = document.createElement("i"); m.className = targets.get(sq).captured ? "ring" : "dot"; d.appendChild(m); }
    if (f === 0) { const k = document.createElement("span"); k.className = "coord rk"; k.textContent = rank; d.appendChild(k); }
    if (r === 7) { const k = document.createElement("span"); k.className = "coord fl"; k.textContent = files[file]; d.appendChild(k); }
    d.onclick = () => onSquare(sq);
    el.appendChild(d);
  }
  status(); drawArrow();
}
function findKing(c, color) { for (const row of c.board()) for (const p of row) if (p && p.type === "k" && p.color === color) return p.square; }

function onSquare(sq) {
  const c = S.chess;
  if (c.isGameOver()) return;
  if (S.sel) {
    const m = c.moves({ square: S.sel, verbose: true }).filter((x) => x.to === sq);
    if (m.length) {
      if (m[0].promotion) return askPromotion(m[0].from, sq);
      return play({ from: S.sel, to: sq });
    }
  }
  const p = c.get(sq);
  S.sel = p && p.color === c.turn() ? sq : null;
  render();
}
function askPromotion(from, to) {
  const row = $("promoRow"); row.innerHTML = "";
  for (const t of ["q", "r", "b", "n"]) {
    const b = document.createElement("button"); b.className = "pcbtn"; b.textContent = GLYPH[t] + TEXT;
    b.onclick = () => { $("promoDlg").classList.add("hidden"); play({ from, to, promotion: t }); };
    row.appendChild(b);
  }
  $("promoDlg").classList.remove("hidden");
}
function play(move) {
  const m = S.chess.move(move);
  S.last = { from: m.from, to: m.to }; S.sel = null; S.snap = null;
  afterChange();
}
function afterChange() {
  render(); clearCoach();
  if ($("auto").checked && !S.chess.isGameOver()) analyse();
}
function status() {
  const c = S.chess, who = c.turn() === "w" ? "White" : "Black";
  let t = `${who} to move`;
  if (c.isCheckmate()) t = `Checkmate. ${who === "White" ? "Black" : "White"} wins.`;
  else if (c.isStalemate()) t = "Draw by stalemate.";
  else if (c.isInsufficientMaterial()) t = "Draw: not enough pieces to checkmate.";
  else if (c.isThreefoldRepetition()) t = "Draw by repetition.";
  else if (c.isDraw()) t = "Draw.";
  else if (c.isCheck()) t += " (in check)";
  $("status").textContent = t;
}

/* ---------- analysis and coaching ---------- */
function analyse() {
  if (!S.engineOk) { $("coachBody").innerHTML = "The engine is not running. Open the app through a web server (see the README)."; return; }
  if (S.chess.isGameOver()) { $("coachBody").textContent = "The game is over."; return; }
  $("coachBody").innerHTML = "Thinking...";
  S.snap = null;
  S.engine.analyse(S.chess.fen(), S.depth);
}
function clearCoach() {
  $("coachBody").innerHTML = "Press <b>Best move</b> to see what the engine recommends and why.";
  $("alts").textContent = "Nothing yet."; $("alts").classList.add("muted");
  $("depthTxt").textContent = ""; $("prog").style.width = "0"; setEval(null);
  if (S.engine) S.engine.stop();
}
function onUpdate(snap) {
  if (snap.fen !== S.chess.fen() || !snap.lines.length) return;
  S.snap = snap;
  $("depthTxt").textContent = `depth ${snap.depth}/${S.depth}` + (snap.searching ? "" : " · done");
  $("prog").style.width = Math.min(100, (snap.depth / S.depth) * 100) + "%";
  const best = snap.lines[0];
  setEval(best.score, snap.turn);
  const fen = snap.fen;
  const ex = explain(fen, best.pv, best.score, snap.lines[1] && snap.lines[1].score);
  S.hintMove = ex.from ? { from: ex.from, to: ex.to } : null;
  if (!snap.searching && window.__fromBubble && S.tellBubble) {
    window.__fromBubble = false;
    S.tellBubble(`Best: ${ex.san} (${fmt(best.score, snap.turn)})\n${ex.reasons[0]}`);
  }
  const li = (t) => `<li>${t}</li>`;
  $("coachBody").innerHTML =
    `<div class="big">${ex.san}</div>` +
    `<div class="muted">${describeScore(best.score)}</div>` +
    `<ul>${ex.reasons.map(li).join("")}</ul>` +
    `<div class="line">${lineToSan(fen, best.pv, 8)}</div>` +
    `<div class="dlg-row" style="justify-content:flex-start"><button id="playBest">Play this move</button></div>`;
  $("playBest").onclick = () => { if (S.hintMove) play(S.hintMove); };
  const alts = snap.lines.slice(1);
  $("alts").classList.toggle("muted", !alts.length);
  $("alts").innerHTML = alts.length ? alts.map((l) => {
    const e = explain(fen, l.pv, l.score);
    return `<div><span>${e.san}</span><span class="muted">${fmt(l.score, snap.turn)}</span></div>`;
  }).join("") : "Nothing yet.";
  drawArrow();
}
function whitePov(score, turn) {
  const sign = turn === "w" ? 1 : -1;
  return score.mate != null ? { mate: score.mate * sign } : { cp: score.cp * sign };
}
function fmt(score, turn) {
  const s = whitePov(score, turn);
  if (s.mate != null) return (s.mate > 0 ? "+" : "-") + "M" + Math.abs(s.mate);
  return (s.cp >= 0 ? "+" : "") + (s.cp / 100).toFixed(1);
}
function setEval(score, turn) {
  const bar = $("evalbar"), fill = $("evalfill"), txt = $("evaltxt");
  if (!score) { fill.style.height = "50%"; txt.textContent = "0.0"; bar.classList.remove("dark"); return; }
  const s = whitePov(score, turn);
  const pct = s.mate != null ? (s.mate > 0 ? 100 : 0) : 50 + 50 * (2 / (1 + Math.exp(-s.cp / 400)) - 1);
  fill.style.height = Math.max(2, Math.min(98, pct)) + "%";
  txt.textContent = fmt(score, turn);
  bar.classList.toggle("dark", pct > 60);
  // keep the number readable: show it on the larger side
  txt.style.bottom = pct > 60 ? "auto" : "3px"; txt.style.top = pct > 60 ? "3px" : "auto";
}
function drawArrow() {
  const svg = $("arrow"); svg.innerHTML = "";
  if (!S.hintMove || !S.snap || S.snap.fen !== S.chess.fen()) return;
  const pos = (sq) => { const f = sq.charCodeAt(0) - 97, r = Number(sq[1]) - 1; return S.flip ? [7 - f + 0.5, r + 0.5] : [f + 0.5, 7 - r + 0.5]; };
  const [x1, y1] = pos(S.hintMove.from), [x2, y2] = pos(S.hintMove.to);
  const dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy), ux = dx / len, uy = dy / len;
  const ex = x2 - ux * 0.35, ey = y2 - uy * 0.35;
  svg.innerHTML =
    `<line x1="${x1}" y1="${y1}" x2="${ex}" y2="${ey}" stroke="rgba(34,197,94,.85)" stroke-width="0.2" stroke-linecap="round"/>` +
    `<polygon points="${x2},${y2} ${ex - uy * 0.22},${ey + ux * 0.22} ${ex + uy * 0.22},${ey - ux * 0.22}" fill="rgba(34,197,94,.85)"/>`;
}

/* ---------- controls ---------- */
$("btnHint").onclick = analyse;
$("btnNew").onclick = () => { S.chess = new Chess(); S.last = null; S.sel = null; S.snap = null; S.hintMove = null; afterChange(); };
$("btnUndo").onclick = () => { if (S.chess.undo()) { const h = S.chess.history({ verbose: true }); S.last = h.length ? { from: h[h.length - 1].from, to: h[h.length - 1].to } : null; S.sel = null; S.snap = null; S.hintMove = null; afterChange(); } };
$("btnFlip").onclick = () => { S.flip = !S.flip; render(); };
$("auto").onchange = () => { if ($("auto").checked) analyse(); };
// depth is remembered between launches and shared with the floating bubble
function setDepth(d, save) {
  S.depth = Math.max(8, Math.min(30, Number(d) || 14));
  $("depth").value = S.depth; $("depthVal").textContent = S.depth;
  if (!save) return;
  try { localStorage.setItem("cc_depth", String(S.depth)); } catch (e) { /* ignore */ }
  if (window.__saveProfileNative) window.__saveProfileNative("depth", String(S.depth));
}
try { const d = localStorage.getItem("cc_depth"); if (d) setDepth(d, false); } catch (e) { /* ignore */ }
$("depth").oninput = (e) => setDepth(e.target.value, true);
$("btnLoad").onclick = () => { $("loadErr").classList.add("hidden"); $("loadDlg").classList.remove("hidden"); $("loadText").focus(); };
$("loadCancel").onclick = () => $("loadDlg").classList.add("hidden");
$("loadGo").onclick = () => {
  const text = $("loadText").value.trim();
  const c = new Chess();
  let ok = false;
  try { c.loadPgn(text); ok = c.history().length > 0; } catch { ok = false; }
  if (!ok) { try { const f = new Chess(text); S.chess = f; ok = true; } catch { ok = false; } } else S.chess = c;
  if (!ok) { $("loadErr").textContent = "That is not a valid FEN or PGN."; $("loadErr").classList.remove("hidden"); return; }
  const h = S.chess.history({ verbose: true });
  S.last = h.length ? { from: h[h.length - 1].from, to: h[h.length - 1].to } : null;
  S.sel = null; S.snap = null; S.hintMove = null;
  $("loadDlg").classList.add("hidden"); afterChange();
};

function loadFen(fen) {
  S.chess = new Chess(fen); S.last = null; S.sel = null; S.snap = null; S.hintMove = null;
  afterChange(); analyse();
}
initScan(loadFen);
initNative(S);
window.__coach = S; window.__loadFen = loadFen;   // handy for testing
start();
