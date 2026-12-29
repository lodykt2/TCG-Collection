// ============================================================
//  Edge Function: sync-fow — Force of Will TCG (English)
//  PROBE 2 — changes no cards. Looks deeper at forceofwind.online
//  (all sets since 2014) and the official fowtcg.com (Duel Cluster onward).
//  Writes to Admin → Review, lines starting with "FoW probe2".
// ============================================================

import { sql, UA, serveSync, review } from "../_shared/sync.ts";

const BROWSER = { ...UA, Accept: "text/html,application/xhtml+xml,application/json;q=0.9", "Accept-Language": "en-US,en;q=0.9" };
const fetchT = (url: string) => fetch(url, { headers: BROWSER, redirect: "follow", signal: AbortSignal.timeout(25_000) });
const strip = (h: string) => h.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ")
  .replace(/<[^>]+>/g, " ").replace(/&#x27;|&#039;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
const W = "https://www.forceofwind.online";
const O = "https://fowtcg.com";

serveSync("fow", (run) => probe(run));

async function probe(run: number) {
  const notes: [string, string, string][] = [];
  const say = (issue: string, ref: string, detail: string) => {
    // long details are split over several lines so nothing is cut off
    for (let i = 0, part = 1; i < Math.max(detail.length, 1); i += 1800, part++)
      notes.push(["FoW probe2 · " + issue + (detail.length > 1800 ? ` (${part})` : ""), ref, detail.slice(i, i + 1800)]);
  };
  const get = async (url: string) => {
    const t = Date.now();
    const r = await fetchT(url);
    const html = await r.text();
    say("fetched", url, `HTTP ${r.status} · ${html.length} chars · ${Date.now() - t} ms · final ${r.url}`);
    return html;
  };
  const options = (html: string, name: string) => {
    const m = html.match(new RegExp(`<select[^>]*name=["']${name}["'][^>]*>([\\s\\S]*?)</select>`, "i"));
    return m ? [...m[1].matchAll(/<option[^>]*value=["']([^"']*)["'][^>]*>([^<]*)</gi)].map((o) => o[1] + "=" + strip(o[2])) : [];
  };
  const inputs = (html: string, name: string) =>
    [...html.matchAll(new RegExp(`<input[^>]*name=["']${name}["'][^>]*>`, "gi"))].map((m) =>
      (m[0].match(/value=["']([^"']*)["']/)?.[1] ?? "?") + (m[0].match(/id=["']([^"']*)["']/) ? "" : ""));
  const labelsFor = (html: string, name: string) =>
    [...html.matchAll(new RegExp(`<input[^>]*name=["']${name}["'][^>]*value=["']([^"']*)["'][^>]*>\\s*(?:<label[^>]*>)?([^<]{0,60})`, "gi"))]
      .map((m) => m[1] + "=" + strip(m[2]));

  try {
    // ---------- forceofwind: every choice list on the advanced search ----------
    const home = await get(W + "/");
    for (const f of ["sets", "rarity", "format", "alternative", "sort_by", "card_type", "pick_period"]) {
      const o = options(home, f);
      const l = o.length ? o : labelsFor(home, f);
      say("forceofwind choices · " + f, W, (l.length + " values: ") + l.join(" | "));
    }
    say("forceofwind raw 'alternative' field", W, (home.match(/[\s\S]{0,400}name=["']alternative["'][\s\S]{0,800}/i)?.[0] ?? "(not found)").replace(/\s+/g, " "));

    // ---------- forceofwind: one set's search result ----------
    for (const url of [W + "/search?sets=CFC&form_type=advanced-form", W + "/search/?sets=CFC&form_type=advanced-form&page=2",
                       W + "/search?sets=MPR&form_type=advanced-form"]) {
      const h = await get(url);
      const cards = [...new Set([...h.matchAll(/href=["']\/card\/([^"'\/]+)\/?["']/g)].map((m) => m[1]))];
      say("search result card links", url, cards.length + " cards: " + cards.join(" "));
      const pages = [...new Set([...h.matchAll(/href=["']([^"']*page=\d+[^"']*)["']/g)].map((m) => m[1]))];
      say("search result paging links", url, pages.join("\n") || "(none)");
      const imgs = [...new Set([...h.matchAll(/(?:src|data-src)=["']([^"']*media\/cards[^"']*)["']/g)].map((m) => m[1]))];
      say("search result pictures", url, imgs.slice(0, 15).join("\n") || "(none)");
      const firstCard = h.indexOf("/card/");
      say("search result html around first card", url, firstCard < 0 ? "(none)" : h.slice(Math.max(0, firstCard - 600), firstCard + 900).replace(/\s+/g, " "));
    }

    // ---------- forceofwind: individual card pages (normal, promo-ish, old, new, special codes) ----------
    for (const id of ["TMS-064", "WL005", "RL1701-2", "NEV-020", "NEV-006", "CMF-001", "TTW-001", "PR2014-001", "SDV1-001"]) {
      const url = `${W}/card/${id}/`;
      const h = await get(url);
      const body = strip(h);
      const i = body.indexOf("Name:");
      say("card page · " + id, url, i < 0 ? body.slice(0, 600) : body.slice(i, i + 1100));
      const imgs = [...new Set([...h.matchAll(/["']([^"']*media\/cards[^"']*)["']/g)].map((m) => m[1]))];
      say("card pictures · " + id, url, imgs.join("\n") || "(none)");
      const links = [...new Set([...h.matchAll(/href=["'](\/card\/[^"']+)["']/g)].map((m) => m[1]))];
      say("card links on page · " + id, url, links.join(" "));
    }

    // ---------- official: one card page + one product's list ----------
    const oc = await get(O + "/card/3737");
    say("official card page text", O + "/card/3737", strip(oc).slice(0, 1800));
    say("official card page pictures", O + "/card/3737",
      [...new Set([...oc.matchAll(/["']([^"']*\.(?:png|jpg|jpeg|webp))["']/gi)].map((m) => m[1]))].filter((s) => !/common|nav_|tab_btn|logo|arrow/.test(s)).join("\n"));
    const op = await get(O + "/card_search?product_id=54");
    const ids = [...new Set([...op.matchAll(/href=["']https:\/\/fowtcg\.com\/card\/(\d+)["']/g)].map((m) => m[1]))];
    say("official product 54 (NEV) list", O, ids.length + " card links; pages: " +
      [...new Set([...op.matchAll(/card_search\?[^"']*page=(\d+)/g)].map((m) => m[1]))].join(","));
    say("official product 54 text", O, strip(op).replace(/^[\s\S]*?SEARCH RESULTS/, "").slice(0, 1800));
    say("official product 54 pictures", O,
      [...new Set([...op.matchAll(/["']([^"']*(?:storage|media)[^"']*\.(?:png|jpg|jpeg|webp))["']/gi)].map((m) => m[1]))].slice(0, 20).join("\n"));
  } catch (e) {
    say("failed", "", String((e as Error)?.message ?? e));
  }
  await review(run, "fow", notes);
  await sql`select fail_sync(${run}, ${"Probe 2 only — no cards changed. See Admin → Review (FoW probe2)."})`;
  console.log(`✓ fow probe2 #${run}: ${notes.length} lines`);
}
