// ============================================================
//  Edge Function: sync-fow — Force of Will TCG (English)
//  STEP 1 — PROBE ONLY. Changes no cards.
//  Looks at three candidate sources and writes what each one offers into
//  Admin → Review (lines starting with "FoW probe"):
//    • fowtcg.com                 the official site
//    • fowtcg.it/en/cardsdb       the official Italian distributor's English card database
//    • forceofwind.online         the community card database
// ============================================================

import { sql, UA, serveSync, review } from "../_shared/sync.ts";

const CANDIDATES = [
  { name: "official", start: "https://www.fowtcg.com/", extra: ["https://www.fowtcg.com/cards", "https://www.fowtcg.com/card_search", "https://www.fowtcg.com/cardlist"] },
  { name: "fowtcg.it", start: "https://www.fowtcg.it/en/cardsdb", extra: [] },
  { name: "forceofwind", start: "https://www.forceofwind.online/", extra: ["https://www.forceofwind.online/card/CFC-056", "https://www.forceofwind.online/api/cards",
                                                                          "https://www.forceofwind.online/api/sets", "https://www.forceofwind.online/sets"] },
];
const BROWSER = { ...UA, Accept: "text/html,application/xhtml+xml,application/json;q=0.9", "Accept-Language": "en-US,en;q=0.9" };
const clip = (s: string, n = 1800) => (s.length > n ? s.slice(0, n) + " …" : s);
const fetchT = (url: string, init: RequestInit = {}) => fetch(url, { ...init, headers: BROWSER, redirect: "follow", signal: AbortSignal.timeout(20_000) });

serveSync("fow", (run) => probe(run));

async function probe(run: number) {
  const notes: [string, string, string][] = [];
  const say = (issue: string, ref: string, detail: unknown) =>
    notes.push(["FoW probe · " + issue, ref, clip(typeof detail === "string" ? detail : JSON.stringify(detail))]);

  for (const c of CANDIDATES) {
    for (const url of [c.start, ...c.extra]) {
      try {
        const t = Date.now();
        const r = await fetchT(url);
        const text = await r.text();
        const title = (text.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "").replace(/\s+/g, " ").trim();
        say(c.name + " page", r.url, `HTTP ${r.status} · ${r.headers.get("content-type")} · ${text.length} chars · ${Date.now() - t} ms · title: ${title}`);
        if (!r.ok) continue;
        if (/json/.test(r.headers.get("content-type") ?? "")) { say(c.name + " JSON start", url, text.slice(0, 1500)); continue; }
        // links that look like card lists, card pages, sets or data
        const links = [...new Set([...text.matchAll(/href=["']([^"'#]+)["']/gi)].map((m) => m[1])
          .filter((h) => /card|search|set|cluster|series|expansion|database|api|json|csv|export|download/i.test(h)))];
        say(c.name + " interesting links", url, links.slice(0, 60).join("\n") || "(none)");
        // forms (search pages) with their fields
        const forms = [...text.matchAll(/<form[^>]*>([\s\S]*?)<\/form>/gi)].map((m) => {
          const head = m[0].match(/<form[^>]*>/i)?.[0] ?? "";
          const fields = [...m[1].matchAll(/name=["']([^"']+)["']/gi)].map((x) => x[1]);
          return head + " fields: " + [...new Set(fields)].join(", ");
        });
        if (forms.length) say(c.name + " forms", url, forms.join("\n"));
        // select lists (e.g. the cluster / set choices) — first options
        const selects = [...text.matchAll(/<select[^>]*name=["']([^"']+)["'][^>]*>([\s\S]*?)<\/select>/gi)].map((m) =>
          m[1] + ": " + [...m[2].matchAll(/<option[^>]*value=["']([^"']*)["'][^>]*>([^<]*)</gi)].slice(0, 80).map((o) => o[1] + "=" + o[2].trim()).join(" | "));
        if (selects.length) say(c.name + " choice lists", url, selects.join("\n"));
        // scripts: look inside for data addresses
        const scripts = [...new Set([...text.matchAll(/<script[^>]+src=["']([^"']+)["']/gi)].map((m) => new URL(m[1], r.url).href))];
        const found = new Set<string>();
        const scan = (code: string) => {
          for (const m of code.matchAll(/["'`]((?:https?:\/\/[^"'`\s]*)?\/[A-Za-z0-9_\-\/.]*(?:api|ajax|json|cards?|search|sets?)[A-Za-z0-9_\-\/.?=&]*)["'`]/g)) found.add(m[1]);
        };
        scan(text);
        for (const s of scripts.filter((s) => new URL(s).hostname === new URL(r.url).hostname).slice(0, 10)) {
          try { scan(await (await fetchT(s)).text()); } catch (_) { /* skip */ }
        }
        say(c.name + " data addresses in its code", url, [...found].slice(0, 80).join("\n") || "(none)");
        // a card page: show the text around the card number
        const around = text.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").match(/.{0,300}[A-Z]{2,4}-\d{3}.{0,600}/);
        if (around) say(c.name + " text near a card number", url, around[0]);
        const imgs = [...new Set([...text.matchAll(/(?:src|data-src)=["']([^"']+\.(?:jpg|jpeg|png|webp))["']/gi)].map((m) => new URL(m[1], r.url).href))];
        if (imgs.length) say(c.name + " pictures (sample)", url, imgs.slice(0, 8).join("\n"));
      } catch (e) {
        say(c.name + " failed", url, String((e as Error)?.message ?? e));
      }
    }
  }
  await review(run, "fow", notes);
  await sql`select fail_sync(${run}, ${"Probe only — no cards changed. See Admin → Review (lines starting with FoW probe)."})`;
  console.log(`✓ fow probe #${run}: ${notes.length} lines`);
}
