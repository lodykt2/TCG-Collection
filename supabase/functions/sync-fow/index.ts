// ============================================================
//  Edge Function: sync-fow — Force of Will TCG (English)
//  The parts every game shares are in ../_shared/sync.ts
//
//  Source: Force of Wind (forceofwind.online), the community card database.
//  It has every English set since 2014; the official site only goes back to 2019.
//
//  How cards are placed:
//   • Every card number in a set is one card ("CFC-056").
//   • "CFC-015J" is the J-ruler back of the double-sided ruler CFC-015: not a card
//     of its own. The ruler's type says "Ruler ⇄ J-Ruler", and the dashboard shows
//     a Flip button that switches to the back picture.
//   • "CFC-043^" (same number + ^) is another version of CFC-043 ("Alternate art").
//   • Reprints carrying their own code in another set ("MP01-136") are that set's own card.
//   • Promo sets with their own numbering (Judge, Buy a Box, Pre-release, Will Power
//     Rewards, World Grand Prix, Ruler League, Wanderer League…) are skipped, and so
//     are promo entries inside a set that carry no card number ("L1 Buy a Box").
//   • Foil versions aren't in the source and aren't tracked.
//
//  First sync and the monthly check read every set; weekly syncs read new sets
//  and the newest few. Only cards not seen before have their own page opened.
// ============================================================

import { sql, PROJECT_URL, UA, serveSync, stage, stageSets, review, finish, row } from "../_shared/sync.ts";
import type { Row, SetHint } from "../_shared/sync.ts";

const SELF_URL = PROJECT_URL + "/functions/v1/sync-fow";
const SITE = "https://www.forceofwind.online";
const PICTURES = "https://fowsim.s3.amazonaws.com/media/cards/";
const BUDGET_MS = 45_000;             // work per call; then the next call continues
const PARALLEL = 5;                   // card pages opened at once (polite to a community site)
const NEWEST_WEEKLY = 4;              // weekly syncs re-read this many newest sets (plus any new ones)
const PAGE_SIZE = 30;
/** Promo sets with their own numbering — skipped (you collect set cards only). */
export const PROMO_SETS = new Set(["Judge", "Souvenir", "PR2015", "Pre", "BaB", "WPR", "WGP", "World", "RL", "WL"]);
const BROWSER = { ...UA, Accept: "text/html,application/xhtml+xml", "Accept-Language": "en-US,en;q=0.9" };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const fetchT = (url: string) => fetch(url, { headers: BROWSER, redirect: "follow", signal: AbortSignal.timeout(20_000) });
async function page(url: string): Promise<string | null> {
  for (let attempt = 1; ; attempt++) {
    try {
      const r = await fetchT(url);
      if (r.status === 404) return null;
      if (r.ok) return await r.text();
      throw new Error("HTTP " + r.status);
    } catch (e) {
      if (attempt >= 3) throw new Error(`Force of Wind ${url}: ${(e as Error)?.message ?? e}`);
      await sleep(2000 * attempt);
    }
  }
}

serveSync("fow", (run, mode, token) => start(run, mode, token), (run, token) => step(run, token));

// ── PURE HELPERS (tested without network) ─────────────────────

