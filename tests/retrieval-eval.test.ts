import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, runEvaluation } from '../scripts/eval-retrieval.mjs';
import { InMemoryVectorStore } from '../src/engine/vectorStore.ts';
import {
  assemblePrompt,
  formatRetrievalFallback,
  STRICT_REFUSAL_MESSAGE,
} from '../src/engine/promptAssembler.ts';
import { checkWebGPUSupport } from '../src/engine/gpuCheck.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

let reportPromise: ReturnType<typeof runEvaluation> | null = null;
function getReport() {
  if (!reportPromise) reportPromise = runEvaluation();
  return reportPromise;
}

const sampleChunk = {
  id: 'NU-OPS-002-p2-c6',
  source: 'NU-OPS-002.pdf',
  docId: 'NU-OPS-002',
  title: 'Site Opening and Closing Checklist',
  status: 'current',
  page: 2,
  text: '[Document: NU-OPS-002 - Site Opening and Closing Checklist | Page: 2 | Status: current]\nRecord the date, site, scheduled opening handoff time, and completing role.',
  vector: new Float32Array([1, 0]),
};

describe('offline retrieval evaluation fixtures and config', () => {
  it('uses config/default.json and runtime chunks for both corpora', async () => {
    const config = loadConfig();
    assert.equal(config.retrieval.topK, 5);
    assert.equal(config.retrieval.similarityThreshold, 0.05);

    const report = await getReport();
    assert.equal(report.datasets.primary.documents, 21);
    assert.equal(report.datasets.primary.chunks, 367);
    assert.equal(report.datasets.primary.k, config.retrieval.topK);
    assert.equal(report.datasets.primary.threshold, config.retrieval.similarityThreshold);

    assert.equal(report.datasets.secondary.documents, 5);
    assert.equal(report.datasets.secondary.chunks, 10);
    assert.equal(report.datasets.secondary.k, config.retrieval.topK);
    assert.equal(report.datasets.secondary.threshold, config.retrieval.similarityThreshold);

    assert.equal(report.datasets.tertiary.documents, 10);
    assert.equal(report.datasets.tertiary.chunks, 20);
    assert.equal(report.datasets.tertiary.answerable.queryCount, 28);
    assert.equal(report.datasets.tertiary.unsupported.queryCount, 14);

    assert.equal(report.config.embeddingModel, config.models.embedding);
    assert.equal(report.queryEmbeddings.model, config.models.embedding);
    assert.equal(report.queryEmbeddings.dimensions, 384);
    assert.equal(report.queryEmbeddings.count, 70);
  });

  it('checks expected evidence IDs for the labeled second corpus', async () => {
    const report = await getReport();
    const secondary = report.datasets.secondary.answerable;
    assert.equal(secondary.queryCount, 8);
    assert.equal(secondary.queryHitRateAtK, 1);
    assert.equal(secondary.evidenceRecallAtK, 1);
    for (const row of secondary.perQuery) {
      assert.ok(row.expectedEvidenceIds.length > 0, `${row.id} should label evidence`);
      assert.deepEqual(row.retrievedExpectedIds, row.expectedEvidenceIds, `${row.id} evidence IDs`);
    }
  });

  it('checks primary corpus expected evidence IDs and baseline Recall@5', async () => {
    const report = await getReport();
    const primary = report.datasets.primary.answerable;
    assert.equal(primary.queryCount, 10);
    assert.equal(primary.totalExpectedEvidenceIds, 15);
    assert.equal(primary.totalRetrievedExpectedEvidenceIds, 10);
    assert.equal(primary.queryHitRateAtK, 0.8);
    assert.equal(primary.evidenceRecallAtK, 0.6667);

    const expectedHits: Record<string, string[]> = {
      'Q-001': ['NU-OPS-002-p2-c6'],
      'Q-002': ['NU-OPS-004-p1-c4', 'NU-OPS-004-p1-c5'],
      'Q-003': ['NU-OPS-016-p1-c1'],
      'Q-004': ['NU-OPS-005-p2-c7'],
      'Q-005': ['NU-OPS-006-p2-c11'],
      'Q-006': [],
      'Q-007': ['NU-OPS-009-p2-c7'],
      'Q-008': ['NU-OPS-013-p2-c9', 'NU-OPS-013-p2-c10'],
      'Q-009': [],
      'Q-010': ['NU-OPS-019-p2-c10'],
    };
    const byId = new Map(primary.perQuery.map((r) => [r.id, r]));
    for (const [id, expected] of Object.entries(expectedHits)) {
      const row = byId.get(id);
      assert.ok(row, `missing primary query ${id}`);
      assert.deepEqual(row.retrievedExpectedIds, expected, `${id} expected evidence IDs`);
    }
  });

  it('reports unsupported-query retrieval behavior at the configured threshold', async () => {
    const report = await getReport();
    for (const key of ['primary', 'secondary']) {
      const unsupported = report.datasets[key].unsupported;
      assert.equal(unsupported.queryCount, 5);
      // Threshold 0.05 does not abstain at retrieval level; refusal is left to the
      // prompt/LLM guardrail or retrieval fallback once chunks are returned.
      assert.equal(unsupported.retrievalAbstentionRate, 0);
      assert.equal(unsupported.returnedNonEmptyCount, 5);
      assert.equal(unsupported.promptHasRelevantContextCount, 5);
      for (const row of unsupported.perQuery) {
        assert.equal(row.returnedCount, 5);
        assert.equal(row.abstainedAtRetrievalLevel, false);
        assert.equal(row.promptHasRelevantContext, true);
      }
    }
  });
});

