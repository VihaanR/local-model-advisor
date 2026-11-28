/**
 * Quantization-aware sizing. Replaces the old flat "0.6 GB per billion params at Q4" estimate.
 *
 * All sizes are GiB (1024^3), the unit `hardware.ts` uses for RAM and VRAM. Mixing decimal GB file
 * sizes with GiB memory would overstate headroom by ~7%.
 */

const GiB = 1024 ** 3;

/**
 * Effective bits per weight of llama.cpp quant types, including the higher-precision embedding and
 * output tensors, measured from real files (e.g. Llama 3.1 8B: Q4_K_M 4.92 GB, Q8_0 8.54 GB).
 */
const BPW: Record<string, number> = {
	F32: 32, F16: 16, BF16: 16,
	Q8_0: 8.5,
	Q8_K_XL: 9.5,
	Q6_K: 6.6, Q6_K_L: 6.8, Q6_K_XL: 7.0,
	Q5_K_M: 5.7, Q5_K_S: 5.5, Q5_K_L: 5.9, Q5_K_XL: 6.0, Q5_0: 5.5, Q5_1: 6.0,
	Q4_K_M: 4.9, Q4_K_S: 4.6, Q4_K_L: 5.1, Q4_K_XL: 5.0, Q4_0: 4.6, Q4_1: 5.0,
	IQ4_XS: 4.4, IQ4_NL: 4.6,
	Q3_K_L: 4.3, Q3_K_M: 3.9, Q3_K_S: 3.5, Q3_K_XL: 4.1, IQ3_M: 3.8, IQ3_S: 3.5, IQ3_XS: 3.5, IQ3_XXS: 3.3,
	Q2_K: 3.2, Q2_K_S: 2.9, Q2_K_L: 3.6, Q2_K_XL: 3.3, IQ2_M: 2.9, IQ2_S: 2.5, IQ2_XS: 2.6, IQ2_XXS: 2.4, IQ1_M: 2.0, IQ1_S: 1.8,
};

export const DEFAULT_QUANT = 'Q4_K_M';

/**
 * Quants worth recommending, best first. Below ~3.5 bpw quality falls off sharply, so a model that
 * only fits at Q2 is not offered as a fit at all.
 */
export const QUANT_LADDER = ['Q8_0', 'Q6_K', 'Q5_K_M', 'Q4_K_M', 'IQ4_XS', 'Q3_K_M'] as const;
export const MIN_RECOMMENDED_BPW = 3.5;
/** The smallest quant still at `MIN_RECOMMENDED_BPW`: the floor a size lookup must consider. */
export const SMALLEST_RECOMMENDED_QUANT = 'Q3_K_S';

const QUANT_IN_NAME = /(?:^|[-_.])(I?Q\d(?:_[A-Z0-9]+)*|BF16|F16|F32)(?=[-_.])/i;
const SPLIT_PART = /-\d{5}-of-\d{5}\.gguf$/i;
/** GGUF files that are not model weights: importance matrices, projectors, adapters, draft heads. */
const AUXILIARY_GGUF = /imatrix|mmproj|lora|mtp|vocab|refusal/i;

export function quantBpw(quant: string): number | null {
	return BPW[quant.toUpperCase()] ?? null;
}

/** The quant marker in a GGUF filename (`...-Q4_K_M.gguf` -> `Q4_K_M`), or null. */
export function parseQuant(filename: string): string | null {
	const base = filename.split('/').pop() ?? filename;
	const match = base.replace(SPLIT_PART, '.gguf').match(QUANT_IN_NAME);
	if (!match) {
		return null;
	}
	// "UD-Q4_K_XL" and friends keep their suffix.
	return match[1].toUpperCase();
}

/** Estimated file size in GiB for `paramsB` billion weights at `quant`. */
export function estimateSizeGB(paramsB: number, quant: string = DEFAULT_QUANT): number {
	const bpw = quantBpw(quant) ?? BPW[DEFAULT_QUANT];
	return Math.round(((paramsB * 1e9 * bpw) / 8 / GiB) * 10) / 10;
}

export interface TreeFile {
	path: string;
	size?: number;
}

/** True when the listing holds at least one GGUF file of model weights. */
export function hasModelGguf(files: TreeFile[]): boolean {
	return files.some((f) => /\.gguf$/i.test(f.path) && !AUXILIARY_GGUF.test(f.path.split('/').pop() ?? f.path));
}

/**
 * Exact size per quant (GiB, one decimal) from a Hugging Face repo file listing. Measured on the top
 * 50 repos (2026-11-28): 586 of 598 weight files carry a parseable quant marker.
 */
export function quantSizesFromTree(files: TreeFile[]): Record<string, number> {
	const bytes: Record<string, number> = {};
	for (const f of files) {
		const name = f.path.split('/').pop() ?? f.path;
		if (!/\.gguf$/i.test(name) || AUXILIARY_GGUF.test(name) || !f.size) {
			continue;
		}
		const quant = parseQuant(name);
		if (!quant) {
			continue;
		}
		bytes[quant] = (bytes[quant] ?? 0) + f.size;
	}
	const out: Record<string, number> = {};
	for (const [quant, b] of Object.entries(bytes)) {
		out[quant] = Math.round((b / GiB) * 10) / 10;
	}
	return out;
}

/**
 * fp16 KV cache in GiB for a context of `contextTokens`.
 *
 * The listing API gives no layer or KV-head counts, so this is fitted to grouped-query-attention
 * models (Llama 3 8B: 128 KiB/token; 70B: 320 KiB/token). It overestimates MoE models, whose KV
 * cache tracks their active rather than total size, which only ever demotes them to a safer tier.
 * Old full-attention models (Llama 2) are underestimated, but those are rare in today's top 500.
 */
export function kvCacheGB(paramsB: number, contextTokens: number): number {
	const kibPerToken = 54 * Math.pow(Math.max(paramsB, 0.1), 0.42);
	return (kibPerToken * 1024 * contextTokens) / GiB;
}
