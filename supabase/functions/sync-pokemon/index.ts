// ============================================================
//  Edge Function: sync-pokemon — Pokémon TCG (English)
//  The parts every game shares are in ../_shared/sync.ts
//
//  Source: TCGdex (every set, card, version, rarity and release date).
//  The official site (pokemon.com) blocks automated reading after the first
//  request, so it is asked ONE thing, once: its set filter, which lists every
//  official English set. Sets on TCGdex that aren't on that list (e.g.
//  Japanese-only) go into Excluded sets; bring any back in Admin → Set menu.
//  First sync and the monthly check read every set; weekly syncs (Saturdays)
//  read the sets from the last few months, upcoming ones and new ones.
//  Official names and pictures win when the table pokemon_official has them
//  (it is empty unless they're imported later).
// ============================================================

import { sql, PROJECT_URL, UA, serveSync, stage, stageSets, review, finish, row } from "../_shared/sync.ts";
import type { Row, SetHint } from "../_shared/sync.ts";

const SELF_URL = PROJECT_URL + "/functions/v1/sync-pokemon";
const OFFICIAL = "https://www.pokemon.com/us/pokemon-tcg/pokemon-cards";
const OFFICIAL_QUERY = "?cardName=&cardText=&evolvesFrom=&simpleSubmit=&format=unlimited&hitPointsMin=0&hitPointsMax=340" +
  "&retreatCostMin=0&retreatCostMax=5&totalAttackCostMin=0&totalAttackCostMax=5&particularArtist=";
const TCGDEX = "https://api.tcgdex.net/v2/en";
const BUDGET_MS = 100_000;            // work per call; then the next call continues (each call has its own time limit)
const RECENT_DAYS = 150;              // weekly syncs re-read sets released in this window (and upcoming ones)
const BROWSER = { ...UA, Accept: "text/html,application/xhtml+xml", "Accept-Language": "en-US,en;q=0.9" };
const JSON_H = { ...UA, Accept: "application/json" };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Every request gives up after 20 seconds, so one slow answer can't stall the whole sync. */
const fetchT = (url: string, init: RequestInit = {}) => fetch(url, { ...init, signal: AbortSignal.timeout(20_000) });
const tcgdexJson = async (path: string) => {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetchT(TCGDEX + path, { headers: JSON_H });
      if (res.ok) return await res.json();
      if (res.status === 404) return null;
      throw new Error("HTTP " + res.status);
    } catch (e) {
      if (attempt >= 3) throw new Error(`TCGdex ${path}: ${(e as Error)?.message ?? e}`);
      await sleep(2000 * attempt);
    }
  }
};

serveSync("pokemon", (run, mode, token) => start(run, mode, token), (run, token) => step(run, token));

// ── PURE HELPERS (tested without network) ─────────────────────

