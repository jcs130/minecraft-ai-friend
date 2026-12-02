# Unified Hybrid Retrieval, Dual-Protocol System 1 & Streamlined RSI Architecture

## 1. Motivation & Design Principles

Previously, `agent-mc-world` accumulated strong but fragmented capabilities across memory (`GameMemoryBook`), vanilla/server reference lookup (`mc_knowledge`), skill manuals (`mc_help` / `mc_tool_help`), fast-decision routing (`DecisionPort` / `CombatDecisionLoop`), and self-improvement (`MethodLibrary`, `OperationExperienceBook`, `JitRL`, `Harness²`). Because those components were not connected into a single operational loop, online runs wrote thousands of operation evidence files while producing zero adopted reusable methods, zero System 1 tactical selections, and zero intent-based skill/reference recalls.

This design unifies **Retrieval**, **System 1 Fast Selection**, and **Streamlined RSI** under strict architectural invariants:

1. **Zero-dependency default**: Works offline out-of-the-box in pure Node/TypeScript (no Python bridge, no graph DB, no mandatory embedding daemon). External embeddings and System 1 models are opt-in upgrades that degrade gracefully.
2. **Retrieval vs. exact identifiers**:
   - **Hybrid retrieval** (BM25 lexical + curated zh↔en MC intent aliases + `cpuMemoryVector` cosine + optional remote embeddings fused via Reciprocal Rank Fusion) powers natural-language discovery for skills, tools, vanilla guides, server guides, game lessons, and verified methods.
   - **Exact identifiers** (item IDs, crafting recipes, coordinates, UUIDs, full skill/tool parameter schemas) are never approximated by embeddings: exact matches always receive strict priority, and skill/tool discovery always returns complete exact contracts.
3. **System 1 safety boundaries**:
   - System 1 (`DecisionPort`) operates strictly on **engine-validated closed candidate sets** with explicit confidence thresholds, staleness checks, and automatic abstention back to System 2.
   - System 1 never invents free-form code, alters long-term identity/goals, or loops unboundedly on blocked tasks (`maxAutoRecoveries = 1`).
4. **Online vs. offline RSI separation**:
   - **Online RSI (zero external deps)**: `OperationExperienceBook` → `RsiDistiller` (`mc_memory` `distill` & `blockedHints`) + explicit evidence-bound `MethodLibrary.promote` + per-revision execution health gating (`MethodLibrary.system1Candidates`).
   - **Offline forge (`Harness²`)**: Remains an offline pre-release workbench (`docs/harness2.md`) for batch-evaluating built-in routines against holdout fixtures, rather than an online runtime dependency for external plugins.

---

## 2. System Architecture

```mermaid
flowchart TB
  Query["Intent / Blocker / Battlefield Query"] --> UR["core/unified-retrieval.ts<br/>(BM25 + MC zh↔en Aliases + cpuMemoryVector + Optional Embeddings -> RRF)"]

  subgraph KnowledgeAndHelp["Discovery Entrypoints (Wire 1)"]
    UR --> SkillHelp["mc_help { query } -> core/skills.ts"]
    UR --> ToolHelp["mc_tool_help { query } -> src/client/tool-help.ts"]
    UR --> VanillaGuide["mc_knowledge (vanilla / server / all) -> core/knowledge.ts + core/server-guide.ts"]
  end

  subgraph OnlineRSI["Streamlined RSI Loop (Wire 2)"]
    Ops["OperationExperienceBook (operations/)"] --> Distill["core/rsi-loop.ts: RsiDistiller.distillOperations<br/>(mc_memory { action: 'experience', operation: 'distill' })"]
    Distill --> Lessons["GameMemoryBook (kind: 'lesson')"]
    ScriptRun["Saved method + completed mc.do with an observed effect"] --> Promote["core/method-library.ts: explicit promote<br/>+ Per-Revision Health Gate"]
    Lessons --> BlockedHints["Blocked Receipt Hint (bounded local lookup)"]
    Promote --> Sys1Pool["MethodLibrary.system1Candidates()<br/>Read: mc_script library candidates"]
  end

  UR --> BlockedHints
  UR --> Sys1Pool

  subgraph System1Router["Dual-Protocol System 1 (Wire 3)"]
    Port["src/decisions/openai-decision-port.ts<br/>createDecisionPort (native | openai-chat | openai-responses)"] --> Router["src/decisions/system1-router.ts: System1Router"]
    Sys1Pool --> Router
    BlockedHints --> Router
    KnowledgeAndHelp --> Router
    Router -->|Closed Candidates + Confidence Gate| Act["Tactic / Verified Method / 1-Shot Blocked Recovery"]
    Router -->|Low Confidence / Timeout / Unconfigured| Sys2["System 2 Main Loop (With Attached Hints & Candidates)"]
  end
```

---

## 3. Concrete Contracts & Implementation Targets

