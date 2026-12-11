// Content script orchestrator tying source adapters, writers, storage, and dynamic modal together.
(function initZeContent(global) {
  if (global.__ZE_CONTENT_INITIALIZED__) return;
  global.__ZE_CONTENT_INITIALIZED__ = true;

  const ZE = (global.ZE = global.ZE || {});

  async function loadCacheFromScan(scan, expectedEntityKey, includeImages) {
    const mergedRecords = new Map();
    const mergedImages = new Map();
    let mergedIncludeImages = false;
    let mergedVersion = 0;

    const mergeCache = (parsed) => {
      if (!parsed) return;
      const fileKey = parsed.meta?.entityKey || parsed.meta?.ticketNumber;
      if (fileKey && expectedEntityKey && String(fileKey).toLowerCase() !== String(expectedEntityKey).toLowerCase()) {
        return;
      }
      if (parsed.meta?.version && parsed.meta.version > mergedVersion) {
        mergedVersion = parsed.meta.version;
      }
      if (parsed.meta?.includeImages) mergedIncludeImages = true;
      for (const [id, rec] of (parsed.recordsById || new Map()).entries()) {
        if (!mergedRecords.has(id)) mergedRecords.set(id, rec);
      }
      for (const [name, img] of (parsed.imagesByFilename || new Map()).entries()) {
        if (!mergedImages.has(name)) mergedImages.set(name, img);
      }
    };

    if (scan?.docxFile?.handle) {
      const file = await scan.docxFile.handle.getFile();
      mergeCache(await ZE.docx.readDocxCache(await file.arrayBuffer()));
    }
    if (scan?.mdFile?.handle) {
      const file = await scan.mdFile.handle.getFile();
      mergeCache(ZE.markdown.parseExistingMarkdown(await file.text()));
    }
    if (includeImages && scan?.imagesDirHandle) {
      const folderImgs = await ZE.fsStorage.readImagesFromFolder(scan.imagesDirHandle);
      for (const [name, img] of folderImgs.entries()) {
        if (!mergedImages.has(name)) mergedImages.set(name, img);
      }
    }

    return {
      meta: { version: mergedVersion, entityKey: expectedEntityKey, includeImages: mergedIncludeImages },
      recordsById: mergedRecords,
      imagesByFilename: mergedImages
    };
  }

  async function runExport(params) {
    const { formats, includeImages, saveDirHandle, adapter, header, onProgress } = params;

    // 1. Verify write permission immediately inside the user's click gesture.
    const granted = await ZE.fsStorage.ensurePermission(saveDirHandle, "readwrite");
    if (!granted) {
      throw new Error("Write permission was denied for the selected folder.");
    }

    // 2. Scan destination folder for an existing export matching this ticket/task.
    const useSubfolder = Boolean(formats.md && includeImages);
    const autoScan = await ZE.fsStorage
      .inspectSaveDestination(saveDirHandle, header.baseName, header.entityKey, useSubfolder)
      .catch(() => null);

    let existingCache = null;
    if (autoScan && (autoScan.mdFile || autoScan.docxFile)) {
      onProgress({ percent: 6, text: "Found existing export — reading for fast incremental update..." });
      existingCache = await loadCacheFromScan(autoScan, header.entityKey, includeImages);
    }

    // 3. Fetch canonical ExportDocument + resolved images via the active adapter.
    const resolved = ZE.adapters.resolve(location.href, document);
    const { doc, imagesByFilename, stats } = await adapter.fetchDocument({
      context: resolved?.context || null,
      prefetchedHeader: header,
      includeImages,
      existingCache,
      onProgress
    });

    const baseName = ZE.http.sanitizeFilenameBase(doc.entityKey, doc.title);
    const writtenFiles = [];

    // 4. Build requested output payloads.
    onProgress({ percent: 92, text: "Building export files..." });
    const markdownText = formats.md
      ? ZE.markdown.buildMarkdown(doc, { includeImages, imageRelPrefix: "./images/" })
      : null;
    const docxBytes = formats.docx
      ? await ZE.docx.buildDocx(doc, { includeImages, imagesByFilename })
      : null;

    // 5. Write files to disk (updating in place if existing files were detected).
    onProgress({ percent: 96, text: "Saving files to disk..." });

    const targetFolderName = (useSubfolder && autoScan?.folderExists) ? autoScan.folderName : baseName;
    const targetDir = useSubfolder
      ? (autoScan?.targetDirHandle || await saveDirHandle.getDirectoryHandle(targetFolderName, { create: true }))
      : saveDirHandle;

    if (formats.md) {
      if (autoScan?.mdFile?.handle) {
        await ZE.fsStorage.writeFileHandle(autoScan.mdFile.handle, markdownText);
        writtenFiles.push(useSubfolder ? `${targetFolderName}/${autoScan.mdFile.name}` : autoScan.mdFile.name);
      } else {
        const mdName = `${baseName}.md`;
        await ZE.fsStorage.writeNamedFile(targetDir, mdName, markdownText);
        writtenFiles.push(useSubfolder ? `${targetFolderName}/${mdName}` : mdName);
      }

      if (includeImages) {
        const savedCount = await ZE.fsStorage.syncImagesFolder(targetDir, imagesByFilename);
        if (savedCount > 0) {
          writtenFiles.push(`${targetFolderName}/images/ (${savedCount} image${savedCount === 1 ? "" : "s"})`);
        }
      }
    }

    if (formats.docx) {
      if (autoScan?.docxFile?.handle) {
        await ZE.fsStorage.writeFileHandle(autoScan.docxFile.handle, docxBytes);
        writtenFiles.push(useSubfolder ? `${targetFolderName}/${autoScan.docxFile.name}` : autoScan.docxFile.name);
      } else {
        const docxName = `${baseName}.docx`;
        await ZE.fsStorage.writeNamedFile(targetDir, docxName, docxBytes);
        writtenFiles.push(useSubfolder ? `${targetFolderName}/${docxName}` : docxName);
      }
    }

    const noun = stats.itemNoun || "item";
    const pluralNoun = stats.totalItems === 1 ? noun : `${noun}s`;
    const parts = [`Exported ${stats.totalItems} ${pluralNoun} in ${stats.elapsedSec}s`];
    if (stats.reusedItems > 0) {
      parts.push(`(${stats.reusedItems} reused, ${stats.fetchedItems} fetched)`);
    }
    if (includeImages && stats.imagesSaved > 0) {
      parts.push(`with ${stats.imagesSaved} image${stats.imagesSaved === 1 ? "" : "s"}`);
    }
    if (includeImages && stats.imagesFailed > 0) {
      parts.push(`(${stats.imagesFailed} image${stats.imagesFailed === 1 ? "" : "s"} unreachable)`);
    }

    return {
      stats,
      writtenFiles,
      summary: `${parts.join(" ")}. Saved: ${writtenFiles.join(", ")}.`
    };
  }

  async function handleOpenModal() {
    const resolved = ZE.adapters.resolve(location.href, document);
    if (!resolved) {
      ZE.modal.showToast("Open a Zoho Desk ticket or Zoho Projects task first to export.");
      return;
    }

    const { adapter, context } = resolved;
    if (!context) {
      ZE.modal.showToast(adapter.emptyContextMessage);
      return;
    }

    let header = null;
    try {
      header = await adapter.peekHeader(context);
    } catch (err) {
      console.warn(`[Zoho Exporter] Could not prefetch ${adapter.productName} header:`, err);
      const fallbackKey = context.ticketId || context.taskId || "export";
      header = {
        source: adapter.id,
        entityKey: String(fallbackKey),
        displayKey: adapter.id === "desk" ? `#${fallbackKey}` : String(fallbackKey),
        title: document.title || adapter.productName,
        baseName: ZE.http.sanitizeFilenameBase(fallbackKey, document.title || adapter.productName),
        url: context.url,
        contextData: null
      };
    }

    await ZE.modal.openModal({
      adapter,
      header,
      onExport: runExport
    });
  }

  if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (message && message.type === "ZE_OPEN_MODAL") {
        handleOpenModal()
          .then(() => sendResponse({ ok: true }))
          .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
        return true;
      }
      return false;
    });
  }

  ZE.openModal = handleOpenModal;
})(typeof globalThis !== "undefined" ? globalThis : self);
