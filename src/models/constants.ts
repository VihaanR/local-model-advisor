export const GPU_BUFFER_GB = 0.5;        // llama.cpp compute buffers on the GPU, on top of weights + KV cache
export const CPU_RUNTIME_GB = 1;         // runtime + compute buffers when running from system RAM
export const OS_RESERVE_FRACTION = 0.25; // leave a quarter of RAM to the OS
export const DEFAULT_CONTEXT_TOKENS = 4096; // Ollama's default below 24 GiB of VRAM
/** Setting value meaning "size for whatever context `ollama run` would pick on this machine". */
export const AUTO_CONTEXT = 0;
export const CONTEXT_CHOICES = [AUTO_CONTEXT, 2048, 4096, 8192, 16384, 32768, 65536, 131072] as const;

/**
 * Ollama's default context by VRAM (docs/context-length.mdx, checked 2026-11-28): 4k below 24 GiB,
 * 32k from 24 to 48 GiB, 256k at 48 GiB and up. Ollama then caps it at the model's trained context.
 * The thresholds allow half a GiB of slack: a "24 GB" card reports ~23.99 GiB.
 */
export function ollamaDefaultContext(vramGB: number): number {
	if (vramGB >= 47.5) { return 262_144; }
	if (vramGB >= 23.5) { return 32_768; }
	return DEFAULT_CONTEXT_TOKENS;
}
/**
 * Trained context assumed for a row with no metadata (bundled catalog, GPT4All) when the context is
 * automatic. Ollama caps the auto context at the GGUF's trained length, which for those older models
 * is rarely above 32k; charging them the full 256k would drop models that fit.
 */
export const UNKNOWN_TRAINED_CONTEXT = 32_768;
export const TIMEOUT_MS = 10_000;        // network timeout for any live catalog source

// The live pool is ~318 usable models after filtering and de-duplication, so this is a safety rail
// on render cost, not an editorial cut — the webview pages through everything that fits.
export const MAX_RESULTS = 200;
export const PAGE_SIZE = 25;             // rows per page in the webview pager

/** How many top-ranked Hugging Face repos get their real per-quant file sizes looked up per scan. */
export const REFINE_COUNT = 50;
export const REFINE_CONCURRENCY = 8;
/** Wall-clock budget for all size lookups together; whatever has not answered keeps its estimate. */
export const REFINE_BUDGET_MS = 4_000;

export const CACHE_FRESH_MS = 6 * 3_600_000;       // reuse the live pool without refetching
export const CACHE_MAX_AGE_MS = 30 * 24 * 3_600_000; // oldest pool still shown when offline
