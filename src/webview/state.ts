import type { SortKey } from '../models/sort';
import type { CatalogSource, ExtensionToWebview, FetchFailureReason, FitTier, HardwareInfo, ScoredModel } from '../models/types';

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
};

/** Local UI interactions. Kept out of `ExtensionToWebview` — the host has no business in them. */
export type UiAction =
	| { type: 'setFilter'; filter: FitTier | 'all' }
	| { type: 'setSort'; sort: SortKey }
	| { type: 'setPage'; page: number };

export function reduce(state: WebviewState, message: ExtensionToWebview): WebviewState {
	switch (message.type) {
		case 'scanning':
			return { ...state, status: 'loading', scanning: true };
		case 'hardware':
			return { ...state, status: 'loading', hardware: message.hardware, scanning: true };
		case 'models':
			// A fresh result set invalidates the current page — page 7 of the old list may not exist.
			return {
				...state, status: 'results', models: message.models, source: message.source,
				reason: message.reason, scanning: false, page: 1,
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
