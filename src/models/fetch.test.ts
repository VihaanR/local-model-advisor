import { describe, it, expect, vi, afterEach } from 'vitest';
import rawCatalog from './catalog.json';
import { assumeTrainedContext, fetchLiveModels, loadFallbackCatalog, getRecommendations, classifyFetchError, isModelRecommendation, resolveParamsB, HttpError } from './fetch';
import type { HardwareInfo, ModelRecommendation } from './types';

const hw: HardwareInfo = { cpuModel: 'x', physicalCores: 8, ramGB: 32, gpuModel: 'g', vramGB: 12, unifiedMemory: false };

afterEach(() => vi.unstubAllGlobals());

describe('fetchLiveModels', () => {
	it('maps HF rows, skipping unsized names, and sends the token header when given', async () => {
		const fetchMock = vi.fn().mockResolvedValue({
			ok: true,
			json: async () => [
				{ modelId: 'a/Llama-3.1-8B-GGUF', downloads: 100, likes: 5 },
				{ modelId: 'b/no-size-here', downloads: 999, likes: 9 },
			],
		});
		vi.stubGlobal('fetch', fetchMock);
		const out = await fetchLiveModels({ token: 'hf_test' });
		expect(out).toHaveLength(1);
		expect(out[0]).toMatchObject({ modelId: 'a/Llama-3.1-8B-GGUF', paramsB: 8, estimatedSizeGB: 4.6, minRamGB: 9 });
		const headers = fetchMock.mock.calls[0][1].headers as Record<string, string>;
		expect(headers.Authorization).toBe('Bearer hf_test');
	});
	it('throws on a non-OK response', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 429 }));
		await expect(fetchLiveModels()).rejects.toThrow('429');
	});
	it('uses Hugging Face GGUF metadata for repos whose name carries no size', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
			ok: true,
			json: async () => [{ id: 'a/Phi-4-mini-instruct-GGUF', downloads: 5, gguf: { total: 3_836_021_856 } }],
		}));
		const out = await fetchLiveModels();
		expect(out).toHaveLength(1);
		expect(out[0].paramsB).toBe(3.8);
	});
	it("keeps the model's trained context length from the metadata", async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
			ok: true, json: async () => [{ id: 'a/Llama-3.1-8B-GGUF', gguf: { total: 8.03e9, context_length: 131072 } }],
		}));
		expect((await fetchLiveModels())[0].maxContextTokens).toBe(131072);
	});
	it('asks the listing for GGUF metadata', async () => {
		const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => [] });
		vi.stubGlobal('fetch', fetchMock);
		await fetchLiveModels();
		expect(fetchMock.mock.calls[0][0] as string).toContain('expand[]=gguf');
	});
	it('requests the text-generation pipeline filter', async () => {
		const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => [] });
		vi.stubGlobal('fetch', fetchMock);
		await fetchLiveModels();
		const url = fetchMock.mock.calls[0][0] as string;
		expect(url).toContain('pipeline_tag=text-generation');
	});
	it('omits the Authorization header when no token is given', async () => {
		const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => [] });
		vi.stubGlobal('fetch', fetchMock);
		await fetchLiveModels();
		const headers = fetchMock.mock.calls[0][1].headers as Record<string, string>;
		expect(headers.Authorization).toBeUndefined();
	});
	it('requests enough rows to fill more than one page of results', async () => {
		const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => [] });
		vi.stubGlobal('fetch', fetchMock);
		await fetchLiveModels();
		expect(fetchMock.mock.calls[0][0] as string).toContain('limit=500');
	});
	it('tags every row with its provider and resolves company/family from the base_model lineage', async () => {
		// `tags` only exists at fetch time, so this is the one place lineage can be resolved.
		const fetchMock = vi.fn().mockResolvedValue({
			ok: true,
			json: async () => [{
				modelId: 'bartowski/gemma-2-9b-it-GGUF',
				downloads: 100, likes: 5,
				tags: ['gguf', 'base_model:google/gemma-2-9b-it'],
			}],
		});
		vi.stubGlobal('fetch', fetchMock);
		const out = await fetchLiveModels();
		expect(out[0]).toMatchObject({ provider: 'huggingface', company: 'Google', family: 'gemma-2' });
	});
	it('de-duplicates re-packaged models, keeping the highest-download variant', async () => {
		const fetchMock = vi.fn().mockResolvedValue({
			ok: true,
			json: async () => [
				{ modelId: 'bartowski/Llama-3.1-8B-Instruct-GGUF', downloads: 100, likes: 5 },
				{ modelId: 'TheBloke/Llama-3.1-8B-Instruct-GGUF', downloads: 5000, likes: 50 },
			],
		});
		vi.stubGlobal('fetch', fetchMock);
		const out = await fetchLiveModels();
		expect(out).toHaveLength(1);
		expect(out[0].modelId).toBe('TheBloke/Llama-3.1-8B-Instruct-GGUF');
	});
});

