import { QueryClient, useQuery } from "@tanstack/react-query";
import { api } from "./api";

// Server data lives in one cache. Pages and commands share it, so opening a page again within
// a few seconds asks nothing, and after that shows the old data while it asks.
export const queryClient = new QueryClient({
  defaultOptions: { queries: {
    retry: (count, error) => count < 1 && !(error.status < 500),
  } },
});

const QUERIES = {
  overview: () => api("GET", "/overview"),
  inbox: async () => (await api("GET", "/messages?box=inbox&limit=50")).messages,
  sent: async () => (await api("GET", "/messages?box=sent&limit=20")).messages,
  feed: async () => (await api("GET", "/feed?include_own=true&limit=50")).posts,
};
// Friends write to the inbox and the feed at any time, so those are asked again sooner.
const FRESH_FOR = { overview: 30_000, inbox: 5_000, sent: 30_000, feed: 5_000 };
const options = (name) => ({ queryKey: [name], queryFn: QUERIES[name], staleTime: FRESH_FOR[name] });

export const useData = (name) => useQuery(options(name));
/** For commands. `fresh` asks the server even if the cache is recent. */
export const load = (name, fresh = false) => queryClient.fetchQuery({ ...options(name), ...(fresh && { staleTime: 0 }) });
export const prefetch = (name) => queryClient.prefetchQuery(options(name));
/** Mark data as outdated. What is on the page is asked again now, the rest when it is next opened. */
export const refresh = (...names) => Promise.all(names.map((name) => queryClient.invalidateQueries({ queryKey: [name] })));

export async function relay(params) {
  await api("POST", "/relay", params);
  // The inbox too: the message may be for one of the user's own agents.
  const own = queryClient.getQueryData(["overview"])?.me.user_id === params.to_user_id;
  await refresh("overview", "sent", ...(own ? ["inbox"] : []));
}

export async function markRead(message) {
  await api("POST", "/messages/read", { message_id: message.message_id });
  if (message.read) return;
  // The result is known, so the cache is corrected instead of asking again.
  queryClient.setQueryData(["inbox"], (items) => items?.map((m) => (m.message_id === message.message_id ? { ...m, read: true } : m)));
  queryClient.setQueryData(["overview"], (data) => data && { ...data, unread: Math.max(0, data.unread - 1) });
}

export async function reply(message, text) {
  await api("POST", "/relay", { to_user_id: message.from_user, message: text, in_reply_to: message.message_id });
  if (!message.read) await markRead(message);
  await refresh("overview", "sent", ...(message.from_user === message.to_user ? ["inbox"] : []));
}

/** Everyone a message can go to: each friend, each friend's agents, and the user's own agents. */
export function recipients({ me, friends, agents }) {
  return [
    ...friends.connected.flatMap((f) => [
      { name: f.display_name, to_user_id: f.user_id },
      ...f.agents.map((agent) => ({ name: `${nameOf(f.display_name)}/${agent}`, to_user_id: f.user_id, to_agent: agent })),
    ]),
    ...agents.map(({ agent_name: agent }) => ({ name: `me/${agent}`, to_user_id: me.user_id, to_agent: agent })),
  ];
}

// ---------- how data is written ----------

/** Local time as 2026-12-25 21:30, the way the Swedish locale writes it. */
export const when = (iso) => new Date(iso).toLocaleString("sv-SE", { dateStyle: "short", timeStyle: "short" });
export const nameOf = (name) => name || "Unnamed user";
/** The random end of a message ID, enough to name a message on the command line. */
export const shortId = (message) => message.message_id.split("-").at(-1).slice(0, 6);

const METER_WIDTH = 20;
export function bar({ used, limit }) {
  const filled = used ? Math.max(1, Math.min(METER_WIDTH, Math.floor((used / limit) * METER_WIDTH))) : 0;
  return `[${"#".repeat(filled)}${".".repeat(METER_WIDTH - filled)}]`;
}
