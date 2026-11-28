import * as vscode from 'vscode';
import { scanHardware } from './hardware';
import { getRecommendations } from './models/fetch';
import { getHfToken, promptAndStoreHfToken } from './secrets';
import { isAllowedCopyText, isAllowedExternalUrl } from './validate';
import { AdvisorViewProvider } from './view';
import { CONTEXT_CHOICES, DEFAULT_CONTEXT_TOKENS } from './models/constants';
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
		const contextTokens = readContextLength();
		const { models, source, reason } = await getRecommendations(hardware, { token, contextTokens });
		if (!provider.isCurrentScan(generation)) { return; }
		provider.post({ type: 'models', models, source, reason, contextTokens });
	} catch (err) {
		if (!provider.isCurrentScan(generation)) { return; }
		provider.post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
	}
}

/** The configured context length, or the default if the setting holds anything unexpected. */
function readContextLength(): number {
	const value = vscode.workspace.getConfiguration('localModelAdvisor').get<number>('contextLength');
	return (CONTEXT_CHOICES as readonly number[]).includes(value ?? NaN) ? value! : DEFAULT_CONTEXT_TOKENS;
}

export function deactivate() {}
