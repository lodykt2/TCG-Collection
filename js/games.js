// ============================================================
//  games.js — which games the dashboard shows, in what order and color.
//  The list lives in the database (table `games`), so a game can be
//  shown or hidden from Admin → Games, for everyone, without editing files.
//    GAMES      the games shown on the dashboard (what every page uses)
//    ALL_GAMES  every game in the database, hidden ones too (Admin only)
//  Until the database answers, the last known list is used (or, the very
//  first time, the list in config.js), so nothing waits for it.
// ============================================================
import { GAMES as FROM_CONFIG, DEFAULT_SETTINGS } from "./config.js";
import { sb } from "./supabase.js";

export const GAMES = [];
export const ALL_GAMES = [];
const CACHE = "games:v1";
const GREY = "#9ca3af";

function use(list) {
  ALL_GAMES.splice(0, ALL_GAMES.length, ...list);
  GAMES.splice(0, GAMES.length, ...list.filter((g) => g.visible));
  // every game gets a default color, also games added after config.js was written
  for (const g of list) if (!DEFAULT_SETTINGS.accents[g.id]) DEFAULT_SETTINGS.accents[g.id] = g.color;
}

let cached = null;
try { cached = JSON.parse(localStorage.getItem(CACHE)); } catch (_) { /* private mode */ }
use(Array.isArray(cached) && cached.length ? cached
    : FROM_CONFIG.map((g, i) => ({ id: g.id, label: g.label, color: g.color, visible: true, sort_order: i + 1, note: "" })));

/** Fetch the current list. If the database can't say (or isn't set up for it yet), keep the one we have. */
export async function loadGames() {
  // newest columns first; if the database doesn't have them yet (an SQL file not run), ask for fewer
  let data = null, error = null;
  for (const cols of ["id,name,sort_order,color,visible,schedule_note,set_grouping,icon,icon_url",
                      "id,name,sort_order,color,visible,schedule_note,set_grouping",
                      "id,name,sort_order,color,visible,schedule_note"]) {
    ({ data, error } = await sb.from("games").select(cols).order("sort_order"));
    if (!error || !/column/i.test(error.message || "")) break;
  }
  if (error || !data || !data.length) return false;
  const configColor = (id) => (FROM_CONFIG.find((g) => g.id === id) || {}).color;
  use(data.map((r) => ({ id: r.id, label: r.name, color: r.color || configColor(r.id) || GREY,
                         visible: r.visible !== false, sort_order: r.sort_order, note: r.schedule_note || "",
                         grouping: r.set_grouping || "code", icon: r.icon || "", iconUrl: r.icon_url || "" })));
  try { localStorage.setItem(CACHE, JSON.stringify(ALL_GAMES)); } catch (_) { /* private mode */ }
  return true;
}

export const isShownGame = (id) => GAMES.some((g) => g.id === id);
/** A game's name and color, even for a hidden one. */
export const gameMeta = (id) => ALL_GAMES.find((g) => g.id === id) || { id, label: id, color: GREY, visible: false };
