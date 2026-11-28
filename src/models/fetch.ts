import catalog from './catalog.json';
import {
	CACHE_FRESH_MS, CACHE_MAX_AGE_MS, REFINE_BUDGET_MS, REFINE_CONCURRENCY, REFINE_COUNT, TIMEOUT_MS,
	UNKNOWN_TRAINED_CONTEXT, ollamaDefaultContext,
} from './constants';
import { dedupeByName } from './dedupe';
import { HttpError, classifyFetchError } from './errors';
import { parseParamCount } from './estimate';
import { QUANT_LADDER, SMALLEST_RECOMMENDED_QUANT, estimateSizeGB, hasModelGguf, quantSizesFromTree, type TreeFile } from './quant';
import { fetchGpt4AllModels } from './gpt4all';
import { minRamGB, scoreModels } from './score';
import { resolveOrigin } from './taxonomy';
import type { CatalogSource, FetchFailureReason, HardwareInfo, ModelRecommendation, ScoredModel } from './types';

export { HttpError, classifyFetchError };

// limit=500 measured against the live endpoint: ~318 usable models after filtering and de-duplication.
// `expand[]=gguf` adds Hugging Face's own GGUF metadata (param count for 497 of the top 500, measured
// 2026-11-28). Asking for any `expand` drops the default fields, so downloads/likes/tags are listed too.
// The cost is payload: ~3.9 MB instead of ~0.26 MB, because the chat template rides along.
const HF_ENDPOINT = 'https://huggingface.co/api/models?filter=gguf&pipeline_tag=text-generation&sort=downloads&limit=500'
	+ '&expand[]=gguf&expand[]=downloads&expand[]=likes&expand[]=tags';
const HF_TREE = (modelId: string) => `https://huggingface.co/api/models/${modelId}/tree/main?recursive=true`;

interface HfRow {
	modelId?: string;
	id?: string;
	downloads?: number;
	likes?: number;
	/** Already present in the default listing response — resolving lineage costs no extra request. */
	tags?: string[];
	gguf?: { total?: number; context_length?: number };
}

/**
 * Billions of params from HF's GGUF metadata, cross-checked against the name.
 *
 * Neither source is reliable alone: names carry no size for ~24% of the pool and are wrong for
 * "E4B"-style effective-size names, while `gguf.total` is read from one file and can describe an
 * auxiliary draft/MTP file (a "27B" repo reporting 0.5B). Taking the larger is the conservative
 * choice: overstating size can only demote a model to a safer tier.
 */
export function resolveParamsB(modelId: string, ggufTotal: number | undefined): number | null {
	const fromName = parseParamCount(modelId);
	const fromMeta = ggufTotal && ggufTotal > 0 ? Math.round((ggufTotal / 1e9) * 10) / 10 : null;
	if (fromName === null) { return fromMeta; }
	if (fromMeta === null) { return fromName; }
	return Math.max(fromName, fromMeta);
}

export async function fetchLiveModels(
	opts: { token?: string; signal?: AbortSignal } = {}
): Promise<ModelRecommendation[]> {
	const headers: Record<string, string> = { 'User-Agent': 'local-model-advisor-vscode' };
	if (opts.token) {
		headers.Authorization = `Bearer ${opts.token}`;
	}
	const res = await fetch(HF_ENDPOINT, {
		headers,
		signal: opts.signal ?? AbortSignal.timeout(TIMEOUT_MS),
	});
	if (!res.ok) {
		throw new HttpError(res.status, `Hugging Face API returned ${res.status}`);
	}
	const rows = (await res.json()) as HfRow[];
	const out: ModelRecommendation[] = [];
	for (const row of rows) {
		const modelId = row.modelId ?? row.id;
		if (!modelId) {
			continue;
		}
		const paramsB = resolveParamsB(modelId, row.gguf?.total);
		if (paramsB === null) {
			continue;
		}
		const sizeGB = estimateSizeGB(paramsB);
		// Origin is resolved here and nowhere else: `tags` exists only at fetch time, so deferring
		// this to the scorer or the UI would throw the lineage signal away.
		const { company, family } = resolveOrigin({ modelId, tags: row.tags });
		out.push({
			name: modelId.split('/').pop() ?? modelId,
			modelId,
			paramsB,
			estimatedSizeGB: sizeGB,
			minRamGB: minRamGB(sizeGB, paramsB),
			...(row.gguf?.context_length ? { maxContextTokens: row.gguf.context_length } : {}),
			downloads: row.downloads ?? 0,
			likes: row.likes ?? 0,
			hfUrl: `https://huggingface.co/${modelId}`,
			provider: 'huggingface',
			company,
			family,
		});
	}

	return dedupeByName(out);
}

const NUMERIC_FIELDS = ['paramsB', 'estimatedSizeGB', 'minRamGB', 'downloads', 'likes'] as const;
const STRING_FIELDS = ['name', 'modelId', 'hfUrl', 'company', 'family'] as const;

/**
 * A bundled row carries everything but `provider`, which the loader supplies — every catalog entry
 * is a `huggingface.co` URL. `company`/`family` are hand-curated there: the entries are mostly
 * repackager-owned with no tags, so lineage cannot be resolved for them.
 */
