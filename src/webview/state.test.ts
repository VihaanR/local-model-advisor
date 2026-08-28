import { describe, it, expect } from 'vitest';
import { applyUiAction, reduce, initialState, fallbackBannerText } from './state';
import type { HardwareInfo, ScoredModel } from '../models/types';

const hw: HardwareInfo = { cpuModel: 'x', physicalCores: 8, ramGB: 16, gpuModel: null, vramGB: 0 };
const models: ScoredModel[] = [{
	name: 'm', modelId: 'a/m', paramsB: 7, estimatedSizeGB: 4.2, minRamGB: 9,
	downloads: 10, likes: 1, hfUrl: 'https://huggingface.co/a/m', tier: 'cpu', score: 100,
	provider: 'huggingface', company: 'Acme', family: 'Acme-1',
}];

describe('initialState', () => {
	it('opens idle and not scanning — nothing runs until SCAN is clicked', () => {
		expect(initialState.status).toBe('idle');
		expect(initialState.scanning).toBe(false);
		expect(initialState.sort).toBe('recommended');
		expect(initialState.filter).toBe('all');
		expect(initialState.page).toBe(1);
	});
});

describe('reduce', () => {
	it('scanning sets loading status and scanning true', () => {
		const next = reduce({ ...initialState, status: 'results', scanning: false }, { type: 'scanning' });
		expect(next.status).toBe('loading');
		expect(next.scanning).toBe(true);
	});
	it('hardware sets loading status and stores hardware, keeps scanning true', () => {
		const next = reduce(initialState, { type: 'hardware', hardware: hw });
		expect(next.status).toBe('loading');
		expect(next.hardware).toEqual(hw);
		expect(next.scanning).toBe(true);
	});
	it('models sets results status, stores models/source/reason, and clears scanning', () => {
		const next = reduce(initialState, { type: 'models', models, source: 'fallback', reason: 'auth' });
		expect(next.status).toBe('results');
		expect(next.models).toEqual(models);
		expect(next.source).toBe('fallback');
		expect(next.reason).toBe('auth');
		expect(next.scanning).toBe(false);
	});
	it('models resets the page — page 7 of the previous result set may not exist in this one', () => {
		const onPage7 = { ...initialState, page: 7 };
		expect(reduce(onPage7, { type: 'models', models, source: 'live' }).page).toBe(1);
	});
	it('error sets error status, stores the message, and clears scanning', () => {
		const next = reduce(initialState, { type: 'error', message: 'boom' });
		expect(next.status).toBe('error');
		expect(next.errorMessage).toBe('boom');
		expect(next.scanning).toBe(false);
	});
	it('a scanning message after results clears stale hardware-independent fields correctly (state replay scenario)', () => {
		const afterResults = reduce(initialState, { type: 'models', models, source: 'live' });
		const replay = reduce(afterResults, { type: 'scanning' });
		expect(replay.status).toBe('loading');
		expect(replay.models).toEqual(models); // old results stay until new ones arrive; loader just overlays
	});
	it('never mutates the state it is given', () => {
		const before = { ...initialState };
		reduce(initialState, { type: 'models', models, source: 'live' });
		expect(initialState).toEqual(before);
	});
});

describe('applyUiAction', () => {
	const onPage4 = { ...initialState, status: 'results' as const, models, page: 4 };

	it('setFilter stores the filter and resets to page 1', () => {
		const next = applyUiAction(onPage4, { type: 'setFilter', filter: 'gpu' });
		expect(next.filter).toBe('gpu');
		expect(next.page).toBe(1);
	});
	it('setSort stores the sort key and resets to page 1', () => {
		// A stale page number on a re-ordered or shorter list is the obvious bug here.
		const next = applyUiAction(onPage4, { type: 'setSort', sort: 'company' });
		expect(next.sort).toBe('company');
		expect(next.page).toBe(1);
	});
	it('setPage stores the page and leaves filter and sort alone', () => {
		const sorted = applyUiAction(onPage4, { type: 'setSort', sort: 'downloads' });
		const next = applyUiAction(sorted, { type: 'setPage', page: 3 });
		expect(next.page).toBe(3);
		expect(next.sort).toBe('downloads');
		expect(next.filter).toBe('all');
	});
	it('setPage clamps below 1', () => {
		expect(applyUiAction(onPage4, { type: 'setPage', page: 0 }).page).toBe(1);
	});
	it('never mutates the state it is given', () => {
		const before = { ...onPage4 };
		applyUiAction(onPage4, { type: 'setFilter', filter: 'cpu' });
		expect(onPage4).toEqual(before);
	});
});

describe('fallbackBannerText', () => {
	it('gives a distinct message per failure reason', () => {
		expect(fallbackBannerText('auth')).toMatch(/token rejected/i);
		expect(fallbackBannerText('rate-limit')).toMatch(/rate limit/i);
		expect(fallbackBannerText('server')).toMatch(/issues/i);
		expect(fallbackBannerText('network')).toMatch(/unreachable/i);
		expect(fallbackBannerText('empty')).toMatch(/no usable entries/i);
		expect(fallbackBannerText(undefined)).toMatch(/unreachable/i);
	});
});
