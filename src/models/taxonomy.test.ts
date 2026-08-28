import { describe, it, expect } from 'vitest';
import { resolveOrigin, UNKNOWN_COMPANY } from './taxonomy';

/**
 * The whole point of this module is that origin is *derived from data*, never guessed from the
 * owner segment of the model id — 32% of owners in the live pool are repackagers. These tests pin
 * the anti-fabrication guarantee: an org this project has never heard of must display as itself,
 * and a chain that only ever reaches repackagers must say "Unknown" rather than name one.
 */
describe('resolveOrigin — company', () => {
	it('resolves a repackager-owned row to the base model owner, not the repackager', () => {
		const out = resolveOrigin({
			modelId: 'bartowski/gemma-2-9b-it-GGUF',
			tags: ['gguf', 'base_model:google/gemma-2-9b-it', 'text-generation'],
		});
		expect(out.company).toBe('Google');
	});

	it('parses the quantized: sub-prefix inside a base_model tag', () => {
		const out = resolveOrigin({
			modelId: 'mradermacher/Qwen3-8B-i1-GGUF',
			tags: ['base_model:quantized:Qwen/Qwen3-8B'],
		});
		expect(out.company).toBe('Alibaba');
		expect(out.family).toBe('Qwen3');
	});

	it('parses the finetune:, adapter: and merge: sub-prefixes too', () => {
		for (const prefix of ['finetune', 'adapter', 'merge']) {
			const out = resolveOrigin({
				modelId: 'TheBloke/Something-7B-GGUF',
				tags: [`base_model:${prefix}:mistralai/Mistral-7B-Instruct-v0.3`],
			});
			expect(out.company).toBe('Mistral AI');
		}
	});

	it('falls back to the model id owner when there is no base_model tag', () => {
		const out = resolveOrigin({ modelId: 'Qwen/Qwen2.5-7B-Instruct-GGUF', tags: ['gguf'] });
		expect(out.company).toBe('Alibaba');
	});

	it('resolves a first-party row with no tags at all to its own owner', () => {
		const out = resolveOrigin({ modelId: 'meta-llama/Llama-3.1-8B-Instruct' });
		expect(out.company).toBe('Meta');
	});

	it('passes an unmapped org slug through verbatim instead of inventing a company', () => {
		const out = resolveOrigin({
			modelId: 'bartowski/Ornith-1.0-9B-GGUF',
			tags: ['base_model:deepreinforce-ai/Ornith-1.0-9B'],
		});
		expect(out.company).toBe('deepreinforce-ai');
	});

	it('reports Unknown when both the owner and the base model owner are repackagers', () => {
		const out = resolveOrigin({
			modelId: 'mradermacher/Mystery-7B-GGUF',
			tags: ['base_model:bartowski/Mystery-7B-GGUF'],
		});
		expect(out.company).toBe(UNKNOWN_COMPANY);
		expect(out.company).not.toMatch(/bartowski|mradermacher/);
	});

	it('reports Unknown for a repackager-owned row with no lineage to fall back to', () => {
		expect(resolveOrigin({ modelId: 'TheBloke/Mixtral-8x7B-Instruct-v0.1-GGUF' }).company)
			.toBe(UNKNOWN_COMPANY);
	});

	it('ignores a malformed base_model tag and falls back to the model id owner', () => {
		const out = resolveOrigin({ modelId: 'google/gemma-3-4b-it', tags: ['base_model:not-a-repo-path'] });
		expect(out.company).toBe('Google');
	});

	it('reports Unknown for a model id with no owner segment', () => {
		expect(resolveOrigin({ modelId: 'orphan-model-7B' }).company).toBe(UNKNOWN_COMPANY);
	});
});

describe('resolveOrigin — family', () => {
	it('takes the family from the base model repo name, stripping the size suffix', () => {
		expect(resolveOrigin({ modelId: 'bartowski/Qwen3-8B-GGUF', tags: ['base_model:Qwen/Qwen3-8B'] }).family)
			.toBe('Qwen3');
	});

	it('falls back to the model own name with quant/size/GGUF suffixes stripped', () => {
		expect(resolveOrigin({ modelId: 'bartowski/Meta-Llama-3.1-8B-Instruct-GGUF' }).family)
			.toBe('Meta-Llama-3.1');
	});

	it('strips MoE active-parameter suffixes as well as the total size', () => {
		expect(resolveOrigin({ modelId: 'unsloth/Qwen3-Coder-30B-A3B-Instruct-GGUF' }).family)
			.toBe('Qwen3-Coder');
	});

	it('keeps a version number that is part of the family name', () => {
		expect(resolveOrigin({ modelId: 'bartowski/Ornith-1.0-9B-GGUF' }).family).toBe('Ornith-1.0');
	});

	it('never returns an empty family', () => {
		expect(resolveOrigin({ modelId: 'a/8B-GGUF' }).family).not.toBe('');
		expect(resolveOrigin({ modelId: '' }).family).not.toBe('');
	});
});
