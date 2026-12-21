// Keeps the boards you confirmed (a cropped picture of the board and the right answer) so they can be sent for training.
// Everything stays on this phone until you press "Share my corrections".
const DB = "cc_samples", STORE = "boards", KEEP = 80;

function open() {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: "id", autoIncrement: true });
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
}
const wrap = (req) => new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); });

export async function addSample(rec) {
  try {
    const db = await open(), tx = db.transaction(STORE, "readwrite"), s = tx.objectStore(STORE);
    await wrap(s.add(rec));
    const keys = await wrap(s.getAllKeys());
    for (const k of keys.slice(0, Math.max(0, keys.length - KEEP))) s.delete(k);   // keep the newest ones only
    await new Promise((r) => { tx.oncomplete = r; tx.onerror = r; });
  } catch (e) { /* storage not available: skip quietly */ }
  refreshCount();
}
export async function allSamples() { try { const db = await open(); return await wrap(db.transaction(STORE).objectStore(STORE).getAll()); } catch (e) { return []; } }
const bubbleSamples = async () => { try { return window.__bubbleSamples ? await window.__bubbleSamples.get() : []; } catch (e) { return []; } };
export async function clearSamples() { try { const db = await open(); await wrap(db.transaction(STORE, "readwrite").objectStore(STORE).clear()); } catch (e) { /* ignore */ } try { if (window.__bubbleSamples) await window.__bubbleSamples.clear(); } catch (e) { /* ignore */ } refreshCount(); }

const $ = (id) => document.getElementById(id);
export async function refreshCount() {
  const el = $("sampleInfo"); if (!el) return;
  const n = (await allSamples()).length + (await bubbleSamples()).length;
  el.textContent = n ? n + " board" + (n === 1 ? "" : "s") + " saved on this phone." : "Nothing saved yet. Boards you confirm in Scan are kept here.";
  $("sampleShare").disabled = !n; $("sampleClear").disabled = !n;
}

function download(name, text) {
  const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([text], { type: "application/json" })); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
}
export async function shareSamples() {
  const list = [...(await allSamples()), ...(await bubbleSamples())]; if (!list.length) return;
  const text = JSON.stringify({ format: "chesscoach-boards-1", made: new Date().toISOString(), boards: list });
  const name = "chess-coach-corrections.json", cap = window.Capacitor;
  if (cap && cap.isNativePlatform && cap.isNativePlatform() && cap.registerPlugin) {
    try {
      const FS = cap.registerPlugin("Filesystem"), Share = cap.registerPlugin("Share");
      await FS.writeFile({ path: name, data: text, directory: "CACHE", encoding: "utf8" });
      const u = await FS.getUri({ path: name, directory: "CACHE" });
      await Share.share({ title: "Chess Coach corrections", text: list.length + " boards for training", files: [u.uri] });
      return;
    } catch (e) { if (e && /cancel/i.test(String(e.message || e))) return; $("sampleInfo").textContent = "Could not open the share sheet: " + (e.message || e); return; }
  }
  download(name, text);
}

if ($("sampleShare")) {
  $("sampleShare").onclick = shareSamples;
  $("sampleClear").onclick = async () => { if (confirm("Delete all saved boards from this phone?")) await clearSamples(); };
  refreshCount();
}
