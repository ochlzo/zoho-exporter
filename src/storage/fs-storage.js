// File System Access API helpers, IndexedDB folder handle persistence, and passive destination scanning.
(function initZeFsStorage(global) {
  const ZE = (global.ZE = global.ZE || {});

  const DB_NAME = "zoho-exporter-db";
  const LEGACY_DB_NAME = "zoho-desk-exporter-db";
  const STORE_NAME = "handles";
  const LAST_DIR_KEY = "lastSaveDirectory";
  const PREFS_KEY = "ze_export_prefs_v1";
  const LEGACY_PREFS_KEY = "zde_export_prefs_v1";

  function openDb(dbName = DB_NAME) {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(dbName, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function readKeyFromDb(dbName, key) {
    try {
      const db = await openDb(dbName);
      const val = await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, "readonly");
        const req = tx.objectStore(STORE_NAME).get(key);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error);
      });
      db.close();
      return val;
    } catch {
      return null;
    }
  }

  async function saveLastDirectoryHandle(dirHandle) {
    try {
      const db = await openDb(DB_NAME);
      await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, "readwrite");
        tx.objectStore(STORE_NAME).put(dirHandle, LAST_DIR_KEY);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    } catch {
      // Non-fatal if IndexedDB is blocked
    }
  }

  async function loadLastDirectoryHandle() {
    const handle = await readKeyFromDb(DB_NAME, LAST_DIR_KEY);
    if (handle) return handle;
    // Migrate seamlessly from previous Zoho Desk Exporter folder preference if present
    return readKeyFromDb(LEGACY_DB_NAME, LAST_DIR_KEY);
  }

  function loadPrefs() {
    try {
      const raw = localStorage.getItem(PREFS_KEY) || localStorage.getItem(LEGACY_PREFS_KEY);
      if (!raw) return { md: true, docx: false, includeImages: true };
      const parsed = JSON.parse(raw);
      return {
        md: typeof parsed.md === "boolean" ? parsed.md : true,
        docx: typeof parsed.docx === "boolean" ? parsed.docx : false,
        includeImages: typeof parsed.includeImages === "boolean" ? parsed.includeImages : true
      };
    } catch {
      return { md: true, docx: false, includeImages: true };
    }
  }

  function savePrefs(prefs) {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify({
        md: Boolean(prefs.md),
        docx: Boolean(prefs.docx),
        includeImages: Boolean(prefs.includeImages)
      }));
    } catch {
      // Ignore quota errors
    }
  }

  async function ensurePermission(handle, mode = "readwrite") {
    if (!handle) return false;
    const opts = { mode };
    if (typeof handle.queryPermission === "function") {
      if ((await handle.queryPermission(opts)) === "granted") return true;
    }
    if (typeof handle.requestPermission === "function") {
      if ((await handle.requestPermission(opts)) === "granted") return true;
    }
    return false;
  }

  async function pickSaveDirectory() {
    if (typeof window.showDirectoryPicker !== "function") {
      throw new Error("Your browser does not support folder selection (showDirectoryPicker). Please use Microsoft Edge or Chrome.");
    }
    const handle = await window.showDirectoryPicker({
      id: "zoho-exporter-save-dir",
      mode: "readwrite"
    });
    await saveLastDirectoryHandle(handle);
    return handle;
  }

  function buildMatchPrefixes(entityKey) {
    if (!entityKey) return [];
    const k = String(entityKey).toLowerCase();
    // Also recognize legacy "ticket-<id>-" Desk folders/files for backwards compatibility
    return [`${k}-`, `ticket-${k}-`];
  }

  async function inspectExportFolder(dirHandle, entityKey) {
    const mdFiles = [];
    const docxFiles = [];
    let imagesDirHandle = null;

    for await (const [name, entry] of dirHandle.entries()) {
      if (entry.kind === "directory" && name.toLowerCase() === "images") {
        imagesDirHandle = entry;
      } else if (entry.kind === "file") {
        const lower = name.toLowerCase();
        if (lower.endsWith(".md")) mdFiles.push({ name, handle: entry });
        else if (lower.endsWith(".docx")) docxFiles.push({ name, handle: entry });
      }
    }

    const prefixes = buildMatchPrefixes(entityKey);
    const pickBest = (list) => {
      if (!list.length) return null;
      if (prefixes.length) {
        const exact = list.find((f) => prefixes.some((p) => f.name.toLowerCase().startsWith(p)));
        if (exact) return exact;
      }
      return list[0];
    };

    return {
      mdFile: pickBest(mdFiles),
      docxFile: pickBest(docxFiles),
      imagesDirHandle
    };
  }

  /**
   * Non-intrusively scan a Save Location folder for an existing export matching this entityKey.
   * Only reads when permission is already granted (never triggers a permission prompt passively).
   */
  async function inspectSaveDestination(saveDirHandle, baseName, entityKey, useSubfolder) {
    if (!saveDirHandle) return null;
    if (typeof saveDirHandle.queryPermission === "function") {
      const perm = await saveDirHandle.queryPermission({ mode: "read" });
      if (perm !== "granted") return null;
    }

    const prefixes = buildMatchPrefixes(entityKey);
    const targetLower = baseName.toLowerCase();

    if (useSubfolder) {
      let existingSubdir = null;
      for await (const [name, entry] of saveDirHandle.entries()) {
        if (entry.kind !== "directory") continue;
        const lower = name.toLowerCase();
        if (lower === targetLower || prefixes.some((p) => lower.startsWith(p))) {
          existingSubdir = entry;
          if (lower === targetLower) break;
        }
      }
      if (!existingSubdir) {
        return { folderExists: false, folderName: baseName, targetDirHandle: null, mdFile: null, docxFile: null, imagesDirHandle: null };
      }
      const scan = await inspectExportFolder(existingSubdir, entityKey);
      return {
        folderExists: true,
        folderName: existingSubdir.name,
        targetDirHandle: existingSubdir,
        mdFile: scan.mdFile,
        docxFile: scan.docxFile,
        imagesDirHandle: scan.imagesDirHandle
      };
    }

    // Flat folder mode: strictly match files belonging to this entityKey
    let mdFile = null;
    let docxFile = null;
    const exactMd = `${baseName}.md`.toLowerCase();
    const exactDocx = `${baseName}.docx`.toLowerCase();

    for await (const [name, entry] of saveDirHandle.entries()) {
      if (entry.kind !== "file") continue;
      const lower = name.toLowerCase();
      if (lower.endsWith(".md") && (lower === exactMd || prefixes.some((p) => lower.startsWith(p)))) {
        if (!mdFile || lower === exactMd) mdFile = { name, handle: entry };
      } else if (lower.endsWith(".docx") && (lower === exactDocx || prefixes.some((p) => lower.startsWith(p)))) {
        if (!docxFile || lower === exactDocx) docxFile = { name, handle: entry };
      }
    }

    return {
      folderExists: false,
      folderName: null,
      targetDirHandle: saveDirHandle,
      mdFile,
      docxFile,
      imagesDirHandle: null
    };
  }

  async function readImagesFromFolder(imagesDirHandle) {
    const map = new Map();
    if (!imagesDirHandle) return map;
    for await (const [name, entry] of imagesDirHandle.entries()) {
      if (entry.kind !== "file") continue;
      const ext = name.split(".").pop()?.toLowerCase() || "";
      if (!["png", "jpg", "jpeg", "gif", "bmp", "webp"].includes(ext)) continue;
      try {
        const file = await entry.getFile();
        const bytes = new Uint8Array(await file.arrayBuffer());
        if (!bytes.length) continue;
        const mimeType = file.type || (ext === "jpg" || ext === "jpeg" ? "image/jpeg" : `image/${ext}`);
        let width = 480;
        let height = 320;
        try {
          const bitmap = await createImageBitmap(new Blob([bytes], { type: mimeType }));
          width = bitmap.width;
          height = bitmap.height;
          bitmap.close();
        } catch {
          // keep fallback dimensions
        }
        map.set(name, { filename: name, bytes, mimeType, ext: ext === "jpeg" ? "jpg" : ext, width, height });
      } catch {
        // skip unreadable file
      }
    }
    return map;
  }

  async function writeFileHandle(fileHandle, data) {
    const writable = await fileHandle.createWritable();
    try {
      await writable.write(data);
    } finally {
      await writable.close();
    }
  }

  async function writeNamedFile(dirHandle, filename, data) {
    const fileHandle = await dirHandle.getFileHandle(filename, { create: true });
    await writeFileHandle(fileHandle, data);
    return fileHandle;
  }

  async function syncImagesFolder(targetDirHandle, imagesByFilename) {
    const imagesDir = await targetDirHandle.getDirectoryHandle("images", { create: imagesByFilename.size > 0 }).catch(() => null);
    if (!imagesDir) return 0;

    // Remove stale exporter-generated image-XX.* files no longer referenced
    for await (const [existingName, entry] of imagesDir.entries()) {
      if (entry.kind === "file" && /^image-\d+\.[a-z0-9]+$/i.test(existingName) && !imagesByFilename.has(existingName)) {
        await imagesDir.removeEntry(existingName).catch(() => {});
      }
    }

    let written = 0;
    for (const [filename, img] of imagesByFilename.entries()) {
      if (img.bytes && img.bytes.length) {
        await writeNamedFile(imagesDir, filename, img.bytes);
        written++;
      }
    }
    return written;
  }

  ZE.fsStorage = {
    loadLastDirectoryHandle,
    saveLastDirectoryHandle,
    loadPrefs,
    savePrefs,
    ensurePermission,
    pickSaveDirectory,
    inspectExportFolder,
    inspectSaveDestination,
    readImagesFromFolder,
    writeFileHandle,
    writeNamedFile,
    syncImagesFolder
  };
})(typeof globalThis !== "undefined" ? globalThis : self);
