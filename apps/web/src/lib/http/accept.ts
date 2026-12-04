interface OfferedRepresentation {
	type: string;
	subtype: string;
	parameters: Record<string, string>;
}

/**
 * Choose Markdown when the request ranks the UTF-8 Markdown representation
 * above the UTF-8 HTML representation, or ranks both equally above zero with
 * an explicit `text/markdown` range that sets the Markdown quality and comes
 * before the range that sets the HTML quality. HTML wins every other tie
 * because it is the default representation for these URLs.
 */
export function prefersMarkdownHeader(value: string | null): boolean {
	if (!value) return false;

	function splitOutsideQuotes(input: string, delimiter: string): string[] {
		const parts: string[] = [];
		let start = 0;
		let quoted = false;
		let escaped = false;

		for (let index = 0; index < input.length; index += 1) {
			const character = input[index]!;
			if (escaped) {
				escaped = false;
				continue;
			}
			if (character === '\\' && quoted) {
				escaped = true;
				continue;
			}
			if (character === '"') {
				quoted = !quoted;
				continue;
			}
			if (character === delimiter && !quoted) {
				parts.push(input.slice(start, index));
				start = index + 1;
			}
		}
		parts.push(input.slice(start));
		return parts;
	}

	function parseQuality(rawValue: string): number {
		const candidate = rawValue.trim();
		if (!/^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.test(candidate)) return 0;
		return Number(candidate);
	}

	function normalizeParameterValue(rawValue: string): string {
		const value = rawValue.trim();
		if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
			return value
				.slice(1, -1)
				.replace(/\\(.)/g, (_match, character: string) => character)
				.toLowerCase();
		}
		return value.toLowerCase();
	}

	const ranges = splitOutsideQuotes(value, ',').flatMap((rawRange, position) => {
		const [rawMediaType, ...rawParameters] = splitOutsideQuotes(rawRange, ';');
		const [rawType, rawSubtype, ...extra] = (rawMediaType ?? '').trim().toLowerCase().split('/');
		if (!rawType || !rawSubtype || extra.length > 0 || (rawType === '*' && rawSubtype !== '*')) {
			return [];
		}

		const parameters: Record<string, string> = Object.create(null);
		const weights: string[] = [];
		for (const rawParameter of rawParameters) {
			const [rawName, ...rawValueParts] = rawParameter.split('=');
			const name = rawName?.trim().toLowerCase();
			if (!name) continue;
			const rawValue = rawValueParts.join('=');
			if (name === 'q') weights.push(rawValue);
			else if (rawValueParts.length > 0) parameters[name] = normalizeParameterValue(rawValue);
		}
		const [weight, ...repeatedWeights] = weights;
		const quality =
			weight === undefined ? 1 : repeatedWeights.length > 0 ? 0 : parseQuality(weight);

		return [
			{
				type: rawType,
				subtype: rawSubtype,
				parameters,
				quality,
				position
			}
		];
	});

	function preferenceFor(representation: OfferedRepresentation) {
		let best:
			| { specificity: number; parameterCount: number; position: number; quality: number }
			| undefined;

		for (const range of ranges) {
			if (range.type !== '*' && range.type !== representation.type) continue;
			if (range.subtype !== '*' && range.subtype !== representation.subtype) continue;

			const entries = Object.entries(range.parameters);
			if (
				entries.some(([name, expected]) => {
					const actual = representation.parameters[name];
					return typeof actual !== 'string' || actual.toLowerCase() !== expected;
				})
			) {
				continue;
			}

			const specificity = range.type === '*' ? 0 : range.subtype === '*' ? 1 : 2;
			const candidate = {
				specificity,
				parameterCount: entries.length,
				position: range.position,
				quality: range.quality
			};
			if (
				!best ||
				candidate.specificity > best.specificity ||
				(candidate.specificity === best.specificity &&
					candidate.parameterCount > best.parameterCount) ||
				(candidate.specificity === best.specificity &&
					candidate.parameterCount === best.parameterCount &&
					candidate.position < best.position)
			) {
				best = candidate;
			}
		}
		return best ?? { specificity: 0, quality: 0, position: Infinity };
	}

	const parameters: Record<string, string> = Object.assign(Object.create(null), {
		charset: 'utf-8'
	});
	const markdown = preferenceFor({ type: 'text', subtype: 'markdown', parameters });
	const html = preferenceFor({ type: 'text', subtype: 'html', parameters });
	return (
		markdown.quality > 0 &&
		(markdown.quality > html.quality ||
			(markdown.quality === html.quality &&
				markdown.specificity === 2 &&
				markdown.position < html.position))
	);
}
