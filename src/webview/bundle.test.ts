import { describe, it, expect } from 'vitest';
import * as esbuild from 'esbuild';
import type { ExtensionToWebview, ScoredModel, WebviewToExtension } from '../models/types';

/**
 * The unit suite otherwise only tests the reducer — nothing ever built or ran the shipped
 * webview bundle, so a module-scope crash (the class of bug that stranded the panel on a fake
 * radar) would reach users with a fully green test run. This builds `main.ts` exactly the way
 * `esbuild.js` does and executes the result against a minimal DOM stub.
 */

interface StubNode {
	tagName: string;
	className: string;
	textContent: string;
	title: string;
	value: string;
	disabled: boolean;
	style: Record<string, string>;
	attrs: Record<string, string>;
	handlers: Record<string, (() => void)[]>;
	children: (StubNode | string)[];
	append(...kids: (StubNode | string)[]): void;
	replaceChildren(...kids: (StubNode | string)[]): void;
	addEventListener(type: string, handler: () => void): void;
	setAttribute(name: string, value: string): void;
}

function stubNode(tagName: string): StubNode {
	const node: StubNode = {
		tagName,
		className: '',
		textContent: '',
		title: '',
		value: '',
		disabled: false,
		style: {},
		attrs: {},
		handlers: {},
		children: [],
		append(...kids) { node.children.push(...kids); },
		replaceChildren(...kids) { node.children = [...kids]; },
		addEventListener(type, handler) { (node.handlers[type] ??= []).push(handler); },
		setAttribute(name, value) { node.attrs[name] = value; },
	};
	return node;
}

/** Drives a real listener the bundle registered — the interactions users actually perform. */
function fire(node: StubNode, type: string): void {
	for (const handler of node.handlers[type] ?? []) {
		handler();
	}
}

/** Flattens all rendered text so assertions can look for what the user would actually see. */
function textOf(node: StubNode | string): string {
	if (typeof node === 'string') { return node; }
	return [node.textContent, ...node.children.map(textOf)].join(' ');
}

function collect(node: StubNode | string, out: StubNode[] = []): StubNode[] {
	if (typeof node !== 'string') {
		out.push(node);
		node.children.forEach((c) => collect(c, out));
	}
	return out;
}

const rowsIn = (app: StubNode) => collect(app).filter((n) => n.className.startsWith('model-row'));
const rowNames = (app: StubNode) =>
	rowsIn(app).map((row) => collect(row).find((n) => n.className === 'model-name')?.textContent);

async function buildWebviewBundle(): Promise<esbuild.BuildResult> {
	return esbuild.build({
		entryPoints: ['src/webview/main.ts'],
		bundle: true,
		format: 'iife',
		platform: 'browser',
		write: false,
		logLevel: 'silent',
	});
}

const model: ScoredModel = {
	name: 'Meta-Llama-3.1-8B-Instruct-GGUF', modelId: 'bartowski/Meta-Llama-3.1-8B-Instruct-GGUF',
	paramsB: 8, estimatedSizeGB: 4.8, minRamGB: 10, downloads: 2_400_000, likes: 1100,
	hfUrl: 'https://huggingface.co/bartowski/Meta-Llama-3.1-8B-Instruct-GGUF', tier: 'gpu', score: 3600,
	provider: 'huggingface', company: 'Meta', family: 'Meta-Llama-3.1',
};

/** 60 models over 3 pages. Score order is the reverse of name order, so a re-sort is unmistakable. */
const many: ScoredModel[] = Array.from({ length: 60 }, (_, i) => {
	const label = `m${String(59 - i).padStart(2, '0')}`;
	return {
		...model,
		name: label,
		modelId: `owner/${label}`,
		hfUrl: `https://huggingface.co/owner/${label}`,
		downloads: 1000 + i,
		score: 3000 - i,
	};
});

