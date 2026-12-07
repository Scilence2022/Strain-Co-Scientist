# Strain Co-Scientist — Deep Improvement Development Plan

> Language / 语言: **English** | [简体中文](./DEVELOPMENT_PLAN.zh-CN.md)

## 1. Executive Summary

**Strain Co-Scientist** implements a multi-agent Co-Scientist architecture adapted to industrial microbial strain engineering, combined with a closed Design–Build–Test–Learn (DBTL) loop, scoped project knowledge, and deterministic Elo replay.

This roadmap defines a three-phase evolution (**P0 → P1 → P2**) to transition the application from a rigorous LLM-driven hypothesis workspace into a **computationally grounded, auditable, wet-lab-ready strain engineering platform**.

| Phase | Horizon | Theme | Core Outcome |
| :--- | :--- | :--- | :--- |
| **P0** | Immediate | Reliability, Pipeline Reconnection, Security & Cost Observability | Eliminate latent bugs/races, connect dormant reasoning inputs, secure credentials at rest, harden LLM transport, and expose token usage & caching |
| **P1** | Mid-term | Knowledge Compounding, Citation Grounding & Extensible Tooling | Prevent citation hallucinations, introduce three-tier lab knowledge with hybrid retrieval, generalize MCP tool-use, and migrate storage to SQLite + FTS5 |
| **P2** | Long-term | Mechanistic Computational Core & Experimental Design | Add deterministic GEM/FBA/thermodynamics hard verification, dynamic metabolic databases, strain genotype lineage, DoE batch optimization, and build-ready sequence exports |

---

## 2. Codebase Audit Summary (Baseline Findings)

A full review of `src/main/`, `src/shared/`, `src/renderer/`, and `tests/` identified high-impact gaps in the baseline architecture:

1. **Disconnected reasoning inputs**:
   - `Supervisor.parseGoal()` spends an LLM call producing `campaign.researchPlan` (`focusAreas`, `derivedConstraints`, `evaluationRubric`), but no agent prompt reads it.
   - Curated `pathway.reactions` (reactants, products, reversibility) are never injected into `hostBlock()` in `src/main/engine/prompts/index.ts`.
   - `MetaReviewAgent` generates `agentFeedback.ranking`, but `Supervisor` does not pass it to `RankingAgent`.
   - `observation` and `tournament` review modes are defined in prompts but never scheduled by `Supervisor`.
2. **Concurrency & initialization bugs**:
   - `Engine` instantiates `LiteratureLibrary` twice in its constructor (`Engine.ts`), leaving `KnowledgeRetrieval` holding a stale reference separate from `Engine.literature`.
   - `Supervisor.selectMatchPairs()` does not mark `topDebates` participants in `used`, allowing a top+recent design to run two overlapping matches in one `TaskQueue` batch and race on in-place `elo` / `wins` / `losses` mutations.
3. **Single-target genomic blind spot & host-incorrect fallback**:
   - `ReflectionAgent` and `Supervisor.augmentConstructs()` only inspect `targets[0]` across multi-gene designs.
   - When CodeXomics is disconnected, `augmentConstructs()` injects hardcoded *E. coli* lambda-Red advice (`40 nt homology arms`), which is misleading for hosts such as *C. glutamicum* or *P. pastoris*.
4. **Credential & transport hardening gaps**:
   - API keys and MCP tokens are persisted in plaintext inside `settings.json` rather than encrypted via OS keychain (`safeStorage`).
   - `OpenAICompatibleClient` lacks SSE streaming support, transient `429`/`5xx` exponential backoff retries, and structured capability handling.
   - LLM `usage` is discarded rather than accumulated per campaign/agent, and Anthropic Prompt Caching is unused.

---

## 3. Phase P0 — Immediate Reliability, Pipeline Reconnection & Observability (Completed)

> Status: **Completed** — verified via `npm run check` (`typecheck` + 180 tests across 22 suites + `electron-vite build`).

