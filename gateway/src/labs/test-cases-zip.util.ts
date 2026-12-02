import { HttpStatus } from '@nestjs/common';
import { crc32, inflateRawSync } from 'node:zlib';
import { problemException, ValidationFieldError } from '../common/http-problems';

export const MAX_ZIP_ARCHIVE_BYTES = 2 * 1024 * 1024; // 2 MiB compressed upload cap
export const MAX_ZIP_ENTRIES = 200; // Central Directory entry ceiling
export const MAX_ZIP_TEST_CASES = 50; // Max test pairs per lab
export const MAX_ZIP_ENTRY_UNCOMPRESSED_BYTES = 128 * 1024; // 128 KiB per single .in/.out/.ans
export const MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES = 384 * 1024; // 384 KiB total (fits 512 KiB CreateLab JSON)
export const MAX_ZIP_COMPRESSION_RATIO = 100; // Zip-bomb ratio cap for entries >= 4 KiB
const COMPRESSION_RATIO_MIN_BYTES = 4 * 1024;

const SIG_LOCAL_FILE_HEADER = 0x04034b50;
const SIG_CENTRAL_DIR_HEADER = 0x02014b50;
const SIG_EOCD = 0x06054b50;
const SIG_ZIP64_EOCD_LOCATOR = 0x07064b50;

const METHOD_STORED = 0;
const METHOD_DEFLATE = 8;

const SAMPLE_SEGMENT_RE = /(?:^|[^a-z0-9])(samples?|examples?)(?:[^a-z0-9]|\d|$)/i;
const WINDOWS_DRIVE_RE = /^[a-zA-Z]:/;
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function scrubControlChars(value: string): string {
  let result = '';
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    result += code <= 0x1f || code === 0x7f ? '?' : value[i];
  }
  return result;
}

export interface ParsedZipTestCase {
  ordinal: number;
  name: string;
  inputFile: string;
  outputFile: string;
  isSample: boolean;
  isHidden: boolean;
  input: string;
  expectedOutput: string;
  inputBytes: number;
  outputBytes: number;
}

export interface ParsedTestCasesZipSummary {
  totalTests: number;
  sampleCount: number;
  hiddenCount: number;
  compressedBytes: number;
  uncompressedBytes: number;
}

export interface ParsedTestCasesZipResult {
  testCases: ParsedZipTestCase[];
  summary: ParsedTestCasesZipSummary;
  warnings: string[];
}

interface RawCentralDirEntry {
  rawName: string;
  normalizedPath: string;
  flags: number;
  compressionMethod: number;
  crc32: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
  versionMadeBy: number;
  externalAttributes: number;
  isDirectory: boolean;
}

function isOsMetadataPath(normalizedPath: string): boolean {
  const segments = normalizedPath.split('/');
  if (segments[0] === '__MACOSX') {
    return true;
  }
  const base = segments[segments.length - 1] ?? '';
  const lower = base.toLowerCase();
  return (
    lower === '.ds_store' ||
    lower === 'thumbs.db' ||
    lower === 'desktop.ini' ||
    base.startsWith('._')
  );
}

function validateAndNormalizeEntryPath(rawName: string): {
  normalized: string;
  isDirectory: boolean;
} {
  if (!rawName || rawName.length === 0) {
    throw problemException(
      HttpStatus.BAD_REQUEST,
      'ZIP archive contains an entry with an empty file path.',
      'zip-slip-detected',
    );
  }
  if (hasControlChar(rawName)) {
    throw problemException(
      HttpStatus.BAD_REQUEST,
      `Unsafe control character detected in ZIP entry path '${scrubControlChars(rawName)}'.`,
      'zip-slip-detected',
    );
  }
  if (rawName.startsWith('/') || rawName.startsWith('\\') || WINDOWS_DRIVE_RE.test(rawName)) {
    throw problemException(
      HttpStatus.BAD_REQUEST,
      `Absolute path '${rawName}' is forbidden inside test-case ZIP archives (Zip-Slip protection).`,
      'zip-slip-detected',
    );
  }

  const slashNormalized = rawName.replace(/\\/g, '/');
  const isDirectory = slashNormalized.endsWith('/');
  const trimmed = isDirectory ? slashNormalized.replace(/\/+$/, '') : slashNormalized;
  if (trimmed.length === 0) {
    return { normalized: '', isDirectory: true };
  }

  const segments = trimmed.split('/');
  for (const seg of segments) {
    if (seg === '..' || seg === '.' || seg.length === 0) {
      throw problemException(
        HttpStatus.BAD_REQUEST,
        `Path traversal segment detected in ZIP entry '${rawName}' (Zip-Slip protection).`,
        'zip-slip-detected',
      );
    }
  }
  return { normalized: segments.join('/'), isDirectory };
}

