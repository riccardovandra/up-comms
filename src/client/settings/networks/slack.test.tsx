import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";

import type { SlackWorkspaceStatus } from "../../../shared/slackSettings.ts";
import { ChatMessage } from "../../inbox/Messages.tsx";
import { clearQueries, loadQuery } from "../../query.ts";
import { SlackSettings, slackStatusQuery } from "./slack.tsx";

afterEach(clearQueries);

const shown = async (workspaces: ReadonlyArray<SlackWorkspaceStatus>) => {
  await loadQuery({ key: slackStatusQuery.key, load: async () => ({ workspaces }) });
  return renderToStaticMarkup(<SlackSettings />)
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ");
};
const workspace: SlackWorkspaceStatus = {
  id: "acme",
  name: "Acme",
  kind: "session",
  tokenSecret: "SLACK_TOKEN_ACME",
  cookieSecret: "SLACK_COOKIE_ACME",
  status: "ready",
  message: null,
};

describe("the Slack settings", () => {
  it("explain both tokens, and what a session token risks, when there is no workspace", async () => {
    const text = await shown([]);
    expect(text).toContain("No Slack workspace is connected yet.");
    for (const part of ["xoxp-", "xoxc-", "SLACK_TOKEN_ACME", "SLACK_COOKIE_ACME", "unofficial"]) {
      expect(text).toContain(part);
    }
  });

  it("name the secret to replace for the workspace that needs it only", async () => {
    const text = await shown([
      workspace,
      { ...workspace, id: "b", name: "B", status: "needs_sign_in", message: "Replace SLACK_TOKEN_B." },
    ]);
    expect(text).toMatch(/Acme Connected .* B Needs a new token .*Replace SLACK_TOKEN_B\. Check again/);
    expect(text.match(/Check again/g)).toHaveLength(1);
    expect(text).not.toContain("unofficial");
  });
});

describe("a chat message", () => {
  it("can start a thread before anyone has replied, unless it is in one already", () => {
    const message = { id: "1.1", author: "Lee", text: "Hi", time: "2026-12-04T10:00:00.000Z" };
    const render = (onOpenThread: ((id: string) => void) | null) =>
      renderToStaticMarkup(
        <ChatMessage message={message} now={0} actions={null} onOpenThread={onOpenThread} />,
      );
    expect(render(() => undefined)).toContain("Reply in thread");
    expect(render(null)).not.toContain("Reply in thread");
  });
});
