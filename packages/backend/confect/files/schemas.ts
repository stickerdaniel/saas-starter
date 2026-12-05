import * as Schema from 'effect/Schema';

export const FileReferenceFields = {
	fileId: Schema.String,
	storageId: Schema.String
};

export const AttachmentTextSchema = Schema.Struct({
	text: Schema.String,
	truncated: Schema.Boolean
});
