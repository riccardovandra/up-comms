# UP Comms

One inbox for mail and chat, for people and agents, on Cloudflare Workers and D1. Tooling is Bun, Vite, Vitest, wrangler. Wrangler and the tests need Node.js 24 installed too: under Bun alone the local app answers 503.

## Commands

- `bun install --frozen-lockfile`: install. New dependencies need the owner's approval; `bunfig.toml` refuses packages younger than 7 days.
- `bun run dev`: build, apply local D1 migrations, start `wrangler dev` on :8800. Run `bun run build` again after client changes.
- `bun scripts/fake/host.ts [app url]`: a page on 127.0.0.1:8832 that frames the app and answers its hand-offs, as T3 Code does.
- `bun run fake:google`: the pretend Google for local work, on :8801. `scripts/fake/google.ts` lists its controls.
- `bun run test`, `bun run typecheck`, `bun run build`.
- `bun run deploy`: build, apply remote D1 migrations, deploy. Needs a POSIX shell.
- `ADMIN_PASSWORD=... bun scripts/smoke.ts <url>`: end-to-end check of a deployed app.
- `scripts/scan-public.sh`: secret and identity scan of the working tree. Add `--all-refs` to cover all history, branch names and pull request text. Run it before any push. Names that only you know to be private go in a file outside the repo, which its header describes.

## Where things are

- `src/shared/`: shapes and pure functions both sides use. `comms.ts` is the data model, `embed.ts` the embed protocol, `handoff.ts` the Markdown an agent gets.
- `src/worker/sources/types.ts`: the source interface. Every network is a `NetworkModule`, and each connected account a `SourceAdapter`. `gmail.ts` is the worked example.
- `src/worker/accounts.ts` and `vault.ts`: connected accounts and their sealed credentials, shared by every network.
- `src/worker/routes.ts`: every `/api` route. A module exports its own list of `ApiRoute`; the router checks the session and the request's origin first.
- `src/worker/mcp/`: `/mcp` for agents. `tools.ts` holds the tools, `tokens.ts` the API tokens, `actions.ts` the record of what agents did.
- `src/client/inbox/`, `src/client/settings/networks/`: the inbox, and one settings section per network.
- `bridge-box/`: the server behind WhatsApp, Signal and Telegram. `src/worker/sources/matrix/` reads it, `src/worker/live/` watches it while a tab is open.
- `src/worker/testing/harness.ts`: the whole API over the real migrations and the fake Google, for tests.

## Adding to it

- A network: its module in `src/worker/sources/`, listed in `registry.ts` there, its settings in `src/client/settings/networks/`, listed in `index.ts` there, and its vars and secrets in its own `Env` interface.
- A table: a new migration. Numbers are reserved: 0001-0009 foundation, 0010-0019 Slack, 0020-0029 Matrix and live updates, 0030-0039 agents. Later work starts at 0040.
- Local ports: 8800 foundation, 8810 Slack, 8820 Matrix, 8830 agents. A fake service listens one above its app.

## Rules

- No message content in D1, logs or error text. D1 holds sign-in, accounts and encrypted tokens. An adapter throws `SourceError` with our own words, never a service's answer.
- One slow or failing account never blocks or blanks the others. Call adapters through `callSource`, each on its own.
- Never retry a send whose outcome is unknown.
- `/mcp` takes a bearer token and never the session cookie; `/api` the other way round. Tools that others can notice need "can send" and go through `act` in `tools.ts`, which records them first.
- A 401 means the owner's own session ended and signs the app out. Problems with an account answer with another status (`src/worker/sources/routes.ts`).
- Mail HTML is hostile. Only `src/client/inbox/mailHtml.ts` may turn it into a document, and only the sandboxed frame in `MailHtml.tsx` may show it. Never add `allow-scripts` there.
- Wire values of the embed protocol never change: message types, field names, feature names and targets. The host app ships separately and matches them exactly. `src/shared/embedWire.test.ts` pins them: fix the code, not the test. New optional fields are fine.
- `FRAME_ANCESTORS` in `wrangler.jsonc` stays as it is unless the owner asks.
- The default names are Worker `up-comms`, D1 `up-comms`, R2 `up-comms-media`. Try deploys under other names.
- Migrations are append-only. Never renumber, rename or edit an applied file.
- This repo is public. No real names, addresses, clients or local paths in code, fixtures, commits or pull requests. Fixture ids start with `s<slice>-fixture` and fixture domains end in `.example`.

## Once this repo is public

- **Deploy on Railway button:** the steps are in `bridge-box/README.md`, under "Publish the Railway template".
- **Deploy to Cloudflare button:** it is in `README.md` and needs no setup, but nobody has pressed it yet.
  1. Press it, signed in to Cloudflare and GitHub. On the setup page, name the copied repository, the Worker, the database and the bucket `up-comms-button`. **Never leave `up-comms` there on an account that already runs UP Comms: that replaces it.**
  2. Fill in `ADMIN_PASSWORD` and `ENCRYPTION_KEY`, change nothing else, and deploy.
  3. Run `ADMIN_PASSWORD=<password> bun scripts/smoke.ts https://<the address it shows>`.
  4. Delete the Worker, the database, the bucket and the repository named `up-comms-button`. Then remove the paragraph "The button has not been pressed in testing" from `README.md`, except for what it says about D1.
