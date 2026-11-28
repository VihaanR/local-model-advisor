/**
 * Read-only check of the user's local Ollama: which models are already pulled. Talks to loopback
 * only, never to the network, and failing (Ollama not installed or not running) is the normal case.
 */

const OLLAMA_TAGS = 'http://127.0.0.1:11434/api/tags';
const OLLAMA_TIMEOUT_MS = 1500;

interface TagsResponse {
	models?: { name?: string; model?: string }[];
}

/** Lower-cased names of pulled models, e.g. `hf.co/bartowski/qwen2.5-7b-instruct-gguf:q4_k_m`. */
export async function fetchInstalledModels(signal?: AbortSignal): Promise<Set<string>> {
	try {
		const res = await fetch(OLLAMA_TAGS, { signal: signal ?? AbortSignal.timeout(OLLAMA_TIMEOUT_MS) });
		if (!res.ok) {
			return new Set();
		}
		const body = (await res.json()) as TagsResponse;
		return new Set((body.models ?? []).flatMap((m) => [m.name, m.model]).filter((n): n is string => !!n).map((n) => n.toLowerCase()));
	} catch {
		return new Set();
	}
}

/**
 * True when Ollama already has this repo: at the chosen quant if that quant is verified, or at any
 * tag otherwise. Ollama stores `hf.co/<owner>/<repo>` names lower-cased, with `:latest` for an untagged pull.
 */
export function isInstalled(
	m: { modelId: string; quant: string; quantVerified: boolean }, installed: Set<string>
): boolean {
	const base = `hf.co/${m.modelId}`.toLowerCase();
	if (m.quantVerified) {
		return installed.has(`${base}:${m.quant.toLowerCase()}`);
	}
	for (const name of installed) {
		if (name === base || name.startsWith(`${base}:`)) {
			return true;
		}
	}
	return false;
}
