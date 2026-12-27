// ============================================================
//  Edge Function: sync-digimon — Digimon Card Game
//  The parts every game shares (database, downloads, staging, the
//  web handler) are in ../_shared/sync.ts
// ============================================================

import { sql, PROJECT_URL, UA, serveSync, fetchRetry, fetchJson, stage, stageSets, toDate, review, finish, row } from "../_shared/sync.ts";
import type { Row, SetHint } from "../_shared/sync.ts";

const SELF_URL = PROJECT_URL + "/functions/v1/sync-digimon";   // each batch of a full sync calls the next one
serveSync("digimon", (run, mode, token) => digimonStart(run, mode, token), (run, token) => digimonBatch(run, token));


// ════════════════════════════════════════════════════════════
//  DIGIMON — Bandai official card list (+ digimoncard.io for gaps)
//  Weekly: only recent products, and pages whose fingerprint changed.
//  Full:   every product page, 12 per batch, each batch a new call.
// ════════════════════════════════════════════════════════════
const DGM = {
  LIST: "https://world.digimoncard.com/cardlist/",
  PRODUCTS: "https://world.digimoncard.com/products/",      // release dates (same region as the card list)
  IMG: "https://world.digimoncard.com/images/cardlist/card/",
  DCIO: "https://digimoncard.io/api-public",
  BATCH: 12,
  ORDER: { BT: 0, EX: 1, ST: 2, AD: 3, RB: 4, LM: 5, P: 6, TOKEN: 7 } as Record<string, number>,
  GROUPS: { BT: "Booster", EX: "Extra Booster", ST: "Starter Deck", AD: "Advanced Booster",
            RB: "Resurgence Booster", LM: "Limited", P: "Promo", TOKEN: "Token" } as Record<string, string>,
};

