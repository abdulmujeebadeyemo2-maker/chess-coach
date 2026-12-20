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

async function analyse(depth) {
  try {
    if (!depth) { try { depth = Number(A.getProfile("depth")) || 14; } catch (e) { depth = 14; } }
    let prof = null, fixes = [];
    try { prof = JSON.parse(A.getProfile("screen") || "null"); } catch (e) { prof = null; }      // an older saved board place, used only if the board cannot be found
    try { fixes = JSON.parse(A.getProfile("fixes") || "[]"); } catch (e) { fixes = []; }          // squares you corrected before

    const im = await loadImage("shot.jpg?t=" + Date.now());
    const k = Math.min(1, MAX / Math.max(im.naturalWidth, im.naturalHeight));
    const cv2 = document.createElement("canvas");
    cv2.width = Math.round(im.naturalWidth * k); cv2.height = Math.round(im.naturalHeight * k);
    cv2.getContext("2d").drawImage(im, 0, 0, cv2.width, cv2.height);

    const cv = await loadCV();
    let corners = findBoard(cv, cv2);
    if (!corners && prof && prof.corners) corners = prof.corners.map((q) => ({ x: q.x * cv2.width, y: q.y * cv2.height }));
    if (!corners) return send({ error: "noboard" });

    const warped = warp(cv, cv2, corners);
    const res = readNet(warped, fixes);
    const wab = whiteAtBottom(res.grid);
    const flat = res.grid.flat();
    if (flat.filter((x) => x === "K").length !== 1 || flat.filter((x) => x === "k").length !== 1) return send({ error: "unreadable" });

    // the player is at the bottom of the screen and it is their turn
    const fen = guessFen(gridToPlacement(res.grid, wab), wab ? "w" : "b");
    try {
      const c = new Chess(fen), other = wab ? "b" : "w", mover = wab ? "w" : "b";
      for (const row of c.board()) for (const sq of row) if (sq && sq.type === "k" && sq.color === other && c.isAttacked(sq.square, mover)) throw new Error("the side that is not to move is in check");
    } catch (e) { return send({ error: "invalid", detail: String(e.message) }); }

    if (!engine) { engine = new Engine(); await engine.ready; }
    const snap = await new Promise((resolve) => { engine.onDone = resolve; engine.onUpdate = () => {}; engine.analyse(fen, depth); });
    const lines = snap.lines; if (!lines.length) return send({ error: "engine" });
    const best = lines[0], ex = explain(fen, best.pv, best.score, lines[1] && lines[1].score);

    const sign = snap.turn === "w" ? 1 : -1;
    const shown = best.score.mate != null ? (best.score.mate * sign > 0 ? "+" : "-") + "M" + Math.abs(best.score.mate) : ((best.score.cp * sign >= 0 ? "+" : "") + (best.score.cp * sign / 100).toFixed(1));
    const p1 = warpedXY(ex.from, wab), p2 = warpedXY(ex.to, wab);
    const i1 = toImage(corners, p1[0], p1[1]), i2 = toImage(corners, p2[0], p2[1]);
    const note = res.unsure.length > 5 ? `\n(not sure about ${res.unsure.length} squares)` : "";
    send({
      san: ex.san, text: `Best: ${ex.san} (${shown})\n${ex.reasons[0]}${note}`, fen,
      arrow: { x1: i1.x / cv2.width, y1: i1.y / cv2.height, x2: i2.x / cv2.width, y2: i2.y / cv2.height },
    });
  } catch (e) { send({ error: "failed", detail: String(e && e.message || e) }); }
}
window.analyse = analyse;
try { A.ready(); } catch (e) { /* no bridge */ }
