# Handoff 0061 — Clean up workspace package manager references

- **Date:** 2026-12-31
- **Type:** quick
- **Ledger:** 0061
- **Branch:** orch/0061-pnpm-cleanup
- **Worktree:** created by T3
- **Base commit:** 3e0cff1 · **PR base:** main
- **Lead thread:** mcp:launch:9f4728f1c6906eab367d6d23c84e9e44d3fd4de331ec4a479eb3eeb9587d1a1d
- **Bulletin:** `docs/handoffs/0061-notes.md` on main
- **Status:** closed

## Goal

Complete the existing pnpm migration. Check for consumers of the old root npm lockfile before deleting it. Pin the workspace to pnpm 10.33.0 and update active developer commands.

## Files you own

`package-lock.json`, the root `package.json`, `pnpm-lock.yaml` if the tool requires a format change, active developer instructions in `README.md` and `CLAUDE.md`, and any obsolete invocation comments in `packages/chordl-cards/scripts/accidentals-specimen{,-v2}.ts`. Also own the acknowledgement below and the item return handoff. Leave historical plans and public package installation examples as documented.

## Acceptance criteria

- Audit CI, tag-release workflow, scripts, docs, deployment build config, and nearby projects for reads of this repo's npm lockfile. Report the extent of the read-only local search. Delete the old lockfile if the audit finds no reader.
- Set root `packageManager` to pnpm 10.33.0. Dependencies, package versions, and all lockfile resolutions must match the base. Prefer a byte-identical pnpm lockfile.
- Use working pnpm commands in active developer instructions. Retain npm install instructions for users consuming published packages and the intentional npm commands in the release workflow. Keep GitHub-hosted CI.
- Verify local-path consumers read-only. Do installs and builds exclusively in the isolated task worktree. Keep the main checkout's package files and local build output intact. Leave existing worktrees alone. Keep private project names and paths out of public artifacts.
- Never run `npm config list` or `pnpm config list`. They can expose credentials. Use no secrets or local environment files. Publish nothing, including dry runs, and push no tag.

## Verify with

```bash
pnpm --version
pnpm install --frozen-lockfile
git diff origin/main -- pnpm-lock.yaml
pnpm build && pnpm lint && pnpm test:run && pnpm --filter @pepperhorn/chordl-react build:site
```

## Receiver ack

I’ll audit the workspace and nearby consumers for reads of the root npm lockfile before deleting it, pin pnpm 10.33.0 without changing resolutions, and update the active workspace commands. I’ll preserve the published-package install examples and release workflow, verify in the isolated worktree, and return a draft PR against main. The supplied checkout starts at 2f47b83, which includes this handoff.
