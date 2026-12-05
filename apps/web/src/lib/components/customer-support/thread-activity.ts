export function hasConversationActivity(thread: { lastMessageAt?: number }): boolean {
	return thread.lastMessageAt !== undefined;
}
