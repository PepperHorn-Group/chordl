<!-- ph-orch:begin v14 — managed by orch-init; customise via .ph-orch.json, edit outside these markers, or re-run orch-init to upgrade -->
# Agent Operating Manual

Every agent working in this repo (Claude, Codex, or anything else) reads this first. If you're the lead, read `docs/LEAD.md` next.

## 1. Where things live

| What | Path | Who writes it |
|---|---|---|
| Doc index | `docs/README.md` | lead |
| Lead manual | `docs/LEAD.md` | managed by orch-init |
| Product vision | `docs/PRODUCT.md` | lead; spec authors propose changes |
| Specs (what and why) | `docs/specs/NNNN-<slug>.md` | lead or spec author |
| Plans (how, task breakdown) | `docs/plans/NNNN-<slug>.md` | lead or spec author |
| Handoffs | `docs/handoffs/YYYY-MM-DD-K-<slug>--<from>-to-<to>.md` | whoever is handing over |
| Item bulletin | `docs/handoffs/NNNN-notes.md` | lead only, on `main` |
| Decisions (ADRs) | `docs/decisions/<next free number>-<slug>.md` | lead; implementers propose them in their return handoff |
| WIP ledger | `docs/wip/LEDGER.md` | lead only, on `main` |

Each folder's template is `_TEMPLATE.md`. `NNNN` is the work-item ID from the ledger, e.g. `0007`. The **task key** `K` is `NNNN` for a single-task item, or `NNNN-tN` for task N of a plan. Keys tie every doc, branch, PR, worktree and port together.

Before starting, read every doc your brief and handoff link (a reviewer opens the return handoff when `orch-review` says so). If one doesn't exist, stop and say so. Only the lead reads the ledger.

**Bulletin.** Implementers read it when they start and again before opening the PR; reviewers read it when they start: `git fetch origin && git show origin/main:docs/handoffs/NNNN-notes.md`. A missing bulletin means there are no notes yet.

## 2. Roles

Your role depends on where you're running and what your brief says, not on which model you are.

- **Lead** (harness: `any`, in the **main checkout**): talks with the human, owns specs, plans, decisions, the ledger and GBrain, and dispatches, reviews and merges work. It edits docs and project setup files only. Every code change is dispatched, however small.
- **Implementer** (in its **own worktree**): carries out one plan task within its declared scope, opens a PR, and hands back.
- **Spec author** (in its **own worktree** on `spec/NNNN-<slug>`): works a spec out with the human and hands it back to the lead. It writes only its own spec, plan and handoff docs, and never reviews or merges. The one thing it may dispatch is the read-only, different-vendor spec review that `orch-spec` requires.
- **Reviewer**: reviews a spec, plan or PR in a fresh session. It never edits files. See `orch-review`.

**T3 tools** come from the `t3-code` MCP server. `delegate_task`, `mcp__t3_code__delegate_task` and (in Codex code mode) `tools.mcp__t3_code__delegate_task(...)` are the same tool.

## 3. "Hand over" / "handoff"

When anyone says **"hand over"**, **"handover"**, **"hand off"**, **"handoff"** or **"hand this to …"**, it means: write a handoff doc in `docs/handoffs/` from `_TEMPLATE.md`, commit it, and refer to it by path. The receiver's understanding comes from that doc and its links, never from chat history.

1. Link to specs, plans and ADRs, and copy only what removes ambiguity.
2. Always fill in: goal, scope (in and out), files owned, acceptance criteria, verification commands, open questions, and the branch, worktree or PR.
3. Commit it **before** dispatching. Worktrees are created from the last commit.
4. **Acknowledge.** An implementer first restates its understanding in "Receiver ack" and commits it on its branch, or writes `Blocked: …` there. A reviewer acknowledges in the opening of its review. The lead acknowledges through the ledger.
5. Finishing is also a handoff: the implementer writes `…--<impl>-to-lead.md` on its branch.

**"Park"** means write a handoff addressed to `future`; the lead sets the row to `parked`. **"Ledger"** means `docs/wip/LEDGER.md`. **"The brain"** means GBrain (§8).

