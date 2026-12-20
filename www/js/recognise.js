// Reads the pieces on a straightened board with a small neural network that was trained on thousands of
// pictures of boards in many piece styles, colours, blur and lighting. No "teach it first" step is needed.
// The network is tiny (about 90,000 numbers) and runs here in plain JavaScript.
import WEIGHTS from "../model/pieces.js";

export const CLASSES = [".", "P", "N", "B", "R", "Q", "K", "p", "n", "b", "r", "q", "k"];
let M = null;

function decode(b64, shape) {
  const bin = atob(b64), buf = new ArrayBuffer(bin.length), u8 = new Uint8Array(buf);
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  return { a: new Float32Array(buf), shape };
}
function model() {
  if (!M) { M = {}; for (const k of Object.keys(WEIGHTS)) M[k] = decode(WEIGHTS[k].data, WEIGHTS[k].shape).a; }
  return M;
}

/** 3x3 convolution (same padding) + ReLU + 2x2 max pool. x is [cin][h][w] flattened. */
function convPool(x, cin, h, w, wt, bias, cout) {
  const y = new Float32Array(cout * h * w);
  for (let o = 0; o < cout; o++) {
    const yo = o * h * w;
    for (let i = 0; i < cin; i++) {
      const xi = i * h * w, wo = (o * cin + i) * 9;
      for (let ky = 0; ky < 3; ky++) for (let kx = 0; kx < 3; kx++) {
        const k = wt[wo + ky * 3 + kx], dy = ky - 1, dx = kx - 1;
        const y0 = Math.max(0, -dy), y1 = Math.min(h, h - dy), x0 = Math.max(0, -dx), x1 = Math.min(w, w - dx);
        for (let yy = y0; yy < y1; yy++) {
          let s = xi + (yy + dy) * w + dx + x0, d = yo + yy * w + x0;
          for (let xx = x0; xx < x1; xx++) y[d++] += k * x[s++];
        }
      }
    }
    const b = bias[o];
    for (let j = yo; j < yo + h * w; j++) { const v = y[j] + b; y[j] = v > 0 ? v : 0; }
  }
  const h2 = h >> 1, w2 = w >> 1, p = new Float32Array(cout * h2 * w2);
  for (let o = 0; o < cout; o++) for (let yy = 0; yy < h2; yy++) for (let xx = 0; xx < w2; xx++) {
    const b = o * h * w + 2 * yy * w + 2 * xx;
    p[o * h2 * w2 + yy * w2 + xx] = Math.max(y[b], y[b + 1], y[b + w], y[b + w + 1]);
  }
  return p;
}

/** One 32x32 grey patch (already normalised) -> 13 probabilities. */
export function classify(patch) {
  const m = model();
  let h = convPool(patch, 1, 32, 32, m.w0, m.b0, 12);
  h = convPool(h, 12, 16, 16, m.w1, m.b1, 24);
  h = convPool(h, 24, 8, 8, m.w2, m.b2, 48);
  const nd = m.bd.length, d = new Float32Array(nd);
  for (let j = 0; j < nd; j++) { let s = m.bd[j]; for (let i = 0; i < 768; i++) s += h[i] * m.wd[i * nd + j]; d[j] = s > 0 ? s : 0; }
  const lg = new Float32Array(13);
  for (let c = 0; c < 13; c++) { let s = m.bo[c]; for (let j = 0; j < nd; j++) s += d[j] * m.wo[j * 13 + c]; lg[c] = s; }
  let mx = -Infinity; for (const v of lg) if (v > mx) mx = v;
  let z = 0; const p = new Float32Array(13);
  for (let c = 0; c < 13; c++) { p[c] = Math.exp(lg[c] - mx); z += p[c]; }
  for (let c = 0; c < 13; c++) p[c] /= z;
  return p;
}

const FLAT_SD = 3.5;
const EMPTY = (() => { const e = new Float32Array(13).fill(0.001); e[0] = 0.988; return e; })();

