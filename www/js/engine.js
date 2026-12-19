// Runs Stockfish in a web worker and keeps the best result of each line.
export class Engine {
  constructor(path = "vendor/stockfish-19-lite-single.js") {
    this.worker = new Worker(path);
    this.ready = new Promise((res) => { this._ready = res; });
    this.lines = {};         // multipv number -> { depth, score, pv }
    this.searching = false;
    this.pending = null;
    this.onUpdate = () => {};
    this.onDone = () => {};
    this.turn = "w";
    this.worker.onmessage = (e) => this._line(typeof e.data === "string" ? e.data : String(e.data));
    this.worker.onerror = (e) => { this.error = e.message || "engine failed to start"; this._ready(false); };
    this._send("uci");
  }
  _send(cmd) { this.worker.postMessage(cmd); }
  _line(l) {
    if (l === "uciok") { this._send("setoption name MultiPV value 3"); this._send("isready"); }
    else if (l === "readyok" && !this._isReady) { this._isReady = true; this._ready(true); }
    else if (l.startsWith("info ") && l.includes(" pv ") && l.includes(" score ")) this._info(l);
    else if (l.startsWith("bestmove")) {
      this.searching = false;
      if (this.pending) { const p = this.pending; this.pending = null; this._start(p.fen, p.depth); }
      else this.onDone(this.snapshot());
    }
  }
  _info(l) {
    const t = l.split(" ");
    const val = (k) => { const i = t.indexOf(k); return i < 0 ? null : t[i + 1]; };
    const depth = Number(val("depth")), mpv = Number(val("multipv") || 1);
    const si = t.indexOf("score");
    const kind = t[si + 1], num = Number(t[si + 2]);
    // The engine reports from the side to move, which is what the coach wants.
    const score = kind === "mate" ? { mate: num } : { cp: num };
    const pv = t.slice(t.indexOf("pv") + 1);
    this.lines[mpv] = { depth, score, pv };
    this.onUpdate(this.snapshot());
  }
  snapshot() {
    const out = Object.keys(this.lines).map(Number).sort((a, b) => a - b).map((k) => this.lines[k]);
    return { lines: out, depth: out.length ? Math.max(...out.map((x) => x.depth)) : 0, turn: this.turn, fen: this.fen, searching: this.searching };
  }
  _start(fen, depth) {
    this.lines = {};
    this.turn = fen.split(" ")[1];
    this.fen = fen;
    this.searching = true;
    this._send("position fen " + fen);
    this._send("go depth " + depth);
  }
  analyse(fen, depth) {
    if (this.searching) { this.pending = { fen, depth }; this._send("stop"); }
    else this._start(fen, depth);
  }
  stop() { this.pending = null; if (this.searching) this._send("stop"); }
}
