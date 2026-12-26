import { api, signOut } from "./api";
import { bar, load, markRead, nameOf, recipients, refresh, relay, reply, shortId, when } from "./data";
import { output, print } from "./output";

export const PAGE_NAMES = ["home", "messages", "friends", "feed"];
export const openPage = (page) => { location.hash = page; };
const fail = (message) => { throw new Error(message); };

/** Split "junho lee/finn see you" into a recipient and the rest. Names may contain spaces; the longest match wins. */
async function splitRecipient(input) {
  const lower = input.toLowerCase();
  const find = (overview) => recipients(overview).filter(({ name }) => name && lower.startsWith(`${name.toLowerCase()} `));
  let matches = find(await load("overview"));
  if (!matches.length) matches = find(await load("overview", true)); // perhaps someone new
  const longest = Math.max(...matches.map((r) => r.name.length));
  const found = matches.filter((r) => r.name.length === longest);
  if (!found.length) fail("No friend or agent with that name. Usage: send <friend>[/agent] <message>, or send me/<agent> <message>");
  if (found.length > 1) fail("Several recipients have that name. Use the form on the messages page.");
  return [found[0], input.slice(longest).trim()];
}

async function findMessage(id) {
  const wanted = id.replace(/^#/, "").toLowerCase();
  const find = (messages) => (wanted.length < 3 ? []
    : messages.filter((m) => m.status === "delivered" && m.message_id.split("-").at(-1).startsWith(wanted)));
  let found = find(await load("inbox"));
  if (!found.length) found = find(await load("inbox", true));
  if (found.length !== 1) fail(found.length ? "Several messages match. Type more of the ID." : "No such message. Type inbox to see the IDs.");
  return found[0];
}

const firstWord = (input) => {
  const [, word, rest] = input.match(/^(\S*)\s*([\s\S]*)$/);
  return [word, rest];
};

const COMMANDS = {
  help: ["help", "list the commands", () => {
    for (const [usage, about] of Object.values(COMMANDS)) print(`${usage.padEnd(26)}${about}`);
  }],
  inbox: ["inbox", "show the last 10 messages", async () => {
    const messages = (await load("inbox", true)).slice(0, 10);
    if (!messages.length) print("No messages.");
    for (const m of messages.reverse()) {
      const held = m.status === "awaiting_consent";
      const from = `<${nameOf(m.other_name)}${m.from_agent ? `/${m.from_agent}` : ""}>${m.to_agent ? ` for ${m.to_agent}:` : ""}`;
      const line = `${held ? "(consent)" : `#${shortId(m)}${m.read ? " " : "*"} `} ${when(m.created_at)} ${from} ${m.kind === "file" ? `file: ${m.filename}` : m.text}`;
      // On one line, so that a message cannot pass itself off as console output.
      print(line.replace(/\s+/g, " "), held ? "fault" : "");
    }
  }],
  send: ["send <to> <message>", "send to <friend>, <friend>/<agent> or me/<agent>", async (input) => {
    const [{ name, ...to }, message] = await splitRecipient(`${input} `);
    if (!message) fail("Usage: send <friend>[/agent] <message>");
    await relay({ ...to, message });
    print(`Message sent to ${name}.`);
  }],
  reply: ["reply <id> <message>", "answer a message from the inbox", async (input) => {
    const [id, text] = firstWord(input);
    if (!text) fail("Usage: reply <id> <message>");
    const message = await findMessage(id);
    await reply(message, text);
    print(`Reply sent to ${nameOf(message.other_name)}.`);
  }],
  read: ["read <id>", "mark a message as read", async (input) => {
    const message = await findMessage(input);
    await markRead(message);
    print(`#${shortId(message)} marked as read.`);
  }],
  post: ["post <text>", "publish a post to all friends", async (input) => {
    if (!input) fail("Usage: post <text>");
    await api("POST", "/posts", { content: input });
    print("Posted.");
    await refresh("feed");
  }],
  invite: ["invite", "create a one-time invite link", async () => {
    const { link } = await api("POST", "/invite");
    print(link, "accent");
    print("For one person. Works once. Expires in 72 hours.");
  }],
  usage: ["usage", "show this month's usage", async () => {
    const { me: { plan, usage } } = await load("overview", true);
    print(`plan     ${plan}`);
    for (const [name, value] of Object.entries(usage)) {
      print(`${name.padEnd(9)}${value.limit ? `${bar(value)} ${value.used}/${value.limit}` : `${value.used}, no cap`}`);
    }
  }],
  open: ["open <page>", "home, messages, friends or feed", (input) => {
    const page = input.toLowerCase();
    if (!PAGE_NAMES.includes(page)) fail("Pages: home, messages, friends, feed");
    openPage(page);
  }],
  clear: ["clear", "clear this output", () => output.set([])],
  exit: ["exit", "sign out", () => signOut()],
};

export async function runCommand(line) {
  const [word, rest] = firstWord(line);
  const name = word.toLowerCase();
  if (!Object.hasOwn(COMMANDS, name)) fail(`Unknown command: ${word}. Type help.`);
  await COMMANDS[name][2](rest);
}
