#!/bin/sh
# Works out each service's database password from that service's secret, then
# starts the official image's entrypoint. See ../README.md for the secrets.
set -eu
if [ -f /secrets/env ]; then . /secrets/env; fi

password() { # the secret of one service
  [ ${#1} -ge 32 ] || { echo "A service secret is missing or shorter than 32 characters." >&2; exit 1; }
  printf 'db_password:%s' "$1" | sha256sum | cut -d' ' -f1
}
DB_PASSWORD_synapse=$(password "${SYNAPSE_SECRET:-}")
DB_PASSWORD_whatsapp=$(password "${WHATSAPP_SECRET:-}")
DB_PASSWORD_telegram=$(password "${TELEGRAM_SECRET:-}")
DB_PASSWORD_signal=$(password "${SIGNAL_SECRET:-}")
export DB_PASSWORD_synapse DB_PASSWORD_whatsapp DB_PASSWORD_telegram DB_PASSWORD_signal
export POSTGRES_PASSWORD
unset SYNAPSE_SECRET WHATSAPP_SECRET TELEGRAM_SECRET SIGNAL_SECRET

# A few connections and small buffers: this holds one person's chats.
exec docker-entrypoint.sh postgres \
  -c shared_buffers=48MB -c max_connections=40 -c work_mem=2MB \
  -c maintenance_work_mem=32MB -c max_parallel_workers=0 -c jit=off "$@"