### P0.1 Core Correctness & Concurrency Safety
- [x] **Single `LiteratureLibrary` instance**: Remove duplicate construction in `src/main/engine/Engine.ts` so `Engine.literature` and `KnowledgeRetrieval` share one instance.
- [x] **Disjoint tournament match pairs per cycle**: Update `Supervisor.selectMatchPairs()` (`src/main/engine/Supervisor.ts`) to record all `topDebates` participants in `used`, preventing concurrent matches from mutating the same `StrainDesign` in parallel. Also prefer unplayed pairs over repeated rematches when alternatives exist.

### P0.2 Reconnecting Dormant Reasoning Pipelines
- [x] **Inject `campaign.researchPlan`**: Include `restatedGoal`, `focusAreas`, `derivedConstraints`, and `evaluationRubric` in `goalContext()` (`src/main/engine/prompts/index.ts`) whenever present.
- [x] **Inject structured `pathway.reactions`**: Render the curated reaction stoichiometry (`reactants <=> / => products`) inside `hostBlock()` so Generation, Reflection, Ranking, Evolution, and Meta-Review reason over the actual reaction network.
- [x] **Deliver `metaFeedback.ranking`**: Pass `feedback?.ranking` from `Supervisor` → `RankingAgent.match()` → `matchPrompt()`.
- [x] **Activate all Co-Scientist review modes**: Rotate `deep-verification`, `simulation`, `observation`, and `tournament` reviews cleanly in `Supervisor.planCycle()`.

### P0.3 Multi-Target Genomic Grounding & Honest Construct Augmentation
- [x] **Multi-target verification in `ReflectionAgent`**: Extract all unique gene targets from `design.interventions` (capped at 6 per review) and query `codexomics.checkGene()` concurrently, aggregating all findings into `geneEvidence`.
- [x] **Multi-target primer design without misleading templates**: In `Supervisor`, only schedule `augmentConstructs` when `ctx.codexomics.available` is true, and design primers across all unique targets (capped at 6). Never fabricate host-incorrect fallback primer advice when CodeXomics is offline.

### P0.4 Encrypted Credential Storage (`safeStorage`)
- [x] Add `src/main/memory/SecretStore.ts` wrapping Electron's `safeStorage` (`encryptString` / `decryptString`) with a versioned prefix (`enc:v1:<base64>`).
- [x] Encrypt all provider `apiKey` fields (default and named `profiles`) and MCP `accessToken` fields before writing `settings.json`, and decrypt transparently on load.
- [x] Maintain seamless backward compatibility with legacy plaintext `settings.json` files and degrade safely when OS keychain encryption is unavailable (e.g., headless CI/unit tests).

### P0.5 LLM Reliability, Prompt Caching & Token Usage Observability
- [x] **Anthropic Prompt Caching**: Send `system` as a structured text block with `cache_control: { type: 'ephemeral' }` in `AnthropicClient.ts`, and capture `cache_read_input_tokens` and `cache_creation_input_tokens` in `LLMUsage`.
- [x] **OpenAI-Compatible Streaming & Retry**:
  - Add bounded exponential backoff retry with jitter for transient HTTP `429`, `502`, `503`, `504` (honoring `Retry-After` and `AbortSignal`).
  - Support SSE streaming responses (`text/event-stream`) while seamlessly accepting standard JSON responses for non-streaming gateways and tests.
  - Extract provider/model compatibility quirks into an explicit capability helper instead of inline ad-hoc checks.
- [x] **Campaign Token Usage Tracking & UI Telemetry**:
  - Add `UsageTotals` (`inputTokens`, `outputTokens`, `cacheReadTokens`, `cacheCreationTokens`, `calls`, `byAgent`) to `CampaignSnapshot` (backfilled on legacy snapshots) and emit `usage-updated` events via `EngineContext` on every completed LLM call.
  - Add optional `maxTotalTokens` budget guard on `ComputeBudget` (backward-compatible) so the Supervisor terminates cleanly if a campaign hits its token cap.
  - Surface live token usage and cache-read efficiency in the Research Monitor (`Dashboard.tsx`) with full English and Simplified Chinese translations.

