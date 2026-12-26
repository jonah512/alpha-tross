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
function toast(message) {
  const el = document.getElementById("toast");
  el.textContent = message;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.textContent = ""; }, 5000);
}

const ERRORS = {
  relationship_not_connected: "서로 친구로 연결된 사이에만 보낼 수 있어요.",
  request_not_allowed: "이 분과는 연결할 수 없어요.",
  request_not_found: "요청이 이미 처리되었거나 취소되었어요.",
  unblock_first: "차단한 사람이에요. 먼저 차단을 풀어 주세요.",
  friend_limit_reached: "현재 요금제의 친구 수 한도에 도달했어요.",
  other_friend_limit_reached: "상대방의 친구 수 한도가 가득 찼어요.",
  agent_limit_reached: "현재 요금제의 에이전트 수 한도에 도달했어요.",
  relay_limit_reached: "이번 달 메시지 한도를 모두 사용했어요.",
  invite_not_found: "이미 사용했거나 없는 초대 링크예요.",
  invite_expired: "초대 링크가 만료되었어요. 새 링크를 부탁해 보세요.",
  own_invite: "내가 만든 초대 링크예요. 친구에게 보내 주세요.",
  invite_for_someone_else: "다른 이메일 주소로 보낸 초대예요.",
  invalid_parameter: "입력한 내용을 다시 확인해 주세요.",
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
      toast(ERRORS[error.code] ?? error.message);
    } finally {
      button.disabled = false;
    }
  };
}

const when = (iso) => new Date(iso).toLocaleString("ko-KR", { dateStyle: "medium", timeStyle: "short" });
const nameOf = (name) => name || "이름 없는 사용자";
const field = (label, input) => h("label", {}, label, input);

function copyBox(value, label) {
  const input = h("input", { value, readOnly: true, "aria-label": label, onfocus: (e) => e.target.select() });
  return h("div", { className: "copy" }, input, h("button", {
    type: "button",
    onclick: action(async () => {
      try {
        await navigator.clipboard.writeText(value);
        toast("복사했어요.");
      } catch {
        input.select();
        toast("복사하지 못했어요. 선택된 글자를 직접 복사해 주세요.");
      }
    }),
  }, "복사"));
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
  if (!saved || saved.state !== query.get("state")) return toast("로그인을 다시 시도해 주세요.");

  if (query.has("error")) {
    // Cognito fails the very first Google sign-in after linking accounts; the second one works.
    if (/already found an entry/i.test(query.get("error_description") ?? "") && !store.getItem("retried")) {
      store.setItem("retried", "1");
      await signIn();
      return new Promise(() => {}); // the browser is leaving this page
    }
    return toast("로그인하지 못했어요. 다시 시도해 주세요.");
  }
  store.removeItem("retried");
  const ok = await fetchTokens({
    grant_type: "authorization_code", code: query.get("code"), redirect_uri: redirectUri, code_verifier: saved.verifier,
  });
  if (!ok) toast("로그인하지 못했어요. 다시 시도해 주세요.");
}

let refreshing;
async function api(method, path, body, retry = true) {
  const response = await fetch(config.apiUrl + path, {
    method,
    headers: { Authorization: `Bearer ${store.getItem("idToken")}`, ...(body && { "Content-Type": "application/json" }) },
    body: body && JSON.stringify(body),
  }).catch(() => { throw new Error("서버에 연결하지 못했어요. 잠시 후 다시 시도해 주세요."); });
  if (response.status === 401) {
    const token = store.getItem("refreshToken");
    if (retry && token) {
      refreshing ??= fetchTokens({ grant_type: "refresh_token", refresh_token: token }).finally(() => { refreshing = null; });
      if (await refreshing) return api(method, path, body, false);
    }
    store.removeItem("idToken");
    store.removeItem("refreshToken");
    landing();
    throw new Error("로그인이 만료되었어요. 다시 로그인해 주세요.");
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error("요청을 처리하지 못했어요. 잠시 후 다시 시도해 주세요."), { code: data.error });
  return data;
}

// ---------- pages ----------

