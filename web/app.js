const config = window.ALPHA_TROSS;
const root = document.getElementById("app");

// ---------- small helpers ----------

/** Build an element. Strings always become text nodes, so other people's content cannot inject HTML. */
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith("on")) el.addEventListener(key.slice(2), value);
    else if (key in el && key !== "list") el[key] = value;
    else el.setAttribute(key, value);
  }
  el.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

const output = document.getElementById("output");
const MAX_LINES = 200;

/** Write to the console at the bottom of the page. */
function print(text, className = "") {
  output.append(h("div", { className }, text));
  while (output.childElementCount > MAX_LINES) output.firstChild.remove();
  output.scrollTop = output.scrollHeight;
}
const toast = (message, fault = false) => print(message, fault ? "fault" : "");

const ERRORS = {
  relationship_not_connected: "You are not connected with this person.",
  request_not_allowed: "You cannot connect with this person.",
  request_not_found: "The request was already answered or cancelled.",
  unblock_first: "You blocked this person. Unblock them first.",
  friend_limit_reached: "Your plan's friend limit is reached.",
  other_friend_limit_reached: "The other person's friend limit is reached.",
  agent_limit_reached: "Your plan's agent limit is reached.",
  to_agent_not_registered: "That agent is no longer registered.",
  invalid_webhook: "Use an https:// address without a port, and a key without spaces.",
  relay_limit_reached: "This month's relay limit is reached.",
  invite_not_found: "This invite does not exist or was already used.",
  invite_expired: "This invite has expired. Ask for a new link.",
  own_invite: "This is your own invite. Send it to a friend.",
  invite_for_someone_else: "This invite is for another email address.",
  invalid_parameter: "Check what you entered.",
};

/** Run an action from a button or form: block double clicks, and show errors. */
function action(fn) {
  return async (event) => {
    event.preventDefault();
    const target = event.currentTarget;
    const button = target.tagName === "FORM" ? target.querySelector("button:not([type=button])") : target;
    button.disabled = true;
    try {
      await fn(target);
    } catch (error) {
      toast(ERRORS[error.code] ?? error.message, true);
    } finally {
      button.disabled = false;
    }
  };
}

/** Local time as 2026-12-25 21:30, the way the Swedish locale writes it. */
const when = (iso) => new Date(iso).toLocaleString("sv-SE", { dateStyle: "short", timeStyle: "short" });
const nameOf = (name) => name || "Unnamed user";
const field = (label, input) => h("label", {}, h("span", {}, label), input);

function copyBox(value, label) {
  const input = h("input", { value, readOnly: true, "aria-label": label, onfocus: (e) => e.target.select() });
  return h("div", { className: "copy" }, input, h("button", {
    type: "button",
    onclick: action(async () => {
      try {
        await navigator.clipboard.writeText(value);
        toast("Copied.");
      } catch {
        input.select();
        toast("Copy failed. The text is selected; copy it by hand.");
      }
    }),
  }, "Copy"));
}

// ---------- sign-in (Cognito hosted page, authorization code + PKCE) ----------

const store = sessionStorage;
const redirectUri = `${location.origin}/`;
const base64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const random = () => base64url(crypto.getRandomValues(new Uint8Array(32)));

async function signIn() {
  const verifier = random();
  const state = random();
  store.setItem("pkce", JSON.stringify({ verifier, state }));
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  location.assign(`${config.cognitoDomain}/oauth2/authorize?${new URLSearchParams({
    client_id: config.clientId, response_type: "code", scope: "openid email profile",
    redirect_uri: redirectUri, state, code_challenge_method: "S256", code_challenge: base64url(new Uint8Array(digest)),
  })}`);
}

function signOut() {
  store.clear();
  if (config.devUsers) return void location.assign("/");
  location.assign(`${config.cognitoDomain}/logout?${new URLSearchParams({ client_id: config.clientId, logout_uri: redirectUri })}`);
}

async function fetchTokens(params) {
  const response = await fetch(`${config.cognitoDomain}/oauth2/token`, {
    method: "POST", body: new URLSearchParams({ client_id: config.clientId, ...params }),
  });
  if (!response.ok) return false;
  const tokens = await response.json();
  store.setItem("idToken", tokens.id_token);
  if (tokens.refresh_token) store.setItem("refreshToken", tokens.refresh_token);
  return true;
}

