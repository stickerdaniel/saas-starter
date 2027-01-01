import type { aiChatAgent } from './aiChat/agent';
import type { supportAgent } from './support/agent';

type ToolsOf<Agent extends { options: { tools?: unknown } }> = keyof NonNullable<
	Agent['options']['tools']
>;

/** The names of the tools a reply can show a call of. */
export type AgentToolName = ToolsOf<typeof aiChatAgent> | ToolsOf<typeof supportAgent>;
