// ============================================================
//  Edge Function: sync-fftcg — Final Fantasy TCG
//  Source: Square Enix's official card browser (one download of every card).
//  The parts every game shares are in ../_shared/sync.ts
//
//  How cards are placed:
//   • Each entry is one printed card. "13-071R/2-101H" is Exdeath reprinted in
//     Opus XIII carrying both codes: it is Opus XIII's own card 13-071R, AND a
//     version of the Opus II card 2-101H ("2-101H_13-071R", "Reprint · Opus XIII").
//     The two rows are tracked separately (one copy for each place).
//   • "11-062R/PR-055" is a promo of 11-062R: a "Promo" version of it only.
//   • A card reprinted under the SAME code in another set (set list
//     ["Opus IV", "Hidden Hope"]) gets a version "<code>_<set>" for that set.
//   • Promo-only cards stay their own card in the Promo set.
//   • Premium (foil) versions aren't in the official data, so they aren't tracked.
// ============================================================

import { UA, serveSync, stage, stageSets, review, finish, row } from "../_shared/sync.ts";
import type { Row, SetHint } from "../_shared/sync.ts";

const SITE = "https://fftcg.square-enix-games.com";
const DATA = SITE + "/na/get-cards";
const QUERY = { language: "en", text: "", type: [], element: [], cost: [], rarity: [], power: [], category_1: [],
                set: [], multicard: "", ex_burst: "", code: "", special: "", exactmatch: 0 };

serveSync("fftcg", (run) => fftcg(run));

const ELEMENTS: Record<string, string> = { "火": "Fire", "氷": "Ice", "風": "Wind", "土": "Earth", "雷": "Lightning", "水": "Water", "光": "Light", "闇": "Dark" };

/** "15-007C" → { code, prefix "15", rarity "C" };  "PR-055" → prefix "PR", rarity "PR";  "B-001" → "B" */
export function parseCode(raw: string) {
  const code = String(raw ?? "").trim().toUpperCase();
  const m = code.match(/^([A-Z]*\d*)-(\d+)([A-Z]*)$/);
  if (!m) return null;
  const prefix = m[1];
  const rarity = m[3] || (/^PR/.test(prefix) ? "PR" : prefix === "B" ? "B" : "");
  return { code, prefix, rarity, numeric: /^\d+$/.test(prefix) ? Number(prefix) : null };
}
/** Older first: numbered sets by number, then other prefixes; promos ("PR") always last. */
const age = (c: { prefix: string; numeric: number | null }) =>
  c.numeric !== null ? c.numeric : c.prefix.startsWith("PR") ? 1e9 : 1e6;
const initials = (name: string) => name.replace(/[^A-Za-z0-9 ]/g, "").split(/\s+/).filter(Boolean).map((w) => w[0]).join("").toUpperCase();

/** Set name → set code, learned from the cards: the code prefix most cards of that set carry. */
export function setCodes(entries: any[]) {
  const votes: Record<string, Record<string, number>> = {};
  for (const e of entries) {
    const sets: string[] = Array.isArray(e.set) ? e.set : [];
    const codes = String(e.code ?? "").split("/").map(parseCode).filter(Boolean) as any[];
    if (sets.length !== 1 || codes.length !== 1) continue;            // only unambiguous entries vote
    (votes[sets[0]] ??= {})[codes[0].prefix] = (votes[sets[0]][codes[0].prefix] ?? 0) + 1;
  }
  const byName: Record<string, string> = {};
  for (const [name, v] of Object.entries(votes)) byName[name] = Object.entries(v).sort((a, b) => b[1] - a[1])[0][0];
  return byName;
}

/**
 * Every entry → prints (rows) + set hints + notes for Review. Pure: no network, no database.
 * Each entry of the card browser is one printed card. Its newest numbered code is the set it was
 * released in, so it is that set's own card. Every OLDER code printed on it makes it also a version
 * of that older card ("2-101H_13-071R", "Reprint · Opus XIII"), shown in the older set.
 * The two rows are tracked separately: one copy counts for the old set, one for the new.
 */
