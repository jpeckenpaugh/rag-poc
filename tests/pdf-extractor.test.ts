import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractTextFromPDF } from '../src/engine/pdfExtractor.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

describe('extractTextFromPDF', () => {
  it('extracts text and 1-indexed page numbers from a committed Northstar PDF', async () => {
    const pdfPath = path.join(ROOT, 'public/corpus/NU-OPS-001.pdf');
    const bytes = new Uint8Array(fs.readFileSync(pdfPath));

    const result = await extractTextFromPDF(bytes, {
      docId: 'NU-OPS-001',
      title: 'Opening Handoff',
      status: 'current',
      filename: 'NU-OPS-001.pdf',
    });

    assert.equal(result.docId, 'NU-OPS-001');
    assert.equal(result.filename, 'NU-OPS-001.pdf');
    assert.ok(result.pages.length >= 1);
    assert.equal(result.pages[0].pageNumber, 1);
    assert.ok(result.pages[0].text.length > 0);
    assert.ok(result.totalCharacters > 0);
  });

  it('rejects invalid PDF bytes cleanly', async () => {
    const invalidBytes = new Uint8Array([0x00, 0x01, 0x02, 0x03]);
    await assert.rejects(
      () => extractTextFromPDF(invalidBytes, { docId: 'INVALID', filename: 'invalid.pdf' }),
      (err: unknown) => err instanceof Error && err.message.length > 0
    );
  });
});