### P0 Acceptance Criteria
- `npm run check` (`typecheck` + `vitest` + `electron-vite build`) passes with zero errors.
- New unit and integration tests cover:
  - Disjoint match scheduling & zero duplicate `LiteratureLibrary` instances;
  - `researchPlan`, `pathway.reactions`, `metaFeedback.ranking`, and `observation`/`tournament` review scheduling;
  - Multi-target CodeXomics checks & absence of fake fallback primers;
  - `safeStorage` round-trip encryption + legacy plaintext migration;
  - OpenAI-compatible retry + SSE streaming + Anthropic prompt caching + campaign usage accounting & token budget termination.

---

## 4. Phase P1 — Knowledge Compounding, Citation Grounding & Extensible Tooling (Completed)

> Status: **Completed** — verified via `npm run check` (`typecheck` + 194 tests across 26 suites + `electron-vite build`).

### P1.1 Automated Citation Verification & Claim-Evidence Grounding
- [x] Integrate automated citation verification (`src/main/reference/citationVerifier.ts`) directly into `ReflectionAgent` (`full` / `deep-verification`): verify every `design.citations` entry against the saved project library, Crossref DOI/title lookup, and Europe PMC fallback (`verified`, `metadata-mismatch`, `unverified`, `contradicted`).
- [x] Display per-citation verification badges in `DesignsExplorer` and exported `experimentBrief` documents.

### P1.2 Three-Tier Knowledge Base & Hybrid Retrieval
- [x] Expand knowledge scoping into three tiers: **Project / Pathway** → **Chassis / Host (cross-project)** → **Lab Global**, with one-click promotion (`promoteKnowledgeEntry`) of validated findings into chassis- or lab-level priors in `KnowledgeEntries.tsx`.
- [x] Upgrade `KnowledgeRetrieval` with **Hybrid RAG** (strict BM25 + curated biological gene/enzyme synonym expansion in `src/shared/bioSynonyms.ts` + TF-IDF cosine similarity fused via Reciprocal Rank Fusion).
- [x] Upgrade `evidenceGraph.ts` with canonical biological entity normalization and feed graph-derived neighbor measurements (`evidenceSummaryForDesign`) back into `ReflectionAgent` and `EvolutionAgent` context.

### P1.3 Generic MCP Registry & Controlled Agent Tool-Use
- [x] Extend `McpManager` with a dynamic **MCP Server Registry** (`settings.mcp.servers`) supporting both `stdio` and `streamable-http` transports, encrypted access tokens, per-agent and per-tool allowlists, and runtime tool discovery.
- [x] Implement bounded multi-step tool-use (ReAct) grounding (`src/main/engine/ToolLoop.ts`) wired into `GenerationAgent`, `ReflectionAgent`, and `EvolutionAgent` with zero overhead when no registry servers are configured.

### P1.4 Storage Migration to SQLite (WAL + FTS5) & Portable `.scs` Archives
- [x] Implement an embedded SQLite (`node:sqlite` WAL + FTS5) backend (`src/main/memory/SqliteStorage.ts`) inside `Store`, preserving automatic migration from legacy `snapshot.json` directories and adding cross-project FTS5 BM25 search (`searchGlobalKnowledge`).
- [x] Add portable `.scs` project archive export and validated import (`src/main/memory/ProjectArchive.ts`) with full ID rebasing and UI controls in `Campaigns.tsx`.

---

## 5. Phase P2 — Mechanistic Computational Core & Experimental Science

