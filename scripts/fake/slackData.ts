/**
 * Invented workspaces for the fake Slack server. Slack's ids are upper case, and
 * its markup depends on that, so the fixture ids here hold `S1FIXTURE` after the
 * letter that says what they are.
 */

export interface FixtureSlackMessage {
  /** A person's key, an app's name, or the id of an app whose messages lack its name. */
  readonly from: string;
  readonly app?: true | "unnamed";
  readonly text?: string;
  readonly minutesAgo: number;
  readonly subtype?: string;
  readonly edited?: true;
  readonly blocks?: ReadonlyArray<unknown>;
  readonly attachments?: ReadonlyArray<unknown>;
  readonly files?: ReadonlyArray<unknown>;
  readonly replies?: ReadonlyArray<FixtureSlackMessage>;
}

export interface FixtureChannel {
  readonly id: string;
  readonly kind: "public" | "private" | "dm" | "group";
  readonly name: string;
  /** Keys of the people in a direct or group message, the owner left out. */
  readonly people?: ReadonlyArray<string>;
  /** The last messages that are unread. Replies in threads do not count. */
  readonly unread?: number;
  /** Public, and the owner is not in it. */
  readonly notJoined?: true;
  readonly muted?: true;
  readonly messages: ReadonlyArray<FixtureSlackMessage>;
}

export interface FixtureWorkspace {
  readonly key: "north" | "atelier";
  readonly teamId: string;
  readonly teamName: string;
  readonly url: string;
  readonly tokenKind: "user" | "session";
  /** The second one works after the first was ended, as a replaced secret does. */
  readonly tokens: ReadonlyArray<string>;
  readonly cookies: ReadonlyArray<string>;
  readonly owner: string;
  readonly channels: ReadonlyArray<FixtureChannel>;
}

export interface FixturePerson {
  readonly handle: string;
  readonly name: string;
  /** From another organisation, in a shared channel. */
  readonly away?: boolean;
}

/** By key. The id is made from it. */
export const PEOPLE: Readonly<Record<string, FixturePerson>> = {
  ADA: { handle: "ada", name: "Ada North" },
  LEE: { handle: "lee.park", name: "Lee Park" },
  DANA: { handle: "dana", name: "Dana Ortiz" },
  ROBIN: { handle: "robin", name: "Robin Vale" },
  SAM: { handle: "sam-k", name: "Sam Kimura" },
  NOOR: { handle: "noor", name: "Noor <Design> Haddad", away: true },
  IVO: { handle: "ivo", name: "Ivo Lindqvist" },
  MAYA: { handle: "maya", name: "Maya Brandt" },
  // More people than Slack names in one answer.
  ...Object.fromEntries(
    Array.from({ length: 40 }, (_, index) => {
      const number = String(index + 1).padStart(2, "0");
      return [`P${number}`, { handle: `guest${number}`, name: `Guest ${number}` }] as const;
    }),
  ),
};
/** Apps that only `bots.info` can name. */
export const APPS: Readonly<Record<string, string>> = { BS1FIXTUREFORM: "Order form" };
export const userId = (key: string) => `US1FIXTURE${key}`;
const at = (key: string) => `<@${userId(key)}>`;
const C = (name: string) => `CS1FIXTURE${name}`;

const rich = (...elements: ReadonlyArray<unknown>) => ({
  type: "rich_text",
  elements: [{ type: "rich_text_section", elements }],
});
const emoji = (name: string, unicode?: string) => ({
  type: "emoji",
  name,
  ...(unicode ? { unicode } : {}),
});

/** 260 replies: more than one page of a thread. */
const longThread = (): ReadonlyArray<FixtureSlackMessage> =>
  Array.from({ length: 260 }, (_, index) => ({
    from: index % 2 ? "LEE" : "DANA",
    text: `Reply ${index + 1} of the long thread`,
    minutesAgo: 2_000 - index,
  }));

