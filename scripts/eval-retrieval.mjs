// Deterministic offline retrieval evaluation.
//
// - Reads config/default.json (chunking, topK, similarityThreshold, embedding model).
// - Rebuilds chunks with the real runtime chunker for both corpora and verifies
//   them against committed fixture text, then attaches committed embeddings.
// - Runs the real InMemoryVectorStore.search and promptAssembler/fallback code.
// - Never imports webLLM.ts, embeddings.ts, or @huggingface/transformers, and never
//   touches the network or browser storage. No model downloads.
//
// CLI: node scripts/eval-retrieval.mjs [--json]

import fs from 'fs';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { extractTextFromPDF } from '../src/engine/pdfExtractor.ts';
import { chunkDocuments } from '../src/engine/chunker.ts';
import { InMemoryVectorStore } from '../src/engine/vectorStore.ts';
import { assemblePrompt } from '../src/engine/promptAssembler.ts';
import { evaluationQueries } from '../src/data/evaluationQueries.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SECONDARY_DIR = path.join(ROOT, 'fixtures/retrieval');

function readJson(relPath) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, relPath), 'utf8'));
}

export function loadConfig() {
  return readJson('config/default.json');
}

function attachVectors(chunks, fixtureRecords, label) {
  if (chunks.length !== fixtureRecords.length) {
    throw new Error(
      `${label}: runtime chunker produced ${chunks.length} chunks but fixture has ${fixtureRecords.length}`
    );
  }
  const byId = new Map(fixtureRecords.map((r) => [r.id, r]));
  for (const chunk of chunks) {
    const record = byId.get(chunk.id);
    if (!record) throw new Error(`${label}: missing embedding fixture for ${chunk.id}`);
    if (record.text !== chunk.text) {
      throw new Error(`${label}: fixture text mismatch for ${chunk.id}`);
    }
    if (!Array.isArray(record.vector) || record.vector.length === 0) {
      throw new Error(`${label}: missing vector for ${chunk.id}`);
    }
    chunk.vector = new Float32Array(record.vector);
  }
  return chunks;
}

async function loadPrimaryChunks(config) {
  const manifest = readJson('public/corpus/manifest.json');
  const docs = [];
  for (const item of manifest) {
    const buf = fs.readFileSync(path.join(ROOT, 'public/corpus', item.filename));
    docs.push(
      await extractTextFromPDF(new Uint8Array(buf), {
        docId: item.id,
        title: item.title,
        status: item.status,
        filename: item.filename,
      })
    );
  }
  const runtimeChunks = chunkDocuments(docs, config.chunking);
  const fixture = readJson('public/corpus/precomputed-chunks.json');
  return {
    id: 'northstar-21-pdf',
    documents: manifest.length,
    chunks: attachVectors(runtimeChunks, fixture, 'primary'),
  };
}

function loadSecondaryChunks(config) {
  const docs = readJson('fixtures/retrieval/second-corpus.json');
  const runtimeChunks = chunkDocuments(docs, config.chunking);
  const fixture = readJson('fixtures/retrieval/second-corpus-chunks.json');
  return {
    id: 'cedar-valley-library',
    documents: docs.length,
    chunks: attachVectors(runtimeChunks, fixture, 'second-corpus'),
  };
}

function loadThirdChunks(config) {
  const docs = readJson('fixtures/retrieval/third-corpus.json');
  const runtimeChunks = chunkDocuments(docs, config.chunking);
  const fixture = readJson('fixtures/retrieval/third-corpus-chunks.json');
  return {
    id: 'standards-rfc-nist',
    documents: docs.length,
    chunks: attachVectors(runtimeChunks, fixture, 'third-corpus'),
  };
}

function loadQueryVectors(config) {
  const fixture = readJson('fixtures/retrieval/query-embeddings.json');
  if (fixture.model !== config.models.embedding) {
    throw new Error(
      `Query embedding model ${fixture.model} does not match config model ${config.models.embedding}`
    );
  }
  if (fixture.dimensions !== 384) {
    throw new Error(`Unexpected query embedding dimensions: ${fixture.dimensions}`);
  }
  return fixture;
}

function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index];
}

