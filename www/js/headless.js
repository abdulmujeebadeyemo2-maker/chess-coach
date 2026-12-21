// Runs inside a hidden page owned by the Android bubble service, so the board can be read and
// analysed without opening the app. The service calls window.analyse() after saving a screenshot.
import { Chess } from "../vendor/chess.js";
import { Engine } from "./engine.js";
import { explain, describeScore } from "./explain.js";
import { loadCV, findBoard, warp, gridToPlacement, placementToGrid, guessFen, whiteAtBottom } from "./vision.js";
import { readNet, CLASSES } from "./recognise.js";
import { snapToLast } from "./continuity.js";

const A = window.Android;
const send = (o) => { try { A.onResult(JSON.stringify(o)); } catch (e) { /* no bridge */ } };
let engine = null;

function loadImage(src) {
  return new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = () => rej(new Error("could not load the screen picture")); im.src = src; });
}
const MAX = 1400;

function square(r, c, wab) { return wab ? "abcdefgh"[c] + (8 - r) : "abcdefgh"[7 - c] + (r + 1); }
function warpedXY(sq, wab) {
  const file = sq.charCodeAt(0) - 97, rank = Number(sq[1]);
  const col = wab ? file : 7 - file, row = wab ? 8 - rank : rank - 1;
  return [(col + 0.5) / 8, (row + 0.5) / 8];           // 0..1 across the straightened board
}
function toImage(corners, u, v) {                         // bilinear between the four corners
  const [tl, tr, br, bl] = corners;
  const top = { x: tl.x + (tr.x - tl.x) * u, y: tl.y + (tr.y - tl.y) * u };
  const bot = { x: bl.x + (br.x - bl.x) * u, y: bl.y + (br.y - bl.y) * u };
  return { x: top.x + (bot.x - top.x) * v, y: top.y + (bot.y - top.y) * v };
}

// Start the slow things (OpenCV and the engine) as soon as the hidden page opens, so the first read does not wait for them.
const cvReady = loadCV().catch(() => null);
function getEngine() {
  if (!engine) { engine = new Engine(); engine.ready.then(() => { try { engine._send("setoption name MultiPV value 2"); } catch (e) { /* ignore */ } }); }
  return engine;
}
getEngine();

function readBoard(cv, cv2, corners, fixes) {
  const warped = warp(cv, cv2, corners);
  const res = readNet(warped, fixes);
  const flat = res.grid.flat();
  const ok = flat.filter((x) => x === "K").length === 1 && flat.filter((x) => x === "k").length === 1;
  return { res, ok, warped, wab: whiteAtBottom(res.grid) };
}

function describe(snap, fen, ctx, depth, partial) {
  const { wab, corners, cv2, res } = ctx;
  const best = snap.lines[0], ex = explain(fen, best.pv, best.score, snap.lines[1] && snap.lines[1].score);
  const sign = snap.turn === "w" ? 1 : -1;
  const shown = best.score.mate != null ? (best.score.mate * sign > 0 ? "+" : "-") + "M" + Math.abs(best.score.mate) : ((best.score.cp * sign >= 0 ? "+" : "") + (best.score.cp * sign / 100).toFixed(1));
  const p1 = warpedXY(ex.from, wab), p2 = warpedXY(ex.to, wab);
  const i1 = toImage(corners, p1[0], p1[1]), i2 = toImage(corners, p2[0], p2[1]);
  return {
    grid: res.grid.map((r) => r.map((x) => x || ".").join("")), unsureSq: res.unsure.map(([r, c]) => r * 8 + c),
    mv: [Math.round(p1[1] * 8 - 0.5), Math.round(p1[0] * 8 - 0.5), Math.round(p2[1] * 8 - 0.5), Math.round(p2[0] * 8 - 0.5)],
    partial: !!partial, san: ex.san, eval: shown, reason: ex.reasons[0], unsure: res.unsure.length, depth: snap.depth, wanted: depth, fen,
    snapped: ctx.snapped || 0,
    text: `Best: ${ex.san} (${shown})\n${ex.reasons[0]}`,
    arrow: { x1: i1.x / cv2.width, y1: i1.y / cv2.height, x2: i2.x / cv2.width, y2: i2.y / cv2.height },
  };
}