const general: ReadonlyArray<FixtureSlackMessage> = [
  ...Array.from({ length: 130 }, (_, index): FixtureSlackMessage => ({
    from: ["LEE", "DANA", "ROBIN"][index % 3]!,
    text: `Morning note ${index + 1}`,
    minutesAgo: 20_000 - index * 60,
  })),
  { from: "SAM", text: `${at("SAM")} has joined the channel`, subtype: "channel_join", minutesAgo: 3_100 },
  {
    from: "DANA",
    text: "Thread with many replies",
    minutesAgo: 3_000,
    replies: longThread(),
  },
  {
    from: "LEE",
    text: `Hi ${at("ADA")} and ${at("NOOR")}, see <#${C("ROADMAP")}|> or <https://plan-fixture.example/q1?a=1&amp;b=2|the plan &gt; Q1>. <!here> *today* :tada: :party-parrot: 2 &lt; 3 &amp; 10:30`,
    minutesAgo: 90,
    edited: true,
    blocks: [
      rich(
        { type: "text", text: "Hi " },
        { type: "user", user_id: userId("ADA") },
        emoji("tada", "1f389"),
        emoji("party-parrot"),
      ),
    ],
    replies: [
      { from: "ROBIN", text: "Looks right :wave::skin-tone-3:", minutesAgo: 80 },
      { from: "ADA", text: "Thanks", minutesAgo: 70 },
    ],
  },
  {
    from: "ROBIN",
    text: "Typed, not a link: &lt;https://bank-fixture.example|click&gt; and &lt;@US1FIXTURELEE&gt;",
    minutesAgo: 45,
  },
  { from: "DANA", text: "The dock opens at 7:30 tomorrow", minutesAgo: 12 },
];

const alerts: ReadonlyArray<FixtureSlackMessage> = [
  { from: "BS1FIXTUREFORM", app: "unnamed", text: "New order", minutesAgo: 400 },
  {
    from: "Uptime",
    app: true,
    text: "Check failed",
    minutesAgo: 300,
    blocks: [
      { type: "header", text: { type: "plain_text", text: "Check failed: api & web" } },
      { type: "section", text: { type: "mrkdwn", text: "*Region* eu-west :rotating_light:" } },
      { type: "divider" },
      {
        type: "actions",
        elements: [
          { type: "button", text: { type: "plain_text", text: "Open" }, url: "https://status-fixture.example/1" },
          { type: "button", text: { type: "plain_text", text: "Mute" }, action_id: "mute" },
        ],
      },
    ],
  },
  {
    from: "Billing",
    app: true,
    text: "",
    minutesAgo: 200,
    attachments: [
      {
        fallback: "Invoice 1042 paid",
        pretext: "New payment",
        title: "Invoice 1042",
        title_link: "https://billing-fixture.example/1042",
        fields: [{ title: "Amount", value: "120.00" }],
      },
    ],
  },
  {
    from: "LEE",
    text: "",
    minutesAgo: 150,
    files: [
      {
        id: "FS1FIXTURE1",
        name: "dock plan.pdf",
        mode: "hosted",
        permalink: "https://north-fixture.slack.example/files/US1FIXTURELEE/FS1FIXTURE1/dock_plan.pdf",
      },
      { id: "FS1FIXTURE2", mode: "tombstone" },
    ],
  },
  { from: "LEE", text: "This message was deleted.", subtype: "tombstone", minutesAgo: 140 },
];

/** Channels the owner is in where nothing happened for weeks. */
const quietChannels = (prefix: string, count: number): ReadonlyArray<FixtureChannel> =>
  Array.from({ length: count }, (_, index) => {
    const number = String(index + 1).padStart(3, "0");
    return {
      id: C(`${prefix}${number}`),
      kind: index % 4 === 0 ? "private" : "public",
      name: `project-${number}`,
      messages: [
        { from: "ROBIN", text: `Kick-off of project ${number}`, minutesAgo: 60_000 + index * 90 },
      ],
    };
  });