function isPosixSymlink(versionMadeBy: number, externalAttributes: number): boolean {
  const hostOs = (versionMadeBy >>> 8) & 0xff;
  if (hostOs !== 3) {
    return false;
  }
  const unixMode = (externalAttributes >>> 16) & 0o170000;
  return unixMode === 0o120000;
}

function findEocdOffset(buf: Buffer): number {
  const minEocdSize = 22;
  if (buf.length < minEocdSize) {
    throw problemException(
      HttpStatus.BAD_REQUEST,
      'Uploaded file is not a valid ZIP archive (file too short).',
      'invalid-zip-archive',
    );
  }
  const maxCommentLen = 65535;
  const searchStart = Math.max(0, buf.length - minEocdSize - maxCommentLen);
  for (let pos = buf.length - minEocdSize; pos >= searchStart; pos -= 1) {
    if (buf.readUInt32LE(pos) === SIG_EOCD) {
      const commentLen = buf.readUInt16LE(pos + 20);
      if (pos + minEocdSize + commentLen === buf.length) {
        return pos;
      }
    }
  }
  throw problemException(
    HttpStatus.BAD_REQUEST,
    'Uploaded file is not a valid ZIP archive (End of Central Directory signature missing).',
    'invalid-zip-archive',
  );
}

function parseCentralDirectory(buf: Buffer): RawCentralDirEntry[] {
  const eocdOffset = findEocdOffset(buf);

  if (eocdOffset >= 20 && buf.readUInt32LE(eocdOffset - 20) === SIG_ZIP64_EOCD_LOCATOR) {
    throw problemException(
      HttpStatus.BAD_REQUEST,
      'ZIP64 archives are not supported for lab test-case uploads.',
      'invalid-zip-archive',
    );
  }

  const diskNumber = buf.readUInt16LE(eocdOffset + 4);
  const cdStartDisk = buf.readUInt16LE(eocdOffset + 6);
  const entriesOnDisk = buf.readUInt16LE(eocdOffset + 8);
  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdSize = buf.readUInt32LE(eocdOffset + 12);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);

  if (diskNumber !== 0 || cdStartDisk !== 0 || entriesOnDisk !== totalEntries) {
    throw problemException(
      HttpStatus.BAD_REQUEST,
      'Multi-disk ZIP archives are not supported.',
      'invalid-zip-archive',
    );
  }
  if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw problemException(
      HttpStatus.BAD_REQUEST,
      'ZIP64 archives are not supported for lab test-case uploads.',
      'invalid-zip-archive',
    );
  }
  if (totalEntries > MAX_ZIP_ENTRIES) {
    throw problemException(
      HttpStatus.BAD_REQUEST,
      `ZIP archive contains ${totalEntries} entries, exceeding the maximum allowed ${MAX_ZIP_ENTRIES} entries (Zip-Bomb protection).`,
      'zip-bomb-detected',
    );
  }
  if (cdOffset + cdSize > eocdOffset) {
    throw problemException(
      HttpStatus.BAD_REQUEST,
      'ZIP Central Directory bounds are corrupted or truncated.',
      'invalid-zip-archive',
    );
  }

  const entries: RawCentralDirEntry[] = [];
  const seenPaths = new Set<string>();
  let cursor = cdOffset;

  for (let i = 0; i < totalEntries; i += 1) {
    if (cursor + 46 > cdOffset + cdSize) {
      throw problemException(
        HttpStatus.BAD_REQUEST,
        'ZIP Central Directory entry is truncated.',
        'invalid-zip-archive',
      );
    }
    if (buf.readUInt32LE(cursor) !== SIG_CENTRAL_DIR_HEADER) {
      throw problemException(
        HttpStatus.BAD_REQUEST,
        'Invalid ZIP Central Directory header signature.',
        'invalid-zip-archive',
      );
    }

    const versionMadeBy = buf.readUInt16LE(cursor + 4);
    const flags = buf.readUInt16LE(cursor + 8);
    const compressionMethod = buf.readUInt16LE(cursor + 10);
    const expectedCrc32 = buf.readUInt32LE(cursor + 16);
    const compressedSize = buf.readUInt32LE(cursor + 20);
    const uncompressedSize = buf.readUInt32LE(cursor + 24);
    const fileNameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const externalAttributes = buf.readUInt32LE(cursor + 38);
    const localHeaderOffset = buf.readUInt32LE(cursor + 42);

    const nameStart = cursor + 46;
    const nameEnd = nameStart + fileNameLen;
    const entryEnd = nameEnd + extraLen + commentLen;
    if (entryEnd > cdOffset + cdSize) {
      throw problemException(
        HttpStatus.BAD_REQUEST,
        'ZIP Central Directory filename/extra fields exceed directory bounds.',
        'invalid-zip-archive',
      );
    }

    const rawName = buf.subarray(nameStart, nameEnd).toString('utf8');
    cursor = entryEnd;

    if ((flags & 0x01) !== 0) {
      throw problemException(
        HttpStatus.BAD_REQUEST,
        `Encrypted ZIP entry '${rawName}' is not supported.`,
        'invalid-zip-archive',
      );
    }

    if (isPosixSymlink(versionMadeBy, externalAttributes)) {
      throw problemException(
        HttpStatus.BAD_REQUEST,
        `Symbolic link entry '${rawName}' is forbidden inside test-case ZIP archives (Zip-Slip protection).`,
        'zip-slip-detected',
      );
    }

    const { normalized, isDirectory } = validateAndNormalizeEntryPath(rawName);
    if (!isDirectory) {
      const dedupeKey = normalized.toLowerCase();
      if (seenPaths.has(dedupeKey)) {
        throw problemException(
          HttpStatus.BAD_REQUEST,
          `Duplicate file path '${normalized}' found inside ZIP archive.`,
          'invalid-zip-archive',
        );
      }
      seenPaths.add(dedupeKey);
    }

    entries.push({
      rawName,
      normalizedPath: normalized,
      flags,
      compressionMethod,
      crc32: expectedCrc32,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
      versionMadeBy,
      externalAttributes,
      isDirectory,
    });
  }

  return entries;
}

