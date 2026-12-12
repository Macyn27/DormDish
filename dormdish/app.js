/* Dorm Dish – recipe engine + page logic.
   Recipes come from TheMealDB (free test key "1"). It only filters by ONE
   ingredient at a time, so we query each of the student's ingredients,
   merge/rank the results ourselves, then apply kitchen / time / diet checks. */
(() => {
"use strict";
const API = "https://www.themealdb.com/api/json/v1/1/";
const $ = (s, el = document) => el.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const getJSON = async p => { const r = await fetch(API + p); if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); };
const LABEL = { full: "Full kitchen", burner: "Hot plate / burner", microwave: "Microwave", none: "No cook" };

/* ---------- saved recipes (localStorage) ---------- */
const store = {
  all() { try { return JSON.parse(localStorage.getItem("dd_saved")) || []; } catch { return []; } },
  put(list) { try { localStorage.setItem("dd_saved", JSON.stringify(list)); } catch {} },
  has(id) { return this.all().some(r => r.id === id); },
  toggle(r) { const l = this.all(); const i = l.findIndex(x => x.id === r.id); i >= 0 ? l.splice(i, 1) : l.unshift(r); this.put(l); return i < 0; },
  remove(id) { this.put(this.all().filter(r => r.id !== id)); }
};

/* ---------- ingredient matching ---------- */
const sing = w => w.replace(/ies$/, "y").replace(/(oes|ses|xes|ches|shes)$/, m => m.slice(0, -2)).replace(/([^su])s$/, "$1");
const norm = s => sing(String(s).toLowerCase().trim().replace(/\s+/g, " "));
const STAPLE = /^(sea |flaky sea )?salt$|^(black |white |ground )?pepper$|^water$|^(olive |vegetable |sunflower |cooking |canola )?oil$/;

async function ingredientNames() {
  try { const c = JSON.parse(sessionStorage.getItem("dd_ing")); if (c) return c; } catch {}
  const n = (await getJSON("list.php?i=list")).meals.map(m => m.strIngredient);
  try { sessionStorage.setItem("dd_ing", JSON.stringify(n)); } catch {}
  return n;
}

function canonical(u, names) {
  const all = names.map(n => [n, norm(n)]);
  const exact = all.filter(x => x[1] === u);
  if (exact.length) return exact.map(x => x[0]);
  return all.filter(x => x[1].includes(u)).sort((a, b) => a[1].length - b[1].length).slice(0, 3).map(x => x[0]);
}

async function candidates(ings) {
  const names = await ingredientNames(), votes = new Map(), unknown = [];
  await Promise.all(ings.map(async u => {
    const cn = canonical(norm(u), names);
    if (!cn.length) { unknown.push(u); return; }
    const lists = await Promise.all(cn.map(n =>
      getJSON("filter.php?i=" + encodeURIComponent(n.replace(/ /g, "_"))).then(d => d.meals || []).catch(() => [])));
    new Set(lists.flat().map(m => m.idMeal)).forEach(id => votes.set(id, (votes.get(id) || 0) + 1));
  }));
  return { ids: [...votes].sort((a, b) => b[1] - a[1]).slice(0, 40).map(x => x[0]), unknown };
}

/* ---------- turn an API meal into our recipe shape ---------- */
function parse(m, ings) {
  const items = [];
  for (let i = 1; i <= 20; i++) {
    const n = (m["strIngredient" + i] || "").trim();
    if (n) items.push({ name: n, measure: (m["strMeasure" + i] || "").trim() });
  }
  const want = ings.map(norm), matched = new Set();
  items.forEach(it => {
    const l = norm(it.name); it.staple = STAPLE.test(l); it.have = false;
    want.forEach((u, k) => { if (l.includes(u) || (l.length > 2 && u.includes(l))) { it.have = true; matched.add(ings[k]); } });
  });
  const raw = m.strInstructions || "", text = raw.toLowerCase();

  const oven = /\b(oven|bake|baked|baking|roast|roasted|grill|grilled|broil|preheat|barbecue|bbq)\b/.test(text);
  const stove = /\b(fry|frying|fried|saut[eé]|sauteed|boil|boiled|simmer|saucepan|skillet|wok|hob|stove|pot|pan|steam|sear)\b/.test(text);
  const kitchen = oven ? "full" : stove ? "burner" : /microwave/.test(text) ? "microwave" : "none";

  let mins = 0;
  for (const x of text.matchAll(/(\d+)(?:\s*(?:-|–|to)\s*\d+)?\s*(hours?|hrs?|minutes?|mins?)\b/g)) mins += +x[1] * (/^h/.test(x[2]) ? 60 : 1);
  if (/overnight/.test(text)) mins += 480;
  const time = mins ? Math.min(Math.round((10 + mins) / 5) * 5, 600) : 20;

  let steps = raw.split(/\r?\n+/).map(s => s.trim().replace(/^\d+[.)]\s*/, "")).filter(s => s && !/^(step\s*)?\d+[.)]?$/i.test(s));
  if (steps.length <= 2) steps = raw.split(/(?<=\.)\s+(?=[A-Z])/).map(s => s.trim()).filter(Boolean);

  return {
    id: m.idMeal, name: m.strMeal, category: m.strCategory || "", area: m.strArea || "", thumb: m.strMealThumb || "",
    source: /^https?:/.test(m.strSource || "") ? m.strSource : "", items, steps, kitchen, time,
    matched: [...matched], missing: items.filter(i => !i.have && !i.staple).map(i => i.name),
    ingText: items.map(i => i.name).join(" ; ").toLowerCase(), cat: (m.strCategory || "").toLowerCase()
  };
}