export function evaluateCorpus({ corpus, queries, queryVectors, config }) {
  const store = new InMemoryVectorStore(corpus.chunks);
  const topK = config.retrieval.topK;
  const threshold = config.retrieval.similarityThreshold;

  const answerableRows = [];
  const unsupportedRows = [];

  for (const query of queries) {
    const rawVector = queryVectors[query.id];
    if (!rawVector) throw new Error(`Missing committed query vector for ${query.id}`);
    const vector = new Float32Array(rawVector);
    const results = store.search(vector, topK, threshold);
    const retrievedIds = results.map((r) => r.chunk.id);
    const rawTop = store.search(vector, 1, -Infinity)[0];
    const top1Score = rawTop ? Number(rawTop.score.toFixed(6)) : null;
    const top1ChunkId = rawTop ? rawTop.chunk.id : null;
    const prompt = assemblePrompt(query.query, results, { similarityThreshold: threshold });

    if (query.type === 'answerable') {
      const expected = query.expectedEvidenceIds ?? [];
      if (expected.length === 0) {
        throw new Error(`${query.id}: answerable query is missing expectedEvidenceIds`);
      }
      const retrievedSet = new Set(retrievedIds);
      const retrievedExpected = expected.filter((id) => retrievedSet.has(id));
      const expectedSet = new Set(expected);
      const firstRelevantIdx = retrievedIds.findIndex((id) => expectedSet.has(id));
      const reciprocalRank = firstRelevantIdx >= 0 ? 1 / (firstRelevantIdx + 1) : 0;
      answerableRows.push({
        id: query.id,
        query: query.query,
        expectedEvidenceIds: expected,
        retrievedIds,
        retrievedExpectedIds: retrievedExpected,
        hitAtK: retrievedExpected.length > 0,
        evidenceRecallAtK: retrievedExpected.length / expected.length,
        reciprocalRank: Number(reciprocalRank.toFixed(4)),
        top1Score,
        top1ChunkId,
        promptHasRelevantContext: prompt.hasRelevantContext,
      });
    } else {
      unsupportedRows.push({
        id: query.id,
        query: query.query,
        expectedEvidenceIds: [],
        retrievedIds,
        returnedCount: retrievedIds.length,
        thresholdPassed: results.length > 0,
        abstainedAtRetrievalLevel: results.length === 0,
        top1Score,
        top1ChunkId,
        promptHasRelevantContext: prompt.hasRelevantContext,
      });
    }
  }

  const answerableCount = answerableRows.length;
  const queryHitRateAtK =
    answerableCount === 0
      ? 0
      : answerableRows.filter((r) => r.hitAtK).length / answerableCount;
  const meanEvidenceRecallAtK =
    answerableCount === 0
      ? 0
      : answerableRows.reduce((sum, r) => sum + r.evidenceRecallAtK, 0) / answerableCount;
  const mrr =
    answerableCount === 0
      ? 0
      : answerableRows.reduce((sum, r) => sum + r.reciprocalRank, 0) / answerableCount;
  const totalExpected = answerableRows.reduce((sum, r) => sum + r.expectedEvidenceIds.length, 0);
  const totalRetrievedExpected = answerableRows.reduce(
    (sum, r) => sum + r.retrievedExpectedIds.length,
    0
  );

  return {
    id: corpus.id,
    documents: corpus.documents,
    chunks: corpus.chunks.length,
    k: topK,
    threshold,
    answerable: {
      queryCount: answerableCount,
      queryHitRateAtK: Number(queryHitRateAtK.toFixed(4)),
      evidenceRecallAtK: Number((totalExpected === 0 ? 0 : totalRetrievedExpected / totalExpected).toFixed(4)),
      meanEvidenceRecallAtK: Number(meanEvidenceRecallAtK.toFixed(4)),
      mrr: Number(mrr.toFixed(4)),
      totalExpectedEvidenceIds: totalExpected,
      totalRetrievedExpectedEvidenceIds: totalRetrievedExpected,
      perQuery: answerableRows,
    },
    unsupported: {
      queryCount: unsupportedRows.length,
      returnedNonEmptyCount: unsupportedRows.filter((r) => r.returnedCount > 0).length,
      retrievalAbstentionRate: Number(
        (unsupportedRows.length === 0
          ? 0
          : unsupportedRows.filter((r) => r.abstainedAtRetrievalLevel).length / unsupportedRows.length
        ).toFixed(4)
      ),
      promptHasRelevantContextCount: unsupportedRows.filter((r) => r.promptHasRelevantContext).length,
      meanTop1Score: Number(
        (unsupportedRows.reduce((sum, r) => sum + (r.top1Score ?? 0), 0) /
          Math.max(1, unsupportedRows.length)
        ).toFixed(4)
      ),
      perQuery: unsupportedRows,
    },
  };
}

