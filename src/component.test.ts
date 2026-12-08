/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";

import { api } from "./component/_generated/api.js";
import schema from "./component/schema.js";
import { MAX_REF_LENGTH } from "./shared.js";

const modules = import.meta.glob("./component/**/*.ts");

function setup() {
  return convexTest(schema, modules);
}

async function insertLegacy(
  t: ReturnType<typeof setup>,
  status: "deleted" | "open" | "resolved",
) {
  await t.run(async (ctx) => {
    await ctx.db.insert("comments", {
      authorRef: "legacy",
      body: "x",
      createdAt: 0,
      resourceRef: "doc",
      status,
      updatedAt: 0,
    });
  });
}

/** The id of the first stored comment, if any. */
async function firstCommentId(t: ReturnType<typeof setup>) {
  return t.run(async (ctx) => {
    const row = await ctx.db.query("comments").first();
    return row?._id;
  });
}

async function insertOverLong(
  t: ReturnType<typeof setup>,
  resourceRef: string,
  authorRef: string,
) {
  return t.run((ctx) =>
    ctx.db.insert("comments", {
      authorRef,
      body: "old",
      createdAt: 0,
      resourceRef,
      status: "open",
      updatedAt: 0,
    }),
  );
}

describe("comments component — maintained visible count", () => {
  test("count reads the maintained counter instead of scanning comments", async () => {
    const t = setup();
    await t.mutation(api.mutations.post, {
      authorRef: "a",
      body: "hi",
      resourceRef: "doc",
    });
    await insertLegacy(t, "open");
    expect(await t.query(api.queries.count, { resourceRef: "doc" })).toBe(1);
    const counters = await t.run((ctx) =>
      ctx.db.query("resourceCounts").collect(),
    );
    expect(counters).toMatchObject([{ resourceRef: "doc", visible: 1 }]);
  });

  test("legacy resources stay on the scan fallback and never get a partial counter", async () => {
    const t = setup();
    await insertLegacy(t, "open");
    await insertLegacy(t, "resolved");
    await insertLegacy(t, "deleted");
    expect(await t.query(api.queries.count, { resourceRef: "doc" })).toBe(2);
    await t.mutation(api.mutations.post, {
      authorRef: "a",
      body: "hi",
      resourceRef: "doc",
    });
    expect(await t.query(api.queries.count, { resourceRef: "doc" })).toBe(3);
    expect(
      await t.run((ctx) => ctx.db.query("resourceCounts").collect()),
    ).toEqual([]);
  });

  test("remove on a legacy resource stays exact through the fallback; repeat remove is a no-op", async () => {
    const t = setup();
    await insertLegacy(t, "open");
    const legacyId = await firstCommentId(t);
    expect(legacyId).toBeDefined();
    if (legacyId === undefined) return;
    await t.mutation(api.mutations.remove, {
      authorRef: "legacy",
      commentId: legacyId,
    });
    await t.mutation(api.mutations.remove, {
      authorRef: "legacy",
      commentId: legacyId,
    });
    expect(await t.query(api.queries.count, { resourceRef: "doc" })).toBe(0);
  });

  test("resolve and reopen keep the count; remove decrements; other resources are independent", async () => {
    const t = setup();
    const { commentId } = await t.mutation(api.mutations.post, {
      authorRef: "a",
      body: "1",
      resourceRef: "doc",
    });
    await t.mutation(api.mutations.post, {
      authorRef: "b",
      body: "2",
      parentId: commentId,
      resourceRef: "doc",
    });
    await t.mutation(api.mutations.post, {
      authorRef: "a",
      body: "3",
      resourceRef: "other",
    });
    await t.mutation(api.mutations.resolve, {
      authorRef: "a",
      commentId,
      resolved: true,
    });
    expect(await t.query(api.queries.count, { resourceRef: "doc" })).toBe(2);
    await t.mutation(api.mutations.resolve, {
      authorRef: "a",
      commentId,
      resolved: false,
    });
    await t.mutation(api.mutations.remove, { authorRef: "a", commentId });
    expect(await t.query(api.queries.count, { resourceRef: "doc" })).toBe(1);
    expect(await t.query(api.queries.count, { resourceRef: "other" })).toBe(1);
  });
});

describe("comments component — writes stay within transaction limits", () => {
  test("post and remove succeed on a legacy resource larger than the read limit", async () => {
    const t = convexTest({ modules, schema, transactionLimits: true });
    const body = "x".repeat(512 * 1024);
    for (const index of Array.from({ length: 34 }).keys()) {
      await t.run(async (ctx) => {
        await ctx.db.insert("comments", {
          authorRef: "legacy",
          body,
          createdAt: index,
          resourceRef: "big",
          status: "open",
          updatedAt: index,
        });
      });
    }
    const { commentId } = await t.mutation(api.mutations.post, {
      authorRef: "a",
      body: "new",
      resourceRef: "big",
    });
    await t.mutation(api.mutations.remove, { authorRef: "a", commentId });
    const legacyId = await firstCommentId(t);
    if (legacyId === undefined) throw new Error("missing fixture");
    await t.mutation(api.mutations.remove, {
      authorRef: "legacy",
      commentId: legacyId,
    });
    expect(
      await t.run((ctx) => ctx.db.query("resourceCounts").collect()),
    ).toEqual([]);
  });
});