describe('resolveParamsB', () => {
	it('prefers metadata when the name has no size', () => {
		expect(resolveParamsB('a/Phi-4-mini', 3.84e9)).toBe(3.8);
	});
	it('uses the name when metadata is missing', () => {
		expect(resolveParamsB('a/Llama-3.1-8B', undefined)).toBe(8);
	});
	it('takes the larger when they disagree, so an effective-size name cannot understate', () => {
		// "E4B" names the effective size; the real weights are 7.5B.
		expect(resolveParamsB('a/Model-E4B', 7.5e9)).toBe(7.5);
		// Metadata from an auxiliary draft file must not shrink a 27B model.
		expect(resolveParamsB('a/Model-27B-MTP', 0.5e9)).toBe(27);
	});
	it('returns null when neither source knows', () => {
		expect(resolveParamsB('a/mystery', undefined)).toBeNull();
	});
});

describe('classifyFetchError', () => {
	it('classifies 401/403 as auth', () => {
		expect(classifyFetchError(new HttpError(401))).toBe('auth');
		expect(classifyFetchError(new HttpError(403))).toBe('auth');
	});
	it('classifies 429 as rate-limit', () => {
		expect(classifyFetchError(new HttpError(429))).toBe('rate-limit');
	});
	it('classifies 5xx as server', () => {
		expect(classifyFetchError(new HttpError(503))).toBe('server');
	});
	it('classifies other HTTP statuses as unknown', () => {
		expect(classifyFetchError(new HttpError(404))).toBe('unknown');
	});
	it('classifies a TypeError (network failure) as network', () => {
		expect(classifyFetchError(new TypeError('fetch failed'))).toBe('network');
	});
	it('classifies a non-Error value as unknown', () => {
		expect(classifyFetchError('boom')).toBe('unknown');
	});
});

describe('loadFallbackCatalog', () => {
	it('returns a usable bundled catalog', () => {
		const cat = loadFallbackCatalog();
		expect(cat.length).toBeGreaterThanOrEqual(10);
		expect(cat.every((m) => m.estimatedSizeGB > 0 && m.modelId.includes('/'))).toBe(true);
	});
	it('keeps every bundled row — the shipped catalog is well-formed', () => {
		expect(loadFallbackCatalog()).toHaveLength(rawCatalog.length);
	});
	it('marks every bundled row as a huggingface row and carries its curated company/family', () => {
		const cat = loadFallbackCatalog();
		expect(cat.every((m) => m.provider === 'huggingface')).toBe(true);
		expect(cat.every((m) => m.company.length > 0 && m.family.length > 0)).toBe(true);
		// Curated, not derived: these rows are repackager-owned and carry no tags to follow.
		expect(cat.find((m) => m.modelId === 'bartowski/gemma-2-9b-it-GGUF')?.company).toBe('Google');
	});
});

