/** A tool's parameters, described once: for the agent, for the check, and for TypeScript. */
import { ToolError } from "./errors.ts";

interface Field {
  readonly type: "string" | "integer" | "boolean";
  readonly description: string;
  readonly required?: true;
  /** Strings only. */
  readonly maxLength?: number;
  /** Integers only. */
  readonly minimum?: number;
  readonly maximum?: number;
}

export type Fields = Readonly<Record<string, Field>>;

type Value<F extends Field> = F["type"] extends "string"
  ? string
  : F["type"] extends "integer"
    ? number
    : boolean;

export type Args<F extends Fields> = {
  readonly [K in keyof F as F[K] extends { readonly required: true } ? K : never]: Value<F[K]>;
} & {
  readonly [K in keyof F as F[K] extends { readonly required: true } ? never : K]?: Value<F[K]>;
};

export function inputSchema(fields: Fields) {
  const entries = Object.entries(fields);
  return {
    type: "object",
    properties: Object.fromEntries(entries.map(([name, { required: _, ...field }]) => [name, field])),
    required: entries.filter(([, field]) => field.required).map(([name]) => name),
    additionalProperties: false,
  };
}

const invalid = (message: string) => new ToolError({ error: "invalid_arguments", message });

function readValue(name: string, field: Field, value: unknown): string | number | boolean {
  if (field.type === "boolean") {
    if (typeof value === "boolean") return value;
    throw invalid(`${name} must be true or false.`);
  }
  if (field.type === "integer") {
    const { minimum = 0, maximum = Number.MAX_SAFE_INTEGER } = field;
    if (Number.isSafeInteger(value) && (value as number) >= minimum && (value as number) <= maximum) {
      return value as number;
    }
    throw invalid(`${name} must be a whole number from ${minimum} to ${maximum}.`);
  }
  if (typeof value !== "string") throw invalid(`${name} must be text.`);
  const text = value.trim();
  if (text.length > (field.maxLength ?? Infinity)) {
    throw invalid(`${name} is ${text.length} characters long. At most ${field.maxLength} fit.`);
  }
  return text;
}

/**
 * The arguments when they are what the tool takes, else a ToolError that says
 * what is wrong. A name the tool does not know is refused, never ignored: an
 * agent that passes `to` must hear that it cannot choose who gets a message.
 */
export function readArgs(fields: Fields, given: unknown): Record<string, string | number | boolean> {
  const values = (given ?? {}) as Readonly<Record<string, unknown>>;
  if (typeof values !== "object" || Array.isArray(values)) throw invalid("arguments must be an object.");
  const unknown = Object.keys(values).filter((name) => !Object.hasOwn(fields, name));
  if (unknown.length > 0) {
    throw invalid(
      `This tool has no parameter named ${unknown.map((name) => name.slice(0, 60)).join(", ")}. It takes: ${Object.keys(fields).join(", ") || "nothing"}.`,
    );
  }
  const args: Record<string, string | number | boolean> = {};
  for (const [name, field] of Object.entries(fields)) {
    const value = values[name];
    // Agents often fill in what they do not need with null or "".
    const empty = value === undefined || value === null || (typeof value === "string" && !value.trim());
    if (!empty) args[name] = readValue(name, field, value);
    else if (field.required) throw invalid(`${name} is missing.`);
  }
  return args;
}
