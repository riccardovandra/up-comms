export interface CommsTextPart {
  /** Offset of the part in the original text, unique per message. */
  readonly start: number;
  readonly text: string;
  readonly href?: string;
  readonly strong?: true;
  /** A person, group or broadcast Slack named, such as `@Lee Park` or `@here`. */
  readonly mention?: true;
}

// Slack markup: `<url|label>`, `<@U1|name>`, `<#C1|name>`, `<!here>`, `<!subteam^S1|@team>`,
// `<!date^…|fallback>`, `*bold*` and file ids; plain text may also carry bare URLs.
const TOKEN = new RegExp(
  [
    String.raw`<(?<link>(?:https?:\/\/|mailto:)[^|>\s]+)(?:\|(?<linkLabel>[^>]*))?>`,
    String.raw`<@(?<user>[UW][A-Z0-9]+)(?:\|(?<userName>[^>]*))?>`,
    String.raw`<#(?<channel>[CG][A-Z0-9]+)(?:\|(?<channelName>[^>]*))?>`,
    String.raw`<!(?<special>here|channel|everyone)(?:\|[^>]*)?>`,
    String.raw`<!subteam\^[A-Z0-9]+(?:\|(?<team>[^>]*))?>`,
    String.raw`<!date\^[^|>]*\|(?<date>[^>]*)>`,
    String.raw`(?<bare>https?:\/\/[^\s<>"]+[^\s<>".,;:!?)\]'])`,
    String.raw`(?<![\w*])\*(?<bold>\S(?:[^*\n]*\S)?)\*(?![\w*])`,
    String.raw`\b(?<file>F(?=[A-Z0-9]*\d)[A-Z0-9]{8,12})\b`,
  ].join("|"),
  "g",
);

const tokenPart = (start: number, groups: Record<string, string | undefined>): CommsTextPart => {
  if (groups.link) return { start, text: groups.linkLabel || groups.link, href: groups.link };
  if (groups.bare) return { start, text: groups.bare, href: groups.bare };
  if (groups.user) return { start, text: `@${groups.userName || "user"}`, mention: true };
  if (groups.channel) return { start, text: `#${groups.channelName || "channel"}` };
  if (groups.special) return { start, text: `@${groups.special}`, mention: true };
  if (groups.date) return { start, text: groups.date };
  if (groups.bold) return { start, text: groups.bold, strong: true };
  if (groups.file) return { start, text: "[file]" };
  return { start, text: groups.team || "@team", mention: true };
};

/** Splits message text into plain runs, links and bold runs, resolving Slack markup. */
export function splitCommsText(text: string): Array<CommsTextPart> {
  const parts: Array<CommsTextPart> = [];
  let last = 0;
  for (const match of text.matchAll(TOKEN)) {
    if (match.index > last) parts.push({ start: last, text: text.slice(last, match.index) });
    parts.push(tokenPart(match.index, match.groups ?? {}));
    last = match.index + match[0].length;
  }
  if (last < text.length) parts.push({ start: last, text: text.slice(last) });
  return parts;
}

/**
 * The same text as Markdown for the composer. A labelled link keeps its URL, and a
 * mention is bolded so the composer does not read `@Name` as a file or agent mention.
 */
export function plainCommsText(text: string): string {
  return splitCommsText(text)
    .map((part) => {
      if (part.mention) return `**${part.text}**`;
      return part.href && part.text !== part.href && !part.href.startsWith("mailto:")
        ? `${part.text} (${part.href})`
        : part.text;
    })
    .join("");
}
