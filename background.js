// Manifest V3 service worker for Zoho Exporter (Zoho Desk & Zoho Projects).

const CONTENT_CSS = ["src/ui/modal.css"];
const CONTENT_SCRIPTS = [
  "src/core/zip.js",
  "src/core/http.js",
  "src/core/html-to-md.js",
  "src/core/images.js",
  "src/adapters/registry.js",
  "src/adapters/desk.js",
  "src/adapters/projects.js",
  "src/writers/markdown.js",
  "src/writers/docx.js",
  "src/storage/fs-storage.js",
  "src/ui/modal.js",
  "src/content.js"
];

const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
const IMAGE_TIMEOUT_MS = 15000;

function isSupportedZohoUrl(url) {
  try {
    const { hostname } = new URL(url);
    return /^(?:desk|projects)\.zoho\./i.test(hostname);
  } catch {
    return false;
  }
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function sniffImageMime(bytes) {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return "image/gif";
  if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return "image/webp";
  if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) return "image/bmp";
  return "";
}

async function flashBadge(tabId, text, color) {
  try {
    await chrome.action.setBadgeBackgroundColor({ tabId, color });
    await chrome.action.setBadgeText({ tabId, text });
    setTimeout(() => {
      chrome.action.setBadgeText({ tabId, text: "" }).catch(() => {});
    }, 2500);
  } catch {
    // Ignore badge errors
  }
}

chrome.action.onClicked.addListener(async (tab) => {
  if (!tab?.id || !tab.url || !isSupportedZohoUrl(tab.url)) {
    if (tab?.id) await flashBadge(tab.id, "!", "#de3535");
    return;
  }

  try {
    await chrome.tabs.sendMessage(tab.id, { type: "ZE_OPEN_MODAL" });
  } catch {
    // Tab was probably already open before extension load/reload; inject scripts dynamically.
    try {
      await chrome.scripting.insertCSS({ target: { tabId: tab.id }, files: CONTENT_CSS });
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: CONTENT_SCRIPTS });
      await chrome.tabs.sendMessage(tab.id, { type: "ZE_OPEN_MODAL" });
    } catch (err) {
      console.error("[Zoho Exporter] Failed to inject into tab:", err);
      await flashBadge(tab.id, "!", "#de3535");
    }
  }
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || message.type !== "ZE_FETCH_EXTERNAL_IMAGE") return false;

  (async () => {
    const rawUrl = String(message.url || "");
    if (!/^https?:\/\//i.test(rawUrl)) {
      sendResponse({ ok: false, error: "Unsupported URL scheme" });
      return;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), IMAGE_TIMEOUT_MS);
    try {
      const res = await fetch(rawUrl, { signal: controller.signal, credentials: "omit" });
      if (!res.ok) {
        sendResponse({ ok: false, error: `HTTP ${res.status}` });
        return;
      }
      const contentLen = Number(res.headers.get("content-length") || 0);
      if (contentLen > MAX_IMAGE_BYTES) {
        sendResponse({ ok: false, error: "Image exceeds 15 MB limit" });
        return;
      }

      const buf = await res.arrayBuffer();
      if (!buf.byteLength || buf.byteLength > MAX_IMAGE_BYTES) {
        sendResponse({ ok: false, error: "Empty or oversized image" });
        return;
      }

      const bytes = new Uint8Array(buf);
      const headerMime = (res.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
      const sniffed = sniffImageMime(bytes);
      const mimeType = headerMime.startsWith("image/") ? headerMime : sniffed;
      if (!mimeType) {
        sendResponse({ ok: false, error: `Non-image content-type: ${headerMime || "unknown"}` });
        return;
      }

      sendResponse({
        ok: true,
        mimeType,
        bytesBase64: arrayBufferToBase64(buf)
      });
    } catch (err) {
      sendResponse({ ok: false, error: err?.message || String(err) });
    } finally {
      clearTimeout(timer);
    }
  })();

  return true;
});
