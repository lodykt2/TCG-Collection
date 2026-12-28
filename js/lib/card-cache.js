// ============================================================
//  lib/card-cache.js — this browser's saved copy of each game's card list,
//  so a game opens instantly. Kept in the browser's database storage
//  (IndexedDB), which has room for big games like Pokémon. If a browser
//  blocks that (some private modes), the small storage is used instead,
//  and if that is full too, the copy is simply skipped.
// ============================================================
const DB_NAME = "tcg-dashboard", STORE = "cards";
let opening = null;

function openDb() {
  if (opening) return opening;
  opening = new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") return reject(new Error("no IndexedDB"));
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error("blocked"));
  });
  opening.catch(() => { opening = null; });
  return opening;
}
function request(mode, fn) {
  return openDb().then((db) => new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const req = fn(tx.objectStore(STORE));
    tx.oncomplete = () => resolve(req.result);
    tx.onerror = tx.onabort = () => reject(tx.error || new Error("aborted"));
  }));
}

/** The saved copy for a game, or null. */
export async function readCards(game) {
  try { return (await request("readonly", (s) => s.get(game))) ?? null; }
  catch (_) {
    try { return JSON.parse(localStorage.getItem("cards:" + game) || "null"); } catch (_) { return null; }
  }
}

/** Save a game's copy (an object: { v, savedAt, rows }). Never throws. */
export async function writeCards(game, value) {
  try {
    await request("readwrite", (s) => s.put(value, game));
    try { localStorage.removeItem("cards:" + game); } catch (_) { /* fine */ }   // the old copy isn't needed any more
    return true;
  } catch (_) {
    try { localStorage.setItem("cards:" + game, JSON.stringify(value)); return true; } catch (_) { return false; }
  }
}
