import type { ScoredModel } from './types';

/** The nine orderings the sort dropdown offers, in the order they appear in it. */
export const SORT_KEYS = [
	'recommended', 'params-desc', 'params-asc', 'downloads',
	'size-asc', 'name', 'provider', 'company', 'family',
] as const;

export type SortKey = typeof SORT_KEYS[number];

export const SORT_LABELS: Record<SortKey, string> = {
	'recommended': 'Recommended',
	'params-desc': 'Params ↓',
	'params-asc': 'Params ↑',
	'downloads': 'Most downloaded',
	'size-asc': 'Size ↑',
	'name': 'Name A–Z',
	'provider': 'Source site',
	'company': 'Company of origin',
	'family': 'Model family',
};

/**
 * Every comparator returns 0 on equal primaries and lets `byScore` decide, so the grouping sorts
 * (`provider` / `company` / `family`) still surface the best-fit model first inside each group —
 * a plain A–Z group sort would otherwise leave whatever order the pool happened to arrive in.
 */
const COMPARATORS: Record<SortKey, (a: ScoredModel, b: ScoredModel) => number> = {
	'recommended': () => 0,
	'params-desc': (a, b) => b.paramsB - a.paramsB,
	'params-asc': (a, b) => a.paramsB - b.paramsB,
	'downloads': (a, b) => b.downloads - a.downloads,
	'size-asc': (a, b) => a.estimatedSizeGB - b.estimatedSizeGB,
	'name': (a, b) => text(a.name, b.name),
	'provider': (a, b) => text(a.provider, b.provider),
	'company': (a, b) => text(a.company, b.company),
	'family': (a, b) => text(a.family, b.family),
};

/** Returns a sorted copy — the caller's array (host-owned state) is never reordered in place. */
export function sortModels(models: ScoredModel[], key: SortKey): ScoredModel[] {
	const primary = COMPARATORS[key];
	return [...models].sort((a, b) => primary(a, b) || byScore(a, b));
}

function byScore(a: ScoredModel, b: ScoredModel): number {
	return b.score - a.score;
}

function text(a: string, b: string): number {
	return a.localeCompare(b, 'en', { sensitivity: 'base', numeric: true });
}
