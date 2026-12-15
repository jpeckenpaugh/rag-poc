import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { Header, AppViewMode } from './components/Header';
import { EvaluationQueryBar } from './components/EvaluationQueryBar';
import { ChatInterface, ChatMessage } from './components/ChatInterface';
import { DevToolsDrawer } from './components/DevToolsDrawer';
import { ChunkModal } from './components/ChunkModal';
import { PDFViewer } from './components/PDFViewer';
import { SettingsModal, RAGConfig } from './components/SettingsModal';
import { AboutView } from './components/AboutView';

// Engines & Data
import { checkWebGPUSupport, GPUSupportResult } from './engine/gpuCheck';
import { extractTextFromUrl, extractTextFromPDF } from './engine/pdfExtractor';
import { chunkDocument, chunkDocuments } from './engine/chunker';
import { embedChunks, embedQuery, DEFAULT_EMBEDDING_MODEL_ID } from './engine/embeddings';
import { InMemoryVectorStore, VectorStoreStats } from './engine/vectorStore';
import {
  BM25Index,
  reciprocalRankFusion,
  assessEvidenceSufficiency,
  type RetrievalMode,
  type ComponentSearchResult,
  type EvidenceSufficiencyResult,
} from './engine/retrieval';
import { getWebLLMClient, WebLLMClientState, DEFAULT_MODEL_ID } from './engine/webLLM';
import { assemblePrompt, AssembledPrompt } from './engine/promptAssembler';
import {
  loadChunksFromCache,
  saveChunksToCache,
  getCacheMetadata,
} from './engine/chunkCache';
import { EvaluationQuery } from './data/evaluationQueries';
import { CorpusDocument, ChunkRecord } from './types/corpus';
import runtimeConfig from '../config/default.json';

