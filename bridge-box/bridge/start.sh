#!/bin/sh
# Writes one bridge's config and starts it. The same script runs in all three
# bridge images; NETWORK says which one this is. Everything here follows from
# the environment, so a restart writes the same file again. What must last, such
# as the linked account, is in Postgres.
set -eu
if [ -f /secrets/env ]; then . /secrets/env; fi

case $NETWORK in
  whatsapp) port=29318 secret=${WHATSAPP_SECRET:-} ;;
  telegram) port=29317 secret=${TELEGRAM_SECRET:-} ;;
  signal) port=29328 secret=${SIGNAL_SECRET:-} ;;
  *) echo "Unknown NETWORK" >&2; exit 1 ;;
esac
[ ${#secret} -ge 32 ] || { echo "This bridge's secret is missing or shorter than 32 characters." >&2; exit 1; }
# Synapse and Postgres work out the same values from the same secret.
derive() { printf '%s:%s' "$1" "$secret" | sha256sum | cut -d' ' -f1; }

if [ "$NETWORK" = telegram ]; then
  if [ -z "${TELEGRAM_API_ID:-}" ] || [ -z "${TELEGRAM_API_HASH:-}" ]; then
    echo "Telegram is off: TELEGRAM_API_ID and TELEGRAM_API_HASH are not set."
    exec sleep infinity
  fi
  # They go into a config file below, so nothing but an id and a hash may pass.
  case $TELEGRAM_API_ID in *[!0-9]*) echo "TELEGRAM_API_ID must be a number." >&2; exit 1 ;; esac
  case $TELEGRAM_API_HASH in *[!0-9a-f]*) echo "TELEGRAM_API_HASH must be lower-case hex." >&2; exit 1 ;; esac
fi

domain=${SERVER_NAME:-up-comms.internal}
homeserver=${SYNAPSE_URL:-http://synapse:8008}
umask 077
mkdir -p /run/bridge
cd /run/bridge

# Only what differs from the bridge's own defaults, which it fills in itself.
cat > config.yaml <<EOF
homeserver:
  address: $homeserver
  domain: $domain
appservice:
  address: http://$NETWORK:$port
  hostname: "[::]"
  port: $port
  id: $NETWORK
  bot: {username: ${NETWORK}bot, displayname: remove, avatar: remove}
  as_token: $(derive as_token)
  hs_token: $(derive hs_token)
  username_template: "${NETWORK}_{{.}}"
database:
  type: postgres
  uri: postgres://$NETWORK:$(derive db_password)@${POSTGRES_HOST:-postgres}:5432/$NETWORK?sslmode=disable
  max_open_conns: 5
  max_idle_conns: 1
bridge:
  personal_filtering_spaces: false
  private_chat_portal_meta: true
  bridge_status_notices: none
  # Nobody but the box's one user may use the bridge.
  permissions: {"@owner:$domain": user}
  relay: {enabled: false}
  # Unlinking in UP Comms removes that network's chats from the box. A phone that
  # ends the link itself does not: the chats are there when it is linked again.
  cleanup_on_logout:
    enabled: true
    manual: {private: delete, relayed: delete, shared_no_users: delete, shared_has_users: delete}
    bad_credentials: {private: nothing, relayed: nothing, shared_no_users: nothing, shared_has_users: nothing}
matrix:
  # UP Comms reads these to say when a reply did not reach the network.
  message_status_events: true
  message_error_notices: false
  federate_rooms: false
provisioning:
  # Reachable only through the gateway in Synapse (synapse/up_comms_box.py).
  shared_secret: $(derive provisioning)
  allow_matrix_auth: false
  fail_on_webauthn: true
backfill:
  enabled: true
  max_initial_messages: 50
double_puppet:
  servers: {}
  # Lets the bridge act as the box's user: what was sent or read on the phone
  # shows as sent or read here.
  secrets: {"$domain": "as_token:$(derive puppet_token)"}
encryption: {allow: false, default: false, require: false, pickle_key: $(derive pickle_key)}
logging:
  # Lower levels write QR codes and phone numbers.
  min_level: warn
  writers: [{type: stdout, format: json}]
network:
EOF

case $NETWORK in
  whatsapp) cat >> config.yaml <<'EOF'
  os_name: UP Comms
  displayname_template: '{{or .FullName .BusinessName .PushName .Phone .RedactedPhone "Unknown"}}'
  call_start_notices: false
  enable_status_broadcast: false
  history_sync: {max_initial_conversations: 100}
EOF
  ;;
  telegram) cat >> config.yaml <<EOF
  api_id: $TELEGRAM_API_ID
  api_hash: $TELEGRAM_API_HASH
  device_info: {device_model: UP Comms}
  contact_names: true
  sync: {create_limit: 50}
EOF
  ;;
  signal) cat >> config.yaml <<'EOF'
  device_name: UP Comms
  displayname_template: '{{or .Nickname .ContactName .ProfileName .PhoneNumber "Unknown"}}'
EOF
  ;;
esac

# On a first start Synapse takes longer than the bridge would wait for it.
until curl -fsS -m 5 -o /dev/null "$homeserver/health" 2>/dev/null; do sleep 2; done

chown -R 1337:1337 /run/bridge
unset WHATSAPP_SECRET TELEGRAM_SECRET SIGNAL_SECRET TELEGRAM_API_ID TELEGRAM_API_HASH secret
exec su-exec 1337:1337 "/usr/bin/mautrix-$NETWORK" --no-update -c /run/bridge/config.yaml
