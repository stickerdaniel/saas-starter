export function readableClientName(registered: string | null | undefined): string | null {
	const name = (registered ?? '')
		.replace(/[\p{C}\p{Z}\p{Default_Ignorable_Code_Point}\s\u2800]+/gu, ' ')
		.trim();
	return /[\p{L}\p{N}]/u.test(name) ? name : null;
}
