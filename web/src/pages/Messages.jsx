import { api } from "../api";
import { markRead, nameOf, recipients, refresh, relay, reply, shortId, useData, usePages, when } from "../data";
import { print } from "../output";
import { Body, Button, Field, Form, Loaded, Note, Panel, Submit } from "../ui";

function stateOf(message, inbox) {
  if (message.status === "awaiting_consent") return "awaiting consent";
  if (message.status === "declined") return "declined";
  if (!inbox) return "delivered";
  return message.read ? "read" : "unread";
}

function Consent({ message }) {
  const answer = async (accept) => {
    await api("POST", "/messages/consent", { message_id: message.message_id, accept });
    await refresh("overview", "inbox");
  };
  return (
    <>
      <p className="soft">The sender asks you to pay for this relay. Accepting uses 1 of your relays and shows the full message.</p>
      <div className="row">
        <Button kind="primary" onAction={() => answer(true)}>Accept, use 1 relay</Button>
        <Button kind="plain" onAction={() => answer(false)}>Decline</Button>
      </div>
    </>
  );
}

function Message({ message, inbox }) {
  const held = message.status === "awaiting_consent";
  const unread = inbox && !held && !message.read;
  return (
    <li>
      <div className="meta">
        {inbox && !held && <span>{`#${shortId(message)}`}</span>}
        <span>{when(message.created_at)}</span>
        <span>
          {inbox ? "From " : "To "}<b>{nameOf(message.other_name)}</b>
          {message.from_agent && ` via ${message.from_agent}`}
          {message.to_agent && `, for agent ${message.to_agent}`}
        </span>
        <span className={held ? "fault" : unread ? "accent" : undefined}>{`(${stateOf(message, inbox)})`}</span>
      </div>
      {message.kind === "file" ? <p>{`File: ${message.filename}`}</p> : <p className="text">{message.text}</p>}
      {message.download_url && <div><a className="button" href={message.download_url} rel="noreferrer">Download</a></div>}
      {inbox && held && <Consent message={message} />}
      {unread && <div><Button kind="plain" onAction={() => markRead(message)}>Mark as read</Button></div>}
      {inbox && !held && (
        <details>
          <summary>Reply</summary>
          <Form className="reply" onAction={async ({ text }, clear) => {
            await reply(message, text);
            print("Reply sent.");
            clear();
          }}>
            <textarea name="text" maxLength={4000} required aria-label="Reply" />
            <Submit kind="primary">Send reply</Submit>
          </Form>
        </details>
      )}
    </li>
  );
}

const Log = ({ items, inbox }) => (
  <ul className="log">{items.map((m) => <Message key={m.message_id} message={m} inbox={inbox} />)}</ul>
);

function Pager({ pages: { number, newer, older } }) {
  if (!newer && !older && number === 1) return null;
  const go = (move) => (button) => {
    button.closest(".panel").scrollIntoView({ block: "start" });
    move();
  };
  return (
    <div className="pager">
      {newer && <Button kind="plain" onAction={go(newer)}>Newer</Button>}
      <span className="soft" aria-live="polite">{`Page ${number}`}</span>
      {older && <Button kind="plain" onAction={go(older)}>Older</Button>}
    </div>
  );
}

function SendForm({ overview }) {
  const choices = recipients(overview);
  if (!choices.length) return <Note>Add a friend or register an agent first.</Note>;
  const key = ({ to_user_id, to_agent }) => JSON.stringify([to_user_id, to_agent]);
  return (
    <Form className="body" onAction={async ({ to, message }, clear) => {
      const [to_user_id, to_agent] = JSON.parse(to);
      await relay({ to_user_id, to_agent: to_agent ?? undefined, message });
      print("Message sent.");
      clear();
    }}>
      <Field label="To">
        <select name="to">{choices.map((r) => <option key={key(r)} value={key(r)}>{nameOf(r.name)}</option>)}</select>
      </Field>
      <Field label="Message"><textarea name="message" maxLength={4000} required /></Field>
      <div><Submit kind="primary">Send</Submit></div>
    </Form>
  );
}

export function Messages() {
  const [overview, inbox, sent] = [useData("overview"), usePages("inbox"), usePages("sent")];
  const sentCount = sent.query.data?.messages.length;
  return (
    <>
      <Panel title="Inbox" info={`Page ${inbox.number}`}>
        <Loaded query={inbox.query}>
          {({ messages }) => (messages.length ? <Log items={messages} inbox />
            : <Note>No messages. New ones appear here and in your connected AI.</Note>)}
        </Loaded>
        <Pager pages={inbox} />
      </Panel>
      <Panel title="Send"><Loaded query={overview}>{(data) => <SendForm overview={data} />}</Loaded></Panel>
      {(sent.query.isError || sentCount > 0 || sent.number > 1) && (
        <Panel title="Sent" info={`Page ${sent.number}`}>
          <Loaded query={sent.query}>{({ messages }) => <Log items={messages} />}</Loaded>
          <Pager pages={sent} />
        </Panel>
      )}
    </>
  );
}
