// ============================================================
//  lib/image-check.js — tests card image links.
//  Each image is tried the way the dashboard shows it: straight from
//  the card site first, then through your "image" function. Only if
//  both fail is the link reported as broken.
// ============================================================

/** Browser loader: resolves true if the picture loads, false if not (or after a timeout). */
export function browserLoader(url, { timeout = 15000 } = {}) {
  return new Promise((resolve) => {
    const img = new Image();
    let done = false;
    const finish = (ok) => { if (done) return; done = true; clearTimeout(t); img.onload = img.onerror = null; resolve(ok); };
    const t = setTimeout(() => finish(false), timeout);
    img.referrerPolicy = "no-referrer";
    img.onload = () => finish(img.naturalWidth > 0);
    img.onerror = () => finish(false);
    img.src = url;
  });
}

/**
 * prints: [{ id, image, ... }]
 * options: { load(url) → Promise<boolean>, proxied(url) → url, concurrency, onProgress(done, total), isCancelled() }
 * → { ok, viaProxy, broken: [print], missing: [print], checked, cancelled }
 */
export async function checkImages(prints, { load, proxied, concurrency = 8, onProgress, isCancelled = () => false }) {
  const result = { ok: 0, viaProxy: 0, broken: [], missing: [], checked: 0, cancelled: false };
  let next = 0;
  async function worker() {
    while (next < prints.length) {
      if (isCancelled()) { result.cancelled = true; return; }
      const p = prints[next++];
      if (!p.image) result.missing.push(p);
      else if (await load(p.image)) result.ok++;
      else if (await load(proxied(p.image))) result.viaProxy++;
      else result.broken.push(p);
      result.checked++;
      onProgress && onProgress(result.checked, prints.length);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, prints.length) }, worker));
  const order = new Map(prints.map((p, i) => [p, i]));                  // report in card order, not finishing order
  result.broken.sort((a, b) => order.get(a) - order.get(b));
  result.missing.sort((a, b) => order.get(a) - order.get(b));
  return result;
}
