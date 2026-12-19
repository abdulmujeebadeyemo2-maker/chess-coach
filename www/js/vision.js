// Finds a chess board in a picture (OpenCV) and reads the pieces by comparing each square
// with squares you taught it from the starting position. No pre-trained model: it learns YOUR board.
const START_ROWS = ["rnbqkbnr", "pppppppp", "........", "........", "........", "........", "PPPPPPPP", "RNBQKBNR"];
const FILES = "abcdefgh";
let cvPromise = null;

export function loadCV() {
  if (cvPromise) return cvPromise;
  cvPromise = new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "vendor/opencv.js";
    s.onload = async () => {
      try {
        let c = window.cv;
        if (c && typeof c.then === "function") c = await c;
        if (!c.Mat) await new Promise((r) => { c.onRuntimeInitialized = r; });
        resolve(c);
      } catch (e) { reject(e); }
    };
    s.onerror = () => reject(new Error("Could not load the OpenCV library."));
    document.head.appendChild(s);
  });
  return cvPromise;
}

function order(pts) {   // top-left, top-right, bottom-right, bottom-left
  const sum = (p) => p.x + p.y, dif = (p) => p.x - p.y;
  const tl = pts.reduce((a, b) => (sum(b) < sum(a) ? b : a));
  const br = pts.reduce((a, b) => (sum(b) > sum(a) ? b : a));
  const tr = pts.reduce((a, b) => (dif(b) > dif(a) ? b : a));
  const bl = pts.reduce((a, b) => (dif(b) < dif(a) ? b : a));
  return [tl, tr, br, bl];
}
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

/** How much the shape looks like a chess board: do the 64 cells alternate light and dark? (-1 to 1) */
function checkerScore(cv, gray, q, N = 64) {
  const dst = new cv.Mat(), A = cv.matFromArray(4, 1, cv.CV_32FC2, q.flatMap((p) => [p.x, p.y]));
  const B = cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, N, 0, N, N, 0, N]);
  const M = cv.getPerspectiveTransform(A, B);
  cv.warpPerspective(gray, dst, M, new cv.Size(N, N), cv.INTER_AREA);
  const m = [], pat = [];
  for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) {
    let t = 0, n = 0;
    const cs = N / 8, lo = Math.ceil(cs * 0.2), hi = Math.floor(cs * 0.8);
    for (let y = lo; y < hi; y++) for (let x = lo; x < hi; x++) { t += dst.data[(Math.floor(r * cs) + y) * N + Math.floor(c * cs) + x]; n++; }
    m.push(t / n); pat.push((r + c) % 2 ? 1 : -1);
  }
  dst.delete(); A.delete(); B.delete(); M.delete();
  const mm = m.reduce((a, b) => a + b) / 64;
  let num = 0, dm = 0;
  for (let i = 0; i < 64; i++) { num += (m[i] - mm) * pat[i]; dm += (m[i] - mm) ** 2; }
  return dm ? Math.abs(num / Math.sqrt(dm * 64)) : 0;
}

