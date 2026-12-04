import { FunctionSpec, GroupSpec } from '@confect/core';
import * as Schema from 'effect/Schema';
import { FileRefusalCodec, RateLimitedCodec, SupportRefusalCodec } from '../errorCodecs';
import VisitorAccess from '../middleware/VisitorAccess.spec';
import { AttachmentTextArgsSchema } from './schemas';
import {
	AttachmentTextSchema,
	RegisteredUploadSchema,
	UploadRegistrationArgsSchema,
	UploadUrlSchema
} from '../files/schemas';

export default GroupSpec.make()
	.addFunction(
		FunctionSpec.internalMutation({
			name: 'authorizeUpload',
			args: () => ({}),
			returns: () => Schema.String,
			error: () => Schema.Union([RateLimitedCodec, SupportRefusalCodec])
		}).middleware(VisitorAccess)
	)
	.addFunction(
		FunctionSpec.internalMutation({
			name: 'checkPreviewAccess',
			args: () => ({}),
			returns: () => Schema.Null,
			error: () => RateLimitedCodec
		}).middleware(VisitorAccess)
	)
	.addFunction(
		FunctionSpec.publicMutation({
			name: 'generateUploadUrl',
			args: () => ({}),
			returns: () => UploadUrlSchema,
			error: () => FileRefusalCodec
		}).middleware(VisitorAccess)
	)
	.addFunction(
		FunctionSpec.publicAction({
			name: 'getAttachmentText',
			args: () => AttachmentTextArgsSchema.fields,
			returns: () => AttachmentTextSchema,
			error: () => RateLimitedCodec
		})
	)
	.addFunction(
		FunctionSpec.publicAction({
			name: 'saveUploadedFile',
			args: () => UploadRegistrationArgsSchema.fields,
			returns: () => RegisteredUploadSchema,
			error: () => FileRefusalCodec
		})
	);
