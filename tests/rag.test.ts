import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { chunkDocument, chunkDocuments } from '../src/engine/chunker.ts';
import { cosineSimilarity, InMemoryVectorStore } from '../src/engine/vectorStore.ts';
import type { ExtractedDocument } from '../src/types/corpus.ts';

describe('chunkDocument', () => {
  it('splits a page into sliding-window chunks with metadata prefix', () => {
    const longText = 'A'.repeat(650);
    const doc: ExtractedDocument = {
      filename: 'NU-OPS-001.pdf',
      docId: 'NU-OPS-001',
      title: 'Opening Handoff',
      status: 'Active',
      pageCount: 1,
      pages: [{ pageNumber: 1, text: longText }],
    };

    const chunks = chunkDocument(doc, { windowSize: 500, overlap: 100, minThreshold: 60 });
    assert.equal(chunks.length, 2);
    assert.equal(chunks[0].id, 'NU-OPS-001-p1-c1');
    assert.ok(chunks[0].text.startsWith('[Document: NU-OPS-001 - Opening Handoff | Page: 1 | Status: Active]\n'));
    assert.equal(chunks[1].id, 'NU-OPS-001-p1-c2');
  });

  it('discards pages shorter than minThreshold', () => {
    const doc: ExtractedDocument = {
      filename: 'NU-OPS-002.pdf',
      docId: 'NU-OPS-002',
      title: 'Short Page',
      status: 'Active',
      pageCount: 1,
      pages: [{ pageNumber: 1, text: 'Too short' }],
    };

    const chunks = chunkDocuments([doc], { minThreshold: 60 });
    assert.equal(chunks.length, 0);
  });
});

describe('cosineSimilarity & InMemoryVectorStore', () => {
  it('computes dot product for unit vectors and throws on dimension mismatch', () => {
    const a = new Float32Array([1, 0, 0]);
    const b = new Float32Array([0, 1, 0]);
    assert.equal(cosineSimilarity(a, a), 1);
    assert.equal(cosineSimilarity(a, b), 0);
    assert.throws(() => cosineSimilarity(a, new Float32Array([1, 0])), /Dimension mismatch/);
  });

  it('returns top-k chunks ordered by similarity', () => {
    const store = new InMemoryVectorStore([
      {
        id: 'c1',
        source: 'a.pdf',
        docId: 'A',
        title: 'Doc A',
        status: 'Active',
        page: 1,
        text: 'alpha',
        vector: new Float32Array([1, 0]),
      },
      {
        id: 'c2',
        source: 'b.pdf',
        docId: 'B',
        title: 'Doc B',
        status: 'Active',
        page: 1,
        text: 'beta',
        vector: new Float32Array([0, 1]),
      },
    ]);

    assert.equal(store.count(), 2);
    const results = store.search(new Float32Array([0.9, 0.1]), 1);
    assert.equal(results.length, 1);
    assert.equal(results[0].chunk.id, 'c1');
    assert.ok(results[0].score > 0.8);
  });
});
