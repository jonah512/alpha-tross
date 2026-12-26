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

let toastTimer;
function toast(message, fault = false) {
  const el = document.getElementById("toast");
  el.textContent = message;
  el.className = fault ? "fault" : "";
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.textContent = ""; }, 5000);
}

const ERRORS = {
  relationship_not_connected: "You are not connected with this person.",
  request_not_allowed: "You cannot connect with this person.",
  request_not_found: "The request was already answered or cancelled.",
  unblock_first: "You blocked this person. Unblock them first.",
  friend_limit_reached: "Your plan's friend limit is reached.",
  other_friend_limit_reached: "The other person's friend limit is reached.",
  agent_limit_reached: "Your plan's agent limit is reached.",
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
    h("p", { className: "brand" }, "Alpha Tross"),
    h("h1", {}, "Message relay between AI assistants"),
    store.getItem("invite")
      ? h("p", { className: "accent" }, "You have an invite. Sign in to accept or ignore it.")
      : h("p", {}, "Tell your assistant: \"Ask Junho if Saturday works.\" The message goes to Junho's inbox, where Junho's assistant picks it up."),
    h("div", { className: "row" }, buttons),
    h("ul", { className: "spec" },
      spec("Access", "Messages and posts pass only between people who accepted each other."),
      spec("Email", "Stored as a SHA-256 hash for finding friends. The sign-in service keeps the address itself."),
      spec("Free plan", "10 friends, 2 agents, 100 relays per month."))));
}

const meter = (label, { used, limit }) => h("li", {}, h("span", { className: "soft" }, label),
  limit ? h("progress", { max: limit, value: used, "aria-label": label }) : h("span"),
  h("span", {}, limit ? `${used} / ${limit}` : `${used} / no cap`));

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
        h("h3", {}, h("span", {}, `${i + 1}. ${title}`), h("span", { className: ok ? "soft" : "accent" }, ok ? "Done" : "To do")),
        ...(ok ? [] : content()))))),
    panel("Usage this month", `Plan: ${me.plan}`, body(h("ul", { className: "meters" },
      meter("Relays", me.usage.relays), meter("Friends", me.usage.friends), meter("Agents", me.usage.agents)))),
    agents.length > 0 && panel("Agents", null,
      h("ul", { className: "rows" }, agents.map((agent) => h("li", {},
        h("span", {}, agent.agent_name, h("span", { className: "soft" }, `  ${PROVIDERS[agent.provider] ?? agent.provider}, since ${when(agent.registered_at)}`)),
        h("button", { className: "plain", onclick: action(async () => {
          await api("POST", "/agents/remove", { agent_name: agent.agent_name });
          await render();
        }) }, "Remove")))),
      ready && body(agentForm(), h("details", {}, h("summary", {}, "Connection settings"), h("div", { className: "body" }, connectGuide())))),
    ready && panel("Things to tell your AI", null, h("ul", { className: "rows" },
      h("li", {}, "\"Any new messages on Alpha Tross?\""),
      h("li", {}, "\"Ask my friend if Saturday works.\""),
      h("li", {}, "\"Summarize my friends' posts.\""))),
    me.display_name && panel("Profile", `ID: ${me.user_id}`, body(nameForm(me))),
  ];
}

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
  return h("li", { className: held ? "held" : unread ? "live" : "" },
    h("div", { className: "meta" }, h("span", {}, when(message.created_at)),
      h("span", {}, inbox ? "From " : "To ", h("b", {}, nameOf(message.other_name)), message.from_agent && ` via ${message.from_agent}`),
      h("span", { className: held ? "fault" : unread ? "accent" : "" }, state)),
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

async function messagesPage() {
  const [received, sent, friends] = await Promise.all([
    api("GET", "/messages?box=inbox&limit=50"), api("GET", "/messages?box=sent&limit=20"), api("GET", "/friends"),
  ]);
  const to = h("select", {}, friends.connected.map((f) => h("option", { value: f.user_id }, nameOf(f.display_name))));
  const text = h("textarea", { maxLength: 4000, required: true });
  const log = (items, box) => h("ul", { className: "log" }, items.map((m) => messageRow(m, box)));
  return [
    panel("Inbox", `${received.messages.length} shown`, received.messages.length ? log(received.messages, "inbox")
      : body(h("p", { className: "soft" }, "No messages. New ones appear here and in your connected AI."))),
    friends.connected.length > 0
      ? panel("Send", null, h("form", { className: "body", onsubmit: action(async () => {
        await api("POST", "/relay", { to_user_id: to.value, message: text.value });
        toast("Message sent.");
        await render();
      }) }, field("To", to), field("Message", text), h("div", {}, h("button", { className: "primary" }, "Send"))))
      : panel("Send", null, body(h("p", { className: "soft" }, "Add a friend first."))),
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
      h("div", {}, h("span", { className: "brand" }, "Alpha Tross"), h("span", { className: "id" }, me.display_name ?? "")),
      h("button", { className: "plain", onclick: signOut }, "Sign out")),
    h("nav", { "aria-label": "Main" }, Object.entries(PAGES).map(([name, [label]]) => h("a", {
      href: `#${name}`, "aria-current": name === key ? "page" : null,
      "aria-label": counts[name] > 0 ? `${label}, ${counts[name]} new` : null,
    }, counts[name] > 0 ? `${label} [${counts[name]}]` : label))),
    h("main", {}, [inviteBanner(), ...content].filter(Boolean)));
}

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