describe('isModelRecommendation', () => {
	const valid = {
		name: 'm', modelId: 'a/m', paramsB: 7, estimatedSizeGB: 4.2, minRamGB: 9,
		downloads: 10, likes: 1, hfUrl: 'https://huggingface.co/a/m',
		company: 'Acme', family: 'Acme-1',
	};
	it('accepts a fully-formed row', () => {
		expect(isModelRecommendation(valid)).toBe(true);
	});
	it('rejects a row with a field of the wrong type', () => {
		expect(isModelRecommendation({ ...valid, estimatedSizeGB: '4.2' })).toBe(false);
	});
	it('rejects a row with a missing field', () => {
		const { minRamGB, ...missing } = valid;
		void minRamGB;
		expect(isModelRecommendation(missing)).toBe(false);
	});
	it('rejects a row missing the curated company/family the catalog now has to carry', () => {
		const { company, ...noCompany } = valid;
		void company;
		expect(isModelRecommendation(noCompany)).toBe(false);
		const { family, ...noFamily } = valid;
		void family;
		expect(isModelRecommendation(noFamily)).toBe(false);
	});
	it('rejects a NaN numeric field', () => {
		expect(isModelRecommendation({ ...valid, paramsB: Number.NaN })).toBe(false);
	});
	it('rejects non-objects', () => {
		expect(isModelRecommendation(null)).toBe(false);
		expect(isModelRecommendation('a/m')).toBe(false);
	});
});

describe('assumeTrainedContext', () => {
	it('caps only rows with no trained-context metadata', () => {
		const rows = loadFallbackCatalog().slice(0, 2);
		const out = assumeTrainedContext([{ ...rows[0], maxContextTokens: 131_072 }, { ...rows[1], maxContextTokens: undefined }]);
		expect(out.map((m) => m.maxContextTokens)).toEqual([131_072, 32_768]);
	});
});

