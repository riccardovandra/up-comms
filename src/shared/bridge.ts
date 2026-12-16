/** Shapes of the bridge box settings API, shared by the Worker and the client. */

/** The networks a bridge box links, in the order people see them. */
export const BRIDGED_NETWORKS = ["whatsapp", "signal", "telegram"] as const;
export type BridgedNetwork = (typeof BRIDGED_NETWORKS)[number];

export const isBridgedNetwork = (value: unknown): value is BridgedNetwork =>
  BRIDGED_NETWORKS.some((network) => network === value);

/** How an account can be linked. The first is what the UI offers first. */
export type LinkMethod = "qr" | "phone";
export const LINK_METHODS: Readonly<Record<BridgedNetwork, ReadonlyArray<LinkMethod>>> = {
  whatsapp: ["qr", "phone"],
  signal: ["qr"],
  telegram: ["phone", "qr"],
};

/** `logged_out`: the network or the phone ended the link. `trouble`: the bridge reports an error. */
export type BridgedLoginState = "linked" | "connecting" | "logged_out" | "trouble";

export interface BridgedLogin {
  readonly id: string;
  /** The account as its network knows it, usually a phone number. */
  readonly name: string;
  readonly state: BridgedLoginState;
}

export interface BridgedNetworkStatus {
  readonly network: BridgedNetwork;
  /** `not_configured`: Telegram without its api_id and api_hash. `down`: that bridge does not answer. */
  readonly state: "ready" | "not_configured" | "down";
  readonly logins: ReadonlyArray<BridgedLogin>;
}

export interface BridgeBox {
  readonly id: string;
  readonly address: string;
  readonly status: "ready" | "needs_sign_in";
  /** Why its networks could not be read, in words for the user. */
  readonly error: string | null;
  readonly networks: ReadonlyArray<BridgedNetworkStatus>;
}

export interface BridgeStatus {
  /** Names of the secrets that are not set or not usable. Empty means a box can be connected. */
  readonly missing: ReadonlyArray<string>;
  readonly box: BridgeBox | null;
}

export type LinkFieldKind = "phone" | "code" | "password" | "text";

interface LinkStepBase {
  readonly processId: string;
  readonly stepId: string;
  /** Names this one step, so sending it twice does it once. */
  readonly txnId: string;
}

/** Where a linking stands. A QR code or pairing code opens the account: never store or log one. */
export type LinkStep =
  | (LinkStepBase & { readonly type: "qr" | "code"; readonly data: string })
  | (LinkStepBase & {
      readonly type: "input";
      /** The last answer was refused, such as a wrong login code. */
      readonly refused: boolean;
      readonly fields: ReadonlyArray<{ readonly id: string; readonly kind: LinkFieldKind }>;
    })
  /** Nothing has happened yet. Ask again with the same step. */
  | { readonly type: "waiting" }
  | { readonly type: "done" };
