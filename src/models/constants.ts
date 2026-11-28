export const GPU_BUFFER_GB = 0.5;        // llama.cpp compute buffers on the GPU, on top of weights + KV cache
export const CPU_RUNTIME_GB = 1;         // runtime + compute buffers when running from system RAM
export const OS_RESERVE_FRACTION = 0.25; // leave a quarter of RAM to the OS
export const DEFAULT_CONTEXT_TOKENS = 4096; // what `ollama run` allocates unless told otherwise
export const CONTEXT_CHOICES = [2048, 4096, 8192, 16384, 32768] as const;
export const TIMEOUT_MS = 10_000;        // network timeout for any live catalog source

// The live pool is ~318 usable models after filtering and de-duplication, so this is a safety rail
// on render cost, not an editorial cut — the webview pages through everything that fits.
export const MAX_RESULTS = 200;
export const PAGE_SIZE = 25;             // rows per page in the webview pager

/** How many top-ranked Hugging Face repos get their real per-quant file sizes looked up per scan. */
export const REFINE_COUNT = 50;
export const REFINE_CONCURRENCY = 8;
