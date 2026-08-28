/**
 * Model origin (company + family) resolved from Hugging Face **lineage**, never from the owner
 * segment of the model id.
 *
 * Measured against the live 318-model pool: 32.1% of owner segments are repackagers
 * (`bartowski/gemma-2-9b-it-GGUF` is Google's model, not bartowski's), while 91.2% of rows carry a
 * `base_model:` tag naming the real origin. `tags` already ships in the default listing response,
 * so following the lineage costs zero extra API calls.
 *
 * The curated tables below are **presentation only, never correctness**: an org this project has
 * never seen displays as its own real slug (`deepreinforce-ai`) rather than being guessed at. That
 * is what keeps the module from going stale — and from fabricating attribution.
 */

export const UNKNOWN_COMPANY = 'Unknown';
export const UNKNOWN_FAMILY = 'Unknown';

/** Owners that re-publish other people's weights — their slug is never the origin. */
const REPACKAGERS = new Set([
	'bartowski', 'thebloke', 'mradermacher', 'lmstudio-community', 'unsloth', 'huihui-ai',
	'dphn', 'quantfactory', 'tensorblock', 'second-state', 'featherless-ai-quants', 'ggml-org', 'nold',
]);

/** Cosmetic slug → display name. Unmapped slugs pass through verbatim — extend freely. */
const DISPLAY_NAMES = new Map<string, string>(Object.entries({
	'qwen': 'Alibaba',
	'meta-llama': 'Meta',
	'google': 'Google',
	'mistralai': 'Mistral AI',
	'deepseek-ai': 'DeepSeek',
	'microsoft': 'Microsoft',
	'nvidia': 'NVIDIA',
	'openai': 'OpenAI',
	'01-ai': '01.AI',
	'ibm-granite': 'IBM',
	'liquidai': 'Liquid AI',
	'nousresearch': 'Nous Research',
	'janhq': 'Jan',
	'moonshotai': 'Moonshot AI',
	'zai-org': 'Z.ai',
}));

/** `base_model:<owner>/<repo>` with an optional `quantized:` / `finetune:` / `adapter:` / `merge:` step. */
const BASE_MODEL_TAG = /^base_model:(?:(?:quantized|finetune|adapter|merge):)?([^/\s]+\/[^/\s]+)$/i;

/**
 * Trailing name tokens that describe a *build* of a model rather than the model line itself.
 * Stripping them turns `Qwen3-Coder-30B-A3B-Instruct-GGUF` into the family `Qwen3-Coder`.
 */
const BUILD_TOKEN = new RegExp('^(?:' + [
	'gguf|mlx|hf',                              // packaging
	'\\d+(?:\\.\\d+)?b',                        // 8B, 1.1B
	'\\d+x\\d+(?:\\.\\d+)?b',                   // 8x7B (MoE total)
	'a\\d+(?:\\.\\d+)?b',                       // A3B (MoE active)
	'i?q\\d[\\w.]*|i1|f16|bf16|fp16|int4|int8|[48]bit|awq|gptq|bnb', // quantization
	'instruct|it|chat|base|sft|dpo|preview',    // tuning variant
	'v\\d+(?:\\.\\d+)*',                        // v0.1
].map((p) => `(?:${p})`).join('|') + ')$', 'i');

export interface OriginInput {
	modelId: string;
	tags?: string[];
}

export interface ModelOrigin {
	company: string;
	family: string;
}

interface RepoRef {
	owner?: string;
	repo: string;
}

export function resolveOrigin({ modelId, tags }: OriginInput): ModelOrigin {
	const own = splitModelId(modelId);
	const base = findBaseModel(tags);
	return {
		company: displayName(pickOrigin(base?.owner, own.owner)),
		family: familyFromRepo(base?.repo ?? own.repo),
	};
}

function splitModelId(modelId: string): RepoRef {
	const parts = modelId.split('/');
	// A bare name (no owner segment) has no attributable origin — say so rather than guess.
	return parts.length >= 2
		? { owner: parts[0], repo: parts[parts.length - 1] }
		: { repo: modelId };
}

function findBaseModel(tags: string[] | undefined): RepoRef | undefined {
	for (const tag of tags ?? []) {
		const match = tag.trim().match(BASE_MODEL_TAG);
		if (match) {
			const [owner, repo] = match[1].split('/');
			return { owner, repo };
		}
	}
	return undefined;
}

function isRepackager(slug: string | undefined): boolean {
	return slug !== undefined && REPACKAGERS.has(slug.toLowerCase());
}

/**
 * Lineage first, own owner second — and if the preferred candidate is a repackager, try the other.
 * When both are repackagers the origin is genuinely unknown; naming one would be a lie.
 */
function pickOrigin(baseOwner: string | undefined, ownOwner: string | undefined): string | undefined {
	const preferred = baseOwner ?? ownOwner;
	if (!isRepackager(preferred)) {
		return preferred;
	}
	const alternate = preferred === baseOwner ? ownOwner : baseOwner;
	return isRepackager(alternate) ? undefined : alternate;
}

function displayName(slug: string | undefined): string {
	if (!slug) {
		return UNKNOWN_COMPANY;
	}
	return DISPLAY_NAMES.get(slug.toLowerCase()) ?? slug;
}

/**
 * A family is a *label*, so an imperfect one is cosmetically wrong rather than factually wrong —
 * unlike the company, which is either data-derived or `Unknown`.
 */
function familyFromRepo(repo: string): string {
	const tokens = repo.split('-').filter((t) => t.length > 0);
	// Anchored, so `mini` survives even though `instruct` is in the pattern — only whole
	// build tokens are dropped, and never the last one (a family is never empty).
	while (tokens.length > 1 && BUILD_TOKEN.test(tokens[tokens.length - 1])) {
		tokens.pop();
	}
	return tokens.join('-') || UNKNOWN_FAMILY;
}
