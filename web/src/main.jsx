import { QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { handleCallback, signedIn, takeInvite } from "./api";
import { App } from "./App";
import { queryClient } from "./data";
import { output, print } from "./output";
import "./styles.css";

// After the session ends, nothing of it may stay in memory or on the page.
signedIn.subscribe(() => {
  if (signedIn.get()) return;
  output.set([]);
  queryClient.clear();
  print("Your session expired. Sign in again.", "fault");
});

addEventListener("hashchange", takeInvite);
takeInvite();
await handleCallback();

createRoot(document.getElementById("root")).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}><App /></QueryClientProvider>
  </StrictMode>,
);