function extractEntryBytes(
  buf: Buffer,
  entry: RawCentralDirEntry,
  remainingTotalBudget: number,
): Buffer {
  if (entry.uncompressedSize > MAX_ZIP_ENTRY_UNCOMPRESSED_BYTES) {
    throw problemException(
      HttpStatus.BAD_REQUEST,
      `File '${entry.normalizedPath}' uncompressed size (${entry.uncompressedSize} bytes) exceeds the ${MAX_ZIP_ENTRY_UNCOMPRESSED_BYTES}-byte per-file limit (Zip-Bomb protection).`,
      'zip-bomb-detected',
    );
  }
  if (entry.uncompressedSize > remainingTotalBudget) {
    throw problemException(
      HttpStatus.BAD_REQUEST,
      `ZIP archive total uncompressed size exceeds the ${MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES}-byte limit (Zip-Bomb protection).`,
      'zip-bomb-detected',
    );
  }

  const lh = entry.localHeaderOffset;
  if (lh + 30 > buf.length || buf.readUInt32LE(lh) !== SIG_LOCAL_FILE_HEADER) {
    throw problemException(
      HttpStatus.BAD_REQUEST,
      `Corrupted local file header for '${entry.normalizedPath}'.`,
      'invalid-zip-archive',
    );
  }

  const localNameLen = buf.readUInt16LE(lh + 26);
  const localExtraLen = buf.readUInt16LE(lh + 28);
  const dataStart = lh + 30 + localNameLen + localExtraLen;
  const dataEnd = dataStart + entry.compressedSize;

  if (dataStart > buf.length || dataEnd > buf.length) {
    throw problemException(
      HttpStatus.BAD_REQUEST,
      `Compressed data for '${entry.normalizedPath}' exceeds archive bounds.`,
      'invalid-zip-archive',
    );
  }

  const compressedSlice = buf.subarray(dataStart, dataEnd);
  const hardOutputCap = Math.min(MAX_ZIP_ENTRY_UNCOMPRESSED_BYTES, remainingTotalBudget);

  let output: Buffer;
  if (entry.compressionMethod === METHOD_STORED) {
    if (compressedSlice.length > hardOutputCap) {
      throw problemException(
        HttpStatus.BAD_REQUEST,
        `File '${entry.normalizedPath}' exceeds maximum allowed uncompressed size (Zip-Bomb protection).`,
        'zip-bomb-detected',
      );
    }
    output = Buffer.from(compressedSlice);
  } else if (entry.compressionMethod === METHOD_DEFLATE) {
    try {
      // Native C++ zlib maxOutputLength enforces the cap even if the ZIP header lies about size.
      output = inflateRawSync(compressedSlice, { maxOutputLength: Math.max(1, hardOutputCap) });
    } catch (err) {
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code?: unknown }).code)
          : '';
      if (code === 'ERR_BUFFER_TOO_LARGE') {
        throw problemException(
          HttpStatus.BAD_REQUEST,
          `File '${entry.normalizedPath}' expanded past allowed uncompressed byte limit (Zip-Bomb protection).`,
          'zip-bomb-detected',
        );
      }
      throw problemException(
        HttpStatus.BAD_REQUEST,
        `Failed to decompress '${entry.normalizedPath}': corrupted deflate stream.`,
        'invalid-zip-archive',
      );
    }
    if (output.length > hardOutputCap) {
      throw problemException(
        HttpStatus.BAD_REQUEST,
        `File '${entry.normalizedPath}' expanded past allowed uncompressed byte limit (Zip-Bomb protection).`,
        'zip-bomb-detected',
      );
    }
  } else {
    throw problemException(
      HttpStatus.BAD_REQUEST,
      `Unsupported ZIP compression method (${entry.compressionMethod}) for '${entry.normalizedPath}'. Use standard Store or Deflate compression.`,
      'invalid-zip-archive',
    );
  }

  if (output.length !== entry.uncompressedSize) {
    throw problemException(
      HttpStatus.BAD_REQUEST,
      `ZIP header size mismatch for '${entry.normalizedPath}' (declared ${entry.uncompressedSize} bytes, actual ${output.length} bytes).`,
      'zip-bomb-detected',
    );
  }

  if (
    output.length >= COMPRESSION_RATIO_MIN_BYTES &&
    entry.compressedSize > 0 &&
    output.length / entry.compressedSize > MAX_ZIP_COMPRESSION_RATIO
  ) {
    throw problemException(
      HttpStatus.BAD_REQUEST,
      `Suspicious compression ratio (${Math.round(output.length / entry.compressedSize)}:1) in '${entry.normalizedPath}' exceeds ${MAX_ZIP_COMPRESSION_RATIO}:1 limit (Zip-Bomb protection).`,
      'zip-bomb-detected',
    );
  }

  const actualCrc = crc32(output) >>> 0;
  if (actualCrc !== entry.crc32 >>> 0) {
    throw problemException(
      HttpStatus.BAD_REQUEST,
      `CRC-32 checksum mismatch for '${entry.normalizedPath}'.`,
      'invalid-zip-archive',
    );
  }

  return output;
}

