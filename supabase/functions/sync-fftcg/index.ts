// ============================================================
//  Edge Function: sync-fftcg — Final Fantasy TCG
//  Source: Square Enix's official card browser (one download of every card).
//  The parts every game shares are in ../_shared/sync.ts
//
//  How cards are placed (one card per printed card, its versions with it):
//   • An entry can carry several codes: "11-062R/PR-055" (promo of 11-062R),
//     "20-010C/15-007C" (Dawn of Heroes reprint of Crystal Dominion 007).
//     All codes that ever appear together are ONE card. Its oldest code is the
//     card; every other code is a version of it ("Promo", "Reprint · <set>").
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

/** Every entry → prints (rows) + set hints + notes for Review. Pure: no network, no database. */
export function fftcgPrints(entries: any[]) {
  const notes: [string, string, string][] = [];
  const nameToCode = setCodes(entries);
  const codeToName: Record<string, string> = {};
  for (const [n, c] of Object.entries(nameToCode)) codeToName[c] ??= n;
  codeToName["PR"] ??= "Promo";
  codeToName["B"] = "Boss Decks";                  // Boss Deck Chaos and Boss Deck FFVII share the B- codes
  const setCodeOf = (name: string) => nameToCode[name] ?? initials(name);

  // 1. group codes that appear together (union–find), and remember each code's entries
  const parent: Record<string, string> = {};
  const find = (x: string): string => (parent[x] === x ? x : (parent[x] = find(parent[x])));
  const union = (a: string, b: string) => { parent[find(a)] = find(b); };
  const info: Record<string, { p: ReturnType<typeof parseCode>; entries: any[] }> = {};
  for (const e of entries) {
    const codes = String(e.code ?? "").split("/").map(parseCode).filter(Boolean) as any[];
    if (!codes.length) { notes.push(["Card code not understood — skipped", String(e.code), String(e.name_en ?? "")]); continue; }
    for (const c of codes) { parent[c.code] ??= c.code; (info[c.code] ??= { p: c, entries: [] }).entries.push(e); }
    for (let i = 1; i < codes.length; i++) union(codes[0].code, codes[i].code);
  }
  const groups: Record<string, string[]> = {};
  for (const code of Object.keys(info)) (groups[find(code)] ??= []).push(code);

  // 2. each group: the oldest code is the card, the others are its versions
  const rows: Row[] = [];
  const usedSets = new Set<string>();
  for (const codes of Object.values(groups)) {
    codes.sort((a, b) => age(info[a].p!) - age(info[b].p!) || a.localeCompare(b));
    const base = info[codes[0]].p!;
    const all = codes.flatMap((c) => info[c].entries);
    const e0 = info[base.code].entries[0];
    const name = String(e0.name_en ?? "").trim();
    const type = String(e0.type_en ?? "").trim();
    const color = (Array.isArray(e0.element) ? e0.element : []).map((x: string) => ELEMENTS[x] ?? x).join(" / ");
    const imageFor = (code: string) => {
      const imgs: string[] = all.flatMap((x: any) => x.images?.full ?? []);
      return imgs.find((u) => u.includes("/" + code + "_") || u.includes("/" + code + ".")) ?? (code === base.code ? imgs[0] ?? "" : "");
    };
    const setCode = base.prefix;
    usedSets.add(setCode);
    const print = (card_id: string, variant: string, p: NonNullable<ReturnType<typeof parseCode>>, product: string, image: string) =>
      rows.push(row({ card_id, card_number: base.code, variant, set_code: setCode, name,
                      rarity: p.rarity || String(e0.rarity ?? "").toUpperCase(), card_type: type, color,
                      image_url: image, product, source: "Square Enix" }));
    print(base.code, "Base", base, codeToName[base.prefix] ?? base.prefix, imageFor(base.code));
    for (const c of codes.slice(1)) {
      const p = info[c].p!;
      const kind = p.prefix.startsWith("PR") ? "Promo" : "Reprint · " + (codeToName[p.prefix] ?? p.prefix);
      print(c, kind, p, codeToName[p.prefix] ?? p.prefix, imageFor(c) || imageFor(base.code));
    }
    // 3. reprints under the same code: sets the card is in whose own code isn't among its codes
    const prefixes = new Set(codes.map((c) => info[c].p!.prefix));
    const setNames = new Set<string>(all.flatMap((x: any) => (Array.isArray(x.set) ? x.set : [])));
    for (const sn of setNames) {
      const sc = setCodeOf(sn);
      if (prefixes.has(sc)) continue;
      print(base.code + "_" + sc, "Reprint · " + sn, base, sn, imageFor(base.code));
    }
  }

  // set list: numbered sets in order, then the others
  const hints: SetHint[] = [...usedSets].map((code) => {
    const n = /^\d+$/.test(code) ? Number(code) : null;
    const name = codeToName[code] ?? code;
    return { code, name,
             set_group: code === "PR" ? "Promo" : code === "B" ? "Boss Deck" : n !== null ? (n <= 14 ? "Opus" : "Booster") : "Other",
             sort_order: n !== null ? n * 10 : code === "PR" ? 99000 : 90000 };
  });
  return { rows, hints, notes };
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
