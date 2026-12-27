// ============================================================
//  Edge Function: sync-riftbound — Riftbound
//  The parts every game shares (database, downloads, staging, the
//  web handler) are in ../_shared/sync.ts
// ============================================================

import { sql, PROJECT_URL, UA, serveSync, fetchRetry, fetchJson, stage, stageSets, toDate, review, finish, row } from "../_shared/sync.ts";
import type { Row, SetHint } from "../_shared/sync.ts";

serveSync("riftbound", (run) => riftbound(run));


// ════════════════════════════════════════════════════════════
//  RIFTBOUND — Riftcodex public API (unofficial fan project, no key)
//  https://riftcodex.com/docs — cards are paged 100 at a time.
//  Alt arts, overnumbered and signature prints are attached to their
//  base card: alt arts by number, the others by name (unique only).
// ════════════════════════════════════════════════════════════
const RFT = {
  API: "https://api.riftcodex.com",
  RARITY: { common: "C", uncommon: "U", rare: "R", epic: "E", showcase: "S", promo: "P" } as Record<string, string>,
  KNOWN_IMAGE_HOSTS: ["riftcodex.com", "rgpub.io", "riotgames.com", "leagueoflegends.com"],
};

/** "ogn-257-298" → "OGN-257", keeping any letter suffix ("ogn-027a-298" → "OGN-027a"). */
function rftId(c: any): string {
  const parts = String(c.riftbound_id || "").trim().split("-").filter(Boolean);
  if (parts.length >= 3) return parts[0].toUpperCase() + "-" + parts.slice(1, -1).join("-");
  if (parts.length === 2) return parts[0].toUpperCase() + "-" + parts[1];
  const code = String(c.public_code || "").split("/")[0].trim();
  return code || String(c.id);
}
const rftBaseNumber = (id: string) => id.replace(/[A-Za-z*]+$/, "");          // "OGN-027a" → "OGN-027"
/** Name for matching prints of the same card: the treatment in brackets at the end doesn't count.
 *  "Master Yi - Wuju Bladesman (Metal)" and "… (Starter)" → "master yi - wuju bladesman". */
//  Uses the printed name, not the source's "clean_name" (which can differ between prints of one card).
//  Punctuation doesn't count either: "Master Yi, Wuju Bladesman" = "Master Yi - Wuju Bladesman".
export const rftKey = (c: any) => String(c?.name || c?.metadata?.clean_name || "").toLowerCase()
  .replace(/\s*\([^)]*\)\s*$/, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
/** The collector number printed on the card ("OGS-019/024" → "OGS-019"), or "". */
export const rftPrinted = (c: any) => {
  const m = String(c?.public_code || "").toUpperCase().match(/^([A-Z]+)-?(\d+)/);
  return m ? m[1] + "-" + m[2] : "";
};

/**
 * Which card does each print belong to? Returns card_number per print (same order as raw) plus notes.
 * Every print that is really an earlier card (promo, reprint, overnumbered, signature) joins that card:
 *   1. the number printed on it, when that's another card's number (a promo printed "OGS-019/024" → OGS-019);
 *   2. else its name, without the bracketed treatment ("(Metal)"), in the EARLIEST set that has it.
 * It doesn't rely on set names, so a promo set called anything ("OPP", "Organized Play"…) works.
 * setOrder: set code → release order (lower = earlier).
 */
export function rftPlace(raw: any[], setOrder: Record<string, number>, isPromoSet: (code: string) => boolean = () => false) {
  const special = (c: any) => { const m = c.metadata || {}; return !!(m.overnumbered || m.signature || m.alternate_art); };
  // release order; a set missing from the set list counts as late, and a promo set always comes last,
  // so a promo is never taken for the original
  const order = (n: string) => { const code = n.split("-")[0].toUpperCase();
    return (setOrder[code] ?? 99999) + (isPromoSet(code) ? 1000000 : 0); };
  const own = raw.map((c) => rftBaseNumber(rftId(c)));
  // the plain prints of each name, per card number
  const byName: Record<string, Set<string>> = {};
  const allNumbers = new Set<string>();
  raw.forEach((c, i) => {
    if (special(c)) return;
    allNumbers.add(own[i]);
    (byName[rftKey(c)] ??= new Set()).add(own[i]);
  });
  const notes: [string, string, string][] = [];
  const numbers = raw.map((c, i) => {
    const printed = rftPrinted(c);
    if (printed && printed !== own[i] && allNumbers.has(printed)) return printed;
    const all = [...(byName[rftKey(c)] ?? [])];
    if (all.length < 2 && !(all.length === 1 && all[0] !== own[i])) return own[i];
    const first = Math.min(...all.map(order));
    const originals = all.filter((n) => order(n) === first);
    if (originals.length === 1) return originals[0];
    if (!originals.includes(own[i])) notes.push(["Matches several cards — kept as its own card", rftId(c), c.name + " → " + originals.join(", ")]);
    return own[i];
  });
  // promos that didn't join any card: listed once, so you can check them
  const alone = raw.filter((c, i) => isPromoSet(own[i].split("-")[0].toUpperCase()) && numbers[i] === own[i]);
  if (alone.length) notes.push(["Promos kept as their own card (no earlier card with that name or number)", alone.length + " prints",
    alone.slice(0, 40).map((c) => rftId(c) + " " + c.name).join(" · ")]);
  return { numbers, notes };
}