const decode = (s: string) => String(s ?? "")
  .replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#0?39;/g, "'")
  .replace(/&rsquo;|&#8217;/g, "’").replace(/&lsquo;|&#8216;/g, "‘")
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();

const isToken = (n: string) => /TOKEN/i.test(n);
function dgmSetCode(n: string) {
  const m = n.match(/^([A-Z]+)(\d*)-/i);
  if (!m) return isToken(n) ? "TOKEN" : "";
  return m[1].toUpperCase() + (m[2] ? String(parseInt(m[2], 10)) : "");
}
function dgmOrder(code: string) {
  const m = code.match(/^([A-Z]+)(\d*)$/);
  if (!m) return 9000;
  return (DGM.ORDER[m[1]] ?? 8) * 1000 + (m[2] ? parseInt(m[2], 10) : 0);
}
function dgmCodeFromCategory(name: string) {
  const m = name.match(/\[([A-Z]+)-?(\d+)\s*[\]］]/);
  return !m || m[1] === "LM" ? "" : m[1] + String(parseInt(m[2], 10));
}
/** Set a product page puts its cards in: "[ST-25]" → ST25, a Limited page → LM, else "" (unknown). */
function dgmProductSet(name: string) {
  const m = name.match(/\[([A-Z]+)-?(\d+)\s*[\]］]/);
  if (!m) return "";
  return m[1] === "LM" ? "LM" : m[1] + String(parseInt(m[2], 10));
}
const dgmFamily = (code: string) => code.replace(/\d+$/, "");
/** Code families with printed products of their own, read from Bandai's product list
 *  (BT, EX, ST, AD, RB, PB …). Digital codes (SD, BD, ED …) never have one. */
const DGM_ALWAYS_PRINTED = ["LM", "P", "TOKEN"];
function dgmPrintedFamilies(cats: { name: string }[]) {
  const f = new Set(DGM_ALWAYS_PRINTED);
  for (const c of cats) { const code = dgmProductSet(c.name); if (code) f.add(dgmFamily(code)); }
  return [...f];
}
/** "BD01-02", "BD1-002", "bd1-2" → "BD1-2": the same card however a site writes it. */
function dgmNorm(n: string) {
  const m = String(n).toUpperCase().match(/^([A-Z]+)(\d*)-(\d+)(.*)$/);
  return m ? m[1] + (m[2] ? String(parseInt(m[2], 10)) : "") + "-" + String(parseInt(m[3], 10)) + m[4] : String(n).toUpperCase();
}

/**
 * Where should digital-code cards live? A card whose code family has no printed product
 * (SD1-…, BD1-…, ED1-…) goes in the set of the product it was printed in:
 *   1. a set it's already shown in (first printed release wins, forever),
 *   2. else the set its base print was found in this run,
 *   3. else where this print was found.
 * Cards in printed families (BT, LM-027 alt arts, P-035 …) are never moved — they stay with their original set.
 * staged: [{ card_id, card_number, set_code }] → [{ card_id, set_code }] changes
 */
export function placeDigitalCards(staged: any[], shownSets: Record<string, string>, printed: Set<string>) {
  const isDigital = (num: string) => !printed.has(dgmFamily(dgmSetCode(num)));
  const baseSet: Record<string, string> = {};
  for (const r of staged) if (r.card_id === r.card_number && isDigital(r.card_number) && printed.has(dgmFamily(r.set_code))) baseSet[r.card_number] = r.set_code;
  const out: { card_id: string; set_code: string }[] = [];
  for (const r of staged) {
    if (!isDigital(r.card_number)) continue;
    const target = shownSets[r.card_number] || baseSet[r.card_number];
    if (target && target !== r.set_code) out.push({ card_id: r.card_id, set_code: target });
  }
  return out;
}

/**
 * Release dates from Bandai's product page: "… [BT-28] … Pre-Release date March 5, 2027 · Release date March 12, 2027"
 * → { BT28: "2027-03-12" }. The pre-release date is ignored. Codes written side by side ("[ST-25][ST-26]") share a date.
 */
export function parseReleaseDates(html: string): Record<string, string> {
  const text = decode(html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " "));
  const codes = [...text.matchAll(/\[([A-Z]{1,3})-?(\d{1,3})\s*[\]］]/g)];
  const out: Record<string, string> = {};
  for (let i = 0; i < codes.length; i++) {
    const m = codes[i];
    if (m[1] === "LM") continue;
    const code = m[1] + String(parseInt(m[2], 10));
    // this product's text runs until the next product's code (a code right beside it is the same product)
    let end = text.length;
    for (let j = i + 1; j < codes.length; j++) if (codes[j].index! - codes[j - 1].index! > 40) { end = codes[j].index!; break; }
    const seg = text.slice(m.index!, Math.min(end, m.index! + 800));
    const d = seg.match(/(?<!pre[- ]?)release date\s*:?\s*([A-Za-z]{3,9}\.?\s+\d{1,2},?\s+\d{4})/i);
    const date = d ? toDate(d[1]) : null;
    if (date && !out[code]) out[code] = date;
  }
  return out;
}

const DGM_TYPES: Record<string, string> = {
  digimon: "Digimon", tamer: "Tamer", option: "Option", "digi-egg": "Digi-Egg", token: "Token",
  "デジモン": "Digimon", "テイマー": "Tamer", "オプション": "Option", "デジタマ": "Digi-Egg",
};
/** One spelling per type: "Digi-egg" / "Digi-Eg" / "digiegg" → "Digi-Egg", "デジモン" → "Digimon". */
export function dgmType(t: string) {
  const k = String(t ?? "").trim().toLowerCase();
  if (!k) return "";
  if (/^digi-?eg+$/.test(k)) return "Digi-Egg";
  return DGM_TYPES[k] ?? String(t).trim();
}
/**
 * One type per card. Each print the official site (Bandai) lists casts a vote for its own type;
 * blanks don't vote. A clear majority wins → official. Equal votes → a tie, settled elsewhere.
 * prints: [{ card_number, card_type, source }]  (Tokens are left alone)
 */
export function decideTypes(prints: { card_number: string; card_type: string; source: string }[]) {
  const votes: Record<string, Record<string, number>> = {};
  for (const p of prints) {
    if (p.source !== "Bandai" || isToken(p.card_number)) continue;
    const t = dgmType(p.card_type);
    if (!t) continue;
    (votes[p.card_number] ??= {})[t] = (votes[p.card_number]?.[t] ?? 0) + 1;
  }
  const winners: Record<string, string> = {}, ties: Record<string, string[]> = {};
  for (const [n, v] of Object.entries(votes)) {
    const top = Math.max(...Object.values(v));
    const best = Object.keys(v).filter((t) => v[t] === top);
    if (best.length === 1) winners[n] = best[0]; else ties[n] = best.sort();
  }
  return { winners, ties };
}

