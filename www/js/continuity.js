// A game changes one move at a time. If we know the last position, the new board must be that position,
// or that position plus one or two moves. Squares the reader is unsure about can be settled by that.
import { Chess } from "../vendor/chess.js";
import { CLASSES } from "./recognise.js";
import { placementToGrid } from "./vision.js";

let cache = { fen: "", list: [] };

/** Every position reachable from `fen` in 0, 1 or 2 plies: [{placement, fen, plies}] */
export function reachable(fen) {
  if (cache.fen === fen) return cache.list;
  const seen = new Map(), put = (c, plies) => { const p = c.fen().split(" ")[0]; if (!seen.has(p)) seen.set(p, { placement: p, fen: c.fen(), plies }); };
  const c = new Chess(fen);
  put(c, 0);
  for (const m1 of c.moves()) {
    c.move(m1); put(c, 1);
    for (const m2 of c.moves()) { c.move(m2); put(c, 2); c.undo(); }
    c.undo();
  }
  cache = { fen, list: [...seen.values()] };
  return cache.list;
}

const LOG_FLOOR = 1e-4, SLACK = 7, MARGIN = 2;

/**
 * res: {grid, probs, unsure} as read from the picture (picture order). wab: white at the bottom.
 * Returns null when the last position does not explain the picture, otherwise {grid, changed:[[r,c]..], plies, fen}.
 */
export function snapToLast(res, wab, lastFen) {
  let list;
  try { list = reachable(lastFen); } catch (e) { return null; }
  const idx = new Map(CLASSES.map((ch, i) => [ch, i]));
  let base = 0;
  for (let s = 0; s < 64; s++) base += Math.log(Math.max(LOG_FLOOR, Math.max(...res.probs[s])));
  const per = [0, 0, 0]; for (const c of list) per[c.plies]++;
  let best = null, second = null;
  for (const c of list) {
    const g = placementToGrid(c.placement, wab).flat();
    let ll = 0;
    for (let s = 0; s < 64; s++) ll += Math.log(Math.max(LOG_FLOOR, res.probs[s][idx.get(g[s] || ".")]));
    const post = ll - Math.log(per[c.plies]) - Math.log(3);
    const o = { c, ll, post, g };
    if (!best || post > best.post) { second = best; best = o; } else if (!second || post > second.post) second = o;
  }
  if (!best || best.ll < base - SLACK) return null;          // the picture is too far from anything this game could produce
  if (second && best.post - second.post < MARGIN) return null; // two different continuations fit about equally well
  const changed = [];
  for (let s = 0; s < 64; s++) if ((best.g[s] || ".") !== (res.grid[Math.floor(s / 8)][s % 8] || ".")) changed.push([Math.floor(s / 8), s % 8]);
  const grid = []; for (let r = 0; r < 8; r++) grid.push(best.g.slice(r * 8, r * 8 + 8).map((x) => x || "."));
  return { grid, changed, plies: best.c.plies, fen: best.c.fen };
}