describe('getRecommendations', () => {
	it("sizes for Ollama's default context on this machine unless one is given", async () => {
		vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
		expect((await getRecommendations(hw)).contextTokens).toBe(4096);
		expect((await getRecommendations({ ...hw, vramGB: 24 })).contextTokens).toBe(32_768);
		expect((await getRecommendations({ ...hw, vramGB: 24 }, { contextTokens: 8192 })).contextTokens).toBe(8192);
		expect((await getRecommendations({ ...hw, vramGB: 24 }, { contextTokens: 0 })).contextTokens).toBe(32_768);
	});
	it('auto context on a 48 GB GPU does not charge metadata-free rows the full 256k cache', async () => {
		vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
		const big: HardwareInfo = { ...hw, ramGB: 128, vramGB: 48 };
		const auto = await getRecommendations(big);
		const explicit = await getRecommendations(big, { contextTokens: 262_144 });
		expect(auto.contextTokens).toBe(262_144);
		expect(auto.models.filter((m) => m.tier === 'gpu').length)
			.toBeGreaterThan(explicit.models.filter((m) => m.tier === 'gpu').length);
	});
	it('falls back to the bundled catalog when the network fails', async () => {
		vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
		const { models, source } = await getRecommendations(hw);
		expect(source).toBe('fallback');
		expect(models.length).toBeGreaterThan(0);
	});

	it('merges Hugging Face and GPT4All results into one live pool', async () => {
		const fetchMock = vi.fn(async (url: string) => {
			if (url.includes('gpt4all.io')) {
				return { ok: true, json: async () => [{
					name: 'Foo Model',
					url: 'https://huggingface.co/someone/Foo-Model-GGUF/resolve/main/foo.Q4_0.gguf',
					filesize: '4000000000',
					parameters: '7 billion',
				}] };
			}
			return { ok: true, json: async () => [{ modelId: 'bartowski/Bar-Model-8B-GGUF', downloads: 50, likes: 1 }] };
		});
		vi.stubGlobal('fetch', fetchMock);
		const { models, source } = await getRecommendations(hw);
		expect(source).toBe('live');
		const names = models.map((m) => m.name);
		expect(names).toContain('Foo Model');
		expect(names.some((n) => n.includes('Bar-Model'))).toBe(true);
	});

	it('blames the upstream index, not the hardware, when both sources answer with nothing usable', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => [] }));
		const { models, source, reason } = await getRecommendations(hw);
		expect(source).toBe('fallback');
		expect(reason).toBe('empty');
		expect(models.length).toBeGreaterThan(0);
	});

	it('reports the transport failure reason, not "empty", when a source actually errored', async () => {
		vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new HttpError(429)));
		const { source, reason } = await getRecommendations(hw);
		expect(source).toBe('fallback');
		expect(reason).toBe('rate-limit');
	});

	it('still returns a live pool from whichever source succeeds if the other fails', async () => {
		const fetchMock = vi.fn(async (url: string) => {
			if (url.includes('gpt4all.io')) { throw new Error('gpt4all down'); }
			return { ok: true, json: async () => [{ modelId: 'bartowski/Bar-Model-8B-GGUF', downloads: 50, likes: 1 }] };
		});
		vi.stubGlobal('fetch', fetchMock);
		const { models, source } = await getRecommendations(hw);
		expect(source).toBe('live');
		expect(models.length).toBeGreaterThan(0);
	});

	it('replaces estimates with real per-quant sizes and tags the command with a verified quant', async () => {
		const GiB = 1024 ** 3;
		vi.stubGlobal('fetch', vi.fn(async (url: string) => {
			if (url.includes('gpt4all.io')) { return { ok: true, json: async () => [] }; }
			if (url.includes('/tree/main')) {
				return { ok: true, json: async () => [
					{ path: 'Real-8B-Q4_K_M.gguf', size: 4.58 * GiB },
					{ path: 'Real-8B-Q6_K.gguf', size: 6.14 * GiB },
				] };
			}
			return { ok: true, json: async () => [{ id: 'a/Real-8B-GGUF', downloads: 10 }] };
		}));
		const { models } = await getRecommendations(hw);
		expect(models[0]).toMatchObject({ quant: 'Q6_K', quantVerified: true, estimatedSizeGB: 6.1, tier: 'gpu' });
	});

	it('drops a repo whose file listing holds no GGUF at all', async () => {
		vi.stubGlobal('fetch', vi.fn(async (url: string) => {
			if (url.includes('gpt4all.io')) { return { ok: true, json: async () => [] }; }
			if (url.includes('/tree/main')) {
				return url.includes('Empty')
					? { ok: true, json: async () => [{ path: 'model.safetensors', size: 1e9 }] }
					: { ok: true, json: async () => [{ path: 'Good-8B-Q4_K_M.gguf', size: 4.9e9 }] };
			}
			return { ok: true, json: async () => [
				{ id: 'a/Empty-8B-GGUF', downloads: 99 },
				{ id: 'a/Good-8B-GGUF', downloads: 1 },
			] };
		}));
		const { models } = await getRecommendations(hw);
		expect(models.map((m) => m.modelId)).toEqual(['a/Good-8B-GGUF']);
	});

	it('keeps a repo whose weights carry no quant marker, on estimates', async () => {
		vi.stubGlobal('fetch', vi.fn(async (url: string) => {
			if (url.includes('gpt4all.io')) { return { ok: true, json: async () => [] }; }
			if (url.includes('/tree/main')) { return { ok: true, json: async () => [{ path: 'Spark-4B.gguf', size: 2.5e9 }] }; }
			return { ok: true, json: async () => [{ id: 'a/Spark-4B-GGUF', downloads: 10 }] };
		}));
		const { models } = await getRecommendations(hw);
		expect(models[0]).toMatchObject({ modelId: 'a/Spark-4B-GGUF', quantVerified: false });
	});

	it('keeps the estimate when a size lookup fails', async () => {
		vi.stubGlobal('fetch', vi.fn(async (url: string) => {
			if (url.includes('gpt4all.io')) { return { ok: true, json: async () => [] }; }
			if (url.includes('/tree/main')) { throw new TypeError('fetch failed'); }
			return { ok: true, json: async () => [{ id: 'a/Real-8B-GGUF', downloads: 10 }] };
		}));
		const { models, source } = await getRecommendations(hw);
		expect(source).toBe('live');
		expect(models[0]).toMatchObject({ modelId: 'a/Real-8B-GGUF', quantVerified: false });
	});

	it('stops waiting for size lookups after the refinement budget, keeping estimates', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout'] });
		try {
			vi.stubGlobal('fetch', vi.fn((url: string, init?: { signal?: AbortSignal }) => {
				if (url.includes('gpt4all.io')) { return Promise.resolve({ ok: true, json: async () => [] }); }
				if (url.includes('/tree/main')) {
					// Never answers on its own; only the shared deadline can end it.
					return new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))));
				}
				return Promise.resolve({ ok: true, json: async () => [{ id: 'a/Slow-8B-GGUF', downloads: 10 }] });
			}));
			const pending = getRecommendations(hw);
			await vi.advanceTimersByTimeAsync(5_000);
			const { models } = await pending;
			expect(models[0]).toMatchObject({ modelId: 'a/Slow-8B-GGUF', quantVerified: false });
		} finally {
			vi.useRealTimers();
		}
	});

	it('looks up a model whose Q4_K_M estimate misses but a smaller real quant fits', async () => {
		const GiB = 1024 ** 3;
		// 6 GB card, 8 GB RAM: an 8B at Q4_K_M (4.6 + KV + buffer) misses the GPU and RAM alone,
		// but its real Q3_K_M fits on the GPU.
		vi.stubGlobal('fetch', vi.fn(async (url: string) => {
			if (url.includes('gpt4all.io')) { return { ok: true, json: async () => [] }; }
			if (url.includes('/tree/main')) {
				return { ok: true, json: async () => [{ path: 'Tight-8B-Q3_K_M.gguf', size: 3.74 * GiB }] };
			}
			return { ok: true, json: async () => [{ id: 'a/Tight-8B-GGUF', downloads: 10 }] };
		}));
		const { models } = await getRecommendations({ ...hw, ramGB: 6, vramGB: 5 });
		expect(models[0]).toMatchObject({ modelId: 'a/Tight-8B-GGUF', quant: 'Q3_K_M', quantVerified: true, tier: 'gpu' });
	});

	it('looks up a model that only fits at the smallest eligible quant', async () => {
		const GiB = 1024 ** 3;
		// 4.4 GB card, 4 GB RAM: an 8B misses at Q3_K_M (3.63 + KV + buffer) but fits at Q3_K_S (3.26).
		vi.stubGlobal('fetch', vi.fn(async (url: string) => {
			if (url.includes('gpt4all.io')) { return { ok: true, json: async () => [] }; }
			if (url.includes('/tree/main')) {
				return { ok: true, json: async () => [{ path: 'Tight-8B-Q3_K_S.gguf', size: 3.26 * GiB }] };
			}
			return { ok: true, json: async () => [{ id: 'a/Tight-8B-GGUF', downloads: 10 }] };
		}));
		const { models } = await getRecommendations({ ...hw, ramGB: 4, vramGB: 4.4 });
		expect(models[0]).toMatchObject({ modelId: 'a/Tight-8B-GGUF', quant: 'Q3_K_S', quantVerified: true, tier: 'gpu' });
	});
});

