# Bridge box

A small server of your own that brings WhatsApp, Signal and Telegram into [UP Comms](../README.md). Your phone links to it the way it links to WhatsApp Web. Gmail and Slack work without it.

## Read this first

- **WhatsApp, Signal and Telegram do not offer this and do not support it.** It works through unofficial clients made by the [mautrix](https://github.com/mautrix) project.
- **Meta's terms forbid unofficial WhatsApp clients.** Telegram says it watches accounts that use unofficial ones more closely.
- **Your account could be restricted or banned.** A spare number is safer for a first try.
- It can stop working whenever one of the three changes something, until the bridge is updated.
- **Linking a real phone has not been tested yet.** Real WhatsApp and Signal QR codes appear. The rest was tested with pretend phones.

## What it is

| Part | What it does | Reachable from the internet |
| --- | --- | --- |
| [Synapse](https://github.com/element-hq/synapse), a chat server for the open [Matrix](https://matrix.org) network | Holds the chats. UP Comms talks to it. | Yes, over HTTPS, with the key only |
| One bridge for each network | Links to your phone, passes messages on | No |
| Postgres, a database | Stores the chats and the links to your phones | No |

It needs about 400 MB of memory, and less than 1 GB of disk to begin with. Pictures and files people send you add to that.

**The box holds your messages, readable by whoever controls it.** The networks encrypt messages up to the box, and the box has to open them to show them to you. Matrix's own encryption between the bridges and Synapse is off: it would protect nothing here, since its keys would be on the same box. Run it on a server or account only you control.

One person uses a box. Nobody can sign up or sign in with a password, guests are refused, and it does not talk to other Matrix servers.

## Start one on Railway

[Railway](https://railway.com) is a hosting service that runs it for you. You need its Hobby plan: USD 5 a month, which includes the first USD 5 of use. The box uses an estimated USD 4 to 6 a month at the prices of December 2026, mostly for memory. Railway's Free plan is too small for it.

<!-- The one-click button goes here once the template exists. See "Publish the Railway template" below. -->

You need Git, [Bun](https://bun.sh) and the [Railway CLI](https://docs.railway.com/cli), Railway's terminal program. Sign in with `railway login`, then:

```sh
git clone https://github.com/riccardovandra/up-comms
cd up-comms/bridge-box
railway init --name up-comms-bridge-box
bun railway.ts
```

`bun railway.ts` creates the five parts and their secrets. The box is ready about two minutes later. In your Railway project, open the **synapse** service:

- **Settings**, under Networking, shows its address. It ends in `.up.railway.app`.
- **Variables** holds its key, `UP_COMMS_KEY`.

Then [connect it](#connect-it-to-up-comms).

## Start one on your own server

You need Git, Docker Engine 26 or newer with Compose, and a domain name for the box.

```sh
git clone https://github.com/riccardovandra/up-comms
cd up-comms/bridge-box
docker compose up -d --build
docker compose run --rm key
```

The last command prints the key for UP Comms.

The box listens on `127.0.0.1:8008`, for that server only. UP Comms runs on Cloudflare, so it has to reach the box from the internet, and it refuses an address without HTTPS. Put a web server in front that adds HTTPS. With [Caddy](https://caddyserver.com), this is the whole config, with your own domain name:

```
bridge.example.com {
  reverse_proxy 127.0.0.1:8008
}
```

A [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/) to `http://localhost:8008` is the other way, and needs no open port. Neither has been tested with the box.

To use another port, copy `.env.example` to `.env` and set `BRIDGE_BOX_PORT` there. Then run `docker compose up -d` again.

Open `https://<your address>/health` to check it. It answers `OK`. Then [connect it](#connect-it-to-up-comms).

## Connect it to UP Comms

1. In UP Comms, open **Settings**, then **WhatsApp, Signal and Telegram**.
2. Paste the box's address and its key, and choose **Connect**.
3. Next to a network, choose **Link**.
   - **WhatsApp**: on the phone, Settings, Linked devices, Link a device. Scan the code. You can also link with the phone number: UP Comms then shows a code to type on the phone.
   - **Signal**: on the phone, Settings, Linked devices, link a new device. Scan the code.
   - **Telegram**: [set it up](#telegram) first. Then type the phone number, the code Telegram sends you, and your password if you set one.

Chats arrive over the next minutes, with the most recent messages. Older ones stay on your phone.

### Telegram

Telegram wants every app to have its own id, so you get one for yourself. It is free.

1. Open [my.telegram.org](https://my.telegram.org) and sign in with your phone number. The code arrives in Telegram, not by SMS.
2. Choose **API development tools**.
3. Fill in a title and a short name of your choice, and pick **Desktop**. The URL can stay empty.
4. Copy **App api_id** (a number) and **App api_hash** (32 letters and digits). Keep the hash to yourself: Telegram does not let you replace it.
5. Give both to the box:
   - Railway: in the **telegram** service, under Variables, fill in `TELEGRAM_API_ID` and `TELEGRAM_API_HASH`, and deploy the change. If UP Comms still says they are missing, redeploy the **synapse** service.
   - Your own server: copy `.env.example` to `.env` if you have not yet, fill in both there, then run `docker compose up -d`.

WhatsApp and Signal work without this.

## Good to know

- **The phone stays in charge.** WhatsApp ends the link when the phone has been offline for about two weeks. You can end a link on the phone at any time, under Linked devices. UP Comms then says so, keeps the chats it has, and offers **Link again**.
- **Unlink** in UP Comms removes that network's chats from the box. They stay on your phone.
- **Disconnect** only makes UP Comms forget the box. Your phones stay linked to it until you unlink them.
- Reading a chat in UP Comms marks it as read on your phone too, and the sender sees that if read receipts are on.
- Chats you muted on the phone show no unread count.
- Pictures show in UP Comms. Other files show as a line of text. Calls and stories do not come in.

## Look after it

**Change the key.** The old one stops working at once. Then paste the new one into UP Comms.

- Railway: set `UP_COMMS_KEY` in the **synapse** service to a new random value of 32 or more characters, such as from `openssl rand -hex 32`.
- Your own server:

  ```sh
  docker compose run --rm --entrypoint rm setup /secrets/all/UP_COMMS_KEY
  docker compose up -d --force-recreate synapse
  docker compose run --rm key
  ```

**Leave the other secrets alone.** The databases and the links to your phones depend on them. Setting up again never changes them.

**Update.** Run `git pull`, then `docker compose up -d --build` or `bun railway.ts`. The versions are fixed in the Dockerfiles, so an update is always a change you choose. Networks stop accepting old clients, so look for one every month or two.

**Back up.** On your own server, stop the box and copy its three volumes together: `up-comms-bridge-box_postgres`, `up-comms-bridge-box_synapse` and `up-comms-bridge-box_secrets`. On Railway, set a backup schedule for the volumes of **postgres** and **synapse**, in each service's **Backups** tab. Whoever has a backup can read your chats and act as your linked device.

**Remove it.** Unlink each network in UP Comms first, so nothing stays on your phone's list of devices. Then delete the Railway project, or on your own server run `docker compose down --volumes`, which deletes every chat on the box.

**When something does not work**, look at the logs: `docker compose logs`, or each service's logs on Railway. They hold warnings only, since more detail would write QR codes and phone numbers.

## How it is put together

- Six random secrets are made once per box. Every token and database password follows from one of them, so each container works out its own config when it starts and no files are shared. Railway cannot share a volume between services.
- Only Synapse and Postgres have a volume. Synapse keeps its signing key and the media there.
- UP Comms links phones through the bridges' own linking API. `synapse/up_comms_box.py` passes on the few calls that needs, for the key only. The bridges also have a chat bot for this, but login codes sent to it would be stored as messages, and its answers are text for people.
- `bridge/start.sh` and `synapse/start.py` hold every setting that differs from the defaults.

To work on UP Comms without a phone, see `scripts/fake/bridge-rooms.ts` and `scripts/fake/bridge-box.ts`.

### Publish the Railway template

For the maintainer, once this repository is public. It gives the README its "Deploy on Railway" button. Not done or tested yet.

1. Start a new box to copy from, in a new clone, so the folder of your own box stays connected to it. **Never use a box that is linked to a phone.**

   ```sh
   git clone https://github.com/riccardovandra/up-comms up-comms-template
   cd up-comms-template/bridge-box
   railway init --name up-comms-template
   bun railway.ts
   railway templates create
   ```

2. Open the new template on [your Templates page](https://railway.com/workspace/templates) and choose **Edit**. In **each of the five services**:
   - Source: `https://github.com/riccardovandra/up-comms`
   - Root directory: `/bridge-box`
   - Dockerfile path, counted from the root directory: `postgres/Dockerfile`, `synapse/Dockerfile`, `bridge/whatsapp.Dockerfile`, `bridge/telegram.Dockerfile` or `bridge/signal.Dockerfile`. If there is no such field, add it as the variable `RAILWAY_DOCKERFILE_PATH`.
3. Replace the value of these six variables with `${{secret(64, "abcdef0123456789")}}`, so that every new box makes its own. **Check that no real value is left.**
   - postgres: `POSTGRES_PASSWORD`
   - synapse: `UP_COMMS_KEY` and `SYNAPSE_SECRET`
   - whatsapp: `WHATSAPP_SECRET`
   - telegram: `TELEGRAM_SECRET`
   - signal: `SIGNAL_SECRET`
4. Mark `TELEGRAM_API_ID` and `TELEGRAM_API_HASH` in telegram as optional. Leave every other variable as it is.
5. Check that these came along: the volume `/var/lib/postgresql` in postgres, the volume `/data` and the health check `/health` in synapse, and a public address on port 8008 in synapse only. Save.
6. Open the template's link, deploy it, and connect UP Comms to it. When that works, delete both test projects.
7. Put this in place of the comment in this file and in the main README, with the code at the end of the template's link instead of `CODE`:

   ```md
   [![Deploy on Railway](https://railway.com/button.svg)](https://railway.com/new/template/CODE?utm_medium=integration&utm_source=button&utm_campaign=up-comms)
   ```
