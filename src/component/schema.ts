import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

import { commentStatus, jsonValue } from "./validators.js";

/**
 * Sandboxed table — the comment tree's own concern. A comment is attached to an
 * opaque host `resourceRef` (the thing being commented on) and authored by an
 * opaque `authorRef`; the host owns the meaning of both. `parentId` is the opaque
 * id of the comment this one replies to (absent at the top level), so the tree is
 * a self-referential thread. `body` is opaque host data (cleared on soft-delete);
 * `status` tracks the lifecycle. `editedAt` records the last edit, distinct from
 * `updatedAt` (any write).
 *
 * The four indexes serve: list/count one resource oldest-first (`by_resource`),
 * walk one parent's direct replies (`by_resource_parent`), find whether an
 * over-long author ref already has comments on `post` (`by_author`), and the
 * retention sweep of soft-deleted rows (`by_status_updated`).
 */
export default defineSchema({
  comments: defineTable({
    authorRef: v.string(),
    body: v.optional(jsonValue),
    createdAt: v.number(),
    editedAt: v.optional(v.number()),
    parentId: v.optional(v.id("comments")),
    resourceRef: v.string(),
    status: commentStatus,
    updatedAt: v.number(),
  })
    .index("by_resource", ["resourceRef", "createdAt"])
    .index("by_resource_parent", ["resourceRef", "parentId", "createdAt"])
    .index("by_author", ["authorRef", "createdAt"])
    .index("by_status_updated", ["status", "updatedAt"]),
  resourceCounts: defineTable({
    resourceRef: v.string(),
    visible: v.number(),
  }).index("by_resource", ["resourceRef"]),
});
