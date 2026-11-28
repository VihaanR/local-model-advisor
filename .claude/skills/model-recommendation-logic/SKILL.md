---
name: model-recommendation-logic
description: Use when changing how Local Model Advisor sizes, filters, scores, or fetches models (src/models/*, src/hardware.ts) — documents the estimation constants, fit-tier rules, fallback catalog policy, and the TDD requirement
---

# Model Recommendation Logic — Domain Rules

The recommendation engine's correctness IS the product. Every change here follows TDD: failing vitest test first (`npx vitest run <file>`), then implementation.

## Module map

| File | Role | Tests |
|---|---|---|
| `src/models/estimate.ts` | name → param count (fallback to HF metadata) | `estimate.test.ts` |
| `src/models/quant.ts` | quant bpw table, size estimates, tree → per-quant sizes, KV cache | `quant.test.ts` |
| `src/models/command.ts` | `ollama run` command, quant tag only when verified | `command.test.ts` |
| `src/models/score.ts` | hardware fit tiers + ranking | `score.test.ts` |
| `src/models/taxonomy.ts` | HF lineage → company + family | `taxonomy.test.ts` |
| `src/models/sort.ts` | the 9 user-facing orderings | `sort.test.ts` |
| `src/models/fetch.ts` | HF API + fallback + orchestration | `fetch.test.ts` (fetch mocked via `vi.stubGlobal`) |
| `src/models/catalog.json` | bundled offline fallback | covered by fetch tests |
| `src/models/types.ts` | all shared interfaces + webview protocol | — |
| `src/hardware.ts` | `scanHardware()` shell + pure `deriveHardware()` | `hardware.test.ts` (test the pure function only; never mock `systeminformation` internals) |

Pure logic never imports `vscode` or `systeminformation` — keep shells thin so vitest can run everything fast.

## Constants (change = update tests + the UI footnote in `src/webview/main.ts`)

- **Params**: `resolveParamsB` takes the larger of HF's `gguf.total` and the name parse. Names miss ~24% of the pool; `gguf.total` can describe an auxiliary file. Larger is the conservative choice.
- **Size**: GiB everywhere (matches RAM). Estimates are `params × bpw / 8` from the `BPW` table in `quant.ts` (Q4_K_M 4.9, Q8_0 8.5, measured from real files). The top `REFINE_COUNT` (50) HF repos get real per-quant sizes from `/api/models/<id>/tree/main?recursive=true`; a repo with no GGUF weights is dropped, a failed or unparseable lookup keeps the estimate.
- **Parsing order matters**: MoE pattern (`8x7B` → 56) BEFORE single pattern (`(\d+(?:\.\d+)?)\s*b\b`), otherwise `8x7B` reads as 7. The `\b` guard stops `8bit` matching as 8B.
- **KV cache**: `kvCacheGB(params, ctx)` = `54 KiB × params^0.42` per token, fitted to GQA models (Llama 3 8B 128 KiB, 70B 320 KiB). Context comes from the `localModelAdvisor.contextLength` setting; its default `0` (auto) mirrors Ollama's VRAM-based default (`ollamaDefaultContext`: 4k below 24 GiB, 32k to 48 GiB, 256k above), and every model is capped at its `gguf.context_length` (`effectiveContext`). Under auto, a row with no context metadata (bundled catalog, GPT4All) assumes `UNKNOWN_TRAINED_CONTEXT` (32k) via `assumeTrainedContext`; an explicit setting is honoured as asked.
- **Fit tiers** (`classifyFit(size, hw, kv)`): `f = gpuFraction` = share of `size + kv` that fits in `vramGB - 0.5 × gpuCount` (one compute buffer per card) (all-or-nothing on unified memory). `gpu` if `f = 1`; `none` if `(size + kv) × (1 - f) + 1 > ramGB × 0.75`; `hybrid` if `f ≥ 0.25`; else `cpu`. A model too big for RAM alone can be `hybrid` when VRAM takes part of it.
- **Quant choice** (`chooseQuant`): best tier any quant reaches, then the highest quality in it, capped at Q8_0 on GPU and Q4_K_M off GPU. Below 3.5 bpw is never offered. The copy command carries `:<quant>` only when `quantVerified` (the file exists); an unverified row is sized as Q4_K_M and shown as `Q4_K_M?`, because the untagged command loads the repo's default file, usually but not always Q4_K_M. Size lookups share a `REFINE_BUDGET_MS` (4 s) deadline, so a slow tree endpoint cannot hold the scan.
- **Score**: tier weight (gpu 30000 / hybrid 20000 / cpu 10000) + `withinTierScore`, bounded under ~2000 so tier always dominates. Within a tier: `120 × log2(effective + 1)` where effective = `sqrt(total × active)` for MoE (active parsed from `A3B` names), minus `2 × 120 × log2` of active params beyond the tier's speed cap (gpu none, hybrid 32B, cpu 8B); plus `50 × log10(downloads + 1)`; plus `300 × f` on hybrid. Golden hardware profiles in `score.test.ts` pin the top pick per machine class: change them only with a reason. Top `MAX_RESULTS` (200) returned.
- **Sorting** (`src/models/sort.ts`, client-side in the webview): 9 orderings (`SORT_KEYS`). Every comparator falls back to `score` descending on a tie, so the grouping sorts (`provider`/`company`/`family`) still surface the best-fit model first inside each group — this tie-break is the part most likely to be dropped on a change, so it's covered by an `it.each(SORT_KEYS)` test in `sort.test.ts`.
- **Provider** (`ModelRecommendation.provider: 'huggingface' | 'gpt4all'`): which catalog a row came from, set once by the fetcher. Also one of the sort keys ("Source site").
- **Apple silicon**: unified memory → `vramGB` is the macOS Metal wired limit, `ramGB × 2/3` up to 36 GB and `ramGB × 3/4` above (driver-reported VRAM is meaningless there). `unifiedMemory: true` suppresses the HYBRID tier, since there is no separate pool to offload into.
- **Multi-GPU**: `vramGB` sums dedicated VRAM across cards of the best card's family (NVIDIA / AMD / Intel, since Ollama splits across one backend), skipping cards under 2 GiB. `gpuCount` (set only when > 1) makes `gpuFraction` charge `GPU_BUFFER_GB` per card. `gpuModel` reads `2× <model>` or `A + B`.
- **VRAM source**: prefer `memoryTotal` (nvidia-smi) over `vram`, because Windows WMI `AdapterRAM` is 32-bit and caps near 4 GB. Controllers with `vramDynamic: true` (integrated GPUs sharing system RAM) count as 0 VRAM; they can still be named when no discrete card exists. The best card anchors the multi-GPU pool above.
- **Virtual GPUs** (`basic render|virtual|remote|parsec`) are filtered out before picking the best controller.

## Data source policy

- Two live sources, fetched in parallel via `Promise.allSettled` and merged: Hugging Face (`https://huggingface.co/api/models?filter=gguf&pipeline_tag=text-generation&sort=downloads&limit=500`) and GPT4All (`https://gpt4all.io/models/models3.json`, no auth). `limit=500` was chosen over 1000 for result *quality* (rank 500+ is obscure repackagings), not performance — measured flat latency (~300–400ms) at every limit tested. The webview pages the result at `PAGE_SIZE` (25, `src/models/constants.ts`) per page with a numbered pager, not a top-N cut. Both sources use `TIMEOUT_MS` (10s, `src/models/constants.ts`). HF's token is optional `Authorization: Bearer` from SecretStorage (`src/secrets.ts`) — never logged or persisted anywhere else. GPT4All has no auth.
- `company`/`family` are resolved once, at fetch time, via `resolveOrigin` (`src/models/taxonomy.ts`) — from the HF `base_model:` tag lineage, falling back to the row's own owner, **never** from parsing the model name against a curated pattern table. ~32% of HF owners are repackagers (`bartowski/gemma-2-9b-it-GGUF` is Google's model, not bartowski's); resolving from data instead of a hand-maintained table means an org this project has never seen still displays as its real slug rather than being guessed at or dropped into "Other". `tags` only exists at fetch time, so this must not be deferred to scoring or the UI. GPT4All rows have no tags, so their lineage stops at the owner in the HF resolve URL.
- GPT4All rows whose `url` isn't a `huggingface.co/{owner}/{repo}/resolve/...` link are skipped entirely (some entries self-host on `gpt4all.io`) — there's no HF repo to power the "Open on Hugging Face" button or the `ollama run hf.co/{modelId}` copy command for those.
- GPT4All's `estimatedSizeGB` comes from the catalog's own real `filesize` (bytes → GiB), not the `paramsB × Q4_GB_PER_B` estimate used for HF — it's a measured file, not a guess. `minRamGB`, however, is always computed with the project's own formula (`ceil((size + CPU_OVERHEAD_GB) / (1 - OS_RESERVE_FRACTION))`) for every source, including GPT4All — never a source's own RAM-requirement field. Mixing methodologies across sources would reintroduce cross-source inconsistency.
- GPT4All entries get `downloads: 0, likes: 0` (the catalog has no popularity data) — deliberately not faked. Tier always dominates popularity, so a GPT4All entry only displaces an HF entry within the same tier when there's room left after more-downloaded HF entries; this is correct, honest behavior.
- The merged live pool is de-duplicated by `dedupeByName` (`src/models/dedupe.ts`) before scoring, collapsing re-packaged/duplicate listings of the same underlying model and keeping the highest-download variant.
- Live results only fall back to `catalog.json` when **both** sources fail (or return nothing); the UI shows the amber OFFLINE banner via `source: 'fallback'`. Never let a network error reach the user as a raw exception. If either source succeeds, its results are used and `source: 'live'`.
- `catalog.json` entries store `paramsB`, `company` and `family` explicitly (bypasses name parsing and lineage resolution — see Phi-3.5-mini). They're hand-curated because these rows are mostly repackager-owned with no `tags` to resolve lineage from; `loadFallbackCatalog()` adds `provider: 'huggingface'` for every row (every bundled entry is a `huggingface.co` URL). A row missing `company`/`family` fails `isModelRecommendation()` and is silently dropped, not `NaN`'d — the "keeps every bundled row" test in `fetch.test.ts` catches a hand-edit that forgets a field. **Before each release**: refresh download counts and swap in currently-popular models; keep ≥10 entries spanning ~1B to ~56B so every hardware class gets results.