/** Finish the sign-in when Cognito sends the browser back here. */
async function handleCallback() {
  const query = new URLSearchParams(location.search);
  if (!query.has("code") && !query.has("error")) return;
  history.replaceState(null, "", "/");
  const saved = JSON.parse(store.getItem("pkce") ?? "null");
  store.removeItem("pkce");
  if (!saved || saved.state !== query.get("state")) return toast("Please sign in again.", true);

  if (query.has("error")) {
    // Cognito fails the very first Google sign-in after linking accounts; the second one works.
    if (/already found an entry/i.test(query.get("error_description") ?? "") && !store.getItem("retried")) {
      store.setItem("retried", "1");
      await signIn();
      return new Promise(() => {}); // the browser is leaving this page
    }
    return toast("Sign-in failed. Try again.", true);
  }
  store.removeItem("retried");
  const ok = await fetchTokens({
    grant_type: "authorization_code", code: query.get("code"), redirect_uri: redirectUri, code_verifier: saved.verifier,
  });
  if (!ok) toast("Sign-in failed. Try again.", true);
}

let refreshing;
async function api(method, path, body, retry = true) {
  const response = await fetch(config.apiUrl + path, {
    method,
    headers: { Authorization: `Bearer ${store.getItem("idToken")}`, ...(body && { "Content-Type": "application/json" }) },
    body: body && JSON.stringify(body),
  }).catch(() => { throw new Error("Cannot reach the server. Try again shortly."); });
  if (response.status === 401) {
    const token = store.getItem("refreshToken");
    if (retry && token) {
      refreshing ??= fetchTokens({ grant_type: "refresh_token", refresh_token: token }).finally(() => { refreshing = null; });
      if (await refreshing) return api(method, path, body, false);
    }
    store.removeItem("idToken");
    store.removeItem("refreshToken");
    output.replaceChildren(); // it may hold messages
    landing();
    throw new Error("Your session expired. Sign in again.");
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error("The request failed. Try again shortly."), { code: data.error });
  return data;
}

// ---------- pages ----------

const panel = (title, info, ...body) => h("section", { className: "panel" },
  h("header", {}, h("h2", {}, title), info && h("span", { className: "soft" }, info)), ...body);
const body = (...children) => h("div", { className: "body" }, ...children);

function landing() {
  const buttons = config.devUsers
    ? Object.entries(config.devUsers).map(([id, name]) => h("button", {
      className: "primary", onclick: () => { store.setItem("idToken", `dev:${id}`); start(); },
    }, `Sign in as ${name} (dev)`))
    : h("button", { className: "primary", onclick: action(signIn) }, "Sign in / Register");
  const spec = (name, value) => h("li", {}, h("span", { className: "soft" }, name), h("span", {}, value));
  root.replaceChildren(h("div", { className: "landing" },
    h("h1", {}, h("span", { className: "accent" }, "alpha-tross"), "  message relay between AI assistants"),
    store.getItem("invite")
      ? h("p", { className: "accent" }, "You have an invite. Sign in to accept or ignore it.")
      : h("p", {}, "Tell your assistant: \"Ask Junho if Saturday works.\" The message goes to Junho's inbox, where Junho's assistant picks it up."),
    h("div", { className: "row" }, buttons),
    panel("About", null, h("ul", { className: "spec" },
      spec("Access", "Messages and posts pass only between people who accepted each other."),
      spec("Email", "Stored as a SHA-256 hash for finding friends. The sign-in service keeps the address itself."),
      spec("Free plan", "10 friends, 2 agents, 100 relays per month.")))));
  commandForm.hidden = true;
}

const METER_WIDTH = 20;
function bar({ used, limit }) {
  const filled = used ? Math.max(1, Math.min(METER_WIDTH, Math.floor((used / limit) * METER_WIDTH))) : 0;
  return `[${"#".repeat(filled)}${".".repeat(METER_WIDTH - filled)}]`;
}
const meter = (label, usage) => h("li", {}, h("span", { className: "soft" }, label),
  usage.limit && h("span", { className: "accent", "aria-hidden": "true" }, bar(usage)),
  h("span", {}, usage.limit ? `${usage.used}/${usage.limit}` : `${usage.used}, no cap`));

function nameForm(me) {
  const input = h("input", { value: me.display_name ?? "", maxLength: 50, required: true, autocomplete: "name" });
  return h("form", { className: "row", onsubmit: action(async () => {
    await api("PUT", "/me", { display_name: input.value });
    toast("Name saved.");
    await render();
  }) }, field("Name shown to friends", input), h("button", {}, "Save"));
}