export type CatalogRow = Omit<ModelRecommendation, 'provider'>;

/**
 * Runtime shape check for a catalog row. `import catalog from './catalog.json'` is typed by
 * inference, so a hand-edit that drops or mistypes a field type-checks fine and only surfaces
 * as `NaN` in the UI — this is the guard that catches it instead.
 */
export function isModelRecommendation(value: unknown): value is CatalogRow {
	if (typeof value !== 'object' || value === null) {
		return false;
	}
	const row = value as Record<string, unknown>;
	return STRING_FIELDS.every((f) => typeof row[f] === 'string')
		&& NUMERIC_FIELDS.every((f) => typeof row[f] === 'number' && Number.isFinite(row[f]));
}

export function loadFallbackCatalog(): ModelRecommendation[] {
	return (catalog as unknown[])
		.filter(isModelRecommendation)
		.map((row) => ({ ...row, provider: 'huggingface' as const }));
}

/**
 * Real per-quant file sizes for one repo. An empty result means the repo has no GGUF weights at all;
 * `null` means it has some but none name their quant, so the caller should keep its estimate.
 */
export async function fetchQuantSizes(
	modelId: string, opts: { token?: string; signal?: AbortSignal } = {}
): Promise<Record<string, number> | null> {
	const headers: Record<string, string> = { 'User-Agent': 'local-model-advisor-vscode' };
	if (opts.token) {
		headers.Authorization = `Bearer ${opts.token}`;
	}
	const res = await fetch(HF_TREE(modelId), { headers, signal: opts.signal ?? AbortSignal.timeout(TIMEOUT_MS) });
	if (!res.ok) {
		throw new HttpError(res.status, `Hugging Face tree returned ${res.status}`);
	}
	const files = (await res.json()) as unknown;
	// A malformed listing must not read as "no GGUF here": that would drop a real model.
	if (!Array.isArray(files) || files.some((f) => typeof (f as TreeFile | null)?.path !== 'string')) {
		throw new Error(`Unexpected file listing for ${modelId}`);
	}
	if (!hasModelGguf(files)) {
		return {};
	}
	const sizes = quantSizesFromTree(files);
	return Object.keys(sizes).length > 0 ? sizes : null;
}

/** Estimates down to the smallest eligible quant, so a model that only fits at 3.5 bpw is still looked up. */
function ladderEstimates(paramsB: number): Record<string, number> {
	return Object.fromEntries([...QUANT_LADDER, SMALLEST_RECOMMENDED_QUANT].map((q) => [q, estimateSizeGB(paramsB, q)]));
}

async function mapLimited<T>(
	items: T[], limit: number, fn: (item: T) => Promise<void>, signal?: AbortSignal
): Promise<void> {
	let next = 0;
	const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
		while (next < items.length && !signal?.aborted) {
			await fn(items[next++]);
		}
	});
	await Promise.all(workers);
}

/**
 * Replaces size estimates with real file sizes for the repos most likely to be shown, and drops
 * repos that turn out to hold no GGUF at all. A failed lookup keeps the estimate: refinement can
 * only improve accuracy, never cost the user a result.
 */
async function refineTopModels(
	pool: ModelRecommendation[], hw: HardwareInfo, contextTokens: number, token?: string,
	prep: (pool: ModelRecommendation[]) => ModelRecommendation[] = (p) => p
): Promise<ModelRecommendation[]> {
	// Pick targets as if every ladder quant existed. Ranking the rows as scored (Q4_K_M only while
	// unverified) would drop a model whose Q4_K_M misses but whose real Q3_K_M fits, before its
	// lookup could discover that.
	const optimistic = pool.map((m) => (m.quantSizesGB ? m : { ...m, quantSizesGB: ladderEstimates(m.paramsB) }));
	const unverified = new Set(pool.filter((m) => !m.quantSizesGB).map((m) => m.modelId));
	const targets = scoreModels(prep(optimistic), hw, contextTokens)
		.filter((m) => m.provider === 'huggingface' && unverified.has(m.modelId))
		.slice(0, REFINE_COUNT)
		.map((m) => m.modelId);
	const sizes = new Map<string, Record<string, number>>();
	// One shared deadline: a slow tree endpoint costs the scan at most REFINE_BUDGET_MS, not a
	// timeout per request in sequence. Aborted lookups simply keep their estimates.
	const budget = new AbortController();
	const timer = setTimeout(() => budget.abort(), REFINE_BUDGET_MS);
	const deadline = budget.signal;
	await mapLimited(targets, REFINE_CONCURRENCY, async (modelId) => {
		try {
			const found = await fetchQuantSizes(modelId, { token, signal: deadline });
			if (found) { sizes.set(modelId, found); }
		} catch {
			// Keep the estimate.
		}
	}, deadline);
	clearTimeout(timer);
	return pool.flatMap((m) => {
		const found = sizes.get(m.modelId);
		if (!found) { return [m]; }
		if (Object.keys(found).length === 0) { return []; }
		return [{ ...m, quantSizesGB: found }];
	});
}

