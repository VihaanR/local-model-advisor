import { describe, it, expect } from 'vitest';
import { estimateSizeGB, hasModelGguf, kvCacheGB, parseQuant, quantBpw, quantSizesFromTree } from './quant';

describe('parseQuant', () => {
	it.each([
		['Meta-Llama-3.1-8B-Instruct-Q4_K_M.gguf', 'Q4_K_M'],
		['Meta-Llama-3.1-8B-Instruct-IQ4_XS.gguf', 'IQ4_XS'],
		['qwen2.5-coder-7b-instruct-q4_0.gguf', 'Q4_0'],
		['Meta-Llama-3-8B-Instruct.Q8_0.gguf', 'Q8_0'],
		['gemma-2-9b-it-f16.gguf', 'F16'],
		['Qwen3-235B-A22B-Q4_K_M-00002-of-00003.gguf', 'Q4_K_M'],
		['model-UD-Q4_K_XL.gguf', 'Q4_K_XL'],
	])('%s -> %s', (file, quant) => {
		expect(parseQuant(file)).toBe(quant);
	});
	it('returns null for a file with no quant marker', () => {
		expect(parseQuant('model.gguf')).toBeNull();
	});
});

describe('estimateSizeGB', () => {
	it('uses bits per weight, in GiB to match how RAM is measured', () => {
		// Llama 3.1 8B (8.03B) Q4_K_M is a 4.92 GB (4.58 GiB) file.
		expect(estimateSizeGB(8.03, 'Q4_K_M')).toBeCloseTo(4.6, 1);
		expect(estimateSizeGB(8.03, 'Q8_0')).toBeCloseTo(7.9, 1);
	});
	it('defaults to Q4_K_M', () => {
		expect(estimateSizeGB(8.03)).toBe(estimateSizeGB(8.03, 'Q4_K_M'));
	});
});

describe('quantBpw', () => {
	it('knows the common llama.cpp quants and ranks them by quality', () => {
		expect(quantBpw('Q8_0')!).toBeGreaterThan(quantBpw('Q6_K')!);
		expect(quantBpw('Q6_K')!).toBeGreaterThan(quantBpw('Q5_K_M')!);
		expect(quantBpw('Q5_K_M')!).toBeGreaterThan(quantBpw('Q4_K_M')!);
		expect(quantBpw('Q4_K_M')!).toBeGreaterThan(quantBpw('Q3_K_M')!);
	});
	it('returns null for an unknown quant', () => {
		expect(quantBpw('NVFP4')).toBeNull();
	});
});

describe('quantSizesFromTree', () => {
	const GiB = 1024 ** 3;
	it('maps each quant to its file size in GiB, summing split parts and skipping mmproj', () => {
		const sizes = quantSizesFromTree([
			{ path: 'README.md', size: 5000 },
			{ path: 'm-Q4_K_M.gguf', size: 4.5 * GiB },
			{ path: 'm-Q8_0.gguf', size: 8 * GiB },
			{ path: 'Q2_K/m-Q2_K-00001-of-00002.gguf', size: 2 * GiB },
			{ path: 'Q2_K/m-Q2_K-00002-of-00002.gguf', size: 1 * GiB },
			{ path: 'mmproj-m-f16.gguf', size: 0.6 * GiB },
		]);
		expect(sizes).toEqual({ Q4_K_M: 4.5, Q8_0: 8, Q2_K: 3 });
	});
	it('ignores auxiliary gguf files: importance matrices, adapters, draft heads', () => {
		expect(quantSizesFromTree([
			{ path: 'imatrix_unsloth.gguf', size: GiB },
			{ path: 'lora/m-LoRA-Q8_0.gguf', size: GiB },
			{ path: 'mtp-Q8_0.gguf', size: GiB },
		])).toEqual({});
	});
	it('returns an empty map for a repo with no gguf files', () => {
		expect(quantSizesFromTree([{ path: 'model.safetensors', size: GiB }])).toEqual({});
	});
});

describe('kvCacheGB', () => {
	it('is close to the real fp16 KV cache of a GQA model at 4k context', () => {
		// Llama 3 8B: 32 layers x 8 KV heads x 128 dim x 2 (K,V) x 2 bytes = 128 KiB/token -> 0.5 GiB.
		expect(kvCacheGB(8, 4096)).toBeGreaterThan(0.45);
		expect(kvCacheGB(8, 4096)).toBeLessThan(0.7);
		// Llama 3 70B: 320 KiB/token -> 1.25 GiB.
		expect(kvCacheGB(70, 4096)).toBeGreaterThan(1.1);
		expect(kvCacheGB(70, 4096)).toBeLessThan(1.6);
	});
	it('scales linearly with context length', () => {
		expect(kvCacheGB(8, 32768)).toBeCloseTo(kvCacheGB(8, 4096) * 8, 5);
	});
});

describe('hasModelGguf', () => {
	it('is true for weights with no quant marker, so such repos are kept rather than dropped', () => {
		expect(hasModelGguf([{ path: 'Spark-X2.6-4B.gguf', size: 1 }])).toBe(true);
	});
	it('is false when only auxiliary or non-gguf files exist', () => {
		expect(hasModelGguf([{ path: 'imatrix.gguf' }, { path: 'model.safetensors' }])).toBe(false);
	});
});
