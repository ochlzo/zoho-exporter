// Zoho Desk same-origin REST API client, HTML->Markdown converter, incremental merger, and image downloader.
(function initZdeZohoApi(global) {
  const ZDE = (global.ZDE = global.ZDE || {});

  const CONCURRENCY = 50;
  const IMAGE_CONCURRENCY = 12;
  const PAGE_SIZE = 100;
  const MAX_RETRIES = 3;
  const CACHE_VERSION = 2;
  const FEATURE_FLAGS = "downloadAttachUDS,blockQuoteContent,scheduledReply,skipAttachmentCount";

  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function escapeText(value) {
    return String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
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

  function joinName(person) {
    if (!person) return "";
    if (person.name && person.name.trim()) return person.name.trim();
    return [person.firstName, person.lastName].filter(Boolean).join(" ").trim() || person.email || "";
  }

  function makeTimeFormatter(timeZone) {
    const formatter = new Intl.DateTimeFormat("en-GB", {
      timeZone,
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23"
    });
    return (iso) => {
      if (!iso) return "";
      const date = new Date(iso);
      if (Number.isNaN(date.getTime())) return String(iso);
      const parts = Object.fromEntries(formatter.formatToParts(date).map((p) => [p.type, p.value]));
      return `${parts.day} ${parts.month} ${parts.year} ${parts.hour}:${parts.minute}`;
    };
  }

  function parseTicketUrl(href = location.href) {
    try {
      const url = new URL(href);
      if (!/^desk\.zoho\./i.test(url.hostname)) return null;
      const match = url.pathname.match(/\/agent\/([^/]+)\/.*\/tickets\/details\/(\d+)/);
      if (!match) return null;
      const [, portal, ticketId] = match;
      const apiBase = `/supportapi/zd/${portal}/api/v1`;
      return {
        portal,
        ticketId,
        apiBase,
        ticketBase: `${apiBase}/tickets/${ticketId}`,
        ticketUrl: url.href
      };
    } catch {
      return null;
    }
  }

  async function apiFetchJson(url, headers = {}) {
    let lastError;
    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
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
          if (attempt < MAX_RETRIES) {
            await pause(delayMs);
            continue;
          }
        }
        const bodyText = await res.text().catch(() => "");
        throw new Error(`HTTP ${res.status} for ${url}${bodyText ? `: ${bodyText.slice(0, 200)}` : ""}`);
      } catch (error) {
        lastError = error;
        if (attempt < MAX_RETRIES) {
          await pause(500 * Math.pow(2, attempt));
          continue;
        }
      }
    }
    throw lastError;
  }

  function removeInlineHistory(markdown) {
    const lines = markdown.split("\n");
    for (let index = 0; index < lines.length; index++) {
      const line = lines[index].replace(/\*\*/g, "").trim();
      if (/^-{2,}\s*on\s+/i.test(line) && /wrote\s*-{2,}/i.test(lines.slice(index, index + 10).join(" "))) {
        return lines.slice(0, index).join("\n").trim();
      }
      if (/^(?:[-_]{2,}\s*)?(?:On\s+.+wrote\s*:|[-_]*\s*Original Message\s*[-_]*|Begin forwarded message\s*:|[-_]*\s*Forwarded message\s*[-_]*|[-_]{2,}\s*on\s+.+wrote\s*[-_]*\s*)$/i.test(line)) {
        return lines.slice(0, index).join("\n").trim();
      }
      if (/^From\s*:/i.test(line)) {
        const following = lines.slice(index, index + 25).join("\n").replace(/\*\*/g, "");
        if (/\b(?:Sent|Date)\s*:/i.test(following) && /\bTo\s*:/i.test(following) && /\bSubject\s*:/i.test(following)) {
          return lines.slice(0, index).join("\n").trim();
        }
      }
    }
    return markdown.trim();
  }

  const LEGAL_DISCLAIMER_RE = /(?:this\s+(?:e-?mail|communication|message|transmission)[\s\S]{0,160}\b(?:confidential|privileged|legal privilege|intended recipient|unauthorized|unauthorised|dissemination|prohibited)\b|if you (?:are not|have received)[\s\S]{0,120}\b(?:intended recipient|in error)\b[\s\S]{0,120}\b(?:notify|delete|destroy|prohibited)\b|please consider the environment before printing)/i;
  const SOCIAL_LINK_RE = /(?:linkedin\.com|facebook\.com|instagram\.com|twitter\.com|x\.com\/|youtube\.com|tiktok\.com)/i;
  const BOILERPLATE_ALT_RE = /(?:linkedin|facebook|fb[_-]?icon|instagram|ig[_-]?logo|twitter|youtube|tiktok|social[_-]?icon|email[_ -]?marketing|marketing[_ -]?banner|christmas|holiday[_ -]?banner|^banner$|signature|footer[_ -]?logo)/i;
  const SIGNOFF_LINE_RE = /^(?:(?:best|kind|warm|many)?\s*(?:regards|wishes|thanks)|thanks?(?:\s+(?:again|so much|very much|a lot))?|thank you(?:\s+(?:again|so much|very much))?|sincerely|cheers|yours\s+(?:sincerely|faithfully|truly)|all the best|talk soon|take care|regards|kr|br|rgds|tx|thx)[,!.\s]*$/i;
  const CONTACT_META_RE = /(?:\b(?:managing director|director|manager|developer|specialist|engineer|consultant|coordinator|assistant|executive|founder|ceo|cto|cfo|abn|acn|acl|ph|tel|mob|mobile|phone|direct line|general line|office|fax|www\.)\b|\+?\d[\d\s().-]{7,}\d|https?:\/\/(?:www\.)?(?:linkedin|facebook|instagram|twitter|x|youtube)\.com|\b(?:pty\s+ltd|ltd|inc|llc)\b|\b(?:qld|nsw|vic|wa|sa|tas|act|nt)\s+\d{4}\b|please note,\s*i do not work)/i;
  const IMAGE_TOKEN_ONLY_RE = /^__ZDE_IMG_\d+__$/;

  function isZohoMimeImageUrl(resolvedUrl) {
    if (/^data:image\//i.test(resolvedUrl)) return true;
    try {
      const parsed = new URL(resolvedUrl, location.origin);
      if (parsed.origin !== location.origin) return false;
      return /\/(?:inlineImages|attachments)\//i.test(parsed.pathname) || /\/mail\/ImageDisplay/i.test(parsed.pathname);
    } catch {
      return false;
    }
  }

  function parseNumericPx(raw) {
    if (raw == null) return null;
    const m = String(raw).trim().match(/^(\d+(?:\.\d+)?)(?:px)?$/i);
    return m ? Number(m[1]) : null;
  }

  function getDeclaredImgSize(imgEl) {
    const style = imgEl.getAttribute("style") || "";
    const styleW = style.match(/(?:^|;)\s*width\s*:\s*(\d+(?:\.\d+)?)px/i);
    const styleH = style.match(/(?:^|;)\s*height\s*:\s*(\d+(?:\.\d+)?)px/i);
    const w = styleW ? Number(styleW[1]) : parseNumericPx(imgEl.getAttribute("width"));
    const h = styleH ? Number(styleH[1]) : parseNumericPx(imgEl.getAttribute("height"));
    return { w, h };
  }

  function isUnwantedBoilerplateImg(imgEl, rawSrc, alt) {
    const style = (imgEl.getAttribute("style") || "").toLowerCase();
    if (/display\s*:\s*none|visibility\s*:\s*hidden/i.test(style)) return true;

    const { w, h } = getDeclaredImgSize(imgEl);
    // Tiny icons (social icons like 22x20, tracking pixels 1x1, spacer gifs)
    if ((w !== null && w <= 48) || (h !== null && h <= 48)) return true;

    // Clickable link-wrapped images (social icons, company logos, marketing banners)
    if (imgEl.closest("a[href]")) return true;

    // Explicit signature / footer / disclaimer containers
    if (imgEl.closest('[class*="signature" i], [id*="signature" i], [data-smartmail="gmail_signature"], [class*="disclaimer" i], [id*="disclaimer" i], footer')) {
      return true;
    }

    // Known social icon / marketing banner alt text
    if (alt && BOILERPLATE_ALT_RE.test(alt)) return true;

    // Only keep MIME-uploaded inline images (same-origin Zoho inline/attachment images or data: URIs)
    let resolved = rawSrc;
    if (!/^data:/i.test(rawSrc)) {
      try {
        resolved = new URL(rawSrc, location.origin).href;
      } catch {
        return true;
      }
    }
    if (!isZohoMimeImageUrl(resolved)) return true;

    return false;
  }

  function stripSignatureHtmlBlocks(fragment) {
    // 1. Explicit signature & disclaimer wrappers
    fragment.querySelectorAll(
      '.gmail_signature, .zmail_signature, [data-smartmail="gmail_signature"], [id="Signature" i], [id^="Signature" i], [class*="gmail_signature" i], [class*="zmail_signature" i], [id*="disclaimer" i], [class*="disclaimer" i]'
    ).forEach((el) => el.remove());

    // 2. Legal confidentiality disclaimer blocks (tables, divs, paragraphs)
    for (const el of [...fragment.querySelectorAll("table, p, div")]) {
      if (!el.isConnected) continue;
      // Only remove leaf-ish or single-block disclaimers so we don't delete an outer wrapper containing the whole email
      const text = (el.textContent || "").replace(/\s+/g, " ").trim();
      if (text.length >= 80 && text.length <= 1600 && LEGAL_DISCLAIMER_RE.test(text)) {
        // Make sure it doesn't contain substantive content tables/lists above it
        if (el.tagName === "TABLE" || el.querySelectorAll("p, div, table").length <= 4) {
          el.remove();
        }
      }
    }

    // 3. Outlook/Exclaimer signature card tables (contain social links or contact card + link-wrapped banners)
    for (const table of [...fragment.querySelectorAll("table")]) {
      if (!table.isConnected) continue;
      const text = (table.textContent || "").replace(/\s+/g, " ").trim();
      const links = [...table.querySelectorAll("a[href]")].map((a) => a.getAttribute("href") || "");
      const hasSocialLinks = links.some((href) => SOCIAL_LINK_RE.test(href));
      const imgs = [...table.querySelectorAll("img")];
      const allImgsLinked = imgs.length > 0 && imgs.every((img) => Boolean(img.closest("a[href]")));

      if (text.length <= 600 && (hasSocialLinks || (allImgsLinked && CONTACT_META_RE.test(text)))) {
        table.remove();
      }
    }
  }

  function isStandaloneLinkLine(plain) {
    return /^\[[^\]]+\]\(<(?:mailto:|https?:\/\/)[^>]+>\)$/.test(plain) || /^[\w.+-]+@[\w.-]+\.[a-z]{2,}$/i.test(plain);
  }

  function isSignatureLine(line) {
    const plain = line.replace(/\*\*/g, "").replace(/`/g, "").replace(/[\u200B-\u200D\uFEFF]/g, "").trim();
    if (!plain) return true;
    if (IMAGE_TOKEN_ONLY_RE.test(plain)) return true;
    if (LEGAL_DISCLAIMER_RE.test(plain)) return true;
    if (isStandaloneLinkLine(plain)) return true;
    // Never treat an inline @mention sentence (e.g. "[@Ben](<mailto:...>) please add...") as a signature line
    if (/^\[@[^\]]+\]\(<mailto:/i.test(plain)) return false;
    // Pipe table containing contact/social/disclaimer metadata
    if (/^\|.*\|$/.test(plain) && (CONTACT_META_RE.test(plain) || LEGAL_DISCLAIMER_RE.test(plain) || /^\|[\s:|-]+\|$/.test(plain))) {
      return true;
    }
    // Reject multi-clause prose sentences unless they're explicit contact metadata (e.g. "General line: 1300 ... (then press 4)")
    const wordCount = plain.split(/\s+/).length;
    if (CONTACT_META_RE.test(plain) && wordCount <= 14) return true;
    // Short name / role / company / sign-off line (no sentence punctuation, <= 55 chars, <= 6 words)
    if (plain.length <= 55 && wordCount <= 6 && !/[?!]/.test(plain) && !/\.\s+\S/.test(plain) && !/^(?:\d+\.|-)\s+/.test(plain)) {
      return true;
    }
    return false;
  }

  function stripTrailingSignatureText(markdown) {
    const lines = markdown.split("\n");
    // Strip trailing empty lines and zero-width spaces
    while (lines.length && !lines[lines.length - 1].replace(/[\u200B-\u200D\uFEFF\s]/g, "")) {
      lines.pop();
    }
    if (!lines.length) return "";

    // Strip any trailing standalone confidentiality disclaimer lines/tables
    for (let i = lines.length - 1; i >= Math.max(0, lines.length - 12); i--) {
      if (LEGAL_DISCLAIMER_RE.test(lines[i])) {
        // Also drop markdown table separator immediately following if present
        let cut = i;
        while (cut > 0 && /^\|[\s:|-]+\|$/.test(lines[cut - 1].trim())) cut--;
        lines.splice(cut);
        while (lines.length && !lines[lines.length - 1].replace(/[\u200B-\u200D\uFEFF\s]/g, "")) lines.pop();
        break;
      }
    }

    // Look in the last 14 lines for a signature start (sign-off line or "--")
    const searchStart = Math.max(0, lines.length - 14);
    for (let i = searchStart; i < lines.length; i++) {
      const cleaned = lines[i].replace(/\*\*/g, "").replace(/[\u200B-\u200D\uFEFF]/g, "").trim();
      if (!cleaned) continue;

      const isDelimiter = cleaned === "--" || cleaned === "—";
      const isSignOff = SIGNOFF_LINE_RE.test(cleaned);
      if (!isDelimiter && !isSignOff) continue;

      const tail = lines.slice(i + 1).filter((l) => l.replace(/[\u200B-\u200D\uFEFF\s]/g, "").length > 0);
      // Require at least 1 signature line after a sign-off (so a standalone "Thanks!" message isn't erased!)
      if (tail.length >= 1 && tail.length <= 9 && tail.every(isSignatureLine)) {
        // Keep the sign-off only if removing it would empty the whole message
        const before = lines.slice(0, i).join("\n").replace(/[\u200B-\u200D\uFEFF\s]+$/g, "").trim();
        if (before.length > 0) {
          return before;
        }
      }
    }

    // Also catch signature blocks with NO "Best regards" line (e.g. Name + Job Title + Phone/Email/Company at very end)
    const nonEmptyIdx = [];
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].replace(/[\u200B-\u200D\uFEFF\s]/g, "").length > 0) nonEmptyIdx.push(i);
    }
    if (nonEmptyIdx.length >= 4) {
      const checkCount = Math.min(7, nonEmptyIdx.length - 1);
      for (let startOffset = checkCount; startOffset >= 2; startOffset--) {
        const cutLine = nonEmptyIdx[nonEmptyIdx.length - startOffset];
        const tailLines = nonEmptyIdx.slice(nonEmptyIdx.length - startOffset).map((idx) => lines[idx]);
        const contactHits = tailLines.filter((l) => {
          const plain = l.replace(/\*\*/g, "").replace(/[\u200B-\u200D\uFEFF]/g, "").trim();
          return CONTACT_META_RE.test(plain) || isStandaloneLinkLine(plain);
        }).length;
        if (contactHits >= 2 && tailLines.every(isSignatureLine)) {
          const before = lines.slice(0, cutLine).join("\n").replace(/[\u200B-\u200D\uFEFF\s]+$/g, "").trim();
          if (before.length > 0) return before;
        }
      }
    }

    return lines.join("\n").trim();
  }

  function cleanCommentMentions(markdown, mentions) {
    if (!markdown || !markdown.includes("zsu[@")) return markdown;
    const byId = new Map();
    for (const m of mentions || []) {
      const name = joinName(m) || m.name || m.firstName;
      if (m?.id && name) byId.set(String(m.id), name);
    }
    return markdown
      .replace(/zsu\[@team:\d+_([^\]]+)\]zsu/g, "@$1")
      .replace(/zsu\[@user:(\d+)(?:_([^\]]+))?\]zsu/g, (_, id, inlineName) => `@${inlineName || byId.get(id) || `user:${id}`}`);
  }

  function toMarkdown(content, contentType, options = {}) {
    const includeImages = Boolean(options.includeImages);
    const isComment = Boolean(options.isComment);
    const imageRefs = []; // { token, src, alt }

    if (!content) return { markdown: "", imageRefs };
    if (contentType && /plain/i.test(contentType) && !/html/i.test(contentType)) {
      let plain = removeInlineHistory(escapeText(content.replace(/\r\n?/g, "\n")).replace(/\n{3,}/g, "\n\n").trim());
      if (!isComment) plain = stripTrailingSignatureText(plain);
      return { markdown: plain, imageRefs };
    }

    // Detached template: email HTML is never injected into the live document.
    const template = document.createElement("template");
    template.innerHTML = content;
    template.content.querySelectorAll('script, style, meta, link, blockquote, .gmail_quote, .yahoo_quoted, [data-id="quotedContentDiv"]').forEach((element) => element.remove());
    if (!isComment) {
      stripSignatureHtmlBlocks(template.content);
    }

    function children(element) {
      return [...element.childNodes].map(convert).join("");
    }

    function convert(node) {
      if (node.nodeType === Node.TEXT_NODE) {
        return escapeText(node.textContent.replace(/\u00a0/g, " ").replace(/\s+/g, " "));
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return "";
      const tag = node.tagName.toLowerCase();
      if (tag === "br") return "\n";
      if (tag === "hr") return "\n\n---\n\n";
      if (tag === "img") {
        const rawSrc = (node.getAttribute("src") || "").trim();
        const alt = (node.getAttribute("alt") || "").trim();
        if (!rawSrc || isUnwantedBoilerplateImg(node, rawSrc, alt)) return "";
        if (/^cid:/i.test(rawSrc)) return "";

        if (includeImages) {
          let resolvedSrc = rawSrc;
          if (!/^data:/i.test(rawSrc)) {
            try {
              resolvedSrc = new URL(rawSrc, location.origin).href;
            } catch {
              resolvedSrc = "";
            }
          }
          if (resolvedSrc && isZohoMimeImageUrl(resolvedSrc)) {
            const token = `__ZDE_IMG_${imageRefs.length}__`;
            imageRefs.push({ token, src: resolvedSrc, alt });
            return `\n\n${token}\n\n`;
          }
          return "";
        }
        return alt ? `[Image: ${escapeText(alt)}]` : "[Inline image]";
      }
      if (tag === "pre") return `\n\n\`\`\`\n${node.textContent}\n\`\`\`\n\n`;
      if (tag === "ul" || tag === "ol") {
        let number = Number(node.getAttribute("start")) || 1;
        const items = [...node.children].filter((item) => item.tagName === "LI");
        return "\n\n" + items.map((item) => {
          const marker = tag === "ol" ? `${number++}. ` : "- ";
          return marker + children(item).trim().replace(/\n/g, "\n   ");
        }).join("\n") + "\n\n";
      }
      if (tag === "table") {
        const rows = [...node.rows].map((row) => [...row.cells].map((cell) => children(cell).trim().replace(/\n+/g, "<br>").replace(/\|/g, "\\|")));
        // Drop empty tables (e.g., layout tables left empty after removing footer images)
        if (!rows.length || rows.every((r) => r.every((c) => !c))) return "";
        const width = Math.max(...rows.map((row) => row.length));
        const rowText = (row) => "| " + Array.from({ length: width }, (_, index) => row[index] || "").join(" | ") + " |";
        return "\n\n" + rowText(rows[0]) + "\n" + rowText(Array(width).fill("---")) + "\n" + rows.slice(1).map(rowText).join("\n") + "\n\n";
      }
      const value = children(node);
      if (tag === "a") {
        const href = node.getAttribute("href") || "";
        const trimmedValue = value.trim();
        // If link only wrapped a stripped image (e.g., social icon or banner), drop the empty link too!
        if (!trimmedValue) return "";
        if (!/^(https?:|mailto:|tel:)/i.test(href)) return value;
        return `[${trimmedValue}](<${href.replace(/>/g, "%3E")}>)`;
      }
      if (tag === "strong" || tag === "b") return value.replace(/\S[\s\S]*\S|\S/, (part) => `**${part}**`);
      if (tag === "em" || tag === "i") return value;
      if (/^h[1-6]$/.test(tag)) return `\n\n${"#".repeat(Number(tag[1]))} ${value.trim()}\n\n`;
      if (["p", "div", "section", "article", "address"].includes(tag)) return `\n\n${value}\n\n`;
      return value;
    }

    let markdown = [...template.content.childNodes].map(convert).join("")
      .replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
    markdown = removeInlineHistory(markdown);
    if (!isComment) {
      markdown = stripTrailingSignatureText(markdown);
    }

    // Filter out imageRefs stripped by removeInlineHistory or stripTrailingSignatureText
    const activeRefs = imageRefs.filter((ref) => markdown.includes(ref.token));
    return { markdown, imageRefs: activeRefs };
  }

  function formatThreadType(thread) {
    const channel = (thread.channel || "EMAIL").toUpperCase();
    const isPrivate = thread.visibility === "private" || thread.isPrivate === true;
    const label = channel === "EMAIL"
      ? "Email"
      : channel.charAt(0) + channel.slice(1).toLowerCase().replace(/_/g, " ");
    return isPrivate ? `Private ${label.toLowerCase()}` : label;
  }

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
    // PNG: 89 50 4E 47 0D 0A 1A 0A
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) {
      return "image/png";
    }
    // JPEG: FF D8 FF
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
    // GIF87a / GIF89a
    if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return "image/gif";
    // RIFF....WEBP
    if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
      return "image/webp";
    }
    // BMP
    if (bytes[0] === 0x42 && bytes[1] === 0x4d) return "image/bmp";
    // SVG (text XML starting with <svg or <?xml ... <svg)
    const head = new TextDecoder("utf-8").decode(bytes.subarray(0, Math.min(256, bytes.length))).trimStart();
    if (/^(?:<\?xml[\s\S]{0,120})?<svg[\s>]/i.test(head)) return "image/svg+xml";
    return "";
  }

  async function inspectAndNormalizeImage(bytes, mimeType) {
    // Reject non-image payloads (e.g. Zoho HTTP 200 JSON INTERNAL_ERROR masquerading as image/png)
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
        // Corrupt or undecodable image bytes
        return null;
      }
    }

    if (!width || !height) return null;
    const ext = extFromMime(finalMime);
    return { bytes: finalBytes, mimeType: finalMime, ext, width, height };
  }

  async function fetchImagePayload(src) {
    // 1. data: URI
    if (/^data:image\//i.test(src)) {
      const m = src.match(/^data:([^;,]+)(;base64)?,(.*)$/i);
      if (!m) return null;
      const mimeType = m[1];
      const bytes = m[2] ? base64ToUint8Array(m[3]) : new TextEncoder().encode(decodeURIComponent(m[3]));
      return inspectAndNormalizeImage(bytes, mimeType);
    }

    // 2. Same-origin Zoho Desk image (inlineImages, etc.)
    const parsed = new URL(src, location.origin);
    if (parsed.origin === location.origin) {
      const res = await fetch(parsed.href, { credentials: "include" });
      if (!res.ok) return null;
      const ct = (res.headers.get("content-type") || "").toLowerCase();
      if (ct && !ct.includes("image/") && !ct.includes("octet-stream")) return null;
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (!bytes.length) return null;
      return inspectAndNormalizeImage(bytes, ct || "image/png");
    }

    // 3. External cross-origin image -> delegate to background service worker (bypasses CORS)
    if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.sendMessage) {
      const resp = await chrome.runtime.sendMessage({ type: "ZDE_FETCH_EXTERNAL_IMAGE", url: parsed.href });
      if (resp && resp.ok && resp.bytesBase64) {
        const bytes = base64ToUint8Array(resp.bytesBase64);
        if (!bytes.length) return null;
        return inspectAndNormalizeImage(bytes, resp.mimeType || "image/png");
      }
    }

    // Fallback: direct CORS fetch in case server permits it
    try {
      const res = await fetch(parsed.href, { mode: "cors" });
      if (!res.ok) return null;
      const ct = (res.headers.get("content-type") || "").toLowerCase();
      if (ct && !ct.includes("image/")) return null;
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (!bytes.length) return null;
      return inspectAndNormalizeImage(bytes, ct || "image/png");
    } catch {
      return null;
    }
  }

  /**
   * Quick metadata peek for the modal header (ticket #, title, conversation count).
   */
  async function peekTicketInfo() {
    const parsed = parseTicketUrl();
    if (!parsed) return null;
    const orgData = await apiFetchJson(`${parsed.apiBase}/organizations`);
    const orgList = orgData?.data || [];
    const org = orgList.find((o) => o.portalName === parsed.portal || o.sanitizedPortalName === parsed.portal) || orgList[0];
    if (!org?.id) throw new Error("Cannot determine the Zoho Desk orgId for this portal.");
    const headers = { orgId: String(org.id), featureflags: FEATURE_FLAGS };
    const ticket = await apiFetchJson(`${parsed.ticketBase}?include=secondaryContacts,departments,contacts,products,assignee,team,contract,source,skills,isRead`, headers);
    return {
      ...parsed,
      orgId: String(org.id),
      headers,
      ticket,
      ticketNumber: String(ticket.ticketNumber || document.title.match(/#(\d+)/)?.[1] || parsed.ticketId),
      title: (ticket.subject || "").trim() || "Untitled Ticket"
    };
  }

  /**
   * Full or incremental ticket export fetch + normalization + optional image downloads.
   */
  async function fetchTicketExport(options = {}) {
    const {
      includeImages = false,
      existingCache = null,
      prefetchedContext = null,
      onProgress = () => {}
    } = options;

    const startedAt = performance.now();
    const parsed = parseTicketUrl();
    if (!parsed) throw new Error("Open a Zoho Desk ticket page before exporting.");

    onProgress({ phase: "meta", percent: 5, text: "Loading ticket metadata and conversation list..." });

    let orgId = prefetchedContext?.orgId;
    let headers = prefetchedContext?.headers;
    if (!orgId) {
      const orgData = await apiFetchJson(`${parsed.apiBase}/organizations`);
      const orgList = orgData?.data || [];
      const org = orgList.find((o) => o.portalName === parsed.portal || o.sanitizedPortalName === parsed.portal) || orgList[0];
      if (!org?.id) throw new Error("Cannot determine the Zoho Desk orgId for this portal.");
      orgId = String(org.id);
      headers = { orgId, featureflags: FEATURE_FLAGS };
    }

    const [ticket, myInfo, firstPage] = await Promise.all([
      prefetchedContext?.ticket
        ? Promise.resolve(prefetchedContext.ticket)
        : apiFetchJson(`${parsed.ticketBase}?include=secondaryContacts,departments,contacts,products,assignee,team,contract,source,skills,isRead`, headers),
      apiFetchJson(`${parsed.apiBase}/myinfo`, headers).catch(() => null),
      apiFetchJson(`${parsed.ticketBase}/conversations?from=1&limit=${PAGE_SIZE}&include=mentions,source`, headers)
    ]);

    if (!ticket) throw new Error("Failed to load ticket metadata from Zoho Desk API.");
    const timeZone = myInfo?.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone;
    const formatTime = makeTimeFormatter(timeZone);

    // Paginate all conversations
    const seen = new Map();
    const addPage = (page) => {
      const list = page?.data || [];
      for (const item of list) {
        if (item?.id && !seen.has(item.id)) seen.set(item.id, item);
      }
      return list.length;
    };
    let lastPageCount = addPage(firstPage);
    for (let from = 1 + PAGE_SIZE; lastPageCount === PAGE_SIZE; from += PAGE_SIZE) {
      const nextPage = await apiFetchJson(`${parsed.ticketBase}/conversations?from=${from}&limit=${PAGE_SIZE}&include=mentions,source`, headers);
      lastPageCount = addPage(nextPage);
    }

    const conversations = [...seen.values()];
    const threadItems = conversations.filter((item) => item.type !== "comment");

    // Decide which threads can be reused from existingCache vs need live fetch
    const cacheCompatible = (existingCache?.meta?.version || 0) >= CACHE_VERSION;
    const cachedRecordsById = cacheCompatible ? (existingCache?.recordsById || new Map()) : new Map();
    const cachedImagesByFilename = cacheCompatible ? (existingCache?.imagesByFilename || new Map()) : new Map();
    const reusableIds = new Set();
    const threadsToFetch = [];

    for (const item of threadItems) {
      const id = String(item.id);
      const cached = cachedRecordsById.get(id);
      if (cached) {
        const needsImageRefetch = includeImages && (
          cached.hasUnresolvedImagePlaceholder ||
          (cached.images || []).some((im) => !cachedImagesByFilename.has(im.filename))
        );
        if (!needsImageRefetch) {
          reusableIds.add(id);
          continue;
        }
      }
      threadsToFetch.push(item);
    }

    const reusedCount = reusableIds.size;
    if (threadsToFetch.length === 0) {
      onProgress({
        phase: "threads",
        percent: 65,
        text: reusedCount > 0
          ? `All ${reusedCount} threads reused from existing export (0 new to fetch)!`
          : "No email threads to fetch."
      });
    } else {
      const reuseNote = reusedCount > 0 ? ` (${reusedCount} reused from existing export)` : "";
      onProgress({
        phase: "threads",
        percent: 15,
        text: `Fetching ${threadsToFetch.length} thread${threadsToFetch.length === 1 ? "" : "s"}${reuseNote}...`
      });
    }

    // Parallel worker pool for missing threads
    const threadBodies = new Map();
    let nextIndex = 0;
    let completed = 0;

    async function worker() {
      while (nextIndex < threadsToFetch.length) {
        const index = nextIndex++;
        const item = threadsToFetch[index];
        let detail = await apiFetchJson(`${parsed.ticketBase}/threads/${item.id}`, headers);
        if (detail?.isContentTruncated && detail.fullContentURL) {
          const full = await apiFetchJson(detail.fullContentURL, headers).catch(() => null);
          if (full?.content) detail = { ...detail, content: full.content };
        }
        threadBodies.set(String(item.id), detail || item);
        completed++;
        const pct = 15 + Math.round((completed / Math.max(1, threadsToFetch.length)) * 55);
        onProgress({
          phase: "threads",
          percent: pct,
          text: `Loaded ${completed}/${threadsToFetch.length} thread${threadsToFetch.length === 1 ? "" : "s"}${reusedCount > 0 ? ` (${reusedCount} reused)` : ""}...`
        });
      }
    }

    if (threadsToFetch.length > 0) {
      await Promise.all(Array.from({ length: Math.min(CONCURRENCY, threadsToFetch.length) }, worker));
    }

    // Build unified records and collect image tasks for newly parsed items
    const records = [];
    const pendingImages = []; // { record, token, src, alt }

    for (const item of conversations) {
      const id = String(item.id);
      if (item.type === "comment") {
        const isoTime = item.commentedTime || item.createdTime || "";
        const sortTime = Date.parse(isoTime) || 0;
        const attachments = (item.attachments || []).map((a) => ({
          name: a.name || "Unnamed attachment",
          size: formatBytes(a.size)
        }));
        const converted = toMarkdown(item.content, item.contentType, { includeImages, isComment: true });
        const rec = {
          id,
          author: joinName(item.commenter) || "Unknown",
          timestamp: formatTime(isoTime),
          sortTime,
          isComment: true,
          typeLabel: item.isPublic ? "Comment" : "Private comment",
          edited: Boolean(item.modifiedTime && item.commentedTime && item.modifiedTime !== item.commentedTime),
          from: "",
          to: "",
          cc: "",
          bcc: "",
          body: cleanCommentMentions(converted.markdown, item.mentions),
          attachments,
          images: []
        };
        for (const ref of converted.imageRefs) {
          pendingImages.push({ record: rec, ...ref });
        }
        records.push(rec);
      } else if (reusableIds.has(id)) {
        const cached = cachedRecordsById.get(id);
        const isoTime = item.createdTime || "";
        const sortTime = Date.parse(isoTime) || cached.sortTime || 0;
        let body = cached.body || "";
        let images = cached.images || [];
        if (!includeImages && images.length > 0) {
          // Strip local image links cleanly if user turned images OFF during an update
          body = body.replace(/!\[([^\]]*)\]\((?:\.\/)?images\/[^)\s]+\)/g, (_, alt) => (alt ? `[Image: ${alt}]` : "[Inline image]"));
          images = [];
        }
        records.push({
          ...cached,
          sortTime,
          body,
          images
        });
      } else {
        const detail = threadBodies.get(id) || item;
        const isoTime = detail.createdTime || item.createdTime || "";
        const sortTime = Date.parse(isoTime) || 0;
        const attachments = (detail.attachments || []).map((a) => ({
          name: a.name || "Unnamed attachment",
          size: formatBytes(a.size)
        }));
        const converted = toMarkdown(detail.content, detail.contentType || item.contentType, { includeImages, isComment: false });
        const rec = {
          id,
          author: joinName(detail.author || item.author) || detail.fromEmailAddress || item.fromEmailAddress || "Unknown",
          timestamp: formatTime(isoTime),
          sortTime,
          isComment: false,
          typeLabel: formatThreadType(detail),
          edited: false,
          from: detail.fromEmailAddress || item.fromEmailAddress || "",
          to: detail.to || item.to || "",
          cc: detail.cc || item.cc || "",
          bcc: detail.bcc || item.bcc || "",
          body: converted.markdown,
          attachments,
          images: []
        };
        for (const ref of converted.imageRefs) {
          pendingImages.push({ record: rec, ...ref });
        }
        records.push(rec);
      }
    }

    // Download displayed images (deduplicated by URL and by content hash!)
    const imagesByFilename = new Map();
    // Seed with cached images still referenced by reused records
    if (includeImages) {
      for (const rec of records) {
        for (const im of rec.images || []) {
          const cachedImg = cachedImagesByFilename.get(im.filename);
          if (cachedImg && !imagesByFilename.has(im.filename)) {
            imagesByFilename.set(im.filename, cachedImg);
          }
        }
      }
    }

    let imagesDownloaded = 0;
    let imagesFailed = 0;

    if (includeImages && pendingImages.length > 0) {
      const uniqueUrls = [...new Set(pendingImages.map((p) => p.src))];
      onProgress({
        phase: "images",
        percent: 72,
        text: `Downloading ${uniqueUrls.length} displayed image${uniqueUrls.length === 1 ? "" : "s"}...`
      });

      const urlResults = new Map(); // src -> payload | null
      let imgIdx = 0;
      let imgDone = 0;

      async function imgWorker() {
        while (imgIdx < uniqueUrls.length) {
          const src = uniqueUrls[imgIdx++];
          let payload = null;
          try {
            payload = await fetchImagePayload(src);
            // Filter out tiny icon/pixel images revealed after decode
            if (payload && (payload.width <= 48 || payload.height <= 48)) {
              payload = { isFilteredOut: true };
            }
          } catch {
            payload = null;
          }
          urlResults.set(src, payload);
          imgDone++;
          const pct = 72 + Math.round((imgDone / uniqueUrls.length) * 18);
          onProgress({
            phase: "images",
            percent: pct,
            text: `Downloaded ${imgDone}/${uniqueUrls.length} image${uniqueUrls.length === 1 ? "" : "s"}...`
          });
        }
      }

      await Promise.all(Array.from({ length: Math.min(IMAGE_CONCURRENCY, uniqueUrls.length) }, imgWorker));

      // Detect repeated boilerplate logos (same image hash appearing across 3+ different email threads)
      const hashThreadSets = new Map();
      for (const task of pendingImages) {
        const result = urlResults.get(task.src);
        if (!result || result.isFilteredOut || !result.bytes) continue;
        const hash = `${result.bytes.length}-${ZDE.zip.crc32(result.bytes)}`;
        if (!hashThreadSets.has(hash)) hashThreadSets.set(hash, new Set());
        if (!task.record.isComment) hashThreadSets.get(hash).add(task.record.id);
      }
      const repeatedLogoHashes = new Set();
      for (const [hash, threadSet] of hashThreadSets.entries()) {
        if (threadSet.size >= 3) repeatedLogoHashes.add(hash);
      }

      // Content-hash dedup so any remaining identical image is saved once
      const contentHashToFilename = new Map();
      for (const [filename, img] of imagesByFilename.entries()) {
        if (img.bytes && img.bytes.length) {
          const hash = `${img.bytes.length}-${ZDE.zip.crc32(img.bytes)}`;
          contentHashToFilename.set(hash, filename);
        }
      }

      let nextImgSeq = imagesByFilename.size + 1;

      for (const task of pendingImages) {
        const result = urlResults.get(task.src);
        if (result && result.isFilteredOut) {
          task.record.body = task.record.body.replace(task.token, "").replace(/\n{3,}/g, "\n\n").trim();
          continue;
        }
        if (!result || !result.bytes) {
          imagesFailed++;
          const fallback = task.alt ? `[Image unavailable: ${escapeText(task.alt)}]` : "[Inline image unavailable]";
          task.record.body = task.record.body.replace(task.token, fallback);
          continue;
        }

        const hash = `${result.bytes.length}-${ZDE.zip.crc32(result.bytes)}`;
        if (repeatedLogoHashes.has(hash)) {
          task.record.body = task.record.body.replace(task.token, "").replace(/\n{3,}/g, "\n\n").trim();
          continue;
        }

        let filename = contentHashToFilename.get(hash);
        if (!filename) {
          const pad = String(nextImgSeq++).padStart(2, "0");
          filename = `image-${pad}.${result.ext}`;
          while (imagesByFilename.has(filename)) {
            filename = `image-${String(nextImgSeq++).padStart(2, "0")}.${result.ext}`;
          }
          contentHashToFilename.set(hash, filename);
          imagesByFilename.set(filename, {
            filename,
            bytes: result.bytes,
            mimeType: result.mimeType,
            ext: result.ext,
            width: result.width,
            height: result.height
          });
          imagesDownloaded++;
        }

        const safeAlt = (task.alt || "Image").replace(/[\[\]\r\n]/g, " ").trim() || "Image";
        task.record.body = task.record.body.replace(task.token, `![${safeAlt}](./images/${filename})`);
        task.record.images.push({ filename, alt: safeAlt });
      }
    }

    // Newest first
    const ordered = records.sort((a, b) => b.sortTime - a.sortTime);
    const ticketNumber = String(ticket.ticketNumber || document.title.match(/#(\d+)/)?.[1] || parsed.ticketId);
    const title = (ticket.subject || "").trim() || "Untitled Ticket";

    return {
      doc: {
        ticketId: parsed.ticketId,
        ticketNumber,
        title,
        ticketUrl: parsed.ticketUrl,
        exportedAt: new Date().toISOString(),
        timeZone,
        meta: {
          contact: joinName(ticket.contact) || ticket.email || "",
          owner: joinName(ticket.assignee) || "",
          status: ticket.status || "",
          department: ticket.department?.name || "",
          dueDate: ticket.dueDate ? formatTime(ticket.dueDate) : "",
          created: ticket.createdTime ? formatTime(ticket.createdTime) : ""
        },
        records: ordered
      },
      imagesByFilename,
      stats: {
        totalConversations: ordered.length,
        fetchedThreads: threadsToFetch.length,
        reusedThreads: reusedCount,
        imagesSaved: imagesByFilename.size,
        imagesNewlyDownloaded: imagesDownloaded,
        imagesFailed,
        elapsedSec: Number(((performance.now() - startedAt) / 1000).toFixed(2))
      }
    };
  }

  ZDE.zohoApi = {
    parseTicketUrl,
    peekTicketInfo,
    fetchTicketExport
  };
})(typeof globalThis !== "undefined" ? globalThis : self);