export const App: React.FC = () => {
  // Navigation / View State: 'about' (default on load) | 'chat' | 'documents' | 'devtools'
  const [currentView, setCurrentView] = useState<AppViewMode>('about');

  // Pipeline Configuration State
  // Defaults mirror config/default.json, which is the single source of truth
  // shared with the offline retrieval evaluation harness.
  const [ragConfig, setRagConfig] = useState<RAGConfig>({
    llmModelId: DEFAULT_MODEL_ID,
    embeddingModelId: runtimeConfig.models.embedding ?? DEFAULT_EMBEDDING_MODEL_ID,
    windowSize: runtimeConfig.chunking.windowSize,
    overlap: runtimeConfig.chunking.overlap,
    topK: runtimeConfig.retrieval.topK,
    similarityThreshold: runtimeConfig.retrieval.similarityThreshold,
  });

  const [isSettingsOpen, setIsSettingsOpen] = useState<boolean>(false);

  // Vector store singleton in component state
  const vectorStore = useMemo(() => new InMemoryVectorStore(), []);

  // System & Diagnostics state
  const [gpuStatus, setGpuStatus] = useState<GPUSupportResult | null>(null);
  const [checkingGPU, setCheckingGPU] = useState<boolean>(true);
  const [storeStats, setStoreStats] = useState<VectorStoreStats>({
    chunkCount: 0,
    documentsIndexed: 0,
    vectorDimensions: 384,
    estimatedMemoryBytes: 0,
  });

  // Corpus loading state
  const [manifest, setManifest] = useState<CorpusDocument[]>([]);
  const [isCorpusLoading, setIsCorpusLoading] = useState<boolean>(false);
  const [corpusLoadStage, setCorpusLoadStage] = useState<string>('');
  const [hasCachedCorpus, setHasCachedCorpus] = useState<boolean>(false);
  const [corpusProgress, setCorpusProgress] = useState<{ current: number; total: number }>({
    current: 0,
    total: 0,
  });

  // LLM state
  const webLLM = useMemo(() => getWebLLMClient(), []);
  const [llmState, setLlmState] = useState<WebLLMClientState>(webLLM.getState());

  // DevTools & Inspectability state
  const [devToolsTab, setDevToolsTab] = useState<'chunks' | 'search' | 'prompt' | 'diagnostics' | 'compare'>('chunks');
  const [allChunks, setAllChunks] = useState<ChunkRecord[]>([]);
  const [retrievalMode, setRetrievalMode] = useState<RetrievalMode>('dense');
  const [latestSearchResults, setLatestSearchResults] = useState<ComponentSearchResult[]>([]);
  const [latestSufficiency, setLatestSufficiency] = useState<EvidenceSufficiencyResult | null>(null);
  const [queryVectorSample, setQueryVectorSample] = useState<number[] | null>(null);
  const [assembledPrompt, setAssembledPrompt] = useState<AssembledPrompt | null>(null);
  const bm25Index = useMemo(() => new BM25Index(allChunks), [allChunks]);

  // PDF Viewer Focus State
  const [selectedPdfDocId, setSelectedPdfDocId] = useState<string>('NU-OPS-001');
  const [targetPdfPage, setTargetPdfPage] = useState<number>(1);
  const [highlightPdfChunkId, setHighlightPdfChunkId] = useState<string | undefined>(undefined);

  // Modal inspection state
  const [inspectedChunk, setInspectedChunk] = useState<{ chunk: ChunkRecord; score?: number } | null>(null);

  // Chat conversation state
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [isGenerating, setIsGenerating] = useState<boolean>(false);
  const [selectedEvaluationQueryId, setSelectedEvaluationQueryId] = useState<string | null>(null);

  // Check GPU on mount
  useEffect(() => {
    async function initCheck() {
      try {
        const result = await checkWebGPUSupport();
        setGpuStatus(result);
      } catch (err) {
        setGpuStatus({
          supported: false,
          reason: err instanceof Error ? err.message : String(err),
        });
      } finally {
        setCheckingGPU(false);
      }
    }
    initCheck();
  }, []);

  // Listen to WebLLM progress events
  useEffect(() => {
    const unsubscribe = webLLM.onProgress(() => {
      setLlmState(webLLM.getState());
    });
    return unsubscribe;
  }, [webLLM]);

  // Load manifest on mount & check cache
  useEffect(() => {
    fetch(`${import.meta.env.BASE_URL}corpus/manifest.json`)
      .then((res) => res.json())
      .then((data: CorpusDocument[]) => {
        setManifest(data);
        if (data.length > 0) {
          setSelectedPdfDocId(data[0].id);
        }
      })
      .catch((err) => console.error('Failed to load corpus manifest:', err));

    const meta = getCacheMetadata();
    if (meta && meta.chunkCount > 0) {
      setHasCachedCorpus(true);
      // Auto-restore cached chunks immediately on mount
      loadChunksFromCache(ragConfig.embeddingModelId, ragConfig.windowSize, ragConfig.overlap)
        .then((cachedChunks) => {
          if (cachedChunks && cachedChunks.length > 0) {
            vectorStore.setChunks(cachedChunks);
            setStoreStats(vectorStore.getStats());
            setAllChunks(vectorStore.getChunks());
            setCorpusLoadStage(`Restored ${cachedChunks.length} chunks from browser cache`);
          }
        })
        .catch((e) => console.warn('Could not auto-restore cached chunks:', e));
    }
  }, [vectorStore, ragConfig.embeddingModelId, ragConfig.windowSize, ragConfig.overlap]);

  // Handler: Ingest Northstar 21 PDF Corpus with active configuration
  const handleLoadCorpus = useCallback(
    async (forceRegenerate = false) => {
      if (isCorpusLoading) return;
      setIsCorpusLoading(true);

      try {
        // If not forcing regenerate, try loading from browser cache first
        if (!forceRegenerate) {
          setCorpusLoadStage('Checking local IndexedDB cache for embeddings...');
          const cached = await loadChunksFromCache(
            ragConfig.embeddingModelId,
            ragConfig.windowSize,
            ragConfig.overlap
          );
          if (cached && cached.length > 0) {
            vectorStore.setChunks(cached);
            const stats = vectorStore.getStats();
            setStoreStats(stats);
            setAllChunks(vectorStore.getChunks());
            setHasCachedCorpus(true);
            setCorpusLoadStage(`Restored ${cached.length} chunks from browser cache in <50ms.`);
            setTimeout(() => setIsCorpusLoading(false), 500);
            return;
          }
        }

        // 1. Fetch manifest if empty
        let docsToLoad = manifest;
        if (!docsToLoad || docsToLoad.length === 0) {
          setCorpusLoadStage('Fetching document manifest...');
          const res = await fetch(`${import.meta.env.BASE_URL}corpus/manifest.json`);
          docsToLoad = await res.json();
          setManifest(docsToLoad);
        }

        const totalDocs = docsToLoad.length;
        setCorpusLoadStage(`Starting ingestion of ${totalDocs} operational documents...`);
        setCorpusProgress({ current: 0, total: totalDocs });

        // 2. Download and Extract PDFs
        const extractedDocs = [];
        for (let i = 0; i < totalDocs; i++) {
          const docMeta = docsToLoad[i];
          setCorpusLoadStage(`Extracting PDF (${i + 1}/${totalDocs}): ${docMeta.filename}...`);
          setCorpusProgress({ current: i + 1, total: totalDocs });

          const url = `${import.meta.env.BASE_URL}corpus/${docMeta.filename}`;
          const extracted = await extractTextFromUrl(url, docMeta);
          extractedDocs.push(extracted);
        }

        // 3. Sliding-window chunking using active config
        setCorpusLoadStage(`Chunking ${extractedDocs.length} extracted documents (window: ${ragConfig.windowSize}, overlap: ${ragConfig.overlap})...`);
        const rawChunks = chunkDocuments(extractedDocs, {
          windowSize: ragConfig.windowSize,
          overlap: ragConfig.overlap,
          minThreshold: 60,
        });

        // 4. Vectorize chunks with selected ONNX model
        setCorpusLoadStage(`Vectorizing ${rawChunks.length} chunks via ${ragConfig.embeddingModelId}...`);
        setCorpusProgress({ current: 0, total: rawChunks.length });

        const embeddedChunks = await embedChunks(
          rawChunks,
          ({ current, total }) => {
            setCorpusProgress({ current, total });
            setCorpusLoadStage(`Vectorizing chunks (${current}/${total})...`);
          },
          ragConfig.embeddingModelId
        );

        // 5. Store chunks in in-memory vector store
        vectorStore.setChunks(embeddedChunks);
        const stats = vectorStore.getStats();
        setStoreStats(stats);
        setAllChunks(vectorStore.getChunks());

        // 6. Cache into browser IndexedDB for fast reload
        setCorpusLoadStage('Saving embeddings to browser cache (IndexedDB)...');
        await saveChunksToCache(
          embeddedChunks,
          ragConfig.embeddingModelId,
          ragConfig.windowSize,
          ragConfig.overlap
        );
        setHasCachedCorpus(true);

        setCorpusLoadStage(`Ready! Ingested & cached ${embeddedChunks.length} chunks across ${totalDocs} documents.`);
        setTimeout(() => setIsCorpusLoading(false), 800);
      } catch (err) {
        console.error('Error during corpus ingestion:', err);
        setCorpusLoadStage(`Ingestion failed: ${err instanceof Error ? err.message : String(err)}`);
        setIsCorpusLoading(false);
      }
    },
    [isCorpusLoading, manifest, vectorStore, ragConfig]
  );

  // Handler: Upload custom PDF
  const handleUploadCustomFile = useCallback(
    async (file: File) => {
      try {
        setIsCorpusLoading(true);
        setCorpusLoadStage(`Extracting custom file: ${file.name}...`);
        setCorpusProgress({ current: 0, total: 1 });

        const extracted = await extractTextFromPDF(file, {
          docId: file.name.replace(/\.[^/.]+$/, '').toUpperCase(),
          title: file.name,
          filename: file.name,
          status: 'custom-upload',
        });

        setCorpusLoadStage(`Chunking ${file.name}...`);
        const newChunks = chunkDocument(extracted, {
          windowSize: ragConfig.windowSize,
          overlap: ragConfig.overlap,
          minThreshold: 60,
        });

        setCorpusLoadStage(`Vectorizing ${newChunks.length} chunks...`);
        const embedded = await embedChunks(
          newChunks,
          ({ current, total }) => {
            setCorpusProgress({ current, total });
          },
          ragConfig.embeddingModelId
        );

        vectorStore.addChunks(embedded);
        const stats = vectorStore.getStats();
        setStoreStats(stats);
        setAllChunks(vectorStore.getChunks());

        setCorpusLoadStage(`Added ${embedded.length} chunks from ${file.name}`);
        setTimeout(() => setIsCorpusLoading(false), 800);
      } catch (err) {
        console.error('Custom file ingestion failed:', err);
        setCorpusLoadStage(`Upload error: ${err instanceof Error ? err.message : String(err)}`);
        setIsCorpusLoading(false);
      }
    },
    [vectorStore, ragConfig]
  );

  // Handler: Switch WebLLM model
  const handleSwitchLLM = useCallback(
    async (newModelId: string) => {
      try {
        await webLLM.switchModel(newModelId);
        setLlmState(webLLM.getState());
      } catch (e) {
        console.error('Failed to switch WebLLM model:', e);
      }
    },
    [webLLM]
  );

  // Handler: Initialize / warmup WebLLM
  const handleInitializeLLM = useCallback(async () => {
    try {
      setLlmState((prev) => ({ ...prev, isInitializing: true, error: undefined }));
      await webLLM.initialize((report) => {
        setLlmState((prev) => ({
          ...prev,
          isInitializing: true,
          progressReport: report,
        }));
      });
      setLlmState(webLLM.getState());
    } catch (err) {
      console.error('Failed to initialize WebLLM:', err);
      setLlmState(webLLM.getState());
    }
  }, [webLLM]);

  // Handler: Execute RAG query
  const handleExecuteQuery = useCallback(
    async (queryText: string) => {
      if (!queryText.trim() || isGenerating) return;

      const userMsgId = `user-${Date.now()}`;
      const assistantMsgId = `assistant-${Date.now()}`;

      // Switch to chat view if in another view
      setCurrentView('chat');

      // Append user message immediately
      setMessages((prev) => [
        ...prev,
        {
          id: userMsgId,
          sender: 'user',
          text: queryText,
          timestamp: Date.now(),
        },
      ]);

      setIsGenerating(true);

      // Check if vector store has chunks
      if (vectorStore.count() === 0) {
        setMessages((prev) => [
          ...prev,
          {
            id: assistantMsgId,
            sender: 'assistant',
            text:
              '⚠️ The Northstar in-memory corpus is not yet loaded. Please click "Load Corpus" in the top bar to ingest and vectorize the 21 PDFs.',
            timestamp: Date.now(),
            citations: [],
          },
        ]);
        setIsGenerating(false);
        return;
      }

      try {
        // Step 1: Embed the query string into normalized vector using selected model
        const queryVector = await embedQuery(queryText, ragConfig.embeddingModelId);
        setQueryVectorSample(Array.from(queryVector.slice(0, 8)));

        // Step 2: Retrieve candidates using selected mode (dense, bm25, or rrf)
        let rankedMatches: ComponentSearchResult[] = [];
        if (retrievalMode === 'bm25') {
          rankedMatches = bm25Index.search(queryText, ragConfig.topK);
        } else if (retrievalMode === 'rrf') {
          const denseTop = vectorStore.search(
            queryVector,
            Math.max(ragConfig.topK * 3, 15),
            ragConfig.similarityThreshold
          );
          const bm25Top = bm25Index.search(queryText, Math.max(ragConfig.topK * 3, 15));
          rankedMatches = reciprocalRankFusion(denseTop, bm25Top, 60, ragConfig.topK);
        } else {
          rankedMatches = vectorStore.search(
            queryVector,
            ragConfig.topK,
            ragConfig.similarityThreshold
          );
        }
        setLatestSearchResults(rankedMatches);

        // Step 2b: Evidence sufficiency check before generation
        const sufficiency = assessEvidenceSufficiency(queryText, rankedMatches, {
          mode: retrievalMode,
        });
        setLatestSufficiency(sufficiency);

        // Step 3: Assemble strict anti-hallucination prompt
        const assembled = assemblePrompt(queryText, rankedMatches, {
          similarityThreshold: retrievalMode === 'dense' ? ragConfig.similarityThreshold : 0,
        });
        setAssembledPrompt(assembled);

        if (!sufficiency.sufficient) {
          setMessages((prev) => [
            ...prev,
            {
              id: assistantMsgId,
              sender: 'assistant',
              text: [
                '### Insufficient Evidence — Answer Withheld',
                `**Why:** ${sufficiency.reason}`,
                '',
                'The nearest retrieved passages are attached below for inspection, but they do not meet the evidence sufficiency threshold to generate a grounded answer.',
              ].join('\n\n'),
              timestamp: Date.now(),
              isStreaming: false,
              mode: 'retrieval-fallback',
              citations: rankedMatches,
            },
          ]);
          setIsGenerating(false);
          return;
        }

        // Add assistant placeholder with streaming flag
        setMessages((prev) => [
          ...prev,
          {
            id: assistantMsgId,
            sender: 'assistant',
            text: '',
            timestamp: Date.now(),
            isStreaming: true,
            citations: assembled.includedChunks,
          },
        ]);

        let currentAssistantText = '';

        // Step 4: Stream answer via WebLLM or semantic fallback
        const result = await webLLM.answerQuery(
          queryText,
          rankedMatches,
          (token: string) => {
            currentAssistantText += token;
            setMessages((prev) =>
              prev.map((msg) =>
                msg.id === assistantMsgId ? { ...msg, text: currentAssistantText } : msg
              )
            );
          },
          ragConfig.similarityThreshold
        );

        // Finalize assistant message
        setMessages((prev) =>
          prev.map((msg) =>
            msg.id === assistantMsgId
              ? {
                  ...msg,
                  text: result.text,
                  isStreaming: false,
                  mode: result.mode,
                  citations: result.citations,
                }
              : msg
          )
        );
      } catch (err) {
        console.error('Error during RAG query:', err);
        setMessages((prev) =>
          prev.map((msg) =>
            msg.id === assistantMsgId
              ? {
                  ...msg,
                  text: `An error occurred: ${err instanceof Error ? err.message : String(err)}`,
                  isStreaming: false,
                }
              : msg
          )
        );
      } finally {
        setIsGenerating(false);
      }
    },
    [isGenerating, vectorStore, webLLM, ragConfig]
  );

  // Jump from citation click directly to PDF Document Viewer
  const handleOpenInPDFViewer = useCallback(
    (docId: string, page: number, chunkId: string) => {
      setSelectedPdfDocId(docId);
      setTargetPdfPage(page);
      setHighlightPdfChunkId(chunkId);
      setCurrentView('documents');
    },
    []
  );

  // Handler: Select query from evaluation chips
  const handleSelectEvaluationQuery = useCallback(
    (query: EvaluationQuery, autoRun = true) => {
      setSelectedEvaluationQueryId(query.id);
      if (autoRun) {
        handleExecuteQuery(query.query);
      }
    },
    [handleExecuteQuery]
  );

  return (
    <div className="h-[100dvh] max-h-[100dvh] bg-slate-950 text-slate-100 flex flex-col font-sans selection:bg-indigo-500 selection:text-white overflow-hidden">
      {/* 1. Global Header with View Switcher, Stats, and Actions */}
      <Header
        currentView={currentView}
        onViewChange={setCurrentView}
        gpuStatus={gpuStatus}
        checkingGPU={checkingGPU}
        storeStats={storeStats}
        isCorpusLoading={isCorpusLoading}
        corpusLoadStage={corpusLoadStage}
        corpusProgress={corpusProgress}
        hasCachedCorpus={hasCachedCorpus}
        llmState={llmState}
        onLoadCorpus={handleLoadCorpus}
        onUploadCustomFile={handleUploadCustomFile}
        onInitializeLLM={handleInitializeLLM}
        onOpenSettings={() => setIsSettingsOpen(true)}
      />

      {/* Main Workspace based on current view */}
      <main className="flex-1 min-h-0 max-w-7xl w-full mx-auto p-2 sm:p-4 flex flex-col overflow-hidden">
        {/* VIEW 1: ASSISTANT & CHAT (Strictly Pinned to Viewport) */}
        {currentView === 'chat' && (
          <div className="flex-1 min-h-0 flex flex-col overflow-hidden gap-2">
            {/* Quick Evaluation Query Bar (Collapsible) */}
            <div className="shrink-0">
              <EvaluationQueryBar
                selectedQueryId={selectedEvaluationQueryId}
                onSelectQuery={handleSelectEvaluationQuery}
              />
            </div>

            {/* Chat Interface Container taking remaining height with pinned input */}
            <div className="flex-1 min-h-0 overflow-hidden flex flex-col">
              <ChatInterface
                messages={messages}
                isGenerating={isGenerating}
                onSendMessage={handleExecuteQuery}
                onInspectCitation={(chunk, score) => setInspectedChunk({ chunk, score })}
                onOpenDevTools={(tab) => {
                  if (tab) setDevToolsTab(tab as 'chunks' | 'search' | 'prompt' | 'diagnostics');
                  setCurrentView('devtools');
                }}
              />
            </div>
          </div>
        )}

        {/* VIEW 2: PDF DOCUMENTS & VISUAL CHUNKS VIEWER (Viewport Constrained) */}
        {currentView === 'documents' && (
          <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
            <PDFViewer
              documents={manifest}
              allChunks={allChunks}
              selectedDocId={selectedPdfDocId}
              targetPage={targetPdfPage}
              highlightChunkId={highlightPdfChunkId}
              onSelectDocument={(docId) => setSelectedPdfDocId(docId)}
              onAskAboutChunk={(chunk) => {
                let clean = chunk.text.trim();
                const prefixMatch = clean.match(/^\[Document:[^\]]+\]\s*/);
                if (prefixMatch) clean = clean.slice(prefixMatch[0].length);
                const queryText = `According to ${chunk.docId} page ${chunk.page}, what is stated regarding: "${clean.slice(0, 120)}..."?`;
                handleExecuteQuery(queryText);
              }}
            />
          </div>
        )}

        {/* VIEW 3: DEVTOOLS & INSPECTOR */}
        {currentView === 'devtools' && (
          <div className="flex-1 min-h-0 rounded-2xl overflow-hidden border border-slate-800 shadow-2xl flex flex-col">
            <DevToolsDrawer
              isOpen={true}
              activeTab={devToolsTab}
              onTabChange={setDevToolsTab}
              onClose={() => setCurrentView('chat')}
              allChunks={allChunks}
              latestSearchResults={latestSearchResults}
              queryVectorSample={queryVectorSample}
              assembledPrompt={assembledPrompt}
              gpuStatus={gpuStatus}
              storeStats={storeStats}
              llmState={llmState}
              similarityThreshold={ragConfig.similarityThreshold}
              onInspectChunk={(chunk, score) => setInspectedChunk({ chunk, score })}
              retrievalMode={retrievalMode}
              onRetrievalModeChange={setRetrievalMode}
              latestSufficiency={latestSufficiency}
              onRunComparisonQuery={(q) => handleExecuteQuery(q)}
            />
          </div>
        )}

        {/* VIEW 4: ARCHITECTURE & ABOUT (Scrollable content) */}
        {currentView === 'about' && (
          <div className="flex-1 min-h-0 overflow-y-auto pr-1">
            <AboutView
              onOpenSettings={() => setIsSettingsOpen(true)}
              onNavigateToTab={(tab) => setCurrentView(tab)}
            />
          </div>
        )}
      </main>

      {/* Settings & Model Swap Modal */}
      <SettingsModal
        isOpen={isSettingsOpen}
        onClose={() => setIsSettingsOpen(false)}
        config={ragConfig}
        onUpdateConfig={(updates) => setRagConfig((prev) => ({ ...prev, ...updates }))}
        onReindexCorpus={() => handleLoadCorpus(true)}
        onSwitchLLM={handleSwitchLLM}
        isReindexing={isCorpusLoading}
        llmState={llmState}
      />

      {/* Chunk Modal for Full Inspectability with direct link to PDF Viewer */}
      <ChunkModal
        isOpen={Boolean(inspectedChunk)}
        chunk={inspectedChunk?.chunk ?? null}
        score={inspectedChunk?.score}
        onClose={() => setInspectedChunk(null)}
        onOpenInPDFViewer={handleOpenInPDFViewer}
      />
    </div>
  );
};

export default App;
