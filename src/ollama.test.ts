import { describe, it, expect, vi, afterEach } from 'vitest';
import { fetchInstalledModels, isInstalled } from './ollama';

afterEach(() => vi.unstubAllGlobals());

describe('fetchInstalledModels', () => {
	it('reads pulled model names from the local Ollama, lower-cased', async () => {
		const fetchMock = vi.fn().mockResolvedValue({
			ok: true, json: async () => ({ models: [{ name: 'hf.co/Bartowski/Qwen2.5-7B-Instruct-GGUF:Q4_K_M' }, { name: 'llama3.2:latest' }] }),
		});
		vi.stubGlobal('fetch', fetchMock);
		const out = await fetchInstalledModels();
		expect(out.has('hf.co/bartowski/qwen2.5-7b-instruct-gguf:q4_k_m')).toBe(true);
		expect(fetchMock.mock.calls[0][0]).toBe('http://127.0.0.1:11434/api/tags');
	});
	it('returns an empty set when Ollama is not running', async () => {
		vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('ECONNREFUSED')));
		expect((await fetchInstalledModels()).size).toBe(0);
	});
});

describe('isInstalled', () => {
	const installed = new Set(['hf.co/bartowski/qwen2.5-7b-instruct-gguf:q4_k_m', 'hf.co/a/b:latest']);
	it('matches a verified quant exactly', () => {
		expect(isInstalled({ modelId: 'bartowski/Qwen2.5-7B-Instruct-GGUF', quant: 'Q4_K_M', quantVerified: true }, installed)).toBe(true);
		expect(isInstalled({ modelId: 'bartowski/Qwen2.5-7B-Instruct-GGUF', quant: 'Q6_K', quantVerified: true }, installed)).toBe(false);
	});
	it('matches any tag when the quant is only an estimate', () => {
		expect(isInstalled({ modelId: 'a/b', quant: 'Q4_K_M', quantVerified: false }, installed)).toBe(true);
		expect(isInstalled({ modelId: 'a/bc', quant: 'Q4_K_M', quantVerified: false }, installed)).toBe(false);
	});
});