function inviteBox() {
  const result = h("div", { className: "reply" });
  return h("div", { className: "reply" }, h("button", { onclick: action(async () => {
    const { link } = await api("POST", "/invite");
    const box = copyBox(link, "Invite link");
    box.style.width = "100%";
    result.style.width = "100%";
    result.replaceChildren(box, h("p", { className: "soft" }, "For one person. Works once. Expires in 72 hours."));
  }) }, "Create invite link"), result);
}

const PROVIDERS = { claude: "Claude", chatgpt: "ChatGPT", gemini: "Gemini", grok: "Grok", other: "Other" };

function agentForm() {
  const name = h("input", { maxLength: 40, required: true, placeholder: "e.g. Finn" });
  const provider = h("select", {}, Object.entries(PROVIDERS).map(([value, label]) => h("option", { value }, label)));
  return h("form", { className: "row", onsubmit: action(async () => {
    await api("POST", "/agents", { agent_name: name.value, provider: provider.value });
    toast("Agent registered.");
    await render();
  }) }, field("Agent name", name), field("Provider", provider), h("button", {}, "Register"));
}

function webhookForm(agent) {
  const url = h("input", { type: "url", maxLength: 1000, required: true, placeholder: "https://", autocomplete: "off" });
  const key = h("input", { type: "password", maxLength: 500, required: true, autocomplete: "off" });
  const save = (params, message) => action(async () => {
    await api("POST", "/agents/webhook", { agent_name: agent.agent_name, ...params() });
    toast(message);
    await render();
  });
  return h("details", { className: "webhook" }, h("summary", {}, agent.webhook ? "Webhook: on" : "Webhook: off"),
    h("form", { className: "row", onsubmit: save(() => ({ url: url.value, key: key.value }), "Webhook saved.") },
      field("Webhook URL", url), field("Key", key), h("button", {}, agent.webhook ? "Replace" : "Save"),
      agent.webhook && h("button", { type: "button", className: "plain", onclick: save(() => ({}), "Webhook removed.") }, "Turn off")),
    h("p", { className: "soft" }, "Wakes this agent when a message names it. The event holds the message ID, not the text. The key is sent as a Bearer token."));
}

const connectGuide = () => [
  h("p", { className: "soft" }, "In your AI service, add a connector (MCP server) with this address, then sign in with this same account."),
  field("MCP server", copyBox(config.mcpUrl, "MCP server")),
  config.mcpClientId && field("OAuth client ID (if asked; leave the secret empty)", copyBox(config.mcpClientId, "OAuth client ID")),
];

async function homePage(me) {
  const { agents } = await api("GET", "/agents");
  const steps = [
    [Boolean(me.display_name), "Set your name", () => [nameForm(me)]],
    [agents.length > 0, "Connect and register your AI", () => [...connectGuide(), agentForm()]],
    [me.usage.friends.used > 0, "Invite a friend", () => [inviteBox()]],
  ];
  const done = steps.filter(([ok]) => ok).length;
  const ready = done === steps.length;
  return [
    !ready && panel("Setup", `${done} of ${steps.length} done`, h("ol", { className: "setup" },
      steps.map(([ok, title, content], i) => h("li", { className: ok ? "done" : "" },
        h("h3", {}, h("span", { className: ok ? "" : "accent", role: "img", "aria-label": ok ? "Done:" : "To do:" }, ok ? "[x]" : "[ ]"), ` ${i + 1}. ${title}`),
        ...(ok ? [] : content()))))),
    panel("Usage this month", `Plan: ${me.plan}`, body(h("ul", { className: "meters" },
      meter("Relays", me.usage.relays), meter("Friends", me.usage.friends), meter("Agents", me.usage.agents)))),
    agents.length > 0 && panel("Agents", null,
      h("ul", { className: "rows" }, agents.map((agent) => h("li", {},
        h("span", {}, agent.agent_name, h("span", { className: "soft" }, `  ${PROVIDERS[agent.provider] ?? agent.provider}, since ${when(agent.registered_at)}`)),
        h("button", { className: "plain", onclick: action(async () => {
          await api("POST", "/agents/remove", { agent_name: agent.agent_name });
          await render();
        }) }, "Remove"), webhookForm(agent)))),
      ready && body(agentForm(), h("details", {}, h("summary", {}, "Connection settings"), h("div", { className: "body" }, connectGuide())))),
    ready && panel("Things to tell your AI", null, h("ul", { className: "rows" },
      h("li", {}, "\"Any new messages on Alpha Tross?\""),
      h("li", {}, "\"Ask my friend if Saturday works.\""),
      h("li", {}, "\"Summarize my friends' posts.\""))),
    me.display_name && panel("Profile", `ID: ${me.user_id}`, body(nameForm(me))),
  ];
}

