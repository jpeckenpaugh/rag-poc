# RAG POC | Developer handoff

[Repository](https://github.com/jpeckenpaugh/rag-poc) · [Live workbench](https://rag.livive.net/) · [AI Atlas](https://getaiatlas.com/projects/jpeckenpaugh/rag-poc) · [Scored revision](https://github.com/jpeckenpaugh/rag-poc/commit/99cab5e6e054f922c8c9cda99a4008954a939194)

## Objective

Make it easy to demonstrate, reproduce and measure what happens between a private PDF and a cited answer in one browser tab. Preserve the ability to inspect extraction, chunks, retrieval scores, assembled prompts and generated answers. Keep documents and queries on the device. Preserve the retrieval-only path and avoid mandatory accounts, inference servers or paid services.

Deliver a focused PR with a working demo, green CI, reproducible comparisons and an honest account of remaining failures. The most useful new capability is detecting when retrieved passages do not support an answer.

## Baseline and correction to the earlier assessment

On 15 December 2026 Atlas showed **56.5/100**, low judge confidence, at `99cab5e`. GitHub reported zero commits ahead on main. The earlier assessment against `ff9400f` is superseded. The new assessment already credits client-side WebGPU, inspection tools and offline benchmarks. Its three current criticisms are failed CI, large model downloads and synthetic evaluation data.

Before editing, record HEAD, Atlas SHA, score, confidence, rubric, NLP & LLMs score and overall profile rating. Recheck the latest Actions run. If another agent has fixed something, verify it and move on. Never reset the working tree to the historical baseline.

## P0 · Restore verifiable correctness

[CI run 49457617970](https://github.com/jpeckenpaugh/rag-poc/actions/runs/49457617970/job/152246473096) used Node 22.23.5. Installation succeeded. Four retrieval evaluation subtests failed with the same error, and the build step was skipped. [Pages deployed separately](https://github.com/jpeckenpaugh/rag-poc/actions/runs/49457617897).

```text
TypeError: pdfjsLib.getDocument is not a function
src/engine/pdfExtractor.ts:49       extractTextFromPDF
scripts/eval-retrieval.mjs:60       loadPrimaryChunks
scripts/eval-retrieval.mjs:213      runEvaluation
```

1. Reproduce in a clean Linux checkout on Node 22 with the committed lockfile. Record the resolved PDF.js version and inspect the module exports under Node and Vite. The extractor uses a namespace import. A CommonJS/ESM export mismatch is a hypothesis to test. The published benchmark used Node 26.12.0 on macOS, so check both environments where available.
2. Fix the import boundary once. Verify that document loading, version detection and worker configuration use the same PDF.js build. Prefer a locally bundled, version-matched worker. Include a clear error if the required API is missing. Avoid changing the chunker or regenerating fixtures to conceal a loader failure.
3. Add a focused regression that extracts known text and page numbers from a small committed PDF before running the full harness. Verify the built browser app can load a local PDF and the Northstar corpus. Test invalid input and recovery. Preserve the second corpus tests even if the first corpus fails.
4. Keep the existing tests, build and lockfile install. Gate Pages publication on successful verification of the same revision, including manual deployment. Keep GPU inference and real model downloads out of required CI. Confirm both test files execute, all four failures clear and the production build runs.
5. Attach the green run and results from these existing commands. Keep generated JSON clean of npm banners when redirecting output.

```sh
npm ci
npm test
npm run build
npm run eval:retrieval
npm run --silent eval:retrieval -- --json
npm run bench:retrieval
```

**Checkpoint:** Commit the compatibility fix separately. Reproduce the old retrieval results before modifying any ranking behavior. Report differences with fixture hashes and runtime versions.

## P1 · Address the other two Atlas findings

### Make first use inexpensive and predictable

- Trace the actual network waterfall on a fresh browser profile, a warm reload and a browser without WebGPU. Measure transfer bytes and time to first useful result separately for app assets, PDF worker, document vectors, query embedding and generation.
- Let visitors inspect the included corpus and run a cached example before downloading a generation model. Offer an explicit load action with estimated size, progress, cancellation, retry and cache status. Explain when a new query needs the embedding model. Never label a cached result as fresh inference.
- Preserve retrieval and evidence inspection when generation is unavailable. Test interrupted downloads and unsupported hardware. Ensure that initial page load and retrieval-only use do not fetch generation weights. Document cache storage and removal without deleting unrelated browser data.
- Verify that no uploaded text, query, embedding or prompt leaves the browser. Distinguish model and asset downloads from document processing. Avoid claiming full offline readiness until a disconnected reload has been tested.

### Add a real-document evaluation

Keep Northstar and Cedar Valley as regression fixtures. Add a third corpus of redistributable, real public documents, such as related agency manuals with overlapping terminology. Record source URLs, rights, retrieval dates, document hashes, page references and extraction instructions. Use no personal files.

- Target at least 10 documents and 40 reviewed queries, including 12 unsupported questions, near misses, paraphrases, exact identifiers and questions requiring multiple passages. Label source document, page and supporting span independently of system output. Map spans to chunk IDs at runtime.
- Split development and held-out cases before tuning. Keep related question variants together. Record labeling provenance, disputed cases and sample sizes. Cache embeddings with model revision, dimensions and configuration so routine evaluation runs without network access.
- Keep the original corpora and results visible. Report each corpus separately. If redistribution is restricted, choose another source.

## P1 · Measure when the assistant should decline to answer

The repository's [evaluation report](https://github.com/jpeckenpaugh/rag-poc/blob/99cab5e/docs/retrieval-evaluation.md) supplies these historical results. They have not yet been reproduced in the failing CI environment.

| Corpus | Chunks | Queries with a hit at 5 | Evidence recall at 5 | Unsupported queries with no retrieval |
|---|---:|---:|---:|---:|
| Northstar | 367 | 8/10 | 10/15 | 0/5 |
| Cedar Valley | 10 | 8/8 | 8/8 | 0/5 |

At the configured 0.05 cutoff, all ten unsupported queries returned evidence candidates and the prompt builder marked context relevant. This is a retrieval finding. It does not establish that the LLM generated ten wrong answers.

1. Preserve the current exact vector scan and defaults as the control. Trace Northstar Q-006 and Q-009 through extraction, chunk boundaries, ranking and prompt assembly. Show the expected passages and their actual ranks. Do not special-case query IDs.
2. Add a reproducible threshold sweep and an optional evidence sufficiency decision before generation. Compare top score alone with a second interpretable signal, such as lexical agreement. Calibrate on development data only. Display why the system withheld an answer and still let the visitor inspect the nearest passages.
3. Compare dense retrieval, BM25 and reciprocal rank fusion on identical inputs and chunk boundaries. Log tokenizer rules, stable tie-breaking, candidate depth and fusion constant. Expose the component ranks in the existing inspector. Keep the existing default unless held-out results justify a change.
4. Report hit rate, evidence recall, first relevant rank or MRR, unsupported-query abstention and incorrect refusals on answerable questions. Include counts, precision versus coverage and per-query failures. Predeclare the acceptable recall loss before tuning. If gains disappear on held-out data, retain the original default and document why.
5. Test citation IDs against the context supplied to generation. Separately review whether the cited passage supports each claim on a small fixed set of real model outputs. A valid ID alone does not establish support. Record model, device, decoding settings and skipped cases. Never present mocked output as model quality.

## P2 · Show the engineering through the demo

Add a compact comparison view using the current inspector. A visitor should be able to run one supported question, one near miss and one unsupported question, change retrieval mode, then see the ranked passages, decision and citations. Include a direct link or reproducible preset for each bundled example. Keep private user content out of URLs and logs.

Lead the README with the live workbench, one actual screenshot, a 60-second walkthrough and a short architecture diagram. Link the datasets, CI run, raw evaluation output and benchmark methodology. State what runs on CPU, in a worker and on WebGPU. Include a limitations section with observed failures and hardware requirements.

Defer HNSW, a second reranker, persistent chat history and broad UI rewrites. The current exact scan already has measurements through 50,000 chunks. Benchmark on representative browsers first. If indexing becomes warranted, compare against exact search at equal recall and include build time, memory and query latency. Keep private history ephemeral by default.

## Delivery and experiment checklist

- [ ] Isolate the CI repair, loading changes, evaluation data and retrieval experiments in reviewable commits.
- [ ] Keep `config/default.json`, the UI, the runtime and the evaluation CLI consistent. Preserve the old configuration as a named baseline.
- [ ] Run the production build in a WebGPU browser and a retrieval-only browser. Record browser versions, device, cold/warm measurements, errors and fallback behavior.
- [ ] Publish machine-readable results, sample counts, exact commands and the benchmarked SHA. Separate search-only p50/p95 from end-to-end latency. Avoid flaky timing gates on shared runners.
- [ ] In the PR, map each Atlas criticism to a change, test and result. Include unresolved issues and a rollback path. No changes to unrelated repositories.
- [ ] After authorized merge, confirm green CI and deployment on the same SHA. Request one coordinated Atlas rescan and verify the scored revision. Record before/after merit, confidence, rubric components, domain and overall scores. Flag concurrent Executive Assistant or Gemini Chess changes as confounders. Do not spend planning credits or use a score threshold as a release gate.

**Success criterion:** A reviewer can reproduce a retrieval result, understand why a passage was chosen or rejected, and verify on unseen real documents whether the changes improved the answer.
