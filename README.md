# UP Comms

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/riccardovandra/up-comms)

One inbox for your mail and chat, on your own Cloudflare account. One Cloudflare Worker serves the web app and its API. Today it connects Gmail. Slack, WhatsApp, Telegram, Signal and tools for agents are planned.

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

## Settings

Set these in the Worker's settings in Cloudflare. Deploys keep them. In Settings, the app shows which ones Gmail still needs.

| Name | Kind | What for |
| --- | --- | --- |
| `ADMIN_PASSWORD` | secret | Signs you in. 12 or more characters. |
| `ENCRYPTION_KEY` | secret | Encrypts the sign-ins of your accounts. 32 or more characters. |
| `GOOGLE_CLIENT_ID` | variable | Your Google OAuth client. |
| `GOOGLE_CLIENT_SECRET` | secret | The same client's secret. |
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

It checks the page, sign-in, the session rules and the Gmail settings. It reads no mail.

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

For email sign-in, set `OWNER_EMAILS` in `.dev.vars`. On localhost, without `RESEND_API_KEY`, the code is printed in the console.

```sh
bun run test
bun run typecheck
bun run build
```

## License

MIT. See [LICENSE](LICENSE).
