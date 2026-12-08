[![Livive](docs/assets/livive-banner.png)](https://www.livive.net/)

# Client-Only In-Memory Browser RAG Proof-of-Concept

[![CI](https://github.com/jpeckenpaugh/rag-poc/actions/workflows/ci.yml/badge.svg)](https://github.com/jpeckenpaugh/rag-poc/actions/workflows/ci.yml)
[![Deploy to GitHub Pages](https://github.com/jpeckenpaugh/rag-poc/actions/workflows/deploy-01.yml/badge.svg)](https://github.com/jpeckenpaugh/rag-poc/actions/workflows/deploy-01.yml)
[![Live Demo](https://img.shields.io/badge/Live%20Demo-GitHub%20Pages-2563eb)](https://jpeckenpaugh.github.io/rag-poc/)

A **100% client-side, zero-backend Retrieval-Augmented Generation (RAG)** single-page application running entirely inside modern web browsers. All PDF parsing, text chunking, ONNX embedding generation, vector similarity indexing, and WebGPU LLM generation occur locally with zero server-side compute or external API calls.

[![rag-poc live demo](docs/assets/demos/latest/demo.gif)](https://jpeckenpaugh.github.io/rag-poc/)

## Quick Start

```bash
git clone https://github.com/jpeckenpaugh/rag-poc.git
cd rag-poc
npm install
npm run dev
```

Visit `http://localhost:5173/rag-poc/` in a WebGPU-capable browser (Chrome, Edge, or Safari).

### Test & Build

```bash
npm test
npm run build
```

### Docker

```bash
docker compose -f docker/compose.yaml up --build
```

## Documentation

- [Architecture, Corpus & Evaluation](docs/architecture.md)
- [Configuration](config/default.json)
- [Design Concept](concept.md)
- [Implementation Plan](PLAN.md)

## License

MIT License.

-----

[![Mapped by AI-Atlas](https://getaiatlas.com/api/badge/jpeckenpaugh/rag-poc)](https://getaiatlas.com/projects/jpeckenpaugh/rag-poc)
