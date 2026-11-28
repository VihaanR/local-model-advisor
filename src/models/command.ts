import type { ScoredModel } from './types';

/**
 * The `ollama run` command for a row. The quant tag is added only when the file is known to exist in
 * the repo: an estimated quant that the repo does not ship would make Ollama fail with "not found",
 * whereas the bare repo lets Ollama pick its default (Q4_K_M when present).
 */
export function ollamaCommand(m: Pick<ScoredModel, 'modelId' | 'quant' | 'quantVerified'>): string {
	const tag = m.quantVerified ? `:${m.quant}` : '';
	return `ollama run hf.co/${m.modelId}${tag}`;
}
