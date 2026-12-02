import {
  MAX_TEST_CASES_ZIP_BYTES,
  MAX_ZIP_TEST_CASES,
  type ParsedTestCasesZipResult,
  type ParsedZipTestCaseItem,
} from '../types/lab';
import { ApiError } from '../types/problem-details';

const MAX_ZIP_ENTRIES = 200;
const MAX_ENTRY_UNCOMPRESSED_BYTES = 128 * 1024;
const MAX_TOTAL_UNCOMPRESSED_BYTES = 384 * 1024;
const MAX_COMPRESSION_RATIO = 100;
const RATIO_MIN_BYTES = 4 * 1024;

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;
const SIG_ZIP64_LOCATOR = 0x07064b50;

const METHOD_STORED = 0;
const METHOD_DEFLATE = 8;

const SAMPLE_SEGMENT_RE = /(?:^|[^a-z0-9])(samples?|examples?)(?:[^a-z0-9]|\d|$)/i;
const WINDOWS_DRIVE_RE = /^[a-zA-Z]:/;
const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function computeCrc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** Builds a standards-compliant Stored (method 0) ZIP archive with real IEEE CRC-32 checksums. */
export function buildStoredZipUint8Array(
  entries: ReadonlyArray<{ name: string; content: string | Uint8Array }>,
): Uint8Array {
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = UTF8_ENCODER.encode(entry.name);
    const dataBytes =
      typeof entry.content === 'string' ? UTF8_ENCODER.encode(entry.content) : entry.content;
    const checksum = computeCrc32(dataBytes);

    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, SIG_LOCAL, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true); // UTF-8 filename flag
    lv.setUint16(8, METHOD_STORED, true);
    lv.setUint32(14, checksum, true);
    lv.setUint32(18, dataBytes.length, true);
    lv.setUint32(22, dataBytes.length, true);
    lv.setUint16(26, nameBytes.length, true);
    localHeader.set(nameBytes, 30);

    localParts.push(localHeader, dataBytes);

    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, SIG_CENTRAL, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, METHOD_STORED, true);
    cv.setUint32(16, checksum, true);
    cv.setUint32(20, dataBytes.length, true);
    cv.setUint32(24, dataBytes.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    centralHeader.set(nameBytes, 46);

    centralParts.push(centralHeader);
    offset += localHeader.length + dataBytes.length;
  }

  const centralSize = centralParts.reduce((acc, part) => acc + part.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, SIG_EOCD, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);

  const totalSize = offset + centralSize + eocd.length;
  const result = new Uint8Array(totalSize);
  let cursor = 0;
  for (const part of [...localParts, ...centralParts, eocd]) {
    result.set(part, cursor);
    cursor += part.length;
  }
  return result;
}

/** Creates a ready-to-upload sample test-case ZIP demonstrating C2 naming conventions. */
export function buildSampleTestCasesZipBlob(): Blob {
  const bytes = buildStoredZipUint8Array([
    { name: 'sample1.in', content: '5\n4 1 3 9 7\n' },
    { name: 'sample1.out', content: '1 3 4 7 9\n' },
    { name: '01.in', content: '4\n10 -3 7 0\n' },
    { name: '01.out', content: '-3 0 7 10\n' },
    { name: '02.in', content: '6\n5 5 2 9 -1 0\n' },
    { name: '02.ans', content: '-1 0 2 5 5 9\n' },
  ]);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Blob([copy.buffer], { type: 'application/zip' });
}

function zipProblem(
  status: number,
  slug: string,
  detail: string,
  errors?: Array<{ field: string; message: string }>,
): ApiError {
  return new ApiError({
    type: `https://leetkob.edu.vn/errors/${slug}`,
    title: status === 413 ? 'Payload Too Large' : 'Bad Request',
    status,
    detail,
    instance: '/labs/test-cases/parse-zip',
    errors,
  });
}

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function isOsMetadataPath(path: string): boolean {
  const segs = path.split('/');
  if (segs[0] === '__MACOSX') return true;
  const base = segs[segs.length - 1] ?? '';
  const lower = base.toLowerCase();
  return (
    lower === '.ds_store' ||
    lower === 'thumbs.db' ||
    lower === 'desktop.ini' ||
    base.startsWith('._')
  );
}

