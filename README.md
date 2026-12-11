# Zoho Exporter (Desk & Projects)

Fast, API-driven Microsoft Edge (Manifest V3) extension for exporting **Zoho Desk tickets** and **Zoho Projects tasks** to clean **Markdown (`.md`)** and **Word (`.docx`)** files—with inline image support, dynamic product/theme styling, and automatic incremental updates.

## Features

- **Zoho Desk Tickets:**
  - Uses Zoho Desk's same-origin REST v1 API (`CONCURRENCY = 50`) for rapid exports even on 100+ conversation tickets.
  - Strips quoted email history, email signatures, Outlook/Exclaimer contact cards, confidentiality disclaimers, social icons, marketing banners, and repeated signature logos—keeping only useful text and inline MIME screenshots.
- **Zoho Projects Tasks:**
  - Uses Zoho Projects' same-origin REST v3 API to export task metadata, description, comments (sorted chronologically), inline images, normalized `@mentions`, and clickable WorkDrive/file attachment links.
  - Names exports using the task prefix: `<prefix>-<Task Name>` (e.g. `IS3-T7-Modify New Opportunity Name`).
- **Multi-format export:** Export to Markdown (`.md`), Word (`.docx`), or both at once.
- **Inline images:** Saves `.md` inside `<id>-<Title>/` with an `images/` subfolder linked via `./images/image-XX.ext`, and embeds images directly inside `.docx`. Validates real image magic bytes and deduplicates identical images.
- **Automatic incremental updates:** Choose any local or OneDrive folder (remembered separately per Zoho origin). If an export for the same ticket or task already exists in that folder, it automatically reuses unchanged threads/comments and images and prunes stale image files.
- **Native dynamic UI:** Automatically adapts to Zoho Desk (`--zdt_*` tokens, `zd_v2-button-*`) and Zoho Projects (`zsNightMode`, `zps-*-button`) in both light and dark modes, with a live output file-tree preview.
- **Zero build step:** Pure JavaScript with no dependencies—clone and load unpacked directly in Edge.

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