/**
 * For the automatic context only: give rows with no trained-context metadata the conservative
 * `UNKNOWN_TRAINED_CONTEXT`, as Ollama would cap them. An explicit setting is honoured as asked.
 */
export function assumeTrainedContext(pool: ModelRecommendation[]): ModelRecommendation[] {
	return pool.map((m) => (m.maxContextTokens && m.maxContextTokens > 0
		? m
		: { ...m, maxContextTokens: UNKNOWN_TRAINED_CONTEXT }));
}

export interface CachedPool {
	savedAt: number;
	pool: ModelRecommendation[];
}

/** Where the last live pool is kept between scans. The extension backs it with `globalState`. */
export interface PoolCache {
	read(): CachedPool | undefined;
	/** `savedAt` defaults to now; pass the original time to add sizes without extending freshness. */
	write(pool: ModelRecommendation[], savedAt?: number): void | PromiseLike<void>;
}

/** A cache entry is persisted data from an older build: shape-check it like the bundled catalog. */
function readCache(cache: PoolCache | undefined): CachedPool | undefined {
	const entry = cache?.read();
	if (!entry || typeof entry.savedAt !== 'number' || !Array.isArray(entry.pool) || entry.pool.length === 0) {
		return undefined;
	}
	return entry.pool.every(isModelRecommendation) ? entry : undefined;
}

export interface Recommendations {
	models: ScoredModel[];
	source: CatalogSource;
	reason?: FetchFailureReason;
	cachedAt?: number;
	/** The context the sizes assume, after resolving "auto". */
	contextTokens: number;
}

export async function getRecommendations(
	hw: HardwareInfo,
	opts: { token?: string; contextTokens?: number; cache?: PoolCache } = {}
): Promise<Recommendations> {
	// No explicit context (or the "auto" setting): size for what `ollama run` will allocate here.
	const auto = !(opts.contextTokens && opts.contextTokens > 0);
	const contextTokens = auto ? ollamaDefaultContext(hw.vramGB) : opts.contextTokens!;
	const prep = auto ? assumeTrainedContext : (pool: ModelRecommendation[]) => pool;
	const cached = readCache(opts.cache);
	const age = cached ? Date.now() - cached.savedAt : Infinity;
	if (cached && age < CACHE_FRESH_MS) {
		// The listing is reused, but size lookups depend on this machine and context: refine again so a
		// repo that newly reaches the top here gets its real sizes. Already-verified rows are skipped.
		const refined = await refineTopModels(cached.pool, hw, contextTokens, opts.token, prep);
		// Keep what was learned, so the next scan does not repeat these lookups. Unchanged rows come
		// back as the same objects, so identity tells whether anything was added or dropped.
		const changed = refined.length !== cached.pool.length || refined.some((m, i) => m !== cached.pool[i]);
		if (changed) {
			try {
				await opts.cache?.write(refined, cached.savedAt);
			} catch {
				// Only costs the next scan these lookups again.
			}
		}
		return { models: scoreModels(prep(refined), hw, contextTokens), source: 'live', contextTokens };
	}

	const [hfResult, gpt4AllResult] = await Promise.allSettled([
		fetchLiveModels({ token: opts.token }),
		fetchGpt4AllModels(),
	]);

	const live: ModelRecommendation[] = [
		...(hfResult.status === 'fulfilled' ? hfResult.value : []),
		...(gpt4AllResult.status === 'fulfilled' ? gpt4AllResult.value : []),
	];

	if (live.length > 0) {
		const refined = await refineTopModels(dedupeByName(live), hw, contextTokens, opts.token, prep);
		// Cache only a complete pool: a partial one (one source failed) would hide that source's models
		// from offline scans for up to 30 days. The auto-context assumption is applied at each scoring.
		const complete = hfResult.status === 'fulfilled' && gpt4AllResult.status === 'fulfilled';
		if (complete) {
			try {
				await opts.cache?.write(refined);
			} catch {
				// A cache that cannot be written only costs the next scan its speed-up.
			}
		}
		return { models: scoreModels(prep(refined), hw, contextTokens), source: 'live', contextTokens };
	}

	// Both sources answering successfully with nothing usable is an upstream/index problem —
	// reporting it as a network failure would blame the user's connection for someone else's bug.
	const bothAnswered = hfResult.status === 'fulfilled' && gpt4AllResult.status === 'fulfilled';
	const primaryError = hfResult.status === 'rejected' ? hfResult.reason : (gpt4AllResult as PromiseRejectedResult | undefined)?.reason;
	const reason: FetchFailureReason = bothAnswered ? 'empty' : classifyFetchError(primaryError);

	// The last pool this machine fetched beats a bundled list frozen at release time.
	if (cached && age < CACHE_MAX_AGE_MS) {
		return {
			models: scoreModels(prep(cached.pool), hw, contextTokens), source: 'cached', reason, cachedAt: cached.savedAt, contextTokens,
		};
	}
	return { models: scoreModels(prep(loadFallbackCatalog()), hw, contextTokens), source: 'fallback', reason, contextTokens };
}
