// Zoho Projects adapter: REST v3 API, task metadata + description + comments, and Projects theme profile.
(function initZeProjectsAdapter(global) {
  const ZE = (global.ZE = global.ZE || {});

  const PAGE_SIZE = 100;
  const CACHE_VERSION = 2;

  function formatPersonName(person) {
    if (!person) return "";
    if (person.full_name && person.full_name.trim()) return person.full_name.trim();
    const combined = [person.first_name, person.last_name].filter(Boolean).join(" ").trim();
    return combined || person.name || person.email || "";
  }

  function cleanProjectsMentions(markdown) {
    if (!markdown || !markdown.includes("zp[@")) return markdown;
    // Handles zp[@zpuser#808318261#Jonny Alvarez]zp and any similar zp[@zp...#id#Label]zp token
    return markdown.replace(/zp\[@zp[a-z_]+#[^#\]]+#([^\]]+)\]zp/gi, "@$1");
  }

  function isAllowedProjectsImage(imgEl, resolvedSrc) {
    const { w, h } = ZE.htmlToMd.getDeclaredImgSize(imgEl);
    if ((w !== null && w <= 16) || (h !== null && h <= 16)) return false;
    if (/^data:image\//i.test(resolvedSrc)) return true;
    try {
      const parsed = new URL(resolvedSrc, location.origin);
      // Exclude Zoho user avatars (contacts.zoho.com/file?fs=thumb...)
      if (/contacts\.zoho\./i.test(parsed.hostname)) return false;
      return parsed.origin === location.origin || /viewInlineAttachment/i.test(parsed.pathname);
    } catch {
      return false;
    }
  }

  function buildAuthHeaders() {
    const zpct = ZE.http.getCookie("zpct");
    if (!zpct) {
      throw new Error("Missing Zoho Projects session token (zpct cookie). Try reloading the page.");
    }
    return {
      "X-ZCSRF-TOKEN": `zpcp=${zpct}`,
      "X-Requested-With": "XMLHttpRequest",
      "Accept": "application/json"
    };
  }

  function matchesUrl(href) {
    try {
      return /^projects\.zoho\./i.test(new URL(href).hostname);
    } catch {
      return false;
    }
  }

  function parseContext(href, doc = typeof document !== "undefined" ? document : null) {
    try {
      const url = new URL(href);
      if (!/^projects\.zoho\./i.test(url.hostname)) return null;
      const portalMatch = url.pathname.match(/\/portal\/([^/]+)/);
      if (!portalMatch) return null;
      const portalName = portalMatch[1];

      const hash = url.hash || "";
      let projectId = "";
      let taskId = "";

      // Modern Zoho Projects URL: #zp/projects/{projectId}/.../task-detail/{taskId}
      const modernMatch = hash.match(/\/projects\/(\d+)\/.*\/task-detail\/(\d+)/);
      if (modernMatch) {
        projectId = modernMatch[1];
        taskId = modernMatch[2];
      }

      // Legacy Zoho Projects URLs: #taskdetail/{projectId}/{tasklistId}/{taskId} or #projecttaskdetail/{projectId}/{taskId}
      if (!taskId) {
        const legacyMatch = hash.match(/#(?:taskdetail|projecttaskdetail)\/(\d+)(?:\/\d+)?\/(\d+)/);
        if (legacyMatch) {
          projectId = legacyMatch[1];
          taskId = legacyMatch[2];
        }
      }

      // Fallback to hidden inputs when a task detail drawer is open from another view (e.g. My Tasks / Dashboard)
      if ((!projectId || !taskId) && doc) {
        const domTaskEl = doc.getElementById("taskid");
        const domProjEl = doc.getElementById("zprojectid") || doc.getElementById("proj");
        const hasTaskPanel = Boolean(doc.getElementById("taskcommentsrow") || doc.getElementById("task_notesdispid"));
        if (hasTaskPanel && domTaskEl?.value && domProjEl?.value && /^\d+$/.test(domTaskEl.value) && /^\d+$/.test(domProjEl.value)) {
          projectId = domProjEl.value;
          taskId = domTaskEl.value;
        }
      }

      if (!projectId || !taskId) return null;

      return {
        portalName,
        projectId,
        taskId,
        url: url.href
      };
    } catch {
      return null;
    }
  }

  async function resolvePortal(ctx, headers) {
    const portals = await ZE.http.fetchJson("/api/v3/portals", headers);
    const list = Array.isArray(portals) ? portals : (portals?.portals || []);
    const matched = list.find((p) => p.portal_name === ctx.portalName)
      || list.find((p) => p.is_default_portal)
      || list[0];
    if (!matched?.id) {
      throw new Error(`Could not resolve Zoho Projects portal ID for "${ctx.portalName}".`);
    }
    return {
      portalId: String(matched.id),
      timeZone: matched.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone
    };
  }

  function mapAttachments(rawList) {
    if (!Array.isArray(rawList)) return [];
    return rawList
      .filter((a) => a && !a.trashed)
      .map((a) => ({
        name: a.name || "Unnamed attachment",
        size: ZE.http.formatBytes(a.size),
        url: a.permanent_url || a.download_url || ""
      }));
  }

  async function peekHeader(ctx) {
    const headers = buildAuthHeaders();
    const { portalId, timeZone } = await resolvePortal(ctx, headers);
    const task = await ZE.http.fetchJson(
      `/api/v3/portal/${portalId}/projects/${ctx.projectId}/tasks/${ctx.taskId}`,
      headers
    );
    const prefix = String(task.prefix || ctx.taskId).trim();
    const title = (task.name || "").trim() || "Untitled Task";
    return {
      source: "projects",
      entityKey: prefix,
      displayKey: prefix,
      title,
      baseName: ZE.http.sanitizeFilenameBase(prefix, title, "Untitled-Task"),
      url: ctx.url,
      contextData: { portalId, timeZone, headers, task }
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
    if (!ctx) throw new Error("Open a Zoho Projects task detail view before exporting.");

    onProgress({ phase: "meta", percent: 8, text: "Loading task metadata and comments..." });

    const prefetched = prefetchedHeader?.contextData || {};
    const headers = prefetched.headers || buildAuthHeaders();
    const { portalId, timeZone } = prefetched.portalId
      ? { portalId: prefetched.portalId, timeZone: prefetched.timeZone }
      : await resolvePortal(ctx, headers);

    const taskBase = `/api/v3/portal/${portalId}/projects/${ctx.projectId}/tasks/${ctx.taskId}`;

    const [task, firstCommentsPage] = await Promise.all([
      prefetched.task ? Promise.resolve(prefetched.task) : ZE.http.fetchJson(taskBase, headers),
      ZE.http.fetchJson(`${taskBase}/comments?page=1&per_page=${PAGE_SIZE}`, headers)
    ]);

    if (!task) throw new Error("Failed to load task details from Zoho Projects API.");

    // Paginate comments if > PAGE_SIZE
    const allRawComments = [];
    const seenIds = new Set();
    const collectComments = (pageData) => {
      for (const c of pageData?.comments || []) {
        const cid = String(c?.id || "");
        if (cid && !seenIds.has(cid)) {
          seenIds.add(cid);
          allRawComments.push(c);
        }
      }
    };
    collectComments(firstCommentsPage);

    let pageNum = 1;
    let hasNext = Boolean(firstCommentsPage?.page_info?.has_next_page);
    while (hasNext && pageNum < 100) {
      pageNum++;
      onProgress({
        phase: "items",
        percent: Math.min(55, 18 + pageNum * 5),
        text: `Loading comments page ${pageNum} (${allRawComments.length} loaded)...`
      });
      const nextData = await ZE.http.fetchJson(`${taskBase}/comments?page=${pageNum}&per_page=${PAGE_SIZE}`, headers);
      collectComments(nextData);
      hasNext = Boolean(nextData?.page_info?.has_next_page);
    }

    // Fetch task-level attachments if any exist
    let taskAttachments = [];
    if (task.association_info?.has_attachments) {
      const attRes = await ZE.http.fetchJson(`${taskBase}/attachments`, headers).catch(() => null);
      taskAttachments = mapAttachments(attRes?.attachment || attRes?.attachments || []);
    }

    const formatTime = ZE.http.makeTimeFormatter(timeZone);
    const cacheCompatible = (existingCache?.meta?.version || 0) >= CACHE_VERSION;
    const cachedRecordsById = cacheCompatible ? (existingCache?.recordsById || new Map()) : new Map();
    const cachedImagesByFilename = cacheCompatible ? (existingCache?.imagesByFilename || new Map()) : new Map();

    const pendingImages = [];

    // Convert task description (including inline images!)
    let description = null;
    if (task.description || taskAttachments.length > 0) {
      const descConverted = ZE.htmlToMd.convertHtmlToMarkdown(task.description || "", "text/html", {
        includeImages,
        isAllowedImage: isAllowedProjectsImage,
        postprocessMarkdown: cleanProjectsMentions
      });
      if (descConverted.markdown || taskAttachments.length > 0) {
        description = {
          body: descConverted.markdown,
          attachments: taskAttachments,
          images: []
        };
        for (const ref of descConverted.imageRefs) {
          pendingImages.push({ target: description, groupId: "description", allowRepeatFilter: false, ...ref });
        }
      }
    }

    // Build comment records (reusing unchanged cached comments + their images)
    const records = [];
    let reusedCount = 0;

    for (const item of allRawComments) {
      const id = String(item.id);
      const createdIso = item.created_time || "";
      const updatedIso = item.updated_time || createdIso;
      const sortTime = Date.parse(createdIso) || 0;
      const cached = cachedRecordsById.get(id);

      const canReuse = Boolean(
        cached &&
        cached.updatedAt &&
        cached.updatedAt === updatedIso &&
        (!includeImages || (
          !cached.hasUnresolvedImagePlaceholder &&
          (cached.images || []).every((im) => cachedImagesByFilename.has(im.filename))
        ))
      );

      if (canReuse) {
        reusedCount++;
        let body = cached.body || "";
        let images = cached.images || [];
        if (!includeImages && images.length > 0) {
          body = body.replace(/!\[([^\]]*)\]\((?:\.\/)?images\/[^)\s]+\)/g, (_, alt) => (alt ? `[Image: ${alt}]` : "[Inline image]"));
          images = [];
        }
        records.push({
          ...cached,
          sortTime,
          body,
          images,
          attachments: mapAttachments(item.attachments)
        });
        continue;
      }

      const converted = ZE.htmlToMd.convertHtmlToMarkdown(item.comment || "", "text/html", {
        includeImages,
        isAllowedImage: isAllowedProjectsImage,
        postprocessMarkdown: cleanProjectsMentions
      });

      const rec = {
        id,
        author: formatPersonName(item.created_by) || "Unknown",
        timestamp: formatTime(createdIso),
        updatedAt: updatedIso,
        sortTime,
        typeLabel: "Comment",
        edited: Boolean(item.updated_time && item.created_time && item.updated_time !== item.created_time),
        headers: [],
        body: converted.markdown,
        attachments: mapAttachments(item.attachments),
        images: []
      };

      for (const ref of converted.imageRefs) {
        pendingImages.push({ target: rec, groupId: id, allowRepeatFilter: false, ...ref });
      }
      records.push(rec);
    }

    // Seed images referenced by reused comments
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
          minDimensionPx: 16,
          repeatedLogoThreshold: 0,
          progressBase: 60,
          progressSpan: 30,
          onProgress
        })
      : { imagesByFilename: new Map(), downloaded: 0, failed: 0 };

    // Strict chronological order (oldest first, matching Zoho Projects UI)
    const ordered = records.sort((a, b) => a.sortTime - b.sortTime);

    const prefix = String(task.prefix || ctx.taskId).trim();
    const title = (task.name || "").trim() || "Untitled Task";

    const ownersList = (task.owners_and_work?.owners || [])
      .map(formatPersonName)
      .filter(Boolean)
      .join(", ");

    const priorityRaw = String(task.priority || "").trim();
    const priorityLabel = priorityRaw && priorityRaw.toLowerCase() !== "none"
      ? priorityRaw.charAt(0).toUpperCase() + priorityRaw.slice(1)
      : "";

    const milestoneName = task.milestone?.name && task.milestone.name !== "None" ? task.milestone.name : "";

    const metaFields = [
      ["Project", task.project?.name || ""],
      ["Task list", task.tasklist?.name || ""],
      ["Milestone", milestoneName],
      ["Status", task.status?.name || ""],
      ["Priority", priorityLabel],
      ["Owners", ownersList],
      ["Created by", formatPersonName(task.created_by)],
      ["Start date", task.start_date ? formatTime(task.start_date) : ""],
      ["Due date", task.end_date ? formatTime(task.end_date) : ""],
      ["Created", task.created_time ? formatTime(task.created_time) : ""],
      ["Last modified", task.last_modified_time ? formatTime(task.last_modified_time) : ""]
    ]
      .filter(([, value]) => Boolean(value))
      .map(([label, value]) => ({ label, value: String(value) }));

    return {
      doc: {
        source: "projects",
        cacheVersion: CACHE_VERSION,
        entityId: ctx.taskId,
        entityKey: prefix,
        displayKey: prefix,
        title,
        sourceUrl: ctx.url,
        sourceLinkLabel: "Open task in Zoho Projects",
        accentColor: "03B654",
        exportedAt: new Date().toISOString(),
        timeZone,
        sectionTitle: "Comments",
        idFieldLabel: "Comment ID",
        itemOrderNote: "oldest first; newest last.",
        emptyBodyText: "[Empty comment.]",
        notes: [
          `Timestamps: ${timeZone} (matching Zoho Projects portal timezone).`,
          `Inline images: ${includeImages ? "included" : "not included"}. Attached files: linked.`
        ],
        metaFields,
        description,
        records: ordered
      },
      imagesByFilename: imgResult.imagesByFilename,
      stats: {
        itemNoun: "comment",
        totalItems: ordered.length,
        fetchedItems: ordered.length - reusedCount,
        reusedItems: reusedCount,
        imagesSaved: imgResult.imagesByFilename.size,
        imagesNewlyDownloaded: imgResult.downloaded,
        imagesFailed: imgResult.failed,
        elapsedSec: Number(((performance.now() - startedAt) / 1000).toFixed(2))
      }
    };
  }

  function detectProjectsTheme(doc = document) {
    if (doc.body?.classList?.contains("zsNightMode") || doc.documentElement?.classList?.contains("zsNightMode")) {
      return "dark";
    }
    // Fallback: inspect computed body background luminance
    try {
      const bg = getComputedStyle(doc.body).backgroundColor;
      const m = bg && bg.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
      if (m) {
        const lum = 0.299 * Number(m[1]) + 0.587 * Number(m[2]) + 0.114 * Number(m[3]);
        if (lum < 128) return "dark";
      }
    } catch {
      // ignore
    }
    return "light";
  }

  function getThemeProfile(doc = document) {
    return {
      product: "projects",
      mode: detectProjectsTheme(doc),
      mountRoot: doc.body,
      primaryBtnClass: "zps-primary-button ze-btn ze-btn-primary",
      secondaryBtnClass: "zps-secondary-button ze-btn ze-btn-secondary"
    };
  }

  const projectsAdapter = {
    id: "projects",
    productName: "Zoho Projects",
    modalTitle: "Export Zoho Projects Task",
    emptyContextMessage: "Open a Zoho Projects task detail view first to export.",
    imageToggleHint: {
      md: "Saves inside a folder with an images/ subfolder linked from Markdown (task description & comments).",
      docx: "Embeds inline images from task description & comments directly inside the .docx document.",
      off: "Skips downloading images; inline images appear as text placeholders."
    },
    matchesUrl,
    parseContext,
    peekHeader,
    fetchDocument,
    getThemeProfile,
    _internals: {
      cleanProjectsMentions
    }
  };

  ZE.adapters.register(projectsAdapter);
})(typeof globalThis !== "undefined" ? globalThis : self);