export const decode = (s: string) => s.replace(/&#x27;|&#0?39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<")
  .replace(/&gt;/g, ">").replace(/&amp;/g, "&").replace(/\\u0027/g, "'").trim();
const strip = (h: string) => decode(h.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ")
  .replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ");

/** The search form's set list, newest first: [{ code, name }]. "Curse of the Frozen Casket (CFC)" → name without the code. */
export function setList(html: string) {
  const m = html.match(/<select[^>]*name=["']sets["'][^>]*>([\s\S]*?)<\/select>/i);
  if (!m) return [];
  return [...m[1].matchAll(/<option[^>]*value=["']([^"']+)["'][^>]*>([^<]*)</gi)].map((o) => {
    const code = decode(o[1]);
    const name = decode(o[2]).replace(new RegExp("\\s*\\(" + code.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\)\\s*$"), "").trim();
    return { code, name: name || code };
  });
}

/** The clusters, oldest first, each with its sets in release order: [{ name, sets: [code…] }]. */
export function clusters(html: string) {
  const out: { name: string; sets: string[] }[] = [];
  for (const m of html.matchAll(/\{\s*"name"\s*:\s*"([^"]+)"\s*,\s*"sets"\s*:\s*\[([^\]]*)\]\s*\}/g)) {
    const sets = [...m[2].matchAll(/"code"\s*:\s*"([^"]+)"/g)].map((x) => decode(x[1]));
    if (sets.length && sets.length <= 30) out.push({ name: decode(m[1]), sets });   // bigger lists are formats, not clusters
  }
  return out;
}

/** Set list + clusters → the dashboard's set entries (cluster = group heading, in release order). */
export function setHints(list: { code: string; name: string }[], cl: { name: string; sets: string[] }[]): SetHint[] {
  const where = new Map<string, { group: string; order: number }>();
  cl.forEach((c, ci) => c.sets.forEach((code, si) => { if (!where.has(code)) where.set(code, { group: c.name, order: (ci + 1) * 100 + si }); }));
  return list.filter((s) => !PROMO_SETS.has(s.code)).map((s, i) => {
    const w = where.get(s.code);
    return { code: s.code, name: s.name, set_group: w ? w.group : "Special products",
             sort_order: w ? w.order : 9000 + (list.length - i) };      // list is newest first
  });
}

/** Card codes on one search page, in order (decoded: "CFC-043%5E" → "CFC-043^"). */
export function searchIds(html: string) {
  const seen = new Set<string>();
  for (const m of html.matchAll(/href=["']\/card\/([^"'\/]+)\/?["']/g)) {
    let id = m[1];
    try { id = decodeURIComponent(id); } catch (_) { /* keep as is */ }
    if (id !== "0") seen.add(id);
  }
  return [...seen];
}

/**
 * One code in a set → what it is.
 *   "CFC-056"  base  ·  "CFC-015J" back of CFC-015  ·  "CFC-043^" version of CFC-043
 *   "CST-LVW"  base (a card with a letter code)  ·  "L1 Buy a Box" (no set prefix) → skip
 */
export function classify(id: string, set: string):
  { kind: "base" | "back" | "version" | "skip"; number: string; suffix?: string } {
  if (!id.startsWith(set + "-")) return { kind: "skip", number: id };
  const rest = id.slice(set.length + 1);
  let m = rest.match(/^(\d+)J$/);
  if (m) return { kind: "back", number: set + "-" + m[1] };
  m = rest.match(/^(\d+)([^\dA-Za-z\s]+|[A-Z*]+)$/);          // "043^", "043^^", "001SR"…
  if (m) return { kind: "version", number: set + "-" + m[1], suffix: m[2] };
  if (/^[A-Za-z0-9]+$/.test(rest)) return { kind: "base", number: id };
  return { kind: "skip", number: id };
}
export function versionLabel(suffix: string) {
  if (/^\^+$/.test(suffix)) return suffix.length === 1 ? "Alternate art" : "Alternate art " + suffix.length;
  return "Variant " + suffix;
}
export const versionId = (number: string, suffix: string) =>
  number + "_" + (/^\^+$/.test(suffix) ? "ALT" + (suffix.length > 1 ? suffix.length : "") : suffix.replace(/\*/g, "S"));

const LABELS = ["Name:", "Type(s):", "Cost:", "Attribute(s):", "Race/Trait(s):", "ATK:", "DEF:", "Text:", "Flavour:", "Set:", "ID:",
                "Rarity:", "Artist:", "Reprints:", "Recent Decks:", "Paradoxical version:", "Non-paradoxical version:",
                "This card is referenced by:", "Divinity:", "Keywords:"];
const field = (block: string, label: string) => {
  const i = block.indexOf(label);
  if (i < 0) return "";
  const rest = block.slice(i + label.length);
  let end = rest.length;
  for (const l of LABELS) { const j = rest.indexOf(" " + l); if (j >= 0 && j < end) end = j; }
  return rest.slice(0, end).trim();
};
const ATTRS: Record<string, string> = { light: "Light", fire: "Fire", water: "Water", wind: "Wind", darkness: "Darkness",
                                        void: "Void", moon: "Moon", time: "Time" };

/** A card page → the front face (and the back face's type, if the page shows one). null if not understood. */
export function cardPage(html: string, id: string) {
  const text = strip(html);
  const start = text.indexOf("Name:");
  if (start < 0) return null;
  const blocks = text.slice(start).split(/(?=Name: )/).filter((b) => b.includes("ID:"));
  if (!blocks.length) return null;
  const idOf = (b: string) => field(b, "ID:").split(" ")[0];
  const front = blocks.find((b) => idOf(b) === id) ?? blocks[0];
  const back = blocks.find((b) => idOf(b) === id + "J");
  // the front face's attribute icons (the first "Attribute(s):" on the page)
  const a = html.indexOf("Attribute(s):");
  let color = "";
  if (a >= 0) {
    let seg = html.slice(a, a + 1500);
    const cut = ["Race/Trait", "ATK:", "Text:", "Flavour:", "Set:"].map((l) => seg.indexOf(l, 14)).filter((j) => j > 0);
    if (cut.length) seg = seg.slice(0, Math.min(...cut));
    color = [...new Set([...seg.matchAll(/costs\/([a-z]+)[.\/]/g)].map((x) => ATTRS[x[1]]).filter(Boolean))].join(" / ");
  }
  return {
    name: field(front, "Name:"),
    type: field(front, "Type(s):").replace(/\s*,\s*/g, ", "),
    rarity: field(front, "Rarity:").split(" ")[0],
    backType: back ? field(back, "Type(s):").replace(/\s*,\s*/g, ", ") : "",
    color,
  };
}
/** A double-sided ruler's type: "Ruler ⇄ J-Ruler" (the dashboard shows a Flip button when it sees ⇄). */
export const twoSided = (front: string, back: string) => (front || "Ruler") + " ⇄ " + (back || "J-Ruler");
export const picture = (id: string) => PICTURES + encodeURIComponent(id) + ".jpg";

// ── THE RUN ───────────────────────────────────────────────────

async function start(run: number, mode: string, token: string) {
  await sql`update sync_runs set status = 'failed', finished_at = now(), message = 'Stopped answering (no progress for 10 minutes)'
             where game = 'fow' and status = 'running' and id <> ${run}
               and coalesce((stats->>'beat')::timestamptz, started_at) < now() - interval '10 minutes'`;
  const [busy] = await sql`
    select id from sync_runs where game = 'fow' and status = 'running' and id <> ${run}
       and coalesce((stats->>'beat')::timestamptz, started_at) > now() - interval '5 minutes'`;
  if (busy) throw new Error(`Force of Will sync #${busy.id} is still working — this one wasn't started.`);

  const home = await page(SITE + "/");
  if (!home) throw new Error("Force of Wind's home page didn't load — nothing changed");
  const list = setList(home);
  if (list.length < 50) throw new Error(`Only ${list.length} sets were listed (expected 100+) — nothing changed`);
  let cl = clusters(home);
  if (!cl.length) cl = clusters((await page(SITE + "/search/?sets=" + encodeURIComponent(list[0].code) + "&form_type=advanced-form")) ?? "");
  const hints = setHints(list, cl);
  const [{ n }] = await sql`select count(*)::int as n from cards where game = 'fow'`;
  const setup = n === 0;
  const excluded = new Set((await sql`select set_code from excluded_sets where game = 'fow'`).map((x: any) => x.set_code));
  const known = new Set((await sql`select code from sets where game = 'fow'`).map((x: any) => x.code));
  const newest = new Set(hints.slice(0, NEWEST_WEEKLY).map((s) => s.code));          // list is newest first
  const queue = hints.map((s) => s.code)
    .filter((c) => !excluded.has(c) && (setup || mode === "full" || !known.has(c) || newest.has(c)));
  await sql`update sync_runs set stats = ${sql.json({ setup, queue, total_sets: queue.length, hints,
                                                       clusters: cl.length, beat: new Date().toISOString() })} where id = ${run}`;
  if (!cl.length) await review(run, "fow", [["Clusters not found — sets were grouped under Special products", SITE, ""]]);
  console.log(`fow #${run}: ${setup ? "first sync" : mode} — ${queue.length} sets`);
  return step(run, token);
}

async function step(run: number, token: string) {
  const t0 = Date.now();
  const [r] = await sql`select status, stats from sync_runs where id = ${run}`;
  if (!r || r.status !== "running") throw new Error(`Run ${run} is not running.`);
  let queue: string[] = r.stats.queue ?? [];
  const hints: SetHint[] = r.stats.hints ?? [];
  let first = true;
  while (queue.length && (first || Date.now() - t0 < BUDGET_MS)) {
    first = false;
    const hint = hints.find((h) => h.code === queue[0]);
    if (hint) await readSet(run, hint);
    queue = queue.slice(1);
    await sql`update sync_runs set stats = stats || ${sql.json({ queue, beat: new Date().toISOString(),
                                                                 step: `sets left: ${queue.length}` })} where id = ${run}`;
  }
  if (!queue.length) return finish(run);
  await fetch(SELF_URL, { method: "POST", headers: { "Content-Type": "application/json", "x-sync-token": token },
                          body: JSON.stringify({ run_id: run }) });
}

/** One set: its card list (page by page), then details for cards not seen before. */
async function readSet(run: number, hint: SetHint) {
  const set = hint.code;
  const ids: string[] = [];
  for (let p = 1; p <= 60; p++) {
    const url = `${SITE}/search/?sets=${encodeURIComponent(set)}&form_type=advanced-form&page=${p}`;
    let html: string | null;
    if (p === 1) html = await page(url);
    else {
      // past the last page Force of Wind answers with an error (HTTP 500/404) instead of an empty list: that means "the end"
      const r = await fetchT(url).catch(() => null);
      if (!r || !r.ok) break;
      html = await r.text();
    }
    const found = html ? searchIds(html) : [];
    const fresh = found.filter((id) => !ids.includes(id));
    ids.push(...fresh);
    if (!fresh.length || found.length < PAGE_SIZE) break;
  }
  const notes: [string, string, string][] = [];
  const bases: string[] = [], backs = new Set<string>(), versions: { id: string; number: string; suffix: string }[] = [], skipped: string[] = [];
  for (const id of ids) {
    const c = classify(id, set);
    if (c.kind === "base") bases.push(id);
    else if (c.kind === "back") backs.add(c.number);
    else if (c.kind === "version") versions.push({ id, number: c.number, suffix: c.suffix! });
    else skipped.push(id);
  }
  // a version whose number has no card of its own: the version stands in as the card
  for (const v of versions) if (!bases.includes(v.number)) notes.push(["Version without its own card — skipped", v.id, set]);

  const knownRows = await sql`select card_id, name, rarity, card_type, color from cards where game = 'fow' and set_code = ${set}`;
  const known = new Map<string, any>(knownRows.map((k: any) => [k.card_id, k]));
  const info = new Map<string, { name: string; type: string; rarity: string; color: string }>();
  const todo = bases.filter((id) => {
    const k = known.get(id);
    if (k && k.name && (!backs.has(id) || String(k.card_type).includes("⇄"))) {
      info.set(id, { name: k.name, type: k.card_type, rarity: k.rarity, color: k.color });
      return false;
    }
    return true;
  });
  for (let i = 0; i < todo.length; i += PARALLEL) {
    await Promise.all(todo.slice(i, i + PARALLEL).map(async (id) => {
      try {
        const html = await page(`${SITE}/card/${encodeURIComponent(id)}/`);
        const c = html ? cardPage(html, id) : null;
        if (!c || !c.name) { notes.push(["Card page not understood — skipped (tried again next sync)", id, set]); return; }
        info.set(id, { name: c.name, rarity: c.rarity, color: c.color,
                       type: backs.has(id) ? twoSided(c.type, c.backType) : c.type });
      } catch (e) {
        notes.push(["Card page didn't load — skipped (tried again next sync)", id, String((e as Error)?.message ?? e)]);
      }
    }));
  }

  const rows: Row[] = [];
  const base = (id: string) => info.get(id);
  for (const id of bases) {
    const b = base(id);
    if (!b) continue;
    rows.push(row({ card_id: id, card_number: id, variant: "Base", set_code: set, name: b.name, rarity: b.rarity,
                    card_type: b.type, color: b.color, image_url: picture(id), product: hint.name, source: "Force of Wind" }));
  }
  for (const v of versions) {
    const b = base(v.number);
    if (!b) continue;
    rows.push(row({ card_id: versionId(v.number, v.suffix), card_number: v.number, variant: versionLabel(v.suffix), set_code: set,
                    name: b.name, rarity: b.rarity, card_type: b.type, color: b.color, image_url: picture(v.id),
                    product: hint.name, source: "Force of Wind" }));
  }
  const firstRead = knownRows.length === 0;                  // these two notes only the first time a set is read
  if (versions.length && firstRead) notes.push(["Alternate versions found (check they look right)", set, versions.map((v) => v.id).join(" · ")]);
  if (skipped.length && firstRead) notes.push(["Promo entries without a card number — skipped", set, skipped.join(" · ")]);
  if (!ids.length) notes.push(["Set listed but no cards came back", set, hint.name]);

  await stageSets(run, "fow", [hint]);
  await stage(run, "fow", rows);
  await review(run, "fow", notes);
  console.log(`fow #${run}: ${set} — ${bases.length} cards, ${versions.length} versions, ${todo.length} pages opened`);
}
