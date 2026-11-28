import { PAGE_SIZE } from '../models/constants';
import { ollamaCommand } from '../models/command';
import { SORT_KEYS, SORT_LABELS, sortModels, type SortKey } from '../models/sort';
import type {
	ExtensionToWebview, FitTier, ModelProvider, ScoredModel, WebviewToExtension,
} from '../models/types';
import { ELLIPSIS, pageCount, pageItems, pageNumbers } from './paginate';
import { applyUiAction, reduce, initialState, sourceBannerText, type UiAction, type WebviewState } from './state';

declare function acquireVsCodeApi(): { postMessage(msg: WebviewToExtension): void };
const vscode = acquireVsCodeApi();

const app = document.getElementById('app') as HTMLElement;

let state: WebviewState = initialState;

const TIER_LABEL: Record<FitTier, string> = { gpu: 'GPU TURBO', hybrid: 'HYBRID', cpu: 'CPU OK', none: '—' };
const PROVIDER_LABEL: Record<ModelProvider, string> = { huggingface: 'Hugging Face', gpt4all: 'GPT4All' };
/** 25 rows × 45ms would be a 1.1s entrance — the stagger stops paying for itself well before that. */
const MAX_STAGGERED_ROWS = 12;

window.addEventListener('message', (event: MessageEvent<ExtensionToWebview>) => {
	state = reduce(state, event.data);
	render();
});

/** Local interaction: no host round trip, so sorting and paging are instant. */
function dispatch(action: UiAction): void {
	state = applyUiAction(state, action);
	withFocusPreserved(render);
}

/**
 * Every render function below throws away and rebuilds the whole tree from scratch
 * (`app.replaceChildren(...)`), which silently drops keyboard focus to `document.body`. That's
 * most visible on the sort `<select>`: VS Code's Chromium webview fires `change` on a *closed*
 * select on every arrow-key press, not just on confirm, so losing focus after the very first
 * keystroke strands a keyboard user on it — they can never arrow past the first alternate option.
 * The pager has the same problem: clicking "Page 2" destroys the clicked button along with
 * everything else, so a subsequent Tab restarts from the top of the document.
 *
 * Restore focus by identity rather than DOM position, since a re-render is free to change position
 * (a pager button's neighbours differ page to page). `aria-label` is already required to be unique
 * per interactive control by this project's accessibility rules (see the lifecycle checklist in
 * .claude/skills/neon-webview-ui/SKILL.md) — the sort select and every pager button already carry
 * one, so it doubles as a free, stable focus key instead of inventing a new attribute. This lives
 * here, wrapping every `dispatch()`-triggered render in one place, so a future control that follows
 * the same `aria-label` convention gets working focus restoration for free.
 */
function withFocusPreserved(doRender: () => void): void {
	const active = document.activeElement;
	const label = active && app.contains(active) ? active.getAttribute('aria-label') : null;
	doRender();
	if (!label) { return; }
	for (const node of Array.from(app.querySelectorAll('[aria-label]'))) {
		if (node.getAttribute('aria-label') === label) {
			(node as HTMLElement).focus();
			return;
		}
	}
	// No match post-render (e.g. the control the user was on no longer exists, such as a pager
	// button beyond the new page count) — leaving focus wherever the browser defaulted it is an
	// acceptable degradation for that edge case.
}

function render(): void {
	switch (state.status) {
		case 'idle':
			renderIdle();
			break;
		case 'loading':
			renderLoading();
			break;
		case 'results':
			renderResults();
			break;
		case 'error':
			renderError();
			break;
	}
}

function el<K extends keyof HTMLElementTagNameMap>(
	tag: K, className?: string, text?: string
): HTMLElementTagNameMap[K] {
	const node = document.createElement(tag);
	if (className) { node.className = className; }
	if (text !== undefined) { node.textContent = text; }
	return node;
}

function header(): HTMLElement {
	const wrap = el('div', 'hud-header');
	wrap.append(el('div', 'hud-title', 'Local Model Advisor'), el('div', 'hud-sub', '// SYSTEM SCAN'));
	return wrap;
}

function hardwareGrid(): HTMLElement {
	const hw = state.hardware;
	if (!hw) { return el('div'); }
	const grid = el('div', 'hw-grid');
	const card = (label: string, value: string, unit?: string) => {
		const c = el('div', 'hw-card');
		c.append(el('div', 'hw-label', label));
		const v = el('div', 'hw-value', value);
		if (unit) {
			v.append(' ');
			v.append(el('span', 'unit', unit));
		}
		c.append(v);
		return c;
	};
	grid.append(
		card('CPU', hw.cpuModel, `· ${hw.physicalCores} cores`),
		card('RAM', String(hw.ramGB), 'GB'),
		card('GPU', hw.gpuModel ?? 'None detected', hw.vramGB > 0 ? `· ${hw.vramGB} GB VRAM` : undefined),
	);
	return grid;
}

