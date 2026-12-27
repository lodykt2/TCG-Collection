// ============================================================
//  Edge Function: sync-palworld — Palworld TCG
//  The parts every game shares (database, downloads, staging, the
//  web handler) are in ../_shared/sync.ts
// ============================================================

import { sql, PROJECT_URL, UA, serveSync, fetchRetry, fetchJson, stage, stageSets, toDate, review, finish, row } from "../_shared/sync.ts";
import type { Row, SetHint } from "../_shared/sync.ts";

serveSync("palworld", (run) => palworld(run));


// ════════════════════════════════════════════════════════════
//  PALWORLD — palworldtcg.gg public API
// ════════════════════════════════════════════════════════════
const PWD = {
  API: "https://palworldtcg.gg/api/v1",
  SITE: "https://palworldtcg.gg",
  EN: ["BP", "TD"],                       // add "SS" / "SOUL" if those print with an E
  PARALLEL: /-(SR|OSR|SP|SSP|SSS|TSR|TSP|SEC)$/,
  GROUPS: { BP: "Booster", TD: "Trial Deck", SS: "Sleeve & Card Set", PR: "Promo", SOUL: "Soul (hidden)", DEMO: "Demo (hidden)" } as Record<string, string>,
};
const pwdEnglish = (s: string) => { const m = s.match(/^([A-Z]+)/); return m && PWD.EN.includes(m[1]) ? "E" + s : s; };
const pwdSetCode = (n: string) => n.match(/^([A-Z]+\d*)-/)?.[1] ?? "OTHER";

async function palworld(run: number) {
  const issues: [string, string, string][] = [];
  const hints: SetHint[] = [
    { code: "EPR", name: "Promo", set_group: "Promo", sort_order: 9000 },
    { code: "SOUL", name: "Souls", set_group: "Soul (hidden)", sort_order: 9100 },
  ];
  try {
    const sets: any[] = (await fetchJson(PWD.API + "/sets?per_page=100")).data ?? [];
    sets.forEach((s, i) => {
      const raw = String(s.code ?? s.set_code ?? "").trim();
      if (!raw || raw === "PROMO") return;
      const code = pwdEnglish(raw);
      hints.push({ code, name: String(s.name ?? "").trim(), set_group: PWD.GROUPS[code.replace(/^E/, "").replace(/\d+$/, "")] ?? "Other", sort_order: (i + 1) * 10,
                   release_date: toDate(s.release_date ?? s.released_at ?? s.releaseDate ?? s.release) });
    });
  } catch (e) { issues.push(["Couldn't read the set list", "palworldtcg.gg", String(e)]); }

  const raw: any[] = [];
  for (let page = 1; page <= 30; page++) {
    const json = await fetchJson(`${PWD.API}/cards?include_parallels=true&per_page=100&page=${page}`);
    raw.push(...(json.data ?? []));
    const last = json.meta?.last_page;
    if (last ? page >= last : (json.data ?? []).length < 100) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  if (raw.length < 100) throw new Error(`palworldtcg.gg returned ${raw.length} cards — looks broken. Nothing was changed.`);

  const usable = raw.filter((c) => /^[A-Z]+\d*-\d+/.test(String(c.card_number ?? "")) && String(c.status ?? "revealed") === "revealed");
  const baseByName: Record<string, string[]> = {};
  for (const c of usable) {
    const num = String(c.card_number);
    if (c.set_code === "PROMO" || PWD.PARALLEL.test(num) || c.card_type === "Soul") continue;
    (baseByName[c.name] ??= []).push(pwdEnglish(num));
  }

  const rows: Row[] = [];
  const seen = new Set<string>();
  for (const c of usable) {
    const rawNum = String(c.card_number).trim();
    const id = pwdEnglish(rawNum);
    if (seen.has(id)) continue;                         // e.g. SOUL-001 in both trial decks
    seen.add(id);
    const par = rawNum.match(PWD.PARALLEL);
    const isPromo = c.set_code === "PROMO" && c.card_type !== "Soul";
    let number = par ? pwdEnglish(rawNum.replace(PWD.PARALLEL, "")) : id;
    let variant = par ? "Parallel " + par[1] : "Base";
    if (isPromo) {
      const matches = baseByName[c.name] ?? [];
      if (matches.length === 1) { number = matches[0]; variant = /S$/.test(id) ? "Promo S" : "Promo"; }
      else {
        number = id.replace(/S$/, "");
        variant = /S$/.test(id) ? "Parallel S" : "Base";
        if (matches.length > 1) issues.push(["Promo matches several cards — kept as its own card", id, `${c.name} → ${matches.join(", ")}`]);
      }
    }
    const setCode = pwdSetCode(number);
    const img = String(c.image_url ?? "");
    rows.push(row({
      card_id: id, card_number: number, variant, set_code: setCode,
      name: String(c.name ?? "").trim(), rarity: String(c.rarity ?? "").trim().toUpperCase(),
      card_type: String(c.card_type ?? "").trim(), color: String(c.color ?? "").trim(),
      product: isPromo ? "Promo" : "", image_url: img.startsWith("/") ? PWD.SITE + img : img,
      hidden: c.card_type === "Soul" || ["DEMO", "SOUL"].includes(setCode), source: "palworldtcg.gg",
    }));
  }
  await stageSets(run, "palworld", hints);
  await stage(run, "palworld", rows);
  await review(run, "palworld", issues);
  await finish(run);
}