## 4. Worktrees and PRs — never share a checkout

- The main checkout (`main`) is only for docs, the ledger and project setup files. The lead is its only writer and commits them there directly.
- Every implementation task runs in its **own worktree on its own branch**, `orch/K-<slug>`. One agent per worktree, always.
- Touch only the files your handoff says you own, plus your own handoff files for `K`: the ack section and your return handoff. Parallel tasks own disjoint files.
- **Code reaches `main` only through a PR**: implementer opens it → reviewer reviews it → lead merges it.
- Implementers push only their own branch (`git push -u origin orch/K-<slug>`) and open a **draft PR** against `main`, or the PR base their handoff names. Never merge, push to `main`, rebase someone else's branch, or close someone else's PR or issue.
- All agents share one GitHub account, which can't approve its own PRs. Reviewers post `gh pr review --comment` that starts `Verdict: approve` or `Verdict: changes-requested`. A `blocker` finding stops the merge. A `cleanup` or `note` doesn't.
- Worktrees don't get untracked files such as `.env`. The setup is: `pnpm install --frozen-lockfile && pnpm build && cp "$(git worktree list | head -1 | cut -d' ' -f1)/.env" .env  # packages resolve each other from dist, so build before lint/test; .env comes only from the main checkout; T3 project setup does not copy it`.
- Dev servers use the port from the handoff (`5200 + NNNN*10 + N`, N = 0 for a single-task item), always with `--host 0.0.0.0`.

## 5. Ledger

Only the lead edits it. Everyone else reports status through their return handoff or review. The rules are in `LEAD.md`.

## 6. Definition of done (implementer)

- [ ] Verification passes: `pnpm build && pnpm lint && pnpm test:run && pnpm --filter @pepperhorn/chordl-react build:site` (a swarm shard: its handoff's **Verify with**)
- [ ] The return handoff records evidence or the gap for each acceptance criterion. Missing pre-merge proof means `partial`, or `blocked` if you can't proceed
- [ ] A named must-not-break check has its expected failure on the broken base or fixture and its pass on the candidate, or what couldn't be verified
- [ ] Changed user journeys were exercised on the running preview, with actions and outcomes under **Proof of done**
- [ ] Self-check run on the final diff, then `orch-deslop` on it and your prose, and verify re-run
- [ ] Only files you own changed (`git diff --stat origin/<PR base>...HEAD`)
- [ ] Every non-obvious decision and assumption is under "Decisions made"
- [ ] Return handoff committed, bulletin re-read, branch pushed, and draft PR opened. Its body links the handoffs and summarizes proof and outstanding checks

## 7. Assume and flag, or stop

First resolve what you can yourself: read the code, linked repos, packages and docs. Never ask permission to look something up. Then:

- **Reversible and inside your scope**: pick the reading that best fits the spec, record `Assumed: <choice> — <why>` under "Decisions made", and continue.
- **You need an answer but can keep working**: send the lead's thread one line with `t3_thread_send`, then carry on with your default or another part of the task. No reply means the default stands; record it as `Assumed:`.
  `QUESTION <K>: <question> | default: <what I will do> | blocks: <what waits on this>`
- **Stop with `Blocked: <question>`** in the return handoff for scope growth, a file you don't own, a contract change, anything irreversible, or anything that contradicts the spec, including a plan that turns out to be wrong.

A short honest handback is better than a confident wrong one.

## 8. GBrain (cross-project memory)

The repo docs are the source of truth for this project. Only the lead reads and writes GBrain. A spec author may search it but doesn't write. **Implementers and reviewers don't call it at all**, even if a tool or plugin invites them to: what you need is under "Known gotchas" in the handoff. Put lessons worth keeping under "For GBrain (lead to promote)" in the return handoff, without secrets, tokens, `.env` values or customer data.
<!-- ph-orch:end -->

## Local rules (outside the managed block)

- **Auto-merge line count** (§5a): lines under `docs/handoffs/` don't count toward the 50-line limit (`AUTO_MERGE_EXCLUDE` in `.ph-orch.json`). Decided by the human 2026-11-09.

