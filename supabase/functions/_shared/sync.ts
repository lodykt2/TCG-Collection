// ============================================================
//  _shared/sync.ts — what every game's sync function uses.
//  Each game has its own Edge Function (sync-digimon, sync-gundam, …)
//  that imports this file. A sync:
//    1. downloads the game's cards into `staging` (the game's own code),
//    2. calls the database engine `apply_sync`, which compares and applies.
//
//  Called by the scheduler (pg_cron, via invoke_sync) with a POST body
//  like { "mode": "full" } or { "mode": "weekly" }.
//  Security: the request must carry the token stored in Vault (header
//  x-sync-token). The function reaches the database through
//  SUPABASE_DB_URL, which Supabase provides to every Edge Function.
// ============================================================

import postgres from "npm:postgres@3.4.5";

export const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { prepare: false, max: 2 });
export const PROJECT_URL = Deno.env.get("SUPABASE_URL") ?? "";
export const UA = { "User-Agent": "tcg-collection-sync (personal collection tracker)" };

export type Row = {
  card_id: string; card_number: string; variant: string; set_code: string; name: string;
  rarity: string; card_type: string; color: string; image_url: string; product: string;
  source: string; hidden: boolean;
  upcoming: boolean;            // not out yet: kept, but out of sight until its release
};
export type SetHint = { code: string; name: string; set_group: string; sort_order: number; release_date?: string | null };


// ── ENTRY POINT ───────────────────────────────────────────────
/**
 * Starts the web handler for one game.
 *   start(run, mode, token)  downloads the cards and finishes the run
 *   resume(run, token)       optional: continues a run in a new call (Digimon works in batches)
 */
export function serveSync(
  game: string,
  start: (run: number, mode: string, token: string) => Promise<unknown>,
  resume?: (run: number, token: string) => Promise<unknown>,
) {
  Deno.serve(async (req) => {
    const token = req.headers.get("x-sync-token") ?? "";
    const [{ ok }] = await sql`
      select exists (select 1 from vault.decrypted_secrets
                     where name = 'sync_token' and decrypted_secret = ${token}) as ok`;
    if (!token || !ok) return new Response("Forbidden", { status: 403 });

    const body = await req.json().catch(() => ({}));
    // Answer right away; the work continues in the background.
    // @ts-ignore EdgeRuntime is provided by Supabase
    EdgeRuntime.waitUntil(handle(body, token).catch((e) => console.error("sync crashed:", e)));
    return Response.json({ accepted: true, game, ...body }, { status: 202 });
  });

  async function handle(body: any, token: string) {
    let run: number | null = body.run_id ?? null;
    try {
      if (run && resume) return await resume(run, token);
      if (body.game && body.game !== game) throw new Error(`This function syncs ${game}, not ${body.game}`);
      const mode = body.mode === "weekly" ? "weekly" : "full";
      [{ id: run }] = await sql`select start_sync(${game}, ${mode}) as id`;
      console.log(`▶ ${game} ${mode} sync #${run}`);
      await start(run!, mode, token);
    } catch (e) {
      const msg = String((e as Error)?.message ?? e);
      console.error(`✗ ${game} sync #${run} failed: ${msg}`);
      if (run) await sql`select fail_sync(${run}, ${msg})`;
    }
  }
}


// ── HELPERS ───────────────────────────────────────────────────
export async function fetchRetry(url: string, tries = 4): Promise<Response> {
  let last: unknown;
  for (let i = 1; i <= tries; i++) {
    try {
      const r = await fetch(url, { headers: UA });
      if (r.status < 500) return r;
      last = new Error("HTTP " + r.status);
    } catch (e) { last = e; }
    await new Promise((res) => setTimeout(res, 2000 * i));
  }
  throw new Error(`Couldn't reach ${url} after ${tries} tries (${(last as Error)?.message ?? last}). Nothing was changed.`);
}

export async function fetchJson(url: string) {
  const r = await fetchRetry(url);
  if (r.status !== 200) throw new Error(`${url} → HTTP ${r.status}. Nothing was changed.`);
  return await r.json();
}

export async function stage(run: number, game: string, rows: Row[]) {
  for (let i = 0; i < rows.length; i += 1000) {
    const chunk = rows.slice(i, i + 1000).map((r) => ({ run_id: run, game, ...r }));
    await sql`insert into staging ${sql(chunk)} on conflict do nothing`;
  }
}

export async function stageSets(run: number, game: string, sets: SetHint[]) {
  if (!sets.length) return;
  const rows = sets.map((s) => ({ run_id: run, game, code: s.code, name: s.name, set_group: s.set_group,
                                  sort_order: s.sort_order, release_date: s.release_date ?? null }));
  await sql`insert into staging_sets ${sql(rows)} on conflict do nothing`;
}

export const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
/** Any date a source gives ("2026-12-11", "2026-12-11T00:00:00Z", "December 11, 2026", "Dec. 11 2026") → "2026-12-11", else null. */
export function toDate(v: unknown): string | null {
  const t = String(v ?? "").trim();
  let m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
  m = t.match(/^([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})/);
  if (m && MONTHS.includes(m[1].toLowerCase())) {
    return `${m[3]}-${String(MONTHS.indexOf(m[1].toLowerCase()) + 1).padStart(2, "0")}-${m[2].padStart(2, "0")}`;
  }
  return null;
}

export async function review(run: number, game: string, items: [string, string, string][]) {
  if (!items.length) return;
  const rows = items.map(([issue, reference, detail]) => ({ run_id: run, game, issue, reference, detail }));
  await sql`insert into review ${sql(rows)}`;
}

export async function finish(run: number) {
  const [{ stats }] = await sql`select apply_sync(${run}) as stats`;
  console.log(`✓ sync #${run} done`, JSON.stringify(stats));
}

export const row = (r: Partial<Row> & { card_id: string; card_number: string; set_code: string }): Row => ({
  variant: "Base", name: "", rarity: "", card_type: "", color: "", image_url: "",
  product: "", source: "", hidden: false, upcoming: false, ...r,
});
