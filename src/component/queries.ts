import { paginationOptsValidator } from "convex/server";
import { v } from "convex/values";

import { VISIBLE_STATUSES } from "../shared.js";

import type { Doc } from "./_generated/dataModel.js";
import { query } from "./_generated/server.js";
import { commentView } from "./validators.js";

/** Project a stored comment row to its public view (exposes the id as a string). */
function view(comment: Doc<"comments">) {
  return {
    authorRef: comment.authorRef,
    body: comment.body,
    commentId: comment._id,
    createdAt: comment.createdAt,
    ...(comment.editedAt === undefined ? {} : { editedAt: comment.editedAt }),
    ...(comment.parentId === undefined ? {} : { parentId: comment.parentId }),
    resourceRef: comment.resourceRef,
    status: comment.status,
    updatedAt: comment.updatedAt,
  };
}

/** The current view of one comment, or `null` if no such id is held. */
export const get = query({
  args: { commentId: v.id("comments") },
  handler: async (ctx, args) => {
    const comment = await ctx.db.get("comments", args.commentId);
    return comment === null ? null : view(comment);
  },
  returns: v.union(v.null(), commentView),
});

/**
 * Page comments on one `resourceRef`, oldest first. By default only top-level
 * comments are returned (`parentId === undefined`); pass `parentId` to page one
 * comment's direct replies via the `by_resource_parent` index. Soft-deleted
 * comments are excluded unless `includeDeleted` is set, so a removed comment's
 * still-visible replies are reachable only through it. Returns the standard
 * Convex paginated envelope (`page`, `isDone`, `continueCursor`) so the host can
 * render a thread reactively.
 */
export const list = query({
  args: {
    includeDeleted: v.optional(v.boolean()),
    paginationOpts: paginationOptsValidator,
    parentId: v.optional(v.id("comments")),
    resourceRef: v.string(),
  },
  handler: async (ctx, args) => {
    // `by_resource_parent` keys on (resourceRef, parentId): an omitted `parentId`
    // pages the resource's top level (root comments, `parentId === undefined`); a
    // given `parentId` pages that comment's direct replies.
    const base = ctx.db
      .query("comments")
      .withIndex("by_resource_parent", (q) =>
        q.eq("resourceRef", args.resourceRef).eq("parentId", args.parentId),
      );

    const filtered = args.includeDeleted
      ? base
      : base.filter((q) => q.neq(q.field("status"), "deleted"));

    const result = await filtered.order("asc").paginate(args.paginationOpts);
    return { ...result, page: result.page.map(view) };
  },
  returns: v.object({
    continueCursor: v.string(),
    isDone: v.boolean(),
    page: v.array(commentView),
    pageStatus: v.optional(
      v.union(
        v.literal("SplitRecommended"),
        v.literal("SplitRequired"),
        v.null(),
      ),
    ),
    splitCursor: v.optional(v.union(v.string(), v.null())),
  }),
});

/**
 * Count the visible (non-deleted) comments on one `resourceRef`. Reads the
 * resource's maintained `resourceCounts` row (one document); a resource that
 * already had comments before that table existed has no row and falls back to
 * scanning its `by_resource` slice. Soft-deleted comments are never counted.
 */
export const count = query({
  args: { resourceRef: v.string() },
  handler: async (ctx, args) => {
    const counter = await ctx.db
      .query("resourceCounts")
      .withIndex("by_resource", (q) => q.eq("resourceRef", args.resourceRef))
      .unique();
    if (counter !== null) {
      return counter.visible;
    }
    const all = await ctx.db
      .query("comments")
      .withIndex("by_resource", (q) => q.eq("resourceRef", args.resourceRef))
      .collect();
    return all.filter((c) => VISIBLE_STATUSES.has(c.status)).length;
  },
  returns: v.number(),
});
