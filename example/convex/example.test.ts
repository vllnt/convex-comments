import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import crons, { PRUNE_BATCH, PRUNE_INTERVAL } from "../../src/component/crons";
import { register } from "../../src/test";

import { api } from "./_generated/api";
import { comments } from "./clients";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");

function setup() {
  const t = convexTest(schema, modules);
  register(t); // default "comments" mount
  register(t, "annotations"); // second named mount — proves mount-safety
  return t;
}

async function expectCode(call: Promise<unknown>, code: string): Promise<void> {
  await expect(call).rejects.toMatchObject({ data: { code } });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("comments — happy path (post → list → count)", () => {
  test("post a top-level comment, then read it back", async () => {
    const t = setup();
    const { commentId } = await t.mutation(api.mutations.post, {
      authorRef: "user:7",
      body: "hello",
      resourceRef: "post:1",
    });
    const c = await t.query(api.queries.get, { commentId });
    expect(c?.resourceRef).toBe("post:1");
    expect(c?.authorRef).toBe("user:7");
    expect(c?.body).toBe("hello");
    expect(c?.status).toBe("open");
    expect(c?.parentId).toBeUndefined();
    expect(c?.editedAt).toBeUndefined();
    expect(c?.createdAt).toBe(0);
    expect(c?.updatedAt).toBe(0);
  });

  test("threaded reply links to its parent and pages under it", async () => {
    const t = setup();
    const { commentId: parent } = await t.mutation(api.mutations.post, {
      authorRef: "user:7",
      body: "top",
      resourceRef: "post:1",
    });
    vi.setSystemTime(10);
    const { commentId: reply } = await t.mutation(api.mutations.post, {
      authorRef: "user:9",
      body: "reply",
      parentId: parent,
      resourceRef: "post:1",
    });
    const r = await t.query(api.queries.get, { commentId: reply });
    expect(r?.parentId).toBe(parent);

    // top level pages only the parent (not the reply)
    const top = await t.query(api.queries.list, {
      paginationOpts: { cursor: null, numItems: 10 },
      resourceRef: "post:1",
    });
    expect(top.page.map((c) => c.commentId)).toEqual([parent]);

    // the reply pages under its parent
    const replies = await t.query(api.queries.list, {
      paginationOpts: { cursor: null, numItems: 10 },
      parentId: parent,
      resourceRef: "post:1",
    });
    expect(replies.page.map((c) => c.commentId)).toEqual([reply]);
  });

  test("list returns the resource's comments oldest first", async () => {
    const t = setup();
    await t.mutation(api.mutations.post, {
      authorRef: "u",
      body: "a",
      resourceRef: "r",
    });
    vi.setSystemTime(10);
    await t.mutation(api.mutations.post, {
      authorRef: "u",
      body: "b",
      resourceRef: "r",
    });
    vi.setSystemTime(20);
    await t.mutation(api.mutations.post, {
      authorRef: "u",
      body: "c",
      resourceRef: "r",
    });
    const page = await t.query(api.queries.list, {
      paginationOpts: { cursor: null, numItems: 10 },
      resourceRef: "r",
    });
    expect(page.page.map((c) => c.body)).toEqual(["a", "b", "c"]);
    expect(page.isDone).toBe(true);
  });

  test("list respects page size and returns a continue cursor", async () => {
    const t = setup();
    for (const index of [0, 1, 2]) {
      vi.setSystemTime(index);
      await t.mutation(api.mutations.post, {
        authorRef: "u",
        body: `c${index}`,
        resourceRef: "r",
      });
    }
    const first = await t.query(api.queries.list, {
      paginationOpts: { cursor: null, numItems: 2 },
      resourceRef: "r",
    });
    expect(first.page).toHaveLength(2);
    expect(first.isDone).toBe(false);
    const second = await t.query(api.queries.list, {
      paginationOpts: { cursor: first.continueCursor, numItems: 2 },
      resourceRef: "r",
    });
    expect(second.page).toHaveLength(1);
    expect(second.isDone).toBe(true);
  });

  test("count tallies only the visible comments", async () => {
    const t = setup();
    expect(await t.query(api.queries.count, { resourceRef: "r" })).toBe(0);
    await t.mutation(api.mutations.post, {
      authorRef: "u",
      body: "a",
      resourceRef: "r",
    });
    await t.mutation(api.mutations.post, {
      authorRef: "u",
      body: "b",
      resourceRef: "r",
    });
    expect(await t.query(api.queries.count, { resourceRef: "r" })).toBe(2);
  });

  test("list on an empty resource returns an empty done page", async () => {
    const t = setup();
    const r = await t.query(api.queries.list, {
      paginationOpts: { cursor: null, numItems: 10 },
      resourceRef: "nobody",
    });
    expect(r.page).toEqual([]);
    expect(r.isDone).toBe(true);
    expect(await t.query(api.queries.count, { resourceRef: "nobody" })).toBe(0);
  });

  test("list with a parentId from another resource returns an empty page", async () => {
    const t = setup();
    const { commentId: parent } = await t.mutation(api.mutations.post, {
      authorRef: "u",
      body: "top",
      resourceRef: "post:1",
    });
    await t.mutation(api.mutations.post, {
      authorRef: "u",
      body: "reply",
      parentId: parent,
      resourceRef: "post:1",
    });
    const r = await t.query(api.queries.list, {
      paginationOpts: { cursor: null, numItems: 10 },
      parentId: parent,
      resourceRef: "post:2",
    });
    expect(r.page).toEqual([]);
    expect(r.isDone).toBe(true);
  });

  test("count includes resolved comments and replies", async () => {
    const t = setup();
    const { commentId: parent } = await t.mutation(api.mutations.post, {
      authorRef: "u",
      body: "top",
      resourceRef: "r",
    });
    await t.mutation(api.mutations.post, {
      authorRef: "v",
      body: "reply",
      parentId: parent,
      resourceRef: "r",
    });
    await t.mutation(api.mutations.resolve, {
      authorRef: "u",
      commentId: parent,
    });
    expect(await t.query(api.queries.count, { resourceRef: "r" })).toBe(2);
  });
});

describe("comments — edit / resolve", () => {
  test("the author edits the body and records editedAt", async () => {
    const t = setup();
    const { commentId } = await t.mutation(api.mutations.post, {
      authorRef: "u",
      body: "first",
      resourceRef: "r",
    });
    vi.setSystemTime(1000);
    await t.mutation(api.mutations.edit, {
      authorRef: "u",
      body: "second",
      commentId,
    });
    const c = await t.query(api.queries.get, { commentId });
    expect(c?.body).toBe("second");
    expect(c?.editedAt).toBe(1000);
    expect(c?.updatedAt).toBe(1000);
  });

  test("edit keeps a resolved comment resolved", async () => {
    const t = setup();
    const { commentId } = await t.mutation(api.mutations.post, {
      authorRef: "u",
      body: "first",
      resourceRef: "r",
    });
    await t.mutation(api.mutations.resolve, { authorRef: "u", commentId });
    vi.setSystemTime(2000);
    await t.mutation(api.mutations.edit, {
      authorRef: "u",
      body: "second",
      commentId,
    });
    const c = await t.query(api.queries.get, { commentId });
    expect(c?.status).toBe("resolved");
    expect(c?.body).toBe("second");
    expect(c?.editedAt).toBe(2000);
  });

  test("resolve toggles open → resolved → open (author only)", async () => {
    const t = setup();
    const { commentId } = await t.mutation(api.mutations.post, {
      authorRef: "u",
      body: "x",
      resourceRef: "r",
    });
    await t.mutation(api.mutations.resolve, { authorRef: "u", commentId });
    await expect(
      t.query(api.queries.get, { commentId }),
    ).resolves.toHaveProperty("status", "resolved");
    // resolved comments are not counted
    expect(await t.query(api.queries.count, { resourceRef: "r" })).toBe(1);
    await t.mutation(api.mutations.resolve, {
      authorRef: "u",
      commentId,
      resolved: false,
    });
    await expect(
      t.query(api.queries.get, { commentId }),
    ).resolves.toHaveProperty("status", "open");
  });

  test("resolve to the same state is an idempotent no-op", async () => {
    const t = setup();
    const { commentId } = await t.mutation(api.mutations.post, {
      authorRef: "u",
      body: "x",
      resourceRef: "r",
    });
    vi.setSystemTime(500);
    // already open → resolved:false is a no-op (updatedAt does not advance)
    await t.mutation(api.mutations.resolve, {
      authorRef: "u",
      commentId,
      resolved: false,
    });
    await expect(
      t.query(api.queries.get, { commentId }),
    ).resolves.toHaveProperty("updatedAt", 0);
  });
});

describe("comments — soft delete", () => {
  test("delete hides the comment, clears its body, and preserves replies", async () => {
    const t = setup();
    const { commentId: parent } = await t.mutation(api.mutations.post, {
      authorRef: "u",
      body: "top",
      resourceRef: "r",
    });
    const { commentId: reply } = await t.mutation(api.mutations.post, {
      authorRef: "u2",
      body: "reply",
      parentId: parent,
      resourceRef: "r",
    });
    await t.mutation(api.mutations.remove, {
      authorRef: "u",
      commentId: parent,
    });

    const deleted = await t.query(api.queries.get, { commentId: parent });
    expect(deleted?.status).toBe("deleted");
    expect(deleted?.body).toBeUndefined();
    // the reply row survives
    await expect(
      t.query(api.queries.get, { commentId: reply }),
    ).resolves.toHaveProperty("body", "reply");
    // a default list excludes the deleted parent
    const visible = await t.query(api.queries.list, {
      paginationOpts: { cursor: null, numItems: 10 },
      resourceRef: "r",
    });
    expect(visible.page.map((c) => c.commentId)).toEqual([]);
    // includeDeleted surfaces it
    const all = await t.query(api.queries.list, {
      includeDeleted: true,
      paginationOpts: { cursor: null, numItems: 10 },
      resourceRef: "r",
    });
    expect(all.page.map((c) => c.commentId)).toEqual([parent]);
    // the still-open reply remains visible — only the deleted parent dropped out
    expect(await t.query(api.queries.count, { resourceRef: "r" })).toBe(1);
    // the documented path reaches it: page the removed parent's replies
    const [removed] = all.page;
    if (removed === undefined) throw new Error("expected the removed parent");
    const replies = await t.query(api.queries.list, {
      paginationOpts: { cursor: null, numItems: 10 },
      parentId: removed.commentId,
      resourceRef: "r",
    });
    expect(replies.page.map((c) => c.commentId)).toEqual([reply]);
  });

  test("re-deleting an already-deleted comment is a no-op", async () => {
    const t = setup();
    const { commentId } = await t.mutation(api.mutations.post, {
      authorRef: "u",
      body: "x",
      resourceRef: "r",
    });
    await t.mutation(api.mutations.remove, { authorRef: "u", commentId });
    const deleted = await t.query(api.queries.get, { commentId });
    const deletedAt = deleted?.updatedAt;
    expect(deletedAt).toBeDefined();
    vi.setSystemTime(999);
    await t.mutation(api.mutations.remove, { authorRef: "u", commentId });
    // second remove returned at once — updatedAt unchanged from the first delete
    await expect(
      t.query(api.queries.get, { commentId }),
    ).resolves.toHaveProperty("updatedAt", deletedAt);
  });

  test("removing a deleted comment as another author is NOT_AUTHOR", async () => {
    const t = setup();
    const { commentId } = await t.mutation(api.mutations.post, {
      authorRef: "u",
      body: "x",
      resourceRef: "r",
    });
    await t.mutation(api.mutations.remove, { authorRef: "u", commentId });
    await expectCode(
      t.mutation(api.mutations.remove, { authorRef: "intruder", commentId }),
      "NOT_AUTHOR",
    );
  });

  test("includeDeleted shows a deleted row without its body", async () => {
    const t = setup();
    const { commentId } = await t.mutation(api.mutations.post, {
      authorRef: "u",
      body: "secret",
      resourceRef: "r",
    });
    await t.mutation(api.mutations.remove, { authorRef: "u", commentId });
    const all = await t.query(api.queries.list, {
      includeDeleted: true,
      paginationOpts: { cursor: null, numItems: 10 },
      resourceRef: "r",
    });
    expect(all.page).toHaveLength(1);
    expect(all.page[0]?.status).toBe("deleted");
    expect(all.page[0]?.body).toBeUndefined();
  });
});

describe("comments — adversarial (auth + lifecycle)", () => {
  test("get on a missing id returns null", async () => {
    const t = setup();
    const ghost = await t.mutation(api.mutations.post, {
      authorRef: "u",
      body: "x",
      resourceRef: "r",
    });
    await t.mutation(api.mutations.remove, {
      authorRef: "u",
      commentId: ghost.commentId,
    });
    await t.mutation(api.mutations.prune, { batch: 200, before: 10 });
    expect(
      await t.query(api.queries.get, { commentId: ghost.commentId }),
    ).toBeNull();
  });

  test("post rejects an empty resourceRef or authorRef", async () => {
    const t = setup();
    for (const references of [
      { authorRef: "u", resourceRef: "" },
      { authorRef: "", resourceRef: "r" },
    ]) {
      await expect(
        t.mutation(api.mutations.post, { ...references, body: "x" }),
      ).rejects.toThrow(/INVALID_REF/);
    }
    expect(await t.query(api.queries.count, { resourceRef: "" })).toBe(0);
  });

  test("edit by a non-author is rejected", async () => {
    const t = setup();
    const { commentId } = await t.mutation(api.mutations.post, {
      authorRef: "owner",
      body: "mine",
      resourceRef: "r",
    });
    await expect(
      t.mutation(api.mutations.edit, {
        authorRef: "intruder",
        body: "hacked",
        commentId,
      }),
    ).rejects.toThrow(/only the author/);
    await expect(
      t.query(api.queries.get, { commentId }),
    ).resolves.toHaveProperty("body", "mine");
  });

  test("delete by a non-author is rejected", async () => {
    const t = setup();
    const { commentId } = await t.mutation(api.mutations.post, {
      authorRef: "owner",
      body: "mine",
      resourceRef: "r",
    });
    await expect(
      t.mutation(api.mutations.remove, { authorRef: "intruder", commentId }),
    ).rejects.toThrow(/only the author/);
    await expect(
      t.query(api.queries.get, { commentId }),
    ).resolves.toHaveProperty("status", "open");
  });

  test("resolve by a non-author is rejected", async () => {
    const t = setup();
    const { commentId } = await t.mutation(api.mutations.post, {
      authorRef: "owner",
      body: "mine",
      resourceRef: "r",
    });
    await expect(
      t.mutation(api.mutations.resolve, { authorRef: "intruder", commentId }),
    ).rejects.toThrow(/only the author/);
  });

  test("editing a deleted comment is rejected", async () => {
    const t = setup();
    const { commentId } = await t.mutation(api.mutations.post, {
      authorRef: "u",
      body: "x",
      resourceRef: "r",
    });
    await t.mutation(api.mutations.remove, { authorRef: "u", commentId });
    await expect(
      t.mutation(api.mutations.edit, { authorRef: "u", body: "y", commentId }),
    ).rejects.toThrow(/deleted and cannot be edited/);
  });

  test("resolving a deleted comment is rejected", async () => {
    const t = setup();
    const { commentId } = await t.mutation(api.mutations.post, {
      authorRef: "u",
      body: "x",
      resourceRef: "r",
    });
    await t.mutation(api.mutations.remove, { authorRef: "u", commentId });
    await expect(
      t.mutation(api.mutations.resolve, { authorRef: "u", commentId }),
    ).rejects.toThrow(/deleted and cannot be resolved/);
  });

  test("edit / delete / resolve / get on a missing id throw NOT_FOUND", async () => {
    const t = setup();
    // create then hard-prune a comment to get a real-but-absent id
    const { commentId } = await t.mutation(api.mutations.post, {
      authorRef: "u",
      body: "x",
      resourceRef: "r",
    });
    await t.mutation(api.mutations.remove, { authorRef: "u", commentId });
    await t.mutation(api.mutations.prune, { batch: 200, before: 10 });

    await expect(
      t.mutation(api.mutations.edit, { authorRef: "u", body: "y", commentId }),
    ).rejects.toThrow(/not found/);
    await expect(
      t.mutation(api.mutations.remove, { authorRef: "u", commentId }),
    ).rejects.toThrow(/not found/);
    await expect(
      t.mutation(api.mutations.resolve, { authorRef: "u", commentId }),
    ).rejects.toThrow(/not found/);
    expect(await t.query(api.queries.get, { commentId })).toBeNull();
  });

  test("replying to a missing parent is rejected", async () => {
    const t = setup();
    const { commentId } = await t.mutation(api.mutations.post, {
      authorRef: "u",
      body: "x",
      resourceRef: "r",
    });
    await t.mutation(api.mutations.remove, { authorRef: "u", commentId });
    await t.mutation(api.mutations.prune, { batch: 200, before: 10 });
    await expect(
      t.mutation(api.mutations.post, {
        authorRef: "u",
        body: "reply",
        parentId: commentId,
        resourceRef: "r",
      }),
    ).rejects.toThrow(/parent comment .* not found/);
  });

  test("replying with a parent on a different resource is rejected", async () => {
    const t = setup();
    const { commentId: parent } = await t.mutation(api.mutations.post, {
      authorRef: "u",
      body: "top",
      resourceRef: "post:1",
    });
    await expect(
      t.mutation(api.mutations.post, {
        authorRef: "u",
        body: "reply",
        parentId: parent,
        resourceRef: "post:2",
      }),
    ).rejects.toThrow(/different resource/);
  });

  test("replying under a deleted parent is rejected", async () => {
    const t = setup();
    const { commentId: parent } = await t.mutation(api.mutations.post, {
      authorRef: "u",
      body: "top",
      resourceRef: "r",
    });
    await t.mutation(api.mutations.remove, {
      authorRef: "u",
      commentId: parent,
    });
    await expect(
      t.mutation(api.mutations.post, {
        authorRef: "u",
        body: "reply",
        parentId: parent,
        resourceRef: "r",
      }),
    ).rejects.toThrow(/cannot reply under a deleted comment/);
  });

  test("every documented error carries its code in error.data.code", async () => {
    const t = setup();
    const { commentId: open } = await t.mutation(api.mutations.post, {
      authorRef: "u",
      body: "x",
      resourceRef: "r",
    });
    const { commentId: missing } = await t.mutation(api.mutations.post, {
      authorRef: "u",
      body: "z",
      resourceRef: "r",
    });
    await t.mutation(api.mutations.remove, {
      authorRef: "u",
      commentId: missing,
    });
    vi.setSystemTime(1000);
    await t.mutation(api.mutations.prune, { batch: 200, before: 1000 });
    expect(await t.query(api.queries.get, { commentId: missing })).toBeNull();
    const { commentId: gone } = await t.mutation(api.mutations.post, {
      authorRef: "u",
      body: "y",
      resourceRef: "r",
    });
    await t.mutation(api.mutations.remove, { authorRef: "u", commentId: gone });

    const reply = { authorRef: "u", body: "re", resourceRef: "r" };
    await expectCode(
      t.mutation(api.mutations.post, { ...reply, authorRef: "" }),
      "INVALID_REF",
    );
    await expectCode(
      t.mutation(api.mutations.post, { ...reply, parentId: missing }),
      "PARENT_NOT_FOUND",
    );
    await expectCode(
      t.mutation(api.mutations.post, {
        ...reply,
        parentId: open,
        resourceRef: "other",
      }),
      "PARENT_MISMATCH",
    );
    await expectCode(
      t.mutation(api.mutations.post, { ...reply, parentId: gone }),
      "PARENT_DELETED",
    );
    await expectCode(
      t.mutation(api.mutations.edit, {
        authorRef: "u",
        body: "e",
        commentId: missing,
      }),
      "NOT_FOUND",
    );
    await expectCode(
      t.mutation(api.mutations.edit, {
        authorRef: "v",
        body: "e",
        commentId: open,
      }),
      "NOT_AUTHOR",
    );
    await expectCode(
      t.mutation(api.mutations.resolve, { authorRef: "u", commentId: gone }),
      "DELETED",
    );
    await expectCode(
      t.mutation(api.mutations.prune, { batch: 0 }),
      "INVALID_BATCH",
    );
    await expectCode(
      t.mutation(api.mutations.prune, { before: Number.NaN }),
      "INVALID_BEFORE",
    );
  });

  test("get and list reject a string that is not a comment id, with no code", async () => {
    const t = setup();
    const calls = [
      t.query(api.queries.get, { commentId: "not-an-id" }),
      t.query(api.queries.list, {
        paginationOpts: { cursor: null, numItems: 10 },
        parentId: "not-an-id",
        resourceRef: "r",
      }),
    ];
    for (const call of calls) {
      await expect(call).rejects.toThrow(/comments/);
      await expect(call).rejects.not.toHaveProperty("data.code");
    }
  });
});

describe("comments — host body validator (strict client)", () => {
  test("a valid body round-trips through the strict client", async () => {
    const t = setup();
    const { commentId } = await t.mutation(api.mutations.postStrict, {
      authorRef: "u",
      body: "ok",
      resourceRef: "r",
    });
    await expect(
      t.query(api.queries.getStrict, { commentId }),
    ).resolves.toHaveProperty("body", "ok");
    await t.mutation(api.mutations.editStrict, {
      authorRef: "u",
      body: "edited",
      commentId,
    });
    await expect(
      t.query(api.queries.getStrict, { commentId }),
    ).resolves.toHaveProperty("body", "edited");
  });

  test("a body failing the host validator is rejected before storage", async () => {
    const t = setup();
    await expect(
      t.mutation(api.mutations.postStrict, {
        authorRef: "u",
        body: "",
        resourceRef: "r",
      }),
    ).rejects.toThrow(/invalid body/);
    expect(await t.query(api.queries.count, { resourceRef: "r" })).toBe(0);
  });

  test("an edit failing the host validator is rejected before storage", async () => {
    const t = setup();
    const { commentId } = await t.mutation(api.mutations.postStrict, {
      authorRef: "u",
      body: "good",
      resourceRef: "r",
    });
    await expect(
      t.mutation(api.mutations.editStrict, {
        authorRef: "u",
        body: 123,
        commentId,
      }),
    ).rejects.toThrow(/invalid body/);
    await expect(
      t.query(api.queries.getStrict, { commentId }),
    ).resolves.toHaveProperty("body", "good");
  });

  test("a stored body that fails a stricter validator makes get and list throw", async () => {
    const t = setup();
    const { commentId } = await t.mutation(api.mutations.post, {
      authorRef: "u",
      body: "",
      resourceRef: "r",
    });
    await expect(t.query(api.queries.getStrict, { commentId })).rejects.toThrow(
      /invalid body/,
    );
    await expect(
      t.query(api.queries.listStrict, {
        paginationOpts: { cursor: null, numItems: 10 },
        resourceRef: "r",
      }),
    ).rejects.toThrow(/invalid body/);
  });
});

describe("comments — mount-safety (independent named mount)", () => {
  test("the same resource in two mounts is independent", async () => {
    const t = setup();
    await t.mutation(api.mutations.post, {
      authorRef: "u",
      body: "main",
      resourceRef: "shared",
    });
    await t.mutation(api.mutations.postAnnotation, {
      authorRef: "u",
      body: "annotation",
      resourceRef: "shared",
    });
    expect(await t.query(api.queries.count, { resourceRef: "shared" })).toBe(1);
    expect(
      await t.query(api.queries.countAnnotations, { resourceRef: "shared" }),
    ).toBe(1);
    expect(await t.mutation(api.mutations.pruneAnnotations, {})).toBe(0);
  });
});

describe("comments — prune (bounded + self-rescheduling)", () => {
  test("prunes only deleted comments past the cutoff", async () => {
    const t = setup();
    // deleted + old
    const a = await t.mutation(api.mutations.post, {
      authorRef: "u",
      body: "a",
      resourceRef: "r",
    });
    await t.mutation(api.mutations.remove, {
      authorRef: "u",
      commentId: a.commentId,
    });
    // open (never pruned) + a fresh delete after the cutoff
    const b = await t.mutation(api.mutations.post, {
      authorRef: "u",
      body: "b",
      resourceRef: "r",
    });
    vi.setSystemTime(1000);
    const c = await t.mutation(api.mutations.post, {
      authorRef: "u",
      body: "c",
      resourceRef: "r",
    });
    await t.mutation(api.mutations.remove, {
      authorRef: "u",
      commentId: c.commentId,
    });

    const removed = await t.mutation(api.mutations.prune, {
      batch: 200,
      before: 100,
    });
    expect(removed).toBe(1);
    expect(
      await t.query(api.queries.get, { commentId: a.commentId }),
    ).toBeNull();
    expect(
      await t.query(api.queries.get, { commentId: b.commentId }),
    ).not.toBeNull();
    expect(
      await t.query(api.queries.get, { commentId: c.commentId }),
    ).not.toBeNull();
  });

  test("prune with no cutoff honors the default retention window", async () => {
    const t = setup();
    const { commentId } = await t.mutation(api.mutations.post, {
      authorRef: "u",
      body: "x",
      resourceRef: "r",
    });
    await t.mutation(api.mutations.remove, { authorRef: "u", commentId });

    // convex-test stamps the delete 1 ms after the post even on a frozen clock,
    // which puts the retention cutoff at deletedAt at +1 ms and past it at +2 ms.
    vi.setSystemTime(30 * 24 * 60 * 60 * 1000 + 1);
    expect(await t.mutation(api.mutations.prune, {})).toBe(0);
    expect(await t.query(api.queries.get, { commentId })).not.toBeNull();

    vi.setSystemTime(30 * 24 * 60 * 60 * 1000 + 2);
    expect(await t.mutation(api.mutations.prune, {})).toBe(1);
    expect(await t.query(api.queries.get, { commentId })).toBeNull();
  });

  test("preserves a deleted parent tombstone while any reply exists", async () => {
    const t = setup();
    const parent = await t.mutation(api.mutations.post, {
      authorRef: "u",
      body: "parent",
      resourceRef: "r",
    });
    const reply = await t.mutation(api.mutations.post, {
      authorRef: "v",
      body: "reply",
      parentId: parent.commentId,
      resourceRef: "r",
    });
    await t.mutation(api.mutations.remove, {
      authorRef: "u",
      commentId: parent.commentId,
    });

    vi.setSystemTime(1000);
    expect(
      await t.mutation(api.mutations.prune, { batch: 1, before: 1000 }),
    ).toBe(0);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(
      await t.query(api.queries.get, { commentId: parent.commentId }),
    ).not.toBeNull();
    expect(
      await t.query(api.queries.get, { commentId: reply.commentId }),
    ).not.toBeNull();
  });

  test.each([Number.NaN, Infinity, -Infinity])(
    "rejects a non-finite cutoff %s",
    async (before) => {
      const t = setup();
      await expect(
        t.mutation(api.mutations.prune, { batch: 1, before }),
      ).rejects.toThrow("before must be finite");
    },
  );

  test.each([1, 500])("accepts batch %s", async (batch) => {
    const t = setup();
    const { commentId } = await t.mutation(api.mutations.post, {
      authorRef: "u",
      body: "x",
      resourceRef: "r",
    });
    await t.mutation(api.mutations.remove, { authorRef: "u", commentId });
    vi.setSystemTime(1000);
    expect(await t.mutation(api.mutations.prune, { batch, before: 1000 })).toBe(
      1,
    );
  });

  test("keeps resolved comments past the cutoff", async () => {
    const t = setup();
    const { commentId } = await t.mutation(api.mutations.post, {
      authorRef: "u",
      body: "x",
      resourceRef: "r",
    });
    await t.mutation(api.mutations.resolve, { authorRef: "u", commentId });
    vi.setSystemTime(1000);
    expect(
      await t.mutation(api.mutations.prune, { batch: 200, before: 1000 }),
    ).toBe(0);
    await expect(
      t.query(api.queries.get, { commentId }),
    ).resolves.toHaveProperty("status", "resolved");
  });

  test.each([Number.NaN, 0, -1, 1.5, 501])(
    "rejects invalid batch %s",
    async (batch) => {
      const t = setup();
      await expect(
        t.mutation(api.mutations.prune, { batch, before: 1000 }),
      ).rejects.toThrow("batch must be an integer between 1 and 500");
    },
  );

  test("prune on an empty table returns 0", async () => {
    const t = setup();
    expect(
      await t.mutation(api.mutations.prune, { batch: 200, before: 9_999_999 }),
    ).toBe(0);
  });

  test("prune above the batch size self-reschedules and clears the whole tail", async () => {
    const t = setup();
    for (const index of [0, 1, 2, 3, 4]) {
      const { commentId } = await t.mutation(api.mutations.post, {
        authorRef: "u",
        body: `c${index}`,
        resourceRef: "r",
      });
      await t.mutation(api.mutations.remove, { authorRef: "u", commentId });
    }
    vi.setSystemTime(1000);
    const firstPass = await t.mutation(api.mutations.prune, {
      batch: 2,
      before: 1000,
    });
    expect(firstPass).toBe(2);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const all = await t.query(api.queries.list, {
      includeDeleted: true,
      paginationOpts: { cursor: null, numItems: 10 },
      resourceRef: "r",
    });
    expect(all.page).toEqual([]);
  });
});

describe("comments — built-in prune cron", () => {
  test("registers a daily self-rescheduling prune job with the default page size", () => {
    expect(PRUNE_INTERVAL).toEqual({ hours: 24 });
    expect(PRUNE_BATCH).toBe(200);
    expect(Object.keys(crons.crons)).toContain("comments:prune");
    const job = crons.crons["comments:prune"];
    expect(job?.name).toBe("mutations:prune");
    expect(job?.args).toEqual([{ batch: 200 }]);
  });
});

describe("comments — host/component table isolation", () => {
  test("a host resource lives in the host table, separate from the component", async () => {
    const t = setup();
    await t.mutation(api.mutations.post, {
      authorRef: "u",
      body: "x",
      resourceRef: "post:1",
    });
    await t.mutation(api.mutations.addResource, {
      resourceRef: "post:1",
      title: "My Post",
    });
    // the host resource is readable from the host table
    expect(
      await t.query(api.queries.getResourceTitle, { resourceRef: "post:1" }),
    ).toBe("My Post");
    // the component comment is unaffected
    expect(await t.query(api.queries.count, { resourceRef: "post:1" })).toBe(1);
    // a resource with no comments is fine — fully decoupled
    await t.mutation(api.mutations.addResource, {
      resourceRef: "post:2",
      title: "Empty",
    });
    expect(
      await t.query(api.queries.getResourceTitle, { resourceRef: "post:2" }),
    ).toBe("Empty");
    expect(await t.query(api.queries.count, { resourceRef: "post:2" })).toBe(0);
  });
});

describe("comments — client view", () => {
  test("get keeps the key order commentId, resourceRef, authorRef, parentId, body, status, editedAt, createdAt, updatedAt", async () => {
    const raw = {
      authorRef: "a",
      body: "hi",
      commentId: "c",
      createdAt: 1,
      editedAt: 2,
      parentId: "p",
      resourceRef: "r",
      status: "open" as const,
      updatedAt: 3,
    };
    const ctx = { runQuery: () => Promise.resolve(raw) };
    const view = await comments.get(ctx as never, "c");
    expect(Object.keys(view ?? {})).toEqual([
      "commentId",
      "resourceRef",
      "authorRef",
      "parentId",
      "body",
      "status",
      "editedAt",
      "createdAt",
      "updatedAt",
    ]);
  });
});