/** The first thing a user sees when they open the sidebar. Nothing runs until they ask for it. */
function renderIdle(): void {
	app.replaceChildren(header());
	app.append(el('div', 'idle-blurb',
		'Scan this machine to see which local GGUF models its CPU, RAM and GPU can actually run.'));
	app.append(scanButton('Scan'));
}

function renderLoading(): void {
	app.replaceChildren(header());
	if (state.hardware) { app.append(hardwareGrid()); }
	const wrap = el('div', 'radar-wrap');
	wrap.append(el('div', 'radar'), el('div', 'radar-label', state.hardware ? 'Querying model index' : 'Scanning hardware'));
	app.append(wrap);
	app.append(scanButton('Rescan'));
}

function renderError(): void {
	app.replaceChildren(header());
	if (state.hardware) { app.append(hardwareGrid()); }
	app.append(el('div', 'error-box', `SIGNAL LOST — ${state.errorMessage}`));
	app.append(scanButton('Rescan'));
}

function renderResults(): void {
	app.replaceChildren(header());
	if (state.hardware) { app.append(hardwareGrid()); }

	const bannerText = sourceBannerText(state.source, state.reason, state.cachedAt);
	if (bannerText) {
		app.append(el('div', 'banner', bannerText));
	}

	app.append(filterChips());
	app.append(sortSelect());

	// Sorting is client-side: the host already sent every fitting model, so reordering is a
	// re-render, not a re-scan.
	const visible = sortModels(
		state.models.filter((m: ScoredModel) => state.filter === 'all' || m.tier === state.filter),
		state.sort,
	);
	const totalPages = pageCount(visible.length, PAGE_SIZE);
	const page = Math.min(state.page, Math.max(1, totalPages));
	const rows = pageItems(visible, page, PAGE_SIZE);
	const firstRank = (page - 1) * PAGE_SIZE;

	const list = el('div', 'model-list');
	rows.forEach((m, i) => { list.append(modelRow(m, firstRank + i, i)); });
	if (rows.length === 0) {
		list.append(el('div', 'banner', 'No models in this tier for your hardware'));
	}
	app.append(list);

	if (visible.length > 0) {
		app.append(el('div', 'list-meta',
			`Showing ${firstRank + 1}–${firstRank + rows.length} of ${visible.length}`));
	}
	app.append(pager(page, totalPages));

	app.append(el('div', 'footnote',
		'Each row picks the best quantization that fits: up to Q8_0 on GPU, Q4_K_M otherwise. Sizes are real file ' +
		'sizes where Hugging Face lists them; ~ marks an estimate, and Q4_K_M? means the repo\'s files were not ' +
		'checked, so Ollama loads its default quant (usually Q4_K_M). Memory includes the KV cache for up to a ' +
		`${state.contextTokens.toLocaleString()}-token context (setting: localModelAdvisor.contextLength), capped at ` +
		'each model\'s trained length as Ollama does. ' +
		'Ranked by fit first, then by model capability, with popularity as a tiebreak. ' +
		'GPU TURBO = fully fits in VRAM. HYBRID n% = that share runs on the GPU. CPU OK = runs from system RAM.'));
	app.append(scanButton('Rescan'));
}

function filterChips(): HTMLElement {
	const chips = el('div', 'chips');
	chips.setAttribute('role', 'group');
	chips.setAttribute('aria-label', 'Filter models by hardware fit');
	const options: (FitTier | 'all')[] = ['all', 'gpu', 'hybrid', 'cpu'];
	for (const opt of options) {
		const active = state.filter === opt;
		const chip = el('button', `chip${active ? ' active' : ''}`, opt === 'all' ? 'All' : TIER_LABEL[opt]);
		// The active chip is styled, not just selected — screen readers need it stated explicitly.
		chip.setAttribute('aria-pressed', String(active));
		// Also the focus-restore key in `withFocusPreserved`, which matches controls by aria-label.
		chip.setAttribute('aria-label', opt === 'all' ? 'Show all models' : `Show ${TIER_LABEL[opt]} models`);
		chip.addEventListener('click', () => dispatch({ type: 'setFilter', filter: opt }));
		chips.append(chip);
	}
	return chips;
}

function sortSelect(): HTMLElement {
	const select = el('select', 'sort-select');
	select.setAttribute('aria-label', 'Sort models');
	for (const key of SORT_KEYS) {
		const option = el('option', undefined, SORT_LABELS[key]);
		option.value = key;
		select.append(option);
	}
	select.value = state.sort;
	select.addEventListener('change', () => dispatch({ type: 'setSort', sort: select.value as SortKey }));
	return select;
}

