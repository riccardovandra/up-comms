/** Shapes of the agent settings API, shared by the Worker and the client. */

export const MAX_TOKEN_NAME = 80;

export interface AgentToken {
  readonly id: string;
  readonly name: string;
  /** May send messages and mark them read. Without it: read, search and save drafts. */
  readonly canSend: boolean;
  /** Milliseconds since 1970, as every time here. */
  readonly createdAt: number;
  readonly lastUsedAt: number | null;
}

export interface AgentAction {
  readonly id: string;
  readonly tokenName: string;
  readonly action: "send" | "draft" | "mark_read";
  /** `unknown`: the account never said whether it worked. */
  readonly outcome: "done" | "failed" | "unknown";
  readonly sourceId: string;
  readonly conversationId: string;
  readonly threadId: string | null;
  readonly at: number;
}

export interface AgentSettings {
  /** The address an MCP client connects to. */
  readonly url: string;
  readonly tokens: ReadonlyArray<AgentToken>;
  /** The latest ones, newest first. */
  readonly actions: ReadonlyArray<AgentAction>;
}

export interface CreatedAgentToken {
  readonly token: AgentToken;
  /** The token itself. This answer is the only time it is ever shown. */
  readonly secret: string;
}
