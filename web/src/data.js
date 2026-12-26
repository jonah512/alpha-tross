import { keepPreviousData, QueryClient, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "./api";

// Server data lives in one cache. Pages and commands share it, so opening a page again within
// a few seconds asks nothing, and after that shows the old data while it asks.
export const queryClient = new QueryClient({
  defaultOptions: { queries: {
    retry: (count, error) => count < 1 && !(error.status < 500),
  } },
});

const PAGE_SIZE = 10;
const olderThan = (before) => (before ? `&before=${encodeURIComponent(before)}` : "");

const QUERIES = {
  overview: () => api("GET", "/overview"),
  inbox: (before) => api("GET", `/messages?box=inbox&limit=${PAGE_SIZE}${olderThan(before)}`),
  sent: (before) => api("GET", `/messages?box=sent&limit=${PAGE_SIZE}${olderThan(before)}`),
  feed: async () => (await api("GET", "/feed?include_own=true&limit=50")).posts,
};
// Friends write to the inbox and the feed at any time, so those are asked again sooner.
const FRESH_FOR = { overview: 30_000, inbox: 5_000, sent: 30_000, feed: 5_000 };
const options = (name, before) => ({
  queryKey: before ? [name, before] : [name], queryFn: () => QUERIES[name](before), staleTime: FRESH_FOR[name],
});

export const useData = (name) => useQuery(options(name));

/** One page of messages at a time. The page on view stays until the next one has arrived. */
export function usePages(name) {
  const [trail, setTrail] = useState([]); // the `before` of every page after the first
  const query = useQuery({ ...options(name, trail.at(-1)), placeholderData: keepPreviousData });
  const next = !query.isPlaceholderData && query.data?.next;
  return {
    query,
    number: trail.length + 1,
    newer: trail.length > 0 && (() => setTrail(trail.slice(0, -1))),
    older: next && (() => setTrail([...trail, next])),
  };
}

/** Inbox messages that `matches` accepts: from the pages seen so far, or else from the latest 50. */
export async function findInInbox(matches) {
  const seen = queryClient.getQueriesData({ queryKey: ["inbox"] }).flatMap(([, page]) => page?.messages ?? []);
  const unique = [...new Map(seen.map((m) => [m.message_id, m])).values()].filter(matches);
  return unique.length ? unique : (await api("GET", "/messages?box=inbox&limit=50")).messages.filter(matches);
}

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
  queryClient.setQueriesData({ queryKey: ["inbox"] }, (page) => page && {
    ...page, messages: page.messages.map((m) => (m.message_id === message.message_id ? { ...m, read: true } : m)),
  });
  queryClient.setQueryData(["overview"], (data) => data && { ...data, unread: Math.max(0, data.unread - 1) });
}

export async function reply(message, text) {
  await api("POST", "/relay", { to_user_id: message.from_user, message: text, in_reply_to: message.message_id });
  if (!message.read) await markRead(message);
  await refresh("overview", "sent", ...(message.from_user === message.to_user ? ["inbox"] : []));
}

// ---------- posts ----------

// The feed is read from an index that lags a little, so after a change the cache is corrected
// instead of asking again, which could bring the old state back.
const changeFeed = (change) => queryClient.setQueryData(["feed"], (posts) => posts && change(posts));
const changePost = (id, change) => changeFeed((posts) => posts.map((p) => (p.post_id === id ? { ...p, ...change(p) } : p)));

export async function createPost(content) {
  const post = await api("POST", "/posts", { content });
  changeFeed((posts) => [post, ...posts.filter((p) => p.post_id !== post.post_id)]);
}

export async function updatePost(id, content) {
  const post = await api("PUT", `/posts/${id}`, { content });
  changePost(id, () => post);
}

export async function deletePost(id) {
  await api("POST", `/posts/${id}/delete`);
  changeFeed((posts) => posts.filter((p) => p.post_id !== id));
}

export async function likePost(id, liked) {
  await api("POST", `/posts/${id}/like`, { liked });
  changePost(id, (p) => (p.liked === liked ? {} : { liked, like_count: p.like_count + (liked ? 1 : -1) }));
}

export const useComments = (id) => useInfiniteQuery({
  queryKey: ["comments", id],
  queryFn: ({ pageParam }) => api("GET", `/posts/${id}/comments?limit=20${olderThan(pageParam)}`),
  initialPageParam: null,
  getNextPageParam: (page) => page.next,
  staleTime: 5_000,
});

export async function addComment(id, content) {
  await api("POST", `/posts/${id}/comments`, { content });
  changePost(id, (p) => ({ comment_count: p.comment_count + 1 }));
  await queryClient.invalidateQueries({ queryKey: ["comments", id] });
}

export async function deleteComment(id, commentId) {
  await api("POST", `/posts/${id}/comments/delete`, { comment_id: commentId });
  changePost(id, (p) => ({ comment_count: Math.max(0, p.comment_count - 1) }));
  await queryClient.invalidateQueries({ queryKey: ["comments", id] });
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
