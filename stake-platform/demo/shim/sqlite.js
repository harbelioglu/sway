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
    // Sorgu her çağrıda önbellekten alınır: kayıt (export) tüm sorguları kapatır ve önbelleği boşaltır,
    // saklanan bir sorgu nesnesi o zaman yeniden hazırlanır ("Statement closed" olmaz).
    const stmt = () => { let s = this.cache.get(sql); if (!s) { s = db.prepare(sql); this.cache.set(sql, s); } return s; };
    stmt();
    const rows = (params, one) => {
      const st = stmt();
      st.bind(norm(params));
      const out = [];
      try { while (st.step()) { out.push(st.getAsObject()); if (one) break; } } finally { st.reset(); }
      return out;
    };
    return {
      get: (...p) => rows(p, true)[0],
      all: (...p) => rows(p, false),
      run: (...p) => {
        const st = stmt();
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
