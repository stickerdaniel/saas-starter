import { PersistedState } from 'runed';
import { holdRefusedWrite } from './refused-writes.ts';
import { usable } from './web-storage.ts';

export type Persisted<T> = { current: T };

type PersistedOptions<T> = ConstructorParameters<typeof PersistedState<T>>[2];

/**
 * Runed's `PersistedState`. When the browser refuses to store data, it starts
 * from the stored value it can still read and keeps refused writes for the
 * document, until the stored value changes or the session ends.
 *
 * `PersistedState` reads the storage getter and calls `getItem` in its
 * constructor, so blocked storage would throw on import and break hydration.
 * Without `window`, as during SSR, it is built as is: it keeps the initial value
 * there and stores nothing.
 */
export function persisted<T>(key: string, initial: T, options?: PersistedOptions<T>): Persisted<T> {
	const kind = options?.storage ?? 'local';
	if (typeof window === 'undefined' || usable(kind)) {
		return new PersistedState(key, initial, options);
	}
	const serializer = options?.serializer ?? {
		serialize: JSON.stringify,
		deserialize: JSON.parse
	};
	const held = holdRefusedWrite(
		kind,
		key,
		initial === undefined ? null : serializer.serialize(initial)
	);
	return new PersistedState(key, initial, {
		...options,
		syncTabs: false,
		serializer: {
			serialize: (value) => serializer.serialize(value),
			deserialize: (raw) => {
				try {
					return serializer.deserialize(raw);
				} catch {
					return initial;
				}
			}
		},
		window: Object.create(window, { [`${kind}Storage`]: { value: held } })
	});
}
