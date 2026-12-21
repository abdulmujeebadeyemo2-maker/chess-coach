// Runs inside a hidden page owned by the Android bubble service, so the board can be read and
// analysed without opening the app. The service calls window.analyse() after saving a screenshot.
import { Chess } from "../vendor/chess.js";
import { Engine } from "./engine.js";
import { explain, describeScore } from "./explain.js";
import { loadCV, findBoard, warp, gridToPlacement, guessFen, whiteAtBottom } from "./vision.js";
import { readNet } from "./recognise.js";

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
  return { res, ok, wab: ok ? whiteAtBottom(res.grid) : true };
}

function describe(snap, fen, wab, corners, cv2, res, depth, partial) {
  const best = snap.lines[0], ex = explain(fen, best.pv, best.score, snap.lines[1] && snap.lines[1].score);
  const sign = snap.turn === "w" ? 1 : -1;
  const shown = best.score.mate != null ? (best.score.mate * sign > 0 ? "+" : "-") + "M" + Math.abs(best.score.mate) : ((best.score.cp * sign >= 0 ? "+" : "") + (best.score.cp * sign / 100).toFixed(1));
  const p1 = warpedXY(ex.from, wab), p2 = warpedXY(ex.to, wab);
  const i1 = toImage(corners, p1[0], p1[1]), i2 = toImage(corners, p2[0], p2[1]);
  return {
    grid: res.grid.map((r) => r.map((x) => x || ".").join("")), unsureSq: res.unsure.map(([r, c]) => r * 8 + c),
    mv: [Math.round(p1[1] * 8 - 0.5), Math.round(p1[0] * 8 - 0.5), Math.round(p2[1] * 8 - 0.5), Math.round(p2[0] * 8 - 0.5)],
    partial: !!partial, san: ex.san, eval: shown, reason: ex.reasons[0], unsure: res.unsure.length, depth: snap.depth, wanted: depth, fen,
    text: `Best: ${ex.san} (${shown})\n${ex.reasons[0]}`,
    arrow: { x1: i1.x / cv2.width, y1: i1.y / cv2.height, x2: i2.x / cv2.width, y2: i2.y / cv2.height },
  };
}

async function analyse(depth) {
  try {
    if (!depth) { try { depth = Number(A.getProfile("depth")) || 14; } catch (e) { depth = 14; } }
    let prof = null, fixes = [];
    try { prof = JSON.parse(A.getProfile("screen") || "null"); } catch (e) { prof = null; }      // the four corners you marked
    try { fixes = JSON.parse(A.getProfile("fixes") || "[]"); } catch (e) { fixes = []; }          // squares you corrected before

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
    if (!corners) return send({ error: "noboard" });
    if (!got.ok) return send({ error: "unreadable" });
    const { res, wab } = got;

    // the player is at the bottom of the screen and it is their turn
    let want = ""; try { want = A.getProfile("side") || ""; } catch (e) { want = ""; }      // "w" or "b" if you chose a side, otherwise the player at the bottom
    const mv = want === "w" || want === "b" ? want : (wab ? "w" : "b");
    const fen = guessFen(gridToPlacement(res.grid, wab), mv);
    try {
      const c = new Chess(fen), mover = mv, other = mv === "w" ? "b" : "w";
      for (const col of ["w", "b"]) if (c.board().flat().filter((q) => q && q.color === col).length > 16) throw new Error("too many pieces");
      const ks = []; for (const row of c.board()) for (const sq of row) if (sq && sq.type === "k") ks.push(sq.square);
      if (ks.length === 2 && Math.abs(ks[0].charCodeAt(0) - ks[1].charCodeAt(0)) <= 1 && Math.abs(Number(ks[0][1]) - Number(ks[1][1])) <= 1) throw new Error("the kings are next to each other");
      for (const row of c.board()) for (const sq of row) if (sq && sq.type === "k" && sq.color === other && c.isAttacked(sq.square, mover)) throw new Error("the side that is not to move is in check");
    } catch (e) { return send({ error: "invalid", detail: String(e.message) }); }

    const eng = getEngine(); await eng.ready;
    // one search: a first answer goes out as soon as depth 10 is reached, the rest of the search refines it
    const QUICK = 10; let sentQuick = false;
    const snap = await new Promise((resolve) => {
      eng.onDone = resolve;
      eng.onUpdate = (s) => {
        if (sentQuick || depth <= QUICK || !s.lines.length || s.lines[0].depth < QUICK) return;
        sentQuick = true; send(describe(s, fen, wab, corners, cv2, res, depth, true));
      };
      eng.analyse(fen, depth);
    });
    if (!snap.lines.length) return send({ error: "engine", detail: fen });
    send(describe(snap, fen, wab, corners, cv2, res, depth, false));
  } catch (e) { send({ error: "failed", detail: String(e && e.message || e) }); }
}
window.analyse = analyse;
try { A.ready(); } catch (e) { /* no bridge */ }