export function fftcgPrints(entries: any[]) {
  const notes: [string, string, string][] = [];
  const nameToCode = setCodes(entries);
  const codeToName: Record<string, string> = {};
  for (const [n, c] of Object.entries(nameToCode)) codeToName[c] ??= n;
  codeToName["PR"] ??= "Promo";
  codeToName["B"] = "Boss Decks";                  // Boss Deck Chaos and Boss Deck FFVII share the B- codes
  const setCodeOf = (name: string) => nameToCode[name] ?? initials(name);
  const setName = (code: string) => codeToName[code] ?? code;

  const rows = new Map<string, Row>();
  const add = (r: Row) => { if (!rows.has(r.card_id)) rows.set(r.card_id, r); };
  const meta: Record<string, any> = {};           // a code's own entry, or failing that any entry carrying it
  const print = (e: any, card_id: string, number: string, setCode: string, variant: string, rarity: string, product: string, image: string) => {
    add(row({ card_id, card_number: number, variant, set_code: setCode,
              name: String(e.name_en ?? "").trim(), rarity: rarity || String(e.rarity ?? "").toUpperCase(),
              card_type: String(e.type_en ?? "").trim(),
              color: (Array.isArray(e.element) ? e.element : []).map((x: string) => ELEMENTS[x] ?? x).join(" / "),
              image_url: image, product, source: "Square Enix" }));
  };
  const imageOf = (e: any, code: string) => {
    const imgs: string[] = e?.images?.full ?? [];
    return imgs.find((u) => u.includes("/" + code + "_") || u.includes("/" + code + ".")) ?? imgs[0] ?? "";
  };

  for (const e of entries) {
    const codes = (String(e.code ?? "").split("/").map(parseCode).filter(Boolean) as NonNullable<ReturnType<typeof parseCode>>[])
      .sort((x, y) => age(x) - age(y));
    if (!codes.length) { notes.push(["Card code not understood — skipped", String(e.code), String(e.name_en ?? "")]); continue; }
    const promo = codes.find((c) => c.prefix.startsWith("PR"));
    const numbered = codes.filter((c) => !c.prefix.startsWith("PR"));
    for (const c of codes) if (codes.length === 1 || !meta[c.code]) meta[c.code] = e;

    if (promo && numbered.length) {                 // a card and its promo in one entry ("11-062R/PR-055")
      const home = numbered[0];
      print(e, home.code, home.code, home.prefix, "Base", home.rarity, setName(home.prefix), imageOf(e, home.code));
      print(e, promo.code, home.code, home.prefix, "Promo", "PR", setName("PR"), imageOf(e, promo.code));
      continue;
    }
    if (!numbered.length) {                         // a promo-only card: its own card in the Promo set
      print(e, promo!.code, promo!.code, promo!.prefix, "Base", "PR", setName(promo!.prefix), imageOf(e, promo!.code));
      continue;
    }
    const own = numbered[numbered.length - 1];      // released in this set → this set's own card
    const image = imageOf(e, own.code);
    print(e, own.code, own.code, own.prefix, "Base", own.rarity, setName(own.prefix), image);
    for (const older of numbered.slice(0, -1)) {    // it also carries an older code → a version of that card too
      print(e, older.code + "_" + own.code, older.code, older.prefix, "Reprint · " + setName(own.prefix), own.rarity, setName(own.prefix), image);
    }
    // reprinted under the SAME code in another set ("Opus IV" + "Hidden Hope"): a version of this card
    const prefixes = new Set(numbered.map((c) => c.prefix));
    for (const sn of (Array.isArray(e.set) ? e.set : []) as string[]) {
      const sc = setCodeOf(sn);
      if (prefixes.has(sc)) continue;
      print(e, own.code + "_" + sc, own.code, own.prefix, "Reprint · " + sn, own.rarity, sn, image);
    }
  }
  // an older card known only from a reprint that carries its code: add its own print too
  for (const r of [...rows.values()]) {
    if (rows.has(r.card_number)) continue;
    const p = parseCode(r.card_number)!;
    const e = meta[r.card_number];
    print(e, r.card_number, r.card_number, p.prefix, "Base", p.rarity, setName(p.prefix), "");
    notes.push(["Original print not listed on its own — added from a reprint (no picture)", r.card_number, String(e?.name_en ?? "")]);
  }

  const used = new Set([...rows.values()].map((r) => r.set_code));
  const hints: SetHint[] = [...used].map((code) => {
    const n = /^\d+$/.test(code) ? Number(code) : null;
    return { code, name: setName(code),
             set_group: code === "PR" ? "Promo" : code === "B" ? "Boss Deck" : n !== null ? (n <= 14 ? "Opus" : "Booster") : "Other",
             sort_order: n !== null ? n * 10 : code === "PR" ? 99000 : 90000 };
  });
  return { rows: [...rows.values()], hints, notes };
}

async function fftcg(run: number) {
  const r = await fetch(DATA, {
    method: "POST",
    headers: { ...UA, "Content-Type": "application/json", Accept: "application/json", "X-Requested-With": "XMLHttpRequest",
               Referer: SITE + "/na/card-browser" },
    body: JSON.stringify(QUERY),
  });
  if (!r.ok) throw new Error(`Card browser answered HTTP ${r.status}`);
  const json = await r.json();
  const entries: any[] = json.cards ?? [];
  if (entries.length < 1000) throw new Error(`Only ${entries.length} cards came back (expected thousands) — nothing changed`);
  const { rows, hints, notes } = fftcgPrints(entries);
  console.log(`fftcg: ${entries.length} entries → ${rows.length} prints in ${hints.length} sets`);
  await stageSets(run, "fftcg", hints);
  await stage(run, "fftcg", rows);
  await review(run, "fftcg", notes.slice(0, 200));
  await finish(run);
}
