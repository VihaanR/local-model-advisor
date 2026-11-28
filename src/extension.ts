import * as vscode from 'vscode';
import { scanHardware } from './hardware';
import { getRecommendations, type CachedPool, type PoolCache } from './models/fetch';
import { fetchInstalledModels, isInstalled } from './ollama';
import { getHfToken, promptAndStoreHfToken } from './secrets';
import { isAllowedCopyText, isAllowedExternalUrl } from './validate';
import { AdvisorViewProvider } from './view';
import { AUTO_CONTEXT, CONTEXT_CHOICES } from './models/constants';
import type { WebviewToExtension } from './models/types';

export function activate(context: vscode.ExtensionContext) {
	const provider = new AdvisorViewProvider(
		context.extensionUri,
		(m) => handleWebviewMessage(context, provider, m)
	);

	const viewRegistration = vscode.window.registerWebviewViewProvider(
		AdvisorViewProvider.viewType,
		provider,
		// Keeps the DOM alive while the sidebar is collapsed; the `ready` handshake and the
		// replay-on-visible in `ViewLifecycle` cover the cases where VS Code reloads it anyway.
		{ webviewOptions: { retainContextWhenHidden: true } }
	);

	const scanCommand = vscode.commands.registerCommand('local-model-advisor.scanHardware', async () => {
		// `.focus` is auto-registered for contributed views and resolves the view if it is not open yet.
		await vscode.commands.executeCommand(`${AdvisorViewProvider.viewType}.focus`);
		await runScan(context, provider);
	});

	const tokenCommand = vscode.commands.registerCommand('local-model-advisor.setHuggingFaceToken', () =>
		promptAndStoreHfToken(context)
	);

	context.subscriptions.push(viewRegistration, scanCommand, tokenCommand);
}

function handleWebviewMessage(
	context: vscode.ExtensionContext,
	provider: AdvisorViewProvider,
	message: WebviewToExtension
): void {
	switch (message.type) {
		case 'scan':
			void runScan(context, provider);
			break;
		case 'openExternal':
			if (!isAllowedExternalUrl(message.url)) {
				void vscode.window.showWarningMessage('Local Model Advisor: refused to open an unexpected link.');
				return;
			}
			void vscode.env.openExternal(vscode.Uri.parse(message.url));
			break;
		case 'copy':
			if (!isAllowedCopyText(message.text)) {
				void vscode.window.showWarningMessage('Local Model Advisor: refused to copy an unexpected command.');
				return;
			}
			void vscode.env.clipboard.writeText(message.text).then(() =>
				vscode.window.showInformationMessage('Command copied — paste it in your terminal.')
			);
			break;
		case 'runInTerminal':
			// Same allow-list as copy: the text came back from the webview, so it is untrusted.
			if (!isAllowedCopyText(message.text)) {
				void vscode.window.showWarningMessage('Local Model Advisor: refused to run an unexpected command.');
				return;
			}
			runInTerminal(message.text);
			break;
		case 'ready':
			// Handled inside the view provider — it is a lifecycle signal, not a user action.
			break;
	}
}

async function runScan(context: vscode.ExtensionContext, provider: AdvisorViewProvider): Promise<void> {
	const generation = provider.beginScan();
	provider.post({ type: 'scanning' });
	try {
		const hardware = await scanHardware();
		if (!provider.isCurrentScan(generation)) { return; }
		provider.post({ type: 'hardware', hardware });
		const token = await getHfToken(context);
		const [{ models, source, reason, cachedAt, contextTokens }, installed] = await Promise.all([
			getRecommendations(hardware, { token, contextTokens: readContextLength(), cache: poolCache(context) }),
			fetchInstalledModels(),
		]);
		if (!provider.isCurrentScan(generation)) { return; }
		const marked = installed.size > 0 ? models.map((m) => ({ ...m, installed: isInstalled(m, installed) })) : models;
		provider.post({ type: 'models', models: marked, source, reason, contextTokens, cachedAt });
	} catch (err) {
		if (!provider.isCurrentScan(generation)) { return; }
		provider.post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
	}
}

const POOL_CACHE_KEY = 'livePool.v1';

/** The last live model pool, kept in `globalState` (local to this machine, never synced). */
function poolCache(context: vscode.ExtensionContext): PoolCache {
	return {
		read: () => context.globalState.get<CachedPool>(POOL_CACHE_KEY),
		write: (pool, savedAt = Date.now()) => context.globalState.update(POOL_CACHE_KEY, { savedAt, pool }),
	};
}

/**
 * A new terminal per run: `ollama run` leaves its terminal in an interactive chat, so text sent to
 * a reused one would arrive as a chat message instead of a shell command.
 */
function runInTerminal(command: string): void {
	const model = command.replace(/^ollama run hf\.co\//, '');
	const terminal = vscode.window.createTerminal(`Ollama: ${model}`);
	terminal.show();
	terminal.sendText(command);
}

/** The configured context length; `AUTO_CONTEXT` (match Ollama) for auto or anything unexpected. */
function readContextLength(): number {
	const value = vscode.workspace.getConfiguration('localModelAdvisor').get<number>('contextLength');
	return (CONTEXT_CHOICES as readonly number[]).includes(value ?? NaN) ? value! : AUTO_CONTEXT;
}

export function deactivate() {}