function decodeUtf8TextFile(bytes: Buffer, filePath: string): string {
  if (bytes.includes(0)) {
    throw problemException(
      HttpStatus.BAD_REQUEST,
      `File '${filePath}' contains binary NUL bytes and cannot be used as a text test case.`,
      'invalid-test-case-file',
    );
  }
  let decoded: string;
  try {
    decoded = UTF8_DECODER.decode(bytes);
  } catch {
    throw problemException(
      HttpStatus.BAD_REQUEST,
      `File '${filePath}' is not valid UTF-8 text.`,
      'invalid-test-case-file',
    );
  }
  // Strip UTF-8 BOM if present and normalize CRLF/CR to LF for deterministic Linux judging.
  const withoutBom = decoded.startsWith('\uFEFF') ? decoded.slice(1) : decoded;
  return withoutBom.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

function stripSingleRootWrapper(paths: string[]): string | null {
  if (paths.length === 0) {
    return null;
  }
  const firstSlash = paths[0].indexOf('/');
  if (firstSlash <= 0) {
    return null;
  }
  const candidatePrefix = paths[0].slice(0, firstSlash + 1);
  if (paths.every((p) => p.startsWith(candidatePrefix))) {
    return candidatePrefix;
  }
  return null;
}

function isSamplePath(relativeStemPath: string): boolean {
  const segments = relativeStemPath.split('/');
  return segments.some((seg) => SAMPLE_SEGMENT_RE.test(seg));
}

function splitTestExtension(
  relativePath: string,
): { stemKey: string; displayStem: string; role: 'input' | 'output'; ext: string } | null {
  const dot = relativePath.lastIndexOf('.');
  const slash = relativePath.lastIndexOf('/');
  if (dot <= slash + 1) {
    return null;
  }
  const ext = relativePath.slice(dot + 1).toLowerCase();
  const displayStem = relativePath.slice(0, dot);
  if (ext === 'in') {
    return { stemKey: displayStem.toLowerCase(), displayStem, role: 'input', ext };
  }
  if (ext === 'out' || ext === 'ans') {
    return { stemKey: displayStem.toLowerCase(), displayStem, role: 'output', ext };
  }
  return null;
}

export function parseTestCasesZipBuffer(rawBuffer: Buffer): ParsedTestCasesZipResult {
  if (!Buffer.isBuffer(rawBuffer) || rawBuffer.length === 0) {
    throw problemException(
      HttpStatus.BAD_REQUEST,
      'ZIP archive request body must not be empty.',
      'invalid-zip-archive',
    );
  }
  if (rawBuffer.length > MAX_ZIP_ARCHIVE_BYTES) {
    throw problemException(
      HttpStatus.PAYLOAD_TOO_LARGE,
      `ZIP archive exceeds the ${Math.round(MAX_ZIP_ARCHIVE_BYTES / (1024 * 1024))} MiB compressed size limit (C2).`,
      'payload-too-large',
    );
  }

  const allEntries = parseCentralDirectory(rawBuffer);
  const fileEntries = allEntries.filter(
    (entry) =>
      !entry.isDirectory &&
      entry.normalizedPath.length > 0 &&
      !isOsMetadataPath(entry.normalizedPath),
  );

  if (fileEntries.length === 0) {
    throw problemException(
      HttpStatus.BAD_REQUEST,
      'ZIP archive contains no test files. Expected paired .in and .out/.ans files.',
      'invalid-zip-archive',
    );
  }

  const commonPrefix = stripSingleRootWrapper(fileEntries.map((e) => e.normalizedPath));

  interface PairSlot {
    displayStem: string;
    inputEntry?: RawCentralDirEntry;
    inputRelPath?: string;
    outputEntry?: RawCentralDirEntry;
    outputRelPath?: string;
    outputExt?: string;
  }

  const pairs = new Map<string, PairSlot>();
  const warnings: string[] = [];
  const fieldErrors: ValidationFieldError[] = [];

  for (const entry of fileEntries) {
    const relPath =
      commonPrefix && entry.normalizedPath.startsWith(commonPrefix)
        ? entry.normalizedPath.slice(commonPrefix.length)
        : entry.normalizedPath;
    const split = splitTestExtension(relPath);
    if (!split) {
      warnings.push(`Ignored non-test file '${relPath}'.`);
      continue;
    }

    const existing = pairs.get(split.stemKey) ?? { displayStem: split.displayStem };
    if (split.role === 'input') {
      if (existing.inputEntry) {
        fieldErrors.push({
          field: relPath,
          message: `Duplicate input file for test '${split.displayStem}'.`,
        });
      } else {
        existing.inputEntry = entry;
        existing.inputRelPath = relPath;
      }
    } else {
      if (existing.outputEntry) {
        fieldErrors.push({
          field: relPath,
          message: `Ambiguous output files for test '${split.displayStem}' (both '.${existing.outputExt}' and '.${split.ext}' found).`,
        });
      } else {
        existing.outputEntry = entry;
        existing.outputRelPath = relPath;
        existing.outputExt = split.ext;
      }
    }
    pairs.set(split.stemKey, existing);
  }

  if (pairs.size === 0) {
    throw problemException(
      HttpStatus.BAD_REQUEST,
      'No .in / .out (or .ans) test case pairs were found in the ZIP archive.',
      'invalid-zip-archive',
    );
  }

  if (pairs.size > MAX_ZIP_TEST_CASES) {
    throw problemException(
      HttpStatus.BAD_REQUEST,
      `ZIP archive contains ${pairs.size} test cases, exceeding the maximum allowed ${MAX_ZIP_TEST_CASES} test cases per lab (C2).`,
      'zip-test-limit-exceeded',
    );
  }

  for (const slot of pairs.values()) {
    if (!slot.inputEntry) {
      fieldErrors.push({
        field: slot.outputRelPath ?? slot.displayStem,
        message: `Missing matching '.in' input file for '${slot.outputRelPath}'.`,
      });
    }
    if (!slot.outputEntry) {
      fieldErrors.push({
        field: slot.inputRelPath ?? slot.displayStem,
        message: `Missing matching '.out' or '.ans' expected-output file for '${slot.inputRelPath}'.`,
      });
    }
  }

  if (fieldErrors.length > 0) {
    throw problemException(
      HttpStatus.BAD_REQUEST,
      fieldErrors[0].message,
      'test-case-pair-mismatch',
      fieldErrors,
    );
  }

  // Sort sample tests first, then hidden tests, with natural numeric ordering within each group.
  const orderedSlots = [...pairs.values()].sort((a, b) => {
    const aSample = isSamplePath(a.displayStem) ? 0 : 1;
    const bSample = isSamplePath(b.displayStem) ? 0 : 1;
    if (aSample !== bSample) {
      return aSample - bSample;
    }
    return a.displayStem.localeCompare(b.displayStem, undefined, {
      numeric: true,
      sensitivity: 'base',
    });
  });

  let totalUncompressedBytes = 0;
  const testCases: ParsedZipTestCase[] = [];

  for (let idx = 0; idx < orderedSlots.length; idx += 1) {
    const slot = orderedSlots[idx];
    const inEntry = slot.inputEntry!;
    const outEntry = slot.outputEntry!;
    const inRel = slot.inputRelPath!;
    const outRel = slot.outputRelPath!;

    const inBytes = extractEntryBytes(
      rawBuffer,
      inEntry,
      MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES - totalUncompressedBytes,
    );
    totalUncompressedBytes += inBytes.length;

    const outBytes = extractEntryBytes(
      rawBuffer,
      outEntry,
      MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES - totalUncompressedBytes,
    );
    totalUncompressedBytes += outBytes.length;

    const inputText = decodeUtf8TextFile(inBytes, inRel);
    const outputText = decodeUtf8TextFile(outBytes, outRel);

    if (outputText.trim().length === 0) {
      throw problemException(
        HttpStatus.BAD_REQUEST,
        `Expected output file '${outRel}' must not be empty.`,
        'invalid-test-case-file',
        [{ field: outRel, message: `Expected output file '${outRel}' must not be empty.` }],
      );
    }

    const sample = isSamplePath(slot.displayStem);
    testCases.push({
      ordinal: idx + 1,
      name: slot.displayStem,
      inputFile: inRel,
      outputFile: outRel,
      isSample: sample,
      isHidden: !sample,
      input: inputText,
      expectedOutput: outputText,
      inputBytes: inBytes.length,
      outputBytes: outBytes.length,
    });
  }

  const sampleCount = testCases.filter((tc) => tc.isSample).length;
  return {
    testCases,
    summary: {
      totalTests: testCases.length,
      sampleCount,
      hiddenCount: testCases.length - sampleCount,
      compressedBytes: rawBuffer.length,
      uncompressedBytes: totalUncompressedBytes,
    },
    warnings,
  };
}
