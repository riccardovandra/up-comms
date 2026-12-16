import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";

import type { AgentAction, AgentSettings } from "../../shared/agents.ts";
import { sourcesQuery } from "../inbox/queries.ts";
import { clearQueries, loadQuery } from "../query.ts";
import { agentSettingsQuery, Connection, TokenSettings } from "./tokens.tsx";

afterEach(clearQueries);

const URL = "https://comms.example/mcp";
const action = (id: string, extra: Partial<AgentAction> = {}): AgentAction => ({
  id,
  tokenName: "Helper",
  action: "send",
  outcome: "done",
  sourceId: "gmail:1",
  conversationId: "t1",
  threadId: null,
  at: 0,
  ...extra,
});
const shown = async (settings: Partial<AgentSettings>) => {
  await loadQuery({
    key: agentSettingsQuery.key,
    load: async () => ({ url: URL, tokens: [], actions: [], ...settings }),
  });
  return renderToStaticMarkup(<TokenSettings />);
};
const plain = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");

describe("the agents section", () => {
  it("starts with sending off, and says what each choice allows", async () => {
    const html = await shown({});
    expect(html).toContain('type="checkbox"');
    expect(html).not.toContain("checked");
    expect(plain(html)).toContain("Off, it can read, search and save drafts.");
    expect(plain(html)).toContain("Nothing yet.");
  });

  it("lists tokens by what they may do, and what agents did with an outcome to check", async () => {
    await loadQuery({
      key: sourcesQuery.key,
      load: async () => ({
        sources: [
          {
            id: "gmail:1",
            name: "ada@north.example",
            kind: "gmail" as const,
            capabilities: { drafts: true, replyAll: true, threads: false },
            status: "ready" as const,
          },
        ],
        errors: [],
      }),
    });
    const text = plain(
      await shown({
        tokens: [
          { id: "1", name: "Helper", canSend: true, createdAt: 0, lastUsedAt: null },
          { id: "2", name: "Reader", canSend: false, createdAt: 0, lastUsedAt: 0 },
        ],
        actions: [
          action("a", { outcome: "unknown" }),
          action("b", { action: "draft", sourceId: "gmail:gone" }),
        ],
      }),
    );
    expect(text).toMatch(/Helper Can send .* never used .*Reader Reads and drafts only/);
    expect(text).toMatch(/May have sent a message Helper · ada@north\.example .*did not confirm it/);
    expect(text).toMatch(/Saved a draft Helper · an account no longer connected/);
    expect(text.match(/Open conversation/g)).toHaveLength(1);
  });

  it("gives a command and a header that are ready to paste", () => {
    const command = `claude mcp add --scope user --transport http up-comms ${URL} --header "Authorization: Bearer secret"`;
    const html = renderToStaticMarkup(<Connection url={URL} secret="secret" />);
    expect(html.replaceAll("&quot;", '"')).toContain(`<code>${command}</code>`);
    expect(html).toContain("<code>Authorization: Bearer secret</code>");
  });
});