function validateAndNormalizePath(rawName: string): { normalized: string; isDirectory: boolean } {
  if (!rawName || hasControlChar(rawName)) {
    throw zipProblem(400, 'zip-slip-detected', 'Unsafe or empty path inside ZIP archive.');
  }
  if (rawName.startsWith('/') || rawName.startsWith('\\') || WINDOWS_DRIVE_RE.test(rawName)) {
    throw zipProblem(
      400,
      'zip-slip-detected',
      `Absolute path '${rawName}' is forbidden inside test-case ZIP archives (Zip-Slip protection).`,
    );
  }
  const slashNorm = rawName.replace(/\\/g, '/');
  const isDirectory = slashNorm.endsWith('/');
  const trimmed = isDirectory ? slashNorm.replace(/\/+$/, '') : slashNorm;
  if (!trimmed) return { normalized: '', isDirectory: true };
  const segments = trimmed.split('/');
  for (const seg of segments) {
    if (seg === '..' || seg === '.' || seg.length === 0) {
      throw zipProblem(
        400,
        'zip-slip-detected',
        `Path traversal segment detected in ZIP entry '${rawName}' (Zip-Slip protection).`,
      );
    }
  }
  return { normalized: segments.join('/'), isDirectory };
}

async function inflateRawBounded(compressed: Uint8Array, maxBytes: number): Promise<Uint8Array> {
  if (typeof DecompressionStream !== 'function') {
    throw zipProblem(
      400,
      'invalid-zip-archive',
      'Trình duyệt hiện tại chưa hỗ trợ giải nén Deflate ở chế độ offline.',
    );
  }
  const stream = new DecompressionStream('deflate-raw');
  const writer = stream.writable.getWriter();
  const copy = new Uint8Array(compressed.byteLength);
  copy.set(compressed);
  const writePromise = writer.write(copy).then(() => writer.close());
  const reader = stream.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel();
          throw zipProblem(
            400,
            'zip-bomb-detected',
            'File trong ZIP vượt giới hạn dung lượng sau giải nén (Zip-Bomb protection).',
          );
        }
        chunks.push(value);
      }
    }
    await writePromise;
  } catch (err) {
    if (err instanceof ApiError) throw err;
    throw zipProblem(400, 'invalid-zip-archive', 'Luồng nén Deflate trong file ZIP bị lỗi.');
  }

  const out = new Uint8Array(total);
  let cursor = 0;
  for (const chunk of chunks) {
    out.set(chunk, cursor);
    cursor += chunk.byteLength;
  }
  return out;
}

/**
 * Browser-safe zero-dependency ZIP parser mirroring Gateway's `parseTestCasesZipBuffer`
 * security & pairing rules for offline MockApiClient and frontend unit tests.
 */
