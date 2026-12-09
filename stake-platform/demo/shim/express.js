// Express'in bu uygulamanın kullandığı kadarlık bir karşılığı: istekler tarayıcı içinde işlenir.
function compile(path) {
  const keys = [];
  const re = new RegExp("^" + path.replace(/:(\w+)/g, (_, k) => (keys.push(k), "([^/]+)")) );
  return { re, keys };
}
function express() {
  const stack = [];
  const add = (method, prefix, exact, fns) => {
    if (Array.isArray(prefix)) return prefix.forEach((p) => add(method, p, exact, fns));
    const { re, keys } = compile(prefix);
    for (const fn of fns) stack.push({ method, re, keys, exact, prefix, fn });
  };
  const app = {
    disable() {}, set() {},
    use(a, ...fns) { if (typeof a === "function") add(null, "", false, [a, ...fns]); else add(null, a, false, fns); },
    handle(req, res) {
      return new Promise((resolve) => {
        res._done = resolve;
        let i = 0;
        const next = (err) => {
          while (i < stack.length) {
            const l = stack[i++];
            if (l.method && l.method !== req.method) continue;
            const m = req.path.match(l.re);
            if (!m) continue;
            if (l.exact && m[0].length !== req.path.length) continue;
            if (!l.exact && l.prefix && !(req.path.length === m[0].length || req.path[m[0].length] === "/")) continue;
            req.params = Object.fromEntries(l.keys.map((k, j) => [k, decodeURIComponent(m[j + 1])]));
            const isErr = l.fn.length === 4;
            try {
              if (err && isErr) return l.fn(err, req, res, next);
              if (!err && !isErr) return l.fn(req, res, next);
            } catch (e) { err = e; }
          }
          if (!res.headersSent) res.status(err ? 500 : 404).json({ error: err ? String(err.message) : "Bulunamadı." });
        };
        next();
      });
    },
  };
  for (const m of ["get", "post", "patch", "delete"]) app[m] = (p, ...fns) => add(m.toUpperCase(), p, true, fns);
  return app;
}
express.json = () => (req, res, next) => next();
express.static = () => (req, res, next) => next();
module.exports = express;
