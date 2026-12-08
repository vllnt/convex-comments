import { v } from "convex/values";

/** Opaque host comment body, passed to the client unchanged so its `bodyValidator` decides. */
export const bodyValue = v.any();

export const commentView = v.object({
  authorRef: v.string(),
  body: v.optional(bodyValue),
  commentId: v.string(),
  createdAt: v.number(),
  editedAt: v.optional(v.number()),
  parentId: v.optional(v.string()),
  resourceRef: v.string(),
  status: v.union(
    v.literal("open"),
    v.literal("resolved"),
    v.literal("deleted"),
  ),
  updatedAt: v.number(),
});

export const paginated = v.object({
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
});
