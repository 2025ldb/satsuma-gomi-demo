const PAGE_SIZE = 40;

const FILTERS = ["燃やせるごみ", "資源ごみ", "不燃・粗大ごみ", "生ごみ", "直接持ち込み", "受け入れできない"];

const qInput = document.querySelector("#q");
const clearBtn = document.querySelector("#clear");
const filtersEl = document.querySelector("#filters");
const statusEl = document.querySelector("#status");
const resultsEl = document.querySelector("#results");

let items = [];
let activeCategory = "";
let shown = PAGE_SIZE;
let extraTerms = [];
let expandState = "idle";
let expandError = "";
let expandSeq = 0;
let expandTimer = 0;

const ALIASES = [
  ["ラジカセ", ["ラジオカセット"]],
  ["あきかん", ["空き缶", "缶"]],
  ["でんち", ["電池", "乾電池"]],
  ["あきびん", ["空きびん"]],
];

function hostedOnGitHub() {
  return location.hostname.endsWith("github.io");
}

function aliasTerms(query) {
  const key = keyOf(query);
  if (!key) return [];
  return ALIASES
    .filter(([from]) => key.includes(keyOf(from)))
    .flatMap(([, terms]) => terms);
}

function keyOf(value) {
  return value
    .normalize("NFKC")
    .replace(/[\u3041-\u3096]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) + 0x60))
    .toLowerCase()
    .replace(/[・･·.\s\u3000]/g, "");
}

function queryKeys(query) {
  const key = keyOf(query);
  if (!key) return [];
  const extra = aliasTerms(query).map((term) => keyOf(term));
  const fromGemini = extraTerms.map((term) => keyOf(term)).filter(Boolean);
  return [...new Set([key, ...extra, ...fromGemini])];
}

function esc(value) {
  return value.replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  }[ch]));
}

function highlight(name, query) {
  const shownName = name.normalize("NFKC");
  const words = [query, ...extraTerms].map((word) => word.normalize("NFKC")).filter(Boolean);
  for (const word of words) {
    const at = shownName.toLowerCase().indexOf(word.toLowerCase());
    if (at < 0) continue;
    return `${esc(shownName.slice(0, at))}<mark>${esc(shownName.slice(at, at + word.length))}</mark>${esc(shownName.slice(at + word.length))}`;
  }
  return esc(shownName);
}

function hitRank(name, keys) {
  let best = 4;
  keys.forEach((key, index) => {
    if (!name.includes(key)) return;
    if (index === 0 && name === key) best = Math.min(best, 0);
    else if (index === 0 && name.startsWith(key)) best = Math.min(best, 1);
    else if (index > 0 && name.length <= key.length + 4) best = Math.min(best, 1);
    else best = Math.min(best, 2);
  });
  return best;
}

function matches(item, keys) {
  if (activeCategory && !item.categories.includes(activeCategory)) return false;
  if (!keys.length) return Boolean(activeCategory);
  const name = keyOf(item.name);
  const note = item.note ? keyOf(item.note) : "";
  return keys.some((key) => name.includes(key) || note.includes(key));
}

function rank(item, keys) {
  return hitRank(keyOf(item.name), keys);
}

function currentQuery() {
  return qInput.value.trim();
}

function renderFilters() {
  const present = new Set(items.flatMap((item) => item.categories));
  const categories = FILTERS.filter((name) => present.has(name));
  filtersEl.innerHTML = ["", ...categories].map((name) => {
    const label = name || "すべて";
    const pressed = name === activeCategory;
    return `<button type="button" class="chip" data-cat="${esc(name)}" aria-pressed="${pressed}">${esc(label)}</button>`;
  }).join("");
}

function rowMarkup(item, query, sample) {
  const exact = query && keyOf(item.name) === keyOf(query);
  const lead = item.categories[0];
  const stamps = item.categories.map((cat) => (
    `<span class="stamp" data-cat="${esc(cat)}">${esc(cat)}</span>`
  )).join("");
  const note = item.note ? `<span class="note">${esc(item.note)}</span>` : "";
  const classes = ["row", exact ? "is-exact" : "", sample ? "is-sample" : ""].filter(Boolean).join(" ");
  const title = sample
    ? `<span class="name">${esc(item.name)}</span>`
    : `<h2 class="name">${highlight(item.name, query)}</h2>`;
  const body = `<span>
      ${title}
      ${note}
    </span>
    <span class="cats">${stamps}</span>`;
  if (sample) {
    return `<li><button type="button" class="${classes}" data-lead="${esc(lead)}" data-q="${esc(item.name)}">${body}</button></li>`;
  }
  return `<li class="${classes}" data-lead="${esc(lead)}">${body}</li>`;
}

