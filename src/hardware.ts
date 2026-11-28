import si from 'systeminformation';
import type { HardwareInfo } from './models/types';

const GB = 1024 * 1024 * 1024;
const VIRTUAL_GPU = /basic render|virtual|remote|parsec/i;

/**
 * macOS caps how much unified memory the GPU may wire (`iogpu.wired_limit_mb`): about two thirds of
 * RAM on machines with 36 GB or less, three quarters above that. This is what llama.cpp/Ollama can
 * actually place on the Metal GPU without the user raising the sysctl.
 */
const APPLE_SMALL_FRACTION = 2 / 3;
const APPLE_LARGE_FRACTION = 3 / 4;
const APPLE_LARGE_THRESHOLD_GB = 36;

export interface RawController {
	model: string;
	/** MB. On Windows this comes from WMI `AdapterRAM`, a 32-bit field that caps near 4 GB. */
	vram: number | null;
	/** True when the "VRAM" is a carve-out of system RAM (integrated GPUs). */
	vramDynamic?: boolean;
	/** MB, from nvidia-smi when available. Accurate where `vram` is not. */
	memoryTotal?: number;
	vendor?: string;
}

export interface RawHardware {
	cpu: { manufacturer: string; brand: string; physicalCores: number };
	mem: { total: number };
	graphics: { controllers: RawController[] };
}

/** Dedicated VRAM in MB. Shared system memory is not VRAM: counting it would double-count RAM. */
function dedicatedVramMB(c: RawController): number {
	if (c.vramDynamic) {
		return 0;
	}
	return c.memoryTotal && c.memoryTotal > 0 ? c.memoryTotal : (c.vram ?? 0);
}

const round1 = (n: number) => Math.round(n * 10) / 10;

/** Cards below this hold too little to be worth a share of the model, so they are not pooled. */
const MIN_POOLED_VRAM_MB = 2048;

/** GPU family by backend: Ollama splits a model across cards of one backend (CUDA, ROCm), not across vendors. */
function gpuFamily(c: RawController): string {
	const text = `${c.vendor ?? ''} ${c.model}`;
	if (/nvidia|geforce|quadro|tesla/i.test(text)) { return 'nvidia'; }
	if (/amd|radeon|advanced micro/i.test(text)) { return 'amd'; }
	if (/intel/i.test(text)) { return 'intel'; }
	return c.model.toLowerCase();
}

/** `2× RTX 3090` for identical cards, otherwise the names joined with `+`. */
function poolName(cards: RawController[]): string {
	const names = cards.map((c) => c.model);
	return names.every((n) => n === names[0]) ? `${names.length}× ${names[0]}` : names.join(' + ');
}

export function deriveHardware(raw: RawHardware): HardwareInfo {
	const ramGB = round1(raw.mem.total / GB);
	const real = raw.graphics.controllers.filter((c) => c.model && !VIRTUAL_GPU.test(c.model));
	// Highest dedicated VRAM anchors the pool below; with none anywhere, keep the first real adapter so the UI can
	// still name the integrated GPU.
	const best = real.reduce<RawController | null>(
		(top, c) => (!top || dedicatedVramMB(c) > dedicatedVramMB(top) ? c : top),
		null
	);
	const cpuModel = `${raw.cpu.manufacturer} ${raw.cpu.brand}`.trim();

	if (/apple/i.test(raw.cpu.manufacturer)) {
		const fraction = ramGB > APPLE_LARGE_THRESHOLD_GB ? APPLE_LARGE_FRACTION : APPLE_SMALL_FRACTION;
		return {
			cpuModel,
			physicalCores: raw.cpu.physicalCores,
			ramGB,
			// The integrated GPU is always present on these chips even when no controller is
			// reported; naming it keeps the UI from showing "None detected · 24 GB VRAM".
			gpuModel: best?.model ?? cpuModel,
			vramGB: round1(ramGB * fraction),
			unifiedMemory: true,
		};
	}

	// Ollama splits a model across every card of the same backend, so their VRAM adds up. Each card
	// still needs its own compute buffer, which `gpuCount` lets the scorer charge per card.
	const pool = best
		? real.filter((c) => c === best || (dedicatedVramMB(c) >= MIN_POOLED_VRAM_MB && gpuFamily(c) === gpuFamily(best)))
		: [];
	const vramMB = pool.reduce((sum, c) => sum + dedicatedVramMB(c), 0);
	return {
		cpuModel,
		physicalCores: raw.cpu.physicalCores,
		ramGB,
		gpuModel: pool.length > 1 ? poolName(pool) : (best?.model ?? null),
		vramGB: round1(vramMB / 1024),
		unifiedMemory: false,
		...(pool.length > 1 ? { gpuCount: pool.length } : {}),
	};
}

export async function scanHardware(): Promise<HardwareInfo> {
	const [cpu, mem, graphics] = await Promise.all([si.cpu(), si.mem(), si.graphics()]);
	return deriveHardware({
		cpu: { manufacturer: cpu.manufacturer, brand: cpu.brand, physicalCores: cpu.physicalCores },
		mem: { total: mem.total },
		graphics: {
			controllers: graphics.controllers.map((c) => ({
				model: c.model ?? '',
				vram: c.vram,
				vramDynamic: c.vramDynamic,
				memoryTotal: c.memoryTotal,
				vendor: c.vendor,
			})),
		},
	});
}
