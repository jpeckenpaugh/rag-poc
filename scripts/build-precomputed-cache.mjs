// Local-only generator for the primary Northstar precomputed embedding cache.
// Uses the same runtime extractor/chunker as the app and offline eval harness
// so chunk IDs and chunk text stay in sync (no sentence-boundary chunker fork).
// Requires downloading the embedding model once locally; never run in CI.
//
// Usage: node scripts/build-precomputed-cache.mjs

import fs from 'fs';
import path from 'path';
import { pipeline } from '@huggingface/transformers';
import { extractTextFromPDF } from '../src/engine/pdfExtractor.ts';
import { chunkDocuments } from '../src/engine/chunker.ts';

async function main() {
  const config = JSON.parse(fs.readFileSync('config/default.json', 'utf8'));
  const manifest = JSON.parse(fs.readFileSync('public/corpus/manifest.json', 'utf8'));

  const docs = [];
  for (const item of manifest) {
    const buf = fs.readFileSync(path.resolve(`public/corpus/${item.filename}`));
    docs.push(
      await extractTextFromPDF(new Uint8Array(buf), {
        docId: item.id,
        title: item.title,
        status: item.status,
        filename: item.filename,
      })
    );
  }
  const chunks = chunkDocuments(docs, config.chunking);
  console.log(`Generated ${chunks.length} chunks across ${manifest.length} PDFs.`);

  console.log(`Loading embedding model ${config.models.embedding}...`);
  const extractor = await pipeline('feature-extraction', config.models.embedding);

  const BATCH_SIZE = 32;
  const serializedRecords = [];
  for (let i = 0; i < chunks.length; i += BATCH_SIZE) {
    const batch = chunks.slice(i, i + BATCH_SIZE);
    const output = await extractor(
      batch.map((c) => c.text),
      { pooling: 'mean', normalize: true }
    );
    for (let j = 0; j < batch.length; j++) {
      const chunk = batch[j];
      serializedRecords.push({
        id: chunk.id,
        source: chunk.source,
        docId: chunk.docId,
        title: chunk.title,
        status: chunk.status,
        page: chunk.page,
        text: chunk.text,
        vector: Array.from(output[j].data),
      });
    }
    console.log(`Embedded ${serializedRecords.length}/${chunks.length} chunks...`);
  }

  const outPath = 'public/corpus/precomputed-chunks.json';
  fs.writeFileSync(outPath, JSON.stringify(serializedRecords));
  console.log(`Saved ${serializedRecords.length} chunks to ${outPath}.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
