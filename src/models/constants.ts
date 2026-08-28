export const CTX_HEADROOM_GB = 0.8;      // KV-cache/context room on top of weights
export const CPU_OVERHEAD_GB = 2;        // runtime + context when running on CPU
export const OS_RESERVE_FRACTION = 0.25; // leave a quarter of RAM to the OS
export const Q4_GB_PER_B = 0.6;          // Q4 quantization: ~0.6 GB per billion params
export const TIMEOUT_MS = 10_000;        // network timeout for any live catalog source

// The live pool is ~318 usable models after filtering and de-duplication, so this is a safety rail
// on render cost, not an editorial cut — the webview pages through everything that fits.
export const MAX_RESULTS = 200;
export const PAGE_SIZE = 25;             // rows per page in the webview pager