function dgmNameFromCategory(name: string) {
  let s = name.replace(/\[[^\]］]*[\]］]/g, "").trim();
  const stripped = s.replace(/^(Extra Booster|Theme Booster|Advanced Booster|Advanced Deck|Starter Deck|Booster)\s+/i, "").trim();
  if (stripped) s = stripped;
  return s.split(" ").map((w) => /^[IVX]+$/.test(w) ? w : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(" ");
}

function parseCategories(html: string) {
  const seen = new Set<string>(), cats: { id: string; name: string }[] = [];
  for (const m of html.matchAll(/<option value="(\d{5,7})"[^>]*>([^<]*)</g)) {
    if (seen.has(m[1])) continue;
    seen.add(m[1]);
    cats.push({ id: m[1], name: decode(m[2]) });
  }
  return cats.sort((a, b) => Number(a.id) - Number(b.id));   // oldest first: first seen = original release
}

function parsePage(html: string, catName: string, printed: Set<string> = new Set(["BT", "EX", "ST", "AD", "RB", "PB", ...DGM_ALWAYS_PRINTED])): Row[] {
  const out: Row[] = [];
  const productSet = dgmProductSet(catName);
  const parts = html.split('<div class="popupCol" id="');
  for (let i = 1; i < parts.length; i++) {
    const p = parts[i];
    const id = p.substring(0, p.indexOf('"')).trim();
    const infoAt = p.indexOf("cardInfoCol");
    const head = infoAt > 0 ? p.substring(0, infoAt) : p.substring(0, 3000);
    const notesAt = p.indexOf(">Notes<");
    const body = notesAt > 0 ? p.substring(0, notesAt) : p.substring(0, 6000);
    const pick = (re: RegExp, src = head) => decode(src.match(re)?.[1] ?? "");
    const number = pick(/<li class="cardNo">([\s\S]*?)<\/li>/);
    if (!id || !number) continue;
    if (!isToken(number) && !/^[A-Z]+\d*-\d+$/i.test(number)) continue;   // odd numbers skipped
    const alt = id.match(/_P(\d+)$/);
    const colors = [...body.matchAll(/<span class="cardColor_[a-z]*">([^<]+)<\/span>/g)].map((m) => decode(m[1])).filter(Boolean);
    let type = dgmType(pick(/<li class="cardType">([\s\S]*?)<\/li>/));
    if (isToken(number) && !type) type = "Token";
    // Printed families keep their own set (LM-027 alt arts stay in LM). Digital codes (SD/BD/ED…)
    // printed in a product go in that product's set (SD01-02 in ST-25 → ST25).
    const home = dgmSetCode(number);
    const setCode = home && !printed.has(dgmFamily(home)) && productSet ? productSet : home;
    out.push(row({
      card_id: id, card_number: number, set_code: setCode,
      variant: alt ? "Alt Art " + parseInt(alt[1], 10) : "Base",
      name: pick(/<div class="cardTitle">([\s\S]*?)<\/div>/),
      rarity: pick(/<li class="cardRarity">([\s\S]*?)<\/li>/).toUpperCase(),
      card_type: type, color: colors.join("/"),
      image_url: DGM.IMG + id + ".png",
      product: pick(/>Notes<\/dt>\s*<dd class="cardInfoData">([^<]*)</, p) || catName,
      source: "Bandai",
    }));
  }
  return out;
}

