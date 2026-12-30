import { readItem, writeItem, type StorageKind } from './web-storage.ts';

const refusedWrites = new Map<string, { value: string; stored: ReturnType<typeof readItem> }>();

export function forgetRefusedWrites(): void {
	refusedWrites.clear();
}

export function holdRefusedWrite(kind: StorageKind, key: string, initial: () => string) {
	const id = `${kind}:${key}`;
	return {
		getItem() {
			const stored = readItem(kind, key);
			const refused = refusedWrites.get(id);
			return refused && refused.stored === stored ? refused.value : (stored ?? initial());
		},
		setItem(_key: string, value: string): void {
			if (writeItem(kind, key, value)) refusedWrites.delete(id);
			else refusedWrites.set(id, { value, stored: readItem(kind, key) });
		}
	};
}
