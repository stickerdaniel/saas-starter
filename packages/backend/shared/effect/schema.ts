import * as Schema from 'effect/Schema';

export const toAiInputSchema = <S extends Schema.ConstraintDecoder<unknown>>(schema: S) =>
	Schema.toStandardJSONSchemaV1(Schema.toStandardSchemaV1(schema));

const EMAIL_PATTERN = /^[\w+-]+(?:\.[\w+-]+)*@[\da-zA-Z]+(?:[.-][\da-zA-Z]+)*\.[a-zA-Z]{2,}$/u;

const matchesEmailPattern = Schema.is(Schema.String.check(Schema.isPattern(EMAIL_PATTERN)));

// RFC 6761 reserves `.invalid`, which Better Auth uses for visitor placeholder
// addresses, so no mail reaches one.
export const isEmailAddress = (value: unknown): value is string =>
	matchesEmailPattern(value) && !value.toLowerCase().endsWith('.invalid');