export async function runEvaluation() {
  const config = loadConfig();
  const primary = await loadPrimaryChunks(config);
  const secondary = loadSecondaryChunks(config);
  const tertiary = loadThirdChunks(config);
  const queryFixture = loadQueryVectors(config);
  const secondQueries = readJson('fixtures/retrieval/second-corpus-queries.json');
  const thirdQueries = readJson('fixtures/retrieval/third-corpus-queries.json');

  // Fixture validity: every expected evidence ID must exist in its corpus.
  const corpusQueries = [
    [primary, evaluationQueries],
    [secondary, secondQueries],
    [tertiary, thirdQueries],
  ];
  for (const [corpus, queries] of corpusQueries) {
    const ids = new Set(corpus.chunks.map((c) => c.id));
    for (const query of queries) {
      for (const id of query.expectedEvidenceIds ?? []) {
        if (!ids.has(id)) {
          throw new Error(`${query.id}: expected evidence ID ${id} not found in ${corpus.id}`);
        }
      }
    }
  }

  const primaryResult = evaluateCorpus({
    corpus: primary,
    queries: evaluationQueries,
    queryVectors: queryFixture.vectors,
    config,
  });
  const secondaryResult = evaluateCorpus({
    corpus: secondary,
    queries: secondQueries,
    queryVectors: queryFixture.vectors,
    config,
  });
  const tertiaryResult = evaluateCorpus({
    corpus: tertiary,
    queries: thirdQueries,
    queryVectors: queryFixture.vectors,
    config,
  });

  return {
    schemaVersion: 1,
    config: {
      embeddingModel: config.models.embedding,
      chunking: config.chunking,
      topK: config.retrieval.topK,
      similarityThreshold: config.retrieval.similarityThreshold,
    },
    queryEmbeddings: {
      file: 'fixtures/retrieval/query-embeddings.json',
      model: queryFixture.model,
      dimensions: queryFixture.dimensions,
      count: Object.keys(queryFixture.vectors).length,
    },
    datasets: {
      primary: primaryResult,
      secondary: secondaryResult,
      tertiary: tertiaryResult,
    },
    notes: {
      retrievalAbstention:
        'At the configured similarityThreshold, an unsupported query abstains at retrieval level only when no chunk scores at or above the threshold. If chunks are returned, assemblePrompt reports hasRelevantContext=true and the LLM guardrail or retrieval fallback handles refusal.',
      metrics:
        'queryHitRateAtK = fraction of answerable queries with at least one expected evidence ID in top-k; evidenceRecallAtK = retrieved expected evidence IDs / all expected evidence IDs.',
    },
  };
}

function formatSummary(report) {
  const lines = [];
  lines.push('Offline retrieval evaluation (config/default.json)');
  lines.push(
    `model=${report.config.embeddingModel} k=${report.config.topK} threshold=${report.config.similarityThreshold}`
  );
  for (const key of ['primary', 'secondary', 'tertiary']) {
    const d = report.datasets[key];
    lines.push('');
    lines.push(
      `[${d.id}] docs=${d.documents} chunks=${d.chunks} k=${d.k} threshold=${d.threshold}`
    );
    lines.push(
      `  answerable (${d.answerable.queryCount}): queryHitRate@${d.k}=${d.answerable.queryHitRateAtK} evidenceRecall@${d.k}=${d.answerable.evidenceRecallAtK} (${d.answerable.totalRetrievedExpectedEvidenceIds}/${d.answerable.totalExpectedEvidenceIds}) mrr=${d.answerable.mrr}`
    );
    for (const row of d.answerable.perQuery) {
      lines.push(
        `    ${row.id} ${row.hitAtK ? 'HIT ' : 'MISS'} hits=${row.retrievedExpectedIds.join(',') || '-'} expected=${row.expectedEvidenceIds.join(',')} top1=${row.top1Score}`
      );
    }
    lines.push(
      `  unsupported (${d.unsupported.queryCount}): retrievalAbstentionRate=${d.unsupported.retrievalAbstentionRate} returnedNonEmpty=${d.unsupported.returnedNonEmptyCount}/${d.unsupported.queryCount} promptHasRelevantContext=${d.unsupported.promptHasRelevantContextCount}/${d.unsupported.queryCount} meanTop1=${d.unsupported.meanTop1Score}`
    );
    for (const row of d.unsupported.perQuery) {
      lines.push(
        `    ${row.id} returned=${row.returnedCount} abstained=${row.abstainedAtRetrievalLevel} top1=${row.top1Score} top1Chunk=${row.top1ChunkId}`
      );
    }
  }
  return lines.join('\n');
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  runEvaluation()
    .then((report) => {
      if (process.argv.includes('--json')) {
        console.log(JSON.stringify(report, null, 2));
      } else {
        console.log(formatSummary(report));
      }
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
