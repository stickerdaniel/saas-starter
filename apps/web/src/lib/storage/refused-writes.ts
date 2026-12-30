import { readItem, writeItem, type StorageKind } from './web-storage.ts';

const refusedWrites = new Map<string, { value: string; stored: string | null }>();

export function forgetRefusedWrites(): void {
	refusedWrites.clear();
}

export function holdRefusedWrite(kind: StorageKind, key: string, initial: string | null) {
	const id = `${kind}:${key}`;
	const stored = () => readItem(kind, key) ?? null;
	return {
		getItem(): string | null {
			const current = stored();
			const refused = refusedWrites.get(id);
			return refused?.stored === current ? refused.value : (current ?? initial);
		},
		setItem(_key: string, value: string): void {
			if (writeItem(kind, key, value)) refusedWrites.delete(id);
			else refusedWrites.set(id, { value, stored: stored() });
		}
	};
}
