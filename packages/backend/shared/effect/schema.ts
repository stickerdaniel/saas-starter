import * as Schema from 'effect/Schema';

export const toAiInputSchema = <S extends Schema.ConstraintDecoder<unknown>>(schema: S) =>
	Schema.toStandardJSONSchemaV1(Schema.toStandardSchemaV1(schema));

// RFC 6761 reserves `.invalid`, which Better Auth uses for visitor placeholder
// addresses, so no mail can reach one.
const EMAIL_PATTERN =
	/^[\w+-]+(?:\.[\w+-]+)*@(?![^@]*\.invalid$)[\da-z]+(?:[.-][\da-z]+)*\.[a-z]{2,}$/iu;

export const isEmailAddress = Schema.is(Schema.String.check(Schema.isPattern(EMAIL_PATTERN)));
