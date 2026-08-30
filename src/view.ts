import { randomUUID } from 'node:crypto';
// Type-only on purpose. Every `vscode` object this module touches is handed to it by the host, so
// the file has no runtime dependency on the extension API and `view.test.ts` can exercise the
// lifecycle rules directly. Reaching for `vscode.something` as a *value* here is a compile error —
// which is exactly the boundary the lifecycle mitigation asks for.
import type * as vscode from 'vscode';
import type { ExtensionToWebview, WebviewToExtension } from './models/types';

/** The only thing the lifecycle core needs from a webview. */
export interface WebviewMessageSink {
	postMessage(message: ExtensionToWebview): void;
}

/** `models` and `error` end a scan. `scanning` and `hardware` only promise a result that may never come. */
function isTerminal(message: ExtensionToWebview): boolean {
	return message.type === 'models' || message.type === 'error';
}

/**
 * The five rules that keep the view honest over time, with no VS Code API in sight:
 *
 * - `post()` after dispose is a silent no-op (I1)
 * - becoming visible re-posts the cached last message (C1)
 * - a result from a superseded scan generation is dropped (I2)
 * - `ready` replays the cached message, so a post that raced a lazily-resolving view is not lost
 * - dispose invalidates the in-flight scan and forgets a non-terminal message (C1, disposal path)
 */
export class ViewLifecycle {
	private disposed = false;
	private lastMessage: ExtensionToWebview | undefined;
	private scanGeneration = 0;

	constructor(private readonly sink: WebviewMessageSink) {}

	post(message: ExtensionToWebview): void {
		if (this.disposed) {
			return;
		}
		this.lastMessage = message;
		this.sink.postMessage(message);
	}

	/** A fresh webview: it starts from `initialState`, so whatever it missed has to be re-sent. */
	onReady(): void {
		this.replay();
	}

	/** Shown again after being hidden. Cheap insurance even with `retainContextWhenHidden`. */
	onVisible(): void {
		this.replay();
	}

	onDispose(): void {
		this.disposed = true;
		// A scan still in flight has nobody left to answer. Bumping the generation makes the
		// existing `isCurrentScan` guard drop its result exactly like a superseded scan's, so a
		// view re-resolved in the meantime cannot be hit by the old scan's late `post()`.
		this.scanGeneration++;
		// C1 again, by the disposal path this time: replaying `scanning`/`hardware` into a
		// re-resolved view renders the loading screen, whose only control is disabled while
		// `state.scanning` is true. The user would be stranded on a permanently sweeping radar
		// with a dead button. Forget the lie; come back to the idle screen instead.
		if (this.lastMessage && !isTerminal(this.lastMessage)) {
			this.lastMessage = undefined;
		}
	}

	/** VS Code re-resolves a view that was moved between containers — the core must revive with it. */
	onAttach(): void {
		this.disposed = false;
	}

	/** Starts a new scan generation; callers must check `isCurrentScan` before posting results. */
	beginScan(): number {
		return ++this.scanGeneration;
	}

	isCurrentScan(generation: number): boolean {
		return generation === this.scanGeneration;
	}

	private replay(): void {
		if (this.disposed || !this.lastMessage) {
			return;
		}
		this.sink.postMessage(this.lastMessage);
	}
}

/** Sidebar view. All lifecycle logic lives in `ViewLifecycle`; this class is only the VS Code wiring. */
export class AdvisorViewProvider implements vscode.WebviewViewProvider {
	public static readonly viewType = 'localModelAdvisor.advisorView';

	private view: vscode.WebviewView | undefined;
	private readonly lifecycle = new ViewLifecycle({
		postMessage: (message) => { void this.view?.webview.postMessage(message); },
	});

	constructor(
		private readonly extensionUri: vscode.Uri,
		private readonly onMessage: (message: WebviewToExtension) => void
	) {}

	resolveWebviewView(webviewView: vscode.WebviewView): void {
		this.view = webviewView;
		this.lifecycle.onAttach();

		webviewView.webview.options = {
			enableScripts: true,
			localResourceRoots: [joinUri(this.extensionUri, 'dist')],
		};
		webviewView.webview.html = this.getHtml(webviewView.webview);

		webviewView.webview.onDidReceiveMessage((message: WebviewToExtension) => {
			// `ready` is lifecycle, not a user action — it never reaches the command layer.
			if (message.type === 'ready') {
				this.lifecycle.onReady();
				return;
			}
			this.onMessage(message);
		});
		webviewView.onDidChangeVisibility(() => {
			if (webviewView.visible) {
				this.lifecycle.onVisible();
			}
		});
		webviewView.onDidDispose(() => {
			this.lifecycle.onDispose();
			this.view = undefined;
		});
	}

	post(message: ExtensionToWebview): void {
		this.lifecycle.post(message);
	}

	beginScan(): number {
		return this.lifecycle.beginScan();
	}

	isCurrentScan(generation: number): boolean {
		return this.lifecycle.isCurrentScan(generation);
	}

	private getHtml(webview: vscode.Webview): string {
		const scriptUri = webview.asWebviewUri(joinUri(this.extensionUri, 'dist', 'webview.js'));
		const styleUri = webview.asWebviewUri(joinUri(this.extensionUri, 'dist', 'styles.css'));
		const nonce = getNonce();
		return `<!DOCTYPE html>
<html lang="en">
<head>
	<meta charset="UTF-8">
	<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}'; img-src ${webview.cspSource} data:;">
	<meta name="viewport" content="width=device-width, initial-scale=1.0">
	<link rel="stylesheet" href="${styleUri}">
	<title>Local Model Advisor</title>
</head>
<body>
	<div id="app"></div>
	<script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
	}
}

/** `vscode.Uri.joinPath` without the namespace import — Uri paths are always `/`-separated. */
function joinUri(base: vscode.Uri, ...segments: string[]): vscode.Uri {
	return base.with({ path: [base.path.replace(/\/+$/, ''), ...segments].join('/') });
}

/** 32 hex chars from a CSPRNG. Dashes are stripped so the value is plain `base64-value` per the CSP grammar. */
function getNonce(): string {
	return randomUUID().replace(/-/g, '');
}
