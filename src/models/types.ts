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
}

export type ModelProvider = 'huggingface' | 'gpt4all';

export interface ModelRecommendation {
	name: string;
	modelId: string;
	paramsB: number;
	estimatedSizeGB: number;
	minRamGB: number;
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
}

export type CatalogSource = 'live' | 'fallback';

/** `empty` means every live source answered successfully but yielded no usable model — an
 *  upstream/index problem, distinct from a transport failure and from weak hardware. */
export type FetchFailureReason = 'network' | 'auth' | 'rate-limit' | 'server' | 'empty' | 'unknown';

export type ExtensionToWebview =
	| { type: 'scanning' }
	| { type: 'hardware'; hardware: HardwareInfo }
	| { type: 'models'; models: ScoredModel[]; source: CatalogSource; reason?: FetchFailureReason }
	| { type: 'error'; message: string };

export type WebviewToExtension =
	/** Posted once the webview script has loaded. A view resolves lazily, so the host can otherwise
	 *  post results into a webview that does not exist yet; on `ready` the host replays them. */
	| { type: 'ready' }
	| { type: 'scan' }
	| { type: 'openExternal'; url: string }
	| { type: 'copy'; text: string };
