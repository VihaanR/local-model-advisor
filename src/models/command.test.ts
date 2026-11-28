import { describe, it, expect } from 'vitest';
import { ollamaCommand } from './command';
import { isAllowedCopyText } from '../validate';

describe('ollamaCommand', () => {
	it('tags a verified quant', () => {
		const cmd = ollamaCommand({ modelId: 'bartowski/Qwen2.5-7B-Instruct-GGUF', quant: 'Q6_K', quantVerified: true });
		expect(cmd).toBe('ollama run hf.co/bartowski/Qwen2.5-7B-Instruct-GGUF:Q6_K');
		expect(isAllowedCopyText(cmd)).toBe(true);
	});
	it('leaves an estimated quant off, so Ollama never asks for a file the repo lacks', () => {
		expect(ollamaCommand({ modelId: 'a/b', quant: 'Q6_K', quantVerified: false })).toBe('ollama run hf.co/a/b');
	});
});