/** Looks for four-sided, roughly square shapes and keeps the one that looks most like a chess board. Returns 4 corners or null. */
export function findBoard(cv, canvas) {
  const src = cv.imread(canvas), gray = new cv.Mat(), blur = new cv.Mat(), edges = new cv.Mat();
  const contours = new cv.MatVector(), hier = new cv.Mat();
  let best = null, bestScore = 0.35;      // below this it does not look like a board
  try {
    cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
    cv.GaussianBlur(gray, blur, new cv.Size(5, 5), 0);
    cv.Canny(blur, edges, 40, 120);
    const k = cv.Mat.ones(3, 3, cv.CV_8U);
    cv.dilate(edges, edges, k);
    k.delete();
    cv.findContours(edges, contours, hier, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);
    const total = canvas.width * canvas.height;
    for (let i = 0; i < contours.size(); i++) {
      const c = contours.get(i);
      const area = cv.contourArea(c);
      if (area > 0.05 * total && area < 0.97 * total) {
        const hull = new cv.Mat();
        cv.convexHull(c, hull, false, true);
        const peri = cv.arcLength(hull, true);
        for (let eps = 0.02; eps <= 0.09; eps += 0.01) {
          const ap = new cv.Mat();
          cv.approxPolyDP(hull, ap, eps * peri, true);
          if (ap.rows === 4) {
            const pts = [];
            for (let j = 0; j < 4; j++) pts.push({ x: ap.data32S[j * 2], y: ap.data32S[j * 2 + 1] });
            const o = order(pts), sides = [dist(o[0], o[1]), dist(o[1], o[2]), dist(o[2], o[3]), dist(o[3], o[0])];
            if (Math.min(...sides) / Math.max(...sides) > 0.45) {
              const sc = checkerScore(cv, gray, o);
              if (sc > bestScore) { best = o; bestScore = sc; }
            }
            ap.delete();
            break;
          }
          ap.delete();
        }
        hull.delete();
      }
      c.delete();
    }
  } finally { src.delete(); gray.delete(); blur.delete(); edges.delete(); contours.delete(); hier.delete(); }
  return best;
}

/** Straightens the board into a 512x512 picture. */
export function warp(cv, canvas, corners, size = 512) {
  const src = cv.imread(canvas), dst = new cv.Mat();
  const a = cv.matFromArray(4, 1, cv.CV_32FC2, corners.flatMap((p) => [p.x, p.y]));
  const b = cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, size, 0, size, size, 0, size]);
  const M = cv.getPerspectiveTransform(a, b);
  cv.warpPerspective(src, dst, M, new cv.Size(size, size), cv.INTER_AREA);
  const out = document.createElement("canvas");
  out.width = out.height = size;
  cv.imshow(out, dst);
  src.delete(); dst.delete(); a.delete(); b.delete(); M.delete();
  return out;
}

/* ---------- reading squares ---------- */
function isLight(r, c, whiteAtBottom) {
  const file = whiteAtBottom ? c : 7 - c, rank = whiteAtBottom ? 8 - r : r + 1;
  return (file + rank) % 2 === 0;          // a1 is dark
}
function grids(whiteAtBottom) {
  const g = [];
  for (let r = 0; r < 8; r++) { g.push([]); for (let c = 0; c < 8; c++) g[r].push(whiteAtBottom ? START_ROWS[r][c] : START_ROWS[7 - r][7 - c]); }
  return g;
}
function features(warped) {
  const n = warped.width / 8, tmp = document.createElement("canvas");
  tmp.width = tmp.height = 16;
  const ctx = tmp.getContext("2d", { willReadFrequently: true });
  ctx.imageSmoothingQuality = "high";
  const out = [];
  for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) {
    ctx.drawImage(warped, c * n + n * 0.06, r * n + n * 0.06, n * 0.88, n * 0.88, 0, 0, 16, 16);
    const d = ctx.getImageData(0, 0, 16, 16).data, v = new Float32Array(256);
    for (let i = 0; i < 256; i++) v[i] = (0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2]) / 255;
    out.push(v);
  }
  return out;
}
const mean = (arrs) => { const m = new Float32Array(256); for (const a of arrs) for (let i = 0; i < 256; i++) m[i] += a[i] / arrs.length; return m; };
const sub = (a, b) => { const v = new Float32Array(256); for (let i = 0; i < 256; i++) v[i] = a[i] - b[i]; return v; };
const energy = (v) => { let s = 0; for (let i = 0; i < 256; i++) s += Math.abs(v[i]); return s / 256; };
const d2 = (a, b) => { let s = 0; for (let i = 0; i < 256; i++) { const x = a[i] - b[i]; s += x * x; } return s; };
const pct = (arr, p) => { const s = [...arr].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };

