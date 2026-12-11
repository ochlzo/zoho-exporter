// Shared image downloader, magic-byte & bitmap validator, deduplicator, and placeholder resolver.
(function initZeImages(global) {
  const ZE = (global.ZE = global.ZE || {});

  const DEFAULT_CONCURRENCY = 12;

  function base64ToUint8Array(base64) {
    const bin = atob(base64);
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return arr;
  }

  function extFromMime(mimeType) {
    const ct = (mimeType || "").toLowerCase();
    if (ct.includes("png")) return "png";
    if (ct.includes("jpeg") || ct.includes("jpg")) return "jpg";
    if (ct.includes("gif")) return "gif";
    if (ct.includes("bmp")) return "bmp";
    if (ct.includes("webp")) return "webp";
    if (ct.includes("svg")) return "svg";
    return "png";
  }

  function sniffRealImageMime(bytes) {
    if (!bytes || bytes.length < 12) return "";
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) {
      return "image/png";
    }
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
    if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return "image/gif";
    if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
      return "image/webp";
    }
    if (bytes[0] === 0x42 && bytes[1] === 0x4d) return "image/bmp";
    const head = new TextDecoder("utf-8").decode(bytes.subarray(0, Math.min(256, bytes.length))).trimStart();
    if (/^(?:<\?xml[\s\S]{0,120})?<svg[\s>]/i.test(head)) return "image/svg+xml";
    return "";
  }

  async function inspectAndNormalizeImage(bytes) {
    // Reject non-image payloads (e.g. HTTP 200 JSON INTERNAL_ERROR masquerading as image/png)
    const sniffedMime = sniffRealImageMime(bytes);
    if (!sniffedMime) return null;

    let finalBytes = bytes;
    let finalMime = sniffedMime;
    let width = 0;
    let height = 0;

    const blob = new Blob([bytes], { type: finalMime });

    if (finalMime === "image/svg+xml") {
      try {
        const url = URL.createObjectURL(blob);
        const img = await new Promise((resolve, reject) => {
          const el = new Image();
          el.onload = () => resolve(el);
          el.onerror = reject;
          el.src = url;
        });
        width = img.naturalWidth || 0;
        height = img.naturalHeight || 0;
        if (!width || !height) {
          URL.revokeObjectURL(url);
          return null;
        }
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        canvas.getContext("2d").drawImage(img, 0, 0, width, height);
        URL.revokeObjectURL(url);
        const pngBlob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
        if (!pngBlob) return null;
        finalBytes = new Uint8Array(await pngBlob.arrayBuffer());
        finalMime = "image/png";
      } catch {
        return null;
      }
    } else {
      try {
        const bitmap = await createImageBitmap(blob);
        width = bitmap.width;
        height = bitmap.height;

        // Convert WebP to PNG so Microsoft Word (.docx) opens it cleanly
        if (!["image/png", "image/jpeg", "image/gif", "image/bmp"].includes(finalMime)) {
          const canvas = document.createElement("canvas");
          canvas.width = width;
          canvas.height = height;
          canvas.getContext("2d").drawImage(bitmap, 0, 0);
          const pngBlob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
          if (pngBlob) {
            finalBytes = new Uint8Array(await pngBlob.arrayBuffer());
            finalMime = "image/png";
          }
        }
        bitmap.close();
      } catch {
        return null;
      }
    }

    if (!width || !height) return null;
    const ext = extFromMime(finalMime);
    return { bytes: finalBytes, mimeType: finalMime, ext, width, height };
  }

  async function fetchImagePayload(src) {
    if (/^data:image\//i.test(src)) {
      const m = src.match(/^data:([^;,]+)(;base64)?,(.*)$/i);
      if (!m) return null;
      const bytes = m[2] ? base64ToUint8Array(m[3]) : new TextEncoder().encode(decodeURIComponent(m[3]));
      return inspectAndNormalizeImage(bytes);
    }

    const parsed = new URL(src, location.origin);
    if (parsed.origin === location.origin) {
      const res = await fetch(parsed.href, { credentials: "include" });
      if (!res.ok) return null;
      const ct = (res.headers.get("content-type") || "").toLowerCase();
      if (ct && !ct.includes("image/") && !ct.includes("octet-stream")) return null;
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (!bytes.length) return null;
      return inspectAndNormalizeImage(bytes);
    }

    if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.sendMessage) {
      const resp = await chrome.runtime.sendMessage({ type: "ZE_FETCH_EXTERNAL_IMAGE", url: parsed.href });
      if (resp && resp.ok && resp.bytesBase64) {
        const bytes = base64ToUint8Array(resp.bytesBase64);
        if (!bytes.length) return null;
        return inspectAndNormalizeImage(bytes);
      }
    }

    try {
      const res = await fetch(parsed.href, { mode: "cors" });
      if (!res.ok) return null;
      const ct = (res.headers.get("content-type") || "").toLowerCase();
      if (ct && !ct.includes("image/")) return null;
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (!bytes.length) return null;
      return inspectAndNormalizeImage(bytes);
    } catch {
      return null;
    }
  }

  function contentHash(bytes) {
    return `${bytes.length}-${ZE.zip.crc32(bytes)}`;
  }

  /**
   * Download, validate, deduplicate, and inject local `./images/image-XX.ext` links
   * for all pending image tasks across descriptions and records.
   *
   * Each pending item: { target: { body, images }, token, src, alt, groupId?, allowRepeatFilter? }
   */
  async function resolveImages(options = {}) {
    const {
      pendingImages = [],
      seededImages = new Map(),
      minDimensionPx = 16,
      repeatedLogoThreshold = 0, // e.g. 3 for Desk email threads; 0 disables
      concurrency = DEFAULT_CONCURRENCY,
      progressBase = 72,
      progressSpan = 18,
      onProgress = () => {}
    } = options;

    const imagesByFilename = new Map(seededImages);
    let downloaded = 0;
    let failed = 0;

    if (!pendingImages.length) {
      return { imagesByFilename, downloaded, failed };
    }

    const uniqueUrls = [...new Set(pendingImages.map((p) => p.src))];
    onProgress({
      phase: "images",
      percent: progressBase,
      text: `Downloading ${uniqueUrls.length} displayed image${uniqueUrls.length === 1 ? "" : "s"}...`
    });

    const urlResults = new Map();
    let imgDone = 0;

    await ZE.http.runPool(uniqueUrls, concurrency, async (src) => {
      let payload = null;
      try {
        payload = await fetchImagePayload(src);
        if (payload && minDimensionPx > 0 && (payload.width <= minDimensionPx || payload.height <= minDimensionPx)) {
          payload = { isFilteredOut: true };
        }
      } catch {
        payload = null;
      }
      urlResults.set(src, payload);
      imgDone++;
      const pct = progressBase + Math.round((imgDone / uniqueUrls.length) * progressSpan);
      onProgress({
        phase: "images",
        percent: pct,
        text: `Downloaded ${imgDone}/${uniqueUrls.length} image${uniqueUrls.length === 1 ? "" : "s"}...`
      });
    });

    // Optional repeated boilerplate logo filter (used by Desk email threads)
    const repeatedLogoHashes = new Set();
    if (repeatedLogoThreshold > 0) {
      const hashGroups = new Map();
      for (const task of pendingImages) {
        if (!task.allowRepeatFilter || !task.groupId) continue;
        const result = urlResults.get(task.src);
        if (!result || result.isFilteredOut || !result.bytes) continue;
        const hash = contentHash(result.bytes);
        if (!hashGroups.has(hash)) hashGroups.set(hash, new Set());
        hashGroups.get(hash).add(task.groupId);
      }
      for (const [hash, groupSet] of hashGroups.entries()) {
        if (groupSet.size >= repeatedLogoThreshold) repeatedLogoHashes.add(hash);
      }
    }

    // Seed content-hash dedup map with already-cached images
    const hashToFilename = new Map();
    for (const [filename, img] of imagesByFilename.entries()) {
      if (img.bytes && img.bytes.length) {
        hashToFilename.set(contentHash(img.bytes), filename);
      }
    }

    let nextImgSeq = imagesByFilename.size + 1;

    for (const task of pendingImages) {
      const result = urlResults.get(task.src);
      if (result && result.isFilteredOut) {
        task.target.body = task.target.body.replace(task.token, "").replace(/\n{3,}/g, "\n\n").trim();
        continue;
      }
      if (!result || !result.bytes) {
        failed++;
        const fallback = task.alt ? `[Image unavailable: ${ZE.http.escapeMdText(task.alt)}]` : "[Inline image unavailable]";
        task.target.body = task.target.body.replace(task.token, fallback);
        continue;
      }

      const hash = contentHash(result.bytes);
      if (repeatedLogoHashes.has(hash)) {
        task.target.body = task.target.body.replace(task.token, "").replace(/\n{3,}/g, "\n\n").trim();
        continue;
      }

      let filename = hashToFilename.get(hash);
      if (!filename) {
        do {
          filename = `image-${String(nextImgSeq++).padStart(2, "0")}.${result.ext}`;
        } while (imagesByFilename.has(filename));

        hashToFilename.set(hash, filename);
        imagesByFilename.set(filename, {
          filename,
          bytes: result.bytes,
          mimeType: result.mimeType,
          ext: result.ext,
          width: result.width,
          height: result.height
        });
        downloaded++;
      }

      const safeAlt = (task.alt || "Image").replace(/[\[\]\r\n]/g, " ").trim() || "Image";
      task.target.body = task.target.body.replace(task.token, `![${safeAlt}](./images/${filename})`);
      task.target.images.push({ filename, alt: safeAlt });
    }

    return { imagesByFilename, downloaded, failed };
  }

  ZE.images = {
    sniffRealImageMime,
    inspectAndNormalizeImage,
    fetchImagePayload,
    resolveImages
  };
})(typeof globalThis !== "undefined" ? globalThis : self);