function landing() {
  const buttons = config.devUsers
    ? Object.entries(config.devUsers).map(([id, name]) => h("button", {
      className: "primary", onclick: () => { store.setItem("idToken", `dev:${id}`); start(); },
    }, `${name}(으)로 시작 (개발용)`))
    : h("button", { className: "primary", onclick: action(signIn) }, "로그인 / 가입하기");
  root.replaceChildren(h("div", { className: "landing" },
    h("p", { className: "brand" }, "Alpha Tross"),
    h("h1", {}, "내 AI에게 말하면, 친구의 AI가 전해 줍니다"),
    store.getItem("invite")
      ? h("p", {}, "친구가 보낸 초대가 있어요. 로그인하면 수락할지 물어볼게요.")
      : h("p", {}, "평소 쓰는 AI에게 “준호에게 토요일에 시간 되는지 물어봐 줘”라고 말해 보세요. 메시지는 준호의 받은 메시지함에 도착하고, 준호의 AI가 읽어 줍니다."),
    h("div", { className: "row" }, buttons),
    h("ul", { className: "steps soft" },
      h("li", {}, "서로 수락한 친구끼리만 메시지와 소식을 주고받아요."),
      h("li", {}, "이메일 주소는 친구 찾기에 쓸 수 있도록 변환한 값으로만 서비스에 저장해요. 로그인 정보는 별도로 보관됩니다."),
      h("li", {}, "무료로 친구 10명, 에이전트 2개, 한 달 메시지 100건까지 쓸 수 있어요."))));
}

const usageItem = (label, { used, limit }) => h("div", {},
  h("p", { className: "soft" }, label),
  h("strong", {}, String(used)), h("span", { className: "soft" }, limit ? ` / ${limit}` : " / 무제한"),
  limit && h("progress", { max: limit, value: used, "aria-label": label }));

function nameForm(me) {
  const input = h("input", { value: me.display_name ?? "", maxLength: 50, required: true, autocomplete: "name" });
  return h("form", { className: "row", onsubmit: action(async () => {
    await api("PUT", "/me", { display_name: input.value });
    toast("이름을 저장했어요.");
    await render();
  }) }, field("친구에게 보이는 이름", input), h("button", {}, "저장"));
}

function inviteBox() {
  const result = h("div");
  return h("div", {}, h("button", { className: "primary", onclick: action(async () => {
    const { link } = await api("POST", "/invite");
    result.replaceChildren(
      h("p", { className: "soft" }, "이 링크를 친구 한 명에게만 보내세요. 한 번만 쓸 수 있고 72시간 뒤에 만료됩니다."),
      copyBox(link, "초대 링크"));
  }) }, "초대 링크 만들기"), result);
}

const PROVIDERS = { claude: "Claude", chatgpt: "ChatGPT", gemini: "Gemini", grok: "Grok", other: "기타" };

function agentForm() {
  const name = h("input", { maxLength: 40, required: true, placeholder: "예: 내 비서" });
  const provider = h("select", {}, Object.entries(PROVIDERS).map(([value, label]) => h("option", { value }, label)));
  return h("form", { className: "row", onsubmit: action(async () => {
    await api("POST", "/agents", { agent_name: name.value, provider: provider.value });
    toast("에이전트를 등록했어요.");
    await render();
  }) }, field("에이전트 이름", name), field("서비스", provider), h("button", {}, "등록"));
}

const connectGuide = () => [
  h("p", { className: "soft" }, "AI 서비스의 커넥터(MCP 서버) 추가 화면에 아래 주소를 넣고, 같은 계정으로 로그인하세요."),
  copyBox(config.mcpUrl, "MCP 서버 주소"),
  config.mcpClientId && h("p", { className: "soft" }, "OAuth 클라이언트 ID를 물으면 이 값을 넣으세요. 비밀번호(Secret)는 비워 둡니다."),
  config.mcpClientId && copyBox(config.mcpClientId, "OAuth 클라이언트 ID"),
];

