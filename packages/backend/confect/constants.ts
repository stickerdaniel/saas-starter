import { UPLOAD_PROFILES } from '../shared/uploads/profiles';

// Maximum characters allowed in a single chat message.
// Mirrors the client-side MAX_MESSAGE_LENGTH in src/lib/chat/core/types.ts.
export const MAX_MESSAGE_LENGTH = 2000;

// Maximum file ids in a single chat message, the cap the composer also reads.
export const MAX_MESSAGE_FILES = UPLOAD_PROFILES.chatAttachment.maxFiles;

export const MAX_AI_CHAT_TITLE_LENGTH = 60;

// Sentinels stored under providerMetadata.system.notice on an AI chat notice
// that ends a turn: the usage gate denied it, the generation failed, or its
// reader stopped it. The UI maps each to localized copy instead of rendering
// the English fallback stored with the message.
export const AI_CHAT_LIMIT_NOTICE = 'ai_chat_limit_reached';
export const AI_CHAT_GENERATION_FAILED_NOTICE = 'ai_chat_generation_failed';
export const AI_CHAT_STOPPED_NOTICE = 'ai_chat_reply_stopped';
export type AiChatNotice =
	| typeof AI_CHAT_LIMIT_NOTICE
	| typeof AI_CHAT_GENERATION_FAILED_NOTICE
	| typeof AI_CHAT_STOPPED_NOTICE;