/** Throws if the position cannot happen in a real game. */
function validate(fen, mv) {
  const c = new Chess(fen), other = mv === "w" ? "b" : "w";
  { const rows = fen.split(" ")[0].split("/"); if (/[Pp]/.test(rows[0] + rows[7])) throw new Error("a pawn on the first or last row"); const all = rows.join(""); if ((all.match(/K/g) || []).length !== 1 || (all.match(/k/g) || []).length !== 1) throw new Error("each side needs exactly one king"); const cnt = (ch) => (all.match(new RegExp(ch, "g")) || []).length; for (const [P, Q, R, B, N] of [["P", "Q", "R", "B", "N"], ["p", "q", "r", "b", "n"]]) if (cnt(P) > 8 || cnt(P) + Math.max(0, cnt(Q) - 1) + Math.max(0, cnt(R) - 2) + Math.max(0, cnt(B) - 2) + Math.max(0, cnt(N) - 2) > 8) throw new Error("more pieces than a real game could have"); }
  for (const col of ["w", "b"]) if (c.board().flat().filter((q) => q && q.color === col).length > 16) throw new Error("too many pieces");
  const ks = []; for (const row of c.board()) for (const sq of row) if (sq && sq.type === "k") ks.push(sq.square);
  if (ks.length === 2 && Math.abs(ks[0].charCodeAt(0) - ks[1].charCodeAt(0)) <= 1 && Math.abs(Number(ks[0][1]) - Number(ks[1][1])) <= 1) throw new Error("the kings are next to each other");
  for (const row of c.board()) for (const sq of row) if (sq && sq.type === "k" && sq.color === other && c.isAttacked(sq.square, mv)) throw new Error("the side that is not to move is in check");
}

const search = (eng, fen, depth, onUpdate) => new Promise((resolve) => { eng.onDone = resolve; eng.onUpdate = onUpdate || (() => {}); eng.analyse(fen, depth); });
let gen = 0, ctx = null;     // gen changes with every new picture; ctx is the board being worked on (for answers and feedback)

/** Reads the picture: finds the board, reads the squares, uses the last position of this game to settle doubtful ones. */
async function read() {
  let prof = null, fixes = [], last = null;
  try { prof = JSON.parse(A.getProfile("screen") || "null"); } catch (e) { prof = null; }      // the four corners you marked
  try { fixes = JSON.parse(A.getProfile("fixes") || "[]"); } catch (e) { fixes = []; }          // squares you corrected before
  try { last = JSON.parse(A.getProfile("last") || "null"); } catch (e) { last = null; }         // the last position you were given advice for

  const im = await loadImage("shot.jpg?t=" + Date.now());
  const k = Math.min(1, MAX / Math.max(im.naturalWidth, im.naturalHeight));
  const cv2 = document.createElement("canvas");
  cv2.width = Math.round(im.naturalWidth * k); cv2.height = Math.round(im.naturalHeight * k);
  cv2.getContext("2d").drawImage(im, 0, 0, cv2.width, cv2.height);

  const cv = await cvReady || await loadCV();
  let corners = null, got = null;
  if (prof && prof.corners && prof.corners.length === 4) {                // your corners first: no searching at all
    corners = prof.corners.map((q) => ({ x: q.x * cv2.width, y: q.y * cv2.height }));
    got = readBoard(cv, cv2, corners, fixes);
  }
  if (!got || !got.ok) {                                                   // nothing marked, or it did not read: look for the board
    const auto = findBoard(cv, cv2);
    if (auto) { const g2 = readBoard(cv, cv2, auto, fixes); if (g2.ok || !got) { corners = auto; got = g2; } }
  }
  if (!corners) return { error: "noboard" };
  const c = { corners, cv2, warped: got.warped, res: got.res, wab: got.wab, verified: {}, asked: [], snapped: 0, first: got.res.grid.map((r) => r.join("")) };
  // the same game as last time? then the new board must be the old one plus a move or two
  if (last && last.fen && Date.now() - last.t < 30 * 60 * 1000 && (got.ok || got.res.probs)) {
    const sn = snapToLast(got.res, got.wab, last.fen);
    if (sn && sn.changed.length) { c.res.grid = sn.grid; c.res.unsure = []; c.snapped = sn.changed.length; c.snapFen = sn.fen; }
    else if (sn) { c.res.unsure = []; }
  }
  const flat = c.res.grid.flat();
  c.ok = flat.filter((x) => x === "K").length === 1 && flat.filter((x) => x === "k").length === 1;
  if (c.ok) c.wab = whiteAtBottom(c.res.grid);
  return c;
}