describe('webview bundle', () => {
	it('builds with no errors and no warnings', async () => {
		const result = await buildWebviewBundle();
		expect(result.errors).toEqual([]);
		expect(result.warnings).toEqual([]);
	}, 30_000);

	it('initialises against a DOM without throwing, and opens on the idle screen', async () => {
		const { app } = await runBundle();
		expect(textOf(app)).toContain('Local Model Advisor');
		const scan = collect(app).find((n) => n.className === 'scan-btn');
		expect(scan?.textContent).toBe('Scan');
		expect(rowsIn(app)).toHaveLength(0);
	}, 30_000);

	it('announces readiness to the host so a scan that raced the load can be replayed', async () => {
		const { posted } = await runBundle();
		expect(posted).toEqual([{ type: 'ready' }]);
	}, 30_000);

	it('renders hardware and model rows when the host posts results', async () => {
		const { app, post } = await runBundle();
		post({ type: 'hardware', hardware: { cpuModel: 'AMD Ryzen 7', physicalCores: 8, ramGB: 32, gpuModel: 'RTX 3070', vramGB: 8 } });
		post({ type: 'models', models: [model], source: 'live' });

		const text = textOf(app);
		expect(text).toContain('AMD Ryzen 7');
		expect(text).toContain('Meta-Llama-3.1-8B-Instruct-GGUF');
		expect(text).toContain('GPU TURBO');
		expect(text).toContain('Rescan');
		// Row meta names the lineage, not just the size.
		expect(text).toContain('Meta');
		expect(text).toContain('Hugging Face');
	}, 30_000);

	it('shows the fallback banner text for the reason the host reports', async () => {
		const { app, post } = await runBundle();
		post({ type: 'models', models: [model], source: 'fallback', reason: 'rate-limit' });
		expect(textOf(app)).toMatch(/rate limit/i);
	}, 30_000);

	it('marks the active filter chip with aria-pressed and labels the copy button', async () => {
		const { app, post } = await runBundle();
		post({ type: 'models', models: [model], source: 'live' });

		const nodes = collect(app);
		// Button-only: the wrapper div's className is "chips", which also startsWith("chip").
		const chips = nodes.filter((n) => n.tagName === 'button' && n.className.startsWith('chip'));
		expect(chips.length).toBeGreaterThan(0);
		expect(chips.every((c) => c.attrs['aria-pressed'] === 'true' || c.attrs['aria-pressed'] === 'false')).toBe(true);
		expect(chips.filter((c) => c.attrs['aria-pressed'] === 'true')).toHaveLength(1);

		const copy = nodes.find((n) => n.className === 'copy-btn');
		expect(copy?.attrs['aria-label']).toContain(model.modelId);
	}, 30_000);

	it('pages a 60-model result set at 25 rows with a numbered pager', async () => {
		const { app, post } = await runBundle();
		post({ type: 'models', models: many, source: 'live' });

		expect(rowsIn(app)).toHaveLength(25);
		const pagerButtons = collect(app).filter((n) => n.className.startsWith('pager-btn'));
		// ‹ 1 2 3 ›
		expect(pagerButtons.map((b) => b.textContent)).toEqual(['‹', '1', '2', '3', '›']);
		expect(pagerButtons.filter((b) => b.attrs['aria-current'] === 'page')).toHaveLength(1);
		expect(textOf(app)).toContain('Showing 1–25 of 60');
	}, 30_000);

	it('changing the sort reorders the list client-side, with no host round trip', async () => {
		const { app, post, posted } = await runBundle();
		post({ type: 'models', models: many, source: 'live' });
		expect(rowNames(app)[0]).toBe('m59'); // recommended = highest score first

		posted.length = 0;
		const select = collect(app).find((n) => n.tagName === 'select');
		expect(select?.attrs['aria-label']).toBe('Sort models');
		select!.value = 'name';
		fire(select!, 'change');

		expect(rowNames(app)[0]).toBe('m00');
		expect(posted).toEqual([]);
	}, 30_000);

	it('offers all nine sort options', async () => {
		const { app, post } = await runBundle();
		post({ type: 'models', models: many, source: 'live' });
		const options = collect(app).filter((n) => n.tagName === 'option');
		expect(options.map((o) => o.value)).toEqual([
			'recommended', 'params-desc', 'params-asc', 'downloads',
			'size-asc', 'name', 'provider', 'company', 'family',
		]);
	}, 30_000);

	it('page 2 shows a different set of rows, numbered from 26', async () => {
		const { app, post, posted } = await runBundle();
		post({ type: 'models', models: many, source: 'live' });
		const firstPage = rowNames(app);

		posted.length = 0;
		const pageTwo = collect(app).find((n) => n.attrs['aria-label'] === 'Page 2');
		fire(pageTwo!, 'click');

		const secondPage = rowNames(app);
		expect(secondPage).toHaveLength(25);
		expect(secondPage).not.toEqual(firstPage);
		expect(firstPage.some((n) => secondPage.includes(n))).toBe(false);
		expect(collect(app).find((n) => n.className === 'rank')?.textContent).toBe('26');
		expect(posted).toEqual([]);
	}, 30_000);

	it('resets to page 1 when the sort changes, so a stale page cannot strand the user', async () => {
		const { app, post } = await runBundle();
		post({ type: 'models', models: many, source: 'live' });
		fire(collect(app).find((n) => n.attrs['aria-label'] === 'Page 3')!, 'click');
		expect(collect(app).find((n) => n.className === 'rank')?.textContent).toBe('51');

		const select = collect(app).find((n) => n.tagName === 'select');
		select!.value = 'downloads';
		fire(select!, 'change');
		expect(collect(app).find((n) => n.className === 'rank')?.textContent).toBe('01');
	}, 30_000);
});

/** Builds the real bundle and evaluates it with stubbed `document` / `window` / vscode API. */
async function runBundle(): Promise<{
	app: StubNode;
	post: (m: ExtensionToWebview) => void;
	posted: WebviewToExtension[];
}> {
	const result = await buildWebviewBundle();
	const code = result.outputFiles![0].text;

	const app = stubNode('div');
	const posted: WebviewToExtension[] = [];
	let messageHandler: ((event: { data: ExtensionToWebview }) => void) | undefined;

	const documentStub = {
		getElementById: (id: string) => (id === 'app' ? app : null),
		createElement: (tag: string) => stubNode(tag),
	};
	const windowStub = {
		addEventListener: (type: string, handler: (event: { data: ExtensionToWebview }) => void) => {
			if (type === 'message') { messageHandler = handler; }
		},
	};
	const acquireVsCodeApi = () => ({ postMessage: (m: WebviewToExtension) => { posted.push(m); } });

	// The IIFE references these as bare globals; function parameters shadow them.
	new Function('window', 'document', 'acquireVsCodeApi', code)(windowStub, documentStub, acquireVsCodeApi);

	if (!messageHandler) {
		throw new Error('bundle did not subscribe to host messages');
	}
	const handler = messageHandler;
	return { app, posted, post: (m: ExtensionToWebview) => handler({ data: m }) };
}
