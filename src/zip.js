// Lightweight zero-dependency ZIP reader & writer (STORE + native CompressionStream DEFLATE).
(function initZdeZip(global) {
  const ZDE = (global.ZDE = global.ZDE || {});

  const textEncoder = new TextEncoder();
  const textDecoder = new TextDecoder("utf-8");

  // Precomputed CRC-32 table (IEEE 802.3)
  const crcTable = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    crcTable[i] = c >>> 0;
  }

  function crc32(bytes) {
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
      crc = crcTable[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  async function deflateRaw(bytes) {
    if (typeof CompressionStream === "undefined") return null;
    try {
      const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream("deflate-raw"));
      const buf = await new Response(stream).arrayBuffer();
      return new Uint8Array(buf);
    } catch {
      return null;
    }
  }

  async function inflateRaw(bytes) {
    if (typeof DecompressionStream === "undefined") {
      throw new Error("DecompressionStream is unavailable in this browser.");
    }
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    const buf = await new Response(stream).arrayBuffer();
    return new Uint8Array(buf);
  }

  function toDosDateTime(date = new Date()) {
    const year = Math.max(1980, date.getFullYear()) - 1980;
    const dosDate = (year << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
    const dosTime = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
    return { dosDate, dosTime };
  }

  /**
   * Build a ZIP archive from entries: [{ name: string, data: string | Uint8Array, store?: boolean }]
   */
  async function createZip(entries) {
    const { dosDate, dosTime } = toDosDateTime(new Date());
    const localParts = [];
    const centralParts = [];
    let offset = 0;

    for (const entry of entries) {
      const nameBytes = textEncoder.encode(entry.name.replace(/\\/g, "/"));
      const rawBytes = typeof entry.data === "string"
        ? textEncoder.encode(entry.data)
        : (entry.data instanceof Uint8Array ? entry.data : new Uint8Array(entry.data));
      const crc = crc32(rawBytes);

      let method = 0; // STORE
      let payload = rawBytes;
      if (!entry.store && rawBytes.length > 64) {
        const compressed = await deflateRaw(rawBytes);
        if (compressed && compressed.length < rawBytes.length) {
          method = 8; // DEFLATE
          payload = compressed;
        }
      }

      // Local file header (30 bytes + name)
      const localHeader = new Uint8Array(30 + nameBytes.length);
      const lv = new DataView(localHeader.buffer);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true); // version needed
      lv.setUint16(6, 0x0800, true); // UTF-8 flag
      lv.setUint16(8, method, true);
      lv.setUint16(10, dosTime, true);
      lv.setUint16(12, dosDate, true);
      lv.setUint32(14, crc, true);
      lv.setUint32(18, payload.length, true);
      lv.setUint32(22, rawBytes.length, true);
      lv.setUint16(26, nameBytes.length, true);
      lv.setUint16(28, 0, true);
      localHeader.set(nameBytes, 30);

      localParts.push(localHeader, payload);

      // Central directory header (46 bytes + name)
      const centralHeader = new Uint8Array(46 + nameBytes.length);
      const cv = new DataView(centralHeader.buffer);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true); // version made by
      cv.setUint16(6, 20, true); // version needed
      cv.setUint16(8, 0x0800, true); // UTF-8 flag
      cv.setUint16(10, method, true);
      cv.setUint16(12, dosTime, true);
      cv.setUint16(14, dosDate, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, payload.length, true);
      cv.setUint32(24, rawBytes.length, true);
      cv.setUint16(28, nameBytes.length, true);
      cv.setUint16(30, 0, true);
      cv.setUint16(32, 0, true);
      cv.setUint16(34, 0, true);
      cv.setUint16(36, 0, true);
      cv.setUint32(38, 0, true);
      cv.setUint32(42, offset, true);
      centralHeader.set(nameBytes, 46);
      centralParts.push(centralHeader);

      offset += localHeader.length + payload.length;
    }

    const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(4, 0, true);
    ev.setUint16(6, 0, true);
    ev.setUint16(8, entries.length, true);
    ev.setUint16(10, entries.length, true);
    ev.setUint32(12, centralSize, true);
    ev.setUint32(16, offset, true);
    ev.setUint16(20, 0, true);

    const totalSize = offset + centralSize + eocd.length;
    const output = new Uint8Array(totalSize);
    let cursor = 0;
    for (const part of [...localParts, ...centralParts, eocd]) {
      output.set(part, cursor);
      cursor += part.length;
    }
    return output;
  }

  /**
   * Read a ZIP archive into Map<filename, Uint8Array>.
   */
  async function readZip(buffer) {
    const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

    // Locate End of Central Directory (search backwards from end, up to 64KB + 22)
    const minPos = Math.max(0, bytes.length - 65557);
    let eocdPos = -1;
    for (let i = bytes.length - 22; i >= minPos; i--) {
      if (view.getUint32(i, true) === 0x06054b50) {
        eocdPos = i;
        break;
      }
    }
    if (eocdPos < 0) throw new Error("Invalid ZIP archive (missing EOCD).");

    const entryCount = view.getUint16(eocdPos + 10, true);
    const cdOffset = view.getUint32(eocdPos + 16, true);
    const files = new Map();

    let ptr = cdOffset;
    for (let i = 0; i < entryCount; i++) {
      if (view.getUint32(ptr, true) !== 0x02014b50) {
        throw new Error("Invalid ZIP central directory header.");
      }
      const method = view.getUint16(ptr + 10, true);
      const compSize = view.getUint32(ptr + 20, true);
      const nameLen = view.getUint16(ptr + 28, true);
      const extraLen = view.getUint16(ptr + 30, true);
      const commentLen = view.getUint16(ptr + 32, true);
      const localOffset = view.getUint32(ptr + 42, true);

      const name = textDecoder.decode(bytes.subarray(ptr + 46, ptr + 46 + nameLen));
      ptr += 46 + nameLen + extraLen + commentLen;

      if (name.endsWith("/")) continue;

      if (view.getUint32(localOffset, true) !== 0x04034b50) {
        throw new Error(`Invalid local header for ${name}`);
      }
      const localNameLen = view.getUint16(localOffset + 26, true);
      const localExtraLen = view.getUint16(localOffset + 28, true);
      const dataStart = localOffset + 30 + localNameLen + localExtraLen;
      const compData = bytes.subarray(dataStart, dataStart + compSize);

      if (method === 0) {
        files.set(name, new Uint8Array(compData));
      } else if (method === 8) {
        files.set(name, await inflateRaw(compData));
      } else {
        throw new Error(`Unsupported ZIP compression method ${method} for ${name}`);
      }
    }

    return files;
  }

  ZDE.zip = { createZip, readZip, crc32 };
})(typeof globalThis !== "undefined" ? globalThis : self);