/** Cards on one official results page: [{ code, number, name, image }]. */
export function officialCards(html: string) {
  const out: { code: string; number: string; name: string; image: string }[] = [];
  const seen = new Set<string>();
  const re = /<a[^>]+href=["'][^"']*pokemon-cards\/series\/([a-z0-9.\-]+)\/([a-z0-9.\-]+)\/?["'][^>]*>([\s\S]*?)<\/a>/gi;
  for (const m of html.matchAll(re)) {
    const code = m[1].toLowerCase(), number = m[2].toUpperCase();
    const key = code + "/" + number;
    if (seen.has(key)) continue;
    seen.add(key);
    const inner = m[3];
    const img = inner.match(/<img[^>]+src=["']([^"']+)["']/i)?.[1] ?? "";
    const alt = inner.match(/<img[^>]+alt=["']([^"']*)["']/i)?.[1] ?? "";
    const text = inner.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    out.push({ code, number, name: decodeHtml(alt || text), image: img.startsWith("http") ? img : img ? new URL(img, OFFICIAL).href : "" });
  }
  if (!out.length) {          // a different page layout: still take the card list from the links (names then come from TCGdex)
    for (const m of html.matchAll(/pokemon-cards\/series\/([a-z0-9.\-]+)\/([a-z0-9.\-]+)\/?/gi)) {
      const code = m[1].toLowerCase(), number = m[2].toUpperCase();
      if (!seen.has(code + "/" + number)) { seen.add(code + "/" + number); out.push({ code, number, name: "", image: "" }); }
    }
  }
  return out;
}
/** "1 of 1558" → 1558 */
export function officialPageCount(html: string) {
  const m = html.match(/\b1\s*(?:<[^>]*>\s*)*(?:of|\/)\s*(?:<[^>]*>\s*)*([\d,]{2,})/i);
  return m ? Number(m[1].replace(/,/g, "")) : 0;
}
const decodeHtml = (s: string) => s.replace(/&amp;/g, "&").replace(/&#0?39;|&apos;/g, "'").replace(/&quot;/g, '"')
  .replace(/&eacute;/g, "é").replace(/&#233;/g, "é").replace(/&lt;/g, "<").replace(/&gt;/g, ">").trim();

/** Card number for matching: "001" = "1", "TG01" = "TG1". */
export const numKey = (n: string) => String(n ?? "").toUpperCase().replace(/^([A-Z]*)0+(?=\d)/, "$1");

/** Official set code → TCGdex set id (or null). "sv3pt5" → "sv03.5", "swsh12tg" → "swsh12", "me2pt5" → "me02.5". */
export function mapSet(code: string, tcgdexIds: string[]) {
  const ids = new Map(tcgdexIds.map((id) => [id.toLowerCase(), id]));
  const c = code.toLowerCase().replace(/pt5/, ".5");
  const tries = new Set<string>();
  for (const base of [c, c.replace(/(tg|gg)$/, ""), c.replace(/c$/, "")]) {
    tries.add(base);
    const m = base.match(/^([a-z]+)(\d+)(.*)$/);
    if (m) { tries.add(m[1] + m[2].padStart(2, "0") + m[3]); tries.add(m[1] + String(Number(m[2])) + m[3]); }
  }
  for (const t of tries) if (ids.has(t)) return ids.get(t)!;
  return null;
}

/** Every TCGdex set an official code stands for. Usually one (mapSet); a code like "zsv10pt5" (Black Bolt)
 *  has no exact match, so its stem "sv10.5" covers the TCGdex sets that start with it (sv10.5b, sv10.5w). */
export function coveredBy(code: string, tcgdexIds: string[]) {
  const exact = mapSet(code, tcgdexIds);
  if (exact) return [exact];
  const m = code.toLowerCase().replace(/pt5/, ".5").match(/^[a-z]?((?:sv|swsh|sm|xy|bw|me)\d+(?:\.5)?)/);
  if (!m) return [];
  const stems = new Set([m[1], m[1].replace(/^([a-z]+)(\d)(?!\d)/, "$10$2")]);
  return tcgdexIds.filter((id) => [...stems].some((st) => id.toLowerCase().startsWith(st)));
}

/** One TCGdex card (+ the official card, if any) → its prints. */
export function printsOf(card: any, set: { id: string; name: string }, official?: { name: string; image: string }) {
  const id = String(card.id);
  const v = card.variants ?? {};
  const name = official?.name || String(card.name ?? "");
  const image = official?.image || (card.image ? card.image + "/high.webp" : "");
  const base = { card_number: id, set_code: set.id, name, rarity: String(card.rarity ?? ""),
                 card_type: String(card.category ?? ""), color: (card.types ?? []).join(" / "),
                 image_url: image, product: set.name, source: official ? "pokemon.com + TCGdex" : "TCGdex" };
  const rows: Row[] = [row({ ...base, card_id: id, variant: "Base" })];
  if (v.normal && v.holo) rows.push(row({ ...base, card_id: id + "_H", variant: "Holo" }));
  if (v.reverse) rows.push(row({ ...base, card_id: id + "_RH", variant: "Reverse Holo" }));
  if (v.firstEdition) rows.push(row({ ...base, card_id: id + "_1E", variant: "1st Edition" }));
  if (v.wPromo) rows.push(row({ ...base, card_id: id + "_W", variant: "W Stamp" }));
  return rows;
}

// ── THE RUN ───────────────────────────────────────────────────

async function start(run: number, mode: string, token: string) {
  await sql`update sync_runs set status = 'failed', finished_at = now(), message = 'Stopped answering (no progress for 10 minutes)'
             where game = 'pokemon' and status = 'running' and id <> ${run}
               and coalesce((stats->>'beat')::timestamptz, started_at) < now() - interval '10 minutes'`;
  const [busy] = await sql`
    select id from sync_runs where game = 'pokemon' and status = 'running' and id <> ${run}
       and coalesce((stats->>'beat')::timestamptz, started_at) > now() - interval '5 minutes'`;
  if (busy) throw new Error(`Pokémon sync #${busy.id} is still working — this one wasn't started.`);
  const [{ n }] = await sql`select count(*)::int as n from cards where game = 'pokemon'`;
  await sql`update sync_runs set stats = ${sql.json({ setup: n === 0, beat: new Date().toISOString() })} where id = ${run}`;
  console.log(`pokemon #${run}: ${n === 0 ? "first sync — every set" : mode}`);
  return step(run, token);
}

async function step(run: number, token: string) {
  const t0 = Date.now();
  const [r] = await sql`select mode, status, stats from sync_runs where id = ${run}`;
  if (!r || r.status !== "running") throw new Error(`Run ${run} is not running.`);
  if (!r.stats.queue) await planTcgdex(run, r.mode, !!r.stats.setup);
  const more = await readTcgdex(run, t0);
  if (!more) return wrapUp(run);
  await sql`update sync_runs set stats = stats || ${sql.json({ beat: new Date().toISOString() })} where id = ${run}`;
  await fetchT(SELF_URL, { method: "POST", headers: { "Content-Type": "application/json", "x-sync-token": token },
                          body: JSON.stringify({ run_id: run }) });
}

/** The official English set codes, read once from the official site's set filter (one request). */
export function officialSetCodes(html: string, tcgdexIds: string[]) {
  const tokens = new Set<string>();
  for (const m of html.matchAll(/(?:name|id|value|data-[a-z-]+)=["']([a-z0-9]{2,14})["']/gi)) tokens.add(m[1].toLowerCase());
  return [...tokens].filter((t) => coveredBy(t, tcgdexIds).length);
}
async function englishSets(run: number, ids: string[]) {
  const [c] = await sql`select english_codes from pokemon_crawl where id = 1`;
  if (c?.english_codes?.length) return c.english_codes as string[];
  try {
    const res = await fetchT(OFFICIAL + "/" + OFFICIAL_QUERY, { headers: BROWSER });
    const codes = res.status === 200 ? officialSetCodes(await res.text(), ids) : [];
    if (codes.length >= 20) {
      await sql`insert into pokemon_crawl (id, english_codes, english_read_at) values (1, ${codes}, now())
                on conflict (id) do update set english_codes = excluded.english_codes, english_read_at = now()`;
      return codes;
    }
    await review(run, "pokemon", [["Couldn't read the official English set list — every TCGdex set was included; please exclude non-English ones in Set menu",
                                   OFFICIAL, "HTTP " + res.status + ", " + codes.length + " set codes found"]]);
  } catch (e) {
    await review(run, "pokemon", [["Couldn't read the official English set list — every TCGdex set was included", OFFICIAL, String((e as Error)?.message ?? e)]]);
  }
  return null;
}

/** Decides which TCGdex sets this run reads, and stages the set list. */
async function planTcgdex(run: number, mode: string, setup: boolean) {
  const sets: any[] = await tcgdexJson("/sets");
  const ids = sets.map((s) => String(s.id));
  const english = await englishSets(run, ids);
  const official = await sql`select code, count(*)::int as n from pokemon_official group by code`;     // only if imported
  const covered = new Map<string, string[]>();                    // TCGdex set → official codes
  const unmapped: string[] = [], unmappedCodes: string[] = [];
  for (const code of english ?? []) for (const id of coveredBy(code, ids)) if (!covered.has(id)) covered.set(id, []);
  for (const o of official) {
    const id = mapSet(o.code, ids);
    if (id) (covered.get(id) ?? covered.set(id, []).get(id)!).push(o.code);
    else { unmapped.push(o.code + " (" + o.n + " cards)"); unmappedCodes.push(o.code); }
  }
  // release dates: the set list has none, so read each set's details lightly (in groups of 10)
  const details: Record<string, any> = {};
  await sql`update sync_runs set stats = stats || ${sql.json({ beat: new Date().toISOString(), step: "reading the set list" })} where id = ${run}`;
  for (let i = 0; i < ids.length; i += 10) {
    await Promise.all(ids.slice(i, i + 10).map(async (id) => {
      try { details[id] = await tcgdexJson("/sets/" + encodeURIComponent(id)); } catch (_) { /* a set without details still gets read later */ }
    }));
  }
  const [crawl] = await sql`select english_read_at, excluded_done from pokemon_crawl where id = 1`;
  const cutoff = new Date(crawl?.english_read_at ?? Date.now()); cutoff.setDate(cutoff.getDate() - 30);
  const notes: [string, string, string][] = [];
  // not on the official English list → not an English set. Only judged within the years the official
  // list covers: older sets than its oldest one (if it doesn't go back that far) are kept.
  const coveredDates = [...covered.keys()].map((id) => details[id]?.releaseDate).filter(Boolean).sort();
  const oldest = coveredDates[0] ?? "0000";
  const onlyTcgdex = english ? ids.filter((id) => !covered.has(id) && (details[id]?.releaseDate ?? "9999") >= oldest &&
                                                 !(details[id]?.releaseDate && new Date(details[id].releaseDate) >= cutoff)) : [];
  const older = english ? ids.filter((id) => !covered.has(id) && (details[id]?.releaseDate ?? "9999") < oldest) : [];
  if (english && older.length && setup) notes.push(["Older than the official site's list — included (check none are non-English)",
                                                    older.length + " sets", older.map((id) => id + " " + (details[id]?.name ?? "")).join(" · ")]);
  if (english && !crawl?.excluded_done && onlyTcgdex.length) {
    const rows = onlyTcgdex.map((id) => ({ game: "pokemon", set_code: id, reason: "Not on the official English card list (only on TCGdex)" }));
    await sql`insert into excluded_sets ${sql(rows)} on conflict do nothing`;
    await sql`update pokemon_crawl set excluded_done = true where id = 1`;
    notes.push(["Sets only on TCGdex were put in Excluded sets — bring any back in Admin → Set menu",
                onlyTcgdex.length + " sets", onlyTcgdex.map((id) => id + " " + (details[id]?.name ?? "")).join(" · ")]);
  }
  if (unmapped.length) notes.push(["Official sets with no TCGdex match — their cards come from the official site only (no versions); rename them in Set menu",
                                   unmapped.length + " sets", unmapped.join(" · ")]);
  const excluded = new Set((await sql`select set_code from excluded_sets where game = 'pokemon'`).map((x) => x.set_code));
  const recent = new Date(); recent.setDate(recent.getDate() - RECENT_DAYS);
  const known = new Set((await sql`select code from sets where game = 'pokemon'`).map((x) => x.code));
  const queue = ids.filter((id) => !excluded.has(id) && (setup || mode === "full" || !known.has(id) ||
    !details[id]?.releaseDate || new Date(details[id].releaseDate) >= recent));
  const newOnes = english ? ids.filter((id) => !covered.has(id) && !excluded.has(id) && !onlyTcgdex.includes(id) && !known.has(id)) : [];
  if (newOnes.length) notes.push(["New sets from TCGdex (not yet on the official list) — check they're English releases",
                                  newOnes.length + " sets", newOnes.map((id) => id + " " + (details[id]?.name ?? "")).join(" · ")]);
  // set list, in release order
  const ordered = ids.filter((id) => details[id]).sort((a, b) => String(details[a].releaseDate ?? "9999").localeCompare(String(details[b].releaseDate ?? "9999")));
  const hints: SetHint[] = ordered.map((id, i) => ({ code: id, name: String(details[id].name ?? id), set_group: String(details[id].serie?.name ?? "Other"),
                                                    sort_order: (i + 1) * 10, release_date: details[id].releaseDate ?? null }));
  await stageSets(run, "pokemon", hints);
  await review(run, "pokemon", notes);
  await sql`update sync_runs set stats = stats || ${sql.json({ queue, covered: Object.fromEntries(covered), total_sets: queue.length,
                                                       unmapped: unmappedCodes })} where id = ${run}`;
}

/** Reads queued TCGdex sets (every card, for its versions) until the time budget is used. true = more to do. */
async function readTcgdex(run: number, t0: number) {
  const [r] = await sql`select stats from sync_runs where id = ${run}`;
  let queue: string[] = r.stats.queue ?? [];
  const covered: Record<string, string[]> = r.stats.covered ?? {};
  const notes: [string, string, string][] = [];
  while (queue.length && Date.now() - t0 < BUDGET_MS) {
    const id = queue[0];
    const set = (await tcgdexJson("/sets/" + encodeURIComponent(id))) ?? { name: id, cards: [] };
    const codes = covered[id] ?? [];                                  // official codes with imported cards (usually none)
    const off = codes.length ? await sql`select code, number, name, image from pokemon_official where code = any(${codes})` : [];
    const offByNum = new Map<string, any>(off.map((o: any) => [numKey(o.number), o]));
    const brief: any[] = set.cards ?? [];
    const full: any[] = new Array(brief.length);
    for (let i = 0; i < brief.length; i += 8) {
      await Promise.all(brief.slice(i, i + 8).map(async (b, k) => {
        for (let a = 0; a < 2 && !full[i + k]; a++) {
          try { const res = await fetchT(TCGDEX + "/cards/" + encodeURIComponent(b.id), { headers: JSON_H }); if (res.ok) full[i + k] = await res.json(); }
          catch (_) { /* retry once, then the short entry is used */ }
        }
        full[i + k] ??= b;                                              // fall back to the short entry (no versions)
      }));
    }
    const rows: Row[] = [];
    const matched = new Set<string>();
    for (const c of full) {
      const o = offByNum.get(numKey(c.localId));
      if (o) matched.add(numKey(c.localId));
      rows.push(...printsOf(c, { id, name: String(set.name ?? id) }, o));
    }
    // on the official site but not on TCGdex: still a card (official data, no versions)
    const missing = off.filter((o: any) => !matched.has(numKey(o.number)));
    for (const o of missing) rows.push(row({ card_id: id + "-" + o.number, card_number: id + "-" + o.number, set_code: id, name: o.name,
                                             image_url: o.image, product: String(set.name ?? id), source: "pokemon.com", variant: "Base" }));
    if (missing.length) notes.push(["On the official site but not on TCGdex — added without versions", id, missing.map((o: any) => o.number + " " + o.name).slice(0, 60).join(" · ")]);
    const extra = codes.length ? full.filter((c) => !offByNum.has(numKey(c.localId))).length : 0;
    if (extra) notes.push(["On TCGdex but not on the official site — added, please check", id, extra + " cards"]);
    await stage(run, "pokemon", rows);
    queue = queue.slice(1);
    await sql`update sync_runs set stats = stats || ${sql.json({ queue, beat: new Date().toISOString() })} where id = ${run}`;
  }
  await review(run, "pokemon", notes);
  console.log(`pokemon #${run}: ${queue.length} TCGdex sets left`);
  return queue.length > 0;
}

async function wrapUp(run: number) {
  // official sets TCGdex doesn't have: their cards straight from the official site (setup and full checks)
  const [r] = await sql`select mode, stats from sync_runs where id = ${run}`;
  const codes: string[] = r.stats.unmapped ?? [];
  if (codes.length && (r.stats.setup || r.mode === "full")) {
    const off = await sql`select code, number, name, image from pokemon_official where code = any(${codes})`;
    const excluded = new Set((await sql`select set_code from excluded_sets where game = 'pokemon'`).map((x) => x.set_code));
    await stageSets(run, "pokemon", codes.filter((c) => !excluded.has(c))
      .map((c) => ({ code: c, name: "", set_group: "Other", sort_order: 99000 })));       // no name yet → Review asks for one
    await stage(run, "pokemon", off.filter((o: any) => !excluded.has(o.code)).map((o: any) =>
      row({ card_id: o.code + "-" + o.number, card_number: o.code + "-" + o.number, set_code: o.code, name: o.name,
            image_url: o.image, product: o.code, source: "pokemon.com", variant: "Base" })));
  }
  const [{ n }] = await sql`select count(*)::int as n from staging where run_id = ${run}`;
  console.log(`pokemon #${run}: ${n} prints staged → applying`);
  await finish(run);
}
