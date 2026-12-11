// Canonical Markdown serializer and backwards-compatible incremental cache parser.
(function initZeMarkdownWriter(global) {
  const ZE = (global.ZE = global.ZE || {});

  // Supports both new unified marker and legacy zoho-desk-exporter marker
  const CACHE_MARKER_RE = /\n?<!--\s*zoho-(?:desk-)?exporter:(\{[\s\S]*?\})\s*-->\s*$/;

  function renderAttachmentsMd(attachments, escapeText) {
    if (!attachments || !attachments.length) return [];
    const lines = ["**Attachments**", ""];
    for (const att of attachments) {
      const label = escapeText(att.name || "Unnamed attachment");
      const sizeSuffix = att.size ? ` (${att.size})` : "";
      if (att.url && /^https?:\/\//i.test(att.url)) {
        lines.push(`- [${label}](<${att.url.replace(/>/g, "%3E")}>)${sizeSuffix}`);
      } else {
        lines.push(`- ${label}${sizeSuffix}`);
      }
    }
    lines.push("");
    return lines;
  }

  function applyImageRelPrefix(body, includeImages, imageRelPrefix) {
    if (!body || !includeImages || imageRelPrefix === "./images/") return body || "";
    return body.replace(/!\[([^\]]*)\]\(\.\/images\//g, `![$1](${imageRelPrefix}`);
  }

  function buildMarkdown(doc, options = {}) {
    const escapeText = ZE.http.escapeMdText;
    const includeImages = Boolean(options.includeImages);
    const imageRelPrefix = options.imageRelPrefix || "./images/";
    const records = doc.records || [];

    const lines = [
      `# ${escapeText(doc.displayKey)} — ${escapeText(doc.title)}`,
      ""
    ];

    if (doc.sourceUrl) {
      lines.push(`[${escapeText(doc.sourceLinkLabel || "Open in Zoho")}](${doc.sourceUrl})`, "");
    }

    lines.push(
      `- Exported: ${doc.exportedAt || new Date().toISOString()}`,
      `- ${doc.sectionTitle || "Items"}: ${records.length}`,
      `- Order: ${doc.itemOrderNote || "oldest first; newest last."}`
    );
    for (const note of doc.notes || []) {
      if (note) lines.push(`- ${note}`);
    }
    lines.push("");

    for (const field of doc.metaFields || []) {
      if (field?.label && field?.value) {
        lines.push(`- ${escapeText(field.label)}: ${escapeText(field.value)}`);
      }
    }

    if (doc.description && (doc.description.body || (doc.description.attachments && doc.description.attachments.length))) {
      lines.push("", "## Description", "");
      if (doc.description.body) {
        lines.push(applyImageRelPrefix(doc.description.body, includeImages, imageRelPrefix), "");
      }
      if (doc.description.attachments?.length) {
        lines.push(...renderAttachmentsMd(doc.description.attachments, escapeText));
      }
    }

    lines.push("", `## ${doc.sectionTitle || "Items"}`, "");

    const idLabel = doc.idFieldLabel || "ID";
    for (let index = 0; index < records.length; index++) {
      const record = records[index];
      lines.push(`### ${index + 1}. ${escapeText(record.author)} — ${record.timestamp}`, "");
      if (record.typeLabel) lines.push(`- Type: ${record.typeLabel}`);
      lines.push(`- ${idLabel}: ${record.id}`);
      if (record.edited) lines.push("- Edited: yes; the current version is exported.");
      for (const h of record.headers || []) {
        if (h?.label && h?.value) {
          lines.push(`- ${escapeText(h.label)}: ${escapeText(h.value)}`);
        }
      }

      const body = applyImageRelPrefix(record.body || "", includeImages, imageRelPrefix);
      lines.push("", body || doc.emptyBodyText || "[Empty message.]", "");

      if (record.attachments && record.attachments.length) {
        lines.push(...renderAttachmentsMd(record.attachments, escapeText));
      }
      lines.push("---", "");
    }

    // Store per-record updatedAt map inside cache marker so edited items invalidate cleanly
    const updatedAtById = {};
    for (const rec of records) {
      if (rec.id && rec.updatedAt) updatedAtById[String(rec.id)] = rec.updatedAt;
    }

    const cacheMeta = {
      version: doc.cacheVersion || 2,
      source: doc.source || "desk",
      entityKey: String(doc.entityKey),
      includeImages,
      exportedAt: doc.exportedAt || new Date().toISOString(),
      updatedAtById
    };
    lines.push(`<!-- zoho-exporter:${JSON.stringify(cacheMeta)} -->`);
    return lines.join("\n");
  }

  /**
   * Parse an existing exported .md file (v0/v1/v2 Desk or Projects) into an incremental cache.
   */
  function parseExistingMarkdown(markdownText) {
    const unescapeText = ZE.http.unescapeMdText;
    if (!markdownText || typeof markdownText !== "string") {
      return { meta: null, recordsById: new Map(), referencedImages: new Set() };
    }

    let meta = null;
    let content = markdownText.replace(/\r\n?/g, "\n");
    const markerMatch = content.match(CACHE_MARKER_RE);
    if (markerMatch) {
      try {
        meta = JSON.parse(markerMatch[1]);
      } catch {
        meta = null;
      }
      content = content.slice(0, markerMatch.index).trimEnd();
    }

    const h1Match = content.match(/^#\s+#?([^\s—]+)\s+—\s+(.+)$/m);
    if (!meta) {
      meta = {
        version: 0,
        source: content.includes("Zoho Projects") ? "projects" : "desk",
        entityKey: h1Match ? h1Match[1] : null,
        includeImages: /Inline(?: MIME)? images:\s*included/i.test(content) || /!\[[^\]]*\]\(\.?\/?images\//.test(content)
      };
    } else if (!meta.entityKey && meta.ticketNumber) {
      meta.entityKey = String(meta.ticketNumber);
    }

    const updatedAtById = meta.updatedAtById || {};
    const recordsById = new Map();
    const referencedImages = new Set();

    const sectionMatch = content.match(/\n##\s+(?:Conversations|Comments|Items)\n/);
    if (!sectionMatch) {
      return { meta, recordsById, referencedImages };
    }

    const sectionText = content.slice(sectionMatch.index + sectionMatch[0].length);
    const headingRe = /^###\s+\d+\.\s+(.+?)\s+—\s+([^\n]*)$/gm;
    const matches = [...sectionText.matchAll(headingRe)];

    for (let i = 0; i < matches.length; i++) {
      const m = matches[i];
      const author = unescapeText(m[1].trim());
      const timestamp = m[2].trim();
      const start = m.index + m[0].length;
      const end = i + 1 < matches.length ? matches[i + 1].index : sectionText.length;
      let block = sectionText.slice(start, end).trim();
      block = block.replace(/\n+---\s*$/, "").trim();

      const blockLines = block.split("\n");
      const metaMap = {};
      let bodyStartLine = 0;
      for (let lineIdx = 0; lineIdx < blockLines.length; lineIdx++) {
        const line = blockLines[lineIdx];
        if (!line.trim()) {
          bodyStartLine = lineIdx + 1;
          break;
        }
        const kv = line.match(/^-\s+([^:]+):\s*(.*)$/);
        if (kv) {
          metaMap[kv[1].trim()] = kv[2].trim();
          bodyStartLine = lineIdx + 1;
        } else {
          bodyStartLine = lineIdx;
          break;
        }
      }

      const id = metaMap["Conversation ID"] || metaMap["Comment ID"] || metaMap["ID"];
      if (!id) continue;

      let remaining = blockLines.slice(bodyStartLine).join("\n").trim();

      const attachments = [];
      const attMatch = remaining.match(/\n\n\*\*Attachments\*\*\n\n([\s\S]+)$/);
      if (attMatch) {
        remaining = remaining.slice(0, attMatch.index).trim();
        for (const attLine of attMatch[1].split("\n")) {
          const linked = attLine.match(/^-\s+\[([^\]]+)\]\(<?([^)>]+)>?\)(?:\s+\(([^()]+)\))?\s*$/);
          if (linked) {
            attachments.push({
              name: unescapeText(linked[1].trim()),
              url: linked[2].trim(),
              size: linked[3] ? linked[3].trim() : ""
            });
            continue;
          }
          const plain = attLine.match(/^-\s+(.+?)(?:\s+\(([^()]+)\))?\s*$/);
          if (plain) {
            attachments.push({
              name: unescapeText(plain[1].trim()),
              url: "",
              size: plain[2] ? plain[2].trim() : ""
            });
          }
        }
      }

      if (remaining === "[The message body is empty or contains only quoted history.]" || remaining === "[Empty comment.]") {
        remaining = "";
      }

      const images = [];
      const imgRe = /!\[([^\]]*)\]\((?:\.\/)?images\/([^)\s]+)\)/g;
      let imgMatch;
      while ((imgMatch = imgRe.exec(remaining)) !== null) {
        const filename = decodeURIComponent(imgMatch[2]);
        referencedImages.add(filename);
        images.push({ filename, alt: unescapeText(imgMatch[1]) });
      }

      const headers = [];
      for (const label of ["From", "To", "Cc", "Bcc"]) {
        if (metaMap[label]) headers.push({ label, value: unescapeText(metaMap[label]) });
      }

      const hasUnresolvedImagePlaceholder = /\[(?:Inline image\]|Image:\s*[^\]]*\])/.test(remaining);

      recordsById.set(String(id), {
        id: String(id),
        author,
        timestamp,
        updatedAt: updatedAtById[String(id)] || "",
        sortTime: 0,
        typeLabel: metaMap["Type"] || "Email",
        edited: Boolean(metaMap["Edited"]),
        headers,
        body: remaining,
        attachments,
        images,
        hasUnresolvedImagePlaceholder,
        fromCache: true
      });
    }

    return { meta, recordsById, referencedImages };
  }

  ZE.markdown = {
    buildMarkdown,
    parseExistingMarkdown
  };
})(typeof globalThis !== "undefined" ? globalThis : self);
