// Injected Zoho Desk-styled modal UI for configuring and running ticket exports.
(function initZdeModal(global) {
  const ZDE = (global.ZDE = global.ZDE || {});

  const MODAL_ID = "zde-export-modal-root";
  const ZOHO_BTN_PRIMARY = "zdr_button_tag zd_v2-button-bold d-antialiased zd_v2-button-primaryfilled zd_v2-button-medium zd_v2-button-container zd_v2-button-native zd_v2-button-varClass d-relative zde-btn zde-btn-primary";
  const ZOHO_BTN_SECONDARY = "zdr_button_tag zd_v2-button-bold d-antialiased zd_v2-button-secondary zd_v2-button-medium zd_v2-button-container zd_v2-button-native zd_v2-button-varClass d-relative zde-btn zde-btn-secondary";

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function showToast(message) {
    const existing = document.querySelector(".zde-toast");
    if (existing) existing.remove();
    const el = document.createElement("div");
    el.className = "zde-toast";
    el.textContent = message;
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 3500);
  }

  function getMountRoot() {
    return document.querySelector("[data-desk-mode]") || document.body;
  }

  function closeModal() {
    const el = document.getElementById(MODAL_ID);
    if (el) el.remove();
  }

  /**
   * Open the export modal.
   * @param {{ ticketInfo: object|null, onExport: Function }} config
   */
  async function openModal({ ticketInfo, onExport }) {
    closeModal();

    const prefs = ZDE.fsStorage.loadPrefs();
    const lastDirHandle = await ZDE.fsStorage.loadLastDirectoryHandle();

    const state = {
      md: prefs.md,
      docx: prefs.docx,
      includeImages: prefs.includeImages,
      updateExisting: false,
      saveDirHandle: lastDirHandle || null,
      saveDirScan: null,
      existingFileHandle: null,
      existingFileFormat: null, // "md" | "docx"
      existingFileMeta: null,
      existingFolderHandle: null,
      existingFolderScan: null,
      warning: "",
      error: "",
      success: "",
      busy: false
    };

    const ticketNumber = ticketInfo?.ticketNumber || document.title.match(/#(\d+)/)?.[1] || "ticket";
    const ticketTitle = ticketInfo?.title || "Zoho Desk Ticket";
    const baseName = ZDE.markdown.sanitizeFilenameBase(ticketNumber, ticketTitle);

    const backdrop = document.createElement("div");
    backdrop.id = MODAL_ID;
    backdrop.className = "zde-backdrop";
    backdrop.innerHTML = `
      <div class="zde-modal" role="dialog" aria-modal="true" aria-labelledby="zde-modal-title">
        <div class="zde-header">
          <div style="min-width:0">
            <h2 class="zde-title" id="zde-modal-title">Export Zoho Desk Ticket</h2>
            <p class="zde-subtitle" title="#${escapeHtml(ticketNumber)} — ${escapeHtml(ticketTitle)}">#${escapeHtml(ticketNumber)} — ${escapeHtml(ticketTitle)}</p>
          </div>
          <button type="button" class="zde-close-btn" id="zde-close-x" aria-label="Close">&times;</button>
        </div>

        <div class="zde-body">
          <!-- Formats -->
          <div class="zde-section">
            <div class="zde-section-label">Export formats</div>
            <div class="zde-format-grid">
              <label class="zde-format-card" id="zde-card-md">
                <input type="checkbox" id="zde-fmt-md" />
                <div class="zde-format-info">
                  <span class="zde-format-name">Markdown</span>
                  <span class="zde-format-ext">.md file</span>
                </div>
              </label>
              <label class="zde-format-card" id="zde-card-docx">
                <input type="checkbox" id="zde-fmt-docx" />
                <div class="zde-format-info">
                  <span class="zde-format-name">Word Document</span>
                  <span class="zde-format-ext">.docx file</span>
                </div>
              </label>
            </div>
          </div>

          <!-- Images toggle -->
          <div class="zde-section">
            <div class="zde-toggle-row">
              <div class="zde-toggle-text">
                <span class="zde-toggle-title">Include displayed images</span>
                <span class="zde-toggle-desc" id="zde-images-desc"></span>
              </div>
              <label class="zde-switch">
                <input type="checkbox" id="zde-include-images" />
                <span class="zde-switch-track"></span>
              </label>
            </div>
          </div>

          <!-- Update existing toggle -->
          <div class="zde-section">
            <div class="zde-toggle-row">
              <div class="zde-toggle-text">
                <span class="zde-toggle-title">Update existing export (optional)</span>
                <span class="zde-toggle-desc">Reuses already-exported threads so updates finish in seconds.</span>
              </div>
              <label class="zde-switch">
                <input type="checkbox" id="zde-update-existing" />
                <span class="zde-switch-track"></span>
              </label>
            </div>
          </div>

          <!-- Destination / existing selector -->
          <div class="zde-section">
            <div class="zde-section-label" id="zde-dest-label">Save location</div>
            <div class="zde-picker-box">
              <div class="zde-picker-row">
                <div class="zde-picker-value" id="zde-picker-value"></div>
                <button type="button" class="${ZOHO_BTN_SECONDARY}" id="zde-pick-btn">Choose folder</button>
              </div>
              <div class="zde-preview-list" id="zde-preview-list"></div>
            </div>
          </div>

          <!-- Messages & progress -->
          <div class="zde-alert zde-alert-warn" id="zde-warn" hidden></div>
          <div class="zde-alert zde-alert-error" id="zde-error" hidden></div>
          <div class="zde-alert zde-alert-success" id="zde-success" hidden></div>

          <div class="zde-progress-wrap" id="zde-progress-wrap" hidden>
            <div class="zde-progress-bar">
              <div class="zde-progress-fill" id="zde-progress-fill"></div>
            </div>
            <div class="zde-progress-text" id="zde-progress-text"></div>
          </div>
        </div>

        <div class="zde-footer">
          <button type="button" class="${ZOHO_BTN_SECONDARY}" id="zde-cancel-btn">Cancel</button>
          <button type="button" class="${ZOHO_BTN_PRIMARY}" id="zde-export-btn">Export</button>
        </div>
      </div>
    `;

    getMountRoot().appendChild(backdrop);

    const els = {
      closeX: backdrop.querySelector("#zde-close-x"),
      cancelBtn: backdrop.querySelector("#zde-cancel-btn"),
      exportBtn: backdrop.querySelector("#zde-export-btn"),
      fmtMd: backdrop.querySelector("#zde-fmt-md"),
      fmtDocx: backdrop.querySelector("#zde-fmt-docx"),
      cardMd: backdrop.querySelector("#zde-card-md"),
      cardDocx: backdrop.querySelector("#zde-card-docx"),
      includeImages: backdrop.querySelector("#zde-include-images"),
      imagesDesc: backdrop.querySelector("#zde-images-desc"),
      updateExisting: backdrop.querySelector("#zde-update-existing"),
      destLabel: backdrop.querySelector("#zde-dest-label"),
      pickerValue: backdrop.querySelector("#zde-picker-value"),
      pickBtn: backdrop.querySelector("#zde-pick-btn"),
      previewList: backdrop.querySelector("#zde-preview-list"),
      warn: backdrop.querySelector("#zde-warn"),
      error: backdrop.querySelector("#zde-error"),
      success: backdrop.querySelector("#zde-success"),
      progressWrap: backdrop.querySelector("#zde-progress-wrap"),
      progressFill: backdrop.querySelector("#zde-progress-fill"),
      progressText: backdrop.querySelector("#zde-progress-text")
    };

    // Determine picker mode when updateExisting is ON:
    // - "file-md": only .md & includeImages OFF -> enforce .md file picker
    // - "file-docx": only .docx -> enforce .docx file picker
    // - "folder": (.md + includeImages ON) OR (both .md & .docx) -> pick existing export folder
    function getUpdatePickerMode() {
      if (state.md && !state.docx && !state.includeImages) return "file-md";
      if (state.docx && !state.md) return "file-docx";
      return "folder";
    }

    function renderFileTree(rootName, children) {
      // children: [{ name, isFolder?, badge?, badgeKind?, muted?, children?: [...] }]
      const rows = [];
      function formatNodeName(name, isFolder) {
        if (isFolder) return `<span class="zde-tree-stem">${escapeHtml(name)}</span>`;
        const dot = name.lastIndexOf(".");
        if (dot > 0 && dot < name.length - 1) {
          return `<span class="zde-tree-stem">${escapeHtml(name.slice(0, dot))}</span><span class="zde-tree-ext">${escapeHtml(name.slice(dot))}</span>`;
        }
        return `<span class="zde-tree-stem">${escapeHtml(name)}</span>`;
      }

      if (rootName) {
        rows.push(
          `<div class="zde-tree-line">` +
            `<span class="zde-tree-name zde-tree-folder" title="${escapeHtml(rootName)}">${formatNodeName(rootName, true)}</span>` +
          `</div>`
        );
      }

      function walk(nodes, prefix) {
        nodes.forEach((node, idx) => {
          const isLast = idx === nodes.length - 1;
          const connector = isLast ? "└── " : "├── ";
          const nameCls = node.isFolder
            ? "zde-tree-name zde-tree-folder"
            : (node.muted ? "zde-tree-name zde-tree-muted" : "zde-tree-name");
          const badgeHtml = node.badge
            ? `<span class="zde-tree-badge zde-tree-badge-${node.badgeKind || "create"}">${escapeHtml(node.badge)}</span>`
            : "";
          rows.push(
            `<div class="zde-tree-line">` +
              `<span class="zde-tree-branch">${prefix}${connector}</span>` +
              `<span class="${nameCls}" title="${escapeHtml(node.name)}">${formatNodeName(node.name, Boolean(node.isFolder))}</span>` +
              badgeHtml +
            `</div>`
          );
          if (node.children && node.children.length) {
            walk(node.children, prefix + (isLast ? "    " : "│   "));
          }
        });
      }

      walk(children, "");
      return `<div class="zde-tree">${rows.join("")}</div>`;
    }

    function clearStatusMessages() {
      state.error = "";
      state.success = "";
    }

    let scanSeq = 0;
    async function refreshSaveDirScan() {
      const seq = ++scanSeq;
      if (state.updateExisting || !state.saveDirHandle) {
        state.saveDirScan = null;
        return;
      }
      try {
        const useSubfolder = Boolean(state.md && state.includeImages);
        const scan = await ZDE.fsStorage.inspectSaveDestination(state.saveDirHandle, baseName, ticketNumber, useSubfolder);
        if (seq !== scanSeq) return;
        state.saveDirScan = scan;
        syncUI();
      } catch {
        if (seq === scanSeq) state.saveDirScan = null;
      }
    }

    function syncUI() {
      els.fmtMd.checked = state.md;
      els.fmtDocx.checked = state.docx;
      els.cardMd.classList.toggle("zde-selected", state.md);
      els.cardDocx.classList.toggle("zde-selected", state.docx);
      els.includeImages.checked = state.includeImages;
      els.updateExisting.checked = state.updateExisting;

      // Dynamic images description
      if (state.includeImages) {
        if (state.md && state.docx) {
          els.imagesDesc.textContent = "Saves Markdown inside a ticket folder with images/ and embeds images inside .docx.";
        } else if (state.md) {
          els.imagesDesc.textContent = "Saves Markdown inside a folder with an images/ subfolder so images link cleanly.";
        } else if (state.docx) {
          els.imagesDesc.textContent = "Embeds displayed images directly inside the .docx document.";
        } else {
          els.imagesDesc.textContent = "Select at least one export format above.";
        }
      } else {
        els.imagesDesc.textContent = "Images will appear as [Inline image] text placeholders.";
      }

      const anyFormat = state.md || state.docx;
      let hasValidTarget = false;

      if (!state.updateExisting) {
        els.destLabel.textContent = "Save location";
        els.pickBtn.textContent = state.saveDirHandle ? "Change folder" : "Choose folder";
        if (state.saveDirHandle) {
          hasValidTarget = true;
          els.pickerValue.innerHTML = `<strong>Folder:</strong> ${escapeHtml(state.saveDirHandle.name)}`;
          const usesSubfolder = state.md && state.includeImages;
          const scan = state.saveDirScan;
          const fileNodes = [];
          if (state.md) {
            fileNodes.push(scan?.mdFile
              ? { name: scan.mdFile.name, badge: "update", badgeKind: "update" }
              : { name: `${baseName}.md`, badge: "new", badgeKind: "create" });
          }
          if (usesSubfolder) {
            fileNodes.push({
              name: "images/",
              isFolder: true,
              badge: scan?.imagesDirHandle ? "sync" : "new",
              badgeKind: scan?.imagesDirHandle ? "update" : "create",
              children: [{ name: "image-*.png", muted: true }]
            });
          }
          if (state.docx) {
            fileNodes.push(scan?.docxFile
              ? { name: scan.docxFile.name, badge: "update", badgeKind: "update" }
              : { name: `${baseName}.docx`, badge: "new", badgeKind: "create" });
          }

          const hasExistingMatch = Boolean((state.md && scan?.mdFile) || (state.docx && scan?.docxFile));
          const existingNote = hasExistingMatch
            ? `<div style="margin-top:6px">Existing export detected — will run a fast incremental update.</div>`
            : "";

          if (!fileNodes.length) {
            els.previewList.textContent = "Select at least one format to preview output.";
          } else if (usesSubfolder) {
            const subName = scan?.folderExists ? scan.folderName : baseName;
            els.previewList.innerHTML = renderFileTree(`${state.saveDirHandle.name}/`, [
              { name: `${subName}/`, isFolder: true, children: fileNodes }
            ]) + existingNote;
          } else {
            els.previewList.innerHTML = renderFileTree(`${state.saveDirHandle.name}/`, fileNodes) + existingNote;
          }
        } else {
          els.pickerValue.innerHTML = `<span class="zde-picker-placeholder">No folder selected yet</span>`;
          els.previewList.textContent = "Choose any local or OneDrive folder where the export should be saved.";
        }
      } else {
        const mode = getUpdatePickerMode();
        if (mode === "file-md" || mode === "file-docx") {
          const expectedExt = mode === "file-md" ? "md" : "docx";
          els.destLabel.textContent = `Existing .${expectedExt} file to update`;
          els.pickBtn.textContent = `Select .${expectedExt} file`;

          if (state.existingFileHandle && state.existingFileFormat === expectedExt) {
            hasValidTarget = true;
            els.pickerValue.innerHTML = `<strong>File:</strong> ${escapeHtml(state.existingFileHandle.name)}`;
            const cachedCount = state.existingFileMeta?.cachedCount;
            const note = cachedCount != null
              ? `<div style="margin-top:6px">${cachedCount} existing conversations detected for fast incremental update.</div>`
              : "";
            els.previewList.innerHTML = renderFileTree(null, [
              { name: state.existingFileHandle.name, badge: "update", badgeKind: "update" }
            ]) + note;
          } else {
            els.pickerValue.innerHTML = `<span class="zde-picker-placeholder">No .${expectedExt} file selected</span>`;
            els.previewList.textContent = `File picker is restricted to .${expectedExt} files.`;
          }
        } else {
          els.destLabel.textContent = "Existing export folder to update";
          els.pickBtn.textContent = state.existingFolderHandle ? "Change folder" : "Select export folder";

          if (state.existingFolderHandle) {
            hasValidTarget = true;
            els.pickerValue.innerHTML = `<strong>Folder:</strong> ${escapeHtml(state.existingFolderHandle.name)}`;
            const scan = state.existingFolderScan;
            const nodes = [];
            if (state.md) {
              nodes.push(scan?.mdFile
                ? { name: scan.mdFile.name, badge: "update", badgeKind: "update" }
                : { name: `${baseName}.md`, badge: "new", badgeKind: "create" });
              if (state.includeImages) {
                nodes.push({
                  name: "images/",
                  isFolder: true,
                  badge: scan?.imagesDirHandle ? "sync" : "new",
                  badgeKind: scan?.imagesDirHandle ? "update" : "create",
                  children: [{ name: "image-*.png", muted: true }]
                });
              }
            }
            if (state.docx) {
              nodes.push(scan?.docxFile
                ? { name: scan.docxFile.name, badge: "update", badgeKind: "update" }
                : { name: `${baseName}.docx`, badge: "new", badgeKind: "create" });
            }
            els.previewList.innerHTML = nodes.length
              ? renderFileTree(`${state.existingFolderHandle.name}/`, nodes)
              : "Select at least one format to preview output.";
          } else {
            els.pickerValue.innerHTML = `<span class="zde-picker-placeholder">No export folder selected</span>`;
            els.previewList.textContent = state.md && state.includeImages
              ? "Folder access is required to write linked images into images/ alongside the .md file."
              : "Select the folder containing your existing .md / .docx export files.";
          }
        }
      }

      els.warn.hidden = !state.warning;
      els.warn.textContent = state.warning;

      els.error.hidden = !state.error;
      els.error.textContent = state.error;

      els.success.hidden = !state.success;
      els.success.textContent = state.success;

      // Disable controls while exporting
      for (const ctrl of [els.fmtMd, els.fmtDocx, els.includeImages, els.updateExisting, els.pickBtn, els.closeX, els.cancelBtn]) {
        ctrl.disabled = state.busy;
      }
      const willUpdateExisting = state.updateExisting || Boolean(
        !state.updateExisting && state.saveDirScan && ((state.md && state.saveDirScan.mdFile) || (state.docx && state.saveDirScan.docxFile))
      );
      els.exportBtn.disabled = state.busy || !anyFormat || !hasValidTarget;
      els.exportBtn.textContent = state.busy
        ? "Exporting..."
        : (willUpdateExisting ? "Update Export" : "Export");
      els.cancelBtn.textContent = state.success ? "Close" : "Cancel";
    }

    function onFormatOrToggleChange() {
      clearStatusMessages();
      state.warning = "";
      ZDE.fsStorage.savePrefs({ md: state.md, docx: state.docx, includeImages: state.includeImages });
      // Reset mismatched file handle if user switched single-file format
      if (state.updateExisting) {
        const mode = getUpdatePickerMode();
        if (mode === "file-md" && state.existingFileFormat !== "md") {
          state.existingFileHandle = null;
          state.existingFileFormat = null;
          state.existingFileMeta = null;
        } else if (mode === "file-docx" && state.existingFileFormat !== "docx") {
          state.existingFileHandle = null;
          state.existingFileFormat = null;
          state.existingFileMeta = null;
        }
      }
      syncUI();
      refreshSaveDirScan();
    }

    els.fmtMd.addEventListener("change", () => {
      state.md = els.fmtMd.checked;
      onFormatOrToggleChange();
    });

    els.fmtDocx.addEventListener("change", () => {
      state.docx = els.fmtDocx.checked;
      onFormatOrToggleChange();
    });

    els.includeImages.addEventListener("change", () => {
      state.includeImages = els.includeImages.checked;
      onFormatOrToggleChange();
    });

    els.updateExisting.addEventListener("change", () => {
      state.updateExisting = els.updateExisting.checked;
      state.warning = "";
      clearStatusMessages();
      syncUI();
      refreshSaveDirScan();
    });

    els.pickBtn.addEventListener("click", async () => {
      clearStatusMessages();
      state.warning = "";
      try {
        if (!state.updateExisting) {
          const dir = await ZDE.fsStorage.pickSaveDirectory();
          state.saveDirHandle = dir;
          state.saveDirScan = null;
          await refreshSaveDirScan();
        } else {
          const mode = getUpdatePickerMode();
          if (mode === "file-md" || mode === "file-docx") {
            const fmt = mode === "file-md" ? "md" : "docx";
            const fileHandle = await ZDE.fsStorage.pickExistingFile(fmt);
            if (!fileHandle) return;
            state.existingFileHandle = fileHandle;
            state.existingFileFormat = fmt;
            // Quick peek to validate ticket number and count cached threads
            const file = await fileHandle.getFile();
            let parsed = null;
            if (fmt === "md") {
              parsed = ZDE.markdown.parseExistingMarkdown(await file.text());
            } else {
              parsed = await ZDE.docx.readDocxCache(await file.arrayBuffer());
            }
            const fileTicket = parsed?.meta?.ticketNumber;
            state.existingFileMeta = {
              ticketNumber: fileTicket || null,
              cachedCount: parsed?.recordsById?.size || 0
            };
            if (fileTicket && ticketNumber && String(fileTicket) !== String(ticketNumber)) {
              state.warning = `Heads up: "${fileHandle.name}" looks like ticket #${fileTicket}, not #${ticketNumber}. Its old conversations will not be reused, and it will be overwritten with #${ticketNumber}.`;
            }
          } else {
            const dirHandle = await ZDE.fsStorage.pickExistingExportFolder();
            const scan = await ZDE.fsStorage.inspectExportFolder(dirHandle, ticketNumber);
            state.existingFolderHandle = dirHandle;
            state.existingFolderScan = scan;
            // Check ticket number on discovered file
            if (scan.mdFile) {
              const txt = await (await scan.mdFile.handle.getFile()).text();
              const parsed = ZDE.markdown.parseExistingMarkdown(txt);
              if (parsed.meta?.ticketNumber && String(parsed.meta.ticketNumber) !== String(ticketNumber)) {
                state.warning = `Heads up: "${scan.mdFile.name}" in this folder is for ticket #${parsed.meta.ticketNumber}, not #${ticketNumber}.`;
              }
            } else if (scan.docxFile) {
              const buf = await (await scan.docxFile.handle.getFile()).arrayBuffer();
              const parsed = await ZDE.docx.readDocxCache(buf);
              if (parsed.meta?.ticketNumber && String(parsed.meta.ticketNumber) !== String(ticketNumber)) {
                state.warning = `Heads up: "${scan.docxFile.name}" in this folder is for ticket #${parsed.meta.ticketNumber}, not #${ticketNumber}.`;
              }
            }
          }
        }
      } catch (err) {
        if (err && err.name !== "AbortError") {
          state.error = err.message || String(err);
        }
      }
      syncUI();
    });

    const handleClose = () => {
      if (state.busy) return;
      document.removeEventListener("keydown", onKeyDown);
      closeModal();
    };

    const onKeyDown = (e) => {
      if (e.key === "Escape" && !state.busy) handleClose();
    };

    document.addEventListener("keydown", onKeyDown);
    els.closeX.addEventListener("click", handleClose);
    els.cancelBtn.addEventListener("click", handleClose);
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop && !state.busy) handleClose();
    });

    els.exportBtn.addEventListener("click", async () => {
      if (state.busy) return;
      clearStatusMessages();
      state.busy = true;
      els.progressWrap.hidden = false;
      els.progressFill.style.width = "4%";
      els.progressText.textContent = "Preparing export...";
      syncUI();

      try {
        const updateMode = state.updateExisting ? getUpdatePickerMode() : null;
        const result = await onExport({
          formats: { md: state.md, docx: state.docx },
          includeImages: state.includeImages,
          updateExisting: state.updateExisting,
          updateMode,
          saveDirHandle: state.saveDirHandle,
          existingFileHandle: state.existingFileHandle,
          existingFolderHandle: state.existingFolderHandle,
          existingFolderScan: state.existingFolderScan,
          ticketInfo,
          onProgress: ({ percent, text }) => {
            if (typeof percent === "number") {
              els.progressFill.style.width = `${Math.max(4, Math.min(100, percent))}%`;
            }
            if (text) els.progressText.textContent = text;
          }
        });

        els.progressFill.style.width = "100%";
        els.progressText.textContent = "Export complete.";
        state.success = result.summary;
        await refreshSaveDirScan();
      } catch (err) {
        els.progressWrap.hidden = true;
        state.error = err?.message || String(err);
      } finally {
        state.busy = false;
        syncUI();
      }
    });

    syncUI();
    refreshSaveDirScan();
  }

  ZDE.modal = {
    openModal,
    closeModal,
    showToast
  };
})(typeof globalThis !== "undefined" ? globalThis : self);
