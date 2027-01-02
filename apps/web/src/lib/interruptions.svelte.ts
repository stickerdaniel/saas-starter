import { browser } from '$app/env';

/** `pending` holds every lower claim back until this one decides. */
export type Want = 'none' | 'pending' | 'show';

export type Ahead<Id extends string = string> = { id: Id; want: Exclude<Want, 'none'> };

export type Interruption<Id extends string = string> = {
	/** Higher claims that show or have not decided yet, highest first. */
	readonly ahead: Array<Ahead<Id>>;
	/** True for at most one claim in the document: the highest one that wants to show. */
	readonly shows: boolean;
	/** True while a lower claim shows or has not decided yet. */
	readonly behind: boolean;
};

type Entry<Id extends string> = { id: Id; rank: number; want: () => Want };

/**
 * Creates the claim function for one ordered set of interruptions, highest priority first.
 * Claims with the same id go in registration order.
 */
export function interruptions<const Id extends string>(order: readonly Id[]) {
	let entries = $state.raw<Array<Entry<Id>>>([]);

	/** Registers an interruption for the component's lifetime. Call it during initialisation. */
	return function claim(id: Id, want: () => Want): Interruption<Id> {
		const entry: Entry<Id> = { id, rank: order.indexOf(id), want };
		if (browser) {
			const index = entries.findIndex((other) => other.rank > entry.rank);
			entries = index < 0 ? [...entries, entry] : entries.toSpliced(index, 0, entry);
			$effect(() => () => {
				entries = entries.filter((other) => other !== entry);
			});
		}
		const ahead = () => {
			const result: Array<Ahead<Id>> = [];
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
	};
}

/**
 * The interruptions, highest priority first. Reorder or add one here. The support chat leads,
 * because the visitor opened it and it gives way to none of the others.
 */
export const claim = interruptions(['support', 'tour', 'consent', 'passkey']);
