import { useIsFetching } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { api, dropInvite, invite, signedIn, signOut } from "./api";
import { PAGE_NAMES } from "./commands";
import { Console } from "./Console";
import { nameOf, prefetch, refresh, useData } from "./data";
import { isKnownError, print } from "./output";
import { Feed } from "./pages/Feed";
import { Friends } from "./pages/Friends";
import { Home } from "./pages/Home";
import { Landing } from "./pages/Landing";
import { Messages } from "./pages/Messages";
import { useStore } from "./store";
import { Body, Button, Panel } from "./ui";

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
        <span>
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
              onPointerEnter={() => needs.forEach(prefetch)}>
              {`${i + 1}:${name}${counts[name] > 0 ? `(${counts[name]})` : ""}`}
            </a>
          );
        })}
      </nav>
      <main><InviteBanner /><Page /></main>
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
