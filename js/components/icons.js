// Small game symbols (our own drawings, not the official logos),
// built with real SVG elements so no HTML strings are involved.
const NS = "http://www.w3.org/2000/svg";
const S = (d, extra = {}) => ["path", { d, fill: "none", "stroke-width": 2, "stroke-linecap": "round", "stroke-linejoin": "round", ...extra }];
const F = (d) => ["path", { d, filled: true }];
const C = (cx, cy, r, filled = false) => ["circle", filled ? { cx, cy, r, filled: true } : { cx, cy, r, fill: "none", "stroke-width": 2 }];

/** Symbols to choose from in Admin → Games (our own simple drawings). */
const SYMBOLS = {
  hexagon:  [S("M12 2l8.66 5v10L12 22l-8.66-5V7z"), C(12, 12, 3, true)],
  diamond:  [S("M12 2l10 10-10 10L2 12z"), F("M12 7l5 5-5 5-5-5z")],
  leaf:     [S("M5 19C5 11 11 5 20 5c0 9-6 14-14 14"), S("M5 19l8-8")],
  ring:     [C(12, 12, 9), F("M12 5.5c1.8 2.2 1.8 10.8 0 13-1.8-2.2-1.8-10.8 0-13z")],
  star:     [S("M12 2.5l2.9 6.1 6.6.8-4.9 4.6 1.3 6.6L12 17.3l-5.9 3.3 1.3-6.6-4.9-4.6 6.6-.8z")],
  flame:    [S("M12 2c1 4 5 5.5 5 11a5 5 0 0 1-10 0c0-3 1.5-4.5 2.5-6 .5 2 1.5 3 2.5 3 0-3-1-5 0-8z")],
  crystal:  [S("M12 2l6 6-6 14-6-14z"), S("M6 8h12")],
  sword:    [S("M14.5 3H21v6.5L10 20.5 6.5 17z"), S("M4 20l3-3"), S("M7 14l3 3")],
  shield:   [S("M12 2l8 3v6c0 5-3.5 9-8 11-4.5-2-8-6-8-11V5z"), F("M12 7l3 1.2v3c0 2.4-1.4 4.4-3 5.4-1.6-1-3-3-3-5.4v-3z")],
  moon:     [S("M20 14.5A8.5 8.5 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z")],
  bolt:     [S("M13 2L4 14h7l-1 8 9-12h-7z")],
  heart:    [S("M12 20s-7-4.5-7-10a4 4 0 0 1 7-2.5A4 4 0 0 1 19 10c0 5.5-7 10-7 10z")],
  crown:    [S("M3 8l4.5 4L12 5l4.5 7L21 8l-2 11H5z")],
  paw:      [["ellipse", { cx: 12, cy: 16, rx: 4.5, ry: 3.8, filled: true }], C(6.5, 10.5, 1.9, true), C(10, 7, 1.9, true), C(14, 7, 1.9, true), C(17.5, 10.5, 1.9, true)],
  snowflake:[S("M12 2v20"), S("M3.3 7l17.4 10"), S("M3.3 17L20.7 7"), S("M9.5 4L12 6l2.5-2"), S("M9.5 20l2.5-2 2.5 2")],
  drop:     [S("M12 2.5C9 7 6 10.5 6 14a6 6 0 0 0 12 0c0-3.5-3-7-6-11.5z")],
  sun:      [C(12, 12, 4), S("M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9L7 7M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1")],
  flower:   [C(12, 6.5, 3.2), C(17.5, 12, 3.2), C(12, 17.5, 3.2), C(6.5, 12, 3.2), C(12, 12, 2.2, true)],
  card:     [["rect", { x: 5, y: 3, width: 14, height: 18, rx: 2, fill: "none", "stroke-width": 2 }], F("M12 8l1.5 3 3 .4-2.2 2.1.5 3L12 15l-2.8 1.5.5-3-2.2-2.1 3-.4z")],
  mountain: [S("M2 20l7-12 4 6 3-4 6 10z")],
  wave:     [S("M2 10c2.5-3 5-3 7.5 0s5 3 7.5 0 4.5-2.5 5-1.5"), S("M2 16c2.5-3 5-3 7.5 0s5 3 7.5 0 4.5-2.5 5-1.5")],
  eye:      [S("M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z"), C(12, 12, 3, true)],
  rocket:   [S("M12 2c4 3 5 8 3 14H9C7 10 8 5 12 2z"), C(12, 9, 1.6, true), S("M9 15l-3 3v-3.5M15 15l3 3v-3.5")],
  spade:    [S("M12 3c3 4 8 6 8 10a4 4 0 0 1-7 2.5l1 4.5h-4l1-4.5A4 4 0 0 1 4 13c0-4 5-6 8-10z")],
  planet:   [C(12, 12, 5.5), S("M2.5 16.5c3-1 8-3.5 12.5-6.5 4-2.6 6.5-4.6 6-5.6-.6-1.2-4 .2-6.5 1.6")],
};
export const ICON_CHOICES = Object.keys(SYMBOLS);
/** Each game's symbol until you choose another one. */
const DEFAULT_FOR = { digimon: "hexagon", gundam: "diamond", palworld: "leaf", riftbound: "ring" };
const SHAPES = {
  ...SYMBOLS,
  home: [["path", { d: "M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z", fill: "none", "stroke-width": 2, "stroke-linejoin": "round" }]],
};

export function icon(name, color = "currentColor", size = 18) {
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("width", size); svg.setAttribute("height", size);
  svg.setAttribute("viewBox", "0 0 24 24"); svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", "icon");
  for (const [tag, attrs] of SHAPES[name] || SHAPES[DEFAULT_FOR[name]] || []) {
    const el = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) if (k !== "filled") el.setAttribute(k, v);
    if (attrs.filled) el.setAttribute("fill", color); else el.setAttribute("stroke", color);
    svg.append(el);
  }
  return svg;
}

/**
 * A game's icon: your uploaded picture if it has one, else its chosen symbol
 * (or its default), drawn in the game's color.
 * game: { id, icon, iconUrl }
 */
export function gameIcon(game, color = "currentColor", size = 18) {
  if (game && game.iconUrl) {
    const img = document.createElement("img");
    img.src = game.iconUrl; img.width = size; img.height = size; img.alt = ""; img.className = "icon icon-img";
    img.loading = "lazy"; img.decoding = "async";
    img.addEventListener("error", () => img.replaceWith(icon(game.icon || DEFAULT_FOR[game.id] || "card", color, size)), { once: true });
    return img;
  }
  return icon((game && (game.icon || DEFAULT_FOR[game.id])) || "card", color, size);
}
