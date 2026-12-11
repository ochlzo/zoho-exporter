// Content script orchestrator for Zoho Desk Ticket Exporter.
(function initZdeContent(global) {
  if (global.__ZDE_CONTENT_INITIALIZED__) return;
  global.__ZDE_CONTENT_INITIALIZED__ = true;

  const ZDE = (global.ZDE = global.ZDE || {});

  async function loadExistingCache(params, expectedTicketNumber) {
    const { updateMode, existingFileHandle, existingFolderScan, includeImages } = params;
    const mergedRecords = new Map();
    const mergedImages = new Map();
    let mergedIncludeImages = false;
    let mergedVersion = 0;

    const mergeCache = (parsed) => {
      if (!parsed) return;
      const fileTicket = parsed.meta?.ticketNumber;
      // Never reuse threads from a different ticket number
      if (fileTicket && expectedTicketNumber && String(fileTicket) !== String(expectedTicketNumber)) {
        return;
      }
      if (parsed.meta?.version && parsed.meta.version > mergedVersion) {
        mergedVersion = parsed.meta.version;
      }
      if (parsed.meta?.includeImages) mergedIncludeImages = true;
      for (const [id, rec] of (parsed.recordsById || new Map()).entries()) {
        if (!mergedRecords.has(id)) {
          mergedRecords.set(id, rec);
        }
      }
      for (const [name, img] of (parsed.imagesByFilename || new Map()).entries()) {
        if (!mergedImages.has(name)) {
          mergedImages.set(name, img);
        }
      }
    };

    if (updateMode === "file-md" && existingFileHandle) {
      const file = await existingFileHandle.getFile();
      mergeCache(ZDE.markdown.parseExistingMarkdown(await file.text()));
    } else if (updateMode === "file-docx" && existingFileHandle) {
      const file = await existingFileHandle.getFile();
      mergeCache(await ZDE.docx.readDocxCache(await file.arrayBuffer()));
    } else if (updateMode === "folder" && existingFolderScan) {
      // Read .docx cache first (carries embedded image bytes + dimensions), then .md cache + images/ folder
      if (existingFolderScan.docxFile) {
        const file = await existingFolderScan.docxFile.handle.getFile();
        mergeCache(await ZDE.docx.readDocxCache(await file.arrayBuffer()));
      }
      if (existingFolderScan.mdFile) {
        const file = await existingFolderScan.mdFile.handle.getFile();
        mergeCache(ZDE.markdown.parseExistingMarkdown(await file.text()));
      }
      if (includeImages && existingFolderScan.imagesDirHandle) {
        const folderImgs = await ZDE.fsStorage.readImagesFromFolder(existingFolderScan.imagesDirHandle);
        for (const [name, img] of folderImgs.entries()) {
          if (!mergedImages.has(name)) mergedImages.set(name, img);
        }
      }
    }

    return {
      meta: { version: mergedVersion, ticketNumber: expectedTicketNumber, includeImages: mergedIncludeImages },
      recordsById: mergedRecords,
      imagesByFilename: mergedImages
    };
  }

  async function runExport(params) {
    const {
      formats,
      includeImages,
      updateExisting,
      updateMode,
      saveDirHandle,
      existingFileHandle,
      existingFolderHandle,
      existingFolderScan,
      ticketInfo,
      onProgress
    } = params;

    // 1. Verify write permission IMMEDIATELY inside the user's click gesture.
    const handleToAuthorize = updateExisting
      ? (updateMode === "folder" ? existingFolderHandle : existingFileHandle)
      : saveDirHandle;

    const granted = await ZDE.fsStorage.ensurePermission(handleToAuthorize, "readwrite");
    if (!granted) {
      throw new Error("Write permission was denied for the selected file or folder.");
    }

    // 2. Load incremental cache if updating an existing export OR if the save folder already contains this ticket.
    let existingCache = null;
    let autoSaveScan = null;
    const expectedTicketNumber = ticketInfo?.ticketNumber || null;
    const previewBaseName = ticketInfo
      ? ZDE.markdown.sanitizeFilenameBase(ticketInfo.ticketNumber, ticketInfo.title)
      : null;

    if (updateExisting) {
      onProgress({ percent: 6, text: "Reading existing export for incremental update..." });
      existingCache = await loadExistingCache(params, expectedTicketNumber);
    } else if (saveDirHandle && previewBaseName) {
      const useSubfolder = Boolean(formats.md && includeImages);
      autoSaveScan = await ZDE.fsStorage.inspectSaveDestination(saveDirHandle, previewBaseName, expectedTicketNumber, useSubfolder).catch(() => null);
      if (autoSaveScan && (autoSaveScan.mdFile || autoSaveScan.docxFile)) {
        onProgress({ percent: 6, text: "Found existing export in folder — reading for incremental update..." });
        existingCache = await loadExistingCache(
          { updateMode: "folder", existingFolderScan: autoSaveScan, includeImages },
          expectedTicketNumber
        );
      }
    }

    // 3. Fetch ticket metadata, conversations, missing threads, and optional images.
    const { doc, imagesByFilename, stats } = await ZDE.zohoApi.fetchTicketExport({
      includeImages,
      existingCache,
      prefetchedContext: ticketInfo,
      onProgress
    });

    const baseName = ZDE.markdown.sanitizeFilenameBase(doc.ticketNumber, doc.title);
    const writtenFiles = [];

    // 4. Generate requested format payloads.
    onProgress({ percent: 92, text: "Building export files..." });
    const markdownText = formats.md
      ? ZDE.markdown.buildMarkdown(doc, { includeImages, imageRelPrefix: "./images/" })
      : null;
    const docxBytes = formats.docx
      ? await ZDE.docx.buildDocx(doc, { includeImages, imagesByFilename })
      : null;

    // 5. Write files to the chosen target.
    onProgress({ percent: 96, text: "Saving files to disk..." });

    if (!updateExisting) {
      const useSubfolder = Boolean(formats.md && includeImages);
      const targetFolderName = (useSubfolder && autoSaveScan?.folderExists) ? autoSaveScan.folderName : baseName;
      const targetDir = useSubfolder
        ? (autoSaveScan?.targetDirHandle || await saveDirHandle.getDirectoryHandle(targetFolderName, { create: true }))
        : saveDirHandle;

      if (formats.md) {
        if (autoSaveScan?.mdFile?.handle) {
          await ZDE.fsStorage.writeFileHandle(autoSaveScan.mdFile.handle, markdownText);
          writtenFiles.push(useSubfolder ? `${targetFolderName}/${autoSaveScan.mdFile.name}` : autoSaveScan.mdFile.name);
        } else {
          const mdName = `${baseName}.md`;
          await ZDE.fsStorage.writeNamedFile(targetDir, mdName, markdownText);
          writtenFiles.push(useSubfolder ? `${targetFolderName}/${mdName}` : mdName);
        }

        if (includeImages) {
          const imagesDir = await targetDir.getDirectoryHandle("images", { create: imagesByFilename.size > 0 }).catch(() => null);
          if (imagesDir) {
            for await (const [existingName, entry] of imagesDir.entries()) {
              if (entry.kind === "file" && /^image-\d+\.[a-z0-9]+$/i.test(existingName) && !imagesByFilename.has(existingName)) {
                await imagesDir.removeEntry(existingName).catch(() => {});
              }
            }
            for (const [filename, img] of imagesByFilename.entries()) {
              if (img.bytes && img.bytes.length) {
                await ZDE.fsStorage.writeNamedFile(imagesDir, filename, img.bytes);
              }
            }
            if (imagesByFilename.size > 0) {
              writtenFiles.push(`${targetFolderName}/images/ (${imagesByFilename.size} image${imagesByFilename.size === 1 ? "" : "s"})`);
            }
          }
        }
      }

      if (formats.docx) {
        if (autoSaveScan?.docxFile?.handle) {
          await ZDE.fsStorage.writeFileHandle(autoSaveScan.docxFile.handle, docxBytes);
          writtenFiles.push(useSubfolder ? `${targetFolderName}/${autoSaveScan.docxFile.name}` : autoSaveScan.docxFile.name);
        } else {
          const docxName = `${baseName}.docx`;
          await ZDE.fsStorage.writeNamedFile(targetDir, docxName, docxBytes);
          writtenFiles.push(useSubfolder ? `${targetFolderName}/${docxName}` : docxName);
        }
      }
    } else if (updateMode === "file-md") {
      await ZDE.fsStorage.writeFileHandle(existingFileHandle, markdownText);
      writtenFiles.push(existingFileHandle.name);
    } else if (updateMode === "file-docx") {
      await ZDE.fsStorage.writeFileHandle(existingFileHandle, docxBytes);
      writtenFiles.push(existingFileHandle.name);
    } else if (updateMode === "folder") {
      if (formats.md) {
        if (existingFolderScan?.mdFile?.handle) {
          await ZDE.fsStorage.writeFileHandle(existingFolderScan.mdFile.handle, markdownText);
          writtenFiles.push(existingFolderScan.mdFile.name);
        } else {
          const mdName = `${baseName}.md`;
          await ZDE.fsStorage.writeNamedFile(existingFolderHandle, mdName, markdownText);
          writtenFiles.push(mdName);
        }

        if (includeImages) {
          const imagesDir = await existingFolderHandle.getDirectoryHandle("images", { create: imagesByFilename.size > 0 }).catch(() => null);
          if (imagesDir) {
            // Remove stale exporter-generated image-XX.* files no longer referenced (e.g. cleaned footer logos)
            for await (const [existingName, entry] of imagesDir.entries()) {
              if (entry.kind === "file" && /^image-\d+\.[a-z0-9]+$/i.test(existingName) && !imagesByFilename.has(existingName)) {
                await imagesDir.removeEntry(existingName).catch(() => {});
              }
            }
            for (const [filename, img] of imagesByFilename.entries()) {
              if (img.bytes && img.bytes.length) {
                await ZDE.fsStorage.writeNamedFile(imagesDir, filename, img.bytes);
              }
            }
            if (imagesByFilename.size > 0) {
              writtenFiles.push(`images/ (${imagesByFilename.size} image${imagesByFilename.size === 1 ? "" : "s"})`);
            }
          }
        }
      }

      if (formats.docx) {
        if (existingFolderScan?.docxFile?.handle) {
          await ZDE.fsStorage.writeFileHandle(existingFolderScan.docxFile.handle, docxBytes);
          writtenFiles.push(existingFolderScan.docxFile.name);
        } else {
          const docxName = `${baseName}.docx`;
          await ZDE.fsStorage.writeNamedFile(existingFolderHandle, docxName, docxBytes);
          writtenFiles.push(docxName);
        }
      }
    }

    const parts = [
      `Exported ${stats.totalConversations} conversations in ${stats.elapsedSec}s`
    ];
    if (stats.reusedThreads > 0) {
      parts.push(`(${stats.reusedThreads} reused, ${stats.fetchedThreads} fetched)`);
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
    const parsed = ZDE.zohoApi.parseTicketUrl();
    if (!parsed) {
      ZDE.modal.showToast("Open a Zoho Desk ticket first to export.");
      return;
    }

    let ticketInfo = null;
    try {
      ticketInfo = await ZDE.zohoApi.peekTicketInfo();
    } catch (err) {
      console.warn("[Zoho Desk Exporter] Could not prefetch ticket header:", err);
    }

    await ZDE.modal.openModal({
      ticketInfo,
      onExport: runExport
    });
  }

  if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (message && message.type === "ZDE_OPEN_MODAL") {
        handleOpenModal()
          .then(() => sendResponse({ ok: true }))
          .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
        return true;
      }
      return false;
    });
  }

  // Expose helper for manual testing in DevTools
  ZDE.openModal = handleOpenModal;
})(typeof globalThis !== "undefined" ? globalThis : self);
