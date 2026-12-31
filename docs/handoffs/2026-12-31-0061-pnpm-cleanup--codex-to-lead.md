# Handoff 0061 — pnpm workspace cleanup (Codex → lead)

- **Date:** 2026-12-31
- **Type:** return
- **Dispatch:** [Lead to Codex](2026-12-31-0061-pnpm-cleanup--lead-to-codex.md)
- **Branch:** `orch/0061-pnpm-cleanup`
- **Worktree:** T3 isolated checkout
- **PR base:** `main`
- **Status:** closed

## Return

- **Outcome:** done
- **PR:** [#129](https://github.com/PepperHorn-Group/chordl/pull/129), merged as `27bb26b`
- **Commits:** `2f47b83..05278174f3175bc7b5e43b2c4000fddd0aa7aa22`, followed by this handoff
- **Self-check:** 1 found and fixed. The README retains a working watch-mode example.
- **What changed:** Deleted the stale root npm lockfile, pinned pnpm 10.33.0, and updated the workspace and specimen commands.

## Proof of done

- **Lockfile audit.** Checked repository scripts, docs, CI, tag release, and deployment-related files. Searched 91 local project roots in 82 traversals for Chordl and npm lockfile or install references, covering source, docs, scripts, Dockerfiles, and CI configuration. The matching npm CI and Docker steps use the owning projects' lockfiles. The downstream cache key includes Chordl's `pnpm-lock.yaml`. No configured reader of Chordl's root npm lockfile surfaced.
- **Six local consumers.** The six `file:` entries agree across the downstream manifest, its npm lockfile, and the installed symlinks. All six targets have their declared entry files. Consumer inspection was read-only.
- **Dependency parity.** The root manifest differs only at `packageManager`. The `pnpm-lock.yaml` Git blob is `8d2fa43b299a0eebad6a55f348b27524a98ea9ea` on both `main` and the candidate. Frozen install reported that the resolution step was skipped.
- **Developer commands.** The documented single-file form passed all five spelling tests. Both pinned `pnpm dlx` specimen commands produced nonempty HTML. The README's published-package install example and the GitHub-hosted CI and release workflow files match `main`.
- **Full verification.** On `05278174f3175bc7b5e43b2c4000fddd0aa7aa22` in the isolated worktree, Node 26.12.0 and pnpm 10.33.0 passed `pnpm install --frozen-lockfile`, `pnpm build`, `pnpm lint`, `VITEST_MAX_WORKERS=4 pnpm test:run` (3,080 tests across 170 files), and `pnpm --filter @pepperhorn/chordl-react build:site`. The diff check passed and the candidate changed only owned files. The change affects developer commands, with no preview journey to exercise.
- **React retry.** The initial uncapped run passed all 439 React assertions and exited with one BoardEditor timer exception during jsdom teardown. A replay of the React suite at `2f47b83` with pnpm 10.32.1 passed all 439 assertions and did not reproduce the exception. The React rerun at the candidate passed all 439 assertions with four Vitest workers. The timer source, triggering test, and locked dependencies match the base.

## Decisions made

- The specimen examples use `pnpm dlx tsx@4.21.0`, which matches the version resolved in the workspace lockfile and requires no manifest change.
- The full verification retry capped Vitest at four workers to reduce contention on the shared host.

## Out-of-scope issues found

- A downstream Dockerfile explicitly bootstraps pnpm 10.32.1 and then builds Chordl with a frozen pnpm install. Its Docker configuration was inspected read-only.
