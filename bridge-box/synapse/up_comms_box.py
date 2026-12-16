"""The bridge box's own Synapse module.

Two things Synapse does not do by itself:

* It is the one way from outside to a bridge. The bridges' provisioning API,
  which links and unlinks accounts, has no public address. This module checks
  the app's key, lets only the calls in ALLOWED through, and adds the bridge's
  own secret, which never leaves the box.
* It takes Synapse's admin API off the public listener. The box has no admin.
"""

import json
import logging
import re
from io import BytesIO
from urllib.parse import quote, unquote, urlencode

from twisted.internet import reactor
from twisted.web.http_headers import Headers

from synapse.http.client import read_body_with_max_size
from synapse.module_api import (
    DirectServeJsonResource,
    ModuleApi,
    make_deferred_yieldable,
    parse_json_object_from_request,
    run_in_background,
)
from synapse.module_api.errors import Codes, SynapseError

logger = logging.getLogger(__name__)

BOX_VERSION = 1
PREFIX = "/_synapse/client/up_comms/v1/"
APP_SERVICE_ID = "up-comms"

# Method and path under the bridge's /_matrix/provision/v3/. Nothing else passes.
ID = r"[A-Za-z0-9._~@:+%-]{1,200}"
ALLOWED = [
    ("GET", re.compile(r"whoami")),
    ("POST", re.compile(r"login/start/(qr|phone)")),
    ("POST", re.compile(rf"login/step/{ID}/{ID}/(user_input|display_and_wait)")),
    ("POST", re.compile(rf"login/cancel/{ID}")),
    ("POST", re.compile(rf"logout/{ID}")),
]
ALLOWED_QUERY = ("login_id", "txn_id")

MAX_ANSWER = 256 * 1024
TIMEOUT_S = 45
# A waiting step answers when the phone has scanned or the code changes, which
# can take a minute. The app asks again instead of holding one long request.
WAIT_S = 20


class Waited(Exception):
    pass


class NothingHere(DirectServeJsonResource):
    isLeaf = True

    async def _async_render(self, request):
        raise SynapseError(404, "Not available on this server", Codes.UNRECOGNIZED)


class Gateway(DirectServeJsonResource):
    isLeaf = True

    def __init__(self, api: ModuleApi, config: dict):
        super().__init__()
        self._api = api
        self._owner = config["owner"]
        self._bridges = config["bridges"]

    async def _async_render(self, request):
        requester = await self._api.get_user_by_req(request)
        # The bridges' own tokens can act as the owner too, so check which it is.
        if requester.app_service_id != APP_SERVICE_ID:
            raise SynapseError(403, "This key is not the app's", Codes.FORBIDDEN)

        method = request.method.decode("ascii")
        path = request.path.decode("ascii", "replace")
        if not path.startswith(PREFIX):
            raise SynapseError(404, "Unknown path", Codes.UNRECOGNIZED)
        rest = path[len(PREFIX) :]
        # Asked for first, and before the app knows whose name to act in.
        if rest == "box" and method == "GET":
            return 200, {
                "version": BOX_VERSION,
                "user_id": self._owner,
                "bridges": [
                    {"network": network, "configured": bridge["configured"]}
                    for network, bridge in self._bridges.items()
                ],
            }

        _, _, after = rest.partition("bridges/")
        network, _, call = after.partition("/")
        bridge = self._bridges.get(network)
        if (
            not rest.startswith("bridges/")
            or bridge is None
            # A path that decodes to another one could reach a call not listed.
            or unquote(call).count("/") != call.count("/")
            or ".." in unquote(call)
            or not any(
                method == allowed and pattern.fullmatch(call)
                for allowed, pattern in ALLOWED
            )
        ):
            raise SynapseError(404, "Unknown path", Codes.UNRECOGNIZED)
        if not bridge["configured"]:
            raise SynapseError(409, "This bridge is not set up", "UP_COMMS_NOT_CONFIGURED")
        return await self._forward(request, method, bridge, call)

    async def _forward(self, request, method: str, bridge: dict, call: str):
        query = {"user_id": self._owner}
        for name in ALLOWED_QUERY:
            values = request.args.get(name.encode("ascii"))
            if values:
                query[name] = values[0].decode("utf-8", "replace")
        data = None
        if method == "POST":
            body = parse_json_object_from_request(request, allow_empty_body=True)
            data = json.dumps(body).encode("utf-8")
        uri = f"{bridge['url']}/_matrix/provision/v3/{call}?{urlencode(query, quote_via=quote)}"
        headers = Headers(
            {
                b"Authorization": [b"Bearer " + bridge["secret"].encode("ascii")],
                b"Content-Type": [b"application/json"],
            }
        )
        waits = call.endswith("/display_and_wait")
        try:
            code, answer = await self._fetch(
                method, uri, data, headers, WAIT_S if waits else TIMEOUT_S
            )
            # The bridge refusing this module's secret is not the app's key failing.
            if code == 401:
                raise SynapseError(503, "The bridge refused its secret", "UP_COMMS_BRIDGE_DOWN")
            return code, answer
        except Waited:
            if waits:
                return 200, {"waiting": True}
            raise SynapseError(504, "The bridge took too long", "UP_COMMS_BRIDGE_DOWN")
        except SynapseError:
            raise
        except Exception as cause:
            # The type only: a message can hold the address with its query.
            logger.warning("A bridge did not answer: %s", type(cause).__name__)
            raise SynapseError(503, "The bridge did not answer", "UP_COMMS_BRIDGE_DOWN")

    async def _fetch(self, method, uri, data, headers, seconds):
        async def ask():
            response = await self._api.http_client.request(method, uri, data, headers)
            buffer = BytesIO()
            await make_deferred_yieldable(
                read_body_with_max_size(response, buffer, MAX_ANSWER)
            )
            return response.code, json.loads(buffer.getvalue() or b"{}")

        asking = run_in_background(ask)
        asking.addTimeout(seconds, reactor, onTimeoutCancel=self._timed_out)
        return await make_deferred_yieldable(asking)

    @staticmethod
    def _timed_out(_result, _seconds):
        raise Waited()


class UpCommsBox:
    def __init__(self, config: dict, api: ModuleApi):
        self._api = api
        self._owner = config["owner"]
        api.register_web_resource("/_synapse/client/up_comms", Gateway(api, config))
        api.register_web_resource("/_synapse/admin", NothingHere())
        reactor.callWhenRunning(
            lambda: api.run_as_background_process("up_comms_owner", self._prepare_owner)
        )

    @staticmethod
    def parse_config(config: dict) -> dict:
        return config

    async def _prepare_owner(self) -> None:
        """The one user everything is bridged to. It has no password."""
        if not await self._api.get_userinfo_by_id(self._owner):
            localpart = self._owner[1:].split(":", 1)[0]
            await self._api.register_user(localpart, displayname="You")
        # A bridge invites its user to each new chat. That is not an unread message.
        await self._api.set_push_rule_action(
            self._owner, "global", "override", ".m.rule.invite_for_me", []
        )
