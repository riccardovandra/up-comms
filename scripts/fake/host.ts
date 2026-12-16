#!/usr/bin/env bun
/**
 * A pretend host app for local development: it frames UP Comms the way T3 Code
 * does, and answers "send to agent". It reads messages with the same parser a
 * real host copies (`src/shared/embed.ts`). Never point a deployment at it.
 *
 *   bun scripts/fake/host.ts [app url]    listens on http://127.0.0.1:8832
 *
 * The app url is http://localhost:8800 unless given. Keep the two on different
 * hosts, `127.0.0.1` and `localhost`, or the frame is not cross-site as it is
 * in real use. The controls at the top pick how it answers.
 */
import { EMBED_PROTOCOL_VERSION, parseFrameMessage } from "../../src/shared/embed.ts";

const app = new URL(process.argv[2] ?? "http://localhost:8800").origin;

const page = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Fake host</title>
<style>
body{font:13px/1.5 system-ui;margin:0;height:100vh;display:flex;flex-direction:column}
header{display:flex;flex-wrap:wrap;gap:12px;padding:8px 12px;border-bottom:1px solid #ccc}
main{flex:1;min-height:0;display:flex}
iframe{flex:none;width:65%;border:0;border-right:1px solid #ccc}
section{flex:1;min-width:0;display:flex;flex-direction:column;gap:8px;padding:12px}
textarea{flex:1;font:12px/1.5 ui-monospace,monospace}
</style>
<header>
<label>Answer <select id="answer"><option value="ok">it worked<option value="error">with an error<option value="silent">never<option value="slow">after 3 s</select></label>
<label><input type="checkbox" id="feature" checked> takes send-to-agent</label>
<label>Theme <select id="theme"><option value="">the app's own<option>light<option>dark</select></label>
<label>Width <input type="range" id="width" min="20" max="100" value="65"></label>
</header>
<main><iframe id="app" title="UP Comms" allow="clipboard-write" src="${app}/"
 sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox"></iframe>
<section><b>Composer</b><textarea id="composer"></textarea><b>New thread</b><textarea id="new-thread"></textarea>
<div id="log" role="log"></div></section></main>
<script>
const app = ${JSON.stringify(app)}, at = (id) => document.getElementById(id), frame = at("app");
const post = (message) => frame.contentWindow.postMessage(message, app);
let received = 0;
function hello() {
  post({ type: "up-comms:hello", features: at("feature").checked ? ["send-to-agent"] : [], protocolVersion: ${EMBED_PROTOCOL_VERSION} });
  if (at("theme").value) post({ type: "up-comms:theme", appearance: at("theme").value, colors: null });
}
frame.addEventListener("load", hello);
at("feature").addEventListener("change", hello);
at("theme").addEventListener("change", hello);
at("width").addEventListener("input", () => { frame.style.width = at("width").value + "%"; });
addEventListener("message", async ({ source, origin, data }) => {
  if (source !== frame.contentWindow || origin !== app) return;
  if (data?.type !== "up-comms:send-to-agent") return;
  at("log").textContent = "Received " + ++received + " hand-offs";
  const answer = at("answer").value;
  if (answer === "silent") return;
  if (answer === "slow") await new Promise((done) => setTimeout(done, 3000));
  const ok = (await fetch("/parse", { method: "POST", body: JSON.stringify(data) })).ok;
  const error = !ok ? "The host could not read these messages." : answer === "error" ? "No thread is open. Open one and try again." : null;
  if (!error) {
    const box = at(data.target);
    box.value = (box.value && data.target === "composer" ? box.value.trimEnd() + "\\n\\n" : "") + data.text;
  }
  post({ type: "up-comms:sent-to-agent", requestId: data.requestId, error });
});
</script></html>`;

declare const Bun: {
  serve(options: {
    port: number;
    hostname: string;
    fetch: (request: Request) => Promise<Response>;
  }): unknown;
};

const port = Number(process.env.FAKE_HOST_PORT ?? 8832);
Bun.serve({
  port,
  hostname: "127.0.0.1",
  async fetch(request) {
    if (new URL(request.url).pathname === "/parse") {
      const message = parseFrameMessage(await request.json());
      return new Response(null, { status: message?.type === "up-comms:send-to-agent" ? 204 : 400 });
    }
    return new Response(page, { headers: { "Content-Type": "text/html; charset=utf-8" } });
  },
});
console.log(`Fake host on http://127.0.0.1:${port}, framing ${app}`);