### P2.1 Hybrid Neuro-Symbolic Metabolic Verification (GEM / FBA / Thermodynamics) (Completed in PR-A)
- [x] Build a dual-layer verification engine (`src/main/simulation/`): zero-dependency pure-TypeScript two-phase Simplex LP solver (`LpSolver.ts`), curated central-carbon stoichiometric models for all 6 built-in chassis (`CoreModels.ts`), deterministic FBA growth-ratio / essentiality / synthetic-lethality / electron-balance yield / MDF bottleneck verifier (`MetabolicVerifier.ts`), and an optional Python COBRApy/eQuilibrator GEM sidecar adapter (`GemSidecar.ts` + `scripts/metabolic_sidecar.py`) with automatic fallback.
- [x] Wire deterministic simulation into `ReflectionAgent` (`full` / `deep-verification` / `simulation`), `designToText()`, `DesignsExplorer.tsx` (with on-demand simulation trigger), and `experimentBrief` exports.
- [x] Upgrade `src/main/reference/metabolicReference.ts` and `MetabolicReference.tsx` to support dynamic KEGG pathway (`mapXXXXX`), reaction (`RXXXXX`), and EC lookups, keyword search (`searchMetabolicDatabase`), and one-click reaction import into the project's selected pathway.

### P2.2 Adaptive Coverage-Guided Search, Pareto Frontier & Uncertainty-Aware Ranking (Completed in PR-A)
- [x] Implement MAP-Elites quality-diversity coverage tracking (`src/main/engine/CoverageGrid.ts`) across metabolic categories × intervention complexity and `researchPlan.focusAreas` to guide `Supervisor` and `GenerationAgent`.
- [x] Add uncertainty-aware OpenSkill $(\mu, \sigma)$ rating replay and disjoint information-gain tournament pairing (`src/main/engine/tournament/Rating.ts`) alongside deterministic Elo weight replay.
- [x] Implement multi-objective Pareto frontier extraction and orthogonal wet-lab batch portfolio selection (`src/shared/pareto.ts`), surfaced in `DesignsExplorer.tsx`.
- [x] Upgrade `ProximityAgent` with `canonicalBioTerm` + cosine hybrid similarity, and add opt-in 3-stage separated-context multi-agent debate (`TournamentConfig.debateStyle = 'multi-agent'`) in `RankingAgent.ts` and `TournamentConfigEditor.tsx`.

### P2.3 Strain Genotype Lineage, Batch Assay Ingestion & DoE (Completed in PR-B)
- [x] Introduced `StrainInstance` persistence (`Store`, `ProjectArchive`, `Engine`, IPC, `Supervisor.empiricalPriors`) and `src/shared/strainLineage.ts` to model incremental real-world genotype trees (`WT → ΔldhA → ΔldhA ↑mvaE`), decompose single-edit marginal gains, and detect synergistic/antagonistic epistasis.
- [x] Added CSV/TSV batch fermentation & plate-assay ingestion (`src/shared/batchImport.ts`) with automatic replicate grouping (`mean ± SD`), paired control Welch's two-tailed t-test, carbon yield, specific productivity, and `LineageDoePanel.tsx` preview + batch import.
- [x] Added **Design of Experiments (DoE)** matrix generators (`src/shared/doe.ts`: single-factor deconvolution, Plackett-Burman screening, Promoter × RBS combinatorial grids) and spreadsheet-safe 96-well plate CSV export.

### P2.4 Bench-Ready Sequence & Construct Export (Design → Build) (Completed in PR-B)
- [x] Added host-specific molecular build rules (`HOST_BUILD_RULES` in `src/shared/buildPack.ts`) across built-in chassis, deterministic FASTA parsing, SpCas9 `NGG` sgRNA scanning, real flanking homology arm & primer design (strictly never fabricating DNA bases when sequences are omitted), and exporters for **GenBank (`.gb`)**, **SBOL3 JSON-LD (`.sbol.json`)**, **FASTA**, and **Primer Order CSV** integrated in `DesignsExplorer.tsx`.