/** Everyone a message can go to: each friend, each friend's agents, and the user's own agents. */
function recipients(me, friends, agents) {
  return [
    ...friends.connected.flatMap((f) => [
      { name: f.display_name, to_user_id: f.user_id },
      ...(f.agents ?? []).map((agent) => ({ name: `${nameOf(f.display_name)}/${agent}`, to_user_id: f.user_id, to_agent: agent })),
    ]),
    ...agents.map(({ agent_name: agent }) => ({ name: `me/${agent}`, to_user_id: me.user_id, to_agent: agent })),
  ];
}

/** The random end of a message ID, enough to name a message on the command line. */
const shortId = (message) => message.message_id.split("-").at(-1).slice(0, 6);

function messageRow(message, box) {
  const inbox = box === "inbox";
  const held = message.status === "awaiting_consent";
  const unread = inbox && !held && !message.read;
  const state = held ? "Awaiting consent" : message.status === "declined" ? "Declined"
    : inbox ? (message.read ? "Read" : "Unread") : "Delivered";
  const reply = h("textarea", { maxLength: 4000, required: true, "aria-label": "Reply" });
  const answer = (accept) => action(async () => {
    await api("POST", "/messages/consent", { message_id: message.message_id, accept });
    await render();
  });
  const markRead = () => api("POST", "/messages/read", { message_id: message.message_id });
  return h("li", {},
    h("div", { className: "meta" }, inbox && !held && h("span", {}, `#${shortId(message)}`), h("span", {}, when(message.created_at)),
      h("span", {}, inbox ? "From " : "To ", h("b", {}, nameOf(message.other_name)), message.from_agent && ` via ${message.from_agent}`,
        message.to_agent && `, for agent ${message.to_agent}`),
      h("span", { className: held ? "fault" : unread ? "accent" : "" }, `(${state.toLowerCase()})`)),
    message.kind === "file" ? h("p", {}, `File: ${message.filename}`) : h("p", { className: "text" }, message.text),
    message.download_url && h("div", {}, h("a", { className: "button", href: message.download_url, rel: "noreferrer" }, "Download")),
    inbox && held && h("p", { className: "soft" }, "The sender asks you to pay for this relay. Accepting uses 1 of your relays and shows the full message."),
    inbox && held && h("div", { className: "row" },
      h("button", { className: "primary", onclick: answer(true) }, "Accept, use 1 relay"),
      h("button", { className: "plain", onclick: answer(false) }, "Decline")),
    unread && h("div", {}, h("button", { className: "plain", onclick: action(async () => { await markRead(); await render(); }) }, "Mark as read")),
    inbox && !held && h("details", {}, h("summary", {}, "Reply"),
      h("form", { className: "reply", onsubmit: action(async () => {
        await api("POST", "/relay", { to_user_id: message.from_user, message: reply.value, in_reply_to: message.message_id });
        if (!message.read) await markRead();
        toast("Reply sent.");
        await render();
      }) }, reply, h("button", { className: "primary" }, "Send reply"))));
}

async function messagesPage(me) {
  const [received, sent, friends, { agents }] = await Promise.all([
    api("GET", "/messages?box=inbox&limit=50"), api("GET", "/messages?box=sent&limit=20"), api("GET", "/friends"),
    api("GET", "/agents"),
  ]);
  const choices = recipients(me, friends, agents);
  const to = h("select", {}, choices.map(({ name }, i) => h("option", { value: String(i) }, nameOf(name))));
  const text = h("textarea", { maxLength: 4000, required: true });
  const log = (items, box) => h("ul", { className: "log" }, items.map((m) => messageRow(m, box)));
  return [
    panel("Inbox", `${received.messages.length} shown`, received.messages.length ? log(received.messages, "inbox")
      : body(h("p", { className: "soft" }, "No messages. New ones appear here and in your connected AI."))),
    choices.length > 0
      ? panel("Send", null, h("form", { className: "body", onsubmit: action(async () => {
        const { to_user_id, to_agent } = choices[Number(to.value)];
        await api("POST", "/relay", { to_user_id, to_agent, message: text.value });
        toast("Message sent.");
        await render();
      }) }, field("To", to), field("Message", text), h("div", {}, h("button", { className: "primary" }, "Send"))))
      : panel("Send", null, body(h("p", { className: "soft" }, "Add a friend or register an agent first."))),
    sent.messages.length > 0 && panel("Sent", `Last ${sent.messages.length}`, log(sent.messages, "sent")),
  ];
}

