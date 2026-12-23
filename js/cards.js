// ============================================================
//  cards.js — sorting and filtering, shared by the collection,
//  binders and the print window.
// ============================================================

/** Number part of a card number for sorting; tokens go after the set's other cards. */
export function numKey(number) {
  // digits at the end, ignoring a letter suffix: BT1-010 → 10, OGN-027a → 27
  const digits = parseInt((String(number).match(/(\d+)[A-Za-z*+]*$/) || [0, 0])[1], 10) || 0;
  return /TOKEN|^T-/i.test(number) ? 100000 + digits : digits;
}

/** Cards in release order: by set (sets table order), then card number. */
export function sortCards(cards, sets) {
  const order = new Map(sets.map((s, i) => [s.code, i]));
  return cards.slice().sort((a, b) =>
    (order.get(a.set) ?? 9999) - (order.get(b.set) ?? 9999) ||
    numKey(a.number) - numKey(b.number) ||
    (a.number < b.number ? -1 : a.number > b.number ? 1 : 0));
}

/** Prints in display order: Base first, then alt arts / parallels / promos. */
const VARIANT_RANK = ["Base", "Parallel SR", "Parallel TSR", "Parallel OSR", "Parallel SP", "Parallel TSP",
                      "Parallel SSP", "Parallel SSS", "Parallel SEC", "Promo", "Promo S"];
export function sortPrints(prints) {
  const rank = (v) => {
    const i = VARIANT_RANK.indexOf(v);
    if (i >= 0) return i * 100;
    const n = parseInt(String(v).replace(/\D/g, ""), 10);
    return 50 + (isNaN(n) ? 99 : n);                      // "Alt Art 1", "Alt Art 2"…
  };
  return prints.slice().sort((a, b) => rank(a.variant) - rank(b.variant) || (a.id < b.id ? -1 : 1));
}

export const basePrint = (card) => card.prints.find((p) => p.variant === "Base") || sortPrints(card.prints)[0];
export const shownPrint = (card) => card.ownedPrint || basePrint(card);

/** Is this card on screen? Out cards always; hidden ones and upcoming ones only when Settings say so. */
export function isShown(card, settings = {}) {
  if (card.visible) return true;
  return card.upcoming ? !!settings.showUpcoming : !!settings.showHidden;
}
/** Same for one print (art) of a card. */
export function isPrintShown(p, settings = {}) {
  if (p.hidden) return !!settings.showHidden;
  return !p.upcoming || !!settings.showUpcoming;
}

/**
 * filters = { q, set, rarity, owned: "all" | "owned" | "missing" }
 * settings: the dashboard settings (showHidden / showUpcoming)
 * Returns { list, scope } — scope ignores the owned filter, for the counters.
 */
export function filterCards(cards, filters, settings = {}) {
  const q = (filters.q || "").trim().toLowerCase();
  const scope = cards.filter((c) =>
    isShown(c, settings) &&
    (!filters.set || c.set === filters.set) &&
    (!filters.rarity || c.rarity === filters.rarity) &&
    (!q || c.name.toLowerCase().includes(q) || c.number.toLowerCase().includes(q) ||
           c.prints.some((p) => p.id.toLowerCase().includes(q))));
  const list = filters.owned === "owned" ? scope.filter((c) => c.collected)
             : filters.owned === "missing" ? scope.filter((c) => !c.collected) : scope;
  return { list, scope };
}
