import type { FitTier, HardwareInfo, ModelRecommendation, ScoredModel } from './types';
import {
	CPU_RUNTIME_GB, DEFAULT_CONTEXT_TOKENS, GPU_BUFFER_GB, MAX_RESULTS, OS_RESERVE_FRACTION,
} from './constants';
import { parseActiveParamCount } from './estimate';
import { DEFAULT_QUANT, MIN_RECOMMENDED_BPW, estimateSizeGB, kvCacheGB, quantBpw } from './quant';

/** Tier gaps dwarf every within-tier term below (bounded under ~2000), so fit always dominates. */
const TIER_WEIGHT: Record<FitTier, number> = { gpu: 30_000, hybrid: 20_000, cpu: 10_000, none: 0 };
const TIER_RANK: Record<FitTier, number> = { gpu: 3, hybrid: 2, cpu: 1, none: 0 };
const GiB = 1024 ** 3;

/** On CPU or partial offload, speed is memory-bandwidth bound, so bigger quants cost real tokens/sec. */
const NON_GPU_MAX_BPW = quantBpw(DEFAULT_QUANT)!;
/** Above Q8_0 (F16/BF16) the quality gain is negligible for twice the memory. */
const MAX_BPW = quantBpw('Q8_0')!;

/** Below this share of the model on the GPU, partial offload runs at roughly CPU speed. */
const MIN_HYBRID_FRACTION = 0.25;

/**
 * Share of weights + KV cache that fits in VRAM after compute buffers: 1 means fully on the GPU.
 * Unified memory has no separate pool, so this is all-or-nothing there.
 */
export function gpuFraction(sizeGB: number, hw: HardwareInfo, kvGB = 0): number {
	const total = sizeGB + kvGB;
	// Each card in a multi-GPU split keeps its own compute buffer.
	const room = hw.vramGB - GPU_BUFFER_GB * Math.max(1, hw.gpuCount ?? 1);
	if (hw.vramGB <= 0 || room <= 0 || total <= 0) {
		return 0;
	}
	if (total <= room) {
		return 1;
	}
	return hw.unifiedMemory ? 0 : room / total;
}

/**
 * Tier for a model whose weights take `sizeGB`, with `kvGB` of KV cache for the chosen context.
 *
 * HYBRID means a meaningful share (>= 25%) runs on the GPU. The rest has to fit in usable RAM,
 * which is why a model too big for RAM alone can still run when VRAM takes part of it.
 */
export function classifyFit(sizeGB: number, hw: HardwareInfo, kvGB = 0): FitTier {
	const fraction = gpuFraction(sizeGB, hw, kvGB);
	if (fraction === 1) {
		return 'gpu';
	}
	const usableRamGB = hw.ramGB * (1 - OS_RESERVE_FRACTION);
	const ramNeedGB = (sizeGB + kvGB) * (1 - fraction) + CPU_RUNTIME_GB;
	if (ramNeedGB > usableRamGB) {
		return 'none';
	}
	return fraction >= MIN_HYBRID_FRACTION ? 'hybrid' : 'cpu';
}

/**
 * Past this many (active) billions, running off the GPU gets slow enough that a bigger model is a
 * worse recommendation, not a better one. Fully on GPU there is no cap: if it fits, bigger wins.
 */
const SPEED_CAP_B: Record<FitTier, number> = { gpu: Infinity, hybrid: 32, cpu: 8, none: 0 };
const CAPABILITY_PER_DOUBLING = 120;
const OVER_CAP_PENALTY = 2;
const POPULARITY_PER_DECADE = 50;
const OFFLOAD_BONUS = 300;

/**
 * Within-tier ranking: capability first (bigger models are better models), then popularity as a
 * tiebreak among similar sizes. The old score was popularity alone, which put the most-downloaded
 * 1B to 3B model at the top of every machine, including a 24 GB GPU.
 *
 * An MoE is judged by two different sizes. For quality, by the common sqrt(total x active) rule of
 * thumb (30B-A3B behaves like a ~10B dense model). For speed off the GPU, by its active weights,
 * since tokens/sec is bound by memory bandwidth over what each token touches. That is why an MoE
 * tops a CPU-only machine but not a 24 GB GPU, where a dense 32B fits.
 */
export function withinTierScore(m: ModelRecommendation, tier: FitTier, fraction: number): number {
	const log2 = (b: number) => Math.log2(Math.max(b, 0) + 1);
	const active = Math.min(parseActiveParamCount(m.modelId) ?? m.paramsB, m.paramsB);
	const effective = Math.sqrt(m.paramsB * active);
	const capability = CAPABILITY_PER_DOUBLING
		* (log2(effective) - OVER_CAP_PENALTY * Math.max(0, log2(active) - log2(SPEED_CAP_B[tier])));
	const popularity = POPULARITY_PER_DECADE * Math.log10(m.downloads + 1);
	const offload = tier === 'hybrid' ? OFFLOAD_BONUS * fraction : 0;
	return capability + popularity + offload;
}

export interface QuantChoice {
	quant: string;
	sizeGB: number;
	/** True when the size is a real file in the repo, so the quant is known to exist. */
	verified: boolean;
	tier: FitTier;
	kvGB: number;
	gpuFraction: number;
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
		.map((c) => ({ ...c, tier: classifyFit(c.sizeGB, hw, kvGB), fraction: gpuFraction(c.sizeGB, hw, kvGB) }))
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
			gpuFraction: 0,
		};
	}
	const pick = best === 'gpu'
		? inTier[0]
		: inTier.find((c) => c.bpw <= NON_GPU_MAX_BPW + 0.01) ?? inTier[inTier.length - 1];
	return { quant: pick.quant, sizeGB: pick.sizeGB, verified, tier: best, kvGB, gpuFraction: pick.fraction };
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
				score: TIER_WEIGHT[choice.tier] + withinTierScore(m, choice.tier, choice.gpuFraction),
				gpuPercent: Math.round(choice.gpuFraction * 100),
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
