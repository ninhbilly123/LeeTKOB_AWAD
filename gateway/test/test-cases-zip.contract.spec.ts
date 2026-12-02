import { INestApplication } from '@nestjs/common';
import { crc32, deflateRawSync } from 'node:zlib';
import request from 'supertest';
import { createTestApp } from './support/test-app';

interface ZipEntrySpec {
  name: string;
  content: string | Buffer;
  method?: 0 | 8;
  flags?: number;
  uncompressedSizeOverride?: number;
  crcOverride?: number;
  versionMadeBy?: number;
  externalAttr?: number;
}

/** Builds a valid or intentionally tampered PKWARE ZIP buffer without third-party dependencies. */
function buildZipBuffer(entries: ZipEntrySpec[]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const rawBuf = Buffer.isBuffer(entry.content)
      ? entry.content
      : Buffer.from(entry.content, 'utf8');
    const method = entry.method ?? 8;
    const payload = method === 8 ? deflateRawSync(rawBuf) : rawBuf;
    const checksum = entry.crcOverride ?? crc32(rawBuf);
    const uncompressedSize = entry.uncompressedSizeOverride ?? rawBuf.length;
    const flags = entry.flags ?? 0x0800; // UTF-8 filename flag
    const versionMadeBy = entry.versionMadeBy ?? 20;
    const externalAttr = entry.externalAttr ?? 0;

    const localHeader = Buffer.alloc(30 + nameBuf.length);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(flags, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt32LE(checksum >>> 0, 14);
    localHeader.writeUInt32LE(payload.length >>> 0, 18);
    localHeader.writeUInt32LE(uncompressedSize >>> 0, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(localHeader, 30);

    localParts.push(localHeader, payload);

    const centralHeader = Buffer.alloc(46 + nameBuf.length);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(versionMadeBy, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(flags, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt32LE(checksum >>> 0, 16);
    centralHeader.writeUInt32LE(payload.length >>> 0, 20);
    centralHeader.writeUInt32LE(uncompressedSize >>> 0, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt32LE(externalAttr >>> 0, 38);
    centralHeader.writeUInt32LE(offset >>> 0, 42);
    nameBuf.copy(centralHeader, 46);

    centralParts.push(centralHeader);
    offset += localHeader.length + payload.length;
  }

  const centralSize = centralParts.reduce((acc, part) => acc + part.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize >>> 0, 12);
  eocd.writeUInt32LE(offset >>> 0, 16);

  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

describe('C2 Test-Case ZIP Upload: POST /labs/test-cases/parse-zip (Contract & Security Suite)', () => {
  let app: INestApplication;

  async function loginAs(username: string, password: string): Promise<string> {
    const res = await request(app.getHttpServer())
      .post('/auth/login')
      .set('Content-Type', 'application/json')
      .send({ username, password })
      .expect(200);
    return res.body.accessToken as string;
  }

  beforeEach(async () => {
    app = await createTestApp();
  });

  afterEach(async () => {
    await app.close();
  });

  it('parses Deflate + Stored ZIP with wrapper folder, .out/.ans pairing, sample/hidden classification, natural ordering, BOM/CRLF normalization, and OS junk filtering', async () => {
    const ta1Token = await loginAs('ta1', 'ta123');
    const zip = buildZipBuffer([
      { name: '__MACOSX/lab-tests/._sample1.in', content: 'junk', method: 0 },
      { name: 'lab-tests/.DS_Store', content: 'junk', method: 0 },
      { name: 'lab-tests/README.txt', content: 'Notes for TA', method: 8 },
      { name: 'lab-tests/test10.in', content: '2\r\n9 1\r\n', method: 8 },
      { name: 'lab-tests/test10.ans', content: '1 9\r\n', method: 8 },
      { name: 'lab-tests/test2.in', content: '3\n7 2 5\n', method: 0 },
      { name: 'lab-tests/test2.out', content: '2 5 7\n', method: 0 },
      { name: 'lab-tests/sample1.in', content: '\uFEFF5\r\n4 1 3 9 7\r\n', method: 8 },
      { name: 'lab-tests/sample1.out', content: '1 3 4 7 9\r\n', method: 8 },
      { name: 'lab-tests/samples/02.in', content: '1\n42\n', method: 8 },
      { name: 'lab-tests/samples/02.OUT', content: '42\n', method: 8 },
    ]);

    for (const endpoint of ['/labs/test-cases/parse-zip', '/v1/labs/test-cases/parse-zip']) {
      const res = await request(app.getHttpServer())
        .post(endpoint)
        .set('Authorization', `Bearer ${ta1Token}`)
        .set('Content-Type', 'application/zip')
        .send(zip)
        .expect(200);

      expect(res.body.summary).toMatchObject({
        totalTests: 4,
        sampleCount: 2,
        hiddenCount: 2,
        compressedBytes: zip.length,
      });
      expect(res.body.warnings).toEqual(["Ignored non-test file 'README.txt'."]);

      // Sample tests first, then hidden tests, natural numeric order within each group
      expect(
        res.body.testCases.map((tc: { name: string; isSample: boolean; isHidden: boolean }) => ({
          name: tc.name,
          isSample: tc.isSample,
          isHidden: tc.isHidden,
        })),
      ).toEqual([
        { name: 'sample1', isSample: true, isHidden: false },
        { name: 'samples/02', isSample: true, isHidden: false },
        { name: 'test2', isSample: false, isHidden: true },
        { name: 'test10', isSample: false, isHidden: true },
      ]);

      // UTF-8 BOM stripped and CRLF normalized to LF
      expect(res.body.testCases[0].input).toBe('5\n4 1 3 9 7\n');
      expect(res.body.testCases[0].expectedOutput).toBe('1 3 4 7 9\n');
      expect(res.body.testCases[3].outputFile).toBe('test10.ans');
      expect(res.body.testCases[3].input).toBe('2\n9 1\n');
    }
  });

  it('enforces authentication (401), TA/ADMIN RBAC (403 for STUDENT, 200 for ADMIN), Content-Type (415), empty body (400), and > 2 MiB limit (413)', async () => {
    const adminToken = await loginAs('admin', 'admin123');
    const ta1Token = await loginAs('ta1', 'ta123');
    const student1Token = await loginAs('student1', 'student123');

    const validZip = buildZipBuffer([
      { name: 'sample1.in', content: '1\n', method: 0 },
      { name: 'sample1.out', content: '1\n', method: 0 },
    ]);

    // 401 unauthenticated
    await request(app.getHttpServer())
      .post('/labs/test-cases/parse-zip')
      .set('Content-Type', 'application/zip')
      .send(validZip)
      .expect(401);

    // 403 STUDENT
    const stuRes = await request(app.getHttpServer())
      .post('/labs/test-cases/parse-zip')
      .set('Authorization', `Bearer ${student1Token}`)
      .set('Content-Type', 'application/zip')
      .send(validZip)
      .expect(403);
    expect(stuRes.headers['content-type']).toMatch(/application\/problem\+json/);

    // 200 ADMIN (also accepts application/octet-stream)
    await request(app.getHttpServer())
      .post('/labs/test-cases/parse-zip')
      .set('Authorization', `Bearer ${adminToken}`)
      .set('Content-Type', 'application/octet-stream')
      .send(validZip)
      .expect(200);

    // 415 wrong Content-Type
    const wrongType = await request(app.getHttpServer())
      .post('/labs/test-cases/parse-zip')
      .set('Authorization', `Bearer ${ta1Token}`)
      .set('Content-Type', 'application/json')
      .send({ zip: 'not-binary' })
      .expect(415);
    expect(wrongType.body.type).toBe('https://leetkob.edu.vn/errors/unsupported-media-type');

    // 400 empty ZIP payload
    const emptyRes = await request(app.getHttpServer())
      .post('/labs/test-cases/parse-zip')
      .set('Authorization', `Bearer ${ta1Token}`)
      .set('Content-Type', 'application/zip')
      .send(Buffer.alloc(0))
      .expect(400);
    expect(emptyRes.body.type).toBe('https://leetkob.edu.vn/errors/invalid-zip-archive');

    // 413 > 2 MiB compressed body (within raw body parser 2100kb limit -> caught by MAX_ZIP_ARCHIVE_BYTES)
    const oversizedBuf = Buffer.alloc(2 * 1024 * 1024 + 64, 0x41);
    const tooLarge = await request(app.getHttpServer())
      .post('/labs/test-cases/parse-zip')
      .set('Authorization', `Bearer ${ta1Token}`)
      .set('Content-Type', 'application/zip')
      .send(oversizedBuf)
      .expect(413);
    expect(tooLarge.headers['content-type']).toMatch(/application\/problem\+json/);
    expect(tooLarge.body.type).toBe('https://leetkob.edu.vn/errors/payload-too-large');
  });

  it('blocks Zip-Slip path traversal and POSIX symlink entries with 400 zip-slip-detected', async () => {
    const ta1Token = await loginAs('ta1', 'ta123');

    const traversalPaths = [
      '../etc/passwd.in',
      'sub/../../escape.out',
      '/abs/01.in',
      'C:\\windows\\01.in',
    ];

    for (const badPath of traversalPaths) {
      const evilZip = buildZipBuffer([
        { name: badPath, content: '1\n', method: 0 },
        { name: '01.out', content: '1\n', method: 0 },
      ]);
      const res = await request(app.getHttpServer())
        .post('/labs/test-cases/parse-zip')
        .set('Authorization', `Bearer ${ta1Token}`)
        .set('Content-Type', 'application/zip')
        .send(evilZip)
        .expect(400);
      expect(res.headers['content-type']).toMatch(/application\/problem\+json/);
      expect(res.body.type).toBe('https://leetkob.edu.vn/errors/zip-slip-detected');
    }

    // POSIX symbolic link entry (versionMadeBy host=3 Unix, externalAttr mode=0o120777)
    const symlinkZip = buildZipBuffer([
      {
        name: '01.in',
        content: '/etc/shadow',
        method: 0,
        versionMadeBy: (3 << 8) | 20,
        externalAttr: (0o120777 << 16) >>> 0,
      },
      { name: '01.out', content: '1\n', method: 0 },
    ]);
    const symlinkRes = await request(app.getHttpServer())
      .post('/labs/test-cases/parse-zip')
      .set('Authorization', `Bearer ${ta1Token}`)
      .set('Content-Type', 'application/zip')
      .send(symlinkZip)
      .expect(400);
    expect(symlinkRes.body.type).toBe('https://leetkob.edu.vn/errors/zip-slip-detected');
  });

  it('blocks Zip-Bomb attacks (forged header size, high compression ratio, total uncompressed budget, >200 entries, >50 test pairs)', async () => {
    const ta1Token = await loginAs('ta1', 'ta123');

    // 1. Forged header claiming 10 bytes while Deflate stream actually inflates to 150 KiB (> 128 KiB per-file cap)
    const forgedBombZip = buildZipBuffer([
      {
        name: '01.in',
        content: 'A'.repeat(150 * 1024),
        method: 8,
        uncompressedSizeOverride: 10,
      },
      { name: '01.out', content: '1\n', method: 0 },
    ]);
    const forgedRes = await request(app.getHttpServer())
      .post('/labs/test-cases/parse-zip')
      .set('Authorization', `Bearer ${ta1Token}`)
      .set('Content-Type', 'application/zip')
      .send(forgedBombZip)
      .expect(400);
    expect(forgedRes.body.type).toBe('https://leetkob.edu.vn/errors/zip-bomb-detected');

    // 2. High compression ratio (> 100:1) within single-file size limit (100 KiB of '0' deflates to ~115 bytes -> ratio > 800:1)
    const ratioBombZip = buildZipBuffer([
      { name: '01.in', content: '0'.repeat(100 * 1024), method: 8 },
      { name: '01.out', content: 'ok\n', method: 0 },
    ]);
    const ratioRes = await request(app.getHttpServer())
      .post('/labs/test-cases/parse-zip')
      .set('Authorization', `Bearer ${ta1Token}`)
      .set('Content-Type', 'application/zip')
      .send(ratioBombZip)
      .expect(400);
    expect(ratioRes.body.type).toBe('https://leetkob.edu.vn/errors/zip-bomb-detected');

    // 3. Total uncompressed > 384 KiB across 4 stored files (100 KiB each = 400 KiB)
    const pseudoRandom = Buffer.alloc(100 * 1024);
    for (let i = 0; i < pseudoRandom.length; i += 1) {
      pseudoRandom[i] = 0x30 + (i % 10);
    }
    const budgetZip = buildZipBuffer([
      { name: '01.in', content: pseudoRandom, method: 0 },
      { name: '01.out', content: pseudoRandom, method: 0 },
      { name: '02.in', content: pseudoRandom, method: 0 },
      { name: '02.out', content: pseudoRandom, method: 0 },
    ]);
    const budgetRes = await request(app.getHttpServer())
      .post('/labs/test-cases/parse-zip')
      .set('Authorization', `Bearer ${ta1Token}`)
      .set('Content-Type', 'application/zip')
      .send(budgetZip)
      .expect(400);
    expect(budgetRes.body.type).toBe('https://leetkob.edu.vn/errors/zip-bomb-detected');

    // 4. > 200 entries in central directory
    const manyEntries: ZipEntrySpec[] = [];
    for (let i = 1; i <= 201; i += 1) {
      manyEntries.push({ name: `note_${i}.txt`, content: 'x', method: 0 });
    }
    const tooManyEntriesZip = buildZipBuffer(manyEntries);
    const entriesRes = await request(app.getHttpServer())
      .post('/labs/test-cases/parse-zip')
      .set('Authorization', `Bearer ${ta1Token}`)
      .set('Content-Type', 'application/zip')
      .send(tooManyEntriesZip)
      .expect(400);
    expect(entriesRes.body.type).toBe('https://leetkob.edu.vn/errors/zip-bomb-detected');

    // 5. > 50 test case pairs (51 pairs = 102 entries <= 200, triggers zip-test-limit-exceeded)
    const tooManyPairs: ZipEntrySpec[] = [];
    for (let i = 1; i <= 51; i += 1) {
      tooManyPairs.push({ name: `t${i}.in`, content: `${i}\n`, method: 0 });
      tooManyPairs.push({ name: `t${i}.out`, content: `${i}\n`, method: 0 });
    }
    const pairsZip = buildZipBuffer(tooManyPairs);
    const pairsRes = await request(app.getHttpServer())
      .post('/labs/test-cases/parse-zip')
      .set('Authorization', `Bearer ${ta1Token}`)
      .set('Content-Type', 'application/zip')
      .send(pairsZip)
      .expect(400);
    expect(pairsRes.body.type).toBe('https://leetkob.edu.vn/errors/zip-test-limit-exceeded');
  });

  it('validates pair mismatches, ambiguous .out/.ans, binary NUL, invalid UTF-8, empty outputs, encryption, CRC-32, and malformed files', async () => {
    const ta1Token = await loginAs('ta1', 'ta123');

    // Missing pair (.in without .out and .out without .in)
    const mismatchZip = buildZipBuffer([
      { name: '01.in', content: '1\n', method: 0 },
      { name: '02.out', content: '2\n', method: 0 },
    ]);
    const mismatchRes = await request(app.getHttpServer())
      .post('/labs/test-cases/parse-zip')
      .set('Authorization', `Bearer ${ta1Token}`)
      .set('Content-Type', 'application/zip')
      .send(mismatchZip)
      .expect(400);
    expect(mismatchRes.body.type).toBe('https://leetkob.edu.vn/errors/test-case-pair-mismatch');
    expect(mismatchRes.body.errors).toHaveLength(2);

    // Ambiguous .out + .ans for same stem
    const ambiguousZip = buildZipBuffer([
      { name: '01.in', content: '1\n', method: 0 },
      { name: '01.out', content: '1\n', method: 0 },
      { name: '01.ans', content: '1\n', method: 0 },
    ]);
    const ambiguousRes = await request(app.getHttpServer())
      .post('/labs/test-cases/parse-zip')
      .set('Authorization', `Bearer ${ta1Token}`)
      .set('Content-Type', 'application/zip')
      .send(ambiguousZip)
      .expect(400);
    expect(ambiguousRes.body.type).toBe('https://leetkob.edu.vn/errors/test-case-pair-mismatch');

    // Binary NUL byte inside .in
    const nulZip = buildZipBuffer([
      { name: '01.in', content: Buffer.from([0x31, 0x00, 0x32]), method: 0 },
      { name: '01.out', content: '1\n', method: 0 },
    ]);
    const nulRes = await request(app.getHttpServer())
      .post('/labs/test-cases/parse-zip')
      .set('Authorization', `Bearer ${ta1Token}`)
      .set('Content-Type', 'application/zip')
      .send(nulZip)
      .expect(400);
    expect(nulRes.body.type).toBe('https://leetkob.edu.vn/errors/invalid-test-case-file');

    // Invalid UTF-8 bytes
    const badUtf8Zip = buildZipBuffer([
      { name: '01.in', content: Buffer.from([0xff, 0xfe, 0x80]), method: 0 },
      { name: '01.out', content: '1\n', method: 0 },
    ]);
    const utf8Res = await request(app.getHttpServer())
      .post('/labs/test-cases/parse-zip')
      .set('Authorization', `Bearer ${ta1Token}`)
      .set('Content-Type', 'application/zip')
      .send(badUtf8Zip)
      .expect(400);
    expect(utf8Res.body.type).toBe('https://leetkob.edu.vn/errors/invalid-test-case-file');

    // Empty expected output
    const emptyOutZip = buildZipBuffer([
      { name: '01.in', content: '1\n', method: 0 },
      { name: '01.out', content: '   \n', method: 0 },
    ]);
    const emptyOutRes = await request(app.getHttpServer())
      .post('/labs/test-cases/parse-zip')
      .set('Authorization', `Bearer ${ta1Token}`)
      .set('Content-Type', 'application/zip')
      .send(emptyOutZip)
      .expect(400);
    expect(emptyOutRes.body.type).toBe('https://leetkob.edu.vn/errors/invalid-test-case-file');

    // Encrypted entry flag
    const encZip = buildZipBuffer([
      { name: '01.in', content: '1\n', method: 0, flags: 0x0801 },
      { name: '01.out', content: '1\n', method: 0 },
    ]);
    const encRes = await request(app.getHttpServer())
      .post('/labs/test-cases/parse-zip')
      .set('Authorization', `Bearer ${ta1Token}`)
      .set('Content-Type', 'application/zip')
      .send(encZip)
      .expect(400);
    expect(encRes.body.type).toBe('https://leetkob.edu.vn/errors/invalid-zip-archive');

    // Corrupted CRC-32
    const badCrcZip = buildZipBuffer([
      { name: '01.in', content: '1\n', method: 0, crcOverride: 0xdeadbeef },
      { name: '01.out', content: '1\n', method: 0 },
    ]);
    const crcRes = await request(app.getHttpServer())
      .post('/labs/test-cases/parse-zip')
      .set('Authorization', `Bearer ${ta1Token}`)
      .set('Content-Type', 'application/zip')
      .send(badCrcZip)
      .expect(400);
    expect(crcRes.body.type).toBe('https://leetkob.edu.vn/errors/invalid-zip-archive');

    // Non-ZIP random bytes
    const garbageRes = await request(app.getHttpServer())
      .post('/labs/test-cases/parse-zip')
      .set('Authorization', `Bearer ${ta1Token}`)
      .set('Content-Type', 'application/zip')
      .send(Buffer.from('this is definitely not a zip archive'))
      .expect(400);
    expect(garbageRes.body.type).toBe('https://leetkob.edu.vn/errors/invalid-zip-archive');
  });

  it('integrates parsed ZIP test cases into POST /classes/:classId/labs and preserves FAQ-02 hidden-test redaction for students', async () => {
    const ta1Token = await loginAs('ta1', 'ta123');
    const student1Token = await loginAs('student1', 'student123');

    const zip = buildZipBuffer([
      { name: 'sample1.in', content: '3\n3 1 2\n', method: 8 },
      { name: 'sample1.out', content: '1 2 3\n', method: 8 },
      { name: '01.in', content: 'TOP_SECRET_INPUT_999\n', method: 8 },
      { name: '01.ans', content: 'TOP_SECRET_OUTPUT_999\n', method: 8 },
    ]);

    const parsed = await request(app.getHttpServer())
      .post('/labs/test-cases/parse-zip')
      .set('Authorization', `Bearer ${ta1Token}`)
      .set('Content-Type', 'application/zip')
      .send(zip)
      .expect(200);

    const created = await request(app.getHttpServer())
      .post('/classes/class_cs101/labs')
      .set('Authorization', `Bearer ${ta1Token}`)
      .set('Content-Type', 'application/json')
      .send({
        classId: 'class_cs101',
        title: 'ZIP-Imported Sorting Lab',
        statement: '# Merge Sort from ZIP',
        deadline: '2099-12-31T23:59:59.000Z',
        testCases: parsed.body.testCases.map(
          (tc: { ordinal: number; input: string; expectedOutput: string; isHidden: boolean }) => ({
            id: `tc_${tc.ordinal}`,
            ordinal: tc.ordinal,
            input: tc.input,
            expectedOutput: tc.expectedOutput,
            isHidden: tc.isHidden,
          }),
        ),
        constraints: [{ id: 'C1', text: 'Do not call `std::sort`.', deduction: 3 }],
      })
      .expect(201);

    const labId = created.body.id as string;

    // Student view must strictly redact hidden tests (FAQ-02)
    const studentView = await request(app.getHttpServer())
      .get(`/labs/${labId}`)
      .set('Authorization', `Bearer ${student1Token}`)
      .expect(200);

    expect(studentView.body.testCases).toHaveLength(1);
    expect(studentView.body.testCases[0].input).toBe('3\n3 1 2\n');
    expect(JSON.stringify(studentView.body)).not.toContain('TOP_SECRET_INPUT_999');
    expect(JSON.stringify(studentView.body)).not.toContain('TOP_SECRET_OUTPUT_999');
  });
});
