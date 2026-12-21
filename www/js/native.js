// Only does something inside the Android app (Capacitor). In a normal browser it stays quiet.
import { openWithImage, openCamera } from "./scan.js";

export function initNative(S) {
  const cap = window.Capacitor;
  if (!cap || !cap.isNativePlatform || !cap.isNativePlatform()) return;
  let P = null;
  try { if (cap.Plugins && cap.Plugins.ChessBubble) P = cap.Plugins.ChessBubble; } catch (e) { /* ignore */ }
  if (!P) { try { if (typeof cap.registerPlugin === "function") P = cap.registerPlugin("ChessBubble"); } catch (e) { /* ignore */ } }
  if (!P) return;
  const $ = (id) => document.getElementById(id);
  $("bubbleCard").classList.remove("hidden");

  async function refresh() {
    try {
      const s = await P.status();
      $("bubbleInfo").textContent = !s.overlay ? "Allow \"Display over other apps\" first (tap Start bubble)."
        : s.running ? (s.screen ? "The bubble is on. Tap it to read the screen or use the camera." : "The bubble is on (camera only, no screen access).")
        : "The bubble is off.";
    } catch (e) { $("bubbleInfo").textContent = String(e.message || e); }
  }
  $("bubbleStart").onclick = async () => {
    const s = await P.status();
    if (!s.overlay) { await P.requestOverlay(); $("bubbleInfo").textContent = "Turn on \"Display over other apps\" for Chess Coach, come back here and tap Start bubble again."; return; }
    try { await P.start({ screen: true }); } catch (e) { $("bubbleInfo").textContent = String(e.message || e); }
    setTimeout(refresh, 600);
  };
  $("bubbleStop").onclick = async () => { await P.stop(); setTimeout(refresh, 300); };

  // keep taught boards where the bubble can read them too
  window.__saveProfileNative = (key, json) => { try { P.saveProfile({ key, json }); } catch (e) { /* ignore */ } };
  try { const f = localStorage.getItem("cc_fixes"); if (f) P.saveProfile({ key: "fixes", json: f }); } catch (e) { /* ignore */ }
  try { const d = localStorage.getItem("cc_depth"); if (d) P.saveProfile({ key: "depth", json: d }); } catch (e) { /* ignore */ }
  try { for (const src of ["camera", "screen", "photo"]) { const j = localStorage.getItem("cc_profile_" + src); if (j) P.saveProfile({ key: src, json: j }); } } catch (e) { /* ignore */ }

  async function pending() {
    try {
      const r = await P.takePending();
      let run = null;
      if (r.mode === "screen" && r.image) run = () => { window.__fromBubble = true; openWithImage(r.image, "screen"); };
      else if (r.mode === "fix" && r.image) {   // tapped the answer card: show the board it read so wrong squares can be fixed
        let corners = null; try { const j = JSON.parse(r.corners || "null"); corners = j && j.corners && j.corners.length === 4 ? j.corners : null; } catch (e) { /* ignore */ }
        run = () => { window.__fromBubble = true; openWithImage(r.image, "screen", { corners, side: r.side || "" }); };
      }
      else if (r.mode === "camera") run = () => { window.__fromBubble = false; openCamera(); };
      if (!run) return;
      // the warning page always comes first when the app is starting up
      if ($("app").classList.contains("hidden")) window.__afterWarn = run; else run();
    } catch (e) { /* nothing waiting */ }
  }
  P.addListener("bubbleAction", pending);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) { refresh(); pending(); } });
  // boards the bubble saved (answers and thumbs-up) so the Share button in Settings can include them
  window.__bubbleSamples = {
    get: async () => { try { return ((await P.getSamples()).lines || []).map((l) => { try { return JSON.parse(l); } catch (e) { return null; } }).filter(Boolean); } catch (e) { return []; } },
    clear: async () => { try { await P.clearSamples(); } catch (e) { /* ignore */ } },
  };
  S.tellBubble = (text) => { P.showText({ text }); setTimeout(() => P.minimise(), 900); };
  refresh(); setTimeout(pending, 1500);
}
