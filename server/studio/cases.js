// A display-only projection. Statistics, registration and exports always use
// the complete observations in their original order.
export function casePage(observations, options) {
  const { direction, search = "", filter = "all", sort = "source", page = 0 } = options;
  const needle = search.trim().toLowerCase();
  const rows = [];
  for (const row of observations) {
    if (needle && !row.caseId.toLowerCase().includes(needle)) continue;
    const delta = direction === "minimize" ? row.baseline - row.candidate : row.candidate - row.baseline;
    const outcome = delta > 0 ? "wins" : delta < 0 ? "losses" : "ties";
    if (filter === "all" || outcome === filter) rows.push({ ...row, delta });
  }
  if (sort === "best") rows.sort((a, b) => b.delta - a.delta);
  if (sort === "worst") rows.sort((a, b) => a.delta - b.delta);
  const size = 12;
  const pages = Math.max(1, Math.ceil(rows.length / size));
  const current = Math.max(0, Math.min(page, pages - 1));
  const offset = current * size;
  const items = rows.slice(offset, offset + size);
  return {
    items, page: current, pages, total: rows.length,
    first: rows.length ? offset + 1 : 0, last: offset + items.length,
  };
}
