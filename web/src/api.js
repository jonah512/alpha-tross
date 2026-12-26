import { print } from "./output";
import { createStore } from "./store";

export const config = window.ALPHA_TROSS;
const storage = sessionStorage;

export const signedIn = createStore(Boolean(storage.getItem("idToken")));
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
  storage.setItem("idToken", `dev:${id}`);
  signedIn.set(true);
}

export function signOut() {
  storage.clear();
  if (config.devUsers) return void location.assign("/");
  location.assign(`${config.cognitoDomain}/logout?${new URLSearchParams({ client_id: config.clientId, logout_uri: redirectUri })}`);
}

async function fetchTokens(params) {
  const response = await fetch(`${config.cognitoDomain}/oauth2/token`, {
    method: "POST", body: new URLSearchParams({ client_id: config.clientId, ...params }),
  });
  if (!response.ok) return false;
  const tokens = await response.json();
  storage.setItem("idToken", tokens.id_token);
  if (tokens.refresh_token) storage.setItem("refreshToken", tokens.refresh_token);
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
    headers: { Authorization: `Bearer ${storage.getItem("idToken")}`, ...(body && { "Content-Type": "application/json" }) },
    body: body && JSON.stringify(body),
  }).catch(() => { throw new Error("Cannot reach the server. Try again shortly."); });
  if (response.status === 401) {
    const token = storage.getItem("refreshToken");
    if (retry && token) {
      refreshing ??= fetchTokens({ grant_type: "refresh_token", refresh_token: token })
        .catch(() => { throw new Error("Cannot reach the server. Try again shortly."); })
        .finally(() => { refreshing = null; });
      if (await refreshing) return api(method, path, body, false);
    }
    storage.removeItem("idToken");
    storage.removeItem("refreshToken");
    signedIn.set(false); // main.jsx then clears what is on the page
    throw Object.assign(new Error("Your session expired. Sign in again."), { status: 401 });
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error("The request failed. Try again shortly."), { code: data.error, status: response.status });
  return data;
}
