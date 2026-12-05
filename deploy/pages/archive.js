// The shelf reads small compressed data segments on demand. The 404 page uses the same reader
// to recover an item URL after its server-rendered detail leaves the live window.
(function () {
  const root = document.querySelector("[data-archive]");
  if (!(root instanceof HTMLElement)) return;
  const indexUrl = new URL(root.dataset.archiveIndex, document.baseURI);
  const dateFormatter = new Intl.DateTimeFormat("zh-CN", { timeZone: root.dataset.archiveTimezone });
  const input = root.querySelector("[data-archive-search]");
  const status = root.querySelector("[role=status]");
  const results = root.querySelector("[data-archive-results]");
  const grid = root.querySelector("[data-archive-months]");
  if (!status || !results) return;

  let index;
  let token = 0;
  const cache = new Map();
  async function loadIndex() {
    index ??= fetch(indexUrl, { credentials: "omit", redirect: "error" }).then(async (response) => {
      if (!response.ok) throw new Error("archive index unavailable");
      const data = await response.json();
      if (data.version !== 2 || !Array.isArray(data.months)) throw new Error("invalid archive index");
      return data.months;
    }).catch((error) => { index = undefined; throw error; });
    return index;
  }

  async function loadSegment(segment) {
    if (!segment || typeof segment.path !== "string" ||
      !/^archive\/\d{4}-(?:0[1-9]|1[0-2])\/(?:01|09|17|25)-\d+\.json\.gz$/.test(segment.path)) {
      throw new Error("invalid archive path");
    }
    if (cache.has(segment.path)) return cache.get(segment.path);
    const url = new URL("../" + segment.path, indexUrl);
    const pending = fetch(url, { credentials: "omit", redirect: "error" }).then(async (response) => {
      if (!response.ok || !response.body) throw new Error("archive segment unavailable");
      const stream = response.body.pipeThrough(new DecompressionStream("gzip"));
      const data = await new Response(stream).json();
      if (!Array.isArray(data.items)) throw new Error("invalid archive segment");
      return data.items;
    }).catch((error) => { cache.delete(segment.path); throw error; });
    if (cache.size >= 6) cache.delete(cache.keys().next().value);
    cache.set(segment.path, pending);
    return pending;
  }

  function external(raw) {
    if (typeof raw !== "string") return null;
    try {
      const url = new URL(raw);
      return /^(?:http|https):$/.test(url.protocol) && !url.username && !url.password ? url.href : null;
    } catch { return null; }
  }

  function card(item, reading = false, month = "") {
    const article = document.createElement("article");
    article.className = "snapshot-archive-result";
    const heading = document.createElement(reading ? "h2" : "h3");
    const link = document.createElement("a");
    const id = /^[a-zA-Z0-9_-]{1,80}$/.test(item.id) ? item.id : null;
    const href = external(item.original);
    if (!reading && id) {
      link.href = new URL("./?" + new URLSearchParams({ id, month }), indexUrl).href;
      link.textContent = item.title || "（无标题）";
      heading.append(link);
    } else {
      heading.textContent = item.title || "（无标题）";
    }
    article.append(heading);
    const meta = document.createElement("p");
    meta.className = "snapshot-archive-meta";
    const date = new Date(item.publishedAt || item.timelineAt);
    const stamp = Number.isNaN(date.getTime()) ? "" : dateFormatter.format(date);
    meta.textContent = [item.source, stamp, item.category].filter(Boolean).join(" · ");
    article.append(meta);
    if (typeof item.summary === "string" && item.summary.trim()) {
      const summary = document.createElement("p");
      summary.className = "snapshot-archive-summary";
      summary.textContent = item.summary;
      article.append(summary);
    }
    if (reading && href) {
      const original = document.createElement("a");
      original.href = href;
      original.rel = "noopener noreferrer";
      original.target = "_blank";
      original.textContent = "阅读原文";
      article.append(original);
    }
    return article;
  }

  function start(message) {
    const skeleton = document.createElement("div");
    skeleton.className = "snapshot-skeleton";
    skeleton.setAttribute("aria-hidden", "true");
    results.replaceChildren(skeleton, skeleton.cloneNode(true), skeleton.cloneNode(true));
    status.textContent = message;
    return ++token;
  }

  function failure(current) {
    if (token !== current) return;
    results.replaceChildren();
    status.textContent = "暂时取不到过刊，请稍后再试。";
  }

  async function scan(term, id, preferredMonth) {
    const current = start(id ? "正在查找这篇报道…" : "正在搜索过刊…");
    const needle = term.toLowerCase();
    let matched = 0;
    try {
      const months = await loadIndex();
      const preferred = id && months.find((month) => month.month === preferredMonth);
      const candidates = preferred ? [preferred, ...months.filter((month) => month !== preferred)] : months;
      for (const month of candidates) {
        for (const segment of month.segments) {
          if (token !== current) return;
          const items = await loadSegment(segment);
          if (token !== current) return;
          for (const item of items) {
            if (id ? item.id !== id : ![item.title, item.summary, item.source].join(" ").toLowerCase().includes(needle)) continue;
            if (!matched++) results.replaceChildren();
            results.append(card(item, Boolean(id), month.month));
            if (id || matched >= 60) break;
          }
          if (id && matched || matched >= 60) break;
        }
        if (id && matched || matched >= 60) break;
      }
      if (token !== current) return;
      if (!matched) results.replaceChildren();
      status.textContent = id ? (matched ? "过刊报道" : "过刊中没有找到这篇报道。") :
        (matched ? `找到 ${matched}${matched >= 60 ? " 条以上" : " 条"}` : `没有找到包含「${term}」的过刊。`);
    } catch { failure(current); }
  }

  if (input instanceof HTMLInputElement) {
    let timer;
    input.form?.addEventListener("submit", (event) => event.preventDefault());
    input.addEventListener("input", () => {
      const term = input.value.trim();
      token++;
      clearTimeout(timer);
      status.textContent = "";
      results.replaceChildren();
      if (term) timer = setTimeout(() => void scan(term), 260);
    });
  }

  grid?.addEventListener("click", async (event) => {
    const button = event.target instanceof Element ? event.target.closest("[data-archive-month]") : null;
    if (!(button instanceof HTMLButtonElement)) return;
    const open = button.getAttribute("aria-pressed") !== "true";
    for (const other of grid.querySelectorAll("[data-archive-month]")) other.setAttribute("aria-pressed", String(other === button && open));
    if (!open) {
      token++;
      results.replaceChildren();
      status.textContent = "";
      return;
    }
    const current = start(`正在翻出 ${button.dataset.archiveMonth} 的过刊…`);
    try {
      const month = (await loadIndex()).find((entry) => entry.month === button.dataset.archiveMonth);
      if (current !== token || !month) return;
      let offset = 0, shown = 0, items = [], next = 0;
      async function more() {
        try {
          const fragment = document.createDocumentFragment();
          const end = Math.min(shown + 60, month.count);
          while (shown < end) {
            if (next >= items.length) { items = await loadSegment(month.segments[offset++]); next = 0; }
            if (current !== token) return;
            fragment.append(card(items[next++], false, month.month));
            shown++;
          }
          if (shown <= 60) results.replaceChildren();
          results.append(fragment);
          status.textContent = `共 ${month.count} 条，已显示 ${shown} 条`;
          if (shown < month.count) {
            const button = document.createElement("button");
            button.type = "button";
            button.className = "snapshot-feed-loader";
            button.textContent = "继续翻阅";
            button.addEventListener("click", () => { button.remove(); void more(); });
            results.append(button);
          }
        } catch { failure(current); }
      }
      void more();
    } catch { failure(current); }
  });

  const query = new URL(location.href).searchParams;
  const id = query.get("id");
  const old = root.dataset.archiveFallback && location.pathname.startsWith(indexUrl.pathname.replace(/archive\/index\.json$/, ""));
  const relative = location.pathname.slice(indexUrl.pathname.replace(/archive\/index\.json$/, "").length);
  const legacy = old ? relative.match(/^items\/([a-zA-Z0-9_-]{1,80})(?:\/original)?\/?$/)?.[1] : null;
  if (legacy || (id && /^[a-zA-Z0-9_-]{1,80}$/.test(id))) void scan("", legacy || id, query.get("month"));
})();