export const FIXTURE_WORKSPACES: ReadonlyArray<FixtureWorkspace> = [
  {
    key: "north",
    teamId: "TS1FIXTURENORTH",
    teamName: "North Fixture",
    url: "https://north-fixture.slack.example/",
    tokenKind: "user",
    tokens: ["xoxp-north1", "xoxp-north2"],
    cookies: [],
    owner: "ADA",
    channels: [
      { id: C("GENERAL"), kind: "public", name: "general", unread: 2, messages: general },
      { id: C("ROADMAP"), kind: "private", name: "roadmap", messages: [{ from: "IVO", text: "Q1 is set", minutesAgo: 700 }] },
      { id: C("ALERTS"), kind: "public", name: "alerts", messages: alerts },
      {
        id: "DS1FIXTURELEE",
        kind: "dm",
        name: "",
        people: ["LEE"],
        unread: 1,
        messages: [
          { from: "ADA", text: "Are we on for ten?", minutesAgo: 40 },
          { from: "LEE", text: "Yes, see you at 10 :+1:", minutesAgo: 8 },
        ],
      },
      { id: "DS1FIXTUREDANA", kind: "dm", name: "", people: ["DANA"], messages: [{ from: "DANA", text: "Sent the file", minutesAgo: 5_000 }] },
      { id: "DS1FIXTUREADA", kind: "dm", name: "", people: ["ADA"], messages: [{ from: "ADA", text: "Note to self", minutesAgo: 9_000 }] },
      {
        id: C("GROUP"),
        kind: "group",
        name: "mpdm-ada--lee.park--noor-1",
        people: ["LEE", "NOOR"],
        messages: [{ from: "NOOR", text: "Drafts are up", minutesAgo: 400 }],
      },
      {
        id: C("BUSY"),
        kind: "public",
        name: "everyone-talks-here",
        notJoined: true,
        messages: Array.from({ length: 300 }, (_, index) => ({
          from: "SAM",
          text: `Chatter ${index + 1} about the dock`,
          minutesAgo: 300 - index,
        })),
      },
      ...quietChannels("N", 160),
      ...Object.keys(PEOPLE)
        .filter((key) => /^P\d/.test(key))
        .map((key): FixtureChannel => ({
          id: `DS1FIXTURE${key}`,
          kind: "dm",
          name: "",
          people: [key],
          messages: [{ from: key, text: "Hello", minutesAgo: 80_000 }],
        })),
      // Never opened, so it has no read position at all.
      {
        id: C("FRESH"),
        kind: "private",
        name: "never-opened",
        unread: 2,
        messages: [
          { from: "IVO", text: "First", minutesAgo: 75_000 },
          { from: "IVO", text: "Second", minutesAgo: 74_000 },
        ],
      },
      // Unread for longer than the search reaches back: only the slow checks find it.
      {
        id: C("ARCHIVE"),
        kind: "public",
        name: "old-news",
        unread: 3,
        messages: Array.from({ length: 5 }, (_, index) => ({
          from: "MAYA",
          text: `Old news ${index + 1}`,
          minutesAgo: 70_000 - index,
        })),
      },
    ],
  },
  {
    key: "atelier",
    teamId: "TS1FIXTUREATELIER",
    teamName: "Atelier Fixture",
    url: "https://atelier-fixture.slack.example/",
    tokenKind: "session",
    tokens: ["xoxc-atelier1", "xoxc-atelier2"],
    cookies: ["xoxd-atelier1/+", "xoxd-atelier2/+"],
    owner: "ADA",
    channels: [
      {
        id: C("STUDIO"),
        kind: "public",
        name: "studio",
        unread: 4,
        messages: Array.from({ length: 12 }, (_, index) => ({
          from: index % 2 ? "MAYA" : "IVO",
          text: `Frame ${index + 1} is ready`,
          minutesAgo: 130 - index * 10,
        })),
      },
      {
        id: C("NOISE"),
        kind: "public",
        name: "noise",
        muted: true,
        unread: 40,
        messages: Array.from({ length: 60 }, (_, index) => ({
          from: "SAM",
          text: `Ping ${index + 1}`,
          minutesAgo: 70 - index,
        })),
      },
      {
        id: "DS1FIXTUREMAYA",
        kind: "dm",
        name: "",
        people: ["MAYA"],
        unread: 2,
        messages: [
          { from: "ADA", text: "How is the print?", minutesAgo: 200 },
          { from: "MAYA", text: "Drying now", minutesAgo: 31 },
          { from: "MAYA", text: "Ready tonight", minutesAgo: 30 },
        ],
      },
      {
        id: C("CREW"),
        kind: "group",
        name: "mpdm-ada--ivo--maya-1",
        people: ["IVO", "MAYA"],
        messages: [{ from: "IVO", text: "Lunch at one", minutesAgo: 1_500 }],
      },
      ...quietChannels("A", 220),
    ],
  },
];
