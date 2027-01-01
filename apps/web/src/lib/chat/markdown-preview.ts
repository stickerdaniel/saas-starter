const RULES: ReadonlyArray<readonly [RegExp, string]> = [
	[/^\s*(?:```|~~~).*$/gm, ''],
	[/^\s*(?:#{1,6}|>|[-*+])\s+/gm, ''],
	[/!?\[([^\]]*)\]\([^)]*\)/g, '$1'],
	[/(\*\*|__|~~)(?=\S)(.+?)(?<=\S)\1/g, '$2'],
	[/(?<![\w*])\*(?=[^\s*])([^*]+)(?<=\S)\*(?![\w*])/g, '$1'],
	[/(?<![\w_])_(?=[^\s_])([^_]+)(?<=\S)_(?![\w_])/g, '$1'],
	[/`([^`]+)`/g, '$1'],
	[/\s+/g, ' ']
];

export function markdownPreview(markdown: string | undefined): string {
	return RULES.reduce(
		(text, [pattern, kept]) => text.replace(pattern, kept),
		markdown ?? ''
	).trim();
}
