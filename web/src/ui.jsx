import { createContext, useContext, useRef, useState } from "react";
import { errorText, print, printError } from "./output";

/** An event handler that blocks double clicks and shows errors in the console. */
function useAction(fn) {
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const run = async (event) => {
    event.preventDefault();
    if (running.current) return;
    const target = event.currentTarget;
    running.current = true;
    setBusy(true);
    try {
      await fn(target);
    } catch (error) {
      printError(error);
    } finally {
      running.current = false;
      setBusy(false);
    }
  };
  return [run, busy];
}

export function Button({ onAction, kind, children, ...rest }) {
  const [run, busy] = useAction(onAction);
  return <button type="button" className={kind} disabled={busy} onClick={run} {...rest}>{children}</button>;
}

const FormBusy = createContext(false);

/** Calls onAction with the values of the named fields. Afterwards the form is emptied, unless `keep`. */
export function Form({ onAction, keep, className, children }) {
  const [run, busy] = useAction(async (form) => {
    await onAction(Object.fromEntries(new FormData(form)), () => { if (!keep) form.reset(); });
  });
  return <form className={className} onSubmit={run}><FormBusy value={busy}>{children}</FormBusy></form>;
}

export const Submit = ({ kind, children }) => <button className={kind} disabled={useContext(FormBusy)}>{children}</button>;

export const Field = ({ label, children }) => <label><span>{label}</span>{children}</label>;

export const Panel = ({ title, info, children }) => (
  <section className="panel">
    <header><h2>{title}</h2>{info != null && <span className="soft">{info}</span>}</header>
    {children}
  </section>
);

export const Body = ({ children }) => <div className="body">{children}</div>;
export const Note = ({ children }) => <Body><p className="soft">{children}</p></Body>;

/** Shows the data of a query, or that it is loading or failed. */
export function Loaded({ query, children }) {
  if (query.data !== undefined) return children(query.data);
  if (query.isError) {
    return <Body><p className="fault">{errorText(query.error)}</p><div><Button onAction={() => query.refetch()}>Retry</Button></div></Body>;
  }
  return <Body><p className="soft loading" role="status">Loading</p></Body>;
}

export function CopyBox({ value, label }) {
  const input = useRef(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      print("Copied.");
    } catch {
      input.current.select();
      print("Copy failed. The text is selected; copy it by hand.");
    }
  };
  return (
    <div className="copy">
      <input ref={input} value={value} readOnly aria-label={label} onFocus={(e) => e.target.select()} />
      <Button onAction={copy}>Copy</Button>
    </div>
  );
}