/** Learn from a picture of the starting position. Returns a profile you can save. */
export function teach(warped, whiteAtBottom) {
  const f = features(warped), g = grids(whiteAtBottom);
  const L = [], D = [];
  for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) if (g[r][c] === ".") (isLight(r, c, whiteAtBottom) ? L : D).push(f[r * 8 + c]);
  const ref = { l: mean(L), d: mean(D) };
  const samples = [], noise = [], pe = [];
  for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) {
    const v = sub(f[r * 8 + c], isLight(r, c, whiteAtBottom) ? ref.l : ref.d), e = energy(v);
    if (g[r][c] === ".") noise.push(e); else { samples.push({ k: g[r][c], v: Array.from(v) }); pe.push(e); }
  }
  const lo = pct(noise, 0.95), hi = pct(pe, 0.1);
  return { ref: { l: Array.from(ref.l), d: Array.from(ref.d) }, samples, thr: lo + 0.4 * Math.max(0, hi - lo), lo, hi };
}

/** Reads a position. Returns {grid: 8x8 of letters or ".", unsure: [[r,c],...]} in the order the picture shows (top row first). */
export function read(warped, profile, whiteAtBottom) {
  const f = features(warped), grid = [], unsure = [];
  const ref = { l: Float32Array.from(profile.ref.l), d: Float32Array.from(profile.ref.d) };
  const samples = profile.samples.map((s) => ({ k: s.k, v: Float32Array.from(s.v) }));
  for (let r = 0; r < 8; r++) {
    grid.push([]);
    for (let c = 0; c < 8; c++) {
      const v = sub(f[r * 8 + c], isLight(r, c, whiteAtBottom) ? ref.l : ref.d);
      if (energy(v) < profile.thr) { grid[r].push("."); continue; }
      let best = Infinity, second = Infinity, label = ".";
      for (const s of samples) {
        const d = d2(v, s.v);
        if (d < best) { if (s.k !== label) second = best; best = d; label = s.k; }
        else if (s.k !== label && d < second) second = d;
      }
      grid[r].push(label);
      if (best / second > 0.8 || Math.abs(energy(v) - profile.thr) < 0.3 * (profile.hi - profile.lo)) unsure.push([r, c]);
    }
  }
  return { grid, unsure };
}

/** Turn the picture's grid into FEN piece placement (white at the bottom of the picture, or the top). */
export function gridToPlacement(grid, whiteAtBottom) {
  const rows = whiteAtBottom ? grid : grid.map((row) => [...row].reverse()).reverse();
  return rows.map((row) => { let s = "", n = 0; for (const ch of row) { if (ch === ".") n++; else { if (n) { s += n; n = 0; } s += ch; } } return s + (n ? n : ""); }).join("/");
}
export function placementToGrid(placement, whiteAtBottom) {
  const rows = placement.split("/").map((r) => { const o = []; for (const ch of r) { if (/\d/.test(ch)) for (let i = 0; i < Number(ch); i++) o.push("."); else o.push(ch); } return o; });
  return whiteAtBottom ? rows : rows.map((row) => [...row].reverse()).reverse();
}
export function guessFen(placement, side) {
  const rows = placement.split("/").map((r) => r.replace(/\d/g, (d) => ".".repeat(Number(d))));
  let castle = "";
  if (rows[7][4] === "K" && rows[7][7] === "R") castle += "K";
  if (rows[7][4] === "K" && rows[7][0] === "R") castle += "Q";
  if (rows[0][4] === "k" && rows[0][7] === "r") castle += "k";
  if (rows[0][4] === "k" && rows[0][0] === "r") castle += "q";
  return `${placement} ${side} ${castle || "-"} - 0 1`;
}
export function squareName(r, c, whiteAtBottom) { return whiteAtBottom ? FILES[c] + (8 - r) : FILES[7 - c] + (r + 1); }

/** Which way up is the board? White's pieces are normally nearer the bottom edge if White is at the bottom.
 *  (Square colours look the same either way up, so the pieces are the clue.) */
export function whiteAtBottom(grid) {
  let sw = 0, nw = 0, sb = 0, nb = 0;
  for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) {
    const ch = grid[r][c];
    if (ch === ".") continue;
    if (ch === ch.toUpperCase()) { sw += r; nw++; } else { sb += r; nb++; }
  }
  if (!nw || !nb) return true;
  return sw / nw >= sb / nb;
}
