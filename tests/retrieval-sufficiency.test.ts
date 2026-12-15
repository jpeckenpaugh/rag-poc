import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  BM25Index,
  reciprocalRankFusion,
  assessEvidenceSufficiency,
} from '../src/engine/retrieval.ts';
import type { ChunkRecord } from '../src/types/corpus.ts';

function makeChunk(id: string, text: string): ChunkRecord {
  return {
    id,
    docId: 'NU-OPS-001',
    title: 'Northstar Operations',
    source: 'northstar.pdf',
    page: 1,
    text,
  };
}

describe('BM25Index and reciprocalRankFusion', () => {
  it('ranks exact keyword matches higher in BM25 with stable tie-breaking', () => {
    const chunks = [
      makeChunk('c-2', 'Pediatric triage protocol requires vital signs check.'),
      makeChunk('c-1', 'Triage protocol for urgent care intake.'),
      makeChunk('c-3', 'Billing and insurance verification guidelines.'),
    ];

    const bm25 = new BM25Index(chunks);
    const results = bm25.search('pediatric triage', 3);

    assert.equal(results.length, 2);
    assert.equal(results[0].chunk.id, 'c-2');
    assert.equal(results[1].chunk.id, 'c-1');
  });

  it('fuses dense and BM25 rankings via RRF and preserves component ranks', () => {
    const c1 = makeChunk('c-1', 'Alpha beta gamma');
    const c2 = makeChunk('c-2', 'Beta delta epsilon');
    const c3 = makeChunk('c-3', 'Zeta eta theta');

    const dense = [
      { chunk: c1, score: 0.72 },
      { chunk: c2, score: 0.65 },
    ];
    const bm25 = [
      { chunk: c2, score: 3.1 },
      { chunk: c3, score: 1.8 },
    ];

    const fused = reciprocalRankFusion(dense, bm25, 60, 3);
    assert.equal(fused.length, 3);
    // c-2 appears in both lists (rank 2 dense + rank 1 bm25) so it should rank first
    assert.equal(fused[0].chunk.id, 'c-2');
    assert.equal(fused[0].denseRank, 2);
    assert.equal(fused[0].bm25Rank, 1);
    assert.ok(fused[0].score > fused[1].score);
  });
});

describe('assessEvidenceSufficiency', () => {
  it('abstains when no candidates are returned', () => {
    const result = assessEvidenceSufficiency('What is the CEO salary?', [], { mode: 'dense' });
    assert.equal(result.sufficient, false);
    assert.equal(result.signals.candidateCount, 0);
  });

  it('abstains on unsupported queries with low similarity or low lexical agreement', () => {
    const chunk = makeChunk('c-1', 'Clinic hours are 8am to 8pm Monday through Friday.');
    const result = assessEvidenceSufficiency(
      'What is the cryptocurrency staking policy?',
      [{ chunk, score: 0.18 }],
      { mode: 'dense' }
    );
    assert.equal(result.sufficient, false);
    assert.ok(result.reason.includes('below the evidence sufficiency floor'));
  });

  it('abstains on moderate similarity when lexical overlap is too low', () => {
    const chunk = makeChunk('c-1', 'Clinic hours are 8am to 8pm Monday through Friday.');
    const result = assessEvidenceSufficiency(
      'What is the helicopter landing pad weight limit?',
      [{ chunk, score: 0.32 }],
      { mode: 'dense' }
    );
    assert.equal(result.sufficient, false);
    assert.ok(result.reason.includes('low keyword agreement'));
  });

  it('accepts supported queries with strong similarity and keyword agreement', () => {
    const chunk = makeChunk('c-1', 'Clinic hours are 8am to 8pm Monday through Friday.');
    const result = assessEvidenceSufficiency(
      'What are the clinic hours?',
      [{ chunk, score: 0.62 }],
      { mode: 'dense' }
    );
    assert.equal(result.sufficient, true);
    assert.ok(result.signals.lexicalOverlap >= 0.5);
  });
});
