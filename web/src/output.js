import { CancelledError } from "@tanstack/react-query";
import { createStore } from "./store";

const MAX_LINES = 200;
const ERRORS = {
  relationship_not_connected: "You are not connected with this person.",
  request_not_allowed: "You cannot connect with this person.",
  request_not_found: "The request was already answered or cancelled.",
  unblock_first: "You blocked this person. Unblock them first.",
  friend_limit_reached: "Your plan's friend limit is reached.",
  other_friend_limit_reached: "The other person's friend limit is reached.",
  agent_limit_reached: "Your plan's agent limit is reached.",
  to_agent_not_registered: "That agent is no longer registered.",
  invalid_webhook: "Use an https:// address without a port, and a key without spaces.",
  relay_limit_reached: "This month's relay limit is reached.",
  invite_not_found: "This invite does not exist or was already used.",
  invite_expired: "This invite has expired. Ask for a new link.",
  own_invite: "This is your own invite. Send it to a friend.",
  invite_for_someone_else: "This invite is for another email address.",
  post_not_found: "This post is no longer there.",
  comment_not_found: "This comment is no longer there.",
  invalid_parameter: "Check what you entered.",
};

/** Lines of the console at the bottom of the page. */
export const output = createStore([]);

let nextId = 0;
export function print(text, className = "") {
  output.set([...output.get(), { id: nextId++, text, className }].slice(-MAX_LINES));
}

export const isKnownError = (error) => Object.hasOwn(ERRORS, error.code ?? "");
export const errorText = (error) => (isKnownError(error) ? ERRORS[error.code] : error.message);
export function printError(error) {
  // main.jsx tells about an ended session, once. It also cancels what was loading.
  if (error.status !== 401 && !(error instanceof CancelledError)) print(errorText(error), "fault");
}