async function friendsPage() {
  const friends = await api("GET", "/friends");
  const run = (request, params, message) => action(async () => {
    await request(params);
    if (message) toast(message);
    await render();
  });
  const respond = (params) => api("POST", "/friends/respond", params);
  const remove = (params) => api("POST", "/friends/remove", params);
  const block = (params) => api("POST", "/friends/block", params);
  const unblock = (params) => api("POST", "/friends/unblock", params);
  const confirmFirst = (question, handler) => (event) => { if (confirm(question)) handler(event); };
  const plain = (label, onclick) => h("button", { className: "plain", onclick }, label);
  const list = (title, items, row) => items.length > 0 && panel(title, String(items.length), h("ul", { className: "rows" },
    items.map((f) => h("li", {}, row(f, { target_user_id: f.user_id })))));
  const who = (f) => h("span", {}, nameOf(f.display_name), h("span", { className: "soft" }, `  since ${when(f.since)}`));
  const blockButton = (target) => plain("Block", confirmFirst("Block this person? Neither of you will see the other's messages or posts.", run(block, target)));

  const email = h("input", { type: "email", required: true, placeholder: "friend@example.com" });
  return [
    list("Requests received", friends.incoming, (f, target) => [who(f), h("div", { className: "row" },
      h("button", { className: "primary", onclick: run(respond, { ...target, accept: true }, "Connected.") }, "Accept"),
      plain("Decline", run(respond, { ...target, accept: false })), blockButton(target))]),
    list("Friends", friends.connected, (f, target) => [who(f), h("div", { className: "row" },
      plain("Remove", confirmFirst("Remove this friend?", run(remove, target))), blockButton(target))]),
    panel("Add friend", null, body(
      h("form", { className: "row", onsubmit: action(async () => {
        const { contacts: [found] } = await api("POST", "/discover", { contacts: [{ email: email.value }] });
        if (found.status === "not_registered") return toast("Not registered. Send an invite link instead.");
        if (found.status === "self") return toast("That is your own address.");
        if (found.status === "connected") return toast("Already connected.");
        const { status } = await api("POST", "/friends/request", { target_user_id: found.user_id });
        toast(status === "connected" ? "Connected." : "Request sent.");
        await render();
      }) }, field("Find by email", email), h("button", {}, "Send request")),
      h("p", { className: "soft" }, "Not registered yet? Send a link."), inviteBox())),
    list("Requests sent", friends.outgoing, (f, target) => [
      h("span", { className: "soft" }, `Sent ${when(f.since)}. The name appears once accepted.`), plain("Cancel", run(remove, target))]),
    list("Blocked", friends.blocked, (f, target) => [who(f), plain("Unblock", run(unblock, target))]),
  ];
}

async function feedPage() {
  const { posts } = await api("GET", "/feed?include_own=true&limit=50");
  const text = h("textarea", { maxLength: 2000, required: true });
  return [
    panel("New post", "Visible to all friends", h("form", { className: "body", onsubmit: action(async () => {
      await api("POST", "/posts", { content: text.value });
      toast("Posted.");
      await render();
    }) }, field("Text", text), h("div", {}, h("button", { className: "primary" }, "Post")))),
    panel("Feed", `${posts.length} shown`, posts.length ? h("ul", { className: "log" }, posts.map((post) => h("li", {},
      h("div", { className: "meta" }, h("span", {}, when(post.created_at)), h("b", {}, nameOf(post.author_name))),
      h("p", { className: "text" }, post.content))))
      : body(h("p", { className: "soft" }, "No posts yet."))),
  ];
}

