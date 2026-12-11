# Zoho Exporter (Desk & Projects)

<p align="center">
  <img src="docs/modal-desk-light.png" alt="Zoho Desk Export Modal (Light)" width="48%" />
  <img src="docs/modal-projects-dark.png" alt="Zoho Projects Export Modal (Dark)" width="48%" />
</p>

Fast, API-driven Microsoft Edge (Manifest V3) extension for exporting **Zoho Desk tickets** and **Zoho Projects tasks** to clean **Markdown (`.md`)** and **Word (`.docx`)** files—zero build step, zero external dependencies.

## Features

- **Fast REST API export:** Fetches Zoho Desk tickets (`CONCURRENCY = 50`) and Zoho Projects tasks + comments directly via same-origin APIs instead of slow DOM scraping.
- **Clean output only:** Strips quoted email history, signatures, disclaimers, social icons, banners, and repeated logos on Desk; exports task metadata, description, chronological comments, `@mentions`, and clickable attachment links on Projects.
- **Markdown & Word (`.docx`):** Export either or both formats with optional inline images (linked under `./images/` for `.md`, embedded inside `.docx`, validated and deduplicated).
- **Automatic incremental updates:** Remembers your save folder per Zoho origin, reuses unchanged threads/comments and images when an existing export is detected, and prunes stale image files.
- **Native adaptive UI:** Automatically matches Zoho Desk and Zoho Projects styling in both light and dark modes, with a live file-tree preview.

## Install & Run in Microsoft Edge

### 1. Clone the repository

```bash
git clone https://github.com/ochlzo/zoho-exporter.git
cd zoho-exporter
```

### 2. Load the extension in Microsoft Edge

1. Open Microsoft Edge and navigate to `edge://extensions/`.
2. Enable **Developer mode** (toggle in the left sidebar).
3. Click **Load unpacked** and select the cloned `zoho-exporter` folder (the folder containing `manifest.json`).
4. *(Optional)* Click the puzzle-piece Extensions icon in Edge's toolbar and pin **Zoho Exporter (Desk & Projects)** for one-click access.

### 3. Export a ticket or task

1. Open any **Zoho Desk ticket** (`https://desk.zoho.*/agent/.../tickets/details/...`) or **Zoho Projects task** (`https://projects.zoho.*/portal/.../task-detail/...`).
2. Click the **Zoho Exporter** toolbar icon or press **`Alt+Shift+E`**.
3. Pick your formats (`.md`, `.docx`, or both), toggle **Include displayed images**, choose a destination folder, and click **Export**.

> **Tip:** Microsoft Edge restricts picking the raw `Downloads` root folder directly via the File System Access API—pick a subfolder (e.g. `Downloads/tickets`, `Downloads/tasks`, or a project folder in OneDrive/Desktop).

### Updating after `git pull`

1. Run `git pull` inside your cloned `zoho-exporter` folder.
2. Go to `edge://extensions/`, find **Zoho Exporter (Desk & Projects)**, and click **Reload**.
3. Refresh any open Zoho Desk or Zoho Projects tab.

## Architecture

```text
zoho-exporter/
├── manifest.json
├── background.js               # URL guard, dynamic injection fallback, CORS-free image proxy
├── icons/
├── docs/                       # README modal screenshots
└── src/
    ├── core/
    │   ├── http.js             # retry fetch, worker pool, cookies, time/byte formatters
    │   ├── html-to-md.js       # shared HTML -> Markdown engine with pluggable adapter hooks
    │   ├── images.js           # magic-byte + bitmap validation, dedup, image-XX naming
    │   └── zip.js              # zero-dependency ZIP reader/writer
    ├── adapters/
    │   ├── registry.js         # resolves active product adapter for the current page
    │   ├── desk.js             # Zoho Desk API, email noise cleaner, Desk theme profile
    │   └── projects.js         # Zoho Projects v3 API, mention/attachment links, Projects theme profile
    ├── writers/
    │   ├── markdown.js         # canonical ExportDocument -> .md + backwards-compatible cache parser
    │   └── docx.js             # canonical ExportDocument -> .docx + customXml cache reader
    ├── storage/
    │   └── fs-storage.js       # File System Access API, IndexedDB folder memory, passive auto-scan
    ├── ui/
    │   ├── modal.css           # semantic --ze-* token layer (Desk & Projects × Light & Dark)
    │   └── modal.js            # dynamic product-agnostic modal + live file tree
    └── content.js              # thin orchestrator
```