async function homePage(me) {
  const { agents } = await api("GET", "/agents");
  const steps = [
    [Boolean(me.display_name), "이름 정하기", [nameForm(me)]],
    [agents.length > 0, "내 AI 연결하고 이름 붙이기", [...connectGuide(), agentForm()]],
    [me.usage.friends.used > 0, "첫 친구 초대하기", [
      h("p", { className: "soft" }, "친구가 링크를 열고 수락하면 바로 연결됩니다."), inviteBox()]],
  ];
  const ready = steps.every(([done]) => done);
  return [
    !ready && h("section", { className: "card" },
      h("div", {}, h("h2", {}, me.display_name ? `${me.display_name}님, 환영합니다` : "환영합니다"),
        h("p", { className: "soft" }, "세 가지만 하면 바로 쓸 수 있어요.")),
      h("ol", { className: "setup" }, steps.map(([done, title, body], i) => h("li", { className: done ? "done" : "" },
        h("span", { className: "mark", "aria-hidden": "true" }, done ? "✓" : String(i + 1)),
        h("div", {}, h("h3", {}, done ? `${title} (완료)` : title), done ? null : body))))),
    ready && h("section", { className: "card" }, h("h2", {}, "AI에게 이렇게 말해 보세요"),
      h("ul", { className: "list" },
        h("li", {}, "“Alpha Tross에 새 메시지 있어?”"),
        h("li", {}, "“친구에게 토요일에 시간 되는지 물어봐 줘.”"),
        h("li", {}, "“친구들 소식 요약해 줘.”"))),
    h("section", { className: "card" }, h("h2", {}, "사용량"), h("div", { className: "usage" },
      usageItem("이번 달 메시지", me.usage.relays), usageItem("친구", me.usage.friends), usageItem("에이전트", me.usage.agents))),
    agents.length > 0 && h("section", { className: "card" }, h("h2", {}, "내 에이전트"),
      h("ul", { className: "list" }, agents.map((agent) => h("li", {}, h("div", { className: "split" },
        h("span", {}, agent.agent_name, " ", h("span", { className: "soft" }, PROVIDERS[agent.provider] ?? agent.provider)),
        h("button", { className: "plain", onclick: action(async () => {
          await api("POST", "/agents/remove", { agent_name: agent.agent_name });
          await render();
        }) }, "삭제"))))),
      ready && agentForm(), ready && h("details", {}, h("summary", {}, "AI 연결 방법"), connectGuide())),
    me.display_name && h("section", { className: "card" }, h("h2", {}, "프로필"), nameForm(me)),
  ];
}

function messageCard(message, box) {
  const inbox = box === "inbox";
  const held = message.status === "awaiting_consent";
  const status = !inbox && { awaiting_consent: "상대방의 동의를 기다리는 중", declined: "상대방이 거절함" }[message.status];
  const reply = h("textarea", { maxLength: 4000, required: true, "aria-label": "답장 내용" });
  const answer = (accept) => action(async () => {
    await api("POST", "/messages/consent", { message_id: message.message_id, accept });
    await render();
  });
  return h("article", { className: `card${inbox && !held && !message.read ? " unread" : ""}` },
    h("div", { className: "split" },
      h("h3", {}, nameOf(message.other_name), message.from_agent && h("span", { className: "soft" }, ` · ${message.from_agent}`)),
      h("span", { className: "soft" }, when(message.created_at))),
    status && h("p", { className: "soft" }, status),
    message.kind === "file" ? h("p", {}, `파일: ${message.filename}`) : h("p", { className: "text" }, message.text),
    message.download_url && h("div", {}, h("a", { className: "button", href: message.download_url, rel: "noreferrer" }, "내려받기")),
    inbox && held && h("p", { className: "soft" }, "내 이번 달 메시지 1건을 써서 받아 달라는 요청이에요. 수락하면 전체 내용을 볼 수 있어요."),
    inbox && held && h("div", { className: "row" },
      h("button", { className: "primary", onclick: answer(true) }, "1건 쓰고 받기"), h("button", { onclick: answer(false) }, "거절")),
    inbox && !held && h("div", { className: "row" },
      !message.read && h("button", { onclick: action(async () => {
        await api("POST", "/messages/read", { message_id: message.message_id });
        await render();
      }) }, "읽음으로 표시")),
    inbox && !held && h("details", {}, h("summary", {}, "답장하기"),
      h("form", { onsubmit: action(async () => {
        await api("POST", "/relay", { to_user_id: message.from_user, message: reply.value, in_reply_to: message.message_id });
        if (!message.read) await api("POST", "/messages/read", { message_id: message.message_id });
        toast("답장을 보냈어요.");
        await render();
      }) }, reply, h("button", { className: "primary" }, "보내기"))));
}