### 3.1 Unified Hybrid Retrieval (`core/unified-retrieval.ts`)
- `MC_INTENT_ALIASES` & `expandIntentQuery(query)`: Expands Chinese/English Minecraft domain terms (`修耐久`/`铁砧` ↔ `anvil`, `洗附魔` ↔ `grindstone`, `水下换气` ↔ `swim water respiration door`, `烧炼` ↔ `smelt furnace`, `坐船` ↔ `boat ride`, `庇护所` ↔ `shelter bed sleep`, `风筝` ↔ `bow kite`, etc.).
- `rankHybridDocuments(docs, query, options)`: Pure synchronous hybrid scorer fusing lexical BM25-style TF-IDF (field-weighted `title`/`tags` > `text`) and `cpuMemoryVector` cosine similarity via `1 / (60 + rank)` RRF plus exact-match priority (`exactBoost`).
- `rankHybridDocumentsAsync(docs, query, options)`: Re-ranks at most 12 local matches with an optional bounded embeddings request. A 128-entry content-hash cache retains only document vectors. A missing or unavailable provider keeps the local order.
- Integrated callers:
  - `mc_help { query, limit? }` (`core/skills.ts`, `core/world-declarations.ts`) → returns full exact parameter contracts of Top-K matching skills.
  - `mc_tool_help { query, limit? }` (`src/client/tool-help.ts`) → returns Top-K matching tools. Inspect a result with `name` to get the exact parameter contract.
  - `mc_knowledge { source: 'vanilla' | 'server' | 'all', query }` (`core/knowledge.ts`, `core/server-guide.ts`, `core/world.ts`) → unified multi-bucket pre-action recall across `vanilla`, `server`, `skills`, `memory`, and `methods`.

Example queries are “坐船过海” for `ride`, “修理耐久” for `anvil`, and “怎么看建筑外观” for `mc_review_view` and the bundled camp repair guide.

Optional client profile field `world.retrievalEmbeddings` takes `{ endpoint, model, apiKeyEnv?, timeoutMs? }`. Use a full HTTPS or loopback HTTP `/embeddings` URL. Supply credentials only through a named process environment variable. The timeout defaults to 400 ms and permits 100–1000 ms. Omit the object for zero network calls from discovery. Only the bounded query and matching built-in skill descriptions from `mc_knowledge({source:"all",query})` enter the embedding request. Server guides, scoped lessons and saved methods are searched locally. Explicit `mc_memory` operations retain the configured memory backend.

### 3.2 Streamlined RSI & Distiller (`core/method-library.ts`, `core/rsi-loop.ts`)
- `mc_script { library: { op: 'promote', id, reason } }` explicitly adopts a version after its latest native execution completes and records a client-visible position, block/entity, inventory, or window change. Promotion binds the execution ID and receipt hash to the immutable review and selection. The supplied reason remains an agent assessment. The receipt does not establish goal completion or comparative improvement.
- Per-revision `MethodStats` counts distinct terminal executions. Completed scripts without an observed effect count against eligibility. Cancellations are recorded separately and excluded from the failure streak and success rate.
- `mc_script { library: { op: 'candidates', query } }` inspects `MethodLibrary.system1Candidates()`. Eligibility requires an explicitly adopted version with qualifying evidence, matching server rules, fewer than two consecutive failures, and a success rate of at least 50% after three evaluated runs. The readout never starts a body action.
- `mc_memory { action: 'experience', operation: 'distill' }` groups distinct blocked, partial, or failed native executions within the memory scope. Lessons retain original operation IDs and a durable signature for repeat runs. Their summaries describe the recorded pattern and preserve uncertainty about causes.
- `MinecraftWorld.onTaskReport` can attach relevant historical lessons or method candidates to blocked and partial live receipts. The lookup is local and bounded. Advice does not change the original terminal status.

### 3.3 Dual-Protocol System 1 & `System1Router` (`src/decisions/openai-decision-port.ts`, `src/decisions/system1-router.ts`)
- `createOpenAiDecisionPort` & unified `createDecisionPort`: Exposes standard `/v1/chat/completions` (`openai-chat`) and `/v1/responses` (`openai-responses`) fast models alongside the existing `native` `DecisionPort` JSON protocol, enforcing bounded HTTP reads, timeouts, and strict option-set validation.
- `System1Router`:
  - `selectTacticOrMethod`: Combines base tactical options with `MethodLibrary.system1Candidates(...)`, queries `DecisionPort` with `minConfidence` (default `0.72`), and abstains safely when confidence is insufficient or unconfigured.
  - `rerankRecall`: Optional ~400ms contextual re-ranking over Top-6 hybrid recall items given current backpack/health/dimension scene, falling back cleanly to hybrid order.
  - `selectBlockedRecovery`: Enforces `maxAutoRecoveries = 1`, attaches `RsiDistiller.blockedHints`, and either picks 1 high-confidence (`>= 0.80`) recovery candidate or defers immediately to System 2 with hints attached.