describe('threshold consistency and retrieval-only fallback', () => {
  it('uses the config threshold (0.05) as the vector store and prompt defaults', () => {
    const config = loadConfig();
    const store = new InMemoryVectorStore([
      { ...sampleChunk, id: 'low', vector: new Float32Array([0.1, 0]) },
      { ...sampleChunk, id: 'too-low', vector: new Float32Array([0.01, 0]) },
    ]);
    const results = store.search(new Float32Array([1, 0]), 5);
    assert.deepEqual(
      results.map((r) => r.chunk.id),
      ['low']
    );

    const queryVector = new Float32Array([1, 0]);
    const grounded = store.search(queryVector, 5, config.retrieval.similarityThreshold);
    assert.equal(grounded.length, 1);
    const prompt = assemblePrompt('What should be recorded at opening handoff?', grounded);
    assert.equal(prompt.hasRelevantContext, true);
    assert.equal(prompt.includedChunks.length, 1);

    const emptyPrompt = assemblePrompt('Out of scope question', []);
    assert.equal(emptyPrompt.hasRelevantContext, false);
    assert.match(emptyPrompt.userPrompt, /No relevant excerpts found/);
  });

  it('returns ranked citations in retrieval-only mode when WebGPU is unavailable', async () => {
    const config = loadConfig();
    const gpu = await checkWebGPUSupport();
    assert.equal(gpu.supported, false);

    const matches = [{ chunk: sampleChunk, score: 0.55 }];
    const prompt = assemblePrompt(
      'What information should I record for a routine site opening handoff?',
      matches,
      { similarityThreshold: config.retrieval.similarityThreshold }
    );
    assert.equal(prompt.hasRelevantContext, true);
    assert.equal(prompt.includedChunks.length, 1);
    assert.match(prompt.fullPrompt, /NU-OPS-002/);

    const fallback = formatRetrievalFallback(
      'What information should I record for a routine site opening handoff?',
      matches,
      gpu.reason
    );
    assert.match(fallback, /Semantic Retrieval Mode \(WebGPU Generation Unavailable\)/);
    assert.match(fallback, /NU-OPS-002/);
    assert.match(fallback, /LLM in-browser generation was not executed/);

    const refusal = formatRetrievalFallback('Unanswered question', [], gpu.reason);
    assert.ok(refusal.includes(STRICT_REFUSAL_MESSAGE));
  });

  it('keeps eval/benchmark harnesses offline and free of generation-model imports', () => {
    for (const rel of ['scripts/eval-retrieval.mjs', 'scripts/bench-search.mjs']) {
      const source = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      const code = source
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '');
      assert.doesNotMatch(code, /@mlc-ai\/web-llm|@huggingface\/transformers|webLLM|CreateMLCEngine/);
      assert.doesNotMatch(code, /\bfetch\s*\(/);
      assert.doesNotMatch(code, /sessionStorage|localStorage|indexedDB/);
    }
  });
});
