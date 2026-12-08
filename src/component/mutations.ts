import { ConvexError, v } from "convex/values";

import { DEFAULT_RETENTION_MS, MAX_REF_LENGTH } from "../shared.js";

import { api } from "./_generated/api.js";
import type { Doc, Id } from "./_generated/dataModel.js";
import { mutation, type MutationCtx } from "./_generated/server.js";
import { jsonValue } from "./validators.js";

async function adjustVisible(
  ctx: MutationCtx,
  resourceRef: string,
  delta: number,
): Promise<void> {
  const counter = await ctx.db
    .query("resourceCounts")
    .withIndex("by_resource", (q) => q.eq("resourceRef", resourceRef))
    .unique();
  if (counter !== null) {
    await ctx.db.patch("resourceCounts", counter._id, {
      visible: counter.visible + delta,
    });
    return;
  }
  const anyComment = await ctx.db
    .query("comments")
    .withIndex("by_resource", (q) => q.eq("resourceRef", resourceRef))
    .first();
  if (anyComment === null) {
    await ctx.db.insert("resourceCounts", { resourceRef, visible: delta });
  }
}

async function assertKnownOrShortReferences(
  ctx: MutationCtx,
  resourceRef: string,
  authorRef: string,
): Promise<void> {
  const newLongResource =
    resourceRef.length > MAX_REF_LENGTH &&
    (await ctx.db
      .query("comments")
      .withIndex("by_resource", (q) => q.eq("resourceRef", resourceRef))
      .first()) === null;
  const newLongAuthor =
    authorRef.length > MAX_REF_LENGTH &&
    (await ctx.db
      .query("comments")
      .withIndex("by_author", (q) => q.eq("authorRef", authorRef))
      .first()) === null;
  if (newLongResource || newLongAuthor) {
    throw new ConvexError({
      code: "INVALID_REF",
      message: `a new resourceRef or authorRef must be at most ${MAX_REF_LENGTH} UTF-16 code units`,
    });
  }
}

/**
 * Throws unless `parentId` names a live comment on the same `resourceRef`.
 */
async function assertReplyParent(
  ctx: MutationCtx,
  resourceRef: string,
  parentId: Id<"comments">,
): Promise<void> {
  const parent = await ctx.db.get("comments", parentId);
  if (parent === null) {
    throw new ConvexError({
      code: "PARENT_NOT_FOUND",
      message: `parent comment "${parentId}" not found`,
    });
  }
  if (parent.resourceRef !== resourceRef) {
    throw new ConvexError({
      code: "PARENT_MISMATCH",
      message: `parent comment belongs to a different resource`,
    });
  }
  if (parent.status === "deleted") {
    throw new ConvexError({
      code: "PARENT_DELETED",
      message: `cannot reply under a deleted comment`,
    });
  }
}

/**
 * Post a comment on a resource and return its id. The comment is inserted `open`
 * with `createdAt`/`updatedAt` stamped from the server clock (`Date.now()` inside
 * the handler — never caller-supplied). `resourceRef` (the thing commented on) and
 * `authorRef` (who wrote it) are opaque host refs the component never inspects;
 * `body` is opaque host data narrowed by the host's `bodyValidator` at the client
 * boundary. `parentId`, when given, threads this comment as a reply to an existing
 * comment.
 *
 * @throws `ConvexError({ code: "INVALID_REF" })` when `resourceRef` or `authorRef` is
 *   empty — an empty author ref would make the comment editable by any caller that
 *   also passes an empty ref — or when either ref is longer than `MAX_REF_LENGTH`
 *   (512 UTF-16 code units, the JavaScript string length) and has no comments yet.
 *   A ref that already has comments, stored by an older version, stays accepted.
 * @throws `ConvexError({ code: "PARENT_NOT_FOUND" })` when `parentId` names no
 *   comment.
 * @throws `ConvexError({ code: "PARENT_MISMATCH" })` when the parent belongs to a
 *   different resource — a reply must live on the same resource as its parent.
 * @throws `ConvexError({ code: "PARENT_DELETED" })` when the parent is soft-deleted
 *   — you cannot reply under a removed comment.
 */