async function sha256(text: string) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function digimonStart(run: number, mode: string, token: string) {
  const home = await fetchRetry(DGM.LIST);
  if (home.status !== 200) throw new Error(`Bandai card list → HTTP ${home.status}. Nothing was changed.`);
  const cats = parseCategories(await home.text());
  if (cats.length < 50) throw new Error(`Only ${cats.length} Bandai products found — the site may have changed. Nothing was changed.`);

  let queue = cats;
  if (mode === "weekly") {
    // Recent products + all promo/limited categories + anything never seen before.
    const known = new Set((await sql`select page_key from source_pages where game = 'digimon'`).map((r) => r.page_key));
    const byGroup = (prefix: string, n: number) => cats.filter((c) => c.id.startsWith(prefix)).slice(-n);
    const pick = new Set([...byGroup("5220", 3), ...byGroup("5221", 2), ...byGroup("5222", 99), ...byGroup("5229", 99),
                          ...cats.filter((c) => !known.has(c.id))].map((c) => c.id));
    queue = cats.filter((c) => pick.has(c.id));
  }
  // Set name suggestions from Bandai's product names (only used for brand-new sets)
  const hints = new Map<string, SetHint>();
  for (const c of cats) {
    const code = dgmCodeFromCategory(c.name);
    if (code && !hints.has(code)) hints.set(code, { code, name: dgmNameFromCategory(c.name), set_group: DGM.GROUPS[code.replace(/\d+$/, "")] ?? "Other", sort_order: dgmOrder(code) });
  }
  hints.set("TOKEN", { code: "TOKEN", name: "Tokens", set_group: "Token", sort_order: dgmOrder("TOKEN") });
  // Release dates from Bandai's product page: sets that aren't out yet stay "upcoming"
  try {
    const page = await fetchRetry(DGM.PRODUCTS);
    const dates = page.status === 200 ? parseReleaseDates(await page.text()) : {};
    if (!Object.keys(dates).length) throw new Error("no dates found (HTTP " + page.status + ")");
    for (const [code, date] of Object.entries(dates)) {
      const h = hints.get(code);
      if (h) h.release_date = date;
      else hints.set(code, { code, name: code, set_group: DGM.GROUPS[code.replace(/\d+$/, "")] ?? "Other", sort_order: dgmOrder(code), release_date: date });
    }
  } catch (e) {
    await review(run, "digimon", [["Couldn't read release dates — sets keep the dates they had", DGM.PRODUCTS, String((e as Error)?.message ?? e)]]);
  }
  await stageSets(run, "digimon", [...hints.values()]);
  const printed = dgmPrintedFamilies(cats);
  await sql`update sync_runs set stats = ${sql.json({ queue, total_pages: queue.length, printed })} where id = ${run}`;
  console.log(`Digimon: ${queue.length} of ${cats.length} product pages to check (${mode})`);
  return digimonBatch(run, token);
}

async function digimonBatch(run: number, token: string) {
  const [r] = await sql`select mode, status, stats from sync_runs where id = ${run}`;
  if (!r || r.status !== "running") throw new Error(`Run ${run} is not running.`);
  const queue: { id: string; name: string }[] = r.stats.queue ?? [];
  const printed = new Set<string>(r.stats.printed ?? ["BT", "EX", "ST", "AD", "RB", "PB", ...DGM_ALWAYS_PRINTED]);
  const batch = queue.slice(0, DGM.BATCH), rest = queue.slice(DGM.BATCH);

  const pages = await Promise.all(batch.map(async (c) => {
    const res = await fetchRetry(DGM.LIST + "?search=true&category=" + c.id);
    if (res.status !== 200) throw new Error(`Bandai page '${c.name}' → HTTP ${res.status}. Nothing was changed.`);
    return { c, html: await res.text() };
  }));

  for (const { c, html } of pages) {
    const fp = await sha256(html);
    const [prev] = await sql`select fingerprint from source_pages where game = 'digimon' and page_key = ${c.id}`;
    const unchanged = prev?.fingerprint === fp;
    if (!(unchanged && r.mode === "weekly")) {                 // full runs always read every page
      const rows = parsePage(html, c.name, printed);
      if (!rows.length) await review(run, "digimon", [["Product page had no cards", c.name, "category " + c.id]]);
      await stage(run, "digimon", rows);
    }
    await sql`
      insert into source_pages (game, page_key, page_name, fingerprint, last_checked, last_changed)
      values ('digimon', ${c.id}, ${c.name}, ${fp}, now(), now())
      on conflict (game, page_key) do update
        set page_name = excluded.page_name, fingerprint = excluded.fingerprint, last_checked = now(),
            last_changed = case when source_pages.fingerprint = excluded.fingerprint
                                then source_pages.last_changed else now() end`;
  }

  await sql`update sync_runs set stats = stats || ${sql.json({ queue: rest })} where id = ${run}`;
  if (rest.length) {
    console.log(`Digimon #${run}: batch done, ${rest.length} pages left → next batch`);
    // A fresh call gets its own time and CPU budget.
    await fetch(SELF_URL, { method: "POST", headers: { "Content-Type": "application/json", "x-sync-token": token },
                            body: JSON.stringify({ run_id: run }) });
    return;
  }
  return digimonFinish(run, r.mode, printed);
}

