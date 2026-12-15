# Retrieval evaluation and latency benchmark

These checks isolate retrieval from WebGPU generation. Both harnesses run in Node,
read `config/default.json`, load committed embeddings/vectors, and never import
`webLLM.ts`, `embeddings.ts`, `@mlc-ai/web-llm`, or `@huggingface/transformers`.
No generation model is downloaded and lab/CI runs do not touch browser storage or
persist queries.

## Commands

```sh
npm run eval:retrieval                 # human-readable Recall@k + unsupported-query report
npm run eval:retrieval -- --json       # full JSON report
npm run bench:retrieval                # latency benchmark (fixed queries, cached embeddings)
npm test                               # includes offline fixture/evidence-ID assertions
```

Committed outputs: `docs/retrieval-eval-results.json` and
`docs/retrieval-benchmark-results.json`.

## Configuration and fixture provenance

- Config source: `config/default.json` — chunking `500/100/60`, `topK = 5`,
  `similarityThreshold = 0.05`, embedding model `Xenova/all-MiniLM-L6-v2` (384 dims).
- Runtime chunker: `src/engine/chunker.ts` (used by both the app and the eval harness).
- Primary corpus: 21 Northstar PDFs, 64 pages, **367 runtime chunks**, committed
  vectors in `public/corpus/precomputed-chunks.json`.
- Second labeled corpus: 5 Cedar Valley Community Library documents in
  `fixtures/retrieval/second-corpus.json`, **10 runtime chunks**, 8 answerable
  queries with expected evidence chunk IDs, 5 unanswerable/negative queries.
- Third real-document corpus (`standards-rfc-nist`): 10 public technical
  standards documents (9 IETF RFCs: RFC 9110, RFC 9111, RFC 8259, RFC 8446,
  RFC 7519, RFC 6749, RFC 5322, RFC 3986, RFC 2119; plus NIST SP 800-63B) in
  `fixtures/retrieval/third-corpus.json`, **20 runtime chunks**, **42 reviewed
  queries** in `fixtures/retrieval/third-corpus-queries.json` (28 answerable
  covering exact identifiers, paraphrases, and multi-passage questions; 14
  unsupported covering 8 near-misses and 6 out-of-domain questions).
  - Provenance & rights: IETF RFCs (IETF Trust / RFC Editor, `https://www.rfc-editor.org/rfc/rfcXXXX`)
    and NIST SP 800-63B (US Federal Government work, public domain,
    `https://pages.nist.gov/800-63-3/sp800-63b.html`), retrieved/authored for
    offline evaluation without redistribution restrictions.
- Query embeddings: 70 cached vectors in `fixtures/retrieval/query-embeddings.json`.
- Fixture generator (local only, downloads the embedding model):
  `node scripts/build-retrieval-fixtures.mjs`. See `fixtures/retrieval/README.md`.

The offline harness rebuilds chunks with the runtime chunker and verifies chunk IDs
and text match the committed fixtures before attaching vectors and running
`InMemoryVectorStore.search`. `scripts/build-precomputed-cache.mjs` now imports the
same runtime extractor/chunker, so there is no sentence-boundary chunker fork.

## Retrieval results (`k = 5`, threshold `0.05`)

| Corpus | Docs | Chunks | Answerable queries | Query hit@5 | Evidence Recall@5 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Northstar 21 PDF | 21 | 367 | 10 | 0.80 (8/10) | 0.6667 (10/15) |
| Cedar Valley Library | 5 | 10 | 8 | 1.00 (8/8) | 1.0000 (8/8) |

Primary misses at `k=5`: `Q-006` (operations_leads eligibility, expected
`NU-OPS-010-p2-c8`) and `Q-009` (vendor sign-out, expected
`NU-OPS-014-p3-c15/c16`). These are reported as baseline retrieval behavior rather
than tuned away.

### Unsupported-query behavior

| Corpus | Negative queries | Retrieval abstention rate | Returned non-empty | Prompt hasRelevantContext | Mean raw top-1 score |
| --- | ---: | ---: | ---: | ---: | ---: |
| Northstar 21 PDF | 5 | 0.00 | 5/5 | 5/5 | 0.4689 |
| Cedar Valley Library | 5 | 0.00 | 5/5 | 5/5 | 0.4841 |

At `similarityThreshold = 0.05`, all unanswerable queries still return top-k chunks.
Retrieval does not abstain; `assemblePrompt` sees relevant context and refusal is
handled by the WebGPU LLM guardrail or, when no chunks pass threshold / generation
is unavailable, by the retrieval fallback. Negative-query behavior is tracked in
`docs/retrieval-eval-results.json`.

### Threshold reconciliation

Previously the app used `0.05`, `InMemoryVectorStore.search` defaulted to `0.25`,
`promptAssembler` JSDoc said `0.15` while code used `0.05`, and DevTools displayed a
hardcoded `0.25` cutoff. Now `config/default.json` includes
`retrieval.similarityThreshold = 0.05`; `App.tsx` initializes from config, DevTools
receives the active threshold, and vector store/prompt assembler defaults match
`0.05`.

## Retrieval-only latency benchmark (WebGPU disabled)

Measured with `node scripts/bench-search.mjs --out docs/retrieval-benchmark-results.json`:
15 fixed cached queries, 25 reps/query (375 samples per size), 30 warmup searches,
`topK = 5`, `threshold = 0.05`, 384 dimensions, `InMemoryVectorStore.search` only
(query embedding and PDF extraction excluded).

- Device: Apple M4 (10 CPUs, 16384 MB), Node v26.12.0, macOS arm64.
- WebGPU: disabled/unavailable (Node retrieval-only path; no `navigator.gpu`, no
  generation or embedding model loaded).
- Percentiles: nearest-rank on sorted per-search samples.

| Chunks (N) | Vector memory | Samples | p50 ms | p95 ms | Mean ms |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 367 | 0.54 MB | 375 | 0.1740 | 0.1952 | 0.1775 |
| 1,000 | 1.46 MB | 375 | 0.5052 | 0.5800 | 0.5042 |
| 5,000 | 7.32 MB | 375 | 2.6469 | 3.1109 | 2.7724 |
| 10,000 | 14.65 MB | 375 | 5.4583 | 5.8440 | 5.3853 |
| 25,000 | 36.62 MB | 375 | 14.3431 | 15.9065 | 14.3358 |
| 50,000 | 73.24 MB | 375 | 31.0883 | 41.2273 | 31.6164 |

At the shipped 367-chunk corpus, search is ~0.17 ms p50 / ~0.20 ms p95 on this
machine; linear scan grows roughly linearly with N. Results vary by hardware; publish
device with any update. Larger sizes use deterministic synthetic repeats of the
committed 367 chunks, so only the search cost changes.

## Retrieval-only and privacy behavior

`tests/retrieval-eval.test.ts` exercises the WebGPU-unavailable path in Node:
`assemblePrompt` assembles cited excerpts when chunks pass threshold,
`formatRetrievalFallback` returns ranked citations in semantic retrieval mode, and
empty retrieval returns the strict refusal message. Session privacy is preserved:
the harness reads static committed fixtures only, makes no network requests, writes
no localStorage/IndexedDB/sessionStorage, and adds no telemetry or query persistence.