/** Ask before connecting: opening someone's link alone must not make a friend. */
function inviteBanner() {
  const token = store.getItem("invite");
  const close = () => { store.removeItem("invite"); return render(); };
  return token && panel("Invite received", null, body(
    h("p", {}, "Accepting lets you and the sender exchange messages and posts. Accept only if you know who sent the link."),
    h("div", { className: "row" },
      h("button", { className: "primary", onclick: action(async () => {
        try {
          const { friend } = await api("POST", `/invite/${encodeURIComponent(token)}`);
          toast(`Connected with ${nameOf(friend.display_name)}.`);
        } catch (error) {
          if (ERRORS[error.code] && !error.code.endsWith("limit_reached")) await close();
          throw error;
        }
        await close();
      }) }, "Accept"),
      h("button", { className: "plain", onclick: action(close) }, "Ignore"))));
}

const PAGES = { home: ["Home", homePage], messages: ["Messages", messagesPage], friends: ["Friends", friendsPage], feed: ["Feed", feedPage] };

let renderId = 0;
async function render() {
  const id = ++renderId;
  const key = Object.hasOwn(PAGES, location.hash.slice(1)) ? location.hash.slice(1) : "home";
  const [me, unread, friends] = await Promise.all([
    api("GET", "/me"), api("GET", "/messages?unread_only=true&limit=50"), api("GET", "/friends"),
  ]);
  const content = await PAGES[key][1](me);
  if (id !== renderId) return; // a newer page was opened meanwhile
  const counts = { messages: unread.messages.length, friends: friends.incoming.length };
  root.replaceChildren(
    h("div", { className: "top" },
      h("span", {}, h("span", { className: "accent" }, "alpha-tross"), h("span", { className: "soft" }, `:/${key}`)),
      h("span", {}, me.display_name && `${me.display_name} `, h("button", { className: "plain", onclick: signOut }, "Sign out"))),
    h("nav", { "aria-label": "Main" }, Object.entries(PAGES).map(([name, [label]], i) => h("a", {
      href: `#${name}`, "aria-current": name === key ? "page" : null,
      "aria-label": counts[name] > 0 ? `${label}, ${counts[name]} new` : label,
    }, `${i + 1}:${name}${counts[name] > 0 ? `(${counts[name]})` : ""}`))),
    h("main", {}, [inviteBanner(), ...content].filter(Boolean)));
  commandForm.hidden = false;
}

// ---------- command line ----------

const commandForm = document.querySelector("#console form");
const commandInput = document.getElementById("command");
const fail = (message) => { throw new Error(message); };
const open = (page) => { if (location.hash === `#${page}`) return render(); location.hash = page; };

/** Split "junho lee/finn see you" into a recipient and the rest. Names may contain spaces; the longest match wins. */
async function splitRecipient(input) {
  const [me, friends, { agents }] = await Promise.all([api("GET", "/me"), api("GET", "/friends"), api("GET", "/agents")]);
  const lower = input.toLowerCase();
  const matches = recipients(me, friends, agents).filter(({ name }) => name && lower.startsWith(`${name.toLowerCase()} `));
  const longest = Math.max(...matches.map((r) => r.name.length));
  const found = matches.filter((r) => r.name.length === longest);
  if (!found.length) fail("No friend or agent with that name. Usage: send <friend>[/agent] <message>, or send me/<agent> <message>");
  if (found.length > 1) fail("Several recipients have that name. Use the form on the messages page.");
  return [found[0], input.slice(longest).trim()];
}

