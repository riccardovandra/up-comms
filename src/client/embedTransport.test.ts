import { describe, expect, it } from "vitest";

import { embedTransport, type EmbedWindow } from "./embedTransport.ts";

const HOST = "https://app.host.example";

function framed() {
  const listeners: Array<(event: Event) => void> = [];
  const posted: Array<[unknown, string]> = [];
  const parent = {
    postMessage: (message: unknown, origin: string) => posted.push([message, origin]),
  };
  const win: EmbedWindow = {
    parent,
    addEventListener: (_type, listener) => listeners.push(listener),
  };
  const emit = (event: object) => listeners.forEach((listener) => listener(event as Event));
  return { win, parent, posted, emit };
}

describe("the embed transport", () => {
  it("is off in a plain tab", () => {
    const win: { parent: unknown; addEventListener: () => void } = {
      parent: null,
      addEventListener: () => undefined,
    };
    win.parent = win;
    expect(embedTransport(win, [HOST])).toBeNull();
  });

  it("hears only the parent window, at an allowed origin", () => {
    const { win, parent, emit } = framed();
    const heard: Array<unknown> = [];
    embedTransport(win, [HOST])!.listen((data) => heard.push(data));
    emit({ source: parent, origin: HOST, data: 1 });
    emit({ source: parent, origin: "https://evil.example", data: 2 });
    emit({ source: {}, origin: HOST, data: 3 });
    expect(heard).toEqual([1]);
  });

  it("posts to one origin, never to any", () => {
    const { win, posted } = framed();
    const message = {
      type: "up-comms:location",
      path: "/",
      sourceId: null,
      conversationId: null,
      protocolVersion: 1,
    } as const;
    embedTransport(win, [HOST])!.post(message, HOST);
    expect(posted).toEqual([[message, HOST]]);
  });
});