function modelRow(m: ScoredModel, rank: number, indexOnPage: number): HTMLElement {
	const row = el('div', `model-row tier-${m.tier}`);
	row.style.animationDelay = `${Math.min(indexOnPage, MAX_STAGGERED_ROWS) * 45}ms`;

	row.append(el('div', 'rank', String(rank + 1).padStart(2, '0')));

	const main = el('div', 'model-main');
	const name = el('button', 'model-name', m.name);
	name.title = `Open ${m.modelId} on Hugging Face`;
	name.addEventListener('click', () => vscode.postMessage({ type: 'openExternal', url: m.hfUrl }));
	main.append(name);
	if (m.installed) {
		main.append(el('span', 'installed-tag', 'installed'));
	}
	const approx = m.quantVerified ? '' : '~';
	// Unverified: the untagged command loads the repo's default file, usually but not always Q4_K_M.
	const quantLabel = m.quantVerified ? m.quant : `${m.quant}?`;
	const sizeMeta = el('div', 'model-meta',
		`${m.paramsB}B params · ${quantLabel} · ${approx}${m.estimatedSizeGB} GB · needs ${m.minRamGB} GB RAM`);
	if (!m.quantVerified) {
		sizeMeta.title = `Estimated as ${m.quant}: file sizes for this repo were not checked, and Ollama loads its default quant.`;
	}
	main.append(sizeMeta);
	main.append(el('div', 'model-meta',
		`${m.family} · ${m.company} · ${PROVIDER_LABEL[m.provider]} · ${m.downloads.toLocaleString()} downloads`));
	row.append(main);

	const actions = el('div', 'row-actions');
	// HYBRID covers anything from 25% to 99% on the GPU, a wide range in speed, so say how much.
	const badgeText = m.tier === 'hybrid' ? `${TIER_LABEL.hybrid} ${m.gpuPercent}%` : TIER_LABEL[m.tier];
	const badge = el('span', `badge tier-${m.tier}`, badgeText);
	if (m.tier === 'hybrid') { badge.title = `${m.gpuPercent}% of the model runs on the GPU`; }
	actions.append(badge);
	const copy = el('button', 'copy-btn', '⧉ ollama run');
	const command = ollamaCommand(m);
	copy.title = `Copy: ${command}`;
	// Visible label is "⧉ ollama run" for every row — without this each button is
	// indistinguishable to a screen reader.
	copy.setAttribute('aria-label', `Copy ollama run command for ${m.modelId}`);
	copy.addEventListener('click', () => vscode.postMessage({ type: 'copy', text: command }));
	actions.append(copy);
	const run = el('button', 'copy-btn run-btn', m.installed ? '▶ run' : '▶ pull & run');
	run.title = `Run in terminal: ${command}`;
	run.setAttribute('aria-label', `Run ${m.modelId} in an Ollama terminal`);
	run.addEventListener('click', () => vscode.postMessage({ type: 'runInTerminal', text: command }));
	actions.append(run);
	row.append(actions);

	return row;
}

function pager(current: number, total: number): HTMLElement {
	const nav = el('nav', 'pager');
	nav.setAttribute('aria-label', 'Result pages');
	if (total <= 1) {
		return nav;
	}

	nav.append(stepButton('‹', 'Previous page', current - 1, current <= 1));
	for (const entry of pageNumbers(current, total)) {
		if (entry === ELLIPSIS) {
			nav.append(el('span', 'pager-gap', ELLIPSIS));
			continue;
		}
		const btn = el('button', `pager-btn${entry === current ? ' active' : ''}`, String(entry));
		btn.setAttribute('aria-label', `Page ${entry}`);
		if (entry === current) {
			btn.setAttribute('aria-current', 'page');
		}
		btn.addEventListener('click', () => dispatch({ type: 'setPage', page: entry }));
		nav.append(btn);
	}
	nav.append(stepButton('›', 'Next page', current + 1, current >= total));
	return nav;
}

function stepButton(glyph: string, label: string, target: number, disabled: boolean): HTMLElement {
	const btn = el('button', 'pager-btn pager-step', glyph);
	btn.setAttribute('aria-label', label);
	btn.disabled = disabled;
	btn.addEventListener('click', () => dispatch({ type: 'setPage', page: target }));
	return btn;
}

function scanButton(label: string): HTMLElement {
	const btn = el('button', 'scan-btn', state.scanning ? 'Scanning…' : label);
	btn.disabled = state.scanning;
	btn.addEventListener('click', () => vscode.postMessage({ type: 'scan' }));
	return btn;
}

render();
// A view resolves lazily, so the host may have finished a scan before this script ran. Announcing
// readiness lets it replay whatever we missed.
vscode.postMessage({ type: 'ready' });
