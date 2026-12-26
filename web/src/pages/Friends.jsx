import { api } from "../api";
import { nameOf, refresh, useData, when } from "../data";
import { InviteBox } from "../InviteBox";
import { print } from "../output";
import { Body, Button, Field, Form, Loaded, Panel, Submit } from "../ui";

/** Finish a change to friendships: who is connected decides what the feed shows. */
async function changed(message) {
  if (message) print(message);
  await refresh("overview", "feed");
}

const respond = async (id, accept) => {
  await api("POST", "/friends/respond", { target_user_id: id, accept });
  await changed(accept && "Connected.");
};
const remove = async (id) => {
  await api("POST", "/friends/remove", { target_user_id: id });
  await changed();
};
const unblock = async (id) => {
  await api("POST", "/friends/unblock", { target_user_id: id });
  await changed();
};
const block = async (id) => {
  if (!confirm("Block this person? Neither of you will see the other's messages or posts.")) return;
  await api("POST", "/friends/block", { target_user_id: id });
  await changed();
};

async function addByEmail({ email }, clear) {
  const { contacts: [found] } = await api("POST", "/discover", { contacts: [{ email }] });
  if (found.status === "not_registered") return print("Not registered. Send an invite link instead.");
  if (found.status === "self") return print("That is your own address.");
  if (found.status === "connected") return print("Already connected.");
  const { status } = await api("POST", "/friends/request", { target_user_id: found.user_id });
  clear();
  await changed(status === "connected" ? "Connected." : "Request sent.");
}

const Who = ({ person }) => (
  <span>{nameOf(person.display_name)}<span className="soft">{`  since ${when(person.since)}`}</span></span>
);

const People = ({ title, items, children }) => items.length > 0 && (
  <Panel title={title} info={items.length}>
    <ul className="rows">{items.map((person) => <li key={person.user_id}>{children(person)}</li>)}</ul>
  </Panel>
);

const FriendPanels = ({ friends }) => (
  <>
    <People title="Requests received" items={friends.incoming}>
      {(f) => (
        <>
          <Who person={f} />
          <div className="row">
            <Button kind="primary" onAction={() => respond(f.user_id, true)}>Accept</Button>
            <Button kind="plain" onAction={() => respond(f.user_id, false)}>Decline</Button>
            <Button kind="plain" onAction={() => block(f.user_id)}>Block</Button>
          </div>
        </>
      )}
    </People>
    <People title="Friends" items={friends.connected}>
      {(f) => (
        <>
          <Who person={f} />
          <div className="row">
            <Button kind="plain" onAction={async () => { if (confirm("Remove this friend?")) await remove(f.user_id); }}>Remove</Button>
            <Button kind="plain" onAction={() => block(f.user_id)}>Block</Button>
          </div>
        </>
      )}
    </People>
    <Panel title="Add friend">
      <Body>
        <Form className="row" onAction={addByEmail}>
          <Field label="Find by email"><input name="email" type="email" required placeholder="friend@example.com" /></Field>
          <Submit>Send request</Submit>
        </Form>
        <p className="soft">Not registered yet? Send a link.</p>
        <InviteBox />
      </Body>
    </Panel>
    <People title="Requests sent" items={friends.outgoing}>
      {(f) => (
        <>
          <span className="soft">{`Sent ${when(f.since)}. The name appears once accepted.`}</span>
          <Button kind="plain" onAction={() => remove(f.user_id)}>Cancel</Button>
        </>
      )}
    </People>
    <People title="Blocked" items={friends.blocked}>
      {(f) => <><Who person={f} /><Button kind="plain" onAction={() => unblock(f.user_id)}>Unblock</Button></>}
    </People>
  </>
);

export const Friends = () => <Loaded query={useData("overview")}>{({ friends }) => <FriendPanels friends={friends} />}</Loaded>;