describe("comments component — ref length limit", () => {
  const atLimit = "x".repeat(MAX_REF_LENGTH);
  const overLimit = "x".repeat(MAX_REF_LENGTH + 1);
  const emojiAtLimit = "😀".repeat(MAX_REF_LENGTH / 2);
  const emojiOverLimit = `${emojiAtLimit}x`;
  const fields = ["resourceRef", "authorRef"] as const;
  // `[field]` follows the spread, so the long ref overrides the default.
  const postArguments = { authorRef: "a", body: "b", resourceRef: "doc" };

  test.each(fields)(
    "post accepts a %s of exactly MAX_REF_LENGTH code units",
    async (field) => {
      const t = setup();
      for (const ref of [atLimit, emojiAtLimit]) {
        expect(ref).toHaveLength(MAX_REF_LENGTH);
        const result = await t.mutation(api.mutations.post, {
          ...postArguments,
          [field]: ref,
        });
        expect(
          await t.query(api.queries.get, { commentId: result.commentId }),
        ).toMatchObject({ [field]: ref });
      }
    },
  );

  test.each(fields)(
    "post rejects a new %s one code unit over the limit with INVALID_REF",
    async (field) => {
      const t = setup();
      for (const ref of [overLimit, emojiOverLimit]) {
        expect(ref).toHaveLength(MAX_REF_LENGTH + 1);
        await expect(
          t.mutation(api.mutations.post, { ...postArguments, [field]: ref }),
        ).rejects.toMatchObject({ data: { code: "INVALID_REF" } });
      }
      expect(await t.run((ctx) => ctx.db.query("comments").collect())).toEqual(
        [],
      );
    },
  );

  test("the limit counts UTF-16 code units: 257 emoji are 514 units and are rejected", async () => {
    const t = setup();
    const emoji = "😀".repeat(MAX_REF_LENGTH / 2 + 1);
    expect(Array.from(emoji)).toHaveLength(MAX_REF_LENGTH / 2 + 1);
    await expect(
      t.mutation(api.mutations.post, {
        authorRef: "a",
        body: "b",
        resourceRef: emoji,
      }),
    ).rejects.toMatchObject({ data: { code: "INVALID_REF" } });
  });

  test("an over-long resource that already has comments stays readable and open to new posts", async () => {
    const t = setup();
    const legacyId = await insertOverLong(t, overLimit, "legacy");
    expect(
      await t.query(api.queries.get, { commentId: legacyId }),
    ).toMatchObject({ resourceRef: overLimit });
    expect(await t.query(api.queries.count, { resourceRef: overLimit })).toBe(
      1,
    );
    const { commentId } = await t.mutation(api.mutations.post, {
      authorRef: "a",
      body: "new",
      resourceRef: overLimit,
    });
    await t.mutation(api.mutations.post, {
      authorRef: "b",
      body: "reply",
      parentId: legacyId,
      resourceRef: overLimit,
    });
    const page = await t.query(api.queries.list, {
      // eslint-disable-next-line unicorn/no-null -- Convex pagination takes a null first-page cursor
      paginationOpts: { cursor: null, numItems: 10 },
      resourceRef: overLimit,
    });
    expect(page.page.map((c) => c.commentId)).toEqual([legacyId, commentId]);
    expect(await t.query(api.queries.count, { resourceRef: overLimit })).toBe(
      3,
    );
  });

  test("an over-long author that already has comments can keep posting, on any resource", async () => {
    const t = setup();
    await insertOverLong(t, "doc", overLimit);
    const { commentId } = await t.mutation(api.mutations.post, {
      authorRef: overLimit,
      body: "new",
      resourceRef: "other",
    });
    expect(await t.query(api.queries.get, { commentId })).toMatchObject({
      authorRef: overLimit,
      resourceRef: "other",
    });
  });

  test("grandfathering is per ref: a known over-long resource does not admit a new over-long author", async () => {
    const t = setup();
    await insertOverLong(t, overLimit, "legacy");
    await expect(
      t.mutation(api.mutations.post, {
        authorRef: `${overLimit}y`,
        body: "b",
        resourceRef: overLimit,
      }),
    ).rejects.toMatchObject({ data: { code: "INVALID_REF" } });
  });

  test("an over-long ref counts as new again once all its comments are pruned", async () => {
    const t = setup();
    const id = await insertOverLong(t, overLimit, "legacy");
    await t.run((ctx) =>
      ctx.db.patch("comments", id, { body: undefined, status: "deleted" }),
    );
    const { commentId } = await t.mutation(api.mutations.post, {
      authorRef: "a",
      body: "b",
      resourceRef: overLimit,
    });
    await t.mutation(api.mutations.remove, { authorRef: "a", commentId });
    await t.mutation(api.mutations.prune, {
      batch: 10,
      before: Date.now() + 60_000,
    });
    expect(await t.run((ctx) => ctx.db.query("comments").collect())).toEqual(
      [],
    );
    await expect(
      t.mutation(api.mutations.post, {
        authorRef: "a",
        body: "b",
        resourceRef: overLimit,
      }),
    ).rejects.toMatchObject({ data: { code: "INVALID_REF" } });
  });

  test("edit, resolve and remove keep working on a row with over-long refs and leave the refs unchanged", async () => {
    const t = setup();
    const id = await insertOverLong(t, overLimit, overLimit);
    await t.mutation(api.mutations.edit, {
      authorRef: overLimit,
      body: "edited",
      commentId: id,
    });
    await t.mutation(api.mutations.resolve, {
      authorRef: overLimit,
      commentId: id,
      resolved: true,
    });
    expect(await t.query(api.queries.get, { commentId: id })).toMatchObject({
      authorRef: overLimit,
      body: "edited",
      resourceRef: overLimit,
      status: "resolved",
    });
    await t.mutation(api.mutations.remove, {
      authorRef: overLimit,
      commentId: id,
    });
    expect(await t.query(api.queries.get, { commentId: id })).toMatchObject({
      authorRef: overLimit,
      resourceRef: overLimit,
      status: "deleted",
    });
    expect(await t.query(api.queries.count, { resourceRef: overLimit })).toBe(
      0,
    );
  });
});