export async function parseTestCasesZipBytes(
  rawBytes: Uint8Array,
): Promise<ParsedTestCasesZipResult> {
  if (rawBytes.byteLength === 0) {
    throw zipProblem(400, 'invalid-zip-archive', 'File ZIP không được rỗng.');
  }
  if (rawBytes.byteLength > MAX_TEST_CASES_ZIP_BYTES) {
    throw zipProblem(413, 'payload-too-large', 'File ZIP vượt quá giới hạn nén tối đa 2 MiB (C2).');
  }

  const view = new DataView(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength);
  const minEocd = 22;
  if (rawBytes.byteLength < minEocd) {
    throw zipProblem(400, 'invalid-zip-archive', 'Tệp tải lên không phải định dạng ZIP hợp lệ.');
  }

  let eocdOffset = -1;
  const searchStart = Math.max(0, rawBytes.byteLength - minEocd - 65535);
  for (let pos = rawBytes.byteLength - minEocd; pos >= searchStart; pos -= 1) {
    if (view.getUint32(pos, true) === SIG_EOCD) {
      const commentLen = view.getUint16(pos + 20, true);
      if (pos + minEocd + commentLen === rawBytes.byteLength) {
        eocdOffset = pos;
        break;
      }
    }
  }
  if (eocdOffset < 0) {
    throw zipProblem(400, 'invalid-zip-archive', 'Tệp tải lên không phải định dạng ZIP hợp lệ.');
  }
  if (eocdOffset >= 20 && view.getUint32(eocdOffset - 20, true) === SIG_ZIP64_LOCATOR) {
    throw zipProblem(400, 'invalid-zip-archive', 'Không hỗ trợ định dạng ZIP64.');
  }

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const cdSize = view.getUint32(eocdOffset + 12, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  if (totalEntries > MAX_ZIP_ENTRIES) {
    throw zipProblem(
      400,
      'zip-bomb-detected',
      `File ZIP chứa ${totalEntries} mục, vượt quá giới hạn tối đa ${MAX_ZIP_ENTRIES} mục.`,
    );
  }
  if (cdOffset + cdSize > eocdOffset) {
    throw zipProblem(
      400,
      'invalid-zip-archive',
      'Cấu trúc Central Directory của file ZIP bị hỏng.',
    );
  }

  interface EntryMeta {
    normalizedPath: string;
    compressionMethod: number;
    crc32: number;
    compressedSize: number;
    uncompressedSize: number;
    localHeaderOffset: number;
  }

  const fileEntries: EntryMeta[] = [];
  const seenPaths = new Set<string>();
  let cursor = cdOffset;

  for (let i = 0; i < totalEntries; i += 1) {
    if (cursor + 46 > cdOffset + cdSize || view.getUint32(cursor, true) !== SIG_CENTRAL) {
      throw zipProblem(400, 'invalid-zip-archive', 'Header trong file ZIP không hợp lệ.');
    }
    const versionMadeBy = view.getUint16(cursor + 4, true);
    const flags = view.getUint16(cursor + 8, true);
    const compressionMethod = view.getUint16(cursor + 10, true);
    const entryCrc = view.getUint32(cursor + 16, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const uncompressedSize = view.getUint32(cursor + 24, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const externalAttr = view.getUint32(cursor + 38, true);
    const localHeaderOffset = view.getUint32(cursor + 42, true);

    const nameEnd = cursor + 46 + nameLen;
    const entryEnd = nameEnd + extraLen + commentLen;
    if (entryEnd > cdOffset + cdSize) {
      throw zipProblem(400, 'invalid-zip-archive', 'Trường tên file trong ZIP bị cắt cụt.');
    }
    const rawName = new TextDecoder('utf-8').decode(rawBytes.subarray(cursor + 46, nameEnd));
    cursor = entryEnd;

    if ((flags & 0x01) !== 0) {
      throw zipProblem(
        400,
        'invalid-zip-archive',
        `Không hỗ trợ file ZIP có mật khẩu ('${rawName}').`,
      );
    }
    if (((versionMadeBy >>> 8) & 0xff) === 3 && ((externalAttr >>> 16) & 0o170000) === 0o120000) {
      throw zipProblem(
        400,
        'zip-slip-detected',
        `Không cho phép symbolic link '${rawName}' trong file ZIP.`,
      );
    }

    const { normalized, isDirectory } = validateAndNormalizePath(rawName);
    if (isDirectory || !normalized || isOsMetadataPath(normalized)) continue;
    const key = normalized.toLowerCase();
    if (seenPaths.has(key)) {
      throw zipProblem(
        400,
        'invalid-zip-archive',
        `Trùng đường dẫn '${normalized}' trong file ZIP.`,
      );
    }
    seenPaths.add(key);
    fileEntries.push({
      normalizedPath: normalized,
      compressionMethod,
      crc32: entryCrc,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });
  }

  if (fileEntries.length === 0) {
    throw zipProblem(400, 'invalid-zip-archive', 'Không tìm thấy file test nào trong ZIP.');
  }

  const firstSlash = fileEntries[0].normalizedPath.indexOf('/');
  const wrapperPrefix =
    firstSlash > 0 &&
    fileEntries.every((e) =>
      e.normalizedPath.startsWith(fileEntries[0].normalizedPath.slice(0, firstSlash + 1)),
    )
      ? fileEntries[0].normalizedPath.slice(0, firstSlash + 1)
      : null;

  interface PairSlot {
    displayStem: string;
    inEntry?: EntryMeta;
    inRel?: string;
    outEntry?: EntryMeta;
    outRel?: string;
    outExt?: string;
  }

  const pairs = new Map<string, PairSlot>();
  const warnings: string[] = [];
  const fieldErrors: Array<{ field: string; message: string }> = [];

  for (const entry of fileEntries) {
    const rel =
      wrapperPrefix && entry.normalizedPath.startsWith(wrapperPrefix)
        ? entry.normalizedPath.slice(wrapperPrefix.length)
        : entry.normalizedPath;
    const dot = rel.lastIndexOf('.');
    const slash = rel.lastIndexOf('/');
    if (dot <= slash + 1) {
      warnings.push(`Ignored non-test file '${rel}'.`);
      continue;
    }
    const ext = rel.slice(dot + 1).toLowerCase();
    const stem = rel.slice(0, dot);
    if (ext !== 'in' && ext !== 'out' && ext !== 'ans') {
      warnings.push(`Ignored non-test file '${rel}'.`);
      continue;
    }
    const slot = pairs.get(stem.toLowerCase()) ?? { displayStem: stem };
    if (ext === 'in') {
      slot.inEntry = entry;
      slot.inRel = rel;
    } else {
      if (slot.outEntry) {
        fieldErrors.push({
          field: rel,
          message: `Trùng file output cho test '${stem}' (có cả .${slot.outExt} và .${ext}).`,
        });
      } else {
        slot.outEntry = entry;
        slot.outRel = rel;
        slot.outExt = ext;
      }
    }
    pairs.set(stem.toLowerCase(), slot);
  }

  if (pairs.size === 0) {
    throw zipProblem(
      400,
      'invalid-zip-archive',
      'Không tìm thấy cặp file .in và .out/.ans nào trong file ZIP.',
    );
  }
  if (pairs.size > MAX_ZIP_TEST_CASES) {
    throw zipProblem(
      400,
      'zip-test-limit-exceeded',
      `File ZIP chứa ${pairs.size} test case, vượt quá giới hạn tối đa ${MAX_ZIP_TEST_CASES} test/Lab.`,
    );
  }

  for (const slot of pairs.values()) {
    if (!slot.inEntry) {
      fieldErrors.push({
        field: slot.outRel ?? slot.displayStem,
        message: `Thiếu file input '.in' tương ứng cho '${slot.outRel}'.`,
      });
    }
    if (!slot.outEntry) {
      fieldErrors.push({
        field: slot.inRel ?? slot.displayStem,
        message: `Thiếu file output '.out' hoặc '.ans' tương ứng cho '${slot.inRel}'.`,
      });
    }
  }
  if (fieldErrors.length > 0) {
    throw zipProblem(400, 'test-case-pair-mismatch', fieldErrors[0].message, fieldErrors);
  }

  const isSampleStem = (stem: string) => stem.split('/').some((seg) => SAMPLE_SEGMENT_RE.test(seg));

  const ordered = [...pairs.values()].sort((a, b) => {
    const aSample = isSampleStem(a.displayStem) ? 0 : 1;
    const bSample = isSampleStem(b.displayStem) ? 0 : 1;
    if (aSample !== bSample) return aSample - bSample;
    return a.displayStem.localeCompare(b.displayStem, undefined, {
      numeric: true,
      sensitivity: 'base',
    });
  });

  const extractOne = async (entry: EntryMeta, remainingBudget: number): Promise<Uint8Array> => {
    if (entry.uncompressedSize > MAX_ENTRY_UNCOMPRESSED_BYTES) {
      throw zipProblem(
        400,
        'zip-bomb-detected',
        `File '${entry.normalizedPath}' vượt quá 128 KiB sau giải nén.`,
      );
    }
    if (entry.uncompressedSize > remainingBudget) {
      throw zipProblem(
        400,
        'zip-bomb-detected',
        'Tổng dung lượng giải nén vượt quá 384 KiB (Zip-Bomb protection).',
      );
    }
    const lh = entry.localHeaderOffset;
    if (lh + 30 > rawBytes.byteLength || view.getUint32(lh, true) !== SIG_LOCAL) {
      throw zipProblem(
        400,
        'invalid-zip-archive',
        `Local header của '${entry.normalizedPath}' bị hỏng.`,
      );
    }
    const localNameLen = view.getUint16(lh + 26, true);
    const localExtraLen = view.getUint16(lh + 28, true);
    const dataStart = lh + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + entry.compressedSize;
    if (dataEnd > rawBytes.byteLength) {
      throw zipProblem(
        400,
        'invalid-zip-archive',
        `Dữ liệu '${entry.normalizedPath}' vượt phạm vi file.`,
      );
    }
    const slice = rawBytes.subarray(dataStart, dataEnd);
    const cap = Math.min(MAX_ENTRY_UNCOMPRESSED_BYTES, remainingBudget);
    let out: Uint8Array;
    if (entry.compressionMethod === METHOD_STORED) {
      if (slice.byteLength > cap) {
        throw zipProblem(
          400,
          'zip-bomb-detected',
          `File '${entry.normalizedPath}' vượt giới hạn giải nén.`,
        );
      }
      out = slice;
    } else if (entry.compressionMethod === METHOD_DEFLATE) {
      out = await inflateRawBounded(slice, cap);
    } else {
      throw zipProblem(
        400,
        'invalid-zip-archive',
        `Phương thức nén (${entry.compressionMethod}) không được hỗ trợ.`,
      );
    }
    if (out.byteLength !== entry.uncompressedSize) {
      throw zipProblem(
        400,
        'zip-bomb-detected',
        `Kích thước giải nén của '${entry.normalizedPath}' không khớp header.`,
      );
    }
    if (
      out.byteLength >= RATIO_MIN_BYTES &&
      entry.compressedSize > 0 &&
      out.byteLength / entry.compressedSize > MAX_COMPRESSION_RATIO
    ) {
      throw zipProblem(
        400,
        'zip-bomb-detected',
        `Tỉ lệ nén bất thường trong '${entry.normalizedPath}'.`,
      );
    }
    if (computeCrc32(out) !== entry.crc32 >>> 0) {
      throw zipProblem(
        400,
        'invalid-zip-archive',
        `CRC-32 không khớp cho '${entry.normalizedPath}'.`,
      );
    }
    return out;
  };

  const decodeText = (bytes: Uint8Array, relPath: string): string => {
    if (bytes.includes(0)) {
      throw zipProblem(
        400,
        'invalid-test-case-file',
        `File '${relPath}' chứa byte nhị phân (NUL), không phải văn bản UTF-8.`,
      );
    }
    let text: string;
    try {
      text = UTF8_DECODER.decode(bytes);
    } catch {
      throw zipProblem(
        400,
        'invalid-test-case-file',
        `File '${relPath}' không phải văn bản UTF-8 hợp lệ.`,
      );
    }
    const noBom = text.startsWith('\uFEFF') ? text.slice(1) : text;
    return noBom.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  };

  let totalUncompressed = 0;
  const testCases: ParsedZipTestCaseItem[] = [];

  for (let i = 0; i < ordered.length; i += 1) {
    const slot = ordered[i];
    const inBytes = await extractOne(
      slot.inEntry!,
      MAX_TOTAL_UNCOMPRESSED_BYTES - totalUncompressed,
    );
    totalUncompressed += inBytes.byteLength;
    const outBytes = await extractOne(
      slot.outEntry!,
      MAX_TOTAL_UNCOMPRESSED_BYTES - totalUncompressed,
    );
    totalUncompressed += outBytes.byteLength;

    const inputText = decodeText(inBytes, slot.inRel!);
    const outputText = decodeText(outBytes, slot.outRel!);
    if (outputText.trim().length === 0) {
      throw zipProblem(
        400,
        'invalid-test-case-file',
        `File expected output '${slot.outRel}' không được để trống.`,
      );
    }
    const sample = isSampleStem(slot.displayStem);
    testCases.push({
      ordinal: i + 1,
      name: slot.displayStem,
      inputFile: slot.inRel!,
      outputFile: slot.outRel!,
      isSample: sample,
      isHidden: !sample,
      input: inputText,
      expectedOutput: outputText,
      inputBytes: inBytes.byteLength,
      outputBytes: outBytes.byteLength,
    });
  }

  const sampleCount = testCases.filter((tc) => tc.isSample).length;
  return {
    testCases,
    summary: {
      totalTests: testCases.length,
      sampleCount,
      hiddenCount: testCases.length - sampleCount,
      compressedBytes: rawBytes.byteLength,
      uncompressedBytes: totalUncompressed,
    },
    warnings,
  };
}
