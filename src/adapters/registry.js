// Source adapter registry — resolves the active Zoho product adapter for the current page.
(function initZeAdapterRegistry(global) {
  const ZE = (global.ZE = global.ZE || {});

  const adapters = [];

  function register(adapter) {
    if (!adapter || !adapter.id) throw new Error("Adapter must define an id.");
    const existingIdx = adapters.findIndex((a) => a.id === adapter.id);
    if (existingIdx >= 0) adapters[existingIdx] = adapter;
    else adapters.push(adapter);
  }

  function list() {
    return adapters.slice();
  }

  function resolve(href = typeof location !== "undefined" ? location.href : "", doc = typeof document !== "undefined" ? document : null) {
    for (const adapter of adapters) {
      if (adapter.matchesUrl(href)) {
        const context = adapter.parseContext(href, doc);
        return { adapter, context };
      }
    }
    return null;
  }

  ZE.adapters = {
    register,
    list,
    resolve
  };
})(typeof globalThis !== "undefined" ? globalThis : self);
