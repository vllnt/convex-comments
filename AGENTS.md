<!-- convex-ai-start -->
This project uses [Convex](https://convex.dev) as its backend.

When working on Convex code, **always read `example/convex/_generated/ai/guidelines.md` first** for
important guidelines on how to correctly use Convex APIs and patterns. The file contains rules that
override what you may have learned about Convex from training data.

Convex agent skills for common tasks can be installed by running `npx convex ai-files install`.
<!-- convex-ai-end -->

`example/convex/_generated/ai/guidelines.md` is generated and git-ignored, so a fresh clone does not
have it: `pnpm exec convex ai-files install` creates it, but has no guidelines-only option and also
writes `CLAUDE.md`, `.claude/skills/`, `.agents/skills/` and `skills-lock.json` and rewraps the
block above. When the file is missing, run that command in a throwaway copy of the repo, or read the
Convex AI docs at https://docs.convex.dev/ai, and never commit those extra files (`pnpm check:agents`
fails on `CLAUDE.md` and `.claude`).

# @vllnt/convex-comments

Threaded comments / annotations on any resource, as a Convex component. A host attaches a comment to
an opaque `resourceRef`; replies thread under a parent; the original author edits, resolves, and
soft-deletes their own comments; clients page a resource's thread (or subscribe reactively). It
follows the vllnt Component Standard.

## Agent instructions

`AGENTS.md` is the sole agent-instruction source for this repository. Do not add
`CLAUDE.md` or `.claude` content.

## Architecture

```
src/
├── shared.ts              # constants: component name, lifecycle statuses, retention, batch size
├── test.ts                # convex-test register() helper
├── client/
│   ├── index.ts           # Comments<TBody> class (consumer-facing API)
│   └── types.ts           # public TypeScript interfaces
└── component/
    ├── schema.ts           # sandboxed tables: comments {resourceRef, authorRef, parentId?, body?, status, editedAt?, createdAt, updatedAt}, resourceCounts {resourceRef, visible}
    ├── convex.config.ts    # defineComponent("comments")
    ├── mutations.ts        # post, edit, remove, resolve, prune
    ├── queries.ts          # get, list, count
    ├── validators.ts       # shared validators (commentStatus, visibleStatus, commentView, jsonValue)
    └── crons.ts            # daily prune cron (self-rescheduling)
example/convex/             # host app used by the tests (two mounts: comments, annotations)
docs/API.md                 # full reference (shipped in the tarball)
scripts/
├── check-documentation.mjs # `pnpm check:docs`: docs contract + README examples against the built package
├── test-package.mjs        # `pnpm test:package`: tarball contents, exports targets, shipped links, installed-tarball import + strict NodeNext type-check
├── package-consumer.mjs    # shared by the two above: pack, install in a temp consumer, type-check
├── check-release.mjs       # `pnpm check:release`: publish workflow guards
└── generate-llms.mjs       # `pnpm generate:llms`: llms.txt heading and local links
```

