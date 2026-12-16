"""Writes Synapse's config from the environment, then starts it.

Everything but the signing key and the media follows from the environment, so a
restart writes the same files again and never changes a key. See ../README.md.
"""

import hashlib
import json
import os
import pathlib
import re
import socket
import subprocess
import sys
import time

SECRETS = pathlib.Path("/secrets/env")
CONFIG = pathlib.Path("/run/synapse")
DATA = pathlib.Path("/data")
OWNER = (991, 991)
PORTS = {"whatsapp": 29318, "telegram": 29317, "signal": 29328}

if SECRETS.exists():
    for line in SECRETS.read_text().splitlines():
        name, separator, value = line.partition("=")
        if separator:
            os.environ.setdefault(name, value)


def secret(name: str) -> str:
    value = os.environ.get(name, "")
    if len(value) < 32:
        sys.exit(f"{name} is missing or shorter than 32 characters.")
    return value


def derive(purpose: str, base: str) -> str:
    """The same value the bridge and Postgres work out from the same secret."""
    return hashlib.sha256(f"{purpose}:{base}".encode()).hexdigest()


domain = os.environ.get("SERVER_NAME", "up-comms.internal")
if not re.fullmatch(r"[a-z0-9.-]{1,200}", domain):
    sys.exit("SERVER_NAME must be a plain lower-case host name.")
owner = f"@owner:{domain}"
only_owner = [{"regex": f"^{re.escape(owner)}$", "exclusive": False}]
synapse_secret = secret("SYNAPSE_SECRET")

CONFIG.mkdir(parents=True, exist_ok=True)
DATA.mkdir(parents=True, exist_ok=True)
registrations = {
    # The app's key. It can act as the box's one user and nobody else. The app
    # names that user on each call: Synapse lets no sender read /sync for itself.
    "up-comms": {
        "id": "up-comms",
        "url": None,
        "as_token": secret("UP_COMMS_KEY"),
        "hs_token": derive("app_hs_token", synapse_secret),
        "sender_localpart": "upcommsapp",
        "rate_limited": False,
        "namespaces": {"users": only_owner},
    }
}
bridges = {}
for network, port in PORTS.items():
    base = secret(f"{network.upper()}_SECRET")
    url = f"http://{os.environ.get(f'{network.upper()}_HOST') or network}:{port}"
    users = [rf"^@{network}bot:{re.escape(domain)}$", rf"^@{network}_.*:{re.escape(domain)}$"]
    registrations[network] = {
        "id": network,
        "url": url,
        "as_token": derive("as_token", base),
        "hs_token": derive("hs_token", base),
        "sender_localpart": f"{network}sender",
        "rate_limited": False,
        "receive_ephemeral": True,
        "de.sorunome.msc2409.push_ephemeral": True,
        "namespaces": {"users": [{"regex": regex, "exclusive": True} for regex in users]},
    }
    # Lets the bridge show what was sent and read on the phone as the owner's own.
    registrations[f"{network}-puppet"] = {
        "id": f"{network}-puppet",
        "url": None,
        "as_token": derive("puppet_token", base),
        "hs_token": derive("puppet_hs_token", base),
        "sender_localpart": f"{network}puppet",
        "rate_limited": False,
        "namespaces": {"users": only_owner},
    }
    bridges[network] = {
        "url": url,
        "secret": derive("provisioning", base),
        "configured": network != "telegram" or bool(os.environ.get("TELEGRAM_API_ID")),
    }

config = {
    "server_name": domain,
    "report_stats": False,
    "pid_file": "/run/synapse/homeserver.pid",
    "signing_key_path": str(DATA / "signing.key"),
    "media_store_path": str(DATA / "media"),
    "log_config": str(CONFIG / "log.yaml"),
    "macaroon_secret_key": derive("macaroon", synapse_secret),
    "form_secret": derive("form", synapse_secret),
    "listeners": [
        {
            "port": 8008,
            "type": "http",
            "tls": False,
            "x_forwarded": True,
            "bind_addresses": ["::"],
            # The client API only. No federation.
            "resources": [{"names": ["client"], "compress": True}],
        }
    ],
    "database": {
        "name": "psycopg2",
        "args": {
            "user": "synapse",
            "password": derive("db_password", synapse_secret),
            "dbname": "synapse",
            "host": os.environ.get("POSTGRES_HOST", "postgres"),
            "cp_min": 1,
            "cp_max": 8,
        },
    },
    "app_service_config_files": [str(CONFIG / f"{name}.yaml") for name in registrations],
    "modules": [
        {"module": "up_comms_box.UpCommsBox", "config": {"owner": owner, "bridges": bridges}}
    ],
    # Nobody signs in here. The app and the bridges use the tokens above.
    "enable_registration": False,
    "allow_guest_access": False,
    "password_config": {"enabled": False},
    "enable_set_displayname": True,
    "federation_domain_whitelist": [],
    "trusted_key_servers": [],
    "allow_public_rooms_without_auth": False,
    "require_auth_for_profile_requests": True,
    "enable_room_list_search": False,
    "user_directory": {"enabled": False},
    "encryption_enabled_by_default_for_room_type": "off",
    "url_preview_enabled": False,
    "presence": {"enabled": False},
    # Counts unread messages. There is no push gateway to send anything to.
    "push": {"enabled": True, "include_content": False},
    "enable_search": True,
    "max_upload_size": "100M",
    "enable_authenticated_media": True,
    # Chats of an unlinked network are left by everyone, then deleted for good.
    "forget_rooms_on_leave": True,
    "forgotten_room_retention_period": "1d",
    "caches": {
        "global_factor": 0.25,
        "expire_caches": True,
        "cache_entry_ttl": "30m",
        # The app asks where things stand now. A kept answer would be out of date.
        "sync_response_cache_duration": "0s",
    },
}
# Requests hold message ids, and a failure can quote more. Warnings only.
log_config = {
    "version": 1,
    "formatters": {"plain": {"format": "%(asctime)s %(levelname)s %(name)s %(message)s"}},
    "handlers": {"console": {"class": "logging.StreamHandler", "formatter": "plain"}},
    "root": {"level": "WARNING", "handlers": ["console"]},
    "disable_existing_loggers": False,
}


def write(name: str, content: object) -> None:
    """JSON is YAML, so no value here needs quoting by hand."""
    path = CONFIG / name
    path.write_text(json.dumps(content))
    path.chmod(0o600)
    os.chown(path, *OWNER)


write("homeserver.yaml", config)
write("log.yaml", log_config)
for name, registration in registrations.items():
    write(f"{name}.yaml", registration)
os.chown(CONFIG, *OWNER)
os.chown(DATA, *OWNER)

for name in list(os.environ):
    if name.endswith("_SECRET") or name == "UP_COMMS_KEY":
        del os.environ[name]

run = ["gosu", "991:991", sys.executable, "-m", "synapse.app.homeserver", "-c", str(CONFIG / "homeserver.yaml")]
# Makes the signing key on the first start, and leaves one that is there alone.
subprocess.run([*run, "--generate-keys"], check=True)

# Compose starts Postgres first. Railway starts everything at once.
while True:
    try:
        socket.create_connection((os.environ.get("POSTGRES_HOST", "postgres"), 5432), timeout=5).close()
        break
    except OSError:
        time.sleep(2)

os.environ["SYNAPSE_CONFIG_PATH"] = str(CONFIG / "homeserver.yaml")
os.execv("/start.py", ["/start.py"])