function cropOf(c, r, col) {
  const s = 64, crop = document.createElement("canvas"); crop.width = crop.height = 80;
  crop.getContext("2d").drawImage(c.warped, col * s, r * s, s, s, 0, 0, 80, 80);
  return crop.toDataURL("image/jpeg", 0.8);
}

/** The board is not a possible position: find the smallest change of doubtful squares that would make it one, and ask about those. */
function repairQuestions(c, mv) {
  const sq = [];
  for (let r = 0; r < 8; r++) for (let col = 0; col < 8; col++) {
    const i = r * 8 + col; if (c.verified[i]) continue;
    const p = c.res.probs[i], cur = c.res.grid[r][col] || ".", ci = CLASSES.indexOf(cur);
    let bi = -1; for (let k = 0; k < 13; k++) if (k !== ci && (bi < 0 || p[k] > p[bi])) bi = k;
    if (bi >= 0 && p[bi] > 0.003) sq.push({ r, c: col, cur, alt: CLASSES[bi], cost: Math.log(Math.max(1e-4, p[ci])) - Math.log(p[bi]) });
  }
  sq.sort((a, b) => a.cost - b.cost);
  const top = sq.slice(0, 10);
  const okWith = (flips) => {
    const g = c.res.grid.map((row) => [...row]); for (const f of flips) g[f.r][f.c] = f.alt;
    try { validate(guessFen(gridToPlacement(g, c.wab), mv), mv); return true; } catch (e) { return false; }
  };
  let best = null;
  for (const f of top) if (okWith([f]) && (!best || f.cost < best.cost)) best = { flips: [f], cost: f.cost };
  if (!best) for (let a = 0; a < Math.min(8, top.length); a++) for (let b = a + 1; b < Math.min(8, top.length); b++) {
    const cost = top[a].cost + top[b].cost;
    if ((!best || cost < best.cost) && okWith([top[a], top[b]])) best = { flips: [top[a], top[b]], cost };
  }
  if (!best) return [];
  return best.flips.map((f) => ({ r: f.r, c: f.c, opts: [f.cur, f.alt], img: cropOf(c, f.r, f.c) }));
}

/** From the (possibly corrected) squares to the advice. */
async function solve(c, depth, myGen) {
  let want = ""; try { want = A.getProfile("side") || ""; } catch (e) { want = ""; }      // "w" or "b" if you chose a side, otherwise the player at the bottom
  const mv = want === "w" || want === "b" ? want : (c.wab ? "w" : "b");
  c.mv = mv;
  let fen = guessFen(gridToPlacement(c.res.grid, c.wab), mv);
  if (c.snapFen) { const cast = c.snapFen.split(" ")[2]; if (cast && cast !== "-") fen = fen.split(" ").map((x, i) => (i === 2 ? cast : x)).join(" "); }
  let problem = c.ok ? null : "each side needs exactly one king";
  if (!problem) { try { validate(fen, mv); } catch (e) { problem = String(e.message); } }
  if (problem) {                          // not a possible position: ask about the doubtful squares instead of giving up
    const rq = repairQuestions(c, mv);
    return rq.length ? send({ ask: rq, invalid: true, detail: problem }) : send({ error: c.ok ? "invalid" : "unreadable", detail: problem });
  }
  c.fen = fen;

  const eng = getEngine(); await eng.ready;
  // one search: a first answer goes out as soon as depth 10 is reached, the rest of the search refines it
  const QUICK = 10; let sentQuick = false;
  const snap = await search(eng, fen, depth, (s) => {
    if (myGen !== gen || sentQuick || depth <= QUICK || !s.lines.length || s.lines[0].depth < QUICK) return;
    sentQuick = true; send(describe(s, fen, c, depth, true));
  });
  if (myGen !== gen) return;
  if (!snap.lines.length) return send({ error: "engine", detail: fen });
  send(describe(snap, fen, c, depth, false));
  askAbout(c, mv, snap, myGen);
}

