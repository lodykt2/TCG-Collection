// ============================================================
//  Edge Function: sync-gundam — Gundam Card Game
//  The parts every game shares (database, downloads, staging, the
//  web handler) are in ../_shared/sync.ts
// ============================================================

import { sql, PROJECT_URL, UA, serveSync, fetchRetry, fetchJson, stage, stageSets, toDate, review, finish, row } from "../_shared/sync.ts";
import type { Row, SetHint } from "../_shared/sync.ts";

serveSync("gundam", (run) => gundam(run));


// ════════════════════════════════════════════════════════════
//  GUNDAM — gcg-api, one download (Contains data from gcg-api, ODbL 1.0)
// ════════════════════════════════════════════════════════════
const GDM = {
  DATA: "https://raw.githubusercontent.com/yzRobo/gcg-api/main/data/cards.json",
  MANIFEST: "https://raw.githubusercontent.com/yzRobo/gcg-api/main/data/manifest.json",
  HIDDEN: ["RP", "EXBP", "EXRP", "EXB", "EXR"],
  ORDER: { GD: 0, EB: 1, ST: 2, RES: 3, TOKEN: 4, EXB: 5, EXR: 6, RP: 7, EXBP: 8, EXRP: 9 } as Record<string, number>,
  GROUPS: { GD: "Booster", EB: "Extra Booster", ST: "Starter Deck", RES: "Resources", TOKEN: "Tokens",
            EXB: "EX Base (hidden)", EXR: "EX Resource (hidden)", RP: "Promo (hidden)", EXBP: "Promo (hidden)",
            EXRP: "Promo (hidden)" } as Record<string, string>,
  NAMES: { RES: "Resources", TOKEN: "Tokens", EXB: "EX Base", EXR: "EX Resource", RP: "Promo Resources",
           EXBP: "Promo EX Base", EXRP: "Promo EX Resource" } as Record<string, string>,
};

function gdmCode(num: string): string {
  const n = num.toUpperCase();
  let m = n.match(/^([A-Z]+\d+)-/);
  if (m) return m[1];
  m = n.match(/^([A-Z]+)-/);
  if (!m) return "OTHER";
  return m[1] === "R" ? "RES" : m[1] === "T" ? "TOKEN" : m[1];
}
const gdmOrder = (code: string) =>
  (GDM.ORDER[code.replace(/\d+$/, "")] ?? 20) * 1000 + (parseInt(code.match(/(\d+)$/)?.[1] ?? "0", 10) || 0);

async function gundam(run: number) {
  const issues: [string, string, string][] = [];
  const data: any[] = await fetchJson(GDM.DATA);
  if (!Array.isArray(data) || data.length < 500) throw new Error(`gcg-api returned ${data?.length ?? 0} cards — looks broken. Nothing was changed.`);
  try {
    const m = await fetchJson(GDM.MANIFEST);
    const age = (Date.now() - new Date(m.built_at).getTime()) / 86400000;
    if (age > 14) issues.push(["Source data is old", "gcg-api", `built ${m.built_at} (${Math.round(age)} days ago)`]);
  } catch (e) { issues.push(["Couldn't read the source's build date", "gcg-api", String(e)]); }

  const baseSet: Record<string, string> = {};
  const setNames: Record<string, string> = {};
  for (const c of data) {
    if (!/_p\d+$/i.test(String(c.product_id))) baseSet[String(c.card_number).trim()] = String(c.set_code ?? "").trim();
    const sc = String(c.set_code ?? "").trim();
    if (/^(GD|EB|ST)\d+$/.test(sc) && c.set_name && !setNames[sc]) setNames[sc] = String(c.set_name).trim();
  }

  const rows: Row[] = [];
  const seen = new Set<string>();
  for (const c of data) {
    const id = String(c.product_id ?? "").trim(), num = String(c.card_number ?? "").trim();
    if (!id || !num || seen.has(id)) continue;
    seen.add(id);
    const alt = id.match(/_p(\d+)$/i);
    const where = String(c.where_to_get ?? "").trim();
    const code = gdmCode(num);
    let setCode = code;
    if (code === "TOKEN") {
      const s = baseSet[num] || String(c.set_code ?? "");
      setCode = /^(GD|EB|ST)\d+$/.test(s) ? s : "TOKEN";
    }
    rows.push(row({
      card_id: id, card_number: num, set_code: setCode,
      variant: alt ? "Alt Art " + parseInt(alt[1], 10) : "Base",
      name: String(c.name ?? "").trim(),
      rarity: String(c.rarity ?? "").replace(/\s+/g, "").toUpperCase(),
      card_type: String(c.card_type ?? "").trim(),
      color: String(c.color ?? "").trim(),
      product: where === "-" ? "" : where,
      image_url: String(c.image_url ?? "").split("?")[0],
      hidden: GDM.HIDDEN.includes(code) || /edition beta/i.test(where),
      source: "gcg-api",
    }));
  }
  const codes = [...new Set(rows.map((r) => r.set_code))];
  await stageSets(run, "gundam", codes.map((code) => ({
    code, name: setNames[code] ?? GDM.NAMES[code] ?? "",
    set_group: GDM.GROUPS[code.replace(/\d+$/, "")] ?? "Other", sort_order: gdmOrder(code),
  })));
  await stage(run, "gundam", rows);
  await review(run, "gundam", issues);
  await finish(run);
}
