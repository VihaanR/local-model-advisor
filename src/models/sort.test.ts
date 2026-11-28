import { describe, it, expect } from 'vitest';
import { SORT_KEYS, sortModels, type SortKey } from './sort';
import type { ModelProvider, ScoredModel } from './types';

const m = (
	name: string,
	over: Partial<ScoredModel> = {}
): ScoredModel => ({
	name,
	modelId: `owner/${name}`,
	paramsB: 7,
	estimatedSizeGB: 4.2,
	minRamGB: 9,
	downloads: 100,
	likes: 0,
	hfUrl: `https://huggingface.co/owner/${name}`,
	provider: 'huggingface' as ModelProvider,
	company: 'Acme',
	family: 'Acme-1',
	tier: 'cpu',
	quant: 'Q4_K_M',
	quantVerified: false, gpuPercent: 100,
	score: 1000,
	...over,
});

const names = (models: ScoredModel[]) => models.map((x) => x.name);

describe('sortModels', () => {
	it('never mutates the input array', () => {
		const input = [m('b', { score: 1 }), m('a', { score: 2 })];
		const snapshot = names(input);
		const out = sortModels(input, 'name');
		expect(names(input)).toEqual(snapshot);
		expect(out).not.toBe(input);
	});

	it('recommended keeps score order, highest first', () => {
		const out = sortModels([m('low', { score: 10 }), m('high', { score: 99 })], 'recommended');
		expect(names(out)).toEqual(['high', 'low']);
	});

	it('params-desc orders by parameter count, largest first', () => {
		const out = sortModels([m('small', { paramsB: 3 }), m('big', { paramsB: 70 })], 'params-desc');
		expect(names(out)).toEqual(['big', 'small']);
	});

	it('params-asc orders by parameter count, smallest first', () => {
		const out = sortModels([m('big', { paramsB: 70 }), m('small', { paramsB: 3 })], 'params-asc');
		expect(names(out)).toEqual(['small', 'big']);
	});

	it('downloads orders by popularity, most first', () => {
		const out = sortModels([m('rare', { downloads: 5 }), m('popular', { downloads: 5_000_000 })], 'downloads');
		expect(names(out)).toEqual(['popular', 'rare']);
	});

	it('size-asc orders by estimated size on disk, smallest first', () => {
		const out = sortModels([m('fat', { estimatedSizeGB: 33.6 }), m('lean', { estimatedSizeGB: 0.7 })], 'size-asc');
		expect(names(out)).toEqual(['lean', 'fat']);
	});

	it('name orders A–Z, case-insensitively', () => {
		const out = sortModels([m('zephyr'), m('Alpha'), m('mistral')], 'name');
		expect(names(out)).toEqual(['Alpha', 'mistral', 'zephyr']);
	});

	it('provider groups by source site, A–Z', () => {
		const out = sortModels([m('hf', { provider: 'huggingface' }), m('g4a', { provider: 'gpt4all' })], 'provider');
		expect(names(out)).toEqual(['g4a', 'hf']);
	});

	it('company groups A–Z', () => {
		const out = sortModels([m('z', { company: 'Zeta' }), m('a', { company: 'Alibaba' })], 'company');
		expect(names(out)).toEqual(['a', 'z']);
	});

	it('family groups A–Z', () => {
		const out = sortModels([m('q', { family: 'Qwen3' }), m('l', { family: 'Llama-3.1' })], 'family');
		expect(names(out)).toEqual(['l', 'q']);
	});

	describe('tie-break', () => {
		// Every comparator falls back to score descending so the grouping sorts still surface the
		// best-fit model first inside each group. This is the rule most likely to be dropped.
		// Both rows are identical in every sortable field, so every comparator ties and only the
		// fallback can decide the order. `modelId` is not a sort key, so it is safe to tell them apart with.
		it.each(SORT_KEYS)('%s falls back to score descending on a tie', (key: SortKey) => {
			const out = sortModels([
				m('same', { score: 10, modelId: 'a/worse' }),
				m('same', { score: 90, modelId: 'a/better' }),
			], key);
			expect(out.map((x) => x.modelId)).toEqual(['a/better', 'a/worse']);
		});

		it('orders within a company group by score, not by input order', () => {
			const out = sortModels([
				m('acme-weak', { company: 'Acme', score: 1000 }),
				m('beta-best', { company: 'Beta', score: 3200 }),
				m('acme-best', { company: 'Acme', score: 3100 }),
				m('beta-weak', { company: 'Beta', score: 1100 }),
			], 'company');
			expect(names(out)).toEqual(['acme-best', 'acme-weak', 'beta-best', 'beta-weak']);
		});
	});

	it('exposes exactly the nine sort keys the UI offers', () => {
		expect(SORT_KEYS).toEqual([
			'recommended', 'params-desc', 'params-asc', 'downloads',
			'size-asc', 'name', 'provider', 'company', 'family',
		]);
	});

	it('returns an empty array unchanged', () => {
		expect(sortModels([], 'company')).toEqual([]);
	});
});