async function digimonFinish(run: number, mode: string, printed: Set<string>) {
  const issues: [string, string, string][] = [];
  const list: any[] = await fetchJson(`${DGM.DCIO}/getAllCards?series=${encodeURIComponent("Digimon Card Game")}&sort=card_number&sortdirection=asc`);
  if (!Array.isArray(list)) throw new Error("digimoncard.io list unavailable — stopping so the safety check isn't skipped.");
  const dcio = list.map((c) => String(c.cardnumber ?? "").trim()).filter(Boolean);

  if (mode === "full") {
    const [{ n }] = await sql`select count(*)::int as n from staging where run_id = ${run} and source = 'Bandai' and card_id !~ '_'`;
    if (n < dcio.length * 0.9) throw new Error(`Safety stop: Bandai gave ${n} base cards vs ${dcio.length} on digimoncard.io. Nothing was changed.`);
  }

  // Cards Bandai doesn't list (previews, older Limited cards): fill from digimoncard.io.
  const known = new Set((await sql`
      select card_id from staging where run_id = ${run}
      union select card_id from cards where game = 'digimon' and ${mode === "weekly"}`).map((r) => r.card_id));
  // compare loosely, so "BD1-005" (one site) and "BD01-05" (another) count as the same card
  const knownNorm = new Set([...known].map(dgmNorm));
  const missing = dcio.filter((n) => !knownNorm.has(dgmNorm(n)));
  let digitalOnly = 0, notYetListed = 0;
  // cards already on the dashboard stay as they are; brand-new ones wait until the official list has them
  const shown = new Set((missing.length ? await sql`
      select card_id from cards where game = 'digimon' and not upcoming and card_id = any(${missing})` : []).map((r) => r.card_id));
  const names = Object.fromEntries(list.map((c) => [String(c.cardnumber).trim(), String(c.name ?? "").trim()]));
  const rows: Row[] = [];
  for (let i = 0; i < missing.length; i += 50) {
    const chunk = missing.slice(i, i + 50);
    let details: any[] = [];
    try {
      details = await fetchJson(`${DGM.DCIO}/search?series=${encodeURIComponent("Digimon Card Game")}&card=${encodeURIComponent(chunk.join(","))}&limit=1000`);
    } catch (_) { /* fall back to names only */ }
    const byId = Object.fromEntries((Array.isArray(details) ? details : []).map((d) => [String(d.id).trim(), d]));
    for (const n of chunk) {
      const d = byId[n] ?? {};
      const sets = Array.isArray(d.set_name) ? d.set_name : [d.set_name].filter(Boolean);
      // A code family with no printed product of its own (SD, BD, ED…) that Bandai's printed list
      // doesn't have = digital-only: kept, but hidden. It turns visible by itself once Bandai prints it.
      const digital = !printed.has(dgmFamily(dgmSetCode(n)));
      rows.push(row({
        card_id: n, card_number: n, set_code: dgmSetCode(n), name: decode(d.name ?? names[n] ?? ""),
        rarity: String(d.rarity ?? "").toUpperCase().trim(), card_type: dgmType(String(d.type ?? "")),
        color: [d.color, d.color2].filter(Boolean).join("/"), image_url: DGM.IMG + n + ".png",
        product: digital ? "Digital only" + (sets[0] ? " · " + sets[0] : "") : (sets[0] ?? ""),
        source: "digimoncard.io", hidden: digital, upcoming: !digital && !shown.has(n),
      }));
      if (digital) digitalOnly++;
      else if (!shown.has(n)) notYetListed++;
    }
    await new Promise((r) => setTimeout(r, 1500));          // digimoncard.io allows 15 requests per 10 s
  }
  await stage(run, "digimon", rows);
  if (notYetListed) issues.push(["Not on Bandai's list yet — kept as upcoming, they appear once Bandai lists them or their set comes out",
                                 "digimoncard.io", notYetListed + " cards"]);
  if (digitalOnly) issues.push(["Digital-only cards kept hidden — they appear by themselves once printed", "SD / BD / ED …", digitalOnly + " cards"]);

  // Digital codes printed in a product: every print follows its card's release set (first release wins).
  const staged = await sql`select card_id, card_number, set_code from staging where run_id = ${run}`;
  const digitalNumbers = [...new Set(staged.filter((r) => !printed.has(dgmFamily(dgmSetCode(r.card_number)))).map((r) => r.card_number))];
  const shownSets: Record<string, string> = {};
  if (digitalNumbers.length) for (const c of await sql`
      select card_id, set_code from cards where game = 'digimon' and not hidden and card_id = any(${digitalNumbers})`) shownSets[c.card_id] = c.set_code;
  const moves = placeDigitalCards(staged, shownSets, printed);
  for (const m of moves) await sql`update staging set set_code = ${m.set_code} where run_id = ${run} and card_id = ${m.card_id}`;

  // Alt arts with no rarity take their base card's rarity.
  await sql`
    update staging a set rarity = coalesce(
             (select b.rarity from staging b where b.run_id = ${run} and b.card_id = regexp_replace(a.card_id, '_P\\d+$', '') and b.rarity <> ''),
             (select c.rarity from cards c where c.game = 'digimon' and c.card_id = regexp_replace(a.card_id, '_P\\d+$', '')), '')
     where a.run_id = ${run} and a.rarity = '' and a.card_id ~ '_P\\d+$'`;

  // One type per card: the official prints' majority, applied to every print, automatically.
  // A tie is settled by digimoncard.io, but then it's not official → it waits in Pending.
  const prints = await sql`
      select card_id, card_number, card_type, source, true as staged from staging where run_id = ${run}
      union all
      select c.card_id, c.card_number, c.card_type, c.source, false from cards c
       where c.game = 'digimon' and c.card_number in (select card_number from staging where run_id = ${run})
         and not exists (select 1 from staging s where s.run_id = ${run} and s.card_id = c.card_id)`;
  const { winners, ties } = decideTypes(prints as any);
  const settled: { n: string; t: string; auto: boolean }[] = Object.entries(winners).map(([n, t]) => ({ n, t, auto: true }));
  const tied = Object.keys(ties);
  for (let i = 0; i < tied.length; i += 50) {
    const chunk = tied.slice(i, i + 50);
    let details: any[] = [];
    try {
      details = await fetchJson(`${DGM.DCIO}/search?series=${encodeURIComponent("Digimon Card Game")}&card=${encodeURIComponent(chunk.join(","))}&limit=1000`);
    } catch (_) { /* unresolved below */ }
    const byId = Object.fromEntries((Array.isArray(details) ? details : []).map((d) => [String(d.id).trim(), dgmType(String(d.type ?? ""))]));
    for (const n of chunk) {
      const t = byId[n];
      if (t && ties[n].includes(t)) settled.push({ n, t, auto: false });
      else issues.push(["Card type unclear — its prints disagree", n, ties[n].join(" / ") + (t ? " (digimoncard.io says " + t + ")" : "")]);
    }
    if (i + 50 < tied.length) await new Promise((r) => setTimeout(r, 1500));
  }
  if (settled.length) {
    const payload = sql.json(settled);
    await sql`
      update staging s set card_type = d.t, auto_fields = case when d.auto then array['Card Type'] else '{}'::text[] end
        from json_to_recordset(${payload}::json) as d(n text, t text, auto boolean)
       where s.run_id = ${run} and s.card_number = d.n and (s.card_type is distinct from d.t or d.auto)`;
    // weekly syncs skip unchanged pages: bring along this card's other prints that need the fix
    if (mode === "weekly") await sql`
      insert into staging (run_id, game, card_id, card_number, variant, set_code, name, rarity, card_type,
                           color, image_url, product, source, hidden, upcoming, auto_fields)
      select ${run}, 'digimon', c.card_id, c.card_number, c.variant, c.set_code, c.name, c.rarity, d.t,
             c.color, c.image_url, c.product, c.source, c.hidden, c.upcoming,
             case when d.auto then array['Card Type'] else '{}'::text[] end
        from cards c join json_to_recordset(${payload}::json) as d(n text, t text, auto boolean) on c.card_number = d.n
       where c.game = 'digimon' and c.card_type is distinct from d.t
         and not exists (select 1 from staging s where s.run_id = ${run} and s.card_id = c.card_id)`;
  }

  await review(run, "digimon", issues);
  await finish(run);
}
