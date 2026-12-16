/**
 * Linking a phone, through the bridges' provisioning API. Their answers come
 * out as `LinkStep`, their errors in our words.
 */
import type {
  BridgedNetwork,
  LinkFieldKind,
  LinkMethod,
  LinkStep,
} from "../../../shared/bridge.ts";
import { COMMS_KIND_LABELS } from "../../../shared/comms.ts";
import { SourceError } from "../types.ts";
import { BoxError, type MatrixClient } from "./client.ts";
import { bridgePath } from "./networks.ts";

/** What a bridge answers: one step of a login. */
interface BridgeStep {
  readonly waiting?: boolean;
  readonly login_id?: string;
  readonly type?: string;
  readonly step_id?: string;
  readonly txn_id?: string;
  readonly display_and_wait?: { readonly type?: string; readonly data?: string };
  readonly user_input?: {
    readonly fields?: ReadonlyArray<{ readonly id?: string; readonly type?: string }>;
  };
}

const FIELD_KINDS: Readonly<Record<string, LinkFieldKind>> = {
  phone_number: "phone",
  "2fa_code": "code",
  password: "password",
};

const OVER = "That took too long and no longer works. Start again.";
const WAIT = (label: string) => `${label} asks to wait before another try. Try again later.`;
const PHONE = "That is not a full phone number. Start with + and the country code.";

/** By the last part of a bridge's error code. */
const REFUSALS: Readonly<Record<string, string | ((label: string) => string)>> = {
  LOGIN_TIMED_OUT: OVER,
  LOGIN_TIMEOUT: OVER,
  LOGIN_CANCELLED: OVER,
  LOGIN_ALREADY_FINISHED: OVER,
  M_NOT_FOUND: OVER,
  M_BAD_STATE: OVER,
  PHONE_CODE_EXPIRED: OVER,
  DEVICE_LINK_CODE_INVALID: OVER,
  RATE_LIMITED: WAIT,
  DEVICE_LINK_RATE_LIMITED: WAIT,
  M_LIMIT_EXCEEDED: WAIT,
  PHONE_NUMBER_TOO_SHORT: PHONE,
  PHONE_NUMBER_NOT_INTERNATIONAL: PHONE,
  PHONE_NUMBER_NOT_PROVIDED: PHONE,
  PHONE_NUMBER_INVALID: PHONE,
  PHONE_NUMBER_BANNED: "Telegram has banned this phone number.",
  SIGN_UP_NOT_SUPPORTED:
    "That number has no Telegram account. Create one in the Telegram app first.",
  LOGIN_EMAIL_REQUIRED:
    "Telegram wants an email address on this account first. Add one in the Telegram app, then start again.",
  API_ID_INVALID:
    "Telegram does not accept the TELEGRAM_API_ID and TELEGRAM_API_HASH set on the bridge box.",
  DEVICE_LIMIT_REACHED:
    "This Signal account has as many linked devices as Signal allows. Remove one in the Signal app, then start again.",
  MULTIDEVICE_NOT_ENABLED: "Update WhatsApp on your phone, then start again.",
  CLIENT_OUTDATED: "WhatsApp wants a newer bridge. Update the bridge box, then start again.",
  WEBAUTHN_UNSUPPORTED:
    "This account signs in with a passkey, which the bridge box cannot use.",
  UP_COMMS_NOT_CONFIGURED: (label) => `${label} is not set up on the bridge box yet.`,
  UP_COMMS_BRIDGE_DOWN: (label) =>
    `The ${label} bridge did not answer. Check that it is running on the bridge box.`,
};

/** A refusal in words for the user. What the bridge wrote is never passed on. */
export function linkError(cause: unknown, network: BridgedNetwork): unknown {
  if (!(cause instanceof BoxError)) return cause;
  const label = COMMS_KIND_LABELS[network];
  const known = REFUSALS[cause.errcode ?? ""] ?? REFUSALS[cause.errcode?.split(".").at(-1) ?? ""];
  return new SourceError(
    "upstream_error",
    (typeof known === "function" ? known(label) : known) ??
      `${label} could not be linked. Start again, and check that the app on your phone is up to date.`,
  );
}

export function toLinkStep(step: BridgeStep, network: BridgedNetwork): LinkStep {
  if (step.waiting) return { type: "waiting" };
  if (step.type === "complete") return { type: "done" };
  const { login_id: processId, step_id: stepId, txn_id: txnId = "" } = step;
  if (processId && stepId) {
    const base = { processId, stepId, txnId };
    const { type, data } = step.display_and_wait ?? {};
    if (step.type === "display_and_wait" && (type === "qr" || type === "code") && data) {
      return { ...base, type, data };
    }
    const fields = step.user_input?.fields ?? [];
    if (step.type === "user_input" && fields.length > 0 && fields.every((field) => field.id)) {
      return {
        ...base,
        type: "input",
        refused: stepId.endsWith(".incorrect"),
        fields: fields.map(({ id, type: kind }) => ({
          id: id!,
          kind: FIELD_KINDS[kind ?? ""] ?? "text",
        })),
      };
    }
  }
  throw new SourceError(
    "upstream_error",
    `${COMMS_KIND_LABELS[network]} asks for something UP Comms cannot show. Link it another way, or update UP Comms.`,
  );
}

/** Starts linking, or with `loginId` links that account again. */
export async function startLink(
  client: MatrixClient,
  network: BridgedNetwork,
  method: LinkMethod,
  loginId: string | null,
  signal: AbortSignal,
): Promise<LinkStep> {
  try {
    return toLinkStep(
      await client.post<BridgeStep>(
        bridgePath(network, `login/start/${method}`),
        {},
        signal,
        loginId ? { login_id: loginId } : {},
      ),
      network,
    );
  } catch (cause) {
    throw linkError(cause, network);
  }
}

export interface StepAnswer {
  readonly processId: string;
  readonly stepId: string;
  readonly txnId: string;
  /** What was typed, by field id. Null waits for the phone instead. */
  readonly values: Readonly<Record<string, string>> | null;
}

/**
 * Answers a step, or waits up to 20 seconds for the phone. Sending the same step
 * twice is safe: the bridge knows it by its `txnId` and answers where it stands.
 */
export async function continueLink(
  client: MatrixClient,
  network: BridgedNetwork,
  answer: StepAnswer,
  signal: AbortSignal,
): Promise<LinkStep> {
  const at = `login/step/${encodeURIComponent(answer.processId)}/${encodeURIComponent(answer.stepId)}`;
  try {
    return toLinkStep(
      await client.post<BridgeStep>(
        bridgePath(network, `${at}/${answer.values ? "user_input" : "display_and_wait"}`),
        answer.values ?? {},
        signal,
        answer.txnId ? { txn_id: answer.txnId } : {},
      ),
      network,
    );
  } catch (cause) {
    throw linkError(cause, network);
  }
}
