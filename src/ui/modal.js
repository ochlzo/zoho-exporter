// Product-agnostic, dynamically themed export modal with live file tree and auto-update detection.
(function initZeModal(global) {
  const ZE = (global.ZE = global.ZE || {});

  const MODAL_ID = "ze-export-modal-root";

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function showToast(message) {
    const existing = document.querySelector(".ze-toast");
    if (existing) existing.remove();
    const el = document.createElement("div");
    el.className = "ze-toast";
    el.textContent = message;
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 3500);
  }

  function closeModal() {
    const el = document.getElementById(MODAL_ID);
    if (el) el.remove();
  }

  function renderTreeRows(rows) {
    return rows.map((row) => {
      const nameClass = row.isFolder ? "ze-tree-name ze-tree-folder" : (row.muted ? "ze-tree-name ze-tree-muted" : "ze-tree-name");
      const badge = row.badge
        ? `<span class="ze-tree-badge ${row.badge === "NEW" ? "ze-tree-badge-create" : "ze-tree-badge-update"}">${row.badge}</span>`
        : "";
      const fullLabel = String(row.label || "");
      let nameHtml;
      if (!row.isFolder && !row.muted && /\.[^.\s]+$/.test(fullLabel)) {
        const dotIdx = fullLabel.lastIndexOf(".");
        const stem = fullLabel.slice(0, dotIdx);
        const ext = fullLabel.slice(dotIdx);
        nameHtml = `<span class="${nameClass}" title="${escapeHtml(fullLabel)}"><span class="ze-tree-stem">${escapeHtml(stem)}</span><span class="ze-tree-ext">${escapeHtml(ext)}</span></span>`;
      } else {
        nameHtml = `<span class="${nameClass}" title="${escapeHtml(fullLabel)}"><span class="ze-tree-stem">${escapeHtml(fullLabel)}</span></span>`;
      }
      return `<div class="ze-tree-line"><span class="ze-tree-branch">${row.branch || ""}</span>${nameHtml}${badge}</div>`;
    }).join("");
  }

  /**
   * Open the export modal for any registered SourceAdapter.
   * @param {{ adapter: object, header: object, onExport: Function }} config
   */
  async function openModal({ adapter, header, onExport }) {
    closeModal();

    const theme = adapter.getThemeProfile(document);
    const prefs = ZE.fsStorage.loadPrefs();
    const lastDirHandle = await ZE.fsStorage.loadLastDirectoryHandle();

    const state = {
      md: prefs.md,
      docx: prefs.docx,
      includeImages: prefs.includeImages,
      saveDirHandle: lastDirHandle || null,
      saveDirScan: null,
      warning: "",
      error: "",
      success: "",
      busy: false
    };

    const displayKey = header.displayKey || header.entityKey;
    const title = header.title || "Untitled";
    const baseName = header.baseName;

    const backdrop = document.createElement("div");
    backdrop.id = MODAL_ID;
    backdrop.className = "ze-backdrop";
    backdrop.setAttribute("data-ze-product", theme.product);
    backdrop.setAttribute("data-ze-theme", theme.mode);

    backdrop.innerHTML = `
      <div class="ze-modal" role="dialog" aria-modal="true" aria-labelledby="ze-modal-title">
        <div class="ze-header">
          <div style="min-width:0">
            <h2 class="ze-title" id="ze-modal-title">${escapeHtml(adapter.modalTitle)}</h2>
            <p class="ze-subtitle" title="${escapeHtml(displayKey)} — ${escapeHtml(title)}">${escapeHtml(displayKey)} — ${escapeHtml(title)}</p>
          </div>
          <button type="button" class="ze-close-btn" id="ze-close-x" aria-label="Close">&times;</button>
        </div>

        <div class="ze-body">
          <!-- Formats -->
          <div class="ze-section">
            <div class="ze-section-label">Export formats</div>
            <div class="ze-format-grid">
              <label class="ze-format-card" id="ze-card-md">
                <input type="checkbox" id="ze-fmt-md" />
                <div class="ze-format-info">
                  <span class="ze-format-name">Markdown</span>
                  <span class="ze-format-ext">.md file</span>
                </div>
              </label>
              <label class="ze-format-card" id="ze-card-docx">
                <input type="checkbox" id="ze-fmt-docx" />
                <div class="ze-format-info">
                  <span class="ze-format-name">Word Document</span>
                  <span class="ze-format-ext">.docx file</span>
                </div>
              </label>
            </div>
          </div>

          <!-- Images toggle -->
          <div class="ze-section">
            <div class="ze-toggle-row">
              <div class="ze-toggle-text">
                <span class="ze-toggle-title">Include displayed images</span>
                <span class="ze-toggle-desc" id="ze-images-desc"></span>
              </div>
              <label class="ze-switch">
                <input type="checkbox" id="ze-include-images" />
                <span class="ze-switch-track"></span>
              </label>
            </div>
          </div>

          <!-- Save location -->
          <div class="ze-section">
            <div class="ze-section-label">Save location</div>
            <div class="ze-picker-box">
              <div class="ze-picker-row">
                <div class="ze-picker-value" id="ze-save-folder-label"></div>
                <button type="button" class="${escapeHtml(theme.secondaryBtnClass)}" id="ze-pick-save-btn">Choose Folder</button>
              </div>
              <div class="ze-tree" id="ze-save-tree" hidden></div>
              <div class="ze-hint-note" id="ze-save-hint" hidden></div>
            </div>
          </div>

          <!-- Progress -->
          <div class="ze-progress-wrap" id="ze-progress-wrap" hidden>
            <div class="ze-progress-bar"><div class="ze-progress-fill" id="ze-progress-fill"></div></div>
            <div class="ze-progress-text" id="ze-progress-text">Preparing...</div>
          </div>

          <!-- Alerts -->
          <div class="ze-alert ze-alert-warn" id="ze-warn" hidden></div>
          <div class="ze-alert ze-alert-error" id="ze-error" hidden></div>
          <div class="ze-alert ze-alert-success" id="ze-success" hidden></div>
        </div>

        <div class="ze-footer">
          <button type="button" class="${escapeHtml(theme.secondaryBtnClass)}" id="ze-cancel-btn">Cancel</button>
          <button type="button" class="${escapeHtml(theme.primaryBtnClass)}" id="ze-export-btn">Export</button>
        </div>
      </div>
    `;

    (theme.mountRoot || document.body).appendChild(backdrop);

    const el = {
      fmtMd: backdrop.querySelector("#ze-fmt-md"),
      fmtDocx: backdrop.querySelector("#ze-fmt-docx"),
      cardMd: backdrop.querySelector("#ze-card-md"),
      cardDocx: backdrop.querySelector("#ze-card-docx"),
      includeImages: backdrop.querySelector("#ze-include-images"),
      imagesDesc: backdrop.querySelector("#ze-images-desc"),
      saveFolderLabel: backdrop.querySelector("#ze-save-folder-label"),
      pickSaveBtn: backdrop.querySelector("#ze-pick-save-btn"),
      saveTree: backdrop.querySelector("#ze-save-tree"),
      saveHint: backdrop.querySelector("#ze-save-hint"),
      progressWrap: backdrop.querySelector("#ze-progress-wrap"),
      progressFill: backdrop.querySelector("#ze-progress-fill"),
      progressText: backdrop.querySelector("#ze-progress-text"),
      warn: backdrop.querySelector("#ze-warn"),
      error: backdrop.querySelector("#ze-error"),
      success: backdrop.querySelector("#ze-success"),
      closeX: backdrop.querySelector("#ze-close-x"),
      cancelBtn: backdrop.querySelector("#ze-cancel-btn"),
      exportBtn: backdrop.querySelector("#ze-export-btn")
    };

    let saveScanSeq = 0;

    async function refreshSaveScan() {
      const seq = ++saveScanSeq;
      if (!state.saveDirHandle) {
        state.saveDirScan = null;
        render();
        return;
      }
      const useSubfolder = Boolean(state.md && state.includeImages);
      try {
        const scan = await ZE.fsStorage.inspectSaveDestination(
          state.saveDirHandle,
          baseName,
          header.entityKey,
          useSubfolder
        );
        if (seq !== saveScanSeq) return;
        state.saveDirScan = scan;
      } catch {
        if (seq !== saveScanSeq) return;
        state.saveDirScan = null;
      }
      render();
    }

    function render() {
      el.fmtMd.checked = state.md;
      el.fmtDocx.checked = state.docx;
      el.cardMd.classList.toggle("ze-selected", state.md);
      el.cardDocx.classList.toggle("ze-selected", state.docx);
      el.includeImages.checked = state.includeImages;

      // Tailored image toggle hint
      const hints = adapter.imageToggleHint || {};
      if (!state.includeImages) {
        el.imagesDesc.textContent = hints.off || "Skips downloading images; inline images appear as text placeholders.";
      } else if (state.md) {
        el.imagesDesc.textContent = hints.md || "Saves inside a folder with an images/ subfolder linked from Markdown.";
      } else {
        el.imagesDesc.textContent = hints.docx || "Embeds displayed images directly inside the .docx document.";
      }

      // Folder label & file tree
      let existingDetected = false;
      if (state.saveDirHandle) {
        el.saveFolderLabel.innerHTML = `<strong>Folder:</strong> ${escapeHtml(state.saveDirHandle.name)}`;
        el.pickSaveBtn.textContent = "Change Folder";

        const useSubfolder = Boolean(state.md && state.includeImages);
        const scan = state.saveDirScan;
        const rows = [];

        if (state.md || state.docx) {
          rows.push({ branch: "", label: `${state.saveDirHandle.name}/`, isFolder: true });
          const children = [];

          if (useSubfolder) {
            const folderName = scan?.folderExists ? scan.folderName : baseName;
            rows.push({
              branch: "└── ",
              label: `${folderName}/`,
              isFolder: true,
              badge: scan?.folderExists ? "UPDATE" : ""
            });
            if (state.md) {
              const mdExists = Boolean(scan?.mdFile);
              if (mdExists) existingDetected = true;
              children.push({
                label: mdExists ? scan.mdFile.name : `${baseName}.md`,
                badge: mdExists ? "UPDATE" : "NEW"
              });
              children.push({
                label: "images/",
                isFolder: true,
                subLabel: "image-*.png",
                badge: scan?.imagesDirHandle ? "SYNC" : ""
              });
            }
            if (state.docx) {
              const docxExists = Boolean(scan?.docxFile);
              if (docxExists) existingDetected = true;
              children.push({
                label: docxExists ? scan.docxFile.name : `${baseName}.docx`,
                badge: docxExists ? "UPDATE" : "NEW"
              });
            }
            children.forEach((child, idx) => {
              const isLast = idx === children.length - 1;
              rows.push({
                branch: `    ${isLast ? "└── " : "├── "}`,
                label: child.label,
                isFolder: child.isFolder,
                badge: child.badge
              });
              if (child.subLabel) {
                rows.push({
                  branch: `    ${isLast ? "    " : "│   "}└── `,
                  label: child.subLabel,
                  muted: true
                });
              }
            });
          } else {
            if (state.md) {
              const mdExists = Boolean(scan?.mdFile);
              if (mdExists) existingDetected = true;
              children.push({
                label: mdExists ? scan.mdFile.name : `${baseName}.md`,
                badge: mdExists ? "UPDATE" : "NEW"
              });
            }
            if (state.docx) {
              const docxExists = Boolean(scan?.docxFile);
              if (docxExists) existingDetected = true;
              children.push({
                label: docxExists ? scan.docxFile.name : `${baseName}.docx`,
                badge: docxExists ? "UPDATE" : "NEW"
              });
            }
            children.forEach((child, idx) => {
              const isLast = idx === children.length - 1;
              rows.push({
                branch: isLast ? "└── " : "├── ",
                label: child.label,
                badge: child.badge
              });
            });
          }
        }

        el.saveTree.hidden = rows.length === 0;
        el.saveTree.innerHTML = renderTreeRows(rows);
        el.saveHint.hidden = !existingDetected;
        if (existingDetected) {
          el.saveHint.textContent = "Existing export detected in this folder — will run a fast incremental update.";
        }
      } else {
        el.saveFolderLabel.innerHTML = `<span class="ze-picker-placeholder">No folder selected yet</span>`;
        el.pickSaveBtn.textContent = "Choose Folder";
        el.saveTree.hidden = true;
        el.saveTree.innerHTML = "";
        el.saveHint.hidden = true;
      }

      // Alerts
      el.warn.hidden = !state.warning;
      el.warn.textContent = state.warning;
      el.error.hidden = !state.error;
      el.error.textContent = state.error;
      el.success.hidden = !state.success;
      el.success.textContent = state.success;

      // Interactive disabled state
      const anyFormat = state.md || state.docx;
      const canExport = !state.busy && anyFormat && Boolean(state.saveDirHandle);

      el.fmtMd.disabled = state.busy;
      el.fmtDocx.disabled = state.busy;
      el.includeImages.disabled = state.busy;
      el.pickSaveBtn.disabled = state.busy;
      el.closeX.disabled = state.busy;
      el.cancelBtn.disabled = state.busy;
      el.exportBtn.disabled = !canExport;
      el.exportBtn.textContent = state.busy
        ? "Exporting..."
        : (existingDetected ? "Update & Export" : "Export");
    }

    function persistPrefs() {
      ZE.fsStorage.savePrefs({
        md: state.md,
        docx: state.docx,
        includeImages: state.includeImages
      });
    }

    el.fmtMd.addEventListener("change", () => {
      state.md = el.fmtMd.checked;
      state.error = "";
      state.success = "";
      persistPrefs();
      render();
      refreshSaveScan();
    });

    el.fmtDocx.addEventListener("change", () => {
      state.docx = el.fmtDocx.checked;
      state.error = "";
      state.success = "";
      persistPrefs();
      render();
      refreshSaveScan();
    });

    el.includeImages.addEventListener("change", () => {
      state.includeImages = el.includeImages.checked;
      state.error = "";
      state.success = "";
      persistPrefs();
      render();
      refreshSaveScan();
    });

    el.pickSaveBtn.addEventListener("click", async () => {
      state.error = "";
      state.warning = "";
      try {
        const dir = await ZE.fsStorage.pickSaveDirectory();
        if (dir) {
          state.saveDirHandle = dir;
          state.saveDirScan = null;
          render();
          await refreshSaveScan();
        }
      } catch (err) {
        if (err?.name !== "AbortError") {
          state.error = err?.message || "Could not select folder.";
        }
      }
      render();
    });

    function handleClose() {
      if (state.busy) return;
      document.removeEventListener("keydown", onKeyDown);
      closeModal();
    }

    function onKeyDown(e) {
      if (e.key === "Escape") handleClose();
    }

    document.addEventListener("keydown", onKeyDown);
    el.closeX.addEventListener("click", handleClose);
    el.cancelBtn.addEventListener("click", handleClose);
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) handleClose();
    });

    el.exportBtn.addEventListener("click", async () => {
      if (state.busy) return;
      state.busy = true;
      state.error = "";
      state.success = "";
      el.progressWrap.hidden = false;
      el.progressFill.style.width = "4%";
      el.progressText.textContent = "Starting export...";
      render();

      try {
        const result = await onExport({
          formats: { md: state.md, docx: state.docx },
          includeImages: state.includeImages,
          saveDirHandle: state.saveDirHandle,
          adapter,
          header,
          onProgress: ({ percent, text }) => {
            if (typeof percent === "number") {
              el.progressFill.style.width = `${Math.max(2, Math.min(100, percent))}%`;
            }
            if (text) el.progressText.textContent = text;
          }
        });

        el.progressFill.style.width = "100%";
        el.progressText.textContent = "Complete!";
        state.success = result.summary;
        state.busy = false;
        render();
        await refreshSaveScan();
      } catch (err) {
        console.error("[Zoho Exporter] Export failed:", err);
        state.error = err?.message || String(err);
        el.progressWrap.hidden = true;
        state.busy = false;
        render();
      }
    });

    render();
    refreshSaveScan();
  }

  ZE.modal = {
    openModal,
    closeModal,
    showToast
  };
})(typeof globalThis !== "undefined" ? globalThis : self);
