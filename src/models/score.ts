import type { FitTier, HardwareInfo, ModelRecommendation, ScoredModel } from './types';
import {
	CPU_RUNTIME_GB, DEFAULT_CONTEXT_TOKENS, GPU_BUFFER_GB, MAX_RESULTS, OS_RESERVE_FRACTION,
} from './constants';
import { DEFAULT_QUANT, MIN_RECOMMENDED_BPW, estimateSizeGB, kvCacheGB, quantBpw } from './quant';

const TIER_WEIGHT: Record<FitTier, number> = { gpu: 3000, hybrid: 2000, cpu: 1000, none: 0 };
const TIER_RANK: Record<FitTier, number> = { gpu: 3, hybrid: 2, cpu: 1, none: 0 };
const GiB = 1024 ** 3;

/** On CPU or partial offload, speed is memory-bandwidth bound, so bigger quants cost real tokens/sec. */
const NON_GPU_MAX_BPW = quantBpw(DEFAULT_QUANT)!;
/** Above Q8_0 (F16/BF16) the quality gain is negligible for twice the memory. */
const MAX_BPW = quantBpw('Q8_0')!;

/**
 * Tier for a model whose weights take `sizeGB`, with `kvGB` of KV cache for the chosen context.
 */
export function classifyFit(sizeGB: number, hw: HardwareInfo, kvGB = 0): FitTier {
	const usableRamGB = hw.ramGB * (1 - OS_RESERVE_FRACTION);
	if (hw.vramGB > 0 && sizeGB + kvGB + GPU_BUFFER_GB <= hw.vramGB) {
		return 'gpu';
	}
	const fitsCpu = sizeGB + kvGB + CPU_RUNTIME_GB <= usableRamGB;
	if (fitsCpu && hw.vramGB >= 4 && !hw.unifiedMemory) {
		return 'hybrid';
	}
	if (fitsCpu) {
		return 'cpu';
	}
	return 'none';
}

export interface QuantChoice {
	quant: string;
	sizeGB: number;
	/** True when the size is a real file in the repo, so the quant is known to exist. */
	verified: boolean;
	tier: FitTier;
	kvGB: number;
}

interface Candidate {
	quant: string;
	sizeGB: number;
	bpw: number;
}

function candidatesFor(m: ModelRecommendation): { list: Candidate[]; verified: boolean } {
	const exact = m.quantSizesGB ? Object.entries(m.quantSizesGB) : [];
	if (exact.length > 0) {
		const list = exact.map(([quant, sizeGB]) => ({
			quant,
			sizeGB,
			// Unknown quant types: derive effective bpw from the real file.
			bpw: quantBpw(quant) ?? (sizeGB * GiB * 8) / (Math.max(m.paramsB, 0.01) * 1e9),
		}));
		return { list, verified: true };
	}
	// Unverified: the command carries no tag, so Ollama loads the repo's default, which is Q4_K_M
	// when present. Advertising any other quant here would describe a file the command does not pull.
	return {
		list: [{ quant: DEFAULT_QUANT, sizeGB: estimateSizeGB(m.paramsB, DEFAULT_QUANT), bpw: quantBpw(DEFAULT_QUANT)! }],
		verified: false,
	};
}

/**
 * The best quant this machine can run: the best tier any quant reaches, then within it the highest
 * quality, capped at Q8_0 on GPU and at Q4_K_M off GPU (where a bigger file means fewer tokens/sec).
 */
export function chooseQuant(
	m: ModelRecommendation, hw: HardwareInfo, contextTokens = DEFAULT_CONTEXT_TOKENS
): QuantChoice {
	const kvGB = kvCacheGB(m.paramsB, effectiveContext(m, contextTokens));
	const { list, verified } = candidatesFor(m);
	const usable = list
		.filter((c) => c.bpw >= MIN_RECOMMENDED_BPW && c.bpw <= MAX_BPW + 0.01)
		.map((c) => ({ ...c, tier: classifyFit(c.sizeGB, hw, kvGB) }))
		.sort((a, b) => b.bpw - a.bpw);

	const best = usable.reduce<FitTier>((t, c) => (TIER_RANK[c.tier] > TIER_RANK[t] ? c.tier : t), 'none');
	const inTier = usable.filter((c) => c.tier === best);
	if (best === 'none' || inTier.length === 0) {
		const smallest = [...list].sort((a, b) => a.sizeGB - b.sizeGB)[0];
		return {
			quant: smallest?.quant ?? DEFAULT_QUANT,
			sizeGB: smallest?.sizeGB ?? estimateSizeGB(m.paramsB),
			verified,
			tier: 'none',
			kvGB,
		};
	}
	const pick = best === 'gpu'
		? inTier[0]
		: inTier.find((c) => c.bpw <= NON_GPU_MAX_BPW + 0.01) ?? inTier[inTier.length - 1];
	return { quant: pick.quant, sizeGB: pick.sizeGB, verified, tier: best, kvGB };
}

/** The context actually allocated: the requested one, capped at the model's trained maximum. */
export function effectiveContext(m: Pick<ModelRecommendation, 'maxContextTokens'>, contextTokens: number): number {
	return m.maxContextTokens && m.maxContextTokens > 0 ? Math.min(contextTokens, m.maxContextTokens) : contextTokens;
}

/** RAM a model needs to run from system memory, with the OS reserve added back. */
export function minRamGB(sizeGB: number, paramsB: number, contextTokens = DEFAULT_CONTEXT_TOKENS): number {
	return Math.ceil((sizeGB + kvCacheGB(paramsB, contextTokens) + CPU_RUNTIME_GB) / (1 - OS_RESERVE_FRACTION));
}

export function scoreModels(
	models: ModelRecommendation[], hw: HardwareInfo, contextTokens = DEFAULT_CONTEXT_TOKENS
): ScoredModel[] {
	return models
		.map((m): ScoredModel => {
			const choice = chooseQuant(m, hw, contextTokens);
			return {
				...m,
				tier: choice.tier,
				score: TIER_WEIGHT[choice.tier] + Math.log10(m.downloads + 1) * 100,
				quant: choice.quant,
				quantVerified: choice.verified,
				estimatedSizeGB: choice.sizeGB,
				minRamGB: minRamGB(choice.sizeGB, m.paramsB, effectiveContext(m, contextTokens)),
			};
		})
		.filter((m) => m.tier !== 'none')
		.sort((a, b) => b.score - a.score)
		.slice(0, MAX_RESULTS);
}
