// ============================================================
//  admin.js — only for you. Sections: Pending approvals (Waiting / Decided), Review, Games,
//  Syncs, Restore points, Overrides, Add a card. Pending and Review
//  only appear when they have something in them.
// ============================================================
import { h, fmt, toast, errorBox } from "../ui.js";
import { ALL_GAMES, loadGames, gameMeta } from "../games.js";
import { gameIcon, ICON_CHOICES } from "../components/icons.js";
import { sb, explain } from "../supabase.js";
import { state, refreshGame, loadProgress, loadSets, loadGame, saveSettings } from "../store.js";
import { groupSets, autoGroup } from "../lib/set-groups.js";
import { checkImages, browserLoader } from "../lib/image-check.js";
import { proxied } from "../images.js";
import { createProgress } from "../components/progress.js";

const FIELDS = ["Card Name", "Rarity", "Card Type", "Color", "Image URL", "Product", "Card Number", "Variant", "Set Code", "Hidden", "Exclude", "Keep"];
const gameLabel = (id) => gameMeta(id).label;
const when = (iso) => new Date(iso).toLocaleString("en", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

export function adminPage() {
  const root = h("main", { class: "page admin" });
  let tab = sessionStorage.getItem("admin:tab") || "";
  let counts = { pending: 0, waiting: 0, review: 0 };
  let prefill = null;                    // card picked from Review → Overrides form

  const body = h("div", { class: "admin-body" });
  const tabsEl = h("div", { class: "admin-tabs", role: "tablist", "aria-label": "Admin sections" });
  root.append(
    h("div", { class: "row wrap" }, h("h1", { class: "page-title" }, "Admin"), h("span", { class: "badge" }, "only you can see this")),
    tabsEl, body);

  async function refreshCounts() {
    const [p, r] = await Promise.all([sb.from("pending").select("id,decision"), sb.from("review").select("id")]);
    const rows = p.data || [];
    counts = { pending: rows.length, waiting: rows.filter((x) => !x.decision).length, review: (r.data || []).length };
  }

  function tabs() {
    const list = [
      ["pending", "Pending approvals", counts.waiting, counts.pending > 0],     // shown while anything is waiting or decided
      ["review", "Review", counts.review, counts.review > 0],
      ["syncs", "Syncs", 0, true], ["restore", "Restore points", 0, true],
      ["overrides", "Overrides", 0, true], ["manual", "Add a card", 0, true], ["setmenu", "Set menu", 0, true], ["games", "Games", 0, true], ["images", "Image check", 0, true],
    ].filter((t) => t[3]);
    if (!list.some((t) => t[0] === tab)) tab = list[0][0];
    tabsEl.replaceChildren(...list.map(([id, label, n]) =>
      h("button", { role: "tab", "aria-selected": String(tab === id), class: "admin-tab" + (tab === id ? " on" : ""),
                    onClick: () => { tab = id; sessionStorage.setItem("admin:tab", id); show(); } },
        label, n > 0 && h("span", { class: "count" }, String(n)))));
  }

  async function show() {
    tabs();
    body.replaceChildren(h("p", { class: "muted" }, "Loading…"));
    try { body.replaceChildren(await SECTIONS[tab]()); }
    catch (err) { body.replaceChildren(errorBox(explain(err), show)); }
  }

  // ── Pending approvals: Waiting (needs you) · Decided (what you chose, can be changed) ──
  let pendTab = "waiting";
  const dateOnly = (iso) => new Date(iso).toLocaleDateString("en", { day: "numeric", month: "short", year: "numeric" });
  async function pendingSection() {
    const { data, error } = await sb.from("pending").select("*").order("detected_at").limit(2000);
    if (error) throw error;
    const waiting = data.filter((r) => !r.decision);
    const decided = data.filter((r) => r.decision)
      .sort((x, y) => String(y.decided_at || y.applied_at || "").localeCompare(String(x.decided_at || x.applied_at || "")));
    const same = (r) => (x) => x.game === r.game && x.field === r.field && x.current_value === r.current_value && x.new_value === r.new_value;
    const change = (r) => r.field === "Removed from source" ? r.current_value
      : [h("span", { class: "muted" }, r.current_value || "(blank)"), " → ", h("span", {}, r.new_value)];
    const after = () => { refreshCounts().then(show).catch(() => show()); };

    const decide = async (r, d) => {
      const { error: e } = await sb.from("pending").update({ decision: d, decided_at: new Date().toISOString() }).eq("id", r.id);
      if (e) { toast("Not saved: " + explain(e), "err"); return; }
      toast((d === "Approve" ? "Approved" : "Rejected") + " — moved to Decided, applied at the next sync"); after();
    };
    const decideAll = async (r, d) => {
      const n = waiting.filter(same(r)).length;
      if (!confirm((d === "Approve" ? "Approve" : "Reject") + " all " + n + " " + gameLabel(r.game) + " changes of " + r.field + " “" + (r.current_value || "(blank)") + "” → “" + r.new_value + "”?")) return;
      const { error: e } = await sb.from("pending").update({ decision: d, decided_at: new Date().toISOString() })
        .match({ game: r.game, field: r.field, current_value: r.current_value, new_value: r.new_value }).is("decision", null);
      if (e) { toast("Not saved: " + explain(e), "err"); return; }
      toast(n + " changes " + (d === "Approve" ? "approved" : "rejected") + " — applied at the next sync"); after();
    };
    const switchTo = async (r, d) => {
      if (r.applied_at && !confirm("Change " + r.card_id + " to " + d + "? " + (d === "Reject"
          ? "The next sync puts back “" + r.current_value + "” and keeps it." : "The next sync brings in “" + r.new_value + "” from the source."))) return;
      const { error: e } = await sb.rpc("change_decision", { p_id: r.id, p_decision: d });
      if (e) { toast("Not changed: " + explain(e), "err"); return; }
      toast("Changed to " + d + " — applies at the next sync"); after();
    };
    const undo = async (r) => {
      const { error: e } = await sb.from("pending").update({ decision: null, decided_at: null }).eq("id", r.id).is("applied_at", null);
      if (e) { toast("Not saved: " + explain(e), "err"); return; }
      toast("Back in Waiting"); after();
    };

    const waitingRow = (r) => {
      const alike = waiting.filter(same(r)).length;
      return h("div", { class: "admin-row" },
        h("span", { class: "strong w-game" }, gameLabel(r.game)),
        h("span", { class: "mono w-id" }, r.card_id),
        h("span", { class: "grow" }, h("span", { class: "strong" }, r.field + ": "), change(r)),
        h("button", { class: "btn btn-accent", onClick: () => decide(r, "Approve") }, "Approve"),
        h("button", { class: "btn", onClick: () => decide(r, "Reject") }, "Reject"),
        alike > 1 && h("button", { class: "btn", title: "Same field, same old and new value", onClick: () => decideAll(r, "Approve") }, "Approve all " + alike + " like this"));
    };
    const decidedRow = (r) => {
      const other = r.decision === "Approve" ? "Reject" : "Approve";
      const removedForGood = r.field === "Removed from source" && r.decision === "Approve" && r.applied_at;
      return h("div", { class: "admin-row" },
        h("span", { class: "strong w-game" }, gameLabel(r.game)),
        h("span", { class: "mono w-id" }, r.card_id),
        h("span", { class: "grow" }, h("span", { class: "strong" }, r.field + ": "), change(r)),
        h("span", { class: "badge decision-" + r.decision.toLowerCase() }, r.decision === "Approve" ? "Approved" : "Rejected"),
        h("span", { class: "muted small w-when" }, r.applied_at ? "applied " + dateOnly(r.applied_at) : "applies at the next sync"),
        removedForGood ? h("span", { class: "muted small" }, "removed — can't be undone here")
          : h("button", { class: "btn", onClick: () => switchTo(r, other) }, "Change to " + other),
        !r.applied_at && h("button", { class: "btn", onClick: () => undo(r) }, "Undo"));
    };

    const notApplied = [...new Set(decided.filter((r) => !r.applied_at).map((r) => r.game))];
    const subTabs = h("div", { class: "segmented pending-tabs", role: "tablist", "aria-label": "Pending" },
      [["waiting", "Waiting", waiting.length], ["decided", "Decided", decided.length]].map(([id, text, n]) =>
        h("button", { type: "button", role: "tab", class: pendTab === id ? "on" : "", "aria-selected": String(pendTab === id),
                      onClick: () => { pendTab = id; show(); } }, text + " · " + n)));
    const list = pendTab === "waiting" ? waiting : decided.slice(0, 300);
    return h("section", { class: "stack" },
      subTabs,
      h("p", { class: "muted" }, pendTab === "waiting"
        ? "Changes the source suggested for cards you already have. Corrections the official site makes itself are applied without asking."
        : "What you chose, newest first. You can change your mind — it applies at the next sync."),
      list.length ? list.map(pendTab === "waiting" ? waitingRow : decidedRow)
        : h("p", { class: "muted" }, pendTab === "waiting" ? "Nothing waiting for you." : "No decisions yet."),
      pendTab === "decided" && decided.length > 300 && h("p", { class: "muted small" }, "Showing the latest 300."),
      notApplied.length > 0 && h("div", { class: "row wrap" }, h("span", { class: "muted" }, "Apply your decisions now:"),
        notApplied.map((g) => runButton(g, "full", "Sync " + gameLabel(g) + " now"))));
  }

  // ── Review ──
  async function reviewSection() {
    const { data, error } = await sb.from("review").select("*").order("game").order("issue");
    if (error) throw error;
    return h("section", { class: "stack" },
      h("p", { class: "muted" }, "Things the last sync couldn't decide on its own. Most are just for information."),
      h("div", { class: "table-wrap" }, h("table", { class: "card-table" },
        h("thead", {}, h("tr", {}, ["Game", "Card", "Issue", "Detail", ""].map((t) => h("th", { scope: "col" }, t)))),
        h("tbody", {}, data.map((r) => h("tr", {},
          h("td", {}, gameLabel(r.game)), h("td", { class: "mono" }, r.reference), h("td", {}, r.issue), h("td", { class: "muted" }, r.detail),
          h("td", {}, h("button", { class: "btn", onClick: () => { prefill = { game: r.game, card_id: r.reference }; tab = "overrides"; show(); } }, "Fix with override"))))))));
  }

  // ── Syncs ──
  function runButton(game, mode, label) {
    return h("button", { class: "btn btn-accent", onClick: async (e) => {
      const b = e.currentTarget; b.disabled = true;
      const { error } = await sb.rpc("admin_run_sync", { p_game: game, p_mode: mode });
      if (error) { toast("Couldn't start: " + explain(error), "err"); b.disabled = false; return; }
      toast(gameLabel(game) + " sync started — results appear below in a minute");
      setTimeout(() => { if (tab === "syncs") show(); }, 4000);
    } }, label);
  }
  async function syncsSection() {
    const { data, error } = await sb.from("sync_runs").select("*").order("id", { ascending: false }).limit(20);
    if (error) throw error;
    const running = data.some((r) => r.status === "running");
    if (running) setTimeout(() => { if (tab === "syncs" && document.body.contains(root)) show(); }, 8000);
    const result = (r) => {
      if (r.status !== "done") return r.message || r.status;
      const s = r.stats || {};
      const parts = [s.new_cards && fmt(s.new_cards) + " new cards", s.new_alt_arts && fmt(s.new_alt_arts) + " new alt arts",
                     s.pending && fmt(s.pending) + " waiting", s.removed && fmt(s.removed) + " removed"].filter(Boolean);
      return parts.join(" · ") || "no changes";
    };
    return h("section", { class: "stack" },
      h("div", { class: "sync-cards" }, ALL_GAMES.map((g) =>
        h("div", { class: "panel stack-tight" },
          h("span", { class: "strong" }, g.label, !g.visible && h("span", { class: "badge" }, "hidden")),
          g.note && h("span", { class: "muted small" }, g.note),
          h("div", { class: "row wrap" }, g.id === "digimon"
            ? [runButton("digimon", "weekly", "Check recent sets"), runButton("digimon", "full", "Full check")]
            : runButton(g.id, "full", "Sync now"))))),
      h("div", { class: "table-wrap" }, h("table", { class: "card-table" },
        h("thead", {}, h("tr", {}, ["Run", "Game", "Type", "Started (your time)", "Result"].map((t) => h("th", { scope: "col" }, t)))),
        h("tbody", {}, data.map((r) => h("tr", {},
          h("td", { class: "mono" }, "#" + r.id), h("td", { class: "strong" }, gameLabel(r.game)), h("td", {}, r.mode),
          h("td", { class: "mono muted" }, when(r.started_at)),
          h("td", {}, h("span", { class: "badge status-" + r.status }, r.status), " ", result(r))))))));
  }

  // ── Games: which games the dashboard shows (for everyone), their names, colors and order ──
  let iconPickerFor = null;
  async function gamesSection() {
    const { data, error } = await sb.from("games").select("id,name,sort_order,color,visible,set_grouping,icon,icon_url").order("sort_order");
    if (error) {
      if (/visible|color|set_grouping|icon/.test(error.message || "")) return h("p", { class: "muted" }, "Run games_icons.sql in Supabase first, then reload.");
      throw error;
    }
    const after = async (message) => {
      await loadGames();
      await loadProgress();            // redraws the menu and Home with the new list
      toast(message);
      show();
    };
    const save = async (id, change, message) => {
      const { error: e } = await sb.from("games").update(change).eq("id", id);
      if (e) { toast("Not saved: " + explain(e), "err"); return; }
      await after(message);
    };
    const move = async (i, dir) => {
      const order = data.map((g) => g.id);
      [order[i], order[i + dir]] = [order[i + dir], order[i]];
      for (let k = 0; k < order.length; k++) {
        const { error: e } = await sb.from("games").update({ sort_order: k + 1 }).eq("id", order[k]);
        if (e) { toast("Not saved: " + explain(e), "err"); return; }
      }
      await after("Order saved");
    };
    return h("section", { class: "stack" },
      h("p", { class: "muted" }, "Hidden games disappear from the menu, Home, the changelog and their pages, for everyone. "
        + "Their cards, your owned marks and their syncs are kept, so showing a game again brings everything back."),
      data.map((g, i) => {
        const name = h("input", { class: "input slim", value: g.name, "aria-label": "Name of " + g.id });
        name.addEventListener("change", () => name.value.trim() && save(g.id, { name: name.value.trim() }, "Name saved"));
        const color = h("input", { type: "color", class: "color-input", value: g.color || gameMeta(g.id).color, "aria-label": "Color of " + g.name,
                                   title: "Default color (each viewer can still pick their own in Settings)" });
        color.addEventListener("change", () => save(g.id, { color: color.value }, "Color saved"));
        const grouping = h("select", { class: "input slim", "aria-label": "How " + g.name + "'s sets are grouped", title: "How the set menu groups this game's sets" },
          h("option", { value: "code", selected: (g.set_grouping || "code") === "code" }, "Sets by code letters"),
          h("option", { value: "series", selected: g.set_grouping === "series" }, "Sets by series"));
        grouping.addEventListener("change", () => save(g.id, { set_grouping: grouping.value }, "Set menu grouping saved"));
        const iconBtn = h("button", { class: "btn icon-pick" + (iconPickerFor === g.id ? " on" : ""), "aria-label": "Icon of " + g.name,
                                      "aria-expanded": String(iconPickerFor === g.id), title: "Choose an icon",
                                      onClick: () => { iconPickerFor = iconPickerFor === g.id ? null : g.id; show(); } },
          gameIcon({ id: g.id, icon: g.icon, iconUrl: g.icon_url }, g.color || gameMeta(g.id).color, 20));
        return h("div", { class: "admin-row" + (g.visible ? "" : " is-hidden") },
          h("span", { class: "mono w-id" }, g.id), iconBtn, name, color, grouping,
          h("span", { class: "grow muted small" }, g.visible ? "shown on the dashboard" : "hidden"),
          h("button", { class: "btn", disabled: i === 0, "aria-label": "Move " + g.name + " up", onClick: () => move(i, -1) }, "↑"),
          h("button", { class: "btn", disabled: i === data.length - 1, "aria-label": "Move " + g.name + " down", onClick: () => move(i, 1) }, "↓"),
          h("button", { class: g.visible ? "btn" : "btn btn-accent",
                        onClick: () => save(g.id, { visible: !g.visible }, g.name + (g.visible ? " hidden" : " shown on the dashboard")) },
            g.visible ? "Hide" : "Show"));
      }).flatMap((rowEl, i) => (iconPickerFor === data[i].id ? [rowEl, iconPicker(data[i])] : [rowEl])),
      h("p", { class: "muted small" }, "A new game appears here, hidden, once its setup has run. Sync it and check it, then press Show."));
  }

  // the symbol grid + your own picture, for one game
  function iconPicker(g) {
    const color = g.color || gameMeta(g.id).color;
    const choose = async (change, message) => {
      const { error: e } = await sb.from("games").update(change).eq("id", g.id);
      if (e) { toast("Not saved: " + explain(e), "err"); return; }
      await loadGames(); await loadProgress(); toast(message); show();
    };
    const removeFile = (url) => {
      const path = String(url || "").split("/game-icons/")[1];
      if (path) sb.storage.from("game-icons").remove([decodeURIComponent(path.split("?")[0])]).catch(() => {});
    };
    const file = h("input", { type: "file", accept: "image/png,image/svg+xml,image/webp,image/jpeg", class: "visually-hidden",
                              "aria-label": "Upload a picture for " + g.name });
    file.addEventListener("change", async () => {
      const f = file.files && file.files[0];
      if (!f) return;
      if (f.size > 256 * 1024) { toast("That picture is over 256 KB — please use a smaller one.", "err"); return; }
      const ext = { "image/png": "png", "image/svg+xml": "svg", "image/webp": "webp", "image/jpeg": "jpg" }[f.type];
      if (!ext) { toast("Please use a PNG, SVG, WebP or JPEG picture.", "err"); return; }
      const path = g.id + "-" + Date.now() + "." + ext;
      const { error: e } = await sb.storage.from("game-icons").upload(path, f, { contentType: f.type, cacheControl: "31536000", upsert: false });
      if (e) { toast("Upload failed: " + explain(e), "err"); return; }
      const url = sb.storage.from("game-icons").getPublicUrl(path).data.publicUrl;
      removeFile(g.icon_url);
      await choose({ icon_url: url }, "Picture saved for " + g.name);
    });
    return h("div", { class: "panel icon-picker stack-tight" },
      h("span", { class: "muted small" }, "Symbol for " + g.name + (g.icon_url ? " (used only if your picture can't load)" : "") + ":"),
      h("div", { class: "icon-grid", role: "group", "aria-label": "Symbols" }, ICON_CHOICES.map((name) =>
        h("button", { class: "btn icon-choice" + ((g.icon || "") === name ? " on" : ""), title: name, "aria-label": name,
                      "aria-pressed": String((g.icon || "") === name), onClick: () => choose({ icon: name }, "Symbol saved") },
          gameIcon({ id: "", icon: name }, color, 22)))),
      h("div", { class: "row wrap" },
        h("button", { class: "btn", onClick: () => file.click() }, g.icon_url ? "Replace picture…" : "Upload your own picture…"),
        g.icon_url && h("button", { class: "btn", onClick: () => { removeFile(g.icon_url); choose({ icon_url: "" }, "Picture removed — the symbol is used again"); } },
          "Remove picture"),
        h("span", { class: "muted small" }, "PNG, SVG, WebP or JPEG · up to 256 KB · square works best"),
        file));
  }

  // ── Restore points ──
  async function restoreSection() {
    const { data, error } = await sb.from("owned_snapshot_list").select("*").order("id", { ascending: false }).limit(60);
    if (error) throw error;
    return h("section", { class: "stack" },
      h("p", { class: "muted" }, "Your owned cards are saved before every sync and bulk change. Restoring saves your current state first, so it can be undone too."),
      ...data.map((s) => h("div", { class: "admin-row" },
        h("span", { class: "strong w-game" }, gameLabel(s.game)),
        h("span", { class: "grow" }, s.reason),
        h("span", { class: "mono muted" }, when(s.at)),
        h("span", { class: "mono w-count" }, fmt(s.owned_count) + " owned"),
        h("button", { class: "btn", onClick: async () => {
          if (!confirm("Restore " + gameLabel(s.game) + " to " + fmt(s.owned_count) + " owned cards from " + when(s.at) + "?\nYour current state is saved first.")) return;
          const { data: res, error: e } = await sb.rpc("restore_owned", { p_snapshot_id: s.id });
          if (e) { toast("Couldn't restore: " + explain(e), "err"); return; }
          await refreshGame(s.game, { fresh: true }); loadProgress().catch(() => {});
          toast("Restored: " + (res ? res.added + " added, " + res.removed + " removed" : "done"));
          show();
        } }, "Restore…"))));
  }

  // ── Overrides ──
  async function overridesSection() {
    const { data, error } = await sb.from("overrides").select("*").order("id", { ascending: false });
    if (error) throw error;
    const game = select(ALL_GAMES.map((g) => [g.id, g.label]), (prefill && prefill.game) || "digimon");
    const card = h("input", { class: "input slim", placeholder: "e.g. BT1-010", value: (prefill && prefill.card_id) || "", "aria-label": "Card ID" });
    const field = select(FIELDS.map((f) => [f, f]), (prefill && prefill.field) || "Card Name");
    const value = h("input", { class: "input slim", "aria-label": "Value", placeholder: "new value, or Yes / No" });
    const note = h("input", { class: "input slim", "aria-label": "Note", placeholder: "why (optional)" });
    prefill = null;
    const add = async () => {
      if (!(card.value || "").trim()) { toast("Enter a card ID", "err"); return; }
      const { error: e } = await sb.from("overrides").insert({ game: game.value, card_id: (card.value || "").trim(), field: field.value, value: (value.value || "").trim(), note: (note.value || "").trim() });
      if (e) { toast("Not saved: " + explain(e), "err"); return; }
      toast("Override saved — applied at the next " + gameLabel(game.value) + " sync"); show();
    };
    return h("section", { class: "stack" },
      h("p", { class: "muted" }, "Permanent corrections the sync always applies. Exclude = Yes removes a card; Keep = Yes keeps it if the source drops it; Hidden = Yes / No."),
      h("div", { class: "panel form-grid" },
        label("Game", game), label("Card ID", card), label("Field", field), label("Value", value), label("Note", note),
        h("button", { class: "btn btn-primary", onClick: add }, "Add override")),
      data.length > 0 && h("div", { class: "stack" }, data.map((o) => h("div", { class: "admin-row" },
        h("span", { class: "strong w-game" }, gameLabel(o.game)), h("span", { class: "mono w-id" }, o.card_id),
        h("span", { class: "grow" }, h("span", { class: "strong" }, o.field + " = "), o.value, o.note && h("span", { class: "muted" }, " · " + o.note)),
        h("button", { class: "btn btn-icon danger", "aria-label": "Delete override", onClick: async () => {
          if (!confirm("Delete this override? The source's value returns at the next sync.")) return;
          const { error: e } = await sb.from("overrides").delete().eq("id", o.id);
          if (e) toast(explain(e), "err"); else { toast("Override deleted"); show(); }
        } }, "✕")))));
  }

  // ── Add a card ──
  async function manualSection() {
    const { data, error } = await sb.from("manual_cards").select("*").order("game");
    if (error) throw error;
    const game = select(ALL_GAMES.map((g) => [g.id, g.label]), "digimon");
    const f = Object.fromEntries(["card_id", "card_number", "variant", "set_code", "name", "rarity", "image_url"].map((k) => [k, h("input", { class: "input slim", "aria-label": k })]));
    f.card_number.placeholder = "same as ID"; f.variant.placeholder = "Base"; f.image_url.placeholder = "optional";
    const hidden = h("input", { type: "checkbox" });
    const add = async () => {
      if (!(f.card_id.value || "").trim() || !(f.name.value || "").trim()) { toast("Card ID and name are needed", "err"); return; }
      const row = { game: game.value, hidden: !!hidden.checked };
      for (const [k, el] of Object.entries(f)) row[k] = (el.value || "").trim();
      const { error: e } = await sb.from("manual_cards").insert(row);
      if (e) { toast("Not saved: " + explain(e), "err"); return; }
      toast("Card saved — it appears after the next " + gameLabel(game.value) + " sync"); show();
    };
    return h("section", { class: "stack" },
      h("p", { class: "muted" }, "For a card no source lists yet. If a source starts listing it, Review tells you so you can delete your copy."),
      h("div", { class: "panel form-grid" },
        label("Game", game), label("Card ID", f.card_id), label("Card number", f.card_number), label("Variant", f.variant),
        label("Set code", f.set_code), label("Name", f.name), label("Rarity", f.rarity), label("Image link", f.image_url),
        h("label", { class: "row small" }, hidden, "Hidden (not counted)"),
        h("button", { class: "btn btn-primary", onClick: add }, "Add card")),
      data.length > 0 && h("div", { class: "stack" }, data.map((m) => h("div", { class: "admin-row" },
        h("span", { class: "strong w-game" }, gameLabel(m.game)), h("span", { class: "mono w-id" }, m.card_id),
        h("span", { class: "grow" }, m.name, h("span", { class: "muted" }, " · " + [m.set_code, m.rarity, m.variant].filter(Boolean).join(" · "))),
        h("button", { class: "btn btn-icon danger", "aria-label": "Delete card", onClick: async () => {
          if (!confirm("Delete " + m.card_id + "? It disappears at the next sync.")) return;
          const { error: e } = await sb.from("manual_cards").delete().match({ game: m.game, card_id: m.card_id });
          if (e) toast(explain(e), "err"); else { toast("Deleted"); show(); }
        } }, "✕")))));
  }

  // ── Set menu: which sets share a group in the set menus ──
  let menuGame = "digimon";
  async function setMenuSection() {
    const [sets, data, excludedRes] = await Promise.all([loadSets(menuGame), loadGame(menuGame),
      sb.from("excluded_sets").select("*").eq("game", menuGame).order("set_code")]);
    const excluded = excludedRes.error ? [] : excludedRes.data;
    const withCards = sets.filter((s) => data.cards.some((c) => c.set === s.code));
    const saved = (state.settings.setGroups || {})[menuGame] || {};
    const codes = { ...(saved.codes || {}) }, names = { ...(saved.names || {}) };
    const preview = h("div", { class: "panel menu-preview" });
    const namesEl = h("div", { class: "stack" });

    const drawPreview = () => {
      const by = gameMeta(menuGame).grouping;
      const tree = groupSets(withCards, { codes, names }, by);
      preview.replaceChildren(h("span", { class: "eyebrow" }, "The menu will look like this"),
        ...tree.map((n) => n.type === "item" ? h("div", { class: "mono small" }, n.label)
          : h("div", { class: "small" }, h("span", { class: "strong" }, "▸ " + n.label), h("div", { class: "muted mono" }, n.items.map((i) => i.code).join(", ")))));
      const keys = tree.filter((n) => n.type === "group").map((n) => n.key);
      namesEl.replaceChildren(...keys.map((k) => {
        const auto = (() => { const m = withCards.filter((x) => (codes[x.code] || autoGroup(x, by)).toUpperCase() === k);
                              const kinds = [...new Set(m.map((x) => x.set_group).filter(Boolean))];
                              return kinds.length === 1 ? (kinds[0].toUpperCase() === k ? kinds[0] : kinds[0] + " · " + k) : k; })();
        const input = h("input", { class: "input slim", value: names[k] || "", placeholder: auto, "aria-label": "Name of group " + k });
        input.addEventListener("input", () => { if (input.value.trim()) names[k] = input.value.trim(); else delete names[k]; drawPreview(); });
        return h("label", { class: "row wrap" }, h("span", { class: "mono w-id" }, k), input);
      }));
    };

    const rows = withCards.map((st) => {
      const autoOf = autoGroup(st, gameMeta(menuGame).grouping);
      const input = h("input", { class: "input slim group-input", value: codes[st.code] || "", placeholder: autoOf, "aria-label": "Group for " + st.code });
      input.addEventListener("input", () => {
        const v = input.value.trim().toUpperCase();
        if (v && v !== autoOf) codes[st.code] = v; else delete codes[st.code];
        drawPreview();
      });
      const prints = data.prints.filter((p) => p.set === st.code);
      const owned = prints.filter((p) => p.owned).length;
      const exclude = h("button", { class: "btn btn-danger", onClick: async () => {
        const reason = prompt("Exclude " + st.code + " · " + st.name + " from the dashboard?\n"
          + prints.length + " prints will be removed" + (owned ? " (" + owned + " owned — saved in a restore point first)" : "")
          + ", and the sync will skip this set from now on.\n\nReason:", "Digital-only set — not printed");
        if (reason === null) return;
        const { data: n, error: e } = await sb.rpc("exclude_set", { p_game: menuGame, p_set: st.code, p_reason: reason || "Not a printed set" });
        if (e) { toast("Not done: " + explain(e), "err"); return; }
        await refreshGame(menuGame, { fresh: true }); loadProgress().catch(() => {});
        toast(st.code + " excluded — " + n + " prints removed"); show();
      } }, "Exclude");
      // the set's name: saved when you press Enter or click away (the sync never overwrites it)
      const nameBox = h("input", { class: "input slim set-name-input", value: st.name, "aria-label": "Name of set " + st.code });
      const saveName = async () => {
        const v = (nameBox.value || "").trim();
        if (!v) { nameBox.value = st.name; toast("A set needs a name", "err"); return; }
        if (v === st.name) return;
        const { error: e } = await sb.from("sets").update({ name: v }).eq("game", menuGame).eq("code", st.code);
        if (e) { toast("Not saved: " + explain(e), "err"); nameBox.value = st.name; return; }
        st.name = v;                                      // the loaded copy, so every page shows the new name
        drawPreview(); toast(st.code + " renamed to “" + v + "”");
      };
      nameBox.addEventListener("change", saveName);
      nameBox.addEventListener("keydown", (ev) => { if (ev.key === "Enter") nameBox.blur(); if (ev.key === "Escape") { nameBox.value = st.name; nameBox.blur(); } });
      // release date: cards of a set stay "upcoming" until this day. Yours wins over the sync's; empty = the sync decides.
      const dateBox = h("input", { type: "date", class: "input slim date-input", value: st.release_date || "",
                                   "aria-label": "Release date of " + st.code, title: st.release_date_locked ? "Set by you" : "From the sync — change it to set your own" });
      dateBox.addEventListener("change", async () => {
        const v = dateBox.value || null;
        const { error: e } = await sb.from("sets").update({ release_date: v, release_date_locked: !!v }).eq("game", menuGame).eq("code", st.code);
        if (e) { toast("Not saved: " + explain(e), "err"); dateBox.value = st.release_date || ""; return; }
        st.release_date = v; st.release_date_locked = !!v;
        toast(v ? st.code + " releases " + v + " — its cards follow at the next sync" : st.code + ": the sync sets the date again");
      });
      return h("div", { class: "admin-row" }, h("span", { class: "mono w-id" }, st.code), nameBox, h("span", { class: "muted small" }, "group"), input,
        h("span", { class: "muted small" }, "release"), dateBox, exclude);
    });
    const excludedBox = excluded.length ? h("section", { class: "panel stack-tight" },
      h("span", { class: "eyebrow" }, "Excluded sets · the sync skips these"),
      excluded.map((x) => h("div", { class: "admin-row" }, h("span", { class: "mono w-id" }, x.set_code), h("span", { class: "grow muted" }, x.reason),
        h("button", { class: "btn", onClick: async () => {
          if (!confirm("Bring " + x.set_code + " back? Its cards return at the next " + gameLabel(menuGame) + " sync.")) return;
          const { error: e } = await sb.rpc("include_set", { p_game: menuGame, p_set: x.set_code });
          if (e) { toast(explain(e), "err"); return; }
          toast(x.set_code + " will return at the next sync"); show();
        } }, "Bring back")))) : null;

    const save = async (value, message) => {
      try { await saveSettings({ setGroups: { ...(state.settings.setGroups || {}), [menuGame]: value } }); toast(message); show(); }
      catch (err) { toast("Not saved: " + explain(err), "err"); }
    };
    drawPreview();
    return h("section", { class: "stack" },
      h("div", { class: "row wrap" },
        h("div", { class: "segmented", role: "group", "aria-label": "Game" }, ALL_GAMES.map((g) =>
          h("button", { type: "button", class: g.id === menuGame ? "on" : "", "aria-pressed": String(g.id === menuGame), onClick: () => { menuGame = g.id; show(); } }, g.label))),
        h("span", { class: "spacer" }),
        h("button", { class: "btn", onClick: () => save({}, "Back to automatic groups") }, "Reset to automatic"),
        h("button", { class: "btn btn-primary", onClick: () => save({ codes, names }, "Set menu saved") }, "Save")),
      excludedBox,
      h("p", { class: "muted" }, "Sets starting with the same letters share a group automatically (BT1, BT2… → BT); a group with one set stays a single entry. "
        + "Type a different group to move a set, or leave it empty for automatic. Set names save as soon as you press Enter. "
        + "A set's cards stay hidden as upcoming until its release date; a date you type is kept, clear it to let the sync decide."),
      h("div", { class: "setmenu-cols" },
        h("div", { class: "stack grow" }, ...rows),
        h("div", { class: "stack setmenu-side" }, preview, h("div", { class: "panel stack" }, h("span", { class: "eyebrow" }, "Group names"),
          h("p", { class: "muted small" }, "Leave empty to use the automatic name."), namesEl))));
  }

  // ── Image check: which card image links don't work ──
  let imgGame = "digimon", imgSet = "", running = null;
  async function imagesSection() {
    const [sets, data] = await Promise.all([loadSets(imgGame), loadGame(imgGame)]);
    const withCards = sets.filter((s) => data.prints.some((p) => p.set === s.code));
    const setSel = select([["", "All sets"], ...withCards.map((s) => [s.code, s.code + " · " + s.name])], imgSet);
    setSel.addEventListener("change", () => { imgSet = setSel.value; drawCount(); });
    const countEl = h("span", { class: "muted small" });
    const chosen = () => data.prints.filter((p) => !imgSet || p.set === imgSet);
    const drawCount = () => { const n = chosen().length; countEl.textContent = fmt(n) + " images · about " + Math.max(1, Math.round(n / 25)) + "s"; };
    const progress = createProgress();
    const resultEl = h("div", { class: "stack" });
    const startBtn = h("button", { class: "btn btn-primary", onClick: start }, "Check images");
    const stopBtn = h("button", { class: "btn", hidden: true, onClick: () => { if (running) running.cancelled = true; } }, "Stop");

    async function start() {
      const list = chosen();
      if (!list.length) return;
      running = { cancelled: false };
      const me = running;
      startBtn.disabled = true; stopBtn.hidden = false; resultEl.replaceChildren();
      progress.set(0, list.length, "Checking images");
      const r = await checkImages(list, { load: browserLoader, proxied, concurrency: 8,
        onProgress: (d, t) => progress.set(d, t, "Checking images"), isCancelled: () => me.cancelled });
      startBtn.disabled = false; stopBtn.hidden = true;
      progress.finish(r.cancelled ? "Stopped after " + fmt(r.checked) + " images" : "Done — " + fmt(r.checked) + " images checked");
      drawResult(r);
    }

    function drawResult(r) {
      const bad = [...r.broken.map((p) => ({ p, why: "doesn't load" })), ...r.missing.map((p) => ({ p, why: "no image link" }))];
      resultEl.replaceChildren(
        h("div", { class: "row wrap" },
          h("span", { class: "badge status-done" }, fmt(r.ok + r.viaProxy) + " working"),
          r.viaProxy > 0 && h("span", { class: "muted small" }, "(" + fmt(r.viaProxy) + " only through your image function — normal for Gundam)"),
          h("span", { class: "badge " + (bad.length ? "status-failed" : "") }, fmt(bad.length) + " broken")),
        bad.length === 0
          ? h("p", { class: "muted" }, "Every image in this check works.")
          : h("p", { class: "muted small" }, "Fix one by giving it a working image link (an Image URL override), or wait: a source often fixes its own links within a week."),
        ...bad.map(({ p, why }) => h("div", { class: "admin-row" },
          h("span", { class: "mono w-id" }, p.id),
          h("span", { class: "grow" }, p.name, h("span", { class: "muted" }, " · " + p.variant + " · " + why)),
          p.image && h("a", { href: p.image, target: "_blank", rel: "noopener", class: "small" }, "open link ↗"),
          h("button", { class: "btn", onClick: () => { prefill = { game: imgGame, card_id: p.id, field: "Image URL" }; tab = "overrides"; show(); } }, "Fix with override"))));
    }

    drawCount();
    return h("section", { class: "stack" },
      h("p", { class: "muted" }, "Tries every image the way the dashboard shows it — straight from the card site, then through your image function — and lists the ones that fail both. It runs in this browser tab, so keep it open until it finishes."),
      h("div", { class: "panel row wrap" },
        h("div", { class: "segmented", role: "group", "aria-label": "Game" }, ALL_GAMES.map((g) =>
          h("button", { type: "button", class: g.id === imgGame ? "on" : "", "aria-pressed": String(g.id === imgGame),
                        onClick: () => { if (running && !running.cancelled && startBtn.disabled) return; imgGame = g.id; imgSet = ""; show(); } }, g.label))),
        setSel, countEl, h("span", { class: "spacer" }), stopBtn, startBtn),
      progress.el, resultEl);
  }

  const SECTIONS = { games: gamesSection, images: imagesSection, setmenu: setMenuSection, pending: pendingSection, review: reviewSection, syncs: syncsSection, restore: restoreSection, overrides: overridesSection, manual: manualSection };
  refreshCounts().then(show).catch((err) => body.replaceChildren(errorBox(explain(err), () => location.reload())));
  return { el: root, update() {} };
}

function select(options, value) {
  return h("select", { class: "input slim" }, options.map(([v, t]) => h("option", { value: v, selected: v === value }, t)));
}
function label(text, control) { return h("label", { class: "field" }, text, control); }
