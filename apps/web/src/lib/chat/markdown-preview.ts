import { lex } from 'svelte-streamdown';

type Token = { type: string; raw: string; text?: string; tokens?: Token[] };

const TEXT_TYPES = new Set(['code', 'codespan', 'escape', 'image', 'text']);
const BLOCK_PARENTS = new Set([
	'alert',
	'blockquote',
	'list',
	'list_item',
	'table',
	'thead',
	'tbody',
	'tfoot',
	'tr'
]);

function textOf(token: Token): string {
	if (token.type === 'br') return ' ';
	// A message that starts with an emoji code such as `:wave:` parses as one.
	if (token.type === 'descriptionList') return token.raw;
	if (token.tokens?.length) {
		return token.tokens.map(textOf).join(BLOCK_PARENTS.has(token.type) ? ' ' : '');
	}
	return TEXT_TYPES.has(token.type) ? (token.text ?? token.raw) : token.raw;
}

export function markdownPreview(markdown: string | undefined): string {
	return lex(markdown ?? '')
		.map((token) => textOf(token as Token))
		.join(' ')
		.replace(/\s+/g, ' ')
		.trim();
}
