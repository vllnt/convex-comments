import { v } from "convex/values";

import { mutation } from "./_generated/server";
import { annotations, comments, strict } from "./clients";
import { bodyValue } from "./validators";

export const post = mutation({
  args: {
    authorRef: v.string(),
    body: v.string(),
    parentId: v.optional(v.string()),
    resourceRef: v.string(),
  },
  handler: (ctx, a) =>
    comments.post(ctx, a.resourceRef, a.authorRef, a.body, a.parentId),
  returns: v.object({ commentId: v.string() }),
});

export const edit = mutation({
  args: { authorRef: v.string(), body: v.string(), commentId: v.string() },
  handler: (ctx, a) => comments.edit(ctx, a.commentId, a.authorRef, a.body),
  returns: v.null(),
});

export const remove = mutation({
  args: { authorRef: v.string(), commentId: v.string() },
  handler: (ctx, a) => comments.remove(ctx, a.commentId, a.authorRef),
  returns: v.null(),
});

export const resolve = mutation({
  args: {
    authorRef: v.string(),
    commentId: v.string(),
    resolved: v.optional(v.boolean()),
  },
  handler: (ctx, a) =>
    comments.resolve(ctx, a.commentId, a.authorRef, a.resolved),
  returns: v.null(),
});

export const prune = mutation({
  args: { batch: v.optional(v.number()), before: v.optional(v.number()) },
  handler: (ctx, a) =>
    comments.prune(ctx, {
      ...(a.batch === undefined ? {} : { batch: a.batch }),
      ...(a.before === undefined ? {} : { before: a.before }),
    }),
  returns: v.number(),
});

/** Named-mount variants — prove a second instance is independent. */
export const postAnnotation = mutation({
  args: { authorRef: v.string(), body: v.string(), resourceRef: v.string() },
  handler: (ctx, a) =>
    annotations.post(ctx, a.resourceRef, a.authorRef, a.body),
  returns: v.object({ commentId: v.string() }),
});

export const pruneAnnotations = mutation({
  args: {},
  handler: (ctx) => annotations.prune(ctx),
  returns: v.number(),
});

/** Strict-client variants — exercise the body validator. */
export const postStrict = mutation({
  args: { authorRef: v.string(), body: bodyValue, resourceRef: v.string() },
  // eslint-disable-next-line @typescript-eslint/no-unsafe-argument -- the example passes raw host data so the client's bodyValidator decides
  handler: (ctx, a) => strict.post(ctx, a.resourceRef, a.authorRef, a.body),
  returns: v.object({ commentId: v.string() }),
});

export const editStrict = mutation({
  args: { authorRef: v.string(), body: bodyValue, commentId: v.string() },
  // eslint-disable-next-line @typescript-eslint/no-unsafe-argument -- the example passes raw host data so the client's bodyValidator decides
  handler: (ctx, a) => strict.edit(ctx, a.commentId, a.authorRef, a.body),
  returns: v.null(),
});

/**
 * Host-side resource helper — writes the host's own `resources` table, wholly
 * outside the component's sandbox, proving host/component table isolation.
 */
export const addResource = mutation({
  args: { resourceRef: v.string(), title: v.string() },
  handler: async (ctx, { resourceRef, title }) => {
    await ctx.db.insert("resources", { resourceRef, title });
    return null;
  },
  returns: v.null(),
});
