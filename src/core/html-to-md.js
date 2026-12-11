// Shared HTML -> Markdown converter with pluggable product-specific sanitization hooks.
(function initZeHtmlToMd(global) {
  const ZE = (global.ZE = global.ZE || {});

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

  /**
   * Convert HTML or plain text into normalized Markdown plus inline image placeholders.
   *
   * Options:
   * - includeImages: boolean
   * - baseOrigin: string (defaults to location.origin)
   * - preprocessFragment(fragment): optional DOM hook before conversion
   * - isAllowedImage(imgEl, resolvedSrc, alt): optional predicate; defaults to non-hidden non-cid images
   * - postprocessMarkdown(markdown): optional text cleanup hook
   */
  function convertHtmlToMarkdown(content, contentType = "text/html", options = {}) {
    const includeImages = Boolean(options.includeImages);
    const baseOrigin = options.baseOrigin || (typeof location !== "undefined" ? location.origin : "https://zoho.com");
    const preprocessFragment = typeof options.preprocessFragment === "function" ? options.preprocessFragment : null;
    const isAllowedImage = typeof options.isAllowedImage === "function" ? options.isAllowedImage : null;
    const postprocessMarkdown = typeof options.postprocessMarkdown === "function" ? options.postprocessMarkdown : null;
    const escapeText = ZE.http.escapeMdText;

    const imageRefs = [];
    if (!content) return { markdown: "", imageRefs };

    if (contentType && /plain/i.test(contentType) && !/html/i.test(contentType)) {
      let plain = escapeText(String(content).replace(/\r\n?/g, "\n")).replace(/\n{3,}/g, "\n\n").trim();
      if (postprocessMarkdown) plain = postprocessMarkdown(plain);
      return { markdown: plain.trim(), imageRefs };
    }

    const template = document.createElement("template");
    template.innerHTML = String(content);
    template.content.querySelectorAll("script, style, meta, link").forEach((el) => el.remove());
    if (preprocessFragment) {
      preprocessFragment(template.content);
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
        if (!rawSrc || /^cid:/i.test(rawSrc)) return "";

        const style = (node.getAttribute("style") || "").toLowerCase();
        if (/display\s*:\s*none|visibility\s*:\s*hidden/i.test(style)) return "";

        let resolvedSrc = rawSrc;
        if (!/^data:/i.test(rawSrc)) {
          try {
            resolvedSrc = new URL(rawSrc, baseOrigin).href;
          } catch {
            return "";
          }
        }

        if (isAllowedImage && !isAllowedImage(node, resolvedSrc, alt)) {
          return "";
        }

        if (includeImages) {
          const token = `__ZE_IMG_${imageRefs.length}__`;
          imageRefs.push({ token, src: resolvedSrc, alt });
          return `\n\n${token}\n\n`;
        }
        return alt ? `[Image: ${escapeText(alt)}]` : "[Inline image]";
      }

      if (tag === "pre") {
        return `\n\n\`\`\`\n${node.textContent}\n\`\`\`\n\n`;
      }

      if (tag === "code" && !node.closest("pre")) {
        const codeText = (node.textContent || "").trim();
        return codeText ? `\`${codeText.replace(/`/g, "'")}\`` : "";
      }

      if (tag === "ul" || tag === "ol") {
        let number = Number(node.getAttribute("start")) || 1;
        const items = [...node.children].filter((item) => item.tagName === "LI");
        return "\n\n" + items.map((item) => {
          const marker = tag === "ol" ? `${number++}. ` : "- ";
          return marker + children(item).trim().replace(/\n/g, "\n   ");
        }).join("\n") + "\n\n";
      }

      if (tag === "table") {
        const rows = [...node.rows].map((row) =>
          [...row.cells].map((cell) => children(cell).trim().replace(/\n+/g, "<br>").replace(/\|/g, "\\|"))
        );
        if (!rows.length || rows.every((r) => r.every((c) => !c))) return "";
        const width = Math.max(...rows.map((row) => row.length));
        const rowText = (row) => "| " + Array.from({ length: width }, (_, index) => row[index] || "").join(" | ") + " |";
        return "\n\n" + rowText(rows[0]) + "\n" + rowText(Array(width).fill("---")) + "\n" + rows.slice(1).map(rowText).join("\n") + "\n\n";
      }

      const value = children(node);

      if (tag === "a") {
        const href = (node.getAttribute("href") || "").trim();
        const trimmedValue = value.trim();
        if (!trimmedValue) return "";
        if (!/^(https?:|mailto:|tel:)/i.test(href)) return value;
        return `[${trimmedValue}](<${href.replace(/>/g, "%3E")}>)`;
      }

      if (tag === "strong" || tag === "b") {
        return value.replace(/\S[\s\S]*\S|\S/, (part) => `**${part}**`);
      }

      if (tag === "em" || tag === "i") return value;
      if (/^h[1-6]$/.test(tag)) return `\n\n${"#".repeat(Number(tag[1]))} ${value.trim()}\n\n`;
      if (["p", "div", "section", "article", "address", "blockquote"].includes(tag)) return `\n\n${value}\n\n`;
      return value;
    }

    let markdown = [...template.content.childNodes]
      .map(convert)
      .join("")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();

    if (postprocessMarkdown) {
      markdown = postprocessMarkdown(markdown).trim();
    }

    const activeRefs = imageRefs.filter((ref) => markdown.includes(ref.token));
    return { markdown, imageRefs: activeRefs };
  }

  ZE.htmlToMd = {
    parseNumericPx,
    getDeclaredImgSize,
    convertHtmlToMarkdown
  };
})(typeof globalThis !== "undefined" ? globalThis : self);
