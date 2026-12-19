// Turns an engine result into plain-language reasons.
// Every sentence here is checked against the real position, so nothing is made up.
import { Chess } from "../vendor/chess.js";

const VAL = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const NAME = { p: "pawn", n: "knight", b: "bishop", r: "rook", q: "queen", k: "king" };
const CENTRE = ["d4", "e4", "d5", "e5"];

export function toMove(uci) {
  return { from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] };
}

function material(chess, color) {
  let t = 0;
  for (const row of chess.board()) for (const p of row) if (p && p.type !== "k") t += (p.color === color ? 1 : -1) * VAL[p.type];
  return t;
}

function lowestAttacker(chess, sq, byColor) {
  let low = null;
  for (const a of chess.attackers(sq, byColor)) {
    const p = chess.get(a);
    if (p && (low === null || VAL[p.type] < low)) low = VAL[p.type];
  }
  return low;
}

// Is the piece on `sq` in danger right now (attacked, and not safely defended)?
function inDanger(chess, sq) {
  const p = chess.get(sq);
  if (!p || p.type === "k") return false;
  const opp = p.color === "w" ? "b" : "w";
  const low = lowestAttacker(chess, sq, opp);
  if (low === null) return false;
  const defended = chess.attackers(sq, p.color).length > 0;
  return !defended || low < VAL[p.type];
}

export function describeScore(score) {
  // score is from the side to move's point of view: {cp} or {mate}
  if (score.mate != null) return score.mate > 0 ? `Forced checkmate in ${score.mate}` : `Getting checkmated in ${-score.mate}`;
  const cp = score.cp, a = Math.abs(cp);
  if (a < 30) return "The position is about equal";
  const side = cp > 0 ? "You are" : "Your opponent is";
  if (a < 100) return `${side} slightly better`;
  if (a < 300) return `${side} clearly better`;
  return `${side} winning`;
}

export function explain(fen, pv, score, secondScore) {
  const reasons = [];
  if (!pv || !pv.length) return { san: null, reasons };
  const before = new Chess(fen);
  const me = before.turn(), opp = me === "w" ? "b" : "w";
  const first = toMove(pv[0]);
  const piece = before.get(first.from);
  const dangerBefore = inDanger(before, first.from);
  const mv = before.move(first);
  const san = mv.san;
  const dest = mv.to;

  if (score.mate != null && score.mate > 1) reasons.push(`It forces checkmate in ${score.mate}.`);
  else if (score.mate != null && score.mate < 0) reasons.push(`You are losing by force, and this is the longest defence the engine can find.`);

  if (mv.san.endsWith("#")) reasons.push("It checkmates the king.");
  else if (mv.san.endsWith("+")) reasons.push("It gives check, so your opponent has to respond.");

  if (mv.flags.includes("k") || mv.flags.includes("q")) reasons.push("It castles: the king gets safer and the rook comes into play.");
  if (mv.promotion) reasons.push(`It promotes the pawn to a ${NAME[mv.promotion]}.`);
  if (mv.captured) {
    const lo = lowestAttacker(before, dest, opp);
    const safe = lo === null || (before.attackers(dest, me).length > 0 && lo >= VAL[mv.piece]) ;
    reasons.push(`It captures a ${NAME[mv.captured]}${safe ? "" : ", though the piece can be recaptured"}.`);
  }
  if (dangerBefore && !mv.captured) {
    const nowDanger = inDanger(before, dest);
    if (!nowDanger) reasons.push(`It moves your ${NAME[piece.type]} out of danger.`);
  }

  // Material at the end of the engine's line (up to 4 half-moves, so replies are included).
  const start = new Chess(fen);
  const m0 = material(start, me);
  const plies = pv.length >= 4 ? 4 : pv.length >= 2 ? 2 : 1;
  const sim = new Chess(fen);
  let ok = true;
  for (let i = 0; i < plies; i++) { try { sim.move(toMove(pv[i])); } catch { ok = false; break; } }
  if (ok && plies >= 2) {
    const delta = material(sim, me) - m0;
    if (delta >= 2 && (score.mate != null || score.cp > 50)) reasons.push(`Following the engine's line, you come out about ${delta} points of material ahead.`);
    else if (delta <= -2 && score.mate == null) reasons.push(`It gives up about ${-delta} points of material on purpose, because the engine sees more than it costs.`);
  }

  // What the move threatens next (skip if it gives check: the position cannot be flipped).
  if (!mv.san.includes("+") && !mv.san.includes("#")) {
    const parts = before.fen().split(" ");
    parts[1] = me; parts[3] = "-";
    try {
      const flip = new Chess(parts.join(" "));
      const threats = [];
      for (const t of flip.moves({ verbose: true })) {
        if (!t.captured) continue;
        const target = flip.get(t.to);
        const defended = flip.attackers(t.to, opp).length > 0;
        if (!defended || VAL[t.captured] > VAL[t.piece]) threats.push(NAME[t.captured]);
      }
      if (threats.length) {
        const uniq = [...new Set(threats)];
        reasons.push(`It sets up a threat to win your opponent's ${uniq.join(" or ")}.`);
      }
    } catch { /* position cannot be flipped; skip */ }
  }

  // Opening ideas.
  const fullmove = Number(fen.split(" ")[5] || 1);
  if (fullmove <= 12 && !mv.captured) {
    const backRank = me === "w" ? "1" : "8";
    if ((mv.piece === "n" || mv.piece === "b") && mv.from[1] === backRank) reasons.push(`It develops your ${NAME[mv.piece]}, getting a piece into the game.`);
    else if (mv.piece === "p" && CENTRE.includes(dest)) reasons.push("It puts a pawn in the centre, which gives your pieces room.");
  }

  // Is this move nearly forced?
  if (secondScore) {
    const a = score.mate != null ? null : score.cp, b = secondScore.mate != null ? null : secondScore.cp;
    if (a != null && b != null && a - b >= 150) reasons.push(`The next best move is much worse (${((a - b) / 100).toFixed(1)} pawns less), so this is close to the only good move.`);
  }

  if (!reasons.length) reasons.push("The engine prefers it for positional reasons: piece placement, pawn structure and long-term plans. I can't put those in a simple sentence yet.");
  return { san, reasons, from: first.from, to: first.to };
}

export function lineToSan(fen, pv, maxPlies = 8) {
  const c = new Chess(fen), out = [];
  const startNumber = Number(fen.split(" ")[5] || 1);
  let number = startNumber, turn = c.turn();
  for (let i = 0; i < Math.min(pv.length, maxPlies); i++) {
    let m;
    try { m = c.move(toMove(pv[i])); } catch { break; }
    if (turn === "w") out.push(`${number}. ${m.san}`);
    else out.push(i === 0 ? `${number}... ${m.san}` : m.san);
    if (turn === "b") number++;
    turn = turn === "w" ? "b" : "w";
  }
  return out.join(" ");
}
