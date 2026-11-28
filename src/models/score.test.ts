import { describe, it, expect } from 'vitest';
import { MAX_RESULTS } from './constants';
import { chooseQuant, classifyFit, effectiveContext, gpuFraction, scoreModels } from './score';
import { ollamaDefaultContext } from './constants';
import { parseActiveParamCount } from './estimate';
import { QUANT_LADDER, estimateSizeGB } from './quant';
import type { HardwareInfo, ModelRecommendation } from './types';

const rig = (ramGB: number, vramGB: number): HardwareInfo => ({
	cpuModel: 'Test CPU', physicalCores: 8, ramGB, gpuModel: vramGB > 0 ? 'Test GPU' : null, vramGB, unifiedMemory: false,
});

const model = (id: string, sizeGB: number, downloads: number): ModelRecommendation => ({
	name: id, modelId: `test/${id}`, paramsB: sizeGB / 0.6, estimatedSizeGB: sizeGB,
	minRamGB: Math.ceil(sizeGB + 2), downloads, likes: 0, hfUrl: `https://huggingface.co/test/${id}`,
	provider: 'huggingface', company: 'Test Co', family: 'Test',
});

describe('classifyFit', () => {
	it('gpu when model + context headroom fits in VRAM', () => {
		expect(classifyFit(6, rig(16, 8))).toBe('gpu');
	});
	it('hybrid when it overflows VRAM but a meaningful share (>= 25%) still lands on the GPU', () => {
		expect(classifyFit(10, rig(16, 8))).toBe('hybrid');
	});
	it('not hybrid when only a sliver fits on the GPU: that runs at CPU speed', () => {
		// 40 GB on a 4 GB card: under 10% offloaded.
		expect(classifyFit(40, rig(64, 4))).toBe('cpu');
	});
	it('runs a model that fits RAM and VRAM combined but not RAM alone', () => {
		// 14 GB model, 12 GB usable RAM: CPU alone fails, but 7.5 GB offloads to an 8 GB card.
		expect(classifyFit(14, rig(16, 0))).toBe('none');
		expect(classifyFit(14, rig(16, 8))).toBe('hybrid');
	});
	it('cpu when no usable GPU but fits in 75% of RAM with 1 GB runtime overhead', () => {
		expect(classifyFit(9, rig(16, 0))).toBe('cpu');
	});
	it('never hybrid on unified memory: there is no separate pool to offload into', () => {
		const mac: HardwareInfo = { ...rig(16, 10.7), unifiedMemory: true };
		expect(classifyFit(5, mac)).toBe('gpu');
		expect(classifyFit(10.9, mac)).toBe('cpu');
	});
	it('none when it cannot fit anywhere', () => {
		expect(classifyFit(11.5, rig(16, 0))).toBe('none');
	});
	it('counts the KV cache against the budget', () => {
		expect(classifyFit(6, rig(16, 8))).toBe('gpu');
		expect(classifyFit(6, rig(16, 8), 2)).toBe('hybrid');
	});
});

describe('scoreModels', () => {
	it('ranks gpu tier above cpu tier regardless of downloads', () => {
		const hw = rig(32, 8);
		const out = scoreModels([model('big-cpu', 15, 9_000_000), model('small-gpu', 5, 1_000)], hw);
		expect(out[0].name).toBe('small-gpu');
	});
	it('drops none-tier models and caps the list at MAX_RESULTS', () => {
		const hw = rig(8, 0);
		const many = Array.from({ length: MAX_RESULTS + 8 }, (_, i) => model(`m${i}`, 2, i));
		const out = scoreModels([...many, model('whale', 40, 999)], hw);
		expect(out).toHaveLength(MAX_RESULTS);
		expect(out.some((m) => m.name === 'whale')).toBe(false);
	});
	it('returns every fitting model when the pool is smaller than the cap', () => {
		// The old MAX_RESULTS = 12 sliced a ~68-model pool down to 12 with no way to see the rest;
		// the cap is now a render-cost rail, not an editorial cut.
		const hw = rig(8, 0);
		const many = Array.from({ length: 40 }, (_, i) => model(`m${i}`, 2, i));
		expect(scoreModels(many, hw)).toHaveLength(40);
	});
});

