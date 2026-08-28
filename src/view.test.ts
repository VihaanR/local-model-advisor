import { describe, it, expect } from 'vitest';
import { ViewLifecycle } from './view';
import type { ExtensionToWebview, HardwareInfo } from './models/types';

/**
 * These four rules are the shipped fixes for C1 / I1 / I2 plus the `ready` handshake a lazily
 * resolved view needs. The old `AdvisorPanel` called `vscode.window.createWebviewPanel` directly,
 * so none of them could be tested and C1 shipped anyway. `ViewLifecycle` takes a plain
 * `{ postMessage }` sink instead, which makes all four direct assertions.
 */

const hardware: HardwareInfo = { cpuModel: 'x', physicalCores: 8, ramGB: 32, gpuModel: null, vramGB: 0 };
const SCANNING: ExtensionToWebview = { type: 'scanning' };
const HARDWARE: ExtensionToWebview = { type: 'hardware', hardware };

function harness() {
	const posted: ExtensionToWebview[] = [];
	const lifecycle = new ViewLifecycle({ postMessage: (m) => { posted.push(m); } });
	return { posted, lifecycle };
}

describe('ViewLifecycle — dispose safety (I1)', () => {
	it('post() after dispose is a silent no-op', () => {
		const { posted, lifecycle } = harness();
		lifecycle.onDispose();
		expect(() => lifecycle.post(SCANNING)).not.toThrow();
		expect(posted).toEqual([]);
	});

	it('does not replay into a disposed view when it is told it became visible', () => {
		const { posted, lifecycle } = harness();
		lifecycle.post(HARDWARE);
		lifecycle.onDispose();
		posted.length = 0;
		lifecycle.onVisible();
		lifecycle.onReady();
		expect(posted).toEqual([]);
	});

	it('comes back to life when VS Code re-resolves the view with a fresh webview', () => {
		const { posted, lifecycle } = harness();
		lifecycle.post(HARDWARE);
		lifecycle.onDispose();
		posted.length = 0;

		// Moving the view between containers disposes and re-resolves it; latching `disposed`
		// forever would leave the reopened sidebar permanently mute.
		lifecycle.onAttach();
		lifecycle.onReady();
		expect(posted).toEqual([HARDWARE]);
	});
});

describe('ViewLifecycle — replay on visible (C1)', () => {
	it('re-posts the cached last message when the view becomes visible', () => {
		const { posted, lifecycle } = harness();
		lifecycle.post(SCANNING);
		lifecycle.post(HARDWARE);
		posted.length = 0;

		lifecycle.onVisible();
		expect(posted).toEqual([HARDWARE]);
	});

	it('posts nothing on becoming visible when there is no cached message', () => {
		const { posted, lifecycle } = harness();
		lifecycle.onVisible();
		expect(posted).toEqual([]);
	});

	it('replays the same message again on every subsequent show', () => {
		const { posted, lifecycle } = harness();
		lifecycle.post(HARDWARE);
		posted.length = 0;
		lifecycle.onVisible();
		lifecycle.onVisible();
		expect(posted).toEqual([HARDWARE, HARDWARE]);
	});
});

describe('ViewLifecycle — scan generations (I2)', () => {
	it('drops a result from a superseded scan generation', () => {
		const { lifecycle } = harness();
		const first = lifecycle.beginScan();
		const second = lifecycle.beginScan();
		expect(lifecycle.isCurrentScan(first)).toBe(false);
		expect(lifecycle.isCurrentScan(second)).toBe(true);
	});

	it('hands out a fresh generation per scan and never reuses one', () => {
		const { lifecycle } = harness();
		expect(lifecycle.beginScan()).toBe(1);
		expect(lifecycle.beginScan()).toBe(2);
		expect(lifecycle.beginScan()).toBe(3);
	});
});

describe('ViewLifecycle — ready handshake', () => {
	it('replays the cached message when the webview announces it is ready', () => {
		const { posted, lifecycle } = harness();
		lifecycle.post(HARDWARE);
		posted.length = 0;
		lifecycle.onReady();
		expect(posted).toEqual([HARDWARE]);
	});

	it('does not lose a post() made before the webview was ready', () => {
		// A view resolves lazily, so `focus` → scan can post into a webview whose script has not
		// run yet. The first post is dropped on the floor by VS Code; `ready` is what recovers it.
		const { posted, lifecycle } = harness();
		lifecycle.post(SCANNING);
		lifecycle.post(HARDWARE);
		lifecycle.onReady();
		expect(posted[posted.length - 1]).toEqual(HARDWARE);
	});

	it('posts nothing on ready when no scan has run yet — the idle screen stays put', () => {
		const { posted, lifecycle } = harness();
		lifecycle.onReady();
		expect(posted).toEqual([]);
	});
});
