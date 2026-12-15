import type { ChunkRecord } from '../types/corpus';
import type { SearchResult } from './vectorStore';

export type RetrievalMode = 'dense' | 'bm25' | 'rrf';

export interface ComponentSearchResult {
  chunk: ChunkRecord;
  score: number;
  denseScore?: number;
  denseRank?: number;
  bm25Score?: number;
  bm25Rank?: number;
}

export interface EvidenceSufficiencySignals {
  topScore: number;
  lexicalOverlap: number;
  matchedTerms: string[];
  queryTerms: string[];
  candidateCount: number;
}

export interface EvidenceSufficiencyResult {
  sufficient: boolean;
  reason: string;
  signals: EvidenceSufficiencySignals;
}

export interface EvidenceSufficiencyOptions {
  /** Minimum top-1 score required for sufficiency in dense mode (default: 0.25). */
  minTopScore?: number;
  /** Minimum lexical overlap required when topScore is moderate (default: 0.25). */
  minLexicalOverlap?: number;
  /** Score above which high semantic similarity overrides low lexical overlap (default: 0.45). */
  highConfidenceScore?: number;
  /** Retrieval mode used to produce the results (default: 'dense'). */
  mode?: RetrievalMode;
}

const STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'can', 'did', 'do', 'does',
  'for', 'from', 'had', 'has', 'have', 'how', 'in', 'is', 'it', 'its', 'may',
  'of', 'on', 'or', 'should', 'that', 'the', 'their', 'there', 'these', 'this',
  'to', 'was', 'were', 'what', 'when', 'where', 'which', 'who', 'why', 'will',
  'with', 'would',
]);

/**
 * Tokenizes text into lowercase alphanumeric terms, stripping punctuation.
 */
export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((t) => t.length > 0);
}

/**
 * Extracts meaningful content terms for lexical agreement checks.
 */
export function extractContentTerms(text: string): string[] {
  const tokens = tokenize(text);
  const seen = new Set<string>();
  const terms: string[] = [];
  for (const token of tokens) {
    if (token.length >= 2 && !STOPWORDS.has(token) && !seen.has(token)) {
      seen.add(token);
      terms.push(token);
    }
  }
  return terms;
}

/**
 * Lightweight in-memory BM25 index over ChunkRecords.
 * Uses standard Okapi BM25 parameters (k1 = 1.5, b = 0.75) with stable tie-breaking by chunk.id.
 */
export class BM25Index {
  private chunks: ChunkRecord[] = [];
  private docTokens: string[][] = [];
  private docTermFreqs: Map<string, number>[] = [];
  private docFreqs: Map<string, number> = new Map();
  private avgDocLength = 0;
  private readonly k1: number;
  private readonly b: number;

  constructor(chunks: ChunkRecord[] = [], k1 = 1.5, b = 0.75) {
    this.k1 = k1;
    this.b = b;
    if (chunks.length > 0) {
      this.setChunks(chunks);
    }
  }

  public setChunks(chunks: ChunkRecord[]): void {
    this.chunks = [...chunks];
    this.docTokens = [];
    this.docTermFreqs = [];
    this.docFreqs.clear();

    let totalLength = 0;
    for (const chunk of this.chunks) {
      const tokens = tokenize(chunk.text);
      this.docTokens.push(tokens);
      totalLength += tokens.length;

      const tf = new Map<string, number>();
      for (const token of tokens) {
        tf.set(token, (tf.get(token) ?? 0) + 1);
      }
      this.docTermFreqs.push(tf);

      for (const term of tf.keys()) {
        this.docFreqs.set(term, (this.docFreqs.get(term) ?? 0) + 1);
      }
    }

    this.avgDocLength = this.chunks.length > 0 ? totalLength / this.chunks.length : 0;
  }

  public search(query: string, topK = 5): SearchResult[] {
    if (this.chunks.length === 0) return [];
    const queryTerms = tokenize(query);
    if (queryTerms.length === 0) return [];

    const N = this.chunks.length;
    const results: SearchResult[] = [];

    for (let i = 0; i < N; i++) {
      const docLen = this.docTokens[i].length;
      const tfMap = this.docTermFreqs[i];
      let score = 0;

      for (const term of queryTerms) {
        const tf = tfMap.get(term) ?? 0;
        if (tf === 0) continue;

        const df = this.docFreqs.get(term) ?? 0;
        const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
        const norm = tf + this.k1 * (1 - this.b + (this.b * docLen) / (this.avgDocLength || 1));
        score += idf * ((tf * (this.k1 + 1)) / norm);
      }

      if (score > 0) {
        results.push({ chunk: this.chunks[i], score });
      }
    }

    results.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return a.chunk.id.localeCompare(b.chunk.id);
    });

    return results.slice(0, topK);
  }
}