Sandboxed tables: `comments` — indexed `by_resource` (legacy count fallback, the first-post counter check, and `post`'s check whether an over-long resource ref already has comments),
`by_resource_parent` (top-level and reply listing, prune's reply check), `by_author` (`post`'s check whether an over-long author ref already has comments), and `by_status_updated` (retention sweep); `resourceCounts` —
one row per resource holding the visible-comment count, created by the first `post` on a resource
with no comments and maintained by `post`/`remove`; resources with pre-existing comments keep the `by_resource`
scan (no unbounded backfill inside a write). No host tables are touched. The stored `body` is opaque to the component; the host narrows it via `bodyValidator`
at the client boundary.

## Ownership boundary

**Component owns:**

- The comment tree (`comments` table) — post, reply, edit, resolve, soft-delete, prune
- Server-sourced time — `Date.now()` inside every handler stamps `createdAt`/`updatedAt`/`editedAt`; no caller clock
- The authorship invariant — only the original `authorRef` may edit, remove, or resolve a comment
- Threading integrity — a reply's parent must exist, be non-deleted, and live on the same resource
- The daily prune cron and `prune` mutation (soft-deleted comments past retention only)

**Host owns:**

- The resource being commented on and the author identity (`resourceRef`, `authorRef` — opaque refs)
- Auth and authorization — who may post on a resource, who may moderate (the component enforces only authorship)
- The body shape (`TBody`) — plain text vs rich blocks — opaque to the component, narrowed by the host validator
- The meaning of a comment (a discussion reply, an inline annotation, a review note)

**Auth:** the component is auth-agnostic for access, enforcing only authorship of mutations. The host
resolves identity, decides who may post/moderate, and passes opaque `resourceRef` / `authorRef`. There
is no built-in scope dimension — the resource ref already namespaces; for a static partition (discussion
vs annotations) mount a second instance (`app.use(component, { name })`).

## Key design decisions

- **Authorship is the component's one access invariant:** `edit` / `remove` / `resolve` reject a caller
  whose `authorRef` is not the comment's author with `ConvexError({ code: "NOT_AUTHOR" })`. The component
  deliberately enforces nothing broader — who may post on a resource or moderate it is the host's auth
  decision. Keeping the surface to authorship makes the component domain-neutral.

- **Soft-delete preserves the thread:** `remove` keeps the row and its replies, moving it to `deleted`
  and clearing the body (so removed content does not linger). A default `list` excludes `deleted`; the
  prune cron sweeps the row after the retention window. Hard-deleting would orphan a reply subtree.

- **Server-sourced time:** every handler stamps `createdAt`/`updatedAt`/`editedAt` from `Date.now()`
  internally; no API surface accepts a caller-supplied timestamp. Ordering and retention cannot be skewed
  by a client clock.

- **Threading integrity is checked on `post`:** a `parentId` must name an existing, non-deleted comment
  on the SAME resource (`PARENT_NOT_FOUND` / `PARENT_MISMATCH` / `PARENT_DELETED`). A reply can never
  dangle off a missing parent or cross a resource boundary.

- **Refs are checked on `post` only:** an empty `resourceRef` / `authorRef`, or a new one longer than
  `MAX_REF_LENGTH` (512, the JavaScript string length in UTF-16 code units), throws `INVALID_REF`. An
  over-long ref that already has comments (rows from 0.1.0) stays accepted; the `by_resource` /
  `by_author` lookup runs only on the over-limit path. `edit` / `remove` / `resolve` and the queries
  never check length, so old rows keep working.

- **Typed-generic opaque body, never `v.any()` dumped raw:** the comment `body` rides through the single
  documented `jsonValue` alias and is narrowed to `TBody` by the host `bodyValidator` at the client
  boundary on both write and read — no unchecked cast. Plain text needs no validator; a rich-block host
  passes its schema.

- **`status`-coupled clears on write:** `remove` clears `body` as it sets `deleted`; `resolve` toggles
  `open ↔ resolved` idempotently — a removed comment never carries stale body content, and re-setting a
  state is a no-op (the `updatedAt` clock does not advance).

- **Bounded prune + self-reschedule (deleted-only):** `prune` removes up to `batch` soft-deleted comments
  (default 200) past their `updatedAt` cutoff per pass and self-reschedules via `ctx.scheduler` when a
  full batch was removed. Open/resolved comments are never swept. Idempotent; the built-in daily cron
  drives it automatically. Default retention 30 days.

- **Backend-only (no `./react` entry):** a comment thread is an ordinary reactive `useQuery` /
  `usePaginatedQuery` over the host's own re-exported `list`/`count` refs — a dedicated hook would wrap
  the host's `api` with no added value. Explicit analysis decision (see README); re-run when a real
  shared management surface consumer appears.

## Conventions

- Mutations in `mutations.ts`, queries in `queries.ts` (enforced by `convexNode` from `@vllnt/eslint-config/convex-node`).
- Explicit `args` + `returns` on every Convex function.
- Host data via typed generics / host validators — never `v.any()` dumps; `jsonValue` is the documented
  last resort for the stored opaque `body`.
- 100% test coverage is BLOCKING (`vitest.config.mts` thresholds: statements, branches, functions, lines).
- Runtime deps: only official `@convex-dev/*` + `@vllnt/*`.

## Docs sync

| Changed | Update in the same commit |
|---------|--------------------------|
| Public API (post/edit/remove/resolve/get/list/count/prune signatures, any export) | README `## API` table, `docs/API.md` heading for the export, TSDoc summary, `llms.txt` summary |
| Config options / defaults (body validator, retention, batch) | README `## Limits and gotchas`, `docs/API.md` `Comments` / `prune` sections |
| Schema / table / indexes | `docs/API.md` `## Tables`, Architecture above |
| Error codes | README `## Errors and fixes` table, `docs/API.md` `## Error codes` table, `llms.txt` summary |
| `peerDependencies.convex` version | `llms.txt` summary (`convex@^X.Y.Z`), `docs/API.md` Compatibility line, README `## Compatibility` |
| Lifecycle / status / threading rules | `docs/API.md` mutation sections, Key design decisions above |
| `description` in `package.json` | the README line under the title and the `llms.txt` `>` summary (same words) |
| Any change | `pnpm build && pnpm check:docs` (docs contract, README examples against `dist`) and `pnpm generate:llms` |

Grep old values before committing (e.g. after a `peerDependencies.convex` bump, `git grep "1.41.0"` → only the new range survives).

## Generated code

- Every `**/_generated/**` file is owned exclusively by Convex CLI codegen.
- Never create, edit, lint, or format generated files manually.
- Run `pnpm codegen` to regenerate them and commit the generated output unchanged.

## Foundation

This package follows @vllnt/typescript and @vllnt/eslint-config strictly. Never
turn off a tsconfig flag, add a local rule override or ignore, or use an inline
eslint config to get green. A disable comment is for one line, names the rule
and gives a reason (`// eslint-disable-next-line <rule> -- <why>`). If a rule is
wrong, fix it in @vllnt/eslint-config. `pnpm lint` and `pnpm typecheck` pass
with zero warnings.