async function findMessage(id) {
  const wanted = id.replace(/^#/, "").toLowerCase();
  const { messages } = await api("GET", "/messages?box=inbox&limit=50");
  const found = wanted.length >= 3
    ? messages.filter((m) => m.status === "delivered" && m.message_id.split("-").at(-1).startsWith(wanted)) : [];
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
    const { messages } = await api("GET", "/messages?box=inbox&limit=10");
    if (!messages.length) print("No messages.");
    for (const m of [...messages].reverse()) {
      const held = m.status === "awaiting_consent";
      const line = `${held ? "(consent)" : `#${shortId(m)}${m.read ? " " : "*"} `} ${when(m.created_at)} <${nameOf(m.other_name)}${m.from_agent ? `/${m.from_agent}` : ""}>${m.to_agent ? ` for ${m.to_agent}:` : ""} ${m.kind === "file" ? `file: ${m.filename}` : m.text}`;
      // On one line, so that a message cannot pass itself off as console output.
      print(line.replace(/\s+/g, " "), held ? "fault" : "");
    }
  }],
  send: ["send <to> <message>", "send to <friend>, <friend>/<agent> or me/<agent>", async (input) => {
    const [to, message] = await splitRecipient(input);
    if (!message) fail("Usage: send <friend>[/agent] <message>");
    await api("POST", "/relay", { to_user_id: to.to_user_id, to_agent: to.to_agent, message });
    print(`Message sent to ${to.name}.`);
    await render();
  }],
  reply: ["reply <id> <message>", "answer a message from the inbox", async (input) => {
    const [id, text] = firstWord(input);
    if (!text) fail("Usage: reply <id> <message>");
    const message = await findMessage(id);
    await api("POST", "/relay", { to_user_id: message.from_user, message: text, in_reply_to: message.message_id });
    if (!message.read) await api("POST", "/messages/read", { message_id: message.message_id });
    print(`Reply sent to ${nameOf(message.other_name)}.`);
    await render();
  }],
  read: ["read <id>", "mark a message as read", async (input) => {
    const message = await findMessage(input);
    await api("POST", "/messages/read", { message_id: message.message_id });
    print(`#${shortId(message)} marked as read.`);
    await render();
  }],
  post: ["post <text>", "publish a post to all friends", async (input) => {
    if (!input) fail("Usage: post <text>");
    await api("POST", "/posts", { content: input });
    print("Posted.");
    await render();
  }],
  invite: ["invite", "create a one-time invite link", async () => {
    const { link } = await api("POST", "/invite");
    print(link, "accent");
    print("For one person. Works once. Expires in 72 hours.");
  }],
  usage: ["usage", "show this month's usage", async () => {
    const { plan, usage } = await api("GET", "/me");
    print(`plan     ${plan}`);
    for (const [name, value] of Object.entries(usage)) {
      print(`${name.padEnd(9)}${value.limit ? `${bar(value)} ${value.used}/${value.limit}` : `${value.used}, no cap`}`);
    }
  }],
  open: ["open <page>", "home, messages, friends or feed", (input) => {
    const page = input.toLowerCase();
    if (!Object.hasOwn(PAGES, page)) fail("Pages: home, messages, friends, feed");
    return open(page);
  }],
  clear: ["clear", "clear this output", () => output.replaceChildren()],
  exit: ["exit", "sign out", () => signOut()],
};

const typed = [];
let recall = 0;
commandForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const line = commandInput.value.trim();
  if (!line || commandInput.readOnly) return;
  if (typed.at(-1) !== line) typed.push(line);
  recall = typed.length;
  print(`> ${line}`, "soft");
  commandInput.readOnly = true; // keeps focus, unlike disabled
  try {
    const [word, rest] = firstWord(line);
    const name = word.toLowerCase();
    if (!Object.hasOwn(COMMANDS, name)) fail(`Unknown command: ${word}. Type help.`);
    await COMMANDS[name][2](rest);
    commandInput.value = "";
  } catch (error) {
    toast(ERRORS[error.code] ?? error.message, true); // the line stays, so that it can be corrected
  } finally {
    commandInput.readOnly = false;
  }
});
commandInput.addEventListener("keydown", (event) => {
  if (event.key === "Escape") return commandInput.blur();
  if (event.isComposing || !["ArrowUp", "ArrowDown"].includes(event.key)) return;
  event.preventDefault();
  recall = Math.max(0, Math.min(typed.length, recall + (event.key === "ArrowUp" ? -1 : 1)));
  commandInput.value = typed[recall] ?? "";
});
addEventListener("keydown", (event) => {
  if (commandForm.hidden || event.ctrlKey || event.altKey || event.metaKey || event.target.closest?.("input, textarea, select")) return;
  const page = Object.keys(PAGES)[Number(event.key) - 1];
  if (event.key === "/") {
    event.preventDefault();
    commandInput.focus();
  } else if (page) open(page);
});

function takeInvite() {
  const match = location.hash.match(/^#invite=([\w-]+)$/);
  if (!match) return;
  store.setItem("invite", match[1]);
  history.replaceState(null, "", "/");
}

async function start() {
  if (!store.getItem("idToken")) return landing();
  try {
    await render();
  } catch (error) {
    toast(error.message, true);
    if (store.getItem("idToken")) {
      root.replaceChildren(h("div", { className: "landing" }, h("p", {}, "This page could not be loaded."),
        h("div", { className: "row" }, h("button", { onclick: start }, "Retry"), h("button", { onclick: signOut }, "Sign out"))));
    }
  }
}

addEventListener("hashchange", () => { takeInvite(); start(); });
takeInvite();
await handleCallback();
await start();