describe('getRecommendations with a pool cache', () => {
	const HOUR = 3_600_000;
	const row = (id: string) => ({
		name: id, modelId: `a/${id}`, paramsB: 8, estimatedSizeGB: 4.6, minRamGB: 9, downloads: 1, likes: 0,
		hfUrl: `https://huggingface.co/a/${id}`, provider: 'huggingface' as const, company: 'A', family: 'A',
	});
	const memoryCache = (saved?: { savedAt: number; pool: ModelRecommendation[] }) => {
		let entry = saved;
		return {
			read: () => entry,
			write: (pool: ModelRecommendation[], savedAt = Date.now()) => { entry = { savedAt, pool }; },
			peek: () => entry,
		};
	};

	it('serves a fresh cache without refetching the catalogs', async () => {
		const fetchMock = vi.fn().mockRejectedValue(new TypeError('fetch failed'));
		vi.stubGlobal('fetch', fetchMock);
		const cache = memoryCache({ savedAt: Date.now() - HOUR, pool: [row('Cached-8B')] });
		const { models, source } = await getRecommendations(hw, { cache });
		const urls = fetchMock.mock.calls.map(([url]) => String(url));
		expect(urls.every((u) => u.includes('/tree/main'))).toBe(true);
		expect(source).toBe('live');
		expect(models[0].modelId).toBe('a/Cached-8B');
	});

	it('refines a fresh cache for this machine: a repo whose small real quant now fits is looked up', async () => {
		const GiB = 1024 ** 3;
		vi.stubGlobal('fetch', vi.fn(async (url: string) => {
			if (url.includes('/tree/main')) {
				return { ok: true, json: async () => [{ path: 'Cached-8B-Q3_K_M.gguf', size: 3.74 * GiB }] };
			}
			throw new Error(`unexpected fetch ${url}`);
		}));
		const savedAt = Date.now() - HOUR;
		const cache = memoryCache({ savedAt, pool: [row('Cached-8B')] });
		// Same tight machine as the live-path test: only the real Q3_K_M fits.
		const { models } = await getRecommendations({ ...hw, ramGB: 6, vramGB: 5 }, { cache });
		expect(models[0]).toMatchObject({ modelId: 'a/Cached-8B', quant: 'Q3_K_M', quantVerified: true, tier: 'gpu' });
		// The sizes are kept for the next scan, without making the listing look newer than it is.
		expect(cache.peek()?.pool[0].quantSizesGB).toHaveProperty('Q3_K_M');
		expect(cache.peek()?.savedAt).toBe(savedAt);
	});

	it('refetches a stale cache and stores the new pool', async () => {
		vi.stubGlobal('fetch', vi.fn(async (url: string) => {
			if (url.includes('gpt4all.io')) { return { ok: true, json: async () => [] }; }
			if (url.includes('/tree/main')) { return { ok: true, json: async () => [{ path: 'New-8B-Q4_K_M.gguf', size: 4.9e9 }] }; }
			return { ok: true, json: async () => [{ id: 'a/New-8B-GGUF', downloads: 10 }] };
		}));
		const cache = memoryCache({ savedAt: Date.now() - 7 * HOUR, pool: [row('Old-8B')] });
		const { models, source } = await getRecommendations(hw, { cache });
		expect(source).toBe('live');
		expect(models[0].modelId).toBe('a/New-8B-GGUF');
		expect(cache.peek()?.pool[0].modelId).toBe('a/New-8B-GGUF');
	});

	it('keeps the previous cache when one source fails', async () => {
		vi.stubGlobal('fetch', vi.fn(async (url: string) => {
			if (url.includes('gpt4all.io')) { throw new TypeError('fetch failed'); }
			if (url.includes('/tree/main')) { return { ok: true, json: async () => [{ path: 'New-8B-Q4_K_M.gguf', size: 4.9e9 }] }; }
			return { ok: true, json: async () => [{ id: 'a/New-8B-GGUF', downloads: 10 }] };
		}));
		const cache = memoryCache({ savedAt: Date.now() - 7 * HOUR, pool: [row('Old-8B')] });
		const { source } = await getRecommendations(hw, { cache });
		expect(source).toBe('live');
		expect(cache.peek()?.pool[0].modelId).toBe('a/Old-8B');
	});

	it('when offline, prefers the last fetched pool over the bundled catalog, and says how old it is', async () => {
		vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed')));
		const savedAt = Date.now() - 3 * 24 * HOUR;
		const { models, source, reason, cachedAt } = await getRecommendations(hw, { cache: memoryCache({ savedAt, pool: [row('Saved-8B')] }) });
		expect(source).toBe('cached');
		expect(reason).toBe('network');
		expect(cachedAt).toBe(savedAt);
		expect(models[0].modelId).toBe('a/Saved-8B');
	});

	it('ignores a cache older than 30 days when offline', async () => {
		vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed')));
		const cache = memoryCache({ savedAt: Date.now() - 31 * 24 * HOUR, pool: [row('Ancient-8B')] });
		const { source } = await getRecommendations(hw, { cache });
		expect(source).toBe('fallback');
	});

	it('treats a corrupted cache entry as absent', async () => {
		vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed')));
		const cache = { read: () => ({ savedAt: Date.now(), pool: [{ junk: true }] }) as never, write: () => {} };
		const { source } = await getRecommendations(hw, { cache });
		expect(source).toBe('fallback');
	});
});
