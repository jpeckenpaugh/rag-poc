# Retrieval evaluation fixtures

This directory holds the committed, offline fixtures used by
`npm run eval:retrieval` and `npm test`. The evaluation and benchmark harnesses
never import `@huggingface/transformers`, `@mlc-ai/web-llm`, or `src/engine/webLLM.ts`,
and they never touch the network or browser storage.

## Files

| File | Purpose |
| --- | --- |
| `second-corpus.json` | Small fictional Cedar Valley Community Library corpus: 5 documents, 2 pages each (10 runtime chunks). |
| `second-corpus-queries.json` | 13 labeled queries: 8 answerable with `expectedEvidenceIds` and 5 negative/unanswerable queries. |
| `second-corpus-chunks.json` | Runtime chunks for the second corpus plus committed 384-dim MiniLM embeddings. |
| `query-embeddings.json` | Cached deterministic query vectors for all 28 queries (15 primary + 13 second corpus). |
| `fixture-manifest.json` | Model, chunking config, dimensions, and fixture counts/provenance. |

The primary 21-PDF Northstar corpus uses the runtime chunker (`src/engine/chunker.ts`)
and committed vectors in `public/corpus/precomputed-chunks.json` (367 chunks). The
offline harness rebuilds both corpora with the runtime chunker and checks chunk IDs
and text against these fixtures before running `InMemoryVectorStore.search`.

## Regenerating (local only, downloads the embedding model)

```sh
node scripts/build-retrieval-fixtures.mjs
```

`scripts/build-retrieval-fixtures.mjs` is the only script that downloads/runs the
embedding model (`Xenova/all-MiniLM-L6-v2`). Do not run it in CI. CI and `npm test`
only load the committed JSON files and runtime JS/TS modules.

## Threshold and unsupported queries

`config/default.json` defines `retrieval.topK = 5` and
`retrieval.similarityThreshold = 0.05`; the app, vector store default,
`promptAssembler` default, and evaluation harness all use that value. At `0.05`,
negative/unanswerable queries still return top-k chunks (`retrievalAbstentionRate = 0`),
so retrieval alone does not abstain; `assemblePrompt` reports `hasRelevantContext = true`
and refusal relies on the generation guardrail or the retrieval-only fallback when no
chunks are returned.
