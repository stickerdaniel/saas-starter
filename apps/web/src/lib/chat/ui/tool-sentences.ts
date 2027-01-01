import type en from '@repo/product-config/src/i18n/en.json';
import type { AgentToolName } from '@repo/backend/confect/agentTools.ts';
import type { ToolPhase } from './tool-part-adapter.js';

type Sentence = {
	[Name in keyof typeof en.chat.tool]: (typeof en.chat.tool)[Name] extends Record<ToolPhase, string>
		? Name
		: never;
}[keyof typeof en.chat.tool];

const SENTENCES = {
	getGeocoding: 'find_place',
	getWeather: 'check_weather',
	request_handoff: 'hand_over'
} as const satisfies Record<AgentToolName, Sentence>;

const isAgentTool = (name: string): name is AgentToolName => Object.hasOwn(SENTENCES, name);

/** What a tool call reads as. A stored call of a tool that no agent has any more reads neutrally. */
export function toolSentenceKey(name: string, phase: ToolPhase) {
	return `chat.tool.${isAgentTool(name) ? SENTENCES[name] : ('use_tool' satisfies Sentence)}.${phase}` as const;
}
