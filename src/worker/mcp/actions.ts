/** The record of what agents did: ids, times and outcomes, never what a message says. */
import type { AgentAction, AgentToken } from "../../shared/agents.ts";
import { randomId } from "../crypto.ts";
import type { AppContext } from "../http.ts";

const SHOWN = 50;

export interface ActionTarget {
  readonly sourceId: string;
  readonly conversationId: string;
  readonly threadId?: string | undefined;
  readonly messageId?: string | undefined;
}

/**
 * Writes the action down before the account is asked, and gives its id. Null
 * when the token was revoked, or may not do this, since the call began: the
 * same statement checks both, so a revoked token cannot slip one more out.
 */
export async function beginAction(
  app: AppContext,
  token: AgentToken,
  action: AgentAction["action"],
  target: ActionTarget,
): Promise<string | null> {
  const id = randomId();
  const result = await app.db
    .prepare(
      `INSERT INTO agent_actions
         (id, token_id, token_name, action, source_id, conversation_id, thread_id, message_id, created_at)
       SELECT ?, id, name, ?, ?, ?, ?, ?, ? FROM api_tokens WHERE id = ? AND can_send >= ?`,
    )
    .bind(
      id,
      action,
      target.sourceId,
      target.conversationId,
      target.threadId ?? null,
      target.messageId ?? null,
      app.now(),
      token.id,
      action === "draft" ? 0 : 1,
    )
    .run();
  return result.meta.changes > 0 ? id : null;
}

/** Never throws: the action already happened, and a failed note must not hide that. */
export async function finishAction(
  app: AppContext,
  id: string,
  outcome: AgentAction["outcome"],
  messageId: string | null = null,
): Promise<void> {
  try {
    await app.db
      .prepare(
        "UPDATE agent_actions SET outcome = ?, message_id = COALESCE(?, message_id) WHERE id = ?",
      )
      .bind(outcome, messageId, id)
      .run();
  } catch (cause) {
    const name = cause instanceof Error ? cause.name : "unknown";
    console.error(`[up-comms] agent action not updated: ${name}`);
  }
}

export async function recentActions(app: AppContext): Promise<ReadonlyArray<AgentAction>> {
  const { results } = await app.db
    .prepare(
      `SELECT id, token_name AS tokenName, action, outcome, source_id AS sourceId,
              conversation_id AS conversationId, thread_id AS threadId, created_at AS at
       FROM agent_actions ORDER BY created_at DESC, rowid DESC LIMIT ?`,
    )
    .bind(SHOWN)
    .all<AgentAction>();
  return results;
}