/** Cut the 64 squares out of the straightened board and turn each into a normalised 32x32 grey patch. */
export function patches(warped) {
  const n = warped.width / 8, tmp = document.createElement("canvas");
  tmp.width = tmp.height = 32;
  const ctx = tmp.getContext("2d", { willReadFrequently: true });
  ctx.imageSmoothingQuality = "high";
  const out = [];
  for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) {
    ctx.drawImage(warped, c * n, r * n, n, n, 0, 0, 32, 32);
    const d = ctx.getImageData(0, 0, 32, 32).data, v = new Float32Array(1024);
    let s = 0;
    for (let i = 0; i < 1024; i++) { v[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2]; s += v[i]; }
    const mean = s / 1024; let q = 0;
    for (let i = 0; i < 1024; i++) q += (v[i] - mean) ** 2;
    const sd = Math.sqrt(q / 1024) + 1e-3;
    v.flat = sd < FLAT_SD;                                  // a plain empty square: no need to ask the network
    for (let i = 0; i < 1024; i++) v[i] = (v[i] - mean) / sd;
    out.push(v);
  }
  return out;
}

/**
 * Pick the most likely piece for every square, then use the rules of chess to fix what the network got wrong:
 * exactly one king each, no pawns on the first or last row, at most 8 pawns and 16 pieces a side.
 * probs: 64 arrays of 13 numbers (picture order, top-left first). Returns {grid, unsure}.
 */
export function decodeBoard(probs) {
  const lab = probs.map((p) => { let b = 0; for (let c = 1; c < 13; c++) if (p[c] > p[b]) b = c; return b; });
  const side = (c) => (c === 0 ? 0 : c <= 6 ? 1 : 2);
  const idx = (ch) => CLASSES.indexOf(ch);
  const best = (i, ok) => { let b = -1; for (let c = 0; c < 13; c++) if (ok(c) && (b < 0 || probs[i][c] > probs[i][b])) b = c; return b; };

  // no pawns on the back rows
  for (let i = 0; i < 64; i++) { const r = i >> 3; if ((r === 0 || r === 7) && (lab[i] === idx("P") || lab[i] === idx("p"))) lab[i] = best(i, (c) => c !== idx("P") && c !== idx("p")); }

  for (const [kc, name] of [[idx("K"), "white"], [idx("k"), "black"]]) {
    const have = []; for (let i = 0; i < 64; i++) if (lab[i] === kc) have.push(i);
    have.sort((a, b) => probs[b][kc] - probs[a][kc]);
    for (const i of have.slice(1)) lab[i] = best(i, (c) => c !== kc);                       // keep only the most king-like square
    if (!have.length) {                                                                   // none found: the most king-like square of that colour
      let bi = -1;
      for (let i = 0; i < 64; i++) { const r = i >> 3; if (lab[i] === 0 && probs[i][0] > 0.95) continue; if (bi < 0 || probs[i][kc] > probs[bi][kc]) bi = i; }
      if (bi >= 0) lab[bi] = kc;
    }
  }
  for (const [pc, pawn] of [[1, idx("P")], [2, idx("p")]]) {                              // at most 8 pawns a side
    const have = []; for (let i = 0; i < 64; i++) if (lab[i] === pawn) have.push(i);
    have.sort((a, b) => probs[b][pawn] - probs[a][pawn]);
    for (const i of have.slice(8)) lab[i] = best(i, (c) => c !== pawn && side(c) !== (pc === 1 ? 2 : 1) || c === 0);
  }

  for (const pc of [1, 2]) {                                                              // at most 16 pieces a side: drop the least sure extra ones
    for (;;) {
      const have = []; for (let i = 0; i < 64; i++) if (side(lab[i]) === pc) have.push(i);
      if (have.length <= 16) break;
      const kc = pc === 1 ? idx("K") : idx("k");
      have.filter((i) => lab[i] !== kc).sort((a, b) => probs[a][lab[a]] - probs[b][lab[b]]);
      const cand = have.filter((i) => lab[i] !== kc).sort((a, b) => probs[a][lab[a]] - probs[b][lab[b]])[0];
      lab[cand] = best(cand, (c) => side(c) !== pc);
    }
  }

  const grid = [], unsure = [];
  for (let r = 0; r < 8; r++) {
    grid.push([]);
    for (let c = 0; c < 8; c++) {
      const i = r * 8 + c, p = probs[i], l = lab[i];
      grid[r].push(CLASSES[l]);
      if (p[l] < 0.8) unsure.push([r, c]);
    }
  }
  return { grid, unsure };
}

