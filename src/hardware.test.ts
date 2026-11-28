import { describe, it, expect } from 'vitest';
import { deriveHardware } from './hardware';

const GB = 1024 * 1024 * 1024;

describe('deriveHardware', () => {
	it('converts totals and picks the highest-VRAM real GPU', () => {
		const hw = deriveHardware({
			cpu: { manufacturer: 'AMD', brand: 'Ryzen 7 5800X', physicalCores: 8 },
			mem: { total: 32 * GB },
			graphics: { controllers: [
				{ model: 'Microsoft Basic Render Driver', vram: 0 },
				{ model: 'NVIDIA GeForce RTX 3070', vram: 8192 },
			] },
		});
		expect(hw).toEqual({ cpuModel: 'AMD Ryzen 7 5800X', physicalCores: 8, ramGB: 32, gpuModel: 'NVIDIA GeForce RTX 3070', vramGB: 8, unifiedMemory: false });
	});
	it('reports no GPU when only virtual adapters exist', () => {
		const hw = deriveHardware({
			cpu: { manufacturer: 'Intel', brand: 'i5-1240P', physicalCores: 12 },
			mem: { total: 16 * GB },
			graphics: { controllers: [{ model: 'Virtual Display Adapter', vram: null }] },
		});
		expect(hw.gpuModel).toBeNull();
		expect(hw.vramGB).toBe(0);
	});
	it('uses the macOS GPU wired limit on Apple silicon: 2/3 of RAM up to 36 GB', () => {
		const hw = deriveHardware({
			cpu: { manufacturer: 'Apple', brand: 'M3 Pro', physicalCores: 11 },
			mem: { total: 36 * GB },
			graphics: { controllers: [{ model: 'Apple M3 Pro', vram: null }] },
		});
		expect(hw.vramGB).toBe(24);
		expect(hw.gpuModel).toBe('Apple M3 Pro');
		expect(hw.unifiedMemory).toBe(true);
	});
	it('uses 3/4 of RAM as the GPU budget on Apple silicon above 36 GB', () => {
		const hw = deriveHardware({
			cpu: { manufacturer: 'Apple', brand: 'M2 Max', physicalCores: 12 },
			mem: { total: 64 * GB },
			graphics: { controllers: [{ model: 'Apple M2 Max', vram: null }] },
		});
		expect(hw.vramGB).toBe(48);
	});
	it('never reports unified VRAM without naming a GPU, even with no controller reported', () => {
		const hw = deriveHardware({
			cpu: { manufacturer: 'Apple', brand: 'M2', physicalCores: 8 },
			mem: { total: 16 * GB },
			graphics: { controllers: [] },
		});
		expect(hw.vramGB).toBeGreaterThan(0);
		expect(hw.gpuModel).toBe('Apple M2');
	});
	it('still reports no GPU on a non-Apple machine with no controller reported', () => {
		const hw = deriveHardware({
			cpu: { manufacturer: 'Intel', brand: 'i7-12700', physicalCores: 12 },
			mem: { total: 16 * GB },
			graphics: { controllers: [] },
		});
		expect(hw.gpuModel).toBeNull();
		expect(hw.vramGB).toBe(0);
	});
	it('prefers nvidia-smi memoryTotal over the WMI vram field, which caps at 4 GB', () => {
		const hw = deriveHardware({
			cpu: { manufacturer: 'Intel', brand: 'i9-13900K', physicalCores: 24 },
			mem: { total: 64 * GB },
			graphics: { controllers: [{ model: 'NVIDIA GeForce RTX 4090', vram: 4095, memoryTotal: 24564 }] },
		});
		expect(hw.vramGB).toBe(24);
		expect(hw.unifiedMemory).toBe(false);
	});
	it('does not count shared system memory of an integrated GPU as VRAM', () => {
		const hw = deriveHardware({
			cpu: { manufacturer: 'Intel', brand: 'i7-1165G7', physicalCores: 4 },
			mem: { total: 16 * GB },
			graphics: { controllers: [{ model: 'Intel Iris Xe Graphics', vram: 8192, vramDynamic: true }] },
		});
		expect(hw.vramGB).toBe(0);
		expect(hw.gpuModel).toBe('Intel Iris Xe Graphics');
	});
	it('pools VRAM across cards of one family, as Ollama splits a model across them', () => {
		const hw = deriveHardware({
			cpu: { manufacturer: 'AMD', brand: 'Threadripper', physicalCores: 32 },
			mem: { total: 128 * GB },
			graphics: { controllers: [
				{ model: 'NVIDIA GeForce RTX 3090', vram: 24576 },
				{ model: 'NVIDIA GeForce RTX 3090', vram: 24576 },
			] },
		});
		expect(hw).toMatchObject({ gpuModel: '2× NVIDIA GeForce RTX 3090', vramGB: 48, gpuCount: 2 });
	});
	it('names mixed cards and sums them', () => {
		const hw = deriveHardware({
			cpu: { manufacturer: 'Intel', brand: 'i9', physicalCores: 16 },
			mem: { total: 64 * GB },
			graphics: { controllers: [
				{ model: 'NVIDIA GeForce RTX 3060', vram: 12288 },
				{ model: 'NVIDIA GeForce RTX 4090', vram: 24576 },
			] },
		});
		expect(hw).toMatchObject({ gpuModel: 'NVIDIA GeForce RTX 3060 + NVIDIA GeForce RTX 4090', vramGB: 36, gpuCount: 2 });
	});
	it('does not pool across vendors or with tiny cards', () => {
		const hw = deriveHardware({
			cpu: { manufacturer: 'Intel', brand: 'i7', physicalCores: 8 },
			mem: { total: 32 * GB },
			graphics: { controllers: [
				{ model: 'NVIDIA GeForce RTX 4070', vram: 12288 },
				{ model: 'AMD Radeon RX 6600', vram: 8192 },
				{ model: 'NVIDIA Quadro P400', vram: 1024 },
			] },
		});
		expect(hw).toEqual({
			cpuModel: 'Intel i7', physicalCores: 8, ramGB: 32, gpuModel: 'NVIDIA GeForce RTX 4070', vramGB: 12, unifiedMemory: false,
		});
	});
	it('picks the discrete card over an integrated one that reports more shared memory', () => {
		const hw = deriveHardware({
			cpu: { manufacturer: 'AMD', brand: 'Ryzen 9 7940HS', physicalCores: 8 },
			mem: { total: 32 * GB },
			graphics: { controllers: [
				{ model: 'AMD Radeon 780M', vram: 16384, vramDynamic: true },
				{ model: 'NVIDIA GeForce RTX 4060 Laptop GPU', vram: 8188 },
			] },
		});
		expect(hw.gpuModel).toBe('NVIDIA GeForce RTX 4060 Laptop GPU');
		expect(hw.vramGB).toBe(8);
	});
});
