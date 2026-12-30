/**
 * The chat state that outlives a document, and how to get rid of it.
 *
 * Two namespaces in `localStorage`, one per kind, with the surface as the
 * suffix (`drafts:ai-chat`, `attachments:support`). `ChatDraftManager` and
 * `ChatAttachmentStore` build their keys from these, so the sweep below matches
 * every surface, including ones added after it was written.
 */

import { forgetRefusedWrites } from '../../storage/refused-writes.ts';
import { listKeys, writeItem } from '../../storage/web-storage.ts';

export const DRAFT_STORAGE_PREFIX = 'drafts:';
export const ATTACHMENT_STORAGE_PREFIX = 'attachments:';

const PREFIXES = [DRAFT_STORAGE_PREFIX, ATTACHMENT_STORAGE_PREFIX];

/** A composer that holds more than storage does, or keeps its own copy of it. */
export interface PersistedChatHolder {
	/** Let go of everything belonging to the session that is ending. */
	forgetPersistedState(): void;
}

/**
 * The composers that hear about a session end: every surface composer of this
 * document, and every other composer while it is mounted.
 *
 * Structural, and registered by the holder itself, so this module stays free of
 * anything it would otherwise have to import back.
 */
const holders = new Set<PersistedChatHolder>();

/** Invalidates asynchronous work captured by the previous browser session. */
let sessionEpoch = 0;

/** The current document-local chat session epoch. */
export function getChatSessionEpoch(): number {
	return sessionEpoch;
}

/** Whether asynchronous chat work still belongs to this browser session. */
export function isChatSessionCurrent(epoch: number): boolean {
	return epoch === sessionEpoch;
}

/** Start a new local session boundary before any fallible cleanup runs. */
function advanceSessionEpoch(): void {
	sessionEpoch++;
	forgetRefusedWrites();
}

/**
 * The one key here that is not a composer: word that a session has ended.
 *
 * A storage event only ever reaches other documents, which is exactly the reach
 * the register does not have, since it knows the composers of its own page.
 * Neither half covers the other, so both are here.
 */
const SESSION_END_KEY = 'chat:session-ended';

let listening = false;

/** Start hearing about sessions that ended in another tab. Runs once. */
function listenForSessionEnd(): void {
	if (listening || typeof window === 'undefined') return;
	listening = true;
	window.addEventListener('storage', (event) => {
		if (event.key !== SESSION_END_KEY || event.newValue === null) return;
		advanceSessionEpoch();
		forgetEverything();
	});
}

/** Ask every mounted composer to let go, tolerating one that will not. */
function forgetEverything(): void {
	for (const holder of holders) {
		try {
			holder.forgetPersistedState();
		} catch {
			console.error('[ChatPersistence.forgetHolder] Failed');
		}
	}
}

/** Announce a composer, and take it back when it goes. */
export function registerPersistedChatHolder(holder: PersistedChatHolder): () => void {
	listenForSessionEnd();
	holders.add(holder);
	return () => holders.delete(holder);
}

/**
 * Drop every draft and every stored attachment.
 *
 * Called where one person's session ends and another's begins. Both hold what
 * the user wrote and did not send, and a stored attachment carries a URL that
 * serves the file to anyone holding it, so neither may greet whoever signs in
 * next on the same browser.
 *
 * Never throws: this runs on the way out of a session, and storage that is
 * unavailable (private mode, a full quota) must not be able to strand someone
 * on a page they have already signed out of.
 */
export function clearPersistedChatState(): void {
	advanceSessionEpoch();
	// The composers on screen first, because storage is not where they keep it.
	// One survives every sign-out: the support widget belongs to the shell, so
	// it is still mounted on the page the user lands on afterwards, holding what
	// the last person attached and about to save it again.
	forgetEverything();
	const keys = listKeys('local');
	if (keys === undefined) return;
	const doomed = keys.filter((key) => PREFIXES.some((prefix) => key.startsWith(prefix)));
	const written = [
		// Emptied rather than removed. Runed's PersistedState answers a read from
		// the value it started with once the key is absent, and ignores a storage
		// event that reports a deletion, so a store still alive anywhere (the
		// support widget outlives the route the user signed out from, and other
		// tabs outlive the document) would write the previous session's content
		// back on its next save. An empty object is a value it accepts and adopts.
		...doomed.map((key) => writeItem('local', key, '{}')),
		// Word to the other tabs, whose composers this page cannot reach and
		// which would otherwise save the ended session back over what was just
		// emptied. A value that never repeats, because a storage event only
		// fires when one actually changes.
		writeItem('local', SESSION_END_KEY, `${Date.now()}-${Math.random()}`)
	];
	if (!written.every(Boolean)) console.error('[ChatPersistence.clearStorage] Failed');
}
