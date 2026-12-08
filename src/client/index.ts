import type {
  FunctionArgs,
  FunctionReference,
  FunctionReturnType,
  PaginationOptions,
  PaginationResult,
} from "convex/server";

import { DEFAULT_PRUNE_BATCH } from "../shared.js";

import type {
  CommentsOptions,
  CommentStatus,
  CommentView,
  ListOptions,
  Parser,
} from "./types.js";

/**
 * The component's raw comment view, before the client narrows the opaque host
 * body. `body` is `unknown` here; the {@link Comments} client runs the host
 * validator over it at its typed boundary.
 */
type RawView = {
  authorRef: string;
  body?: unknown;
  commentId: string;
  createdAt: number;
  editedAt?: number;
  parentId?: string;
  resourceRef: string;
  status: CommentStatus;
  updatedAt: number;
};

/**
 * The comments component's function references, as exposed on the host via
 * `components.comments`. The host's stored `body` is opaque here (`unknown`); the
 * {@link Comments} client narrows it at its own typed boundary.
 */
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- interface vs type alias is part of the published .d.ts; changing it waits for the next major
export interface CommentsComponent {
  mutations: {
    edit: FunctionReference<
      "mutation",
      "internal",
      { authorRef: string; body: unknown; commentId: string },
      null
    >;
    post: FunctionReference<
      "mutation",
      "internal",
      {
        authorRef: string;
        body: unknown;
        parentId?: string;
        resourceRef: string;
      },
      { commentId: string }
    >;
    prune: FunctionReference<
      "mutation",
      "internal",
      {
        batch: number;
        before?: number;
        cursor?: null | string;
        removedInSweep?: number;
      },
      number
    >;
    remove: FunctionReference<
      "mutation",
      "internal",
      { authorRef: string; commentId: string },
      null
    >;
    resolve: FunctionReference<
      "mutation",
      "internal",
      { authorRef: string; commentId: string; resolved: boolean },
      null
    >;
  };
  queries: {
    count: FunctionReference<
      "query",
      "internal",
      { resourceRef: string },
      number
    >;
    get: FunctionReference<
      "query",
      "internal",
      { commentId: string },
      null | RawView
    >;
    list: FunctionReference<
      "query",
      "internal",
      {
        includeDeleted?: boolean;
        paginationOpts: PaginationOptions;
        parentId?: string;
        resourceRef: string;
      },
      PaginationResult<RawView>
    >;
  };
}

// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- interface vs type alias is part of the published .d.ts; changing it waits for the next major
interface RunQueryCtx {
  // eslint-disable-next-line @typescript-eslint/naming-convention -- type parameter name is emitted into the published .d.ts
  runQuery<Q extends FunctionReference<"query", "internal">>(
    reference: Q,
    args: FunctionArgs<Q>,
  ): Promise<FunctionReturnType<Q>>;
}

// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- interface vs type alias is part of the published .d.ts; changing it waits for the next major
interface RunMutationCtx {
  // eslint-disable-next-line @typescript-eslint/naming-convention -- type parameter name is emitted into the published .d.ts
  runMutation<M extends FunctionReference<"mutation", "internal">>(
    reference: M,
    args: FunctionArgs<M>,
  ): Promise<FunctionReturnType<M>>;
}

/**
 * Consumer-facing client for threaded comments / annotations on any resource. A
 * host mutation calls `post(resourceRef, authorRef, body, parentId?)` to attach a
 * comment to an opaque resource; `edit` / `remove` / `resolve` mutate it
 * (author-gated by the component); `list` pages a resource's thread and `count`
 * tallies it. The host owns meaning and auth — it resolves identity, decides
 * access, and passes opaque `resourceRef` / `authorRef`. The body is opaque host
 * data the component stores without inspecting; pass `bodyValidator` to narrow it
 * to `TBody` at the boundary (plain text vs rich blocks — the host decides).
 *
 * @typeParam TBody - The host's comment body type (defaults to `unknown`).
 *
 * @example
 * ```ts
 * const comments = new Comments<string>(components.comments, {
 *   bodyValidator: (value) => {
 *     if (typeof value !== "string") throw new Error("Expected a string body");
 *     return value;
 *   },
 * });
 * const { commentId } = await comments.post(ctx, "post:42", "user:7", "hello");
 * const reply = await comments.post(ctx, "post:42", "user:9", "hi", commentId);
 * const thread = await comments.list(ctx, "post:42", { cursor: null, numItems: 50 });
 * ```
 *
 * @see https://oss.vllnt.com/packages/convex-comments
 */
export class Comments<TBody = unknown> {
  private readonly bodyValidator: Parser<TBody> | undefined;

  constructor(
    private readonly component: CommentsComponent,
    options: CommentsOptions<TBody> = {},
  ) {
    this.bodyValidator = options.bodyValidator;
  }

  /** Narrow an opaque value through the host parser; pass `undefined` and an unset parser through. */
  private parse(value: unknown): TBody | undefined {
    if (value === undefined) {
      return undefined;
    }
    if (this.bodyValidator === undefined) {
      return value as TBody;
    }
    return this.bodyValidator(value);
  }

