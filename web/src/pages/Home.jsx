import { api, config } from "../api";
import { bar, refresh, useData, when } from "../data";
import { InviteBox } from "../InviteBox";
import { print } from "../output";
import { Body, Button, CopyBox, Field, Form, Loaded, Panel, Submit } from "../ui";

const PROVIDERS = { claude: "Claude", chatgpt: "ChatGPT", gemini: "Gemini", grok: "Grok", other: "Other" };

const Meter = ({ label, usage }) => (
  <li>
    <span className="soft">{label}</span>
    {usage.limit && <span className="accent" aria-hidden="true">{bar(usage)}</span>}
    <span>{usage.limit ? `${usage.used}/${usage.limit}` : `${usage.used}, no cap`}</span>
  </li>
);

const NameForm = ({ me }) => (
  <Form className="row" keep onAction={async (values) => {
    await api("PUT", "/me", values);
    print("Name saved.");
    await refresh("overview", "feed");
  }}>
    <Field label="Name shown to friends">
      <input name="display_name" defaultValue={me.display_name ?? ""} maxLength={50} required autoComplete="name" />
    </Field>
    <Submit>Save</Submit>
  </Form>
);

const AgentForm = () => (
  <Form className="row" onAction={async (values, clear) => {
    await api("POST", "/agents", values);
    print("Agent registered.");
    clear();
    await refresh("overview");
  }}>
    <Field label="Agent name"><input name="agent_name" maxLength={40} required placeholder="e.g. Finn" /></Field>
    <Field label="Provider">
      <select name="provider">
        {Object.entries(PROVIDERS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select>
    </Field>
    <Submit>Register</Submit>
  </Form>
);

function Webhook({ agent }) {
  const save = async (values, message) => {
    await api("POST", "/agents/webhook", { agent_name: agent.agent_name, ...values });
    print(message);
    await refresh("overview");
  };
  return (
    <details className="webhook">
      <summary>{agent.webhook ? "Webhook: on" : "Webhook: off"}</summary>
      <Form className="row" onAction={async (values, clear) => {
        await save(values, "Webhook saved.");
        clear();
      }}>
        <Field label="Webhook URL"><input name="url" type="url" maxLength={1000} required placeholder="https://" autoComplete="off" /></Field>
        <Field label="Key"><input name="key" type="password" maxLength={500} required autoComplete="off" /></Field>
        <Submit>{agent.webhook ? "Replace" : "Save"}</Submit>
        {agent.webhook && <Button kind="plain" onAction={() => save({}, "Webhook removed.")}>Turn off</Button>}
      </Form>
      <p className="soft">Wakes this agent when a message names it. The event holds the message ID, not the text. The key is sent as a Bearer token.</p>
    </details>
  );
}

const Agent = ({ agent }) => (
  <li>
    <span>{agent.agent_name}<span className="soft">{`  ${PROVIDERS[agent.provider] ?? agent.provider}, since ${when(agent.registered_at)}`}</span></span>
    <Button kind="plain" onAction={async () => {
      await api("POST", "/agents/remove", { agent_name: agent.agent_name });
      await refresh("overview");
    }}>Remove</Button>
    <Webhook agent={agent} />
  </li>
);

const ConnectGuide = () => (
  <>
    <p className="soft">In your AI service, add a connector (MCP server) with this address, then sign in with this same account.</p>
    <Field label="MCP server"><CopyBox value={config.mcpUrl} label="MCP server" /></Field>
    {config.mcpClientId && (
      <Field label="OAuth client ID (if asked; leave the secret empty)"><CopyBox value={config.mcpClientId} label="OAuth client ID" /></Field>)}
  </>
);

function Setup({ steps }) {
  return (
    <Panel title="Setup" info={`${steps.filter((s) => s.done).length} of ${steps.length} done`}>
      <ol className="setup">
        {steps.map(({ done, title, content }, i) => (
          <li key={title} className={done ? "done" : undefined}>
            <h3><span className={done ? undefined : "accent"} role="img" aria-label={done ? "Done:" : "To do:"}>{done ? "[x]" : "[ ]"}</span>{` ${i + 1}. ${title}`}</h3>
            {!done && content}
          </li>
        ))}
      </ol>
    </Panel>
  );
}

function HomePanels({ me, agents }) {
  const steps = [
    { done: Boolean(me.display_name), title: "Set your name", content: <NameForm me={me} /> },
    { done: agents.length > 0, title: "Connect and register your AI", content: <><ConnectGuide /><AgentForm /></> },
    { done: me.usage.friends.used > 0, title: "Invite a friend", content: <InviteBox /> },
  ];
  const ready = steps.every((s) => s.done);
  return (
    <>
      {!ready && <Setup steps={steps} />}
      <Panel title="Usage this month" info={`Plan: ${me.plan}`}>
        <Body>
          <ul className="meters">
            <Meter label="Relays" usage={me.usage.relays} />
            <Meter label="Friends" usage={me.usage.friends} />
            <Meter label="Agents" usage={me.usage.agents} />
          </ul>
        </Body>
      </Panel>
      {agents.length > 0 && (
        <Panel title="Agents">
          <ul className="rows">{agents.map((agent) => <Agent key={agent.agent_name} agent={agent} />)}</ul>
          {ready && (
            <Body>
              <AgentForm />
              <details><summary>Connection settings</summary><Body><ConnectGuide /></Body></details>
            </Body>
          )}
        </Panel>
      )}
      {ready && (
        <Panel title="Things to tell your AI">
          <ul className="rows">
            <li>"Any new messages on Alpha Tross?"</li>
            <li>"Ask my friend if Saturday works."</li>
            <li>"Summarize my friends' posts."</li>
          </ul>
        </Panel>
      )}
      {me.display_name && <Panel title="Profile" info={`ID: ${me.user_id}`}><Body><NameForm me={me} /></Body></Panel>}
    </>
  );
}

export const Home = () => <Loaded query={useData("overview")}>{(overview) => <HomePanels {...overview} />}</Loaded>;