/* ---------- filters (automatic ingredient-list checks – not a substitute for reading labels) ---------- */
const MEAT = /\b(chicken|beef|pork|lamb|mutton|bacon|ham|sausages?|chorizo|salami|prosciutto|turkey|duck|veal|venison|goat|steak|mince|fish|salmon|tuna|cod|haddock|prawns?|shrimps?|anchov\w*|mackerel|sardines?|squid|crab|lobster|mussels?|clams?|oysters?|gelatin\w*|lard|suet|oxtail|brisket|ribs?|meat\w*|worcestershire|trout|herring|scallops?|octopus|eel|liver)\b/;
const DAIRY = /(?<!coconut |almond |soy |soya |oat |peanut |cocoa |shea )\b(milk|cream|butter|ghee)\b(?! beans?)|\b(cheese|cheddar|parmesan|mozzarella|feta|yogh?urt|paneer|halloumi|mascarpone|ricotta|gruy[eè]re|custard|buttermilk|cr[eè]me fra[iî]che|parmigiano|pecorino|brie|camembert|gouda|emmental|stilton|quark|whey)\b/;
const ANIMAL = /\b(eggs?|honey|mayonnaise|mayo|yolks?)\b/;
const GLUTEN = /\b(flour|bread\w*|pasta|spaghetti|noodles?|couscous|barley|soy sauce|wheat|tortillas?|pastry|filo|phyllo|biscuits?|bulgur|lasagn\w+|macaroni|tagliatelle|penne|fusilli|linguine|rigatoni|fettuccine|orzo|semolina|pitta|pita|naan|baguette|ciabatta|rye|seitan|stuffing|digestive|crackers?|panko|beer|ale|stout|shortcrust|dumpling\w*|gnocchi|ravioli|udon|ramen|soba)\b/;
const NUTS = /\b(peanuts?|almonds?|walnuts?|cashews?|pistachios?|hazelnuts?|pecans?|macadamias?|pine nuts?|brazil nuts?|nuts?|praline|marzipan|satay|nutella)\b/;

function dietOk(r, diets) {
  const t = r.ingText, meat = MEAT.test(t) || /^(beef|chicken|lamb|pork|seafood|goat)$/.test(r.cat);
  return diets.every(d => ({
    "vegetarian": !meat,
    "vegan": !meat && !DAIRY.test(t) && !ANIMAL.test(t),
    "gluten-free": !GLUTEN.test(t),
    "dairy-free": !DAIRY.test(t),
    "nut-free": !NUTS.test(t)
  }[d] ?? true));
}

function equipOk(kitchen, eq) {
  if (!eq.length || eq.includes("full-kitchen")) return true;
  const ok = new Set(["none"]);
  if (eq.includes("microwave")) ok.add("microwave");
  if (eq.includes("hotplate")) ok.add("burner");
  return ok.has(kitchen);
}