  /** Project a raw component view into the typed, validated client view. */
  private view(raw: RawView): CommentView<TBody> {
    const body = this.parse(raw.body);
    return {
      commentId: raw.commentId,
      resourceRef: raw.resourceRef,
      // eslint-disable-next-line perfectionist/sort-objects -- callers get this object; its key order (Object.keys, JSON.stringify) stays as on main
      authorRef: raw.authorRef,
      ...(raw.parentId === undefined ? {} : { parentId: raw.parentId }),
      ...(body === undefined ? {} : { body }),
      status: raw.status,
      ...(raw.editedAt === undefined ? {} : { editedAt: raw.editedAt }),
      createdAt: raw.createdAt,
      updatedAt: raw.updatedAt,
    };
  }

  /**
   * Post a comment on `resourceRef` authored by `authorRef` and return its id.
   * `body` is opaque host data validated against `bodyValidator` before storage.
   * `parentId`, when given, threads the comment as a reply. The comment starts
   * `open`.
   */
  // eslint-disable-next-line max-params -- published positional signature; an options object waits for the next major
  async post(
    ctx: RunMutationCtx,
    resourceRef: string,
    authorRef: string,
    body: TBody,
    parentId?: string,
  ): Promise<{ commentId: string }> {
    return ctx.runMutation(this.component.mutations.post, {
      authorRef,
      body: this.parse(body),
      ...(parentId === undefined ? {} : { parentId }),
      resourceRef,
    });
  }

  /**
   * Edit a comment's body. The component rejects a non-author caller and a
   * soft-deleted comment. `body` is validated against `bodyValidator` before
   * storage.
   */
  // eslint-disable-next-line max-params -- published positional signature; an options object waits for the next major
  edit(
    ctx: RunMutationCtx,
    commentId: string,
    authorRef: string,
    body: TBody,
  ): Promise<null> {
    return ctx.runMutation(this.component.mutations.edit, {
      authorRef,
      body: this.parse(body),
      commentId,
    });
  }

  /** Soft-delete a comment (author-gated by the component); replies are preserved. */
  remove(
    ctx: RunMutationCtx,
    commentId: string,
    authorRef: string,
  ): Promise<null> {
    return ctx.runMutation(this.component.mutations.remove, {
      authorRef,
      commentId,
    });
  }

  /** Toggle a comment's resolved state (author-gated); `resolved` defaults to `true`. */
  // eslint-disable-next-line max-params -- published positional signature; an options object waits for the next major
  resolve(
    ctx: RunMutationCtx,
    commentId: string,
    authorRef: string,
    resolved = true,
  ): Promise<null> {
    return ctx.runMutation(this.component.mutations.resolve, {
      authorRef,
      commentId,
      resolved,
    });
  }

  /** The current view of `commentId`, or `null` if no such comment is held. */
  async get(
    ctx: RunQueryCtx,
    commentId: string,
  ): Promise<CommentView<TBody> | null> {
    const raw = await ctx.runQuery(this.component.queries.get, { commentId });
    // eslint-disable-next-line unicorn/no-null -- the published return type is `| null`
    return raw === null ? null : this.view(raw);
  }

  /**
   * Page a resource's comments oldest first. By default pages the resource's
   * top level (excluding soft-deleted); pass `opts.parentId` to page one
   * comment's replies, or `opts.includeDeleted` to include removed comments.
   * A removed comment's replies stay visible; to reach them, list with
   * `includeDeleted` and page each removed comment's replies by `parentId`.
   * Returns the standard Convex pagination envelope with each row narrowed.
   */
  // eslint-disable-next-line max-params -- published positional signature; an options object waits for the next major
  async list(
    ctx: RunQueryCtx,
    resourceRef: string,
    paginationOpts: PaginationOptions,
    // eslint-disable-next-line unicorn/prevent-abbreviations -- parameter name is emitted into the published .d.ts and named in its docs
    opts: ListOptions = {},
  ): Promise<PaginationResult<CommentView<TBody>>> {
    const result = await ctx.runQuery(this.component.queries.list, {
      ...(opts.includeDeleted === undefined
        ? {}
        : { includeDeleted: opts.includeDeleted }),
      paginationOpts,
      ...(opts.parentId === undefined ? {} : { parentId: opts.parentId }),
      resourceRef,
    });
    return { ...result, page: result.page.map((raw) => this.view(raw)) };
  }

  /** Count the visible (non-deleted) comments on `resourceRef`. */
  count(ctx: RunQueryCtx, resourceRef: string): Promise<number> {
    return ctx.runQuery(this.component.queries.count, { resourceRef });
  }

  /**
   * Delete soft-deleted leaf comments whose `updatedAt < before` in bounded
   * pages. `before` defaults to the server clock minus the 30-day retention
   * window. Tombstones with replies remain so parent references never dangle.
   * Returns the count removed in the first pass; the sweep self-reschedules.
   */
  prune(
    ctx: RunMutationCtx,
    // eslint-disable-next-line unicorn/prevent-abbreviations -- parameter name is emitted into the published .d.ts
    opts: { batch?: number; before?: number } = {},
  ): Promise<number> {
    return ctx.runMutation(this.component.mutations.prune, {
      batch: opts.batch ?? DEFAULT_PRUNE_BATCH,
      ...(opts.before === undefined ? {} : { before: opts.before }),
    });
  }
}

export {
  type CommentsOptions,
  type CommentStatus,
  type CommentView,
  type ListOptions,
  type Parser,
} from "./types.js";
