<p align="center">
  <a href="https://www.livive.net/">
    <img src="docs/assets/livive-banner.png" alt="Livive — interactive portfolio of games, AI/ML, vision, language, and dev tools" width="100%">
  </a>
</p>

# rag-poc

A 100% client-side Retrieval-Augmented Generation workbench that parses PDFs,
builds an in-memory vector index, and streams cited answers with WebGPU — no
backend, no API keys, and no data leaves the device.

[![CI](https://github.com/jpeckenpaugh/rag-poc/actions/workflows/ci.yml/badge.svg)](https://github.com/jpeckenpaugh/rag-poc/actions/workflows/ci.yml)
[![Pages](https://github.com/jpeckenpaugh/rag-poc/actions/workflows/deploy-01.yml/badge.svg)](https://rag.livive.net/)

**▶ [Try it in the browser](https://rag.livive.net/)** — load the 21-document
Northstar policy corpus, ask a benchmark question, and inspect every retrieved
chunk, vector score, and assembled prompt.

<p align="center">
  <a href="https://rag.livive.net/">
    <img src="docs/assets/demos/latest/demo.gif" alt="Northstar RAG POC demo: loading the PDF corpus, asking a benchmark question, inspecting vector retrieval, and streaming a grounded answer" width="100%">
  </a>
</p>
<p align="center"><sub>30-second RAG workbench demo · <a href="https://rag.livive.net/">Try it live</a> · <a href="https://www.livive.net/p/rag-poc/">Livive project page</a></sub></p>

## 60-second walkthrough

1. **Open the live workbench** at [rag.livive.net](https://rag.livive.net/) — the 21-document Northstar corpus (367 precomputed chunks) loads immediately with zero model downloads.
2. **Run a benchmark preset** (e.g. a supported question, a near-miss, or an unsupported question) to inspect ranked chunks, cosine scores, and the assembled prompt.
3. **Compare retrieval modes** (Dense vector, BM25, or Reciprocal Rank Fusion) in the inspector to see how rankings and evidence sufficiency decisions change.
4. **Load WebGPU generation** explicitly from the model panel (optional) to stream cited answers locally, or stay in retrieval-only mode on any CPU browser.

## Execution model: CPU vs Web Worker vs WebGPU

| Stage | Where it runs | Notes |
|---|---|---|
| PDF text extraction (`pdfjs-dist`) & chunking | Main thread / CPU | Runs on uploaded PDFs; precomputed corpus skips this |
| Query & document embeddings (`all-MiniLM-L6-v2` ONNX) | Web Worker / WASM (CPU) | Cached in browser storage after first load |
| Vector search (`Float32Array` dot product) & BM25/RRF | Main thread / CPU | Exact O(N) scan; <2 ms at 367 chunks |
| LLM generation (`@mlc-ai/web-llm`) | WebGPU (GPU) | Optional; falls back to retrieval-only mode if unavailable |

## Limitations & hardware requirements

- **Hardware:** WebGPU generation requires a WebGPU-capable browser (Chrome/Edge 113+) and ~1–2 GB VRAM depending on the selected model. Retrieval-only mode works on any modern browser.
- **Observed retrieval failures:** At the baseline `similarityThreshold = 0.05`, exact vector search misses `Q-006` and `Q-009` in the Northstar corpus (`0.8` hit rate@5, `0.6667` evidence recall@5) and returns non-empty candidates for all unsupported queries (`0%` retrieval-level abstention across all three corpora).
- **Datasets & evaluation:** See [docs/retrieval-evaluation.md](docs/retrieval-evaluation.md), [docs/architecture.md](docs/architecture.md), and [fixtures/retrieval/](fixtures/retrieval/) for the 3-corpus offline evaluation (`npm run eval:retrieval`) and latency benchmark (`npm run bench:retrieval`).

## What it is

- **100% client-side.** PDF parsing, sliding-window chunking, ONNX embeddings,
  vector search, and LLM inference all run in the browser. Nothing is uploaded,
  and there is no backend or external API call.
- **Grounded, cited answers.** 21 Northstar Urgent Care policy PDFs (64 pages,
  367 chunks) are indexed in a flat `Float32Array` vector store searched with
  an O(N) dot-product scan in under 2 ms.
- **Local WebGPU generation.** WebLLM streams answers from Llama 3.2 1B by
  default, with SmolLM2, Qwen2.5, and Gemma 4 hot-swappable from Settings.
- **Graceful fallback.** Without WebGPU, the app switches to semantic retrieval
  mode with ranked chunks, cosine scores, and source evidence instead of failing.
- **Built for inspection.** A canvas PDF viewer, chunk inspector, vector-ranking
  explorer, raw-prompt preview, and a 15-query benchmark (10 answerable +
  5 guardrail) make every stage of the pipeline visible.

## Quick start

```sh
git clone https://github.com/jpeckenpaugh/rag-poc.git
cd rag-poc
npm install
npm run dev
```

Open `http://localhost:5173/` in a WebGPU-capable browser (Chrome, Edge, or
Safari). The first run downloads the embedding and LLM weights into the browser
cache; subsequent runs reuse them.

Run the test suite and production build:

```sh
npm test
npm run build
```

Run the offline retrieval evaluation and latency benchmark (cached embeddings, no
generation model download):

```sh
npm run eval:retrieval
npm run bench:retrieval
```

Current evaluation reports **Recall@5 0.6667 (10/15) on the 21-PDF Northstar corpus**
(367 chunks, 10 answerable queries) and **Recall@5 1.0 (8/8) on the 10-chunk Cedar
Valley second corpus** (8 answerable + 5 unanswerable queries), with `k=5` and
`similarityThreshold=0.05`. At that threshold unanswerable queries still return
chunks rather than abstaining at retrieval level. Retrieval-only search (WebGPU
disabled, cached 384-dim embeddings) measures p50/p95 **0.17/0.20 ms at 367 chunks**
and **31.09/41.23 ms at 50,000 chunks** on an Apple M4 / Node v26.12.0. See
[docs/retrieval-evaluation.md](docs/retrieval-evaluation.md) for method, fixture
provenance, and full results.

Or serve the built app in a container:

```sh
docker compose -f docker/compose.yaml up --build
# http://localhost:8080/
```

## Documentation

| Doc | Contents |
| --- | --- |
| [Architecture & corpus](docs/architecture.md) | pipeline diagram, in-memory vector store, Northstar corpus, evaluation benchmark |
| [Retrieval evaluation](docs/retrieval-evaluation.md) | offline second corpus, Recall@k, unsupported-query behavior, p50/p95 latency benchmark |
| [Design concept](docs/concept.md) | product and technical specification, architecture tenets |
| [Implementation plan](docs/PLAN.md) | phased build plan and sub-agent breakdown |
| [Runtime config](config/default.json) | chunking, retrieval, and default model settings |

## Project layout

```
src/          React UI, RAG engine, embedding worker, evaluation data
public/       PDF corpus, manifest, precomputed chunks, icons
docs/         architecture notes, Livive banner, and demo assets
demos/        raw demo recording and screenshot gallery
config/       runtime defaults
docker/       Dockerfile and Compose stack
fixtures/     committed second corpus, labeled queries, cached embeddings
scripts/      corpus cache builder, fixture generator, engine smoke test, eval and benchmark
tests/        Node test suite for chunking, vector search, offline retrieval eval and fallback
test-runner/  showcase recording and site verification tooling
.github/      CI and GitHub Pages deployment workflows
```

## License

MIT License.

-----

[![Mapped by AI-Atlas](https://getaiatlas.com/api/badge/jpeckenpaugh/rag-poc)](https://getaiatlas.com/projects/jpeckenpaugh/rag-poc)
