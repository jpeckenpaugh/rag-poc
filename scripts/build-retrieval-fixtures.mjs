// Local-only fixture generator for the offline retrieval evaluation harness.
//
// This script is the ONLY place that downloads/runs the embedding model.
// It regenerates the committed embedding fixtures used by `npm run eval:retrieval`
// and `npm test`; CI and the evaluation/benchmark scripts never import
// @huggingface/transformers or @mlc-ai/web-llm.
//
// Usage:
//   node scripts/build-retrieval-fixtures.mjs
//
// Outputs:
//   public/corpus/precomputed-chunks.json            (primary 21-PDF corpus)
//   fixtures/retrieval/second-corpus-chunks.json     (small second corpus)
//   fixtures/retrieval/query-embeddings.json         (fixed query embeddings)
//   fixtures/retrieval/fixture-manifest.json         (provenance/counts)

import fs from 'fs';
import path from 'path';
import { pipeline } from '@huggingface/transformers';
import { extractTextFromPDF } from '../src/engine/pdfExtractor.ts';
import { chunkDocuments } from '../src/engine/chunker.ts';
import { evaluationQueries } from '../src/data/evaluationQueries.ts';

const config = JSON.parse(fs.readFileSync('config/default.json', 'utf8'));
const chunkOptions = config.chunking;
const modelId = config.models.embedding;
const SECONDARY_DIR = 'fixtures/retrieval';

async function embedTexts(extractor, texts, batchSize = 32) {
  const vectors = [];
  for (let i = 0; i < texts.length; i += batchSize) {
    const batch = texts.slice(i, i + batchSize);
    const output = await extractor(batch, { pooling: 'mean', normalize: true });
    for (let j = 0; j < batch.length; j++) {
      vectors.push(Array.from(output[j].data));
    }
  }
  return vectors;
}

async function main() {
  const manifest = JSON.parse(fs.readFileSync('public/corpus/manifest.json', 'utf8'));
  const primaryDocs = [];
  for (const item of manifest) {
    const buf = fs.readFileSync(path.resolve(`public/corpus/${item.filename}`));
    primaryDocs.push(
      await extractTextFromPDF(new Uint8Array(buf), {
        docId: item.id,
        title: item.title,
        status: item.status,
        filename: item.filename,
      })
    );
  }
  const primaryChunks = chunkDocuments(primaryDocs, chunkOptions);

  const secondDocs = JSON.parse(fs.readFileSync(`${SECONDARY_DIR}/second-corpus.json`, 'utf8'));
  const secondChunks = chunkDocuments(secondDocs, chunkOptions);

  const thirdDocs = JSON.parse(fs.readFileSync(`${SECONDARY_DIR}/third-corpus.json`, 'utf8'));
  const thirdChunks = chunkDocuments(thirdDocs, chunkOptions);

  const secondQueries = JSON.parse(
    fs.readFileSync(`${SECONDARY_DIR}/second-corpus-queries.json`, 'utf8')
  );
  const thirdQueries = JSON.parse(
    fs.readFileSync(`${SECONDARY_DIR}/third-corpus-queries.json`, 'utf8')
  );
  const allQueries = [
    ...evaluationQueries.map((q) => ({ id: q.id, query: q.query })),
    ...secondQueries.map((q) => ({ id: q.id, query: q.query })),
    ...thirdQueries.map((q) => ({ id: q.id, query: q.query })),
  ];

  console.log(`Loading embedding model ${modelId} (local fixture generation only)...`);
  const extractor = await pipeline('feature-extraction', modelId);

  console.log(`Embedding ${primaryChunks.length} primary chunks...`);
  const primaryVectors = await embedTexts(
    extractor,
    primaryChunks.map((c) => c.text)
  );
  const primaryRecords = primaryChunks.map((chunk, i) => ({
    id: chunk.id,
    source: chunk.source,
    docId: chunk.docId,
    title: chunk.title,
    status: chunk.status,
    page: chunk.page,
    text: chunk.text,
    vector: primaryVectors[i],
  }));
  fs.writeFileSync(
    'public/corpus/precomputed-chunks.json',
    JSON.stringify(primaryRecords)
  );

  console.log(`Embedding ${secondChunks.length} second-corpus chunks...`);
  const secondVectors = await embedTexts(
    extractor,
    secondChunks.map((c) => c.text)
  );
  const secondRecords = secondChunks.map((chunk, i) => ({
    id: chunk.id,
    source: chunk.source,
    docId: chunk.docId,
    title: chunk.title,
    status: chunk.status,
    page: chunk.page,
    text: chunk.text,
    vector: secondVectors[i],
  }));
  fs.writeFileSync(
    `${SECONDARY_DIR}/second-corpus-chunks.json`,
    JSON.stringify(secondRecords)
  );

  console.log(`Embedding ${thirdChunks.length} third-corpus chunks...`);
  const thirdVectors = await embedTexts(
    extractor,
    thirdChunks.map((c) => c.text)
  );
  const thirdRecords = thirdChunks.map((chunk, i) => ({
    id: chunk.id,
    source: chunk.source,
    docId: chunk.docId,
    title: chunk.title,
    status: chunk.status,
    page: chunk.page,
    text: chunk.text,
    vector: thirdVectors[i],
  }));
  fs.writeFileSync(
    `${SECONDARY_DIR}/third-corpus-chunks.json`,
    JSON.stringify(thirdRecords)
  );

  console.log(`Embedding ${allQueries.length} fixed evaluation queries...`);
  const queryVectors = await embedTexts(
    extractor,
    allQueries.map((q) => q.query)
  );
  const queryMap = {};
  allQueries.forEach((q, i) => {
    queryMap[q.id] = queryVectors[i];
  });
  fs.writeFileSync(
    `${SECONDARY_DIR}/query-embeddings.json`,
    JSON.stringify({
      model: modelId,
      dimensions: queryVectors[0].length,
      note: 'Committed query vectors generated by scripts/build-retrieval-fixtures.mjs. The eval/test harness loads this file and never downloads a model.',
      vectors: queryMap,
    })
  );

  fs.writeFileSync(
    `${SECONDARY_DIR}/fixture-manifest.json`,
    JSON.stringify(
      {
        generator: 'scripts/build-retrieval-fixtures.mjs',
        embeddingModel: modelId,
        dimensions: queryVectors[0].length,
        chunking: chunkOptions,
        vectorNormalization: 'unit L2 (mean pooling)',
        primaryCorpus: {
          documents: manifest.length,
          chunks: primaryRecords.length,
          embeddings: 'public/corpus/precomputed-chunks.json',
        },
        secondCorpus: {
          documents: secondDocs.length,
          chunks: secondRecords.length,
          source: `${SECONDARY_DIR}/second-corpus.json`,
          embeddings: `${SECONDARY_DIR}/second-corpus-chunks.json`,
        },
        thirdCorpus: {
          documents: thirdDocs.length,
          chunks: thirdRecords.length,
          source: `${SECONDARY_DIR}/third-corpus.json`,
          embeddings: `${SECONDARY_DIR}/third-corpus-chunks.json`,
        },
        queryEmbeddings: {
          file: `${SECONDARY_DIR}/query-embeddings.json`,
          count: allQueries.length,
        },
      },
      null,
      2
    ) + '\n'
  );

  console.log('Wrote retrieval fixtures:');
  console.log(`- primary chunks: ${primaryRecords.length}`);
  console.log(`- second-corpus chunks: ${secondRecords.length}`);
  console.log(`- third-corpus chunks: ${thirdRecords.length}`);
  console.log(`- query vectors: ${allQueries.length}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
