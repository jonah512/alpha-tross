import { useIsFetching } from "@tanstack/react-query";
import { lazy, Suspense, useSyncExternalStore } from "react";
import { api, dropInvite, invite, signedIn, signOut } from "./api";
import { PAGE_NAMES } from "./commands";
import { Console } from "./Console";
import { nameOf, prefetch, refresh, useData } from "./data";
import { isKnownError, print } from "./output";
import { Friends } from "./pages/Friends";
import { Home } from "./pages/Home";
import { Landing } from "./pages/Landing";
import { Messages } from "./pages/Messages";
import { useStore } from "./store";
import { Body, Button, Panel } from "./ui";

// Loaded when first opened, because the Markdown renderer is large.
const loadFeed = () => import("./pages/Feed");
const Feed = lazy(() => loadFeed().then((module) => ({ default: module.Feed }), () => ({ default: NotLoaded })));

/** After a new version is deployed, a page that was open before asks for a part that is gone. */
const NotLoaded = () => (
  <Panel title="Reload needed">
    <Body>
      <p>This page could not be loaded. The site may have been updated.</p>
      <div><Button kind="primary" onAction={() => location.reload()}>Reload</Button></div>
    </Body>
  </Panel>
);

const PAGES = {
  home: { label: "Home", Page: Home, data: [] },
  messages: { label: "Messages", Page: Messages, data: ["inbox", "sent"] },
  friends: { label: "Friends", Page: Friends, data: [] },
  feed: { label: "Feed", Page: Feed, data: ["feed"] },
};

function usePage() {
  const hash = useSyncExternalStore((listener) => {
    addEventListener("hashchange", listener);
    return () => removeEventListener("hashchange", listener);
  }, () => location.hash.slice(1));
  return PAGE_NAMES.includes(hash) ? hash : "home";
}

/** Ask before connecting: opening someone's link alone must not make a friend. */
function InviteBanner() {
  const token = useStore(invite);
  if (!token) return null;
  const accept = async () => {
    try {
      const { friend } = await api("POST", `/invite/${encodeURIComponent(token)}`);
      print(`Connected with ${nameOf(friend.display_name)}.`);
    } catch (error) {
      if (isKnownError(error) && !error.code.endsWith("limit_reached")) dropInvite();
      throw error;
    }
    dropInvite();
    await refresh("overview", "feed");
  };
  return (
    <Panel title="Invite received">
      <Body>
        <p>Accepting lets you and the sender exchange messages and posts. Accept only if you know who sent the link.</p>
        <div className="row">
          <Button kind="primary" onAction={accept}>Accept</Button>
          <Button kind="plain" onAction={dropInvite}>Ignore</Button>
        </div>
      </Body>
    </Panel>
  );
}

function Main() {
  const page = usePage();
  const { data } = useData("overview");
  const loading = useIsFetching() > 0;
  const counts = { messages: data?.unread, friends: data?.friends.incoming.length };
  const { Page } = PAGES[page];
  return (
    <>
      <div className="top">
        <span className="brand">
          <img src="/favicon.svg" alt="" width="26" height="26" />
          <span className="accent">alpha-tross</span><span className="soft">{`:/${page}`}</span>
          {loading && <span className="soft loading" aria-hidden="true">{" "}</span>}
        </span>
        <span>{data?.me.display_name && `${data.me.display_name} `}<Button kind="plain" onAction={signOut}>Sign out</Button></span>
      </div>
      <nav aria-label="Main">
        {PAGE_NAMES.map((name, i) => {
          const { label, data: needs } = PAGES[name];
          return (
            // Pointing at a page starts loading it. Clicking the open page asks for news.
            <a key={name} href={`#${name}`} aria-current={name === page ? "page" : undefined}
              aria-label={counts[name] > 0 ? `${label}, ${counts[name]} new` : label}
              onClick={() => { if (name === page) refresh("overview", ...needs); }}
              onPointerEnter={() => {
                needs.forEach(prefetch);
                if (name === "feed") loadFeed().catch(() => {});
              }}>
              {`${i + 1}:${name}${counts[name] > 0 ? `(${counts[name]})` : ""}`}
            </a>
          );
        })}
      </nav>
      <main>
        <InviteBanner />
        <Suspense fallback={<p className="soft loading" role="status">Loading</p>}><Page /></Suspense>
      </main>
    </>
  );
}

export function App() {
  const active = useStore(signedIn);
  return (
    <>
      <div id="app">{active ? <Main /> : <Landing />}</div>
      <Console enabled={active} />
    </>
  );
}
