export const SEEDED_QUESTION = 'asks how billing works';

const ATTACHMENT_NAME = 'bombadil-attachment.txt';

export const ATTACHMENT_FIXTURE = {
	name: ATTACHMENT_NAME,
	path: `/tmp/${ATTACHMENT_NAME}`,
	text: 'A file that the property runs attach.\n'
} as const;

export const showsEveryFile = (chips: readonly string[], stored: readonly string[]) =>
	stored.every((name) => chips.some((chip) => chip.includes(name)));
