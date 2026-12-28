// ============================================================
//  Edge Function: sync-pokemon — Pokémon TCG (English)
//  STEP 1 — PROBE ONLY. Changes no cards.
//  Checks the two sources the real sync will use and writes what it
//  finds into Admin → Review (lines starting with "Pokémon probe"):
//   • the official card database on pokemon.com (for the first setup)
//   • TCGdex (for weekly updates: versions, rarities, release dates)
// ============================================================

import { sql, UA, serveSync, review } from "../_shared/sync.ts";

const OFFICIAL = "https://www.pokemon.com/us/pokemon-tcg/pokemon-cards";
const TCGDEX = "https://api.tcgdex.net/v2/en";
const clip = (s: string, n = 1800) => (s.length > n ? s.slice(0, n) + " …" : s);
const BROWSER = { ...UA, Accept: "text/html,application/xhtml+xml", "Accept-Language": "en-US,en;q=0.9" };

serveSync("pokemon", (run) => probe(run));

async function probe(run: number) {
  const notes: [string, string, string][] = [];
  const say = (issue: string, ref: string, detail: unknown) =>
    notes.push(["Pokémon probe · " + issue, ref, clip(typeof detail === "string" ? detail : JSON.stringify(detail))]);
  const get = async (url: string, headers: Record<string, string> = BROWSER) => {
    const t = Date.now();
    const r = await fetch(url, { headers, redirect: "follow" });
    const text = await r.text();
    return { r, text, ms: Date.now() - t };
  };
  const blocked = (text: string) =>
    /access denied|captcha|cf-chl|challenge-platform|are you a robot|request unsuccessful|incapsula|akamai|perimeterx/i.test(text);

  // ── 1. Official card database ──────────────────────────────
  try {
    const { r, text, ms } = await get(OFFICIAL + "/?cardName=&cardText=&evolvesFrom=&simpleSubmit=&format=unlimited&hitPointsMin=0&hitPointsMax=340&retreatCostMin=0&retreatCostMax=5&totalAttackCostMin=0&totalAttackCostMax=5&particularArtist=");
    say("official search page", r.url, `HTTP ${r.status} · ${r.headers.get("content-type")} · ${text.length} chars · ${ms} ms · looks blocked: ${blocked(text)}`);
    say("official page start", "", text.slice(0, 600));
    const links = [...new Set([...text.matchAll(/pokemon-cards\/series\/([a-z0-9.\-]+)\/([a-z0-9.\-]+)\/?/gi)].map((m) => m[1] + "/" + m[2]))];
    say("official card links on page 1", String(links.length), links.slice(0, 40).join("  "));
    const pages = text.match(/(\d[\d,]*)\s*(?:<[^>]*>\s*)*(?:of|\/)\s*(?:<[^>]*>\s*)*(\d[\d,]*)/i);
    say("official paging text", "", pages ? pages[0] : "(no 'page X of Y' found)");
    const total = text.match(/([\d,]+)\s+(?:results|cards)/i);
    if (total) say("official result count", "", total[0]);
    const series = [...new Set([...text.matchAll(/(?:name|value)=["']?([a-z0-9]{2,12})["']?[^>]*>\s*([^<]{3,60})</gi)].map((m) => m[1] + "=" + m[2].trim()))];
    say("official expansion filter options (sample)", String(series.length), series.slice(0, 80).join("  "));
    if (links.length) {
      const d = await get(OFFICIAL + "/series/" + links[0] + "/");
      say("official card page", d.r.url, `HTTP ${d.r.status} · ${d.text.length} chars · ${d.ms} ms · looks blocked: ${blocked(d.text)}`);
      const pick = (re: RegExp) => (d.text.match(re)?.[1] ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
      say("official card page content", links[0], {
        title: pick(/<title>([\s\S]*?)<\/title>/i),
        h1: pick(/<h1[^>]*>([\s\S]*?)<\/h1>/i),
        stats: pick(/class="stats-footer"[^>]*>([\s\S]*?)<\/div>/i),
        image: d.text.match(/https?:\/\/[^"' ]+\.(?:png|jpg)/i)?.[0] ?? "",
        around_number: pick(/(\d{1,3}\/\d{1,3}[^<]{0,80})/),
      });
      const page2 = await get(OFFICIAL + "/2?cardName=&format=unlimited");
      const links2 = [...new Set([...page2.text.matchAll(/pokemon-cards\/series\/([a-z0-9.\-]+)\/([a-z0-9.\-]+)\/?/gi)].map((m) => m[1] + "/" + m[2]))];
      say("official page 2", page2.r.url, `HTTP ${page2.r.status} · ${links2.length} card links · first: ${links2.slice(0, 5).join("  ")}`);
    }
  } catch (e) {
    say("official failed", OFFICIAL, String((e as Error)?.message ?? e));
  }

  // ── 2. TCGdex ──────────────────────────────────────────────
  try {
    const json = { ...UA, Accept: "application/json" };
    const s = await get(TCGDEX + "/sets", json);
    const sets = JSON.parse(s.text);
    say("TCGdex sets", TCGDEX + "/sets", `HTTP ${s.r.status} · ${Array.isArray(sets) ? sets.length : "?"} sets · ${s.ms} ms`);
    say("TCGdex set list sample", "", Array.isArray(sets) ? [...sets.slice(0, 5), ...sets.slice(-8)] : sets);
    const last = Array.isArray(sets) ? sets.filter((x: any) => /^(sv|me)/i.test(x.id)).slice(-1)[0] ?? sets.slice(-1)[0] : null;
    if (last) {
      const one = await get(TCGDEX + "/sets/" + last.id, json);
      const set = JSON.parse(one.text);
      say("TCGdex one set", last.id, `HTTP ${one.r.status} · ${one.ms} ms · keys: ${Object.keys(set).join(", ")}`);
      say("TCGdex set details", last.id, { name: set.name, releaseDate: set.releaseDate, serie: set.serie, cardCount: set.cardCount, firstCards: (set.cards ?? []).slice(0, 3) });
      const firstCard = (set.cards ?? [])[0];
      if (firstCard) {
        const c = await get(TCGDEX + "/cards/" + firstCard.id, json);
        const card = JSON.parse(c.text);
        say("TCGdex one card", firstCard.id, `HTTP ${c.r.status} · ${c.ms} ms · keys: ${Object.keys(card).join(", ")}`);
        say("TCGdex card details", firstCard.id, { name: card.name, localId: card.localId, rarity: card.rarity, category: card.category,
          variants: card.variants, variants_detailed: card.variants_detailed, image: card.image, types: card.types, set: card.set?.id });
      }
    }
    const old = await get(TCGDEX + "/cards/base1-4", json);
    say("TCGdex old card (Base Set Charizard)", "base1-4", old.r.ok ? JSON.parse(old.text).variants : `HTTP ${old.r.status}`);
    const t0 = Date.now();
    await Promise.all(["swsh3", "sv03.5", "base1"].map((id) => fetch(TCGDEX + "/sets/" + id, { headers: json }).then((r) => r.text())));
    say("TCGdex speed: 3 sets at once", "", `${Date.now() - t0} ms`);
  } catch (e) {
    say("TCGdex failed", TCGDEX, String((e as Error)?.message ?? e));
  }

  await review(run, "pokemon", notes);
  await sql`select fail_sync(${run}, ${"Probe only — no cards changed. See Admin → Review (lines starting with Pokémon probe)."})`;
  console.log(`✓ pokemon probe #${run}: ${notes.length} lines written to Review`);
}