export const post = mutation({
  args: {
    authorRef: v.string(),
    body: jsonValue,
    parentId: v.optional(v.id("comments")),
    resourceRef: v.string(),
  },
  handler: async (ctx, args) => {
    if (args.resourceRef === "" || args.authorRef === "") {
      throw new ConvexError({
        code: "INVALID_REF",
        message: "resourceRef and authorRef must be non-empty",
      });
    }
    await assertKnownOrShortReferences(ctx, args.resourceRef, args.authorRef);
    if (args.parentId !== undefined) {
      await assertReplyParent(ctx, args.resourceRef, args.parentId);
    }

    await adjustVisible(ctx, args.resourceRef, 1);
    const now = Date.now();
    const commentId = await ctx.db.insert("comments", {
      authorRef: args.authorRef,
      body: args.body,
      createdAt: now,
      ...(args.parentId === undefined ? {} : { parentId: args.parentId }),
      resourceRef: args.resourceRef,
      status: "open",
      updatedAt: now,
    });
    return { commentId };
  },
  returns: v.object({ commentId: v.id("comments") }),
});

/**
 * Edit a comment's body. Only the original author may edit — a non-author caller
 * is rejected (`NOT_AUTHOR`). A soft-deleted comment cannot be edited
 * (`DELETED`). Records `editedAt` (and `updatedAt`) from the server clock; the
 * new `body` is opaque host data narrowed at the client boundary.
 *
 * @throws `ConvexError({ code: "NOT_FOUND" })` when no comment has `commentId`.
 * @throws `ConvexError({ code: "NOT_AUTHOR" })` when `authorRef` is not the author.
 * @throws `ConvexError({ code: "DELETED" })` when the comment is soft-deleted.
 */
export const edit = mutation({
  args: {
    authorRef: v.string(),
    body: jsonValue,
    commentId: v.id("comments"),
  },
  handler: async (ctx, args) => {
    const comment = await ctx.db.get("comments", args.commentId);
    if (comment === null) {
      throw new ConvexError({
        code: "NOT_FOUND",
        message: `comment "${args.commentId}" not found`,
      });
    }
    if (comment.authorRef !== args.authorRef) {
      throw new ConvexError({
        code: "NOT_AUTHOR",
        message: `only the author may edit this comment`,
      });
    }
    if (comment.status === "deleted") {
      throw new ConvexError({
        code: "DELETED",
        message: `comment "${args.commentId}" is deleted and cannot be edited`,
      });
    }

    const now = Date.now();
    await ctx.db.patch("comments", comment._id, {
      body: args.body,
      editedAt: now,
      updatedAt: now,
    });
    return null;
  },
  returns: v.null(),
});

/**
 * Soft-delete a comment. Only the original author may delete it (`NOT_AUTHOR`).
 * The row is kept (its replies are preserved) but moved to `deleted` status with
 * its `body` cleared, so the prune cron can sweep it after the retention window.
 * Idempotent for its author — re-deleting an already-deleted comment is a no-op;
 * a non-author gets `NOT_AUTHOR` first, because authorship is checked before status.
 *
 * @throws `ConvexError({ code: "NOT_FOUND" })` when no comment has `commentId`.
 * @throws `ConvexError({ code: "NOT_AUTHOR" })` when `authorRef` is not the author.
 */
export const remove = mutation({
  args: { authorRef: v.string(), commentId: v.id("comments") },
  handler: async (ctx, args) => {
    const comment = await ctx.db.get("comments", args.commentId);
    if (comment === null) {
      throw new ConvexError({
        code: "NOT_FOUND",
        message: `comment "${args.commentId}" not found`,
      });
    }
    if (comment.authorRef !== args.authorRef) {
      throw new ConvexError({
        code: "NOT_AUTHOR",
        message: `only the author may delete this comment`,
      });
    }
    if (comment.status === "deleted") {
      return null;
    }
    await adjustVisible(ctx, comment.resourceRef, -1);
    await ctx.db.patch("comments", comment._id, {
      body: undefined,
      status: "deleted",
      updatedAt: Date.now(),
    });
    return null;
  },
  returns: v.null(),
});

