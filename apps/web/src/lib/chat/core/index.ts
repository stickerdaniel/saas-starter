/**
 * Chat Core - Headless chat library
 *
 * This module exports all core functionality for building AI chat interfaces.
 * The core is framework-agnostic and can be used with any UI implementation.
 */

// Types
export type {
	UploadState,
	Attachment,
	MessageStatus,
	MessageRole,
	ChatMessage,
	DisplayMessage,
	TextUIPart,
	ReasoningUIPart,
	MessagePart,
	StreamStatus,
	SendMessageOptions,
	SendMessageResult,
	ChatConfig,
	CreateThreadOptions
} from '@repo/backend/shared/chat/core/types.ts';

export type { ChatSessionPort, StreamCachePort } from './chat-session-port.svelte.ts';
export type { ChatCommandErrorCode } from './chat-command-error.js';

export {
	CHAT_PAGE_SIZE,
	DEFAULT_CHAT_CONFIG,
	ALLOWED_FILE_EXT_MIME,
	ALLOWED_FILE_TYPES,
	ALLOWED_FILE_EXTENSIONS,
	MAX_FILE_SIZE,
	MAX_FILE_SIZE_LABEL,
	MAX_INPUT_IMAGE_SIZE,
	MAX_INPUT_IMAGE_SIZE_LABEL
} from '@repo/backend/shared/chat/core/types.ts';

// Stream processing (public API)
export {
	extractReasoning,
	extractUserMessageText,
	normalizeMessage
} from './message-extraction.js';

export {
	blankUIMessage,
	statusFromStreamStatus,
	deriveUIMessagesFromTextStreamParts,
	deriveUIMessagesFromDeltas,
	combineStreamingUIMessages
} from '@repo/backend/shared/chat/core/stream-materialization.ts';

export { StreamCacheManager } from './stream-cache.js';

// File upload
export type { AttachmentUploadResult, ProgressCallback } from './file-uploader.js';
export type { UploadErrorCode } from '@repo/backend/shared/uploads/transfer.ts';

export { uploadFileWithProgress } from './file-uploader.js';
export { UploadError } from '@repo/backend/shared/uploads/transfer.ts';

// Chat core
export type {
	ChatCoreAPI,
	ChatCoreOptions,
	ChatCoreErrorCode,
	CreateThreadResult
} from './chat-core.svelte.ts';

export { ChatCore, createChatCore } from './chat-core.svelte.ts';
export { ChatCommandError } from './chat-command-error.js';

// Composer persistence
export { ChatDraftManager } from './chat-draft-manager.svelte.ts';
export { ChatAttachmentStore } from './chat-attachment-store.svelte.ts';
export type { AttachmentsByThread } from './chat-attachment-store.svelte.ts';
export { clearPersistedChatState } from './chat-persisted-state.ts';
