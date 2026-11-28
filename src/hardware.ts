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

export function deriveHardware(raw: RawHardware): HardwareInfo {
	const ramGB = round1(raw.mem.total / GB);
	const real = raw.graphics.controllers.filter((c) => c.model && !VIRTUAL_GPU.test(c.model));
	// Highest dedicated VRAM wins; with none anywhere, keep the first real adapter so the UI can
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

	return {
		cpuModel,
		physicalCores: raw.cpu.physicalCores,
		ramGB,
		gpuModel: best?.model ?? null,
		vramGB: best ? round1(dedicatedVramMB(best) / 1024) : 0,
		unifiedMemory: false,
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
			})),
		},
	});
}