/* ---------- learning from corrections ----------
 * When you fix a square, the picture of that square is saved with the right answer. Next time a square looks
 * almost exactly like a saved one, the saved answer wins. (Stored small: 1 byte per pixel.) */
const VC = new WeakMap();
const vecOf = (f) => { let v = VC.get(f); if (!v) { v = unq8(f.v); VC.set(f, v); } return v; };
const q8 = (v) => { const u = new Int8Array(1024); for (let i = 0; i < 1024; i++) u[i] = Math.max(-127, Math.min(127, Math.round(v[i] * 32))); return btoa(String.fromCharCode(...new Uint8Array(u.buffer))); };
const unq8 = (b) => { const bin = atob(b), v = new Float32Array(1024); for (let i = 0; i < 1024; i++) { const x = bin.charCodeAt(i); v[i] = (x > 127 ? x - 256 : x) / 32; } return v; };
export function rememberFix(fixes, patch, label, minGap = 0) {
  if (minGap > 0) {                                  // skip it if a saved picture with the same answer is already almost identical
    for (const f of fixes) {
      if (f.k !== label) continue;
      const v = vecOf(f); let d = 0;
      for (let j = 0; j < 1024; j++) { const x = patch[j] - v[j]; d += x * x; }
      if (d / 1024 < minGap) return;
    }
  }
  fixes.push({ k: label, v: q8(patch) });
}
const FIX_DISTANCE = 0.15;      // average squared difference between two normalised pictures of a square
export function applyFixes(probs, patchList, fixes) {
  if (!fixes || !fixes.length) return probs;
  const dec = fixes.map((f) => ({ k: CLASSES.indexOf(f.k), v: vecOf(f) }));
  return probs.map((p, i) => {
    let best = Infinity, k = -1;
    for (const f of dec) { let d = 0; for (let j = 0; j < 1024; j++) { const x = patchList[i][j] - f.v[j]; d += x * x; } d /= 1024; if (d < best) { best = d; k = f.k; } }
    if (best > FIX_DISTANCE || k < 0) return p;
    const o = new Float32Array(13).fill(0.002); o[k] = 0.976; return o;
  });
}

/**
 * Pieces of the same kind look (almost) the same on one board, so squares that look alike should get the same answer.
 * Each square's probabilities are blended with those of squares that look very similar to it. This fixes the odd one
 * out (one pawn read as a bishop when the other seven pawns are fine) without hurting squares that are truly different.
 */
export const OPTS = { smooth: true, tau: 0.45, band: 0.16 };
export function smoothLikeSquares(probs, pl) {
  const n = probs.length, out = [];
  for (let i = 0; i < n; i++) {
    const acc = Float32Array.from(probs[i]);
    for (let j = 0; j < n; j++) {
      if (j === i) continue;
      let d = 0; const a = pl[i], b = pl[j];
      for (let k = 0; k < 1024; k++) { const x = a[k] - b[k]; d += x * x; }
      d /= 1024;
      if (d > OPTS.tau) continue;
      const w = Math.exp(-d / OPTS.band);
      for (let c = 0; c < 13; c++) acc[c] += w * probs[j][c];
    }
    let z = 0; for (let c = 0; c < 13; c++) z += acc[c];
    for (let c = 0; c < 13; c++) acc[c] /= z;
    out.push(acc);
  }
  return out;
}

/** Read a straightened board picture. No teaching needed. fixes = corrections saved earlier (optional). */
export function readNet(warped, fixes) {
  const pl = patches(warped);
  let probs = pl.map((p) => (p.flat ? EMPTY : classify(p)));
  if (OPTS.smooth) probs = smoothLikeSquares(probs, pl);
  probs = applyFixes(probs, pl, fixes);
  const res = decodeBoard(probs);
  res.probs = probs; res.patches = pl;
  return res;
}
