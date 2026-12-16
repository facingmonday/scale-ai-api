// Match only within an identifier type. The caller must resolve or reject multiple matches.
function index(rows, columns = ["studentId", "lmsUsername"]) {
  const map = new Map();
  for (const row of rows)
    for (const key of columns) {
      if (!row[key]) continue;
      const id = key + ":" + row[key];
      if (!map.has(id)) map.set(id, new Set());
      map.get(id).add(row);
    }
  return (row, cols = columns) =>
    new Set(cols.flatMap((k) => [...(map.get(k + ":" + row[k]) || [])]));
}
module.exports = { index };