describe('chooseQuant', () => {
	const llama8b = (quantSizesGB?: Record<string, number>): ModelRecommendation => ({
		...model('llama-8b', 4.6, 1000), paramsB: 8, quantSizesGB,
	});
	const REAL = { Q8_0: 7.95, Q6_K: 6.14, Q5_K_M: 5.33, Q4_K_M: 4.58, Q3_K_M: 3.74, Q2_K: 2.95, F16: 14.97 };

	it('picks the highest quality that still fits fully on a GPU', () => {
		// 12 GB card: Q8_0 (7.95 + 0.57 KV + 0.5) fits.
		expect(chooseQuant(llama8b(REAL), rig(32, 12))).toMatchObject({ quant: 'Q8_0', tier: 'gpu', verified: true });
		// 8 GB card: Q8_0 no longer fits, Q6_K does.
		expect(chooseQuant(llama8b(REAL), rig(32, 8))).toMatchObject({ quant: 'Q6_K', tier: 'gpu' });
	});
	it('never picks F16 even with room to spare', () => {
		expect(chooseQuant(llama8b(REAL), rig(64, 48)).quant).toBe('Q8_0');
	});
	it('drops to a smaller quant to reach the GPU tier rather than spilling to RAM', () => {
		// 6 GB card: only Q3_K_M (3.74) and up to Q4_K_M (4.58 + 0.57 + 0.5 = 5.65) fit.
		expect(chooseQuant(llama8b(REAL), rig(32, 6))).toMatchObject({ quant: 'Q4_K_M', tier: 'gpu' });
	});
	it('caps at Q4_K_M off GPU, where a bigger file means fewer tokens per second', () => {
		expect(chooseQuant(llama8b(REAL), rig(64, 0))).toMatchObject({ quant: 'Q4_K_M', tier: 'cpu' });
	});
	it('does not offer Q2 as a fit: below ~3.5 bpw quality falls off too far', () => {
		// 4.5 GB card: Q3_K_M (3.74 + 0.57 + 0.5 = 4.81) misses, Q2_K would fit but is excluded.
		expect(chooseQuant(llama8b(REAL), rig(8, 4.5)).quant).not.toBe('Q2_K');
	});
	it('only considers quants the repo actually ships when sizes are known', () => {
		const onlyQ4 = llama8b({ Q4_K_M: 4.58 });
		expect(chooseQuant(onlyQ4, rig(64, 24))).toMatchObject({ quant: 'Q4_K_M', verified: true });
	});
	it('without real sizes, describes Q4_K_M: what the untagged command makes Ollama load', () => {
		expect(chooseQuant(llama8b(), rig(32, 12))).toMatchObject({ quant: 'Q4_K_M', verified: false, tier: 'gpu' });
	});
	it('a longer context can push a model off the GPU', () => {
		expect(chooseQuant(llama8b(REAL), rig(32, 6), 4096).tier).toBe('gpu');
		expect(chooseQuant(llama8b(REAL), rig(32, 6), 32768).tier).toBe('hybrid');
	});
});

describe('context sizing', () => {
	it("matches Ollama's VRAM-based default context", () => {
		expect(ollamaDefaultContext(0)).toBe(4096);
		expect(ollamaDefaultContext(12)).toBe(4096);
		expect(ollamaDefaultContext(24)).toBe(32_768);   // a "24 GB" card reports ~23.99 GiB
		expect(ollamaDefaultContext(23.99)).toBe(32_768);
		expect(ollamaDefaultContext(48)).toBe(262_144);
	});
	it("caps the context at the model's trained maximum, as Ollama does", () => {
		expect(effectiveContext({ maxContextTokens: 8192 }, 32_768)).toBe(8192);
		expect(effectiveContext({}, 32_768)).toBe(32_768);
	});
	it('a short-context model is not penalised for a long requested context', () => {
		const short: ModelRecommendation = { ...model('short-8b', 4.6, 1), paramsB: 8, maxContextTokens: 4096 };
		const long: ModelRecommendation = { ...short, maxContextTokens: undefined };
		expect(chooseQuant(short, rig(32, 6), 32_768).tier).toBe('gpu');
		expect(chooseQuant(long, rig(32, 6), 32_768).tier).not.toBe('gpu');
	});
});

describe('gpuFraction', () => {
	it('is 1 when everything fits and 0 with no GPU', () => {
		expect(gpuFraction(4, rig(16, 8))).toBe(1);
		expect(gpuFraction(4, rig(16, 0))).toBe(0);
	});
	it('charges a compute buffer per card on a multi-GPU split', () => {
		// 2 × 12 GB: 24 - 2 × 0.5 = 23 GB of room, so a 23.5 GB model no longer fits fully.
		expect(gpuFraction(23.5, { ...rig(64, 24), gpuCount: 2 })).toBeLessThan(1);
		expect(gpuFraction(23.5, rig(64, 24))).toBe(1);
	});
	it('is the share of weights and cache that fit in VRAM after compute buffers', () => {
		expect(gpuFraction(10, rig(16, 8))).toBeCloseTo(0.75, 5);
	});
});

