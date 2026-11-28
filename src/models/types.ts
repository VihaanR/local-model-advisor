export type FitTier = 'gpu' | 'hybrid' | 'cpu' | 'none';

export interface HardwareInfo {
	cpuModel: string;
	physicalCores: number;
	ramGB: number;
	gpuModel: string | null;
	/** GPU memory budget in GB: dedicated VRAM, or the Metal wired limit on unified memory. */
	vramGB: number;
	/** Apple silicon: GPU and CPU share one pool, so partial offload (HYBRID) does not apply. */
	unifiedMemory: boolean;
	/** Cards pooled into `vramGB` when more than one; absent means a single GPU (or none). */
	gpuCount?: number;
}

export type ModelProvider = 'huggingface' | 'gpt4all';

export interface ModelRecommendation {
	name: string;
	modelId: string;
	paramsB: number;
	/** Q4_K_M estimate on the raw row; on a `ScoredModel`, the size of the chosen quant. */
	estimatedSizeGB: number;
	minRamGB: number;
	/** The model's trained context length; Ollama never allocates more than this. */
	maxContextTokens?: number;
	/** Real file size per quant (GiB), when the repo listing or catalog provides it. */
	quantSizesGB?: Record<string, number>;
	downloads: number;
	likes: number;
	hfUrl: string;
	/** Which catalog the row came from. */
	provider: ModelProvider;
	/** Origin org, resolved from HF lineage by `taxonomy.ts` — `'Unknown'` rather than guessed. */
	company: string;
	/** Model line label, e.g. `Qwen3`, `Meta-Llama-3.1`. */
	family: string;
}

export interface ScoredModel extends ModelRecommendation {
	tier: FitTier;
	score: number;
	/** The quant chosen for this machine, e.g. `Q5_K_M`. */
	quant: string;
	/** True when the quant's file exists in the repo, so `ollama run hf.co/<repo>:<quant>` works. */
	quantVerified: boolean;
	/** Share of the model (weights + KV cache) that fits on the GPU, 0 to 100. */
	gpuPercent: number;
	/** Already pulled into the local Ollama, when Ollama is running. */
	installed?: boolean;
}

/** `cached` = live sources failed, so this is the last pool fetched successfully (see `cachedAt`). */
export type CatalogSource = 'live' | 'cached' | 'fallback';

/** `empty` means every live source answered successfully but yielded no usable model — an
 *  upstream/index problem, distinct from a transport failure and from weak hardware. */
export type FetchFailureReason = 'network' | 'auth' | 'rate-limit' | 'server' | 'empty' | 'unknown';

export type ExtensionToWebview =
	| { type: 'scanning' }
	| { type: 'hardware'; hardware: HardwareInfo }
	| {
		type: 'models'; models: ScoredModel[]; source: CatalogSource; reason?: FetchFailureReason;
		contextTokens?: number;
		/** Epoch ms the cached pool was fetched, when `source` is `cached`. */
		cachedAt?: number;
	}
	| { type: 'error'; message: string };

export type WebviewToExtension =
	/** Posted once the webview script has loaded. A view resolves lazily, so the host can otherwise
	 *  post results into a webview that does not exist yet; on `ready` the host replays them. */
	| { type: 'ready' }
	| { type: 'scan' }
	| { type: 'openExternal'; url: string }
	| { type: 'copy'; text: string }
	/** Run a validated `ollama run` command in an integrated terminal. */
	| { type: 'runInTerminal'; text: string };