/** Squares worth one tap: unsure ones where the other guess would change the best move. */
async function askAbout(c, mv, finalSnap, myGen) {
  try {
    const cands = [];
    for (const [r, col] of c.res.unsure) {
      const s = r * 8 + col; if (c.verified[s]) continue;
      const p = c.res.probs[s], cur = c.res.grid[r][col] || ".";
      let bi = -1; for (let i = 0; i < 13; i++) if (CLASSES[i] !== cur && (bi < 0 || p[i] > p[bi])) bi = i;
      if (bi >= 0 && p[bi] >= 0.12) cands.push({ r, c: col, cur, alt: CLASSES[bi], pc: p[CLASSES.indexOf(cur)] });
    }
    cands.sort((x, y) => x.pc - y.pc);
    const eng = getEngine(), out = [];
    let baseMove = null;
    for (const q of cands.slice(0, 3)) {
      if (myGen !== gen) return;
      const g = c.res.grid.map((row) => [...row]); g[q.r][q.c] = q.alt;
      const fen2 = guessFen(gridToPlacement(g, c.wab), mv);
      try { validate(fen2, mv); } catch (e) { continue; }           // that guess is an impossible position: no need to ask
      if (baseMove === null) { const b = await search(eng, c.fen, 8); if (myGen !== gen) return; baseMove = b.lines.length ? b.lines[0].pv[0] : ""; }
      const alt = await search(eng, fen2, 8);
      if (myGen !== gen) return;
      if (alt.lines.length && alt.lines[0].pv[0] !== baseMove) {
        out.push({ r: q.r, c: q.c, opts: [q.cur, q.alt], img: cropOf(c, q.r, q.c) });
        if (out.length >= 2) break;
      }
    }
    if (out.length && myGen === gen) send({ ask: out });
  } catch (e) { /* questions are a bonus: never break the answer */ }
}

function saveSample(c, verified, note) {
  try {
    if (!A.sample || !c) return;
    A.sample(JSON.stringify({ t: Date.now(), source: "bubble", wab: c.wab, side: c.mv, read: c.first, grid: c.res.grid.map((r) => r.join("")), verified, snapped: c.snapped, asked: c.asked, note,
      img: c.warped.toDataURL("image/jpeg", 0.85) }));
  } catch (e) { /* ignore */ }
}

async function analyse(depth) {
  const myGen = ++gen;
  try {
    if (!depth) { try { depth = Number(A.getProfile("depth")) || 14; } catch (e) { depth = 14; } }
    const c = await read();
    if (c.error) return send({ error: c.error });
    ctx = c; ctx.depth = depth;
    await solve(c, depth, myGen);
  } catch (e) { send({ error: "failed", detail: String(e && e.message || e) }); }
}

/** You answered a question: the square is now known. Redo the advice with it. */
async function answer(r, col, piece) {
  if (!ctx) return;
  const c = ctx, myGen = ++gen;
  try {
    const s = r * 8 + col;
    c.asked.push({ sq: s, options: [c.res.grid[r][col], piece], chosen: piece });
    c.res.grid[r][col] = piece; c.verified[s] = piece;
    c.res.unsure = c.res.unsure.filter(([a, b]) => !(a === r && b === col));
    saveSample(c, Object.keys(c.verified).map(Number), "answered");
    const flat = c.res.grid.flat(); c.ok = flat.filter((x) => x === "K").length === 1 && flat.filter((x) => x === "k").length === 1;
    await solve(c, c.depth || 14, myGen);
  } catch (e) { send({ error: "failed", detail: String(e && e.message || e) }); }
}

/** Thumbs up: every square on this board was right. */
function feedback(kind) {
  if (!ctx) return;
  if (kind === "up") saveSample(ctx, Array.from({ length: 64 }, (_, i) => i), "looks right");
}

window.analyse = analyse;
window.answer = answer;
window.feedback = feedback;
try { A.ready(); } catch (e) { /* no bridge */ }