function render() {
  const query = currentQuery();
  const keys = queryKeys(query);
  const idle = !query && !activeCategory;
  clearBtn.hidden = !query;

  if (idle) {
    const samples = ["ペットボトル", "テレビ", "生ごみ"]
      .map((name) => items.find((item) => item.name === name))
      .filter(Boolean);
    statusEl.textContent = `${items.length.toLocaleString("ja-JP")}品目。下の例を押すか、名前を入力してください。`;
    resultsEl.innerHTML = samples.map((item) => rowMarkup(item, "", true)).join("");
    return;
  }

  const found = items
    .filter((item) => matches(item, keys))
    .sort((a, b) => rank(a, keys) - rank(b, keys) || a.name.localeCompare(b.name, "ja"));

  const visible = found.slice(0, shown);
  statusEl.textContent = describe(query, found.length);

  const rows = visible.map((item) => rowMarkup(item, query, false)).join("");

  const more = found.length > visible.length
    ? `<li class="more"><button type="button" id="more">続きを見る（残り ${found.length - visible.length} 件）</button></li>`
    : "";
  resultsEl.innerHTML = rows + more;
}

function describe(query, foundCount) {
  const count = foundCount.toLocaleString("ja-JP");
  const label = query ? `「${query}」` : activeCategory;
  const base = foundCount
    ? `${label}は${count}件です。`
    : `${label}に合う品目はありません。短い言葉で試してください。`;
  if (!query) return base;
  const useful = [...aliasTerms(query), ...extraTerms]
    .filter((term) => keyOf(term) && keyOf(term) !== keyOf(query));
  const unique = [...new Set(useful)];
  if (expandState === "loading" && !unique.length) return `${base}言い換えています。`;
  if (expandState === "error" && expandError === "no_credit" && !unique.length) {
    return `${base}言い換え用の利用枠がないため、入力した言葉だけで探しています。`;
  }
  if (expandState === "error" && !unique.length) {
    return `${base}言い換えは使えなかったので、入力した言葉だけで探しています。`;
  }
  if (unique.length && expandState !== "loading") {
    const quoted = unique.map((term) => `「${term}」`).join("");
    return `「${query}」を${quoted}としても探しました。${count}件です。`;
  }
  return base;
}

function queueExpand() {
  window.clearTimeout(expandTimer);
  extraTerms = [];
  expandError = "";
  const query = currentQuery();
  if (query.length < 2 || hostedOnGitHub()) {
    expandState = query.length < 2 ? "idle" : "ready";
    return;
  }
  expandState = "loading";
  const seq = ++expandSeq;
  expandTimer = window.setTimeout(() => requestExpand(query, seq), 400);
}

async function requestExpand(query, seq) {
  try {
    const response = await fetch("/api/expand", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query }),
    });
    const data = await response.json();
    if (seq !== expandSeq || currentQuery() !== query) return;
    extraTerms = Array.isArray(data.terms) ? data.terms : [];
    expandError = data.error || "";
    expandState = data.error ? "error" : "ready";
  } catch {
    if (seq !== expandSeq || currentQuery() !== query) return;
    extraTerms = [];
    expandError = "api_error";
    expandState = "error";
  }
  render();
}

function publishQuery(value) {
  qInput.value = value;
  shown = PAGE_SIZE;
  const next = value ? `#${encodeURIComponent(value)}` : location.pathname + location.search;
  history.replaceState(null, "", next);
  queueExpand();
  render();
}

function setQuery(value) {
  publishQuery(value);
}

filtersEl.addEventListener("click", (event) => {
  const button = event.target.closest(".chip");
  if (!button) return;
  activeCategory = button.dataset.cat || "";
  shown = PAGE_SIZE;
  renderFilters();
  render();
});

resultsEl.addEventListener("click", (event) => {
  const sample = event.target.closest("[data-q]");
  if (sample) {
    setQuery(sample.dataset.q || "");
    qInput.focus();
    return;
  }
  if (event.target.id !== "more") return;
  shown += PAGE_SIZE;
  render();
});

qInput.addEventListener("input", () => {
  shown = PAGE_SIZE;
  const value = currentQuery();
  const next = value ? `#${encodeURIComponent(value)}` : location.pathname + location.search;
  history.replaceState(null, "", next);
  queueExpand();
  render();
});

clearBtn.addEventListener("click", () => {
  setQuery("");
  qInput.focus();
});

document.querySelector("#finder").addEventListener("submit", (event) => {
  event.preventDefault();
  qInput.blur();
});

document.addEventListener("keydown", (event) => {
  if (event.key === "/" && document.activeElement !== qInput) {
    event.preventDefault();
    qInput.focus();
  }
  if (event.key === "Escape" && document.activeElement === qInput) {
    setQuery("");
  }
});

fetch("data/items.json")
  .then((response) => {
    if (!response.ok) throw new Error(String(response.status));
    return response.json();
  })
  .then((data) => {
    items = data.items;
    renderFilters();
    const fromHash = decodeURIComponent(location.hash.replace(/^#/, ""));
    if (fromHash) qInput.value = fromHash;
    queueExpand();
    render();
  })
  .catch(() => {
    statusEl.textContent = "分別表を読み込めませんでした。このフォルダを配信用のサーバーで開いてください。";
  });
