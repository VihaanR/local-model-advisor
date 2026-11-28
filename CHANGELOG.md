# Change Log

## 0.3.0 — Real sizes, capability ranking and run in terminal

- **Changed: multiple GPUs count together.** VRAM is summed across cards of
  one vendor (Ollama splits a model across them), with a compute buffer
  reserved per card. Cards under 2 GB are not pooled.

- **Fixed:** clicking a filter chip no longer drops keyboard focus to the top
  of the view.
- **Changed: real sizes and a recommended quant per model.** Parameter counts
  come from Hugging Face's GGUF metadata, so models whose names carry no size
  (about a quarter of the top 500) are no longer dropped. The top 50 repos get
  their real per-quant file sizes, each row picks the best quant that fits, and
  the copied command includes it (`ollama run hf.co/<repo>:Q6_K`). Repos with
  no GGUF weights are dropped.
- **Changed:** memory estimates include a KV cache that scales with model size
  and the new `localModelAdvisor.contextLength` setting, replacing the fixed
  0.8 GB / 2 GB allowances. The default matches Ollama's own VRAM-based
  default context (4k / 32k / 256k), capped at each model's trained maximum.
- **Changed: ranking favours capability, not popularity.** The top pick used
  to be the most-downloaded model that fit, usually a 1B to 3B model even on a
  24 GB GPU. Within a tier, results now rank by model size (MoE judged by its
  effective size), with popularity as a tiebreak and a speed penalty for big
  models running off the GPU.
- **Changed: HYBRID shows how much runs on the GPU** (`HYBRID 62%`), and needs
  at least 25% on the GPU. A model that fits VRAM and RAM combined, but not RAM
  alone, is now offered instead of dropped.
- **Added: run in terminal.** Each row has a **▶ pull & run** button that runs
  its `ollama run` command in an integrated terminal. If Ollama is running,
  models it already has are marked **installed** (checked on `127.0.0.1` only).
- **Added: catalog cache.** The live model list is kept for 6 hours, so
  rescans skip the catalog download. When offline, the last fetched list (up to 30 days
  old) is shown, dated, instead of the bundled catalog.
- **Release:** the Publish workflow now refuses an already-tagged version and
  tags `vX.Y.Z` after a successful publish.
- **Fixed:** NVIDIA cards on Windows that WMI reports as 4 GB now use the
  real VRAM from nvidia-smi.
- **Fixed:** integrated GPUs no longer count shared system RAM as VRAM, which
  could rank a model as GPU-fit on a laptop with no discrete card.
- **Changed:** Apple silicon uses the macOS GPU memory limit (2/3 of RAM up to
  36 GB, 3/4 above) instead of a flat 65%, and never shows HYBRID.
- **Docs:** the README privacy section now lists the GPT4All catalog request,
  which 0.2.0 already makes.

## 0.2.0 — Sidebar, pagination and sorting

- **Moved to the sidebar.** The advisor now lives in its own activity-bar view
  instead of an editor tab, and opens idle — nothing runs until SCAN is clicked.
  Re-opening replays the last results rather than re-scanning. The editor-tab
  panel is removed.
- **Every fitting model, paginated.** The 12-result cap is gone; results are
  paged 25 at a time with a numbered pager. The Hugging Face query now fetches
  500 rows (~318 usable after filtering), capped at 200 results.
- **Sorting** — 9 orderings: Recommended, Params ↓/↑, Most downloaded, Size ↑,
  Name A–Z, Source site, Company of origin, Model family. Sorting is
  client-side and instant. Every ordering breaks ties on fit score, so the
  best-fitting model still leads each group.
- **Company and family** are resolved from each model's Hugging Face
  `base_model:` lineage rather than the repository owner (usually a
  re-packager). An unrecognised org shows its real slug; an unresolvable one
  shows `Unknown` — never a guess.
- Narrow-first layout that works at a ~300px sidebar width and expands when the
  view is dragged wider.

## 0.1.0 — Initial release

- Hardware scan (CPU, RAM, GPU/VRAM) via systeminformation
- Live Hugging Face GGUF catalog with bundled offline fallback
- VRAM/RAM-aware fit tiers (GPU TURBO / HYBRID / CPU OK) and ranking
- Neon terminal webview UI with tier filters
- One-click `ollama run` command copy
- Optional Hugging Face token via SecretStorage
