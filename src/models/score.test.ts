import { describe, it, expect } from 'vitest';
import { MAX_RESULTS } from './constants';
import { chooseQuant, classifyFit, effectiveContext, scoreModels } from './score';
import { ollamaDefaultContext } from './constants';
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
	it('hybrid when it overflows VRAM but fits RAM and VRAM >= 4GB', () => {
		expect(classifyFit(10, rig(16, 8))).toBe('hybrid');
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
