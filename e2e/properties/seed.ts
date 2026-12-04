export const SEEDED_QUESTION = 'asks how billing works';

const ATTACHMENT_NAME = 'bombadil-attachment.txt';

export const ATTACHMENT_FIXTURE = {
	name: ATTACHMENT_NAME,
	path: `/tmp/${ATTACHMENT_NAME}`,
	text: 'A file that the property runs attach.\n'
} as const;

export const SEND_SETTLE_STATES = 30;

export function showsEveryFile(chips: readonly string[], stored: readonly string[]): boolean {
	const unmatched = [...chips];
	return stored.every((name) => {
		const index = unmatched.indexOf(name);
		if (index < 0) return false;
		unmatched.splice(index, 1);
		return true;
	});
}
