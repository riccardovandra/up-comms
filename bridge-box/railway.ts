// Sets the bridge box up on Railway, from the same files docker-compose.yml uses:
//
//   cd bridge-box
//   railway init --name up-comms-bridge-box    (or `railway link` to one that exists)
//   bun railway.ts
//
// Run it again to deploy a newer version. It never changes a secret that is
// there: the databases and the linked phones depend on them. It prints none.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";

const folder = fileURLToPath(new URL(".", import.meta.url));

interface Service {
  dockerfile: string;
  memoryMB: number;
  /** Made once, here and nowhere else. The others refer to it. */
  secrets: string[];
  variables: Record<string, string>;
  volume?: string;
  health?: string;
}

/** Another service's variable, filled in by Railway. */
const from = (service: string, name: string) => `\${{${service}.${name}}}`;
const host = (service: string) => from(service, "RAILWAY_PRIVATE_DOMAIN");
const bridge = (name: string, variables: Record<string, string> = {}): Service => ({
  dockerfile: `bridge/${name}.Dockerfile`,
  memoryMB: 512,
  secrets: [`${name.toUpperCase()}_SECRET`],
  variables: { POSTGRES_HOST: host("postgres"), SYNAPSE_URL: `http://${host("synapse")}:8008`, ...variables },
});
const bridgeSecrets = {
  WHATSAPP_SECRET: from("whatsapp", "WHATSAPP_SECRET"),
  TELEGRAM_SECRET: from("telegram", "TELEGRAM_SECRET"),
  SIGNAL_SECRET: from("signal", "SIGNAL_SECRET"),
};

const SERVICES: Record<string, Service> = {
  postgres: {
    dockerfile: "postgres/Dockerfile",
    memoryMB: 512,
    secrets: ["POSTGRES_PASSWORD"],
    variables: { SYNAPSE_SECRET: from("synapse", "SYNAPSE_SECRET"), ...bridgeSecrets },
    volume: "/var/lib/postgresql",
  },
  synapse: {
    dockerfile: "synapse/Dockerfile",
    memoryMB: 1024,
    secrets: ["UP_COMMS_KEY", "SYNAPSE_SECRET"],
    variables: {
      ...bridgeSecrets,
      POSTGRES_HOST: host("postgres"),
      WHATSAPP_HOST: host("whatsapp"),
      TELEGRAM_HOST: host("telegram"),
      SIGNAL_HOST: host("signal"),
      TELEGRAM_API_ID: from("telegram", "TELEGRAM_API_ID"),
      PORT: "8008",
    },
    volume: "/data",
    health: "/health",
  },
  whatsapp: bridge("whatsapp"),
  // Empty until the owner fills them in: Telegram stays off.
  telegram: bridge("telegram", { TELEGRAM_API_ID: "", TELEGRAM_API_HASH: "" }),
  signal: bridge("signal"),
};

/** Runs the Railway CLI. What it answered is never printed: it can hold secrets. */
function railway(args: string[], input = ""): string {
  const run = spawnSync("railway", args, { cwd: folder, input, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (run.error) throw new Error("The railway command is not installed.");
  if (run.status !== 0) throw new Error(`"railway ${args.slice(0, 2).join(" ")}" did not work. Try it by hand to see why.`);
  return run.stdout;
}
/** The JSON in an answer that may start with lines for people. */
const json = <T>(text: string): T => JSON.parse(text.slice(text.search(/^[[{]/m))) as T;

interface Config {
  services?: Record<string, { variables?: Record<string, unknown>; volumeMounts?: Record<string, unknown> }>;
}
const listed = () =>
  new Map(json<{ id: string; name: string }[]>(railway(["service", "list", "--json"])).map((one) => [one.name, one.id]));

let ids = listed();
for (const name of Object.keys(SERVICES)) if (!ids.has(name)) railway(["add", "--service", name, "--json"]);
ids = listed();

const current = json<Config>(railway(["environment", "config", "--json"])).services ?? {};
// All are set in one change below, so some without the others means one was lost.
const missing = Object.entries(SERVICES).flatMap(([name, { secrets }]) =>
  secrets.filter((key) => !(key in (current[ids.get(name) ?? ""]?.variables ?? {}))).map((key) => `${name}: ${key}`),
);
const total = Object.values(SERVICES).flatMap(({ secrets }) => secrets).length;
if (missing.length > 0 && missing.length < total) {
  throw new Error(`Put these variables back first, with the values they had: ${missing.join(", ")}`);
}

const services: Record<string, unknown> = {};
for (const [name, wanted] of Object.entries(SERVICES)) {
  const id = ids.get(name);
  if (!id) throw new Error(`Railway did not add the ${name} service.`);
  const has = current[id]?.variables ?? {};
  const variables: Record<string, { value: string }> = {};
  for (const key of wanted.secrets) if (!(key in has)) variables[key] = { value: randomBytes(32).toString("hex") };
  // A value the owner filled in, such as Telegram's, stays too.
  for (const [key, value] of Object.entries(wanted.variables)) if (!(key in has)) variables[key] = { value };
  services[id] = {
    variables,
    build: { builder: "DOCKERFILE", dockerfilePath: wanted.dockerfile },
    deploy: {
      restartPolicyType: "ALWAYS",
      limitOverride: { containers: { cpu: 1, memoryBytes: wanted.memoryMB * 1_000_000 } },
      ...(wanted.health ? { healthcheckPath: wanted.health, healthcheckTimeout: 300 } : {}),
    },
  };
  if (wanted.volume && !Object.keys(current[id]?.volumeMounts ?? {}).length) {
    railway(["volume", "--service", id, "add", "--mount-path", wanted.volume, "--json"]);
  }
}
railway(["environment", "edit", "--json", "--message", "Set up the bridge box"], JSON.stringify({ services }));

const synapse = ids.get("synapse") ?? "";
const { domains } = json<{ domains: unknown[] }>(railway(["domain", "list", "--service", synapse, "--json"]));
if (!domains.length) railway(["domain", "--service", synapse, "--port", "8008", "--json"]);

for (const name of Object.keys(SERVICES)) {
  railway(["up", folder, "--path-as-root", "--service", ids.get(name) ?? "", "--detach"]);
  console.log(`${name}: building`);
}
console.log("In the synapse service on Railway: its address is under Settings, its key is the variable UP_COMMS_KEY.");