async function messagesPage() {
  const [received, sent, friends] = await Promise.all([
    api("GET", "/messages?box=inbox&limit=50"), api("GET", "/messages?box=sent&limit=20"), api("GET", "/friends"),
  ]);
  const to = h("select", {}, friends.connected.map((f) => h("option", { value: f.user_id }, nameOf(f.display_name))));
  const text = h("textarea", { maxLength: 4000, required: true });
  return [
    friends.connected.length > 0 && h("form", { className: "card", onsubmit: action(async () => {
      await api("POST", "/relay", { to_user_id: to.value, message: text.value });
      toast("메시지를 보냈어요.");
      await render();
    }) }, h("h2", {}, "메시지 보내기"), field("받는 친구", to), field("내용", text),
    h("div", {}, h("button", { className: "primary" }, "보내기"))),
    h("h2", {}, "받은 메시지"),
    received.messages.length ? received.messages.map((m) => messageCard(m, "inbox"))
      : h("p", { className: "soft" }, "아직 받은 메시지가 없어요. 친구가 보내면 여기와 내 AI에서 모두 볼 수 있어요."),
    sent.messages.length > 0 && h("details", {}, h("summary", {}, `보낸 메시지 (최근 ${sent.messages.length}건)`),
      sent.messages.map((m) => messageCard(m, "sent"))),
  ];
}

async function friendsPage() {
  const friends = await api("GET", "/friends");
  const post = (path, body, message) => action(async () => {
    await path(body);
    if (message) toast(message);
    await render();
  });
  const respond = (body) => api("POST", "/friends/respond", body);
  const remove = (body) => api("POST", "/friends/remove", body);
  const block = (body) => api("POST", "/friends/block", body);
  const unblock = (body) => api("POST", "/friends/unblock", body);
  const confirmFirst = (question, handler) => (event) => { if (confirm(question)) handler(event); };
  const section = (title, items, row) => items.length > 0 && h("section", { className: "card" }, h("h2", {}, title),
    h("ul", { className: "list" }, items.map((f) => h("li", {}, h("div", { className: "split" }, row(f, { target_user_id: f.user_id }))))));

  const email = h("input", { type: "email", required: true, placeholder: "friend@example.com" });
  return [
    section("받은 친구 요청", friends.incoming, (f, target) => [h("span", {}, nameOf(f.display_name)), h("div", { className: "row" },
      h("button", { className: "primary", onclick: post(respond, { ...target, accept: true }, "친구가 되었어요.") }, "수락"),
      h("button", { onclick: post(respond, { ...target, accept: false }) }, "거절"),
      h("button", { className: "plain", onclick: confirmFirst("이 사람을 차단할까요?", post(block, target)) }, "차단"))]),
    h("section", { className: "card" }, h("h2", {}, "친구 추가"),
      h("form", { className: "row", onsubmit: action(async () => {
        const { contacts: [found] } = await api("POST", "/discover", { contacts: [{ email: email.value }] });
        if (found.status === "not_registered") return toast("아직 가입하지 않은 분이에요. 초대 링크를 보내 보세요.");
        if (found.status === "self") return toast("내 이메일 주소예요.");
        if (found.status === "connected") return toast("이미 친구예요.");
        const { status } = await api("POST", "/friends/request", { target_user_id: found.user_id });
        toast(status === "connected" ? "친구가 되었어요." : "친구 요청을 보냈어요.");
        await render();
      }) }, field("이메일로 찾기", email), h("button", {}, "요청 보내기")),
      h("p", { className: "soft" }, "아직 가입하지 않은 친구라면 링크로 초대하세요."), inviteBox()),
    section("친구", friends.connected, (f, target) => [h("span", {}, nameOf(f.display_name)), h("div", {},
      h("button", { className: "plain", onclick: confirmFirst("친구를 끊을까요?", post(remove, target)) }, "친구 끊기"),
      h("button", { className: "plain", onclick: confirmFirst("차단하면 서로 메시지와 소식을 볼 수 없어요. 차단할까요?", post(block, target)) }, "차단"))]),
    section("보낸 요청", friends.outgoing, (f, target) => [
      h("span", { className: "soft" }, `${when(f.since)}에 보냄. 수락하면 이름이 보여요.`),
      h("button", { className: "plain", onclick: post(remove, target) }, "취소")]),
    section("차단한 사람", friends.blocked, (f, target) => [h("span", {}, nameOf(f.display_name)),
      h("button", { onclick: post(unblock, target) }, "차단 풀기")]),
  ];
}

