import { DEFAULT_CONTEXT_TOKENS, PAGE_SIZE } from '../models/constants';
import type { SortKey } from '../models/sort';
import type { CatalogSource, ExtensionToWebview, FetchFailureReason, FitTier, HardwareInfo, ScoredModel } from '../models/types';
import { pageCount } from './paginate';

/** `idle` is the state the sidebar opens in — nothing runs until SCAN is clicked. */
export type ViewStatus = 'idle' | 'loading' | 'results' | 'error';

export interface WebviewState {
	status: ViewStatus;
	hardware: HardwareInfo | null;
	models: ScoredModel[];
	source: CatalogSource;
	reason?: FetchFailureReason;
	errorMessage: string;
	scanning: boolean;
	filter: FitTier | 'all';
	sort: SortKey;
	page: number;
	/** Context length the host sized the KV cache for; shown in the footnote. */
	contextTokens: number;
	/** When `source` is `cached`: epoch ms the shown pool was fetched. */
	cachedAt?: number;
}

export const initialState: WebviewState = {
	status: 'idle',
	hardware: null,
	models: [],
	source: 'live',
	reason: undefined,
	errorMessage: '',
	scanning: false,
	filter: 'all',
	sort: 'recommended',
	page: 1,
	contextTokens: DEFAULT_CONTEXT_TOKENS,
};

/** Local UI interactions. Kept out of `ExtensionToWebview` — the host has no business in them. */
export type UiAction =
	| { type: 'setFilter'; filter: FitTier | 'all' }
	| { type: 'setSort'; sort: SortKey }
	| { type: 'setPage'; page: number };

export function reduce(state: WebviewState, message: ExtensionToWebview): WebviewState {
	switch (message.type) {
		case 'scanning':
			// A scan *starting* is the one honest "new results incoming" signal, so the page reset
			// belongs here. `models` cannot do it — see below.
			return { ...state, status: 'loading', scanning: true, page: 1 };
		case 'hardware':
			return { ...state, status: 'loading', hardware: message.hardware, scanning: true };
		case 'models':
			// Clamp, never reset. The host replays the cached `models` message every time the view
			// becomes visible (the C1 fix), and a replay is indistinguishable from a fresh delivery
			// here — resetting would silently kick a user on page 5 back to page 1 on every
			// sidebar hide/show. Clamping keeps the page valid if the list is ever shorter.
			return {
				...state, status: 'results', models: message.models, source: message.source,
				reason: message.reason, scanning: false,
				contextTokens: message.contextTokens ?? DEFAULT_CONTEXT_TOKENS,
				cachedAt: message.cachedAt,
				page: Math.min(state.page, Math.max(1, pageCount(message.models.length, PAGE_SIZE))),
			};
		case 'error':
			return { ...state, status: 'error', errorMessage: message.message, scanning: false };
	}
}

export function applyUiAction(state: WebviewState, action: UiAction): WebviewState {
	switch (action.type) {
		// Filter and sort both change what the list contains or where a row sits, so holding the
		// old page number would land the user on a blank or unrelated page.
		case 'setFilter':
			return { ...state, filter: action.filter, page: 1 };
		case 'setSort':
			return { ...state, sort: action.sort, page: 1 };
		case 'setPage':
			return { ...state, page: Math.max(1, action.page) };
	}
}

/** Banner for results that are not a fresh live fetch, or null for live results. */
export function sourceBannerText(source: CatalogSource, reason?: FetchFailureReason, cachedAt?: number): string | null {
	if (source === 'live') {
		return null;
	}
	if (source === 'cached') {
		const when = cachedAt ? new Date(cachedAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : 'an earlier scan';
		return `Model index unreachable — showing the list from ${when}.`;
	}
	return fallbackBannerText(reason);
}

export function fallbackBannerText(reason?: FetchFailureReason): string {
	switch (reason) {
		case 'auth':
			return 'Hugging Face token rejected — check "Set Hugging Face Token". Showing bundled catalog.';
		case 'rate-limit':
			return 'Hugging Face rate limit hit — showing bundled catalog.';
		case 'server':
			return 'Hugging Face is having issues right now — showing bundled catalog.';
		case 'empty':
			return 'Model index returned no usable entries — showing bundled catalog.';
		case 'network':
		case 'unknown':
		default:
			return 'Offline mode — Hugging Face unreachable. Showing bundled catalog.';
	}
}
