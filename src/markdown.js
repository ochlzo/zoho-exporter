// Markdown serializer and incremental parser for Zoho Desk ticket exports.
(function initZdeMarkdown(global) {
  const ZDE = (global.ZDE = global.ZDE || {});

  const CACHE_MARKER_RE = /\n?<!--\s*zoho-desk-exporter:(\{[\s\S]*?\})\s*-->\s*$/;

  function escapeText(value) {
    return String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }

  function unescapeText(value) {
    return String(value ?? "").replace(/&gt;/g, ">").replace(/&lt;/g, "<").replace(/&amp;/g, "&");
  }

  function sanitizeFilenameBase(ticketNumber, title) {
    const cleanTitle = (title || "Untitled Ticket")
      .replace(/[<>:"/\\|?*\x00-\x1F]/g, "-")
      .replace(/\s+/g, " ")
      .trim()
      .replace(/\.+$/, "")
      .slice(0, 100);
    return `${ticketNumber}-${cleanTitle || "Untitled-Ticket"}`;
  }

  function buildMarkdown(doc, options = {}) {
    const includeImages = Boolean(options.includeImages);
    const imageRelPrefix = options.imageRelPrefix || "./images/";
    const records = doc.records || [];

    const lines = [
      `# #${doc.ticketNumber} — ${escapeText(doc.title)}`,
      "",
      `[Open ticket in Zoho Desk](${doc.ticketUrl})`,
      "",
      `- Exported: ${doc.exportedAt || new Date().toISOString()}`,
      `- Conversations: ${records.length}`,
      "- Order: newest first; oldest last.",
      `- Timestamps: ${doc.timeZone} (matching Zoho Desk display).`,
      `- Quoted history & email signatures: excluded. Inline MIME images: ${includeImages ? "included" : "not included"}. Attachment contents: not included.`,
      ""
    ];

    const metaFields = [
      ["Contact", doc.meta?.contact],
      ["Owner", doc.meta?.owner],
      ["Status", doc.meta?.status],
      ["Department", doc.meta?.department],
      ["Due date", doc.meta?.dueDate],
      ["Created", doc.meta?.created]
    ];
    for (const [label, value] of metaFields) {
      if (value) lines.push(`- ${label}: ${escapeText(value)}`);
    }

    lines.push("", "## Conversations", "");

    for (let index = 0; index < records.length; index++) {
      const record = records[index];
      lines.push(`### ${index + 1}. ${escapeText(record.author)} — ${record.timestamp}`, "");
      lines.push(`- Type: ${record.typeLabel}`, `- Conversation ID: ${record.id}`);
      if (record.edited) lines.push("- Edited: yes; the current comment version is exported.");
      for (const [label, key] of [["From", "from"], ["To", "to"], ["Cc", "cc"], ["Bcc", "bcc"]]) {
        if (record[key]) lines.push(`- ${label}: ${escapeText(record[key])}`);
      }

      let body = record.body || "";
      if (includeImages && imageRelPrefix !== "./images/") {
        body = body.replace(/!\[([^\]]*)\]\(\.\/images\//g, `![$1](${imageRelPrefix}`);
      }
      lines.push("", body || "[The message body is empty or contains only quoted history.]", "");

      if (record.attachments && record.attachments.length) {
        lines.push("**Attachments**", "");
        for (const attachment of record.attachments) {
          lines.push(`- ${escapeText(attachment.name)}${attachment.size ? ` (${attachment.size})` : ""}`);
        }
        lines.push("");
      }
      lines.push("---", "");
    }

    const cacheMeta = {
      version: 2,
      ticketNumber: String(doc.ticketNumber),
      includeImages,
      exportedAt: doc.exportedAt || new Date().toISOString()
    };
    lines.push(`<!-- zoho-desk-exporter:${JSON.stringify(cacheMeta)} -->`);
    return lines.join("\n");
  }

  /**
   * Parse an existing exported .md file (either from this extension or the original console script)
   * into a cache of previously exported conversation records keyed by Conversation ID.
   */
  function parseExistingMarkdown(markdownText) {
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

    // Extract ticket number from H1 if not in marker
    const h1Match = content.match(/^#\s+#(\d+)\s+—\s+(.+)$/m);
    if (!meta) {
      meta = {
        version: 0,
        ticketNumber: h1Match ? h1Match[1] : null,
        includeImages: /Inline images:\s*included/i.test(content) || /!\[[^\]]*\]\(\.?\/?images\//.test(content)
      };
    }

    const recordsById = new Map();
    const referencedImages = new Set();

    const convHeaderIdx = content.indexOf("\n## Conversations\n");
    if (convHeaderIdx < 0) {
      return { meta, recordsById, referencedImages };
    }

    const convSection = content.slice(convHeaderIdx + "\n## Conversations\n".length);
    const headingRe = /^###\s+\d+\.\s+(.+?)\s+—\s+([^\n]*)$/gm;
    const matches = [...convSection.matchAll(headingRe)];

    for (let i = 0; i < matches.length; i++) {
      const m = matches[i];
      const author = unescapeText(m[1].trim());
      const timestamp = m[2].trim();
      const start = m.index + m[0].length;
      const end = i + 1 < matches.length ? matches[i + 1].index : convSection.length;
      let block = convSection.slice(start, end).trim();

      // Strip trailing horizontal rule separator
      block = block.replace(/\n+---\s*$/, "").trim();

      // Parse leading metadata bullet lines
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

      const id = metaMap["Conversation ID"];
      if (!id) continue;

      let remaining = blockLines.slice(bodyStartLine).join("\n").trim();

      // Extract trailing **Attachments** section if present
      const attachments = [];
      const attMatch = remaining.match(/\n\n\*\*Attachments\*\*\n\n([\s\S]+)$/);
      if (attMatch) {
        remaining = remaining.slice(0, attMatch.index).trim();
        for (const attLine of attMatch[1].split("\n")) {
          const am = attLine.match(/^-\s+(.+?)(?:\s+\(([^()]+)\))?\s*$/);
          if (am) {
            attachments.push({
              name: unescapeText(am[1].trim()),
              size: am[2] ? am[2].trim() : ""
            });
          }
        }
      }

      if (remaining === "[The message body is empty or contains only quoted history.]") {
        remaining = "";
      }

      // Detect linked local images in body
      const images = [];
      const imgRe = /!\[([^\]]*)\]\((?:\.\/)?images\/([^)\s]+)\)/g;
      let imgMatch;
      while ((imgMatch = imgRe.exec(remaining)) !== null) {
        const filename = decodeURIComponent(imgMatch[2]);
        referencedImages.add(filename);
        images.push({ filename, alt: unescapeText(imgMatch[1]) });
      }

      const hasUnresolvedImagePlaceholder = /\[(?:Inline image\]|Image:\s*[^\]]*\])/.test(remaining);
      const typeLabel = metaMap["Type"] || "Email";
      const isComment = /comment/i.test(typeLabel);

      recordsById.set(String(id), {
        id: String(id),
        author,
        timestamp,
        sortTime: 0,
        isComment,
        typeLabel,
        edited: Boolean(metaMap["Edited"]),
        from: unescapeText(metaMap["From"] || ""),
        to: unescapeText(metaMap["To"] || ""),
        cc: unescapeText(metaMap["Cc"] || ""),
        bcc: unescapeText(metaMap["Bcc"] || ""),
        body: remaining,
        attachments,
        images,
        hasUnresolvedImagePlaceholder,
        fromCache: true
      });
    }

    return { meta, recordsById, referencedImages };
  }

  ZDE.markdown = {
    escapeText,
    unescapeText,
    sanitizeFilenameBase,
    buildMarkdown,
    parseExistingMarkdown
  };
})(typeof globalThis !== "undefined" ? globalThis : self);
