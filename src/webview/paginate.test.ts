import { describe, it, expect } from 'vitest';
import { ELLIPSIS, pageCount, pageItems, pageNumbers } from './paginate';

const items = Array.from({ length: 57 }, (_, i) => i + 1);

describe('pageItems', () => {
	it('returns the first page', () => {
		expect(pageItems(items, 1, 25)).toEqual(items.slice(0, 25));
	});
	it('returns a middle page', () => {
		expect(pageItems(items, 2, 25)).toEqual(items.slice(25, 50));
	});
	it('returns the short final page', () => {
		expect(pageItems(items, 3, 25)).toHaveLength(7);
	});
	it('clamps a page number below 1 to the first page', () => {
		expect(pageItems(items, 0, 25)).toEqual(items.slice(0, 25));
	});
	it('returns nothing past the end rather than throwing', () => {
		expect(pageItems(items, 99, 25)).toEqual([]);
	});
	it('handles an empty list', () => {
		expect(pageItems([], 1, 25)).toEqual([]);
	});
});

describe('pageCount', () => {
	it('rounds a partial final page up', () => {
		expect(pageCount(57, 25)).toBe(3);
	});
	it('is exact when the list divides evenly', () => {
		expect(pageCount(50, 25)).toBe(2);
	});
	it('is 0 for an empty list — there is nothing to page through', () => {
		expect(pageCount(0, 25)).toBe(0);
	});
});

describe('pageNumbers', () => {
	it('lists every page with no ellipsis when they all fit in the window', () => {
		expect(pageNumbers(1, 3)).toEqual([1, 2, 3]);
		expect(pageNumbers(3, 5)).toEqual([1, 2, 3, 4, 5]);
	});

	it('puts one trailing ellipsis when the current page is at the start', () => {
		expect(pageNumbers(1, 10)).toEqual([1, 2, 3, 4, 5, ELLIPSIS, 10]);
	});

	it('puts an ellipsis on both sides when the current page is in the middle', () => {
		expect(pageNumbers(5, 10)).toEqual([1, ELLIPSIS, 3, 4, 5, 6, 7, ELLIPSIS, 10]);
	});

	it('puts one leading ellipsis when the current page is at the end', () => {
		expect(pageNumbers(10, 10)).toEqual([1, ELLIPSIS, 6, 7, 8, 9, 10]);
	});

	it('returns nothing when there are no pages', () => {
		expect(pageNumbers(1, 0)).toEqual([]);
	});

	it('never renders an ellipsis standing in for a single page — it shows the page', () => {
		expect(pageNumbers(1, 6)).toEqual([1, 2, 3, 4, 5, 6]);
	});

	it('has no duplicates and stays ascending for every current page of a long list', () => {
		for (let current = 1; current <= 12; current++) {
			const numeric = pageNumbers(current, 12).filter((n): n is number => n !== ELLIPSIS);
			expect(new Set(numeric).size).toBe(numeric.length);
			expect([...numeric].sort((a, b) => a - b)).toEqual(numeric);
			expect(numeric).toContain(current);
			expect(numeric[0]).toBe(1);
			expect(numeric[numeric.length - 1]).toBe(12);
		}
	});

	it('clamps an out-of-range current page instead of producing a broken window', () => {
		expect(pageNumbers(99, 4)).toEqual([1, 2, 3, 4]);
	});
});
