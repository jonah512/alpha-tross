import { print } from "./output";
import { createStore } from "./store";

export const config = window.ALPHA_TROSS;
const storage = sessionStorage; // for this tab: a sign-in under way, an invite
const tokens = localStorage; // for all tabs, and kept when the browser closes

export const signedIn = createStore(Boolean(tokens.getItem("idToken")));
// Signing in or out in one tab does the same in the others. The key is null when all is cleared.
addEventListener("storage", ({ key, storageArea }) => {
  if (storageArea !== tokens || (key !== "idToken" && key !== null)) return;
  const active = Boolean(tokens.getItem("idToken"));
  if (active !== signedIn.get()) signedIn.set(active);
});
export const invite = createStore(storage.getItem("invite"));

// ---------- sign-in (Cognito hosted page, authorization code + PKCE) ----------

const redirectUri = `${location.origin}/`;
const base64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const random = () => base64url(crypto.getRandomValues(new Uint8Array(32)));

export async function signIn() {
  const verifier = random();
  const state = random();
  storage.setItem("pkce", JSON.stringify({ verifier, state }));
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  location.assign(`${config.cognitoDomain}/oauth2/authorize?${new URLSearchParams({
    client_id: config.clientId, response_type: "code", scope: "openid email profile",
    redirect_uri: redirectUri, state, code_challenge_method: "S256", code_challenge: base64url(new Uint8Array(digest)),
  })}`);
}

export function signInAsTestUser(id) {
  tokens.setItem("idToken", `dev:${id}`);
  signedIn.set(true);
}

export function signOut() {
  const refreshToken = tokens.getItem("refreshToken");
  storage.clear();
  tokens.clear();
  if (refreshToken) {
    // It would stay valid for weeks. The answer does not matter: this browser has forgotten it anyway.
    fetch(`${config.cognitoDomain}/oauth2/revoke`, {
      method: "POST", mode: "no-cors", keepalive: true, body: new URLSearchParams({ client_id: config.clientId, token: refreshToken }),
    }).catch(() => {});
  }
  if (config.devUsers) return void location.assign("/");
  location.assign(`${config.cognitoDomain}/logout?${new URLSearchParams({ client_id: config.clientId, logout_uri: redirectUri })}`);
}

async function fetchTokens(params) {
  const response = await fetch(`${config.cognitoDomain}/oauth2/token`, {
    method: "POST", body: new URLSearchParams({ client_id: config.clientId, ...params }),
  });
  if (response.status >= 500 || response.status === 429) throw new Error("The sign-in service is not available.");
  if (!response.ok) return false;
  const issued = await response.json();
  tokens.setItem("idToken", issued.id_token);
  if (issued.refresh_token) tokens.setItem("refreshToken", issued.refresh_token);
  return true;
}

/** Finish the sign-in when Cognito sends the browser back here. */
export async function handleCallback() {
  const query = new URLSearchParams(location.search);
  if (!query.has("code") && !query.has("error")) return;
  history.replaceState(null, "", "/");
  const saved = JSON.parse(storage.getItem("pkce") ?? "null");
  storage.removeItem("pkce");
  if (!saved || saved.state !== query.get("state")) return print("Please sign in again.", "fault");

  if (query.has("error")) {
    // Cognito fails the very first Google sign-in after linking accounts; the second one works.
    if (/already found an entry/i.test(query.get("error_description") ?? "") && !storage.getItem("retried")) {
      storage.setItem("retried", "1");
      await signIn();
      return new Promise(() => {}); // the browser is leaving this page
    }
    return print("Sign-in failed. Try again.", "fault");
  }
  storage.removeItem("retried");
  const ok = await fetchTokens({
    grant_type: "authorization_code", code: query.get("code"), redirect_uri: redirectUri, code_verifier: saved.verifier,
  }).catch(() => false);
  if (ok) signedIn.set(true);
  else print("Sign-in failed. Try again.", "fault");
}

// ---------- invites ----------

/** Keep an invite from the address bar until the user, once signed in, accepts or ignores it. */
export function takeInvite() {
  const match = location.hash.match(/^#invite=([\w-]+)$/);
  if (!match) return;
  storage.setItem("invite", match[1]);
  history.replaceState(null, "", "/");
  invite.set(match[1]);
}

export function dropInvite() {
  storage.removeItem("invite");
  invite.set(null);
}

// ---------- requests ----------

let refreshing;
export async function api(method, path, body, retry = true) {
  const response = await fetch(config.apiUrl + path, {
    method,
    headers: { Authorization: `Bearer ${tokens.getItem("idToken")}`, ...(body && { "Content-Type": "application/json" }) },
    body: body && JSON.stringify(body),
  }).catch(() => { throw new Error("Cannot reach the server. Try again shortly."); });
  if (response.status === 401) {
    const token = tokens.getItem("refreshToken");
    if (retry && token) {
      refreshing ??= fetchTokens({ grant_type: "refresh_token", refresh_token: token })
        .catch(() => { throw new Error("Cannot reach the server. Try again shortly."); })
        .finally(() => { refreshing = null; });
      if (await refreshing) return api(method, path, body, false);
    }
    tokens.removeItem("idToken");
    tokens.removeItem("refreshToken");
    signedIn.set(false); // main.jsx then clears what is on the page
    throw Object.assign(new Error("Your session ended. Sign in again."), { status: 401 });
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error("The request failed. Try again shortly."), { code: data.error, status: response.status });
  return data;
}