/* ---------- main entry: student's situation -> recipes ---------- */
async function generate(s) {
  const { ids, unknown } = await candidates(s.ings);
  const meals = (await Promise.all(ids.map(id => getJSON("lookup.php?i=" + id).then(d => d.meals && d.meals[0]).catch(() => null)))).filter(Boolean);
  const rs = meals.map(m => parse(m, s.ings)).filter(r => r.matched.length && dietOk(r, s.diet))
    .sort((a, b) => b.matched.length - a.matched.length || a.missing.length - b.missing.length);
  const strict = rs.filter(r => equipOk(r.kitchen, s.eq) && (!s.time || r.time <= s.time));
  return { results: (strict.length ? strict : rs).slice(0, 12), relaxed: !strict.length && rs.length > 0, unknown };
}

/* ---------- rendering ---------- */
const blurb = (r, mode) => mode === "saved"
  ? "Key ingredients: " + esc(r.items.slice(0, 5).map(i => i.name).join(", "))
  : `Uses your <b>${esc(r.matched.join(", "))}</b>` + (r.missing.length ? `<br>You'd also need: ${esc(r.missing.slice(0, 6).join(", "))}${r.missing.length > 6 ? "…" : ""}` : "<br>You have everything!");

const card = (r, mode) => `<li class="recipe-card" data-id="${esc(r.id)}">
  <div class="recipe-meta"><span>~${r.time} mins</span><span>${LABEL[r.kitchen]}</span></div>
  <h2 class="recipe-name">${esc(r.name)}</h2>
  <p class="recipe-ingredients">${blurb(r, mode)}</p>
  <div class="recipe-actions"><button type="button" class="btn-view" data-act="view">View Recipe</button>
  ${mode === "saved" ? '<button type="button" class="btn-remove" data-act="remove">Remove</button>'
    : `<button type="button" class="btn-save" data-act="save">${store.has(r.id) ? "Saved ✓" : "Save"}</button>`}</div></li>`;

function showRecipe(r) {
  const d = $("#recipe-dialog");
  d.innerHTML = `<article class="dialog-body"><button type="button" class="dialog-close" aria-label="Close">×</button>
    <h2>${esc(r.name)}</h2>
    <p class="dialog-meta">~${r.time} mins (estimate) · ${LABEL[r.kitchen]}${r.category ? " · " + esc(r.category) : ""}${r.area ? " · " + esc(r.area) : ""}</p>
    ${r.thumb ? `<img src="${esc(r.thumb)}" alt="${esc(r.name)}" loading="lazy">` : ""}
    <h3>Ingredients</h3><ul class="dialog-ings">${r.items.map(i => `<li${i.have ? ' class="have"' : ""}>${esc((i.measure + " " + i.name).trim())}${i.have ? " ✓" : ""}</li>`).join("")}</ul>
    <h3>Steps</h3><ol>${r.steps.map(s => `<li>${esc(s)}</li>`).join("")}</ol>
    ${r.source ? `<p><a href="${esc(r.source)}" target="_blank" rel="noopener">Original recipe ↗</a></p>` : ""}</article>`;
  d.showModal();
}

function wireGrid(grid, lookup, mode, onRemove) {
  grid.addEventListener("click", e => {
    const b = e.target.closest("button[data-act]"); if (!b) return;
    const id = b.closest("li").dataset.id, r = lookup(id); if (!r) return;
    if (b.dataset.act === "view") showRecipe(r);
    else if (b.dataset.act === "save") b.textContent = store.toggle(r) ? "Saved ✓" : "Save";
    else if (b.dataset.act === "remove") { store.remove(id); onRemove(); }
  });
  const d = $("#recipe-dialog");
  d.addEventListener("click", e => { if (e.target === d || e.target.closest(".dialog-close")) d.close(); });
}

/* ---------- pages ---------- */
function initGenerator() {
  const form = $("#gen-form"), input = $("#ing-input"), list = $("#ing-chips"), hidden = $("#ing-hidden"), msg = $("#form-msg");
  let ings = [];
  const render = () => { list.innerHTML = ings.map((x, i) => `<li class="ing-chip">${esc(x)}<button type="button" data-i="${i}" aria-label="Remove ${esc(x)}">×</button></li>`).join(""); hidden.value = ings.join(","); };
  const add = () => {
    input.value.split(",").map(s => s.trim()).filter(Boolean).forEach(x => { if (!ings.some(y => y.toLowerCase() === x.toLowerCase())) ings.push(x); });
    input.value = ""; msg.textContent = ""; render();
  };
  $("#add-btn").addEventListener("click", add);
  input.addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); add(); } });
  list.addEventListener("click", e => { const b = e.target.closest("button"); if (b) { ings.splice(+b.dataset.i, 1); render(); } });
  form.addEventListener("submit", e => { add(); if (!ings.length) { e.preventDefault(); msg.textContent = "Add at least one ingredient first."; input.focus(); } });
  form.addEventListener("reset", () => { ings = []; setTimeout(render); });
  const p = new URLSearchParams(location.search);   // coming back from "Edit search"
  ings = (p.get("ing") || "").split(",").map(s => s.trim()).filter(Boolean); render();
  ["equipment", "time", "diet"].forEach(n => p.getAll(n).forEach(v => { const el = [...form.elements[n]].find(x => x.value === v); if (el) el.checked = true; }));
}

