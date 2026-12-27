// ============================================================
//  Edge Function: sync-fftcg — Final Fantasy TCG
//  STEP 1 — PROBE ONLY. Changes no cards.
//  Finds where Square Enix's official card browser gets its data,
//  downloads a sample, and writes a summary into Admin → Review,
//  so the real sync can be written against what the site really sends.
// ============================================================

import { sql, UA, serveSync, review } from "../_shared/sync.ts";

const SITE = "https://fftcg.square-enix-games.com";
const PAGE = SITE + "/na/card-browser";
const clip = (s: string, n = 1800) => (s.length > n ? s.slice(0, n) + " …" : s);

serveSync("fftcg", (run) => probe(run));

async function probe(run: number) {
  const notes: [string, string, string][] = [];
  const say = (issue: string, ref: string, detail: unknown) =>
    notes.push(["FFTCG probe · " + issue, ref, clip(typeof detail === "string" ? detail : JSON.stringify(detail))]);

  // 1. The card browser page and the scripts it loads: look for the data address
  const found = new Set<string>();
  try {
    const r = await fetch(PAGE, { headers: UA });
    const html = await r.text();
    say("page", PAGE, `HTTP ${r.status}, ${html.length} characters`);
    const scripts = [...html.matchAll(/<script[^>]+src=["']([^"']+)["']/gi)].map((m) => new URL(m[1], PAGE).href);
    say("scripts", String(scripts.length), scripts.join("\n"));
    const look = (text: string, where: string) => {
      for (const m of text.matchAll(/["'`]((?:https?:\/\/[^"'`\s]*)?\/[A-Za-z0-9_\-\/.]*(?:get-cards|getCards|cards?\/search|api\/[A-Za-z0-9_\-\/]*card)[A-Za-z0-9_\-\/.?=&]*)["'`]/g)) {
        found.add(m[1]);
      }
      const near = text.match(/.{0,300}(get-cards|getCards|cards\/search).{0,500}/s);
      if (near) say("code near the data address", where, near[0]);
    };
    look(html, PAGE);
    for (const src of scripts.filter((s) => s.startsWith(SITE)).slice(0, 15)) {
      try { look(await (await fetch(src, { headers: UA })).text(), src); } catch (_) { /* skip */ }
    }
    say("data addresses found in the site's code", String(found.size), [...found].join("\n") || "(none)");
  } catch (e) {
    say("page failed", PAGE, String((e as Error)?.message ?? e));
  }

  // 2. Ask for the cards: the addresses found above, plus the ones the site has used before
  const body = { language: "en", text: "", type: [], element: [], cost: [], rarity: [], power: [], category_1: [],
                 set: [], multicard: "", ex_burst: "", code: "", special: "", exactmatch: 0 };
  const candidates = [...new Set([...[...found].map((u) => new URL(u, SITE).href),
                                  SITE + "/na/get-cards", SITE + "/en/get-cards", SITE + "/get-cards"])];
  let cards: any[] | null = null;
  for (const url of candidates) {
    for (const [label, init] of [
      ["POST json", { method: "POST", headers: { ...UA, "Content-Type": "application/json", Accept: "application/json",
                                                  "X-Requested-With": "XMLHttpRequest", Referer: PAGE }, body: JSON.stringify(body) }],
      ["GET", { headers: { ...UA, Accept: "application/json", Referer: PAGE } }],
    ] as [string, RequestInit][]) {
      try {
        const r = await fetch(url, init);
        const text = await r.text();
        say("try " + label, url, `HTTP ${r.status} · ${r.headers.get("content-type")} · ${text.length} chars · starts: ${text.slice(0, 300)}`);
        if (!r.ok) continue;
        let json: any; try { json = JSON.parse(text); } catch { continue; }
        const list = Array.isArray(json) ? json : (json.cards ?? json.data ?? json.items ?? json.results);
        if (Array.isArray(list) && list.length) {
          say("✓ cards found", url + " (" + label + ")", `${list.length} cards · top-level keys: ${Object.keys(json).join(", ")} · count field: ${json.count ?? "-"}`);
          cards = list; break;
        }
      } catch (e) {
        say("try " + label + " failed", url, String((e as Error)?.message ?? e));
      }
    }
    if (cards) break;
  }

  // 3. What a card looks like, and the patterns the real sync needs
  if (cards) {
    const keys = new Set<string>(); cards.forEach((c) => Object.keys(c).forEach((k) => keys.add(k)));
    say("fields on a card", String(keys.size), [...keys].join(", "));
    say("sample card 1", "", cards[0]);
    say("sample card 2", "", cards[Math.floor(cards.length / 2)]);
    const code = (c: any) => String(c.code ?? c.Code ?? c.serial ?? c.id ?? "");
    const odd = cards.filter((c) => /\/|PR|^[A-Z]/i.test(code(c))).slice(0, 60).map(code);
    say("codes with / or PR or letters (promos, reprints)", String(odd.length), odd.join("  "));
    const promo = cards.find((c) => /PR/i.test(code(c)));
    if (promo) say("sample promo card", code(promo), promo);
    const slash = cards.find((c) => code(c).includes("/"));
    if (slash) say("sample card with two codes", code(slash), slash);
    const fields = [...keys].filter((k) => /full|premium|foil|art|image|thumb|set|opus|rarity|release/i.test(k));
    for (const f of fields.slice(0, 12)) {
      const values = [...new Set(cards.map((c) => JSON.stringify(c[f])))];
      say("values of " + f, String(values.length), values.slice(0, 40).join("  "));
    }
  } else {
    say("no cards found", "", "None of the addresses gave a card list. The summary lines above show what each one answered.");
  }

  await review(run, "fftcg", notes);
  await sql`select fail_sync(${run}, ${"Probe only — no cards changed. See Admin → Review (lines starting with FFTCG probe)."})`;
  console.log(`✓ fftcg probe #${run}: ${notes.length} lines written to Review`);
}
