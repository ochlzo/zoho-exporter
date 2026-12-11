# Zoho Desk Ticket Exporter

A Manifest V3 Microsoft Edge extension that exports Zoho Desk tickets directly via Zoho Desk's same-origin REST API into clean **Markdown (`.md`)** and/or **Word (`.docx`)** files—with zero DOM scraping, smart image/signature filtering, and fast incremental updates.

## Features

- **Native Zoho Desk modal UI** styled with Zoho Desk's own CSS classes and light/dark theme tokens.
- **Multi-format export:** Export `.md`, `.docx`, or both in one pass, named `<ticketNumber>-<Title>`.
- **Clean, useful content only:**
  - Excludes quoted email history, email signatures, contact cards, and legal confidentiality disclaimers.
  - When **Include displayed images** is enabled, saves only inline MIME screenshots/images uploaded in the conversation—filtering out social icons, clickable marketing banners, repeated company footer logos, and corrupt error payloads.
  - Saves Markdown with images inside a dedicated `<ticketNumber>-<Title>/` folder with an `images/` subfolder linked via `./images/...`, and embeds images directly inside `.docx`.
- **Visual save preview & fast incremental updates:**
  - Pick any local or OneDrive save folder (remembered automatically).
  - Displays a live file tree preview (`NEW`, `UPDATE`, `SYNC`) of what will be written.
  - Automatically detects existing exports for the ticket in your save folder and reuses already-exported threads so updates finish in ~1–2 seconds.
  - Also includes an optional **Update existing export** mode for targeting renamed `.md`/`.docx` files or folders.

## Quick Start (Clone & Run in Microsoft Edge)

No build step or `npm install` is required—this extension runs as plain JavaScript.

### 1. Clone the repository

```bash
git clone https://github.com/ochlzo/zoho-desk-exporter.git
cd zoho-desk-exporter
```

### 2. Load the extension in Microsoft Edge

1. Open Microsoft Edge and navigate to `edge://extensions/`.
2. Turn on **Developer mode** (toggle in the left sidebar or top-right corner).
3. Click **Load unpacked**.
4. Select the cloned `zoho-desk-exporter` folder (the folder containing `manifest.json`).
5. Click the **Extensions** puzzle icon in Edge's toolbar and pin **Zoho Desk Ticket Exporter** for one-click access.

### 3. Export a ticket

1. Open any Zoho Desk ticket (`https://desk.zoho.com/agent/.../tickets/details/...`).
2. Click the **Zoho Desk Ticket Exporter** toolbar icon (or press `Alt+Shift+E`).
3. Choose your export formats (`.md` and/or `.docx`), toggle **Include displayed images** if needed, select your save folder, and click **Export**.

> **Note:** Edge blocks selecting the raw `Downloads` root folder directly via the folder picker. Choose any subfolder (such as `Downloads/tickets` or a OneDrive/project folder).

## Updating After `git pull`

1. Pull the latest changes:
   ```bash
   git pull
   ```
2. Open `edge://extensions/` and click the **Reload** icon on **Zoho Desk Ticket Exporter**.
3. Refresh any already-open Zoho Desk ticket tabs.

## Project Structure

```text
zoho-desk-exporter/
├── manifest.json       # MV3 manifest, permissions, and shortcut config
├── background.js       # Toolbar click handler and image fetch worker
├── icons/              # Extension toolbar icons (16/48/128px)
└── src/
    ├── content.js      # Export orchestrator and file write flow
    ├── zoho-api.js     # Zoho Desk API client, image filter, and signature cleaner
    ├── markdown.js     # Markdown serializer and incremental parser
    ├── docx.js         # Pure-JS OOXML .docx builder and incremental cache reader
    ├── zip.js          # Zero-dependency ZIP reader/writer (CompressionStream)
    ├── fs-storage.js   # File System Access API + IndexedDB folder persistence
    ├── modal.js        # Zoho-styled export modal and file tree preview
    └── modal.css       # Scoped modal styles using Zoho Desk theme tokens
```
