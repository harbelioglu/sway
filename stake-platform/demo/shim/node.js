module.exports = { mkdirSync() {}, join: (...a) => a.join("/"), dirname: (p) => p, resolve: (p) => p, existsSync: () => false, readFileSync() { throw new Error("yok"); } };