/**
 * Toggle a comment's resolved state. Only the original author may resolve/reopen
 * (`NOT_AUTHOR`); a soft-deleted comment cannot be resolved (`DELETED`). Setting
 * `resolved: true` moves an `open` comment to `resolved`; `false` reopens it. The
 * target is idempotent — setting the state it already holds is a no-op.
 *
 * @throws `ConvexError({ code: "NOT_FOUND" })` when no comment has `commentId`.
 * @throws `ConvexError({ code: "NOT_AUTHOR" })` when `authorRef` is not the author.
 * @throws `ConvexError({ code: "DELETED" })` when the comment is soft-deleted.
 */
export const resolve = mutation({
  args: {
    authorRef: v.string(),
    commentId: v.id("comments"),
    resolved: v.boolean(),
  },
  handler: async (ctx, args) => {
    const comment = await ctx.db.get("comments", args.commentId);
    if (comment === null) {
      throw new ConvexError({
        code: "NOT_FOUND",
        message: `comment "${args.commentId}" not found`,
      });
    }
    if (comment.authorRef !== args.authorRef) {
      throw new ConvexError({
        code: "NOT_AUTHOR",
        message: `only the author may resolve this comment`,
      });
    }
    if (comment.status === "deleted") {
      throw new ConvexError({
        code: "DELETED",
        message: `comment "${args.commentId}" is deleted and cannot be resolved`,
      });
    }
    const target = args.resolved ? "resolved" : "open";
    if (comment.status === target) {
      return null;
    }
    await ctx.db.patch("comments", comment._id, {
      status: target,
      updatedAt: Date.now(),
    });
    return null;
  },
  returns: v.null(),
});

/**
 * Throws unless `batch` is an integer in 1..500 and `before`, when given, is
 * finite.
 */
function assertPruneArguments(batch: number, before: number | undefined): void {
  if (
    !Number.isFinite(batch) ||
    !Number.isInteger(batch) ||
    batch < 1 ||
    batch > 500
  ) {
    throw new ConvexError({
      code: "INVALID_BATCH",
      message: "batch must be an integer between 1 and 500",
    });
  }
  if (before !== undefined && !Number.isFinite(before)) {
    throw new ConvexError({
      code: "INVALID_BEFORE",
      message: "before must be finite",
    });
  }
}

/** Deletes the rows that have no replies and returns the count it deleted. */
async function deleteLeaves(
  ctx: MutationCtx,
  rows: Doc<"comments">[],
): Promise<number> {
  const replies = await Promise.all(
    rows.map((row) =>
      ctx.db
        .query("comments")
        .withIndex("by_resource_parent", (q) =>
          q.eq("resourceRef", row.resourceRef).eq("parentId", row._id),
        )
        .first(),
    ),
  );
  const leaves = rows.filter((_, index) => replies[index] === null);
  await Promise.all(leaves.map((row) => ctx.db.delete("comments", row._id)));
  return leaves.length;
}

/**
 * Delete a bounded page of soft-deleted leaf comments older than the retention
 * cutoff. A tombstone with replies is preserved so those replies never end up with a
 * dangling `parentId`. The cursor walks past blocked parents. After every full
 * sweep that removed any leaves, a fresh sweep starts (catching ancestors that
 * became leaves); the chain stops after a sweep that removes nothing.
 */
export const prune = mutation({
  args: {
    batch: v.number(),
    before: v.optional(v.number()),
    cursor: v.optional(v.union(v.string(), v.null())),
    removedInSweep: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    assertPruneArguments(args.batch, args.before);

    const before = args.before ?? Date.now() - DEFAULT_RETENTION_MS;
    const page = await ctx.db
      .query("comments")
      .withIndex("by_status_updated", (q) =>
        q.eq("status", "deleted").lt("updatedAt", before),
      )
      .paginate({ cursor: args.cursor ?? null, numItems: args.batch });

    const removed = await deleteLeaves(ctx, page.page);

    const removedInSweep = (args.removedInSweep ?? 0) + removed;
    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, api.mutations.prune, {
        batch: args.batch,
        before,
        cursor: page.continueCursor,
        removedInSweep,
      });
    } else if (removedInSweep > 0) {
      await ctx.scheduler.runAfter(0, api.mutations.prune, {
        batch: args.batch,
        before,
        cursor: null,
        removedInSweep: 0,
      });
    }
    return removed;
  },
  returns: v.number(),
});
