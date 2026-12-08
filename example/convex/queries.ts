import { paginationOptsValidator } from "convex/server";
import { v } from "convex/values";

import { query } from "./_generated/server";
import { annotations, comments, strict } from "./clients";
import { commentView, paginated } from "./validators";

export const get = query({
  args: { commentId: v.string() },
  handler: (ctx, a) => comments.get(ctx, a.commentId),
  returns: v.union(v.null(), commentView),
});

export const list = query({
  args: {
    includeDeleted: v.optional(v.boolean()),
    paginationOpts: paginationOptsValidator,
    parentId: v.optional(v.string()),
    resourceRef: v.string(),
  },
  handler: (ctx, a) =>
    comments.list(ctx, a.resourceRef, a.paginationOpts, {
      ...(a.includeDeleted === undefined
        ? {}
        : { includeDeleted: a.includeDeleted }),
      ...(a.parentId === undefined ? {} : { parentId: a.parentId }),
    }),
  returns: paginated,
});

export const count = query({
  args: { resourceRef: v.string() },
  handler: (ctx, a) => comments.count(ctx, a.resourceRef),
  returns: v.number(),
});

export const countAnnotations = query({
  args: { resourceRef: v.string() },
  handler: (ctx, a) => annotations.count(ctx, a.resourceRef),
  returns: v.number(),
});

export const getStrict = query({
  args: { commentId: v.string() },
  handler: (ctx, a) => strict.get(ctx, a.commentId),
  returns: v.union(v.null(), commentView),
});

export const listStrict = query({
  args: { paginationOpts: paginationOptsValidator, resourceRef: v.string() },
  handler: (ctx, a) => strict.list(ctx, a.resourceRef, a.paginationOpts),
  returns: paginated,
});

export const getResourceTitle = query({
  args: { resourceRef: v.string() },
  handler: async (ctx, { resourceRef }) => {
    const row = await ctx.db
      .query("resources")
      .withIndex("by_resource", (q) => q.eq("resourceRef", resourceRef))
      .unique();
    return row?.title ?? null;
  },
  returns: v.union(v.null(), v.string()),
});