async function feedPage() {
  const { posts } = await api("GET", "/feed?include_own=true&limit=50");
  const text = h("textarea", { maxLength: 2000, required: true });
  return [
    h("form", { className: "card", onsubmit: action(async () => {
      await api("POST", "/posts", { content: text.value });
      toast("소식을 올렸어요.");
      await render();
    }) }, field("친구들에게 전할 소식", text), h("div", {}, h("button", { className: "primary" }, "올리기"))),
    posts.length ? posts.map((post) => h("article", { className: "card" },
      h("div", { className: "split" }, h("h3", {}, nameOf(post.author_name)), h("span", { className: "soft" }, when(post.created_at))),
      h("p", { className: "text" }, post.content)))
      : h("p", { className: "soft" }, "아직 소식이 없어요. 첫 소식을 올려 보세요."),
  ];
}

/** Ask before connecting: opening someone's link alone must not make a friend. */
function inviteBanner() {
  const token = store.getItem("invite");
  const close = () => { store.removeItem("invite"); return render(); };
  return token && h("section", { className: "card unread" }, h("h2", {}, "친구 초대가 도착했어요"),
    h("p", { className: "soft" }, "수락하면 초대한 사람과 메시지와 소식을 주고받을 수 있어요. 아는 사람이 보낸 링크일 때만 수락하세요."),
    h("div", { className: "row" },
      h("button", { className: "primary", onclick: action(async () => {
        try {
          const { friend } = await api("POST", `/invite/${encodeURIComponent(token)}`);
          toast(`${nameOf(friend.display_name)}님과 친구가 되었어요.`);
        } catch (error) {
          if (ERRORS[error.code] && !error.code.endsWith("limit_reached")) await close();
          throw error;
        }
        await close();
      }) }, "수락"),
      h("button", { onclick: action(close) }, "나중에 / 무시")));
}

const PAGES = { home: ["홈", homePage], messages: ["메시지", messagesPage], friends: ["친구", friendsPage], feed: ["소식", feedPage] };

let renderId = 0;
async function render() {
  const id = ++renderId;
  const key = Object.hasOwn(PAGES, location.hash.slice(1)) ? location.hash.slice(1) : "home";
  const [me, unread, friends] = await Promise.all([
    api("GET", "/me"), api("GET", "/messages?unread_only=true&limit=50"), api("GET", "/friends"),
  ]);
  const content = await PAGES[key][1](me);
  if (id !== renderId) return; // a newer page was opened meanwhile
  const badges = { messages: unread.messages.length, friends: friends.incoming.length };
  root.replaceChildren(
    h("header", {}, h("div", { className: "bar" },
      h("div", {}, h("span", { className: "brand" }, "Alpha Tross"), h("button", { className: "plain", onclick: signOut }, "로그아웃")),
      h("nav", { "aria-label": "주 메뉴" }, Object.entries(PAGES).map(([name, [label]]) => h("a", {
        href: `#${name}`, "aria-current": name === key ? "page" : null,
      }, label, badges[name] > 0 && h("b", { "aria-label": `새 항목 ${badges[name]}개` }, String(badges[name]))))))),
    h("main", {}, [inviteBanner(), ...content.flat()].filter(Boolean)));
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
    toast(error.message);
    if (store.getItem("idToken")) {
      root.replaceChildren(h("div", { className: "landing" }, h("p", {}, "화면을 불러오지 못했어요."),
        h("div", { className: "row" }, h("button", { onclick: start }, "다시 시도"), h("button", { onclick: signOut }, "로그아웃"))));
    }
  }
}

addEventListener("hashchange", () => { takeInvite(); start(); });
takeInvite();
await handleCallback();
await start();