describe('parseActiveParamCount', () => {
	it('reads the active size of an MoE name', () => {
		expect(parseActiveParamCount('Qwen/Qwen3-30B-A3B-GGUF')).toBe(3);
		expect(parseActiveParamCount('x/gpt-oss-20b')).toBeNull();
	});
});

/**
 * Golden profiles: the question these answer is "is the top pick sensible for this machine",
 * which the formula tests above cannot catch. The old ranking failed every GPU profile here by
 * putting the most-downloaded 1B to 3B model first.
 */
describe('ranking on real hardware profiles', () => {
	const pool: ModelRecommendation[] = [
		['Llama-3.2-1B-Instruct', 1.2, 5_000_000],
		['Llama-3.2-3B-Instruct', 3.2, 4_000_000],
		['Llama-3.1-8B-Instruct', 8, 3_000_000],
		['Qwen2.5-14B-Instruct', 14.8, 1_000_000],
		['Qwen2.5-32B-Instruct', 32.8, 800_000],
		['Llama-3.3-70B-Instruct', 70.6, 500_000],
		['Qwen3-30B-A3B-Instruct', 30.5, 2_000_000],
	].map(([name, paramsB, downloads]) => ({
		...model(name as string, 0, downloads as number),
		paramsB: paramsB as number,
		modelId: `test/${name}`,
		// Verified sizes, as the top repos get after the tree lookup: lets every ladder quant compete.
		quantSizesGB: Object.fromEntries(QUANT_LADDER.map((q) => [q, estimateSizeGB(paramsB as number, q)])),
	}));
	const top = (hw: HardwareInfo) => scoreModels(pool, hw).map((m) => m.name);
	const mac = (ramGB: number, vramGB: number): HardwareInfo => ({ ...rig(ramGB, vramGB), unifiedMemory: true });

	it('8 GB laptop, no GPU: an 8B at a lean quant, nothing bigger', () => {
		const out = scoreModels(pool, rig(8, 0));
		expect(out[0]).toMatchObject({ name: 'Llama-3.1-8B-Instruct', quant: 'IQ4_XS', tier: 'cpu' });
		expect(out.map((m) => m.name)).not.toContain('Qwen2.5-14B-Instruct');
	});
	it('16 GB M2 (10.7 GB GPU budget): a 14B on the GPU, not a 1B', () => {
		expect(top(mac(16, 10.7))[0]).toBe('Qwen2.5-14B-Instruct');
	});
	it('RTX 3060 12 GB + 32 GB RAM: a 14B fully on the GPU', () => {
		expect(top(rig(32, 12))[0]).toBe('Qwen2.5-14B-Instruct');
	});
	it('RTX 4090 24 GB + 64 GB RAM: a 32B fully on the GPU', () => {
		const out = top(rig(64, 24));
		expect(out[0]).toBe('Qwen2.5-32B-Instruct');
		expect(out).toContain('Llama-3.3-70B-Instruct'); // still offered, as HYBRID
	});
	it("RTX 4090 at Ollama's auto context (32k): the 32B still leads, at a leaner quant", () => {
		const out = scoreModels(pool, rig(64, 24), ollamaDefaultContext(24));
		expect(out[0]).toMatchObject({ name: 'Qwen2.5-32B-Instruct', tier: 'gpu' });
	});
	it('64 GB RAM, no GPU: the MoE first (3B active is fast on CPU), and a 70B below a 14B', () => {
		const out = top(rig(64, 0));
		expect(out[0]).toBe('Qwen3-30B-A3B-Instruct');
		expect(out.indexOf('Qwen2.5-14B-Instruct')).toBeLessThan(out.indexOf('Llama-3.3-70B-Instruct'));
	});
	it('GPU tier always outranks HYBRID and CPU, whatever the size', () => {
		const out = scoreModels(pool, rig(64, 24));
		const firstNonGpu = out.findIndex((m) => m.tier !== 'gpu');
		expect(out.slice(firstNonGpu).every((m) => m.tier !== 'gpu')).toBe(true);
	});
});
