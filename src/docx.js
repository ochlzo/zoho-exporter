// Pure-JS OOXML (.docx) generator and incremental cache reader.
(function initZdeDocx(global) {
  const ZDE = (global.ZDE = global.ZDE || {});

  const CACHE_ENTRY_PATH = "customXml/zoho-ticket-cache.json";
  const EMU_PER_PX = 9525;
  const MAX_IMG_WIDTH_PX = 600; // ~6.25 inches inside standard 1-inch margins
  const MAX_IMG_HEIGHT_PX = 760;

  const textDecoder = new TextDecoder("utf-8");

  function stripIllegalXmlChars(str) {
    // Strip control chars illegal in XML 1.0
    return String(str ?? "").replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g, "");
  }

  function escapeXml(str) {
    return stripIllegalXmlChars(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&apos;");
  }

  function unescapeMdText(str) {
    return String(str ?? "").replace(/&gt;/g, ">").replace(/&lt;/g, "<").replace(/&amp;/g, "&");
  }

  function getImageExt(filename, mimeType) {
    const extFromName = (filename || "").split(".").pop()?.toLowerCase();
    if (["png", "jpg", "jpeg", "gif", "bmp"].includes(extFromName)) {
      return extFromName === "jpeg" ? "jpg" : extFromName;
    }
    if (/jpeg|jpg/i.test(mimeType || "")) return "jpg";
    if (/gif/i.test(mimeType || "")) return "gif";
    if (/bmp/i.test(mimeType || "")) return "bmp";
    return "png";
  }

  function buildStylesXml() {
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:docDefaults>
    <w:rPrDefault>
      <w:rPr>
        <w:rFonts w:ascii="Segoe UI" w:hAnsi="Segoe UI" w:cs="Segoe UI"/>
        <w:color w:val="1F2937"/>
        <w:sz w:val="20"/>
        <w:szCs w:val="20"/>
      </w:rPr>
    </w:rPrDefault>
    <w:pPrDefault>
      <w:pPr>
        <w:spacing w:after="100" w:line="276" w:lineRule="auto"/>
      </w:pPr>
    </w:pPrDefault>
  </w:docDefaults>
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading1">
    <w:name w:val="heading 1"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr><w:spacing w:before="120" w:after="120"/></w:pPr>
    <w:rPr><w:b/><w:color w:val="0A73EB"/><w:sz w:val="34"/><w:szCs w:val="34"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading2">
    <w:name w:val="heading 2"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr>
      <w:spacing w:before="240" w:after="120"/>
      <w:pBdr><w:bottom w:val="single" w:sz="8" w:space="4" w:color="D1D5DB"/></w:pBdr>
    </w:pPr>
    <w:rPr><w:b/><w:color w:val="111827"/><w:sz w:val="28"/><w:szCs w:val="28"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading3">
    <w:name w:val="heading 3"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr>
      <w:keepNext/>
      <w:spacing w:before="220" w:after="80"/>
      <w:shd w:val="clear" w:color="auto" w:fill="F3F6FA"/>
      <w:pBdr>
        <w:left w:val="single" w:sz="18" w:space="8" w:color="0A73EB"/>
      </w:pBdr>
    </w:pPr>
    <w:rPr><w:b/><w:color w:val="111827"/><w:sz w:val="23"/><w:szCs w:val="23"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="MetaLine">
    <w:name w:val="MetaLine"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr><w:spacing w:before="0" w:after="40" w:line="240" w:lineRule="auto"/></w:pPr>
    <w:rPr><w:color w:val="4B5563"/><w:sz w:val="18"/><w:szCs w:val="18"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="CodeBlock">
    <w:name w:val="CodeBlock"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr>
      <w:spacing w:before="60" w:after="60" w:line="240" w:lineRule="auto"/>
      <w:shd w:val="clear" w:color="auto" w:fill="F3F4F6"/>
      <w:ind w:left="200" w:right="200"/>
    </w:pPr>
    <w:rPr>
      <w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/>
      <w:color w:val="111827"/>
      <w:sz w:val="18"/>
      <w:szCs w:val="18"/>
    </w:rPr>
  </w:style>
  <w:style w:type="character" w:styleId="Hyperlink">
    <w:name w:val="Hyperlink"/>
    <w:rPr><w:color w:val="0A73EB"/><w:u w:val="single"/></w:rPr>
  </w:style>
</w:styles>`;
  }

  function makeRun(text, opts = {}) {
    const clean = stripIllegalXmlChars(text);
    if (!clean) return "";
    const props = [];
    if (opts.bold) props.push("<w:b/>");
    if (opts.italic) props.push("<w:i/>");
    if (opts.code) props.push('<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/><w:shd w:val="clear" w:color="auto" w:fill="F3F4F6"/>');
    if (opts.color) props.push(`<w:color w:val="${opts.color}"/>`);
    if (opts.size) props.push(`<w:sz w:val="${opts.size}"/><w:szCs w:val="${opts.size}"/>`);
    if (opts.underline) props.push('<w:u w:val="single"/>');
    const rPr = props.length ? `<w:rPr>${props.join("")}</w:rPr>` : "";

    const parts = clean.split("\n");
    const content = parts.map((part, idx) => {
      const t = part ? `<w:t xml:space="preserve">${escapeXml(part)}</w:t>` : "";
      return idx === 0 ? t : `<w:br/>${t}`;
    }).join("");
    return `<w:r>${rPr}${content}</w:r>`;
  }

  function makeDrawingRun(rId, docPrId, name, widthPx, heightPx) {
    let w = Number(widthPx) || 480;
    let h = Number(heightPx) || 320;
    if (w > MAX_IMG_WIDTH_PX) {
      const ratio = MAX_IMG_WIDTH_PX / w;
      w = MAX_IMG_WIDTH_PX;
      h = Math.max(16, Math.round(h * ratio));
    }
    if (h > MAX_IMG_HEIGHT_PX) {
      const ratio = MAX_IMG_HEIGHT_PX / h;
      h = MAX_IMG_HEIGHT_PX;
      w = Math.max(16, Math.round(w * ratio));
    }
    const cx = Math.round(w * EMU_PER_PX);
    const cy = Math.round(h * EMU_PER_PX);
    const safeName = escapeXml(name || `image-${docPrId}`);

    return `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><wp:extent cx="${cx}" cy="${cy}"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:docPr id="${docPrId}" name="${safeName}"/><wp:cNvGraphicFramePr><a:graphicFrameLocks xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" noChangeAspect="1"/></wp:cNvGraphicFramePr><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="${docPrId}" name="${safeName}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${rId}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
  }

  /**
   * Build a valid .docx Uint8Array from docModel + imagesByFilename Map.
   * Embeds customXml/zoho-ticket-cache.json for sub-second incremental updates.
   */
  async function buildDocx(doc, options = {}) {
    const includeImages = Boolean(options.includeImages);
    const imagesByFilename = options.imagesByFilename || new Map();
    const records = doc.records || [];

    const rels = [
      { id: "rId1", type: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles", target: "styles.xml" }
    ];
    let nextRelId = 2;
    let nextDocPrId = 1;
    const mediaEntries = new Map(); // mediaFilename -> { rId, bytes, ext, width, height }
    const usedExts = new Set(["png"]);

    function addHyperlinkRel(url) {
      const id = `rId${nextRelId++}`;
      rels.push({
        id,
        type: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink",
        target: url,
        targetMode: "External"
      });
      return id;
    }

    function ensureImageRel(filename) {
      if (!includeImages) return null;
      const img = imagesByFilename.get(filename);
      if (!img || !img.bytes || !img.bytes.length) return null;
      if (mediaEntries.has(filename)) return mediaEntries.get(filename);

      const ext = getImageExt(filename, img.mimeType);
      usedExts.add(ext);
      const safeMediaName = filename.replace(/[^a-zA-Z0-9._-]/g, "_");
      const mediaFile = safeMediaName.toLowerCase().endsWith(`.${ext}`) ? safeMediaName : `${safeMediaName}.${ext}`;
      const rId = `rId${nextRelId++}`;
      rels.push({
        id: rId,
        type: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image",
        target: `media/${mediaFile}`
      });
      const entry = {
        rId,
        mediaPath: `word/media/${mediaFile}`,
        bytes: img.bytes,
        ext,
        width: img.width || 480,
        height: img.height || 320
      };
      mediaEntries.set(filename, entry);
      return entry;
    }

    function renderInlineRuns(text, baseOpts = {}) {
      // Tokenize: ![alt](path), [label](<url>), [label](url), **bold**, `code`
      const tokenRe = /!\[([^\]]*)\]\(([^)]+)\)|\[([^\]]+)\]\((?:<([^>]+)>|([^)\s]+))\)|\*\*([^*]+)\*\*|`([^`]+)`/g;
      let out = "";
      let lastIndex = 0;
      let match;

      while ((match = tokenRe.exec(text)) !== null) {
        if (match.index > lastIndex) {
          out += makeRun(unescapeMdText(text.slice(lastIndex, match.index)), baseOpts);
        }

        if (match[0].startsWith("![")) {
          const alt = unescapeMdText(match[1]);
          const target = match[2].trim();
          const filenameMatch = target.match(/(?:^|\/)images\/([^/?#]+)$/) || target.match(/^([^/?#]+)$/);
          const filename = filenameMatch ? decodeURIComponent(filenameMatch[1]) : null;
          const media = filename ? ensureImageRel(filename) : null;
          if (media) {
            out += makeDrawingRun(media.rId, nextDocPrId++, alt || filename, media.width, media.height);
          } else {
            out += makeRun(alt ? `[Image: ${alt}]` : "[Inline image]", { ...baseOpts, italic: true, color: "6B7280" });
          }
        } else if (match[3] !== undefined) {
          const label = unescapeMdText(match[3]);
          const href = (match[4] || match[5] || "").trim();
          if (/^(https?:|mailto:|tel:)/i.test(href)) {
            const rId = addHyperlinkRel(href);
            out += `<w:hyperlink r:id="${rId}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">${makeRun(label, { ...baseOpts, color: "0A73EB", underline: true })}</w:hyperlink>`;
          } else {
            out += makeRun(label, baseOpts);
          }
        } else if (match[6] !== undefined) {
          out += makeRun(unescapeMdText(match[6]), { ...baseOpts, bold: true });
        } else if (match[7] !== undefined) {
          out += makeRun(unescapeMdText(match[7]), { ...baseOpts, code: true });
        }

        lastIndex = tokenRe.lastIndex;
      }

      if (lastIndex < text.length) {
        out += makeRun(unescapeMdText(text.slice(lastIndex)), baseOpts);
      }
      return out;
    }

    function p(innerXml, styleId = "", extraPpr = "") {
      const pStyle = styleId ? `<w:pStyle w:val="${styleId}"/>` : "";
      const pPr = (pStyle || extraPpr) ? `<w:pPr>${pStyle}${extraPpr}</w:pPr>` : "";
      return `<w:p>${pPr}${innerXml}</w:p>`;
    }

    function renderTable(tableLines) {
      const parseRow = (line) => line.replace(/^\|/, "").replace(/\|$/, "").split(/(?<!\\)\|/).map((cell) => cell.replace(/\\\|/g, "|").trim());
      const rows = tableLines
        .filter((line, idx) => !(idx === 1 && /^\|?[\s:-]+(?:\|[\s:-]+)+\|?$/.test(line.trim())))
        .map(parseRow);
      if (!rows.length) return "";
      const colCount = Math.max(...rows.map((r) => r.length));
      const cellWidth = Math.max(1200, Math.floor(9360 / colCount));

      const trXml = rows.map((row, rowIdx) => {
        const isHeader = rowIdx === 0;
        const cellsXml = Array.from({ length: colCount }, (_, colIdx) => {
          const rawCell = (row[colIdx] || "").replace(/<br\s*\/?>/gi, "\n");
          const shd = isHeader ? '<w:shd w:val="clear" w:color="auto" w:fill="EEF2F6"/>' : "";
          const runs = renderInlineRuns(rawCell, isHeader ? { bold: true, size: 18 } : { size: 18 });
          return `<w:tc><w:tcPr><w:tcW w:w="${cellWidth}" w:type="dxa"/>${shd}<w:tcMar><w:top w:w="60" w:type="dxa"/><w:left w:w="100" w:type="dxa"/><w:bottom w:w="60" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tcMar></w:tcPr>${p(runs || makeRun(" "), "", '<w:spacing w:before="0" w:after="0"/>')}</w:tc>`;
        }).join("");
        return `<w:tr>${cellsXml}</w:tr>`;
      }).join("");

      return `<w:tbl><w:tblPr><w:tblW w:w="9360" w:type="dxa"/><w:tblBorders><w:top w:val="single" w:sz="4" w:space="0" w:color="D1D5DB"/><w:left w:val="single" w:sz="4" w:space="0" w:color="D1D5DB"/><w:bottom w:val="single" w:sz="4" w:space="0" w:color="D1D5DB"/><w:right w:val="single" w:sz="4" w:space="0" w:color="D1D5DB"/><w:insideH w:val="single" w:sz="4" w:space="0" w:color="E5E7EB"/><w:insideV w:val="single" w:sz="4" w:space="0" w:color="E5E7EB"/></w:tblBorders></w:tblPr>${trXml}</w:tbl>`;
    }

    function renderMarkdownBody(md) {
      if (!md) {
        return p(makeRun("[The message body is empty or contains only quoted history.]", { italic: true, color: "6B7280" }));
      }
      const lines = md.replace(/\r\n?/g, "\n").split("\n");
      const out = [];
      let i = 0;

      while (i < lines.length) {
        const line = lines[i];

        // Blank line
        if (!line.trim()) {
          i++;
          continue;
        }

        // Fenced code block
        if (/^```/.test(line.trim())) {
          i++;
          const codeLines = [];
          while (i < lines.length && !/^```/.test(lines[i].trim())) {
            codeLines.push(lines[i]);
            i++;
          }
          if (i < lines.length) i++;
          out.push(p(makeRun(codeLines.join("\n") || " "), "CodeBlock"));
          continue;
        }

        // Horizontal rule
        if (/^---+$/.test(line.trim())) {
          out.push(p("", "", '<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="E5E7EB"/></w:pBdr><w:spacing w:before="80" w:after="80"/>'));
          i++;
          continue;
        }

        // Heading inside message body
        const hm = line.match(/^(#{1,6})\s+(.+)$/);
        if (hm) {
          const level = hm[1].length;
          const size = Math.max(20, 28 - level * 2);
          out.push(p(renderInlineRuns(hm[2].trim(), { bold: true, size }), "", '<w:spacing w:before="120" w:after="60"/>'));
          i++;
          continue;
        }

        // Table
        if (/^\|.+\|$/.test(line.trim()) && i + 1 < lines.length && /^\|[\s:|-]+\|$/.test(lines[i + 1].trim())) {
          const tableLines = [];
          while (i < lines.length && /^\|.+\|$/.test(lines[i].trim())) {
            tableLines.push(lines[i].trim());
            i++;
          }
          out.push(renderTable(tableLines));
          out.push(p("", "", '<w:spacing w:before="0" w:after="60"/>'));
          continue;
        }

        // Unordered / ordered list item
        const ulMatch = line.match(/^(\s*)-\s+(.*)$/);
        const olMatch = line.match(/^(\s*)(\d+)\.\s+(.*)$/);
        if (ulMatch || olMatch) {
          const indentLevel = Math.min(4, Math.floor((ulMatch ? ulMatch[1].length : olMatch[1].length) / 2));
          const bullet = ulMatch ? "•  " : `${olMatch[2]}. `;
          const itemLines = [ulMatch ? ulMatch[2] : olMatch[3]];
          i++;
          while (i < lines.length && /^\s{2,}\S/.test(lines[i]) && !/^\s*(?:-|\d+\.)\s+/.test(lines[i])) {
            itemLines.push(lines[i].trim());
            i++;
          }
          const leftTwips = 360 + indentLevel * 300;
          out.push(p(makeRun(bullet, { bold: Boolean(olMatch) }) + renderInlineRuns(itemLines.join("\n")), "", `<w:ind w:left="${leftTwips}" w:hanging="220"/><w:spacing w:before="20" w:after="40"/>`));
          continue;
        }

        // Regular paragraph (group consecutive non-empty non-block lines)
        const paraLines = [];
        while (
          i < lines.length &&
          lines[i].trim() &&
          !/^```/.test(lines[i].trim()) &&
          !/^---+$/.test(lines[i].trim()) &&
          !/^#{1,6}\s+/.test(lines[i]) &&
          !/^\s*(?:-|\d+\.)\s+/.test(lines[i]) &&
          !(/^\|.+\|$/.test(lines[i].trim()) && i + 1 < lines.length && /^\|[\s:|-]+\|$/.test(lines[i + 1].trim()))
        ) {
          paraLines.push(lines[i]);
          i++;
        }
        out.push(p(renderInlineRuns(paraLines.join("\n"))));
      }

      return out.join("");
    }

    const bodyParts = [];

    // Title
    bodyParts.push(p(makeRun(`#${doc.ticketNumber} — ${doc.title}`), "Heading1"));

    // Ticket link
    if (doc.ticketUrl) {
      const linkRelId = addHyperlinkRel(doc.ticketUrl);
      bodyParts.push(p(`<w:hyperlink r:id="${linkRelId}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">${makeRun("Open ticket in Zoho Desk", { color: "0A73EB", underline: true })}</w:hyperlink>`, "MetaLine"));
    }

    // Ticket summary & metadata
    const summaryLines = [
      ["Exported", doc.exportedAt || new Date().toISOString()],
      ["Conversations", String(records.length)],
      ["Order", "Newest first; oldest last"],
      ["Timestamps", `${doc.timeZone} (matching Zoho Desk display)`],
      ["Inline images", includeImages ? "Included" : "Not included"],
      ["Contact", doc.meta?.contact],
      ["Owner", doc.meta?.owner],
      ["Status", doc.meta?.status],
      ["Department", doc.meta?.department],
      ["Due date", doc.meta?.dueDate],
      ["Created", doc.meta?.created]
    ];
    for (const [label, value] of summaryLines) {
      if (!value) continue;
      bodyParts.push(p(makeRun(`${label}: `, { bold: true, color: "374151" }) + makeRun(String(value), { color: "4B5563" }), "MetaLine"));
    }

    // Conversations heading
    bodyParts.push(p(makeRun("Conversations"), "Heading2"));

    for (let idx = 0; idx < records.length; idx++) {
      const rec = records[idx];
      bodyParts.push(p(makeRun(`${idx + 1}. ${rec.author} — ${rec.timestamp}`), "Heading3"));

      const metaPairs = [
        ["Type", rec.typeLabel],
        ["Conversation ID", rec.id],
        ["Edited", rec.edited ? "Yes (current comment version exported)" : ""],
        ["From", rec.from],
        ["To", rec.to],
        ["Cc", rec.cc],
        ["Bcc", rec.bcc]
      ];
      for (const [label, value] of metaPairs) {
        if (!value) continue;
        bodyParts.push(p(makeRun(`${label}: `, { bold: true, color: "374151" }) + makeRun(String(value), { color: "4B5563" }), "MetaLine"));
      }

      bodyParts.push(renderMarkdownBody(rec.body));

      if (rec.attachments && rec.attachments.length) {
        bodyParts.push(p(makeRun("Attachments", { bold: true, color: "374151", size: 19 }), "", '<w:spacing w:before="80" w:after="40"/>'));
        for (const att of rec.attachments) {
          const text = `${att.name}${att.size ? ` (${att.size})` : ""}`;
          bodyParts.push(p(makeRun("•  ") + makeRun(text, { color: "4B5563", size: 18 }), "", '<w:ind w:left="360" w:hanging="200"/><w:spacing w:before="0" w:after="30"/>'));
        }
      }

      bodyParts.push(p("", "", '<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="E5E7EB"/></w:pBdr><w:spacing w:before="60" w:after="120"/>'));
    }

    const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <w:body>
    ${bodyParts.join("\n")}
    <w:sectPr>
      <w:pgSz w:w="12240" w:h="15840"/>
      <w:pgMar w:top="1080" w:right="1080" w:bottom="1080" w:left="1080" w:header="720" w:footer="720" w:gutter="0"/>
    </w:sectPr>
  </w:body>
