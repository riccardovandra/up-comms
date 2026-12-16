#!/bin/sh
# Makes the box's secrets on the first `docker compose up` and puts each
# service's share in its own folder. A secret that exists is never changed: the
# database passwords and the bridges' links depend on it.
set -eu
umask 077
make() { # file
  [ -s "/secrets/all/$1" ] || { head -c 32 /dev/urandom | sha256sum | cut -d' ' -f1 > "/secrets/all/$1.new"; mv "/secrets/all/$1.new" "/secrets/all/$1"; }
}
share() { # service, names
  service=$1; shift
  mkdir -p "/secrets/$service"
  for name in "$@"; do echo "$name=$(cat "/secrets/all/$name")"; done > "/secrets/$service/env.new"
  mv "/secrets/$service/env.new" "/secrets/$service/env"
}
mkdir -p /secrets/all
for name in UP_COMMS_KEY POSTGRES_PASSWORD SYNAPSE_SECRET WHATSAPP_SECRET TELEGRAM_SECRET SIGNAL_SECRET; do make "$name"; done
share postgres POSTGRES_PASSWORD SYNAPSE_SECRET WHATSAPP_SECRET TELEGRAM_SECRET SIGNAL_SECRET
share synapse UP_COMMS_KEY SYNAPSE_SECRET WHATSAPP_SECRET TELEGRAM_SECRET SIGNAL_SECRET
share whatsapp WHATSAPP_SECRET
share telegram TELEGRAM_SECRET
share signal SIGNAL_SECRET
echo "Secrets are ready. Show the key for UP Comms with: docker compose run --rm key"