async function initResults() {
  const p = new URLSearchParams(location.search), status = $("#status"), grid = $("#grid"), notes = $("#notes");
  const s = { ings: (p.get("ing") || "").split(",").map(x => x.trim()).filter(Boolean), eq: p.getAll("equipment"), time: +p.get("time") || 0, diet: p.getAll("diet") };
  $("#edit-link").href = "recipe-generator.html" + location.search;
  $("#summary").textContent = s.ings.length ? "Ingredients: " + s.ings.join(", ") : "";
  if (!s.ings.length) { status.textContent = "You haven't added any ingredients yet."; return; }
  status.textContent = "Finding recipes that match your pantry…";
  try {
    const out = await generate(s), byId = new Map(out.results.map(r => [r.id, r]));
    status.textContent = out.results.length ? `Found ${out.results.length} recipe${out.results.length > 1 ? "s" : ""}.` : "No recipes matched. Try adding more ingredients or removing a diet filter.";
    const n = [];
    if (out.relaxed) n.push("Nothing fit your kitchen setup and time limit exactly, so these are the closest matches. Check the time and equipment on each card.");
    if (out.unknown.length) n.push(`We couldn't find recipes for: ${out.unknown.join(", ")}. Try a simpler name (e.g. "chicken" or "rice").`);
    if (s.diet.length) n.push("Dietary filters are automatic checks of the ingredient list. Always double-check labels, especially for allergies.");
    n.push("Times and equipment are estimated from each recipe's instructions.");
    notes.innerHTML = n.map(t => `<p class="notice">${esc(t)}</p>`).join("");
    grid.innerHTML = out.results.map(r => card(r, "results")).join("");
    wireGrid(grid, id => byId.get(id), "results");
  } catch (e) {
    status.textContent = "Couldn't reach the recipe database. Check your internet connection and try again.";
  }
}

function initSaved() {
  const grid = $("#grid"), empty = $("#empty"), q = $("#saved-search"), chips = [...document.querySelectorAll(".chip")];
  let kind = "all";
  const render = () => {
    const all = store.all(), term = q.value.trim().toLowerCase();
    chips[0].textContent = `All Saved (${all.length})`;
    const shown = all.filter(r => (kind === "all" || r.kitchen === kind) && (!term || (r.name + " " + r.items.map(i => i.name).join(" ")).toLowerCase().includes(term)));
    grid.innerHTML = shown.map(r => card(r, "saved")).join("");
    empty.hidden = shown.length > 0;
    empty.textContent = all.length ? "No saved recipes match that search or filter." : "Nothing saved yet. Generate some recipes and tap Save.";
  };
  chips.forEach(c => c.addEventListener("click", () => { kind = c.dataset.filter; chips.forEach(x => x.setAttribute("aria-pressed", x === c)); render(); }));
  q.addEventListener("input", render);
  wireGrid(grid, id => store.all().find(r => r.id === id), "saved", render);
  render();
}

function initFaq() {
  const q = $("#faq-search"), items = [...document.querySelectorAll(".faq-item")], none = $("#faq-none");
  const filter = () => {
    const t = q.value.trim().toLowerCase(); let n = 0;
    items.forEach(i => {
      const show = t
        ? i.textContent.toLowerCase().includes(t)
        : !i.hasAttribute("data-search-only");
      i.hidden = !show;
      n += show;
    });
    none.hidden = n > 0;
  };
  q.addEventListener("input", filter);
  filter();
}

window.DD = { generate, parse, dietOk, equipOk, norm };   // handy for testing in the console
document.addEventListener("DOMContentLoaded", () => {
  const page = document.body.dataset.page;
  ({ generator: initGenerator, results: initResults, saved: initSaved, faq: initFaq }[page] || (() => {}))();
});
})();
