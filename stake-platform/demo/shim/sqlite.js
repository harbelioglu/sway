// node:sqlite DatabaseSync API'sinin sql.js üzerinde küçük bir karşılığı (yalnızca demo).
const norm = (p) => p.map((v) => (typeof v === "bigint" ? Number(v) : v === undefined ? null : v));
class DatabaseSync {
  constructor() {
    const SQL = globalThis.__SQL;
    this.raw = globalThis.__SAVED ? new SQL.Database(globalThis.__SAVED) : new SQL.Database();
    this.cache = new Map();
  }
  exec(sql) { this.raw.exec(sql); }
  prepare(sql) {
    const db = this.raw;
    let st = this.cache.get(sql);
    if (!st) { st = db.prepare(sql); this.cache.set(sql, st); }
    const rows = (params, one) => {
      st.bind(norm(params));
      const out = [];
      try { while (st.step()) { out.push(st.getAsObject()); if (one) break; } } finally { st.reset(); }
      return out;
    };
    return {
      get: (...p) => rows(p, true)[0],
      all: (...p) => rows(p, false),
      run: (...p) => {
        st.bind(norm(p));
        try { st.step(); } finally { st.reset(); }
        const changes = db.getRowsModified();
        const r = db.exec("SELECT last_insert_rowid() AS id");
        return { changes, lastInsertRowid: r[0].values[0][0] };
      },
    };
  }
}
module.exports = { DatabaseSync };