/**
 * Combines dense and BM25 ranked lists using Reciprocal Rank Fusion (RRF):
 *   RRF(d) = sum_{r in lists} 1 / (k + rank_r(d))
 * Preserves component ranks and scores for inspector visibility.
 */
export function reciprocalRankFusion(
  denseResults: SearchResult[],
  bm25Results: SearchResult[],
  k = 60,
  topK = 5
): ComponentSearchResult[] {
  const map = new Map<string, ComponentSearchResult>();

  denseResults.forEach((res, idx) => {
    const rank = idx + 1;
    const rrfScore = 1 / (k + rank);
    map.set(res.chunk.id, {
      chunk: res.chunk,
      score: rrfScore,
      denseScore: res.score,
      denseRank: rank,
    });
  });

  bm25Results.forEach((res, idx) => {
    const rank = idx + 1;
    const rrfScore = 1 / (k + rank);
    const existing = map.get(res.chunk.id);
    if (existing) {
      existing.score += rrfScore;
      existing.bm25Score = res.score;
      existing.bm25Rank = rank;
    } else {
      map.set(res.chunk.id, {
        chunk: res.chunk,
        score: rrfScore,
        bm25Score: res.score,
        bm25Rank: rank,
      });
    }
  });

  const fused = Array.from(map.values());
  fused.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.chunk.id.localeCompare(b.chunk.id);
  });

  return fused.slice(0, topK);
}

/**
 * Evaluates whether retrieved passages provide sufficient evidence to answer the query.
 * Combines top similarity score with lexical/keyword agreement across the top candidates.
 */
export function assessEvidenceSufficiency(
  query: string,
  results: ComponentSearchResult[],
  options: EvidenceSufficiencyOptions = {}
): EvidenceSufficiencyResult {
  const mode = options.mode ?? 'dense';
  const minTopScore = options.minTopScore ?? (mode === 'dense' ? 0.25 : 0.01);
  const minLexicalOverlap = options.minLexicalOverlap ?? 0.25;
  const highConfidenceScore = options.highConfidenceScore ?? 0.45;

  const queryTerms = extractContentTerms(query);

  if (results.length === 0) {
    return {
      sufficient: false,
      reason: 'No chunks met the minimum retrieval threshold.',
      signals: {
        topScore: 0,
        lexicalOverlap: 0,
        matchedTerms: [],
        queryTerms,
        candidateCount: 0,
      },
    };
  }

  const topScore = results[0].score;
  const topText = results
    .slice(0, 3)
    .map((r) => r.chunk.text)
    .join(' ');
  const topTokens = new Set(tokenize(topText));
  const matchedTerms = queryTerms.filter((term) => topTokens.has(term));
  const lexicalOverlap = queryTerms.length > 0 ? matchedTerms.length / queryTerms.length : 1;

  const signals: EvidenceSufficiencySignals = {
    topScore,
    lexicalOverlap,
    matchedTerms,
    queryTerms,
    candidateCount: results.length,
  };

  if (mode === 'dense') {
    if (topScore < minTopScore) {
      return {
        sufficient: false,
        reason: `Top similarity score (${(topScore * 100).toFixed(1)}%) is below the evidence sufficiency floor (${(minTopScore * 100).toFixed(0)}%).`,
        signals,
      };
    }

    if (topScore < highConfidenceScore && lexicalOverlap < minLexicalOverlap) {
      return {
        sufficient: false,
        reason: `Moderate similarity (${(topScore * 100).toFixed(1)}%) with low keyword agreement (${matchedTerms.length}/${queryTerms.length} query terms matched).`,
        signals,
      };
    }
  } else if (mode === 'bm25') {
    if (topScore < minTopScore || lexicalOverlap < minLexicalOverlap) {
      return {
        sufficient: false,
        reason: `Insufficient lexical match (${matchedTerms.length}/${queryTerms.length} query terms matched).`,
        signals,
      };
    }
  } else {
    // RRF mode
    const denseTop = results[0].denseScore ?? 0;
    if (denseTop < minTopScore && lexicalOverlap < minLexicalOverlap) {
      return {
        sufficient: false,
        reason: `Both semantic similarity and keyword agreement (${matchedTerms.length}/${queryTerms.length} terms) are below sufficiency thresholds.`,
        signals,
      };
    }
  }

  return {
    sufficient: true,
    reason: `Sufficient evidence (${matchedTerms.length}/${queryTerms.length} query terms matched, top score ${mode === 'dense' ? `${(topScore * 100).toFixed(1)}%` : topScore.toFixed(4)}).`,
    signals,
  };
}
