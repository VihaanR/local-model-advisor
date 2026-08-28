import catalog from './catalog.json';
import { CPU_OVERHEAD_GB, OS_RESERVE_FRACTION, TIMEOUT_MS } from './constants';
import { dedupeByName } from './dedupe';
import { HttpError, classifyFetchError } from './errors';
import { estimateSizeGB, parseParamCount } from './estimate';
import { fetchGpt4AllModels } from './gpt4all';
import { scoreModels } from './score';
import { resolveOrigin } from './taxonomy';
import type { CatalogSource, FetchFailureReason, HardwareInfo, ModelRecommendation, ScoredModel } from './types';

export { HttpError, classifyFetchError };

// limit=500 measured against the live endpoint: ~318 usable models after filtering and de-duplication,
// ~400ms, 0.26 MB — flat latency versus limit=100, and rank 500+ is obscure repackagings anyway.
const HF_ENDPOINT = 'https://huggingface.co/api/models?filter=gguf&pipeline_tag=text-generation&sort=downloads&limit=500';

interface HfRow {
	modelId?: string;
	id?: string;
	downloads?: number;
	likes?: number;
	/** Already present in the default listing response — resolving lineage costs no extra request. */
	tags?: string[];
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
		const paramsB = parseParamCount(modelId);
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
			minRamGB: Math.ceil((sizeGB + CPU_OVERHEAD_GB) / (1 - OS_RESERVE_FRACTION)),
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

export async function getRecommendations(
	hw: HardwareInfo,
	opts: { token?: string } = {}
): Promise<{ models: ScoredModel[]; source: CatalogSource; reason?: FetchFailureReason }> {
	const [hfResult, gpt4AllResult] = await Promise.allSettled([
		fetchLiveModels(opts),
		fetchGpt4AllModels(),
	]);

	const live: ModelRecommendation[] = [
		...(hfResult.status === 'fulfilled' ? hfResult.value : []),
		...(gpt4AllResult.status === 'fulfilled' ? gpt4AllResult.value : []),
	];

	if (live.length > 0) {
		return { models: scoreModels(dedupeByName(live), hw), source: 'live' };
	}

	// Both sources answering successfully with nothing usable is an upstream/index problem —
	// reporting it as a network failure would blame the user's connection for someone else's bug.
	const bothAnswered = hfResult.status === 'fulfilled' && gpt4AllResult.status === 'fulfilled';
	if (bothAnswered) {
		return { models: scoreModels(loadFallbackCatalog(), hw), source: 'fallback', reason: 'empty' };
	}

	const primaryError = hfResult.status === 'rejected' ? hfResult.reason : (gpt4AllResult as PromiseRejectedResult).reason;
	return { models: scoreModels(loadFallbackCatalog(), hw), source: 'fallback', reason: classifyFetchError(primaryError) };
}
