# UP Comms

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/riccardovandra/up-comms)

One inbox for your mail and chat, on your own Cloudflare account. One Cloudflare Worker serves the web app and its API. It connects Gmail and Slack, and WhatsApp, Signal and Telegram through a small server of your own. Agents can use it over MCP.

- Every account in one list, unread first, or one account at a time.
- Read a thread, reply, reply all, save a draft, search.
- Mail is read from Gmail each time you look. The database holds your accounts and their encrypted sign-ins, never a message.
- Remote images in mail stay blocked until you ask for them, so a sender cannot tell that you opened it.

UP Comms can run inside another app in an iframe, such as [T3 Code](https://github.com/pingdotgg/t3code). `FRAME_ANCESTORS` in `wrangler.jsonc` lists the origins allowed to frame it, and `src/shared/embed.ts` describes the messages the two exchange.

## Deploy

### Before you click

- **Choose an admin password** of 12 or more characters. Shorter or empty turns password sign-in off.
- **Make an encryption key**: 32 or more random characters, for example from `openssl rand -base64 32`. It encrypts the sign-ins of the accounts you connect. Keep a copy: if it changes, you have to reconnect every account.
- **R2 may need a payment method.** The deploy creates an R2 bucket, which nothing uses yet. If it fails there, remove the `r2_buckets` line from `wrangler.jsonc` and deploy again.

### What the button does

Cloudflare copies this repo to your GitHub or GitLab account, asks for the names and the two secrets above, then builds, creates the D1 database, applies the migrations and deploys. Keep the build and deploy commands it fills in.

The button itself has not been pressed in testing. Its deploy command, `bun run deploy`, was run on an account where the Worker, database and bucket did not exist yet.

On the first deploy the log shows `Couldn't find a D1 DB`, marked as an error. This is expected: the database does not exist until the deploy creates it.

Your app is then at `https://<worker>.<your-subdomain>.workers.dev`. Sign in with the password.

### Deploy with Wrangler

Requires [Bun](https://bun.sh) and a POSIX shell, so on Windows use WSL.

```sh
git clone https://github.com/riccardovandra/up-comms
cd up-comms
bun install --frozen-lockfile
bunx wrangler login
bun run deploy
bunx wrangler secret put ADMIN_PASSWORD
bunx wrangler secret put ENCRYPTION_KEY
```

## Connect Gmail

Google needs to know your app, so you create an OAuth client for it once. This follows Google's documentation. The app's side was tested against the fake Google server below.

1. In the [Google Cloud console](https://console.cloud.google.com/), create a project, or pick one.
2. Under **APIs & Services**, enable the **Gmail API**.
3. Set up the consent screen (**Google Auth Platform**). Choose **Internal** if every account you connect is in your own Google Workspace. Otherwise choose **External**, and add each address as a test user.
4. Create an **OAuth client** of type **Web application**. Under **Authorized redirect URIs**, add the URL that UP Comms shows in Settings, exactly as it is there. It ends in `/api/google/callback`.
5. In your Worker's settings in Cloudflare, add the variable `GOOGLE_CLIENT_ID` and the secret `GOOGLE_CLIENT_SECRET`.
6. In UP Comms, open Settings and choose **Connect Gmail**. Repeat for more accounts.

**An External app left in "Testing" loses access to Gmail after 7 days.** Google ends its sign-ins, and the account shows "Reconnect". To stop that, publish the app on the consent screen. Google then shows a warning that the app is not verified, which you can pass for your own accounts. Internal apps are not affected.

UP Comms asks for `gmail.modify`: read, send, save drafts and mark as read. It never deletes mail.

## Connect Slack

A workspace is connected by one or two secrets on your Worker. Choose a short name for it, such as `ACME`, and use it at the end of each secret's name. Letters, digits and `_` work. For more workspaces, add more names.

| Token | Secrets | How long it lasts |
| --- | --- | --- |
| User token of a Slack app (`xoxp-`) | `SLACK_TOKEN_ACME` | Until you remove the app |
| Browser session (`xoxc-`) with its cookie (`xoxd-`) | `SLACK_TOKEN_ACME` and `SLACK_COOKIE_ACME` | Until you sign out of Slack in that browser |

```sh
bunx wrangler secret put SLACK_TOKEN_ACME
bunx wrangler secret put SLACK_COOKIE_ACME   # only for a browser session
```

You can also add them in the Worker's settings in Cloudflare, as secrets. Then open Settings in UP Comms: each workspace shows its name once Slack accepts the token. Keep the short name when you replace a token: links hold it.

**When a token ends**, the workspace shows "Needs a new token" and names the secret. Set that secret again, and the workspace comes back on its own.

### User token

1. At [api.slack.com/apps](https://api.slack.com/apps), choose **Create New App**, then **From a manifest**, pick the workspace and paste this:

   ```json
   {
     "display_information": { "name": "UP Comms" },
     "oauth_config": {
       "scopes": {
         "user": [
           "channels:history", "channels:read", "channels:write",
           "groups:history", "groups:read", "groups:write",
           "im:history", "im:read", "im:write",
           "mpim:history", "mpim:read", "mpim:write",
           "chat:write", "search:read", "users:read", "usergroups:read"
         ]
       }
     }
   }
   ```

2. Choose **Install to Workspace**. Some workspaces ask an admin to approve it.
3. Under **OAuth & Permissions**, copy the **User OAuth Token**. It starts with `xoxp-`.

The `:write` permissions other than `chat:write` are for marking as read. Without `search:read`, search finds conversations by name only, and unread messages take a few minutes to show. A bot token (`xoxb-`) does not work, since a bot has no unread messages of yours.

The manifest follows Slack's documentation. UP Comms was tested with a user token of an app that already existed.

### Browser session

**This is unofficial.** It uses the token your own browser uses. That may break Slack's terms or your employer's rules, and anyone who has the token and cookie can act as you in Slack. Ask first if the workspace is not yours.

1. Sign in to the workspace at [app.slack.com](https://app.slack.com) in a browser, and open the developer tools.
2. In the **Network** tab, filter by `api/` and open any request to Slack. In its form data, copy the `token`. It starts with `xoxc-`.
3. In the **Application** tab (**Storage** in Firefox), under **Cookies**, copy the value of the cookie named `d`. It starts with `xoxd-`.

Then close the tab without signing out. UP Comms uses the session from Cloudflare's network, not from your computer. Slack can notice that, tell a workspace's admins, or end the session.

### What to expect

- Unread counts: a browser session gives exact ones for every channel at once, and leaves out channels you muted. Slack does not give a user token those. UP Comms finds new messages with a search over your conversations, and looks at the rest a few at a time, so older unread messages can take a few minutes to show the first time. Muted channels are counted, and counts stop at 100.
- Replies in threads do not make a channel unread.
- Files are named and linked, not downloaded.
- The inbox asks Slack again every 30 seconds while its tab is visible. When Slack limits requests, it waits as long as Slack says.
- The database keeps the names of people and channels and how far you have read, never a message.

## Connect WhatsApp, Signal and Telegram

**Read this before you link an account.** WhatsApp, Signal and Telegram do not offer this and do not support it. Meta's terms forbid unofficial WhatsApp clients. Your account could be restricted or banned. A spare number is safer for a first try.

These networks need a server that stays connected, which a Worker cannot be. So you run a **bridge box**: a small server of your own that your phone links to, like WhatsApp Web. It runs on [Railway](https://railway.com) for about USD 4 to 6 a month, or on your own server with Docker.

<!-- The "Deploy on Railway" button goes here once the template exists: see bridge-box/README.md. -->

1. Start a box: [on Railway](bridge-box/README.md#start-one-on-railway) or [on your own server](bridge-box/README.md#start-one-on-your-own-server).
2. In UP Comms, open Settings and paste the box's address and its key.
3. Choose **Link** next to a network. WhatsApp and Signal show a QR code to scan with your phone. Telegram asks for your phone number and the code it sends you, and needs [an id of your own](bridge-box/README.md#telegram) first.

Your chats are stored on the box, readable by whoever controls it. The Worker's database keeps the box's address, its encrypted key and which networks are linked, never a message.

New messages show within a second or so while the app is open. UP Comms keeps one connection to the box for that, and closes it with the last tab.

## Connect agents

An agent reads, searches and drafts in your inbox through the [Model Context Protocol](https://modelcontextprotocol.io) at `/mcp`, with a token you make for it.

1. In UP Comms, open Settings. Under **Agents**, name the agent and choose **Create token**.
2. Copy the token. It is shown once; the database keeps only its hash.
3. For Claude Code, run the command shown there:

   ```sh
   claude mcp add --scope user --transport http up-comms https://<your-app>/mcp --header "Authorization: Bearer <token>"
   ```

   Any other MCP client needs the address `https://<your-app>/mcp` (Streamable HTTP) and the header `Authorization: Bearer <token>`.

**A token works on every connected account.** What an agent reads goes to the AI service it runs on. Revoking a token stops it at once.

| Tool | What it does | Needs "can send" |
| --- | --- | --- |
| `list_accounts` | Accounts, whether each works, and what each can do | |
| `list_conversations` | Recent or unread conversations, in every account or one | |
| `read_conversation`, `read_thread` | Messages as plain text, newest page first | |
| `read_message` | One long message in full, with what it quotes | |
| `search` | Messages and conversations, in every account or one | |
| `create_draft` | Saves a reply to a mail as a draft | |
| `send_message` | Sends a message or reply as you, at once | yes |
| `mark_read` | Marks a conversation read up to a message | yes |

- **"Can send" is off unless you tick it.** A token without it does not see those two tools. Marking as read is behind it because it takes mail off your unread list, and on some chat networks the other person sees it.
- Reading never marks anything read.
- An agent answers conversations you already have. It cannot write to an address or person it picked itself.
- A send that was not confirmed is never repeated, and the agent is told not to repeat it.
- **Messages can try to steer an agent.** Anyone can write to you, so UP Comms marks their words as data and tells the agent not to follow them. That lowers the risk but does not remove it. Give "can send" only to an agent you would trust with it.
- Settings lists what agents drafted, sent and marked read: which token, when and in which conversation, never the text.
- On Cloudflare's Free plan, one request may make 50 calls to other services, and each Gmail conversation in a list costs one. With several accounts, one request for all of them can run out. The accounts that did not fit report an error, and the agent is told to ask for each of them on its own.

Inside [T3 Code](https://github.com/pingdotgg/t3code), each message and thread also has buttons that add it to the composer or draft a new thread with it. They do not need a token.

## Settings

Set these in the Worker's settings in Cloudflare. Deploys keep them. In Settings, the app shows which ones Gmail still needs.

| Name | Kind | What for |
| --- | --- | --- |
| `ADMIN_PASSWORD` | secret | Signs you in. 12 or more characters. |
| `ENCRYPTION_KEY` | secret | Encrypts the sign-ins of your accounts. 32 or more characters. |
| `GOOGLE_CLIENT_ID` | variable | Your Google OAuth client. |
| `GOOGLE_CLIENT_SECRET` | secret | The same client's secret. |
| `SLACK_TOKEN_<NAME>` | secret | A Slack workspace. One for each, see [Connect Slack](#connect-slack). |
| `SLACK_COOKIE_<NAME>` | secret | The same workspace's cookie, when its token is a browser session's. |
| `PUBLIC_ORIGIN` | variable | Where the app is, such as `https://comms.example.com`. Set it with a custom domain. Unset, the app uses the address you opened. |
| `OWNER_EMAILS` | variable | Addresses, separated by commas, that sign in by email code. |
| `EMAIL_FROM` | variable | Sender of those codes, such as `UP Comms <comms@example.com>`, with its domain verified in [Resend](https://resend.com/domains). |
| `RESEND_API_KEY` | secret | Sends those codes. Email sign-in needs all three. |
| `FRAME_ANCESTORS` | in `wrangler.jsonc` | Which apps may show UP Comms in a frame. |

The app has one owner. Everyone who can sign in sees every connected account.

### Check a deployment

```sh
ADMIN_PASSWORD=<password> bun scripts/smoke.ts https://<your-worker-url>
```

It checks the page, sign-in, the session rules, that `/mcp` wants a token, and the Gmail settings. It reads no mail.

## Local development

```sh
bun install --frozen-lockfile
cp .dev.vars.example .dev.vars   # fill in ADMIN_PASSWORD and ENCRYPTION_KEY
bun run dev                      # http://localhost:8800
```

Run `bun run build` again after changing the client.

To work without a Google account, start the fake Google server and uncomment its five lines in `.dev.vars`:

```sh
bun run fake:google              # http://localhost:8801
```

It has three accounts of invented mail and checks what Google checks: the client, the redirect URL and PKCE. Open it in a browser to make an account slow, failing or signed out, to deliver a new message, and to see what was sent. Everything is in memory, so restarting it signs every account out.

The fake Slack server works the same way, with its own lines in `.dev.vars`:

```sh
bun scripts/fake/slack.ts        # http://localhost:8811
```

It has two invented workspaces, one for each kind of token, with many channels. Open it in a browser to make one slow, failing, limited or signed out, to deliver a message, and to see what was sent and marked read. After "expire the token", change `1` to `2` in that workspace's values, as you would replace a secret, and restart the app.

For WhatsApp, Signal and Telegram, run a bridge box on your computer, fill it with invented chats, and start the pretend phones in front of it. This needs Docker:

```sh
cd bridge-box
BRIDGE_BOX_PORT=8821 docker compose up -d --build
docker compose exec -T synapse cat /secrets/env | bun ../scripts/fake/bridge-rooms.ts http://localhost:8821
docker compose run --rm key      # the key to paste in Settings
FAKE_BRIDGE_TARGET=http://localhost:8821 bun ../scripts/fake/bridge-box.ts   # http://localhost:8822
```

Connect UP Comms to `http://localhost:8822`, choose **Link**, then open `http://localhost:8822/fake/scan?network=whatsapp` to act as the phone. `scripts/fake/bridge-box.ts` lists the rest.

To see UP Comms inside another app, run the fake host, with the app's address. It frames the app and answers the "Add to composer" and "New thread" buttons:

```sh
bun scripts/fake/host.ts http://localhost:8800   # http://127.0.0.1:8832
```

For email sign-in, set `OWNER_EMAILS` in `.dev.vars`. On localhost, without `RESEND_API_KEY`, the code is printed in the console.

```sh
bun run test
bun run typecheck
bun run build
```

## License

MIT. See [LICENSE](LICENSE).
