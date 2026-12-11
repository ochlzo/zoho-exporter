// Shared HTTP client (with retries), concurrency pool, cookies, and text/time formatters.
(function initZeHttp(global) {
  const ZE = (global.ZE = global.ZE || {});

  const DEFAULT_MAX_RETRIES = 3;
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function escapeMdText(value) {
    return String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }

  function unescapeMdText(value) {
    return String(value ?? "").replace(/&gt;/g, ">").replace(/&lt;/g, "<").replace(/&amp;/g, "&");
  }

  function formatBytes(rawSize) {
    const bytes = Number(rawSize);
    if (!Number.isFinite(bytes) || bytes < 0) return rawSize ? String(rawSize) : "";
    if (bytes < 1024) return `${bytes} B`;
    const units = ["KB", "MB", "GB"];
    let value = bytes / 1024;
    let unitIndex = 0;
    while (value >= 1024 && unitIndex < units.length - 1) {
      value /= 1024;
      unitIndex++;
    }
    return `${value.toFixed(value >= 100 ? 0 : value >= 10 ? 1 : 2)} ${units[unitIndex]}`;
  }

  function sanitizeFilenameBase(entityKey, title, fallbackTitle = "Untitled") {
    const cleanKey = String(entityKey || "export")
      .replace(/[<>:"/\\|?*\x00-\x1F]/g, "-")
      .replace(/\s+/g, "-")
      .trim();
    const cleanTitle = String(title || fallbackTitle)
      .replace(/[<>:"/\\|?*\x00-\x1F]/g, "-")
      .replace(/\s+/g, " ")
      .trim()
      .replace(/\.+$/, "")
      .slice(0, 100);
    return `${cleanKey}-${cleanTitle || fallbackTitle}`;
  }

  function makeTimeFormatter(timeZone) {
    const safeTz = timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone;
    const formatter = new Intl.DateTimeFormat("en-GB", {
      timeZone: safeTz,
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23"
    });
    return (value) => {
      if (value == null || value === "") return "";
      const date = typeof value === "number" ? new Date(value) : new Date(value);
      if (Number.isNaN(date.getTime())) return String(value);
      const parts = Object.fromEntries(formatter.formatToParts(date).map((p) => [p.type, p.value]));
      return `${parts.day} ${parts.month} ${parts.year} ${parts.hour}:${parts.minute}`;
    };
  }

  function getCookie(name, cookieSource = typeof document !== "undefined" ? document.cookie : "") {
    if (!cookieSource || !name) return "";
    const prefix = `${name}=`;
    for (const part of cookieSource.split(";")) {
      const trimmed = part.trim();
      if (trimmed.startsWith(prefix)) {
        return decodeURIComponent(trimmed.slice(prefix.length));
      }
    }
    return "";
  }

  async function fetchJson(url, headers = {}, options = {}) {
    const maxRetries = Number.isInteger(options.maxRetries) ? options.maxRetries : DEFAULT_MAX_RETRIES;
    let lastError;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        const res = await fetch(url, { credentials: "include", headers });
        if (res.status === 204) return null;
        if (res.ok) return await res.json();
        if (res.status === 429 || res.status >= 500) {
          const retryAfter = Number(res.headers.get("retry-after"));
          const delayMs = Number.isFinite(retryAfter) && retryAfter > 0
            ? retryAfter * 1000
            : 500 * Math.pow(2, attempt);
          lastError = new Error(`HTTP ${res.status} for ${url}`);
          if (attempt < maxRetries) {
            await pause(delayMs);
            continue;
          }
        }
        const bodyText = await res.text().catch(() => "");
        throw new Error(`HTTP ${res.status} for ${url}${bodyText ? `: ${bodyText.slice(0, 200)}` : ""}`);
      } catch (error) {
        lastError = error;
        if (attempt < maxRetries) {
          await pause(500 * Math.pow(2, attempt));
          continue;
        }
      }
    }
    throw lastError;
  }

  async function runPool(items, concurrency, workerFn) {
    if (!items || !items.length) return;
    let cursor = 0;
    const workerCount = Math.max(1, Math.min(concurrency, items.length));
    async function worker() {
      while (cursor < items.length) {
        const index = cursor++;
        await workerFn(items[index], index);
      }
    }
    await Promise.all(Array.from({ length: workerCount }, worker));
  }

  ZE.http = {
    pause,
    escapeMdText,
    unescapeMdText,
    formatBytes,
    sanitizeFilenameBase,
    makeTimeFormatter,
    getCookie,
    fetchJson,
    runPool
  };
})(typeof globalThis !== "undefined" ? globalThis : self);
