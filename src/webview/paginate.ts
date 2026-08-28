/** Pure pagination maths for the results list. No DOM, no state — see `paginate.test.ts`. */

export const ELLIPSIS = '…';

/** How many pages `total` items fill. Zero items means zero pages, not one empty one. */
export function pageCount(total: number, size: number): number {
	return Math.ceil(Math.max(0, total) / size);
}

export function pageItems<T>(items: T[], page: number, size: number): T[] {
	const start = (Math.max(1, page) - 1) * size;
	return items.slice(start, start + size);
}

/**
 * Google-style windowed pager: always the first and last page, a window of `window` pages around
 * the current one, and `…` for any gap wider than a single page (a gap of exactly one renders that
 * page instead — an ellipsis hiding one number is just a worse button).
 */
export function pageNumbers(current: number, total: number, window = 5): (number | typeof ELLIPSIS)[] {
	if (total <= 0) {
		return [];
	}
	const page = Math.min(Math.max(1, current), total);
	const half = Math.floor(window / 2);
	let start = Math.max(1, page - half);
	const end = Math.min(total, start + window - 1);
	start = Math.max(1, end - window + 1);

	const out: (number | typeof ELLIPSIS)[] = [];
	if (start > 1) {
		out.push(1);
		if (start > 2) { out.push(ELLIPSIS); }
	}
	for (let p = start; p <= end; p++) {
		out.push(p);
	}
	if (end < total) {
		if (end < total - 1) { out.push(ELLIPSIS); }
		out.push(total);
	}
	return out;
}