</w:document>`;

    const docRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${rels.map((r) => `<Relationship Id="${r.id}" Type="${r.type}" Target="${escapeXml(r.target)}"${r.targetMode ? ` TargetMode="${r.targetMode}"` : ""}/>`).join("\n  ")}
</Relationships>`;

    const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

    const mimeByExt = {
      png: "image/png",
      jpg: "image/jpeg",
      jpeg: "image/jpeg",
      gif: "image/gif",
      bmp: "image/bmp"
    };
    const extDefaults = [...usedExts].map((ext) => `<Default Extension="${ext}" ContentType="${mimeByExt[ext] || "image/png"}"/>`).join("\n  ");

    const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="json" ContentType="application/json"/>
  ${extDefaults}
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>`;

    // Embed compact incremental cache JSON (without duplicating raw image bytes—those are already in word/media/*)
    const imageMetaIndex = {};
    for (const [filename, media] of mediaEntries.entries()) {
      imageMetaIndex[filename] = {
        mediaPath: media.mediaPath,
        ext: media.ext,
        mimeType: mimeByExt[media.ext] || "image/png",
        width: media.width,
        height: media.height
      };
    }
    const cachePayload = {
      version: 2,
      ticketNumber: String(doc.ticketNumber),
      includeImages,
      exportedAt: doc.exportedAt || new Date().toISOString(),
      imageMetaIndex,
      records: records.map((r) => ({
        id: r.id,
        author: r.author,
        timestamp: r.timestamp,
        sortTime: r.sortTime,
        isComment: r.isComment,
        typeLabel: r.typeLabel,
        edited: r.edited,
        from: r.from,
        to: r.to,
        cc: r.cc,
        bcc: r.bcc,
        body: r.body,
        attachments: r.attachments || [],
        images: (r.images || []).map((im) => ({ filename: im.filename, alt: im.alt || "" }))
      }))
    };

    const zipEntries = [
      { name: "[Content_Types].xml", data: contentTypesXml },
      { name: "_rels/.rels", data: rootRelsXml },
      { name: "word/document.xml", data: documentXml },
      { name: "word/styles.xml", data: buildStylesXml() },
      { name: "word/_rels/document.xml.rels", data: docRelsXml },
      { name: CACHE_ENTRY_PATH, data: JSON.stringify(cachePayload) }
    ];

    for (const media of mediaEntries.values()) {
      zipEntries.push({ name: media.mediaPath, data: media.bytes, store: true });
    }

    return ZDE.zip.createZip(zipEntries);
  }

  /**
   * Read incremental export cache + embedded media bytes from an existing .docx generated by this extension.
   */
  async function readDocxCache(arrayBuffer) {
    const empty = { meta: null, recordsById: new Map(), imagesByFilename: new Map() };
    if (!arrayBuffer || arrayBuffer.byteLength < 22) return empty;

    let files;
    try {
      files = await ZDE.zip.readZip(arrayBuffer);
    } catch {
      return empty;
    }

    const cacheBytes = files.get(CACHE_ENTRY_PATH);
    if (!cacheBytes) return empty;

    let payload;
    try {
      payload = JSON.parse(textDecoder.decode(cacheBytes));
    } catch {
      return empty;
    }

    const recordsById = new Map();
    for (const rec of payload.records || []) {
      if (!rec?.id) continue;
      recordsById.set(String(rec.id), {
        ...rec,
        hasUnresolvedImagePlaceholder: /\[(?:Inline image\]|Image:\s*[^\]]*\])/.test(rec.body || ""),
        fromCache: true
      });
    }

    const imagesByFilename = new Map();
    const metaIndex = payload.imageMetaIndex || {};
    for (const [filename, info] of Object.entries(metaIndex)) {
      const bytes = files.get(info.mediaPath);
      if (bytes && bytes.length) {
        imagesByFilename.set(filename, {
          filename,
          bytes,
          ext: info.ext || "png",
          mimeType: info.mimeType || "image/png",
          width: info.width || 480,
          height: info.height || 320
        });
      }
    }

    return {
      meta: {
        version: payload.version || 1,
        ticketNumber: payload.ticketNumber || null,
        includeImages: Boolean(payload.includeImages),
        exportedAt: payload.exportedAt || null
      },
      recordsById,
      imagesByFilename
    };
  }

  ZDE.docx = {
    buildDocx,
    readDocxCache
  };
})(typeof globalThis !== "undefined" ? globalThis : self);
