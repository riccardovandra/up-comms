# UP Comms

UP Comms puts your mail and chat in one inbox: Gmail, Slack, WhatsApp, Signal and Telegram. You run it yourself, for one person, on your own Cloudflare account. AI agents can read, search and draft in it too, if you let them.

**What it is like to use.** You open a web page and sign in with a password. On the left is one list of conversations from all your accounts, unread first. On the right is the one you opened, where you read and answer. You can search, save a mail reply as a draft, or look at one account at a time. You connect accounts on a Settings page. You cannot start a new conversation or download attachments yet.

**What it costs.**

| Part | Needed for | Price, December 2026 |
| --- | --- | --- |
| [Cloudflare](https://dash.cloudflare.com/sign-up) | Everything | USD 0. It uses only services that are in the [Free plan](https://developers.cloudflare.com/workers/platform/limits/). Cloudflare may still ask for a payment card, [see below](#before-you-start). |
| A server of your own, called the bridge box | WhatsApp, Signal and Telegram only | About USD 5 to 6 a month on [Railway](https://railway.com), or nothing extra on a server you already have. |

**What is unofficial and risky.**

- **WhatsApp, Signal and Telegram** do not offer this and do not support it. Meta's terms forbid unofficial WhatsApp clients. Your account could be restricted or banned.
- **Slack** has an official way and an unofficial one, which uses your browser's sign-in. The unofficial one may break Slack's terms or your employer's rules.
- **Gmail** goes through Google's own interface for apps.

**Where your messages are.** Mail and Slack messages are read live each time you look. UP Comms keeps your accounts and their encrypted sign-ins in its database, never a message. WhatsApp, Signal and Telegram chats are stored on your bridge box.

## Deploy

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/riccardovandra/up-comms)

Use the button, or a terminal. Both give you one Cloudflare Worker (a program Cloudflare runs for you) that serves the page, and a D1 database.

### Before you start

- **Choose an admin password** of 12 or more characters. With a shorter one you cannot sign in.
- **Make an encryption key**: 32 or more random characters, for example from `openssl rand -base64 32`. It encrypts the sign-ins of the accounts you connect. Keep a copy: if it changes, you have to connect every account again.
- **Cloudflare may ask for a payment card.** The deploy also creates a storage bucket in Cloudflare R2, which is free at this size but may need a card on your account. Nothing uses the bucket yet. Without a card, deploy from a terminal and delete the `r2_buckets` line from `wrangler.jsonc` first.

### With the button

Cloudflare copies this repository to your GitHub or GitLab account and asks for names, the password (`ADMIN_PASSWORD`) and the key (`ENCRYPTION_KEY`). Leave the build and deploy commands as they are. It then builds the app and creates the database.

**The button has not been pressed in testing.** The repository follows [Cloudflare's rules for it](https://developers.cloudflare.com/workers/platform/deploy-buttons/), and the deploy command it runs was tested on its own. If the deploy stops because it is not allowed to use D1, look up the name of its API token in the Worker's **Settings**, **Build**. Give that token the permission **D1: Edit** under **My Profile**, **API Tokens**, and run the deploy again.

### From a terminal

You need [Bun](https://bun.sh), [Node.js](https://nodejs.org) 24 and Git. On Windows, use [WSL](https://learn.microsoft.com/windows/wsl/install).

```sh
git clone https://github.com/riccardovandra/up-comms
cd up-comms
bun install --frozen-lockfile
bunx wrangler login
bun run deploy
```

Wrangler is Cloudflare's terminal program. `login` opens Cloudflare in your browser. The first deploy prints `Couldn't find a D1 DB` as an error and goes on. This is expected: that deploy creates the database.

Then set the password. The command asks for it:

```sh
bunx wrangler secret put ADMIN_PASSWORD
```

And the key, in the same way:

```sh
bunx wrangler secret put ENCRYPTION_KEY
```

### Open it

The deploy ends with your app's address, such as `https://up-comms.<your-subdomain>.workers.dev`. Open it, sign in with the password, and go to Settings to connect your accounts.

To check the deployment from a terminal, in the folder you cloned:

```sh
ADMIN_PASSWORD=<password> bun scripts/smoke.ts https://<your-app>
```

It checks the page, sign-in, that nothing is open without a sign-in, and the Gmail settings. It reads no mail.

**To use your own domain**, add it to the Worker in Cloudflare under **Settings**, **Domains & Routes**, and set the variable `PUBLIC_ORIGIN` to it, such as `https://comms.example.com`. Do this before you connect Gmail, since Google has to know the address.

### Update or remove it

From a terminal, in the folder you cloned:

```sh
git pull
bun install --frozen-lockfile
bun run deploy
```

If you used the button, clone **your copy** of the repository and bring in the new version. The first line is needed only once.

```sh
git remote add upstream https://github.com/riccardovandra/up-comms
git fetch upstream
git checkout upstream/main -- . ':!wrangler.jsonc'
git diff HEAD upstream/main -- wrangler.jsonc
```

The last command shows what differs in `wrangler.jsonc`, which holds your own names and database id. Keep those, and copy any other new line by hand. Then commit and push, and Cloudflare deploys it:

```sh
git commit -am "Update UP Comms"
git push
```

To remove it, with the names you chose if you changed them:

```sh
bunx wrangler delete
bunx wrangler d1 delete up-comms
bunx wrangler r2 bucket delete up-comms-media
```

## Connect Gmail

Google gives access to Gmail only to apps it knows, so you register your copy with Google once, as an "OAuth client". It is free. These steps follow Google's documentation of December 2026. The app's side was tested against an imitation of Google.

First decide which kind you need. You cannot switch to or from Personal later.

| Kind | Connects | Good to know |
| --- | --- | --- |
| **Personal** | Only the Google account you create it with | The simplest. No warnings, no expiry. |
| **Internal** | Every account in your own Google Workspace | No warnings, no expiry. The project has to belong to your Workspace. |
| **External** | Any account you add | Google shows a warning that the app is not verified. You can pass it for your own accounts. |

1. In UP Comms, open Settings and copy the redirect URL under **Gmail**. It ends in `/api/google/callback`.
2. Create the client. Its type is always **Web application**, and the URL you copied goes under **Authorized redirect URIs**.
   - **Personal**: open Google's [Personal mode page](https://console.cloud.google.com/auth/overview/personal), which does it in one step.
   - **Internal** or **External**: in the [Google Cloud console](https://console.cloud.google.com/auth/overview), create a project, choose **Get started** and pick the kind under **Audience**. Then create the client under **Clients**. For External, also choose **Publish app** under **Audience**. If you leave it in "Testing", Google ends every sign-in after 7 days.
3. Copy the client ID and the client secret. Google shows the secret only once.
4. In the same project, [enable the Gmail API](https://console.cloud.google.com/apis/library/gmail.googleapis.com).
5. In Cloudflare, open your Worker, then **Settings**, **Variables and Secrets**. Add the variable `GOOGLE_CLIENT_ID` and the secret `GOOGLE_CLIENT_SECRET`.
6. In UP Comms, open Settings and choose **Connect Gmail**. Repeat for more accounts.

A company's Google Workspace can block apps like this. Then its admin has to allow it.

UP Comms asks Google for `gmail.modify`: read, send, save drafts and mark as read. It never deletes mail.

Remote images in mail stay blocked until you ask for them, so a sender cannot tell that you opened it.

## Connect Slack

A workspace is connected by a token: a long password that lets UP Comms act as you there. You save it as a secret on your Worker. Choose a short name for the workspace, such as `ACME`, and put it at the end of the secret's name. Letters, digits and `_` work. For more workspaces, add more names.

| Token | Secrets | How long it lasts |
| --- | --- | --- |
| User token of a Slack app (`xoxp-`) | `SLACK_TOKEN_ACME` | Until you remove the app |
| Browser session (`xoxc-`) with its cookie (`xoxd-`) | `SLACK_TOKEN_ACME` and `SLACK_COOKIE_ACME` | Until you sign out of Slack in that browser |

Get the token first, as described below. Then add it in Cloudflare, under your Worker's **Settings**, **Variables and Secrets**, with the type **Secret**. Or from a terminal, in the folder you cloned:

```sh
bunx wrangler secret put SLACK_TOKEN_ACME
bunx wrangler secret put SLACK_COOKIE_ACME
```

The second one is only for a browser session.

Then open Settings in UP Comms: each workspace shows its name once Slack accepts the token.

**When a token ends**, the workspace shows "Needs a new token" and names the secret. Set that secret again under the same name, and the workspace comes back on its own.

### User token

1. At [api.slack.com/apps](https://api.slack.com/apps), choose **Create New App**, then the option to use a manifest. Pick the workspace, paste this, and choose **Next** and **Create**:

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

2. Open **OAuth & Permissions** and install the app to the workspace. Some workspaces ask an admin to approve it.
3. On the same page, copy the **User OAuth Token**. It starts with `xoxp-`.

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

**Read this before you link an account.** These networks do not offer this and do not support it. Meta's terms forbid unofficial WhatsApp clients. Your account could be restricted or banned. A spare number is safer for a first try.

These networks need a server that stays connected, which a Worker cannot be. So you run a **bridge box**: a small server of your own that your phone links to, like WhatsApp Web. It runs on [Railway](https://railway.com), a paid hosting service, or on your own server with Docker.

<!-- The "Deploy on Railway" button goes here once the template exists: see bridge-box/README.md. -->

1. Start a box: [on Railway](bridge-box/README.md#start-one-on-railway) or [on your own server](bridge-box/README.md#start-one-on-your-own-server).
2. In UP Comms, open Settings and paste the box's address and its key.
3. Choose **Link** next to a network. WhatsApp and Signal show a QR code to scan with your phone. Telegram asks for your phone number and the code it sends you, and needs [an id of your own](bridge-box/README.md#telegram) first.

Your chats are stored on the box, readable by whoever controls it. The Worker's database keeps the box's address, its encrypted key and which networks are linked, never a message.

**Linking a real phone has not been tested yet.** Real WhatsApp and Signal QR codes appear, and the rest was tested with pretend phones and invented chats.

New messages show within a second or so while the app is open.

## Focus mode

The crossed-out eye above the list hides everything: conversations, names and unread counts, until you choose **Turn off focus mode**. It survives a reload and covers every tab of the same browser. Another browser or device, and the app inside T3 Code, each have their own switch. Agents keep working while it is on.

## Connect agents

An agent is an AI assistant that can use tools, such as Claude Code. It reads, searches and drafts in your inbox through the [Model Context Protocol](https://modelcontextprotocol.io) (MCP), the usual way to give agents tools. Each agent gets a token you make for it.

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

### Inside another app

UP Comms can run in a frame inside another app, such as [T3 Code](https://github.com/pingdotgg/t3code), an app for working with coding agents. If that app supports it, each message and thread has buttons that hand it to an agent there. They do not need a token. `FRAME_ANCESTORS` in `wrangler.jsonc` lists the addresses allowed to show UP Comms, and `src/shared/embed.ts` describes the messages the two exchange.

## Settings

Set these in Cloudflare, under your Worker's **Settings**, **Variables and Secrets**. Deploys keep them. Only the first two are needed to start.

| Name | Kind | What for |
| --- | --- | --- |
| `ADMIN_PASSWORD` | secret | Signs you in. 12 or more characters. |
| `ENCRYPTION_KEY` | secret | Encrypts the sign-ins of your accounts. 32 or more characters. |
| `GOOGLE_CLIENT_ID` | variable | Your Google OAuth client, see [Connect Gmail](#connect-gmail). |
| `GOOGLE_CLIENT_SECRET` | secret | The same client's secret. |
| `SLACK_TOKEN_<NAME>` | secret | A Slack workspace. One for each, see [Connect Slack](#connect-slack). |
| `SLACK_COOKIE_<NAME>` | secret | The same workspace's cookie, when its token is a browser session's. |
| `PUBLIC_ORIGIN` | variable | Your own domain, such as `https://comms.example.com`. Unset, the app uses the address you opened. |
| `OWNER_EMAILS` | variable | Your addresses, separated by commas, to sign in by a code sent by email. |
| `EMAIL_FROM` | variable | Sender of those codes, such as `UP Comms <comms@example.com>`. Its domain has to be verified in [Resend](https://resend.com/domains), an email service. |
| `RESEND_API_KEY` | secret | Your Resend key. Email sign-in needs all three. |
| `FRAME_ANCESTORS` | in `wrangler.jsonc` | Which apps may show UP Comms in a frame. |

The app has one owner. Everyone who can sign in sees every connected account.

## Local development

You need [Bun](https://bun.sh) and [Node.js](https://nodejs.org) 24. Nothing here needs a real account.

```sh
bun install --frozen-lockfile
cp .dev.vars.example .dev.vars
```

Fill in `ADMIN_PASSWORD` and `ENCRYPTION_KEY` in `.dev.vars`, then start the app on `http://localhost:8800`:

```sh
bun run dev
```

Run `bun run build` again after changing the client. Restart `bun run dev` after changing `.dev.vars`.

### Pretend accounts

These hold invented mail and chats, in memory, so a restart brings them back to the start. Each keeps running, so give it its own terminal. Open its address in a browser to make an account slow, failing or signed out, to deliver a message, and to see what was sent.

| Command | Address | What it is |
| --- | --- | --- |
| `bun run fake:google` | `http://localhost:8801` | Google, with three Gmail accounts |
| `bun scripts/fake/slack.ts` | `http://localhost:8811` | Slack, with a workspace for each kind of token |
| `bun scripts/fake/host.ts http://localhost:8800` | `http://127.0.0.1:8832` | Another app that shows UP Comms in a frame and answers its "Add to composer" and "New thread" buttons |

For Google and Slack, also uncomment their lines in `.dev.vars`, and restart the app. After "expire the token" in the pretend Slack, change `1` to `2` in that workspace's values there, as you would replace a secret, and restart the app again.

For WhatsApp, Signal and Telegram, run a bridge box on your computer and fill it with invented chats. This needs Docker. Do not do this on a computer that runs your real box: it would be the same one.

```sh
cd bridge-box
BRIDGE_BOX_PORT=8821 TELEGRAM_API_ID=1 docker compose up -d --build
docker compose exec -T synapse cat /secrets/env | bun ../scripts/fake/bridge-rooms.ts http://localhost:8821
docker compose run --rm key
```

The last command prints the box's key. The made-up `TELEGRAM_API_ID` only makes the box offer Telegram. Then start the pretend phones, which keep running:

```sh
FAKE_BRIDGE_TARGET=http://localhost:8821 bun ../scripts/fake/bridge-box.ts
```

1. In UP Comms, open Settings and connect the box `http://localhost:8822` with that key.
2. For WhatsApp or Signal, choose **Link**, then open `http://localhost:8822/fake/scan?network=whatsapp` (or `signal`) to act as the phone.
3. For Telegram, choose **Link** and type any number that starts with `+`, then the code `12345`, then the password `fixture`.

`docker compose down --volumes` in the same folder removes the box and its chats. `scripts/fake/bridge-box.ts` lists what else the phones can do.

To try email sign-in, set `OWNER_EMAILS` in `.dev.vars`. Without `RESEND_API_KEY`, the code is printed where `bun run dev` runs.

### Checks

```sh
bun run test
bun run typecheck
bun run build
```

## License

MIT. See [LICENSE](LICENSE).
