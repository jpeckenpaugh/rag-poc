// Retrieval-only latency benchmark for InMemoryVectorStore.search.
//
// - Reads config/default.json (topK, similarityThreshold, chunking, embedding model).
// - Uses committed query vectors (cached embeddings) and committed primary chunk vectors.
// - Synthesizes larger stores by deterministically repeating embedded chunks, so only
//   the linear search cost changes with N.
// - Runs in Node with WebGPU/generation unavailable; never imports webLLM/embeddings,
//   never downloads models, never persists queries or writes user data.
//
// Usage: node scripts/bench-search.mjs [--out path] [--reps N]

import fs from 'fs';
import os from 'os';
import path from 'path';
import { performance } from 'perf_hooks';
import { fileURLToPath, pathToFileURL } from 'url';
import { InMemoryVectorStore } from '../src/engine/vectorStore.ts';
import { evaluationQueries } from '../src/data/evaluationQueries.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const SIZES = [367, 1000, 5000, 10000, 25000, 50000];
const DEFAULT_REPS = 25;
const WARMUP_SEARCHES = 30;

function readJson(relPath) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, relPath), 'utf8'));
}

function percentile(sorted, p) {
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index];
}

function buildStore(baseRecords, size) {
  const chunks = new Array(size);
  for (let i = 0; i < size; i++) {
    const base = baseRecords[i % baseRecords.length];
    const suffix = i < baseRecords.length ? '' : `-synth-${i}`;
    chunks[i] = {
      id: `${base.id}${suffix}`,
      source: base.source,
      docId: base.docId,
      title: base.title,
      status: base.status,
      page: base.page,
      text: base.text,
      vector: i < baseRecords.length ? new Float32Array(base.vector) : new Float32Array(base.vector),
    };
  }
  return new InMemoryVectorStore(chunks);
}

export function runBenchmark({ reps = DEFAULT_REPS, sizes = SIZES } = {}) {
  const config = readJson('config/default.json');
  const topK = config.retrieval.topK;
  const threshold = config.retrieval.similarityThreshold;
  const baseRecords = readJson('public/corpus/precomputed-chunks.json');
  const queryFixture = readJson('fixtures/retrieval/query-embeddings.json');
  const queries = evaluationQueries.map((q) => ({
    id: q.id,
    vector: new Float32Array(queryFixture.vectors[q.id]),
  }));
  if (queries.some((q) => q.vector.length !== baseRecords[0].vector.length)) {
    throw new Error('Query vector dimensions do not match corpus vectors');
  }

  const results = [];
  let sink = 0;
  for (const size of sizes) {
    const store = buildStore(baseRecords, size);
    const dimensions = baseRecords[0].vector.length;

    // Warmup (JIT + cache): cycle fixed queries.
    for (let w = 0; w < WARMUP_SEARCHES; w++) {
      const q = queries[w % queries.length];
      sink += store.search(q.vector, topK, threshold).length;
    }

    const samplesMs = [];
    for (let r = 0; r < reps; r++) {
      for (const query of queries) {
        const start = performance.now();
        const found = store.search(query.vector, topK, threshold);
        const elapsed = performance.now() - start;
        sink += found.length;
        samplesMs.push(elapsed);
      }
    }

    const sorted = [...samplesMs].sort((a, b) => a - b);
    const mean = samplesMs.reduce((a, b) => a + b, 0) / samplesMs.length;
    results.push({
      chunks: size,
      vectorDimensions: dimensions,
      vectorMemoryBytes: size * dimensions * 4,
      samples: samplesMs.length,
      p50Ms: Number(percentile(sorted, 50).toFixed(4)),
      p95Ms: Number(percentile(sorted, 95).toFixed(4)),
      meanMs: Number(mean.toFixed(4)),
      minMs: Number(sorted[0].toFixed(4)),
      maxMs: Number(sorted[sorted.length - 1].toFixed(4)),
    });
    console.log(
      `N=${size.toString().padStart(5)} samples=${samplesMs.length} p50=${results[results.length - 1].p50Ms}ms p95=${results[results.length - 1].p95Ms}ms`
    );
  }
  globalThis.__ragBenchSink = sink;

  const cpus = os.cpus();
  return {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    config: {
      embeddingModel: config.models.embedding,
      chunking: config.chunking,
      topK,
      similarityThreshold: threshold,
      vectorDimensions: baseRecords[0].vector.length,
    },
    workload: {
      corpus: 'northstar-21-pdf committed vectors (367 real chunks) + deterministic synthetic repeats for larger N',
      fixedQueryCount: queries.length,
      queryIds: queries.map((q) => q.id),
      queryEmbeddings: 'fixtures/retrieval/query-embeddings.json (cached; embedding time excluded)',
      warmupSearchesPerSize: WARMUP_SEARCHES,
      repsPerQuery: reps,
      timedOperation: 'InMemoryVectorStore.search(queryVector, topK, threshold)',
      percentileMethod: 'nearest-rank on sorted per-search samples',
    },
    device: {
      runtime: `Node ${process.version}`,
      platform: os.platform(),
      arch: os.arch(),
      osRelease: os.release(),
      cpuModel: cpus[0]?.model ?? 'unknown',
      cpuCount: cpus.length,
      totalMemoryMB: Math.round(os.totalmem() / (1024 * 1024)),
      webgpu: 'disabled/unavailable (Node retrieval-only path; navigator.gpu not present, no generation or embedding model loaded)',
    },
    results,
  };
}

function formatSummary(report) {
  const lines = [];
  lines.push('Retrieval-only linear search benchmark (WebGPU disabled; cached embeddings)');
  lines.push(
    `device: ${report.device.cpuModel} (${report.device.cpuCount} CPUs, ${report.device.totalMemoryMB} MB) · ${report.device.runtime}`
  );
  lines.push(
    `model=${report.config.embeddingModel} dims=${report.config.vectorDimensions} k=${report.config.topK} threshold=${report.config.similarityThreshold} queries=${report.workload.fixedQueryCount} reps=${report.workload.repsPerQuery}`
  );
  lines.push('chunks | samples | p50 ms | p95 ms | mean ms | max ms');
  for (const r of report.results) {
    lines.push(
      `${String(r.chunks).padStart(6)} | ${String(r.samples).padStart(7)} | ${r.p50Ms.toFixed(4).padStart(6)} | ${r.p95Ms.toFixed(4).padStart(6)} | ${r.meanMs.toFixed(4).padStart(7)} | ${r.maxMs.toFixed(4).padStart(6)}`
    );
  }
  return lines.join('\n');
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  const args = process.argv.slice(2);
  const outIndex = args.indexOf('--out');
  const outPath = outIndex >= 0 ? args[outIndex + 1] : null;
  const repsIndex = args.indexOf('--reps');
  const reps = repsIndex >= 0 ? Number(args[repsIndex + 1]) : DEFAULT_REPS;

  const report = runBenchmark({ reps });
  console.log('');
  console.log(formatSummary(report));
  if (outPath) {
    fs.writeFileSync(path.resolve(ROOT, outPath), JSON.stringify(report, null, 2) + '\n');
    console.log(`\nWrote ${outPath}`);
  }
}
