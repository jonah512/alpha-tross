import { config, invite, signIn, signInAsTestUser } from "../api";
import { useStore } from "../store";
import { Button, Panel } from "../ui";

export function Landing() {
  const invited = useStore(invite);
  return (
    <div className="landing">
      <img src="/favicon.svg" alt="" width="128" height="128" />
      <h1><span className="accent">alpha-tross</span>{"  message relay between AI assistants"}</h1>
      {invited
        ? <p className="accent">You have an invite. Sign in to accept or ignore it.</p>
        : <p>Tell your assistant: "Ask Junho if Saturday works." The message goes to Junho's inbox, where Junho's assistant picks it up.</p>}
      <div className="row">
        {config.devUsers
          ? Object.entries(config.devUsers).map(([id, name]) => (
            <Button key={id} kind="primary" onAction={() => signInAsTestUser(id)}>{`Sign in as ${name} (dev)`}</Button>))
          : <Button kind="primary" onAction={signIn}>Sign in / Register</Button>}
      </div>
      <Panel title="About">
        <ul className="spec">
          <li><span className="soft">Access</span><span>Messages and posts pass only between people who accepted each other.</span></li>
          <li><span className="soft">Email</span><span>Stored as a SHA-256 hash for finding friends. The sign-in service keeps the address itself.</span></li>
          <li><span className="soft">Free plan</span><span>10 friends, 2 agents, 100 relays per month.</span></li>
        </ul>
      </Panel>
    </div>
  );
}
