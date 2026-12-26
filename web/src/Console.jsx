import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { openPage, PAGE_NAMES, runCommand } from "./commands";
import { output, print, printError } from "./output";
import { useStore } from "./store";

export function Console({ enabled }) {
  const lines = useStore(output);
  const [line, setLine] = useState("");
  const [busy, setBusy] = useState(false);
  const log = useRef(null);
  const input = useRef(null);
  const typed = useRef([]);
  const recall = useRef(0);

  useLayoutEffect(() => { log.current.scrollTop = log.current.scrollHeight; }, [lines]);

  useEffect(() => {
    if (!enabled) return;
    const onKey = (event) => {
      if (event.ctrlKey || event.altKey || event.metaKey || event.target.closest?.("input, textarea, select")) return;
      const page = PAGE_NAMES[Number(event.key) - 1];
      if (event.key === "/") {
        event.preventDefault();
        input.current.focus();
      } else if (page) openPage(page);
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [enabled]);

  const submit = async (event) => {
    event.preventDefault();
    const command = line.trim();
    if (!command || busy) return;
    if (typed.current.at(-1) !== command) typed.current.push(command);
    recall.current = typed.current.length;
    print(`> ${command}`, "soft");
    setBusy(true);
    try {
      await runCommand(command);
      setLine("");
    } catch (error) {
      printError(error); // the line stays, so that it can be corrected
    } finally {
      setBusy(false);
    }
  };

  const onKeyDown = (event) => {
    if (event.key === "Escape") return input.current.blur();
    if (busy || event.nativeEvent.isComposing || !["ArrowUp", "ArrowDown"].includes(event.key)) return;
    event.preventDefault();
    recall.current = Math.max(0, Math.min(typed.current.length, recall.current + (event.key === "ArrowUp" ? -1 : 1)));
    setLine(typed.current[recall.current] ?? "");
  };

  return (
    <section id="console" aria-label="Command line">
      <div id="output" role="log" tabIndex={-1} ref={log}>
        {lines.map(({ id, text, className }) => <div key={id} className={className}>{text}</div>)}
      </div>
      <form hidden={!enabled} autoComplete="off" onSubmit={submit}>
        <label htmlFor="command">&gt;</label>
        {/* Read-only while busy, because disabling would lose the focus. */}
        <input id="command" ref={input} value={line} readOnly={busy} onChange={(e) => setLine(e.target.value)} onKeyDown={onKeyDown}
          aria-label="Command" placeholder="type help, or press / to focus" maxLength={4200}
          autoCapitalize="off" autoCorrect="off" spellCheck={false} enterKeyHint="send" />
      </form>
    </section>
  );
}
