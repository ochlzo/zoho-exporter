// Zoho Desk adapter: REST v1 API, email boilerplate/signature cleaning, and Desk theme profile.
(function initZeDeskAdapter(global) {
  const ZE = (global.ZE = global.ZE || {});

  const CONCURRENCY = 50;
  const PAGE_SIZE = 100;
  const CACHE_VERSION = 2;
  const FEATURE_FLAGS = "downloadAttachUDS,blockQuoteContent,scheduledReply,skipAttachmentCount";

  const LEGAL_DISCLAIMER_RE = /(?:this\s+(?:e-?mail|communication|message|transmission)[\s\S]{0,160}\b(?:confidential|privileged|legal privilege|intended recipient|unauthorized|unauthorised|dissemination|prohibited)\b|if you (?:are not|have received)[\s\S]{0,120}\b(?:intended recipient|in error)\b[\s\S]{0,120}\b(?:notify|delete|destroy|prohibited)\b|please consider the environment before printing)/i;
  const SOCIAL_LINK_RE = /(?:linkedin\.com|facebook\.com|instagram\.com|twitter\.com|x\.com\/|youtube\.com|tiktok\.com)/i;
  const BOILERPLATE_ALT_RE = /(?:linkedin|facebook|fb[_-]?icon|instagram|ig[_-]?logo|twitter|youtube|tiktok|social[_-]?icon|email[_ -]?marketing|marketing[_ -]?banner|christmas|holiday[_ -]?banner|^banner$|signature|footer[_ -]?logo)/i;
  const SIGNOFF_LINE_RE = /^(?:(?:best|kind|warm|many)?\s*(?:regards|wishes|thanks)|thanks?(?:\s+(?:again|so much|very much|a lot))?|thank you(?:\s+(?:again|so much|very much))?|sincerely|cheers|yours\s+(?:sincerely|faithfully|truly)|all the best|talk soon|take care|regards|kr|br|rgds|tx|thx)[,!.\s]*$/i;
  const CONTACT_META_RE = /(?:\b(?:managing director|director|manager|developer|specialist|engineer|consultant|coordinator|assistant|executive|founder|ceo|cto|cfo|abn|acn|acl|ph|tel|mob|mobile|phone|direct line|general line|office|fax|www\.)\b|\+?\d[\d\s().-]{7,}\d|https?:\/\/(?:www\.)?(?:linkedin|facebook|instagram|twitter|x|youtube)\.com|\b(?:pty\s+ltd|ltd|inc|llc)\b|\b(?:qld|nsw|vic|wa|sa|tas|act|nt)\s+\d{4}\b|please note,\s*i do not work)/i;
  const IMAGE_TOKEN_ONLY_RE = /^__ZE_IMG_\d+__$/;

  function joinName(person) {
    if (!person) return "";
    if (person.name && person.name.trim()) return person.name.trim();
    return [person.firstName, person.lastName].filter(Boolean).join(" ").trim() || person.email || "";
  }

  function isZohoDeskMimeImageUrl(resolvedUrl) {
    if (/^data:image\//i.test(resolvedUrl)) return true;
    try {
      const parsed = new URL(resolvedUrl, location.origin);
      if (parsed.origin !== location.origin) return false;
      return /\/(?:inlineImages|attachments)\//i.test(parsed.pathname) || /\/mail\/ImageDisplay/i.test(parsed.pathname);
    } catch {
      return false;
    }
  }

  function isAllowedDeskImage(imgEl, resolvedSrc, alt) {
    const { w, h } = ZE.htmlToMd.getDeclaredImgSize(imgEl);
    if ((w !== null && w <= 48) || (h !== null && h <= 48)) return false;
    if (imgEl.closest("a[href]")) return false;
    if (imgEl.closest('[class*="signature" i], [id*="signature" i], [data-smartmail="gmail_signature"], [class*="disclaimer" i], [id*="disclaimer" i], footer')) {
      return false;
    }
    if (alt && BOILERPLATE_ALT_RE.test(alt)) return false;
    return isZohoDeskMimeImageUrl(resolvedSrc);
  }

  function stripDeskHtmlNoise(fragment, isComment) {
    fragment
      .querySelectorAll('blockquote, .gmail_quote, .yahoo_quoted, [data-id="quotedContentDiv"]')
      .forEach((el) => el.remove());

    if (isComment) return;

    fragment
      .querySelectorAll('.gmail_signature, .zmail_signature, [data-smartmail="gmail_signature"], [id="Signature" i], [id^="Signature" i], [class*="gmail_signature" i], [class*="zmail_signature" i], [id*="disclaimer" i], [class*="disclaimer" i]')
      .forEach((el) => el.remove());

    for (const el of [...fragment.querySelectorAll("table, p, div")]) {
      if (!el.isConnected) continue;
      const text = (el.textContent || "").replace(/\s+/g, " ").trim();
      if (text.length >= 80 && text.length <= 1600 && LEGAL_DISCLAIMER_RE.test(text)) {
        if (el.tagName === "TABLE" || el.querySelectorAll("p, div, table").length <= 4) {
          el.remove();
        }
      }
    }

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

  function isStandaloneLinkLine(plain) {
    return /^\[[^\]]+\]\(<(?:mailto:|https?:\/\/)[^>]+>\)$/.test(plain) || /^[\w.+-]+@[\w.-]+\.[a-z]{2,}$/i.test(plain);
  }

  function isSignatureLine(line) {
    const plain = line.replace(/\*\*/g, "").replace(/`/g, "").replace(/[\u200B-\u200D\uFEFF]/g, "").trim();
    if (!plain) return true;
    if (IMAGE_TOKEN_ONLY_RE.test(plain)) return true;
    if (LEGAL_DISCLAIMER_RE.test(plain)) return true;
    if (isStandaloneLinkLine(plain)) return true;
    if (/^\[@[^\]]+\]\(<mailto:/i.test(plain)) return false;
    if (/^\|.*\|$/.test(plain) && (CONTACT_META_RE.test(plain) || LEGAL_DISCLAIMER_RE.test(plain) || /^\|[\s:|-]+\|$/.test(plain))) {
      return true;
    }
    const wordCount = plain.split(/\s+/).length;
    if (CONTACT_META_RE.test(plain) && wordCount <= 14) return true;
    if (plain.length <= 55 && wordCount <= 6 && !/[?!]/.test(plain) && !/\.\s+\S/.test(plain) && !/^(?:\d+\.|-)\s+/.test(plain)) {
      return true;
    }
    return false;
  }

  function stripTrailingSignatureText(markdown) {
    const lines = markdown.split("\n");
    while (lines.length && !lines[lines.length - 1].replace(/[\u200B-\u200D\uFEFF\s]/g, "")) {
      lines.pop();
    }
    if (!lines.length) return "";

    for (let i = lines.length - 1; i >= Math.max(0, lines.length - 12); i--) {
      if (LEGAL_DISCLAIMER_RE.test(lines[i])) {
        let cut = i;
        while (cut > 0 && /^\|[\s:|-]+\|$/.test(lines[cut - 1].trim())) cut--;
        lines.splice(cut);
        while (lines.length && !lines[lines.length - 1].replace(/[\u200B-\u200D\uFEFF\s]/g, "")) lines.pop();
        break;
      }
    }

    const searchStart = Math.max(0, lines.length - 14);
    for (let i = searchStart; i < lines.length; i++) {
      const cleaned = lines[i].replace(/\*\*/g, "").replace(/[\u200B-\u200D\uFEFF]/g, "").trim();
      if (!cleaned) continue;

      const isDelimiter = cleaned === "--" || cleaned === "—";
      const isSignOff = SIGNOFF_LINE_RE.test(cleaned);
      if (!isDelimiter && !isSignOff) continue;

      const tail = lines.slice(i + 1).filter((l) => l.replace(/[\u200B-\u200D\uFEFF\s]/g, "").length > 0);
      if (tail.length >= 1 && tail.length <= 9 && tail.every(isSignatureLine)) {
        const before = lines.slice(0, i).join("\n").replace(/[\u200B-\u200D\uFEFF\s]+$/g, "").trim();
        if (before.length > 0) return before;
      }
    }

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

  function cleanDeskMentions(markdown, mentions) {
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

  function formatThreadType(thread) {
    const channel = (thread.channel || "EMAIL").toUpperCase();
    const isPrivate = thread.visibility === "private" || thread.isPrivate === true;
    const label = channel === "EMAIL"
      ? "Email"
      : channel.charAt(0) + channel.slice(1).toLowerCase().replace(/_/g, " ");
    return isPrivate ? `Private ${label.toLowerCase()}` : label;
  }

  function matchesUrl(href) {
    try {
      return /^desk\.zoho\./i.test(new URL(href).hostname);
    } catch {
      return false;
    }
  }

  function parseContext(href) {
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
        url: url.href
      };
    } catch {
      return null;
    }
  }

  async function resolveOrgHeaders(ctx) {
    const orgData = await ZE.http.fetchJson(`${ctx.apiBase}/organizations`);
    const orgList = orgData?.data || [];
    const org = orgList.find((o) => o.portalName === ctx.portal || o.sanitizedPortalName === ctx.portal) || orgList[0];
    if (!org?.id) throw new Error("Cannot determine the Zoho Desk orgId for this portal.");
    return {
      orgId: String(org.id),
      headers: { orgId: String(org.id), featureflags: FEATURE_FLAGS }
    };
  }

  async function peekHeader(ctx) {
    const { orgId, headers } = await resolveOrgHeaders(ctx);
    const ticket = await ZE.http.fetchJson(
      `${ctx.ticketBase}?include=secondaryContacts,departments,contacts,products,assignee,team,contract,source,skills,isRead`,
      headers
    );
    const ticketNumber = String(ticket.ticketNumber || document.title.match(/#(\d+)/)?.[1] || ctx.ticketId);
    const title = (ticket.subject || "").trim() || "Untitled Ticket";
    return {
      source: "desk",
      entityKey: ticketNumber,
      displayKey: `#${ticketNumber}`,
      title,
      baseName: ZE.http.sanitizeFilenameBase(ticketNumber, title, "Untitled-Ticket"),
      url: ctx.url,
      contextData: { orgId, headers, ticket }
    };
  }

  async function fetchDocument(options = {}) {
    const {
      context,
      prefetchedHeader = null,
      includeImages = false,
      existingCache = null,
      onProgress = () => {}
    } = options;

    const startedAt = performance.now();
    const ctx = context || parseContext(location.href);
    if (!ctx) throw new Error("Open a Zoho Desk ticket page before exporting.");

    onProgress({ phase: "meta", percent: 8, text: "Loading ticket metadata and conversation list..." });

    const prefetched = prefetchedHeader?.contextData || {};
    const { headers } = prefetched.headers ? prefetched : await resolveOrgHeaders(ctx);

    const [ticket, myInfo, firstPage] = await Promise.all([
      prefetched.ticket
        ? Promise.resolve(prefetched.ticket)
        : ZE.http.fetchJson(`${ctx.ticketBase}?include=secondaryContacts,departments,contacts,products,assignee,team,contract,source,skills,isRead`, headers),
      ZE.http.fetchJson(`${ctx.apiBase}/myinfo`, headers).catch(() => null),
      ZE.http.fetchJson(`${ctx.ticketBase}/conversations?from=1&limit=${PAGE_SIZE}&include=mentions,source`, headers)
    ]);

    if (!ticket) throw new Error("Failed to load ticket metadata from Zoho Desk API.");
    const timeZone = myInfo?.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone;
    const formatTime = ZE.http.makeTimeFormatter(timeZone);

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
      const nextPage = await ZE.http.fetchJson(`${ctx.ticketBase}/conversations?from=${from}&limit=${PAGE_SIZE}&include=mentions,source`, headers);
      lastPageCount = addPage(nextPage);
    }

    const conversations = [...seen.values()];
    const threadItems = conversations.filter((item) => item.type !== "comment");

    // Determine reusable threads from existing export cache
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
        phase: "items",
        percent: 65,
        text: reusedCount > 0
          ? `All ${reusedCount} threads reused from existing export (0 new to fetch)!`
          : "No email threads to fetch."
      });
    } else {
      const reuseNote = reusedCount > 0 ? ` (${reusedCount} reused from existing export)` : "";
      onProgress({
        phase: "items",
        percent: 15,
        text: `Fetching ${threadsToFetch.length} thread${threadsToFetch.length === 1 ? "" : "s"}${reuseNote}...`
      });
    }

    const threadBodies = new Map();
    let completed = 0;
    await ZE.http.runPool(threadsToFetch, CONCURRENCY, async (item) => {
      let detail = await ZE.http.fetchJson(`${ctx.ticketBase}/threads/${item.id}`, headers);
      if (detail?.isContentTruncated && detail.fullContentURL) {
        const full = await ZE.http.fetchJson(detail.fullContentURL, headers).catch(() => null);
        if (full?.content) detail = { ...detail, content: full.content };
      }
      threadBodies.set(String(item.id), detail || item);
      completed++;
      const pct = 15 + Math.round((completed / Math.max(1, threadsToFetch.length)) * 55);
      onProgress({
        phase: "items",
        percent: pct,
        text: `Loaded ${completed}/${threadsToFetch.length} thread${threadsToFetch.length === 1 ? "" : "s"}${reusedCount > 0 ? ` (${reusedCount} reused)` : ""}...`
      });
    });

    const records = [];
    const pendingImages = [];

    for (const item of conversations) {
      const id = String(item.id);
      if (item.type === "comment") {
        const isoTime = item.commentedTime || item.createdTime || "";
        const converted = ZE.htmlToMd.convertHtmlToMarkdown(item.content, item.contentType, {
          includeImages,
          preprocessFragment: (frag) => stripDeskHtmlNoise(frag, true),
          isAllowedImage: isAllowedDeskImage,
          postprocessMarkdown: (md) => cleanDeskMentions(removeInlineHistory(md), item.mentions)
        });
        const rec = {
          id,
          author: joinName(item.commenter) || "Unknown",
          timestamp: formatTime(isoTime),
          updatedAt: item.modifiedTime || isoTime,
          sortTime: Date.parse(isoTime) || 0,
          typeLabel: item.isPublic ? "Comment" : "Private comment",
          edited: Boolean(item.modifiedTime && item.commentedTime && item.modifiedTime !== item.commentedTime),
          headers: [],
          body: converted.markdown,
          attachments: (item.attachments || []).map((a) => ({
            name: a.name || "Unnamed attachment",
            size: ZE.http.formatBytes(a.size)
          })),
          images: []
        };
        for (const ref of converted.imageRefs) {
          pendingImages.push({ target: rec, groupId: id, allowRepeatFilter: false, ...ref });
        }
        records.push(rec);
      } else if (reusableIds.has(id)) {
        const cached = cachedRecordsById.get(id);
        const isoTime = item.createdTime || "";
        let body = cached.body || "";
        let images = cached.images || [];
        if (!includeImages && images.length > 0) {
          body = body.replace(/!\[([^\]]*)\]\((?:\.\/)?images\/[^)\s]+\)/g, (_, alt) => (alt ? `[Image: ${alt}]` : "[Inline image]"));
          images = [];
        }
        records.push({
          ...cached,
          sortTime: Date.parse(isoTime) || cached.sortTime || 0,
          body,
          images
        });
      } else {
        const detail = threadBodies.get(id) || item;
        const isoTime = detail.createdTime || item.createdTime || "";
        const converted = ZE.htmlToMd.convertHtmlToMarkdown(detail.content, detail.contentType || item.contentType, {
          includeImages,
          preprocessFragment: (frag) => stripDeskHtmlNoise(frag, false),
          isAllowedImage: isAllowedDeskImage,
          postprocessMarkdown: (md) => stripTrailingSignatureText(removeInlineHistory(md))
        });
        const emailHeaders = [];
        for (const [label, val] of [
          ["From", detail.fromEmailAddress || item.fromEmailAddress],
          ["To", detail.to || item.to],
          ["Cc", detail.cc || item.cc],
          ["Bcc", detail.bcc || item.bcc]
        ]) {
          if (val) emailHeaders.push({ label, value: val });
        }
        const rec = {
          id,
          author: joinName(detail.author || item.author) || detail.fromEmailAddress || item.fromEmailAddress || "Unknown",
          timestamp: formatTime(isoTime),
          updatedAt: isoTime,
          sortTime: Date.parse(isoTime) || 0,
          typeLabel: formatThreadType(detail),
          edited: false,
          headers: emailHeaders,
          body: converted.markdown,
          attachments: (detail.attachments || []).map((a) => ({
            name: a.name || "Unnamed attachment",
            size: ZE.http.formatBytes(a.size)
          })),
          images: []
        };
        for (const ref of converted.imageRefs) {
          pendingImages.push({ target: rec, groupId: id, allowRepeatFilter: true, ...ref });
        }
        records.push(rec);
      }
    }

    // Seed images referenced by reused records
    const seededImages = new Map();
    if (includeImages) {
      for (const rec of records) {
        for (const im of rec.images || []) {
          const cachedImg = cachedImagesByFilename.get(im.filename);
          if (cachedImg && !seededImages.has(im.filename)) {
            seededImages.set(im.filename, cachedImg);
          }
        }
      }
    }

    const imgResult = includeImages
      ? await ZE.images.resolveImages({
          pendingImages,
          seededImages,
          minDimensionPx: 48,
          repeatedLogoThreshold: 3,
          onProgress
        })
      : { imagesByFilename: new Map(), downloaded: 0, failed: 0 };

    const ordered = records.sort((a, b) => b.sortTime - a.sortTime);
    const ticketNumber = String(ticket.ticketNumber || document.title.match(/#(\d+)/)?.[1] || ctx.ticketId);
    const title = (ticket.subject || "").trim() || "Untitled Ticket";

    const metaFields = [
      ["Contact", joinName(ticket.contact) || ticket.email || ""],
      ["Owner", joinName(ticket.assignee) || ""],
      ["Status", ticket.status || ""],
      ["Department", ticket.department?.name || ""],
      ["Due date", ticket.dueDate ? formatTime(ticket.dueDate) : ""],
      ["Created", ticket.createdTime ? formatTime(ticket.createdTime) : ""]
    ]
      .filter(([, value]) => Boolean(value))
      .map(([label, value]) => ({ label, value: String(value) }));

    return {
      doc: {
        source: "desk",
        cacheVersion: CACHE_VERSION,
        entityId: ctx.ticketId,
        entityKey: ticketNumber,
        displayKey: `#${ticketNumber}`,
        title,
        sourceUrl: ctx.url,
        sourceLinkLabel: "Open ticket in Zoho Desk",
        accentColor: "0A73EB",
        exportedAt: new Date().toISOString(),
        timeZone,
        sectionTitle: "Conversations",
        idFieldLabel: "Conversation ID",
        itemOrderNote: "newest first; oldest last.",
        emptyBodyText: "[The message body is empty or contains only quoted history.]",
        notes: [
          `Timestamps: ${timeZone} (matching Zoho Desk display).`,
          `Quoted history & email signatures: excluded. Inline MIME images: ${includeImages ? "included" : "not included"}. Attachment contents: not included.`
        ],
        metaFields,
        description: null,
        records: ordered
      },
      imagesByFilename: imgResult.imagesByFilename,
      stats: {
        itemNoun: "conversation",
        totalItems: ordered.length,
        fetchedItems: threadsToFetch.length,
        reusedItems: reusedCount,
        imagesSaved: imgResult.imagesByFilename.size,
        imagesNewlyDownloaded: imgResult.downloaded,
        imagesFailed: imgResult.failed,
        elapsedSec: Number(((performance.now() - startedAt) / 1000).toFixed(2))
      }
    };
  }

  function getThemeProfile(doc = document) {
    const mountRoot = doc.querySelector("[data-desk-mode]") || doc.body;
    const mode = mountRoot?.getAttribute?.("data-desk-mode") === "dark" ? "dark" : "light";
    return {
      product: "desk",
      mode,
      mountRoot,
      primaryBtnClass: "zdr_button_tag zd_v2-button-bold d-antialiased zd_v2-button-primaryfilled zd_v2-button-medium zd_v2-button-container zd_v2-button-native zd_v2-button-varClass d-relative ze-btn ze-btn-primary",
      secondaryBtnClass: "zdr_button_tag zd_v2-button-bold d-antialiased zd_v2-button-secondary zd_v2-button-medium zd_v2-button-container zd_v2-button-native zd_v2-button-varClass d-relative ze-btn ze-btn-secondary"
    };
  }

  const deskAdapter = {
    id: "desk",
    productName: "Zoho Desk",
    modalTitle: "Export Zoho Desk Ticket",
    emptyContextMessage: "Open a Zoho Desk ticket first to export.",
    imageToggleHint: {
      md: "Saves inside a folder with an images/ subfolder linked from Markdown (inline MIME images only).",
      docx: "Embeds inline MIME images directly inside the .docx document.",
      off: "Skips downloading images; inline images appear as text placeholders."
    },
    matchesUrl,
    parseContext,
    peekHeader,
    fetchDocument,
    getThemeProfile,
    // Exported for Node unit tests
    _internals: {
      removeInlineHistory,
      stripTrailingSignatureText,
      cleanDeskMentions
    }
  };

  ZE.adapters.register(deskAdapter);
})(typeof globalThis !== "undefined" ? globalThis : self);
