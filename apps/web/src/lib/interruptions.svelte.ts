import { browser } from '$app/env';

/** `pending` holds every lower claim back until this one decides. */
export type Want = 'none' | 'pending' | 'show';

export type Ahead = { id: string; want: Exclude<Want, 'none'> };

export type Interruption = {
	/** Higher claims that show or have not decided yet, highest first. */
	readonly ahead: Ahead[];
	/** True for at most one claim in the document: the highest one that wants to show. */
	readonly shows: boolean;
	/** True while a lower claim shows or has not decided yet. */
	readonly behind: boolean;
};

type Entry = { id: string; priority: number; want: () => Want };

let entries = $state.raw<Entry[]>([]);

/**
 * Registers a page-load interruption for the component's lifetime. A higher priority goes
 * first; equal priorities go in registration order. Call it during component initialisation.
 */
export function claim(id: string, priority: number, want: () => Want): Interruption {
	const entry: Entry = { id, priority, want };
	if (browser) {
		const index = entries.findIndex((other) => other.priority < priority);
		entries = index < 0 ? [...entries, entry] : entries.toSpliced(index, 0, entry);
		$effect(() => () => {
			entries = entries.filter((other) => other !== entry);
		});
	}
	const ahead = () => {
		const result: Ahead[] = [];
		for (const other of entries) {
			if (other === entry) break;
			const want = other.want();
			if (want !== 'none') result.push({ id: other.id, want });
		}
		return result;
	};
	return {
		get ahead() {
			return ahead();
		},
		get shows() {
			return want() === 'show' && ahead().length === 0;
		},
		get behind() {
			const index = entries.indexOf(entry);
			return entries.slice(index + 1).some((other) => other.want() !== 'none');
		}
	};
}
