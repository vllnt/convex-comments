import { Comments } from "../../src/client";

import { components } from "./_generated/api";

/**
 * Host-app wrappers. The host owns auth: resolve identity here, then pass opaque
 * `resourceRef` / `authorRef` and an opaque `body` into the client. Time is
 * server-sourced inside the component — there is no clock to pass.
 */
export const comments = new Comments<string>(components.comments);

/** A second client on the named `annotations` mount — proves mount-safe isolation. */
export const annotations = new Comments<string>(components.annotations);

/**
 * A strict client that validates the body against a host parser — proves the
 * `bodyValidator` boundary on write and read (here: a non-empty string body).
 */
export const strict = new Comments<string>(components.comments, {
  bodyValidator: (value) => {
    if (typeof value !== "string" || value.length === 0) {
      throw new Error("invalid body: expected a non-empty string");
    }
    return value;
  },
});