async function riftbound(run: number) {
  const issues: [string, string, string][] = [];

  // sets, in release order
  const hints: SetHint[] = [];
  try {
    let json: any;
    try { json = await fetchJson(RFT.API + "/sets?size=100"); } catch (_) { json = await fetchJson(RFT.API + "/sets"); }
    const sets: any[] = (Array.isArray(json) ? json : json.items) ?? [];
    sets.sort((a, b) => String(a.published_on || "").localeCompare(String(b.published_on || "")));
    sets.forEach((st, i) => {
      const code = String(st.set_id || "").toUpperCase();
      if (code) hints.push({ code, name: String(st.name || st.label || code).trim(),
                             set_group: /promo/i.test(st.name || "") ? "Promo" : "Set", sort_order: (i + 1) * 10,
                             release_date: toDate(st.published_on) });
    });
  } catch (e) { issues.push(["Couldn't read the set list", "riftcodex.com", String(e)]); }

  // every card, page by page
  const raw: any[] = [];
  for (let page = 1, pages = 1; page <= pages && page <= 60; page++) {
    const json = await fetchJson(`${RFT.API}/cards?page=${page}&size=100&sort=collector_number`);
    raw.push(...(json.items ?? []));
    pages = Number(json.pages) || page;
    await new Promise((r) => setTimeout(r, 300));
  }
  if (raw.length < 300) throw new Error(`Riftcodex returned ${raw.length} cards — looks broken. Nothing was changed.`);

  const promoSets = new Set(hints.filter((h) => h.set_group === "Promo").map((h) => h.code));
  // release order; promo sets always count as later, so a promo never becomes the "original"
  const promoNames = new Set(raw.filter((c) => /promo/i.test(String(c.set?.label || c.set?.name || ""))).map((c) => String(c.set?.set_id || "").toUpperCase()));
  const isPromoSet = (code: string) => promoSets.has(code) || promoNames.has(code) || /^[A-Z]*P$/.test(code);
  const setOrder: Record<string, number> = Object.fromEntries(hints.map((h) => [h.code, h.sort_order]));
  const { numbers, notes } = rftPlace(raw, setOrder, isPromoSet);
  issues.push(...notes);

  const rows: Row[] = [];
  const seen = new Map<string, string>();                              // id → name|image, to spot repeats
  const hosts = new Set<string>();
  for (const [i, c] of raw.entries()) {
    const rid = rftId(c);
    const look = String(c.name || "") + "|" + String(c.media?.image_url || "");
    if (seen.get(rid) === look) continue;                              // the source lists the same print twice: keep one
    let id = rid, extra = 1;
    while (seen.has(id)) { id = rid + "+".repeat(extra); extra++; }     // a truly different print with the same code
    seen.set(id, look);
    const m = c.metadata || {}, cl = c.classification || {};
    const setCode = String(c.set?.set_id || id.split("-")[0]).toUpperCase();
    const number = numbers[i];
    const kinds = [m.alternate_art && "Alt Art", m.overnumbered && "Overnumbered", m.signature && "Signature"].filter(Boolean) as string[];
    let variant = kinds.length ? kinds.join(" · ") : "Base";
    if (number.split("-")[0].toUpperCase() !== setCode) {                 // a print of an earlier card, from another set
      const treatment = String(c.name || "").match(/\(([^)]*)\)\s*$/)?.[1];      // "(Metal)" → "Metal"
      const where = isPromoSet(setCode) ? "Promo" : "Reprint " + setCode;
      variant = [where, treatment && !/starter/i.test(treatment) ? treatment : "", ...kinds].filter(Boolean).join(" · ");
    }
    if (extra > 1) variant += " · version " + extra;
    const img = String(c.media?.image_url || "");
    try { if (img) hosts.add(new URL(img).hostname); } catch (_) { /* odd link */ }
    rows.push(row({
      card_id: id, card_number: number, variant,
      set_code: number.split("-")[0].toUpperCase(),
      name: String(c.name || "").trim(),
      rarity: RFT.RARITY[String(cl.rarity || "").toLowerCase()] || String(cl.rarity || "").toUpperCase(),
      card_type: [cl.supertype, cl.type].filter(Boolean).join(" "),
      color: (cl.domain || []).join("/"),
      image_url: img, product: String(c.set?.label || ""), source: "riftcodex.com",
    }));
  }
  const unknownHosts = [...hosts].filter((hn) => !RFT.KNOWN_IMAGE_HOSTS.some((k) => hn === k || hn.endsWith("." + k)));
  if (unknownHosts.length) issues.push(["Card images come from a site the image function doesn't allow yet", unknownHosts.join(", "),
                                        "PDFs will show boxes for Riftbound until it's added"]);
  // make sure every set used has a name hint
  for (const code of new Set(rows.map((r) => r.set_code))) if (!hints.some((h) => h.code === code))
    hints.push({ code, name: code, set_group: "Set", sort_order: 9000 });
  await stageSets(run, "riftbound", hints);
  await stage(run, "riftbound", rows);
  await review(run, "riftbound", issues);
  await finish(run);
}
