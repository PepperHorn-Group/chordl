# Handoff: K — <title> (<from> → <to>)

- **Date:** YYYY-MM-DD
- **Type:** dispatch | quick | return | review | park | human
- **Ledger:** NNNN · **Spec:** <path> · **Plan:** <path> (task Tn)
- **Branch:** orch/K-<slug> · **Worktree:** <path or "created by T3">
- **PR:** <url once opened>
- **Base commit:** <main HEAD before this handoff was committed> · **PR base:** <main branch, or orch/NNNN-int for a swarm shard>
- **Port (if running a server):** <PORT_BASE + NNNN*10 + N>
- **Lead thread:** <T3 thread id, for `QUESTION` lines>
- **Bulletin:** `docs/handoffs/NNNN-notes.md` on the main branch. Read it at the start and again before opening the PR. Missing means no notes yet
- **Status:** open | acked | closed

## Goal
<!-- One paragraph. What "done" looks like. -->
<!-- Type `quick`: fill in only Goal, Files you own, Acceptance criteria, and Verify with. -->

## Context you need
<!-- Links first. Inline only what removes ambiguity. Assume zero chat history. -->

## Scope
- **In:**
- **Out:**
- **Files you own:**
- **Do not touch:**

## Acceptance criteria
- [ ]

## Verify with
<!-- Map commands or manual checks to the acceptance criteria. For a changed user journey, name the entry point, role or fixture, and expected end state. Use the project's existing browser runner or preview. -->
<!-- For a consequential fix or risky behavior change, name the must-not-break behavior and the focused check. List the broken-base or local-fixture setup separately from candidate commands. Say whether both results are required before merge. -->
```bash
```

## Known gotchas / decisions already made
<!-- The lead puts here what its GBrain search turned up, with page names. This is all the receiver gets: implementers and reviewers don't call GBrain. -->

## Open questions
<!-- For the receiver to answer, or for the sender to resolve before work starts. -->

---
## Receiver ack
<!-- Implementer fills this in FIRST and commits it on its branch (reviewers acknowledge in their PR comment instead): a restatement of the goal in their own words, plus any questions. "Blocked: <q>" is a valid ack for scope growth, a file you don't own, a contract change, anything irreversible, or a reading that contradicts the spec. For reversible ambiguity inside your scope, assume, flag it under Decisions made, and continue. -->

---
## Return (implementer → lead; fill in when done, or in a separate …-to-lead.md)
- **Outcome:** done | partial | blocked
- **PR:** <url>
- **Commits:** <sha range>
- **Self-check:** <n> found and fixed
  <!-- Run the "Correctness and breakage" list from the orch-review skill (§2) against your final diff before opening the PR. Repeat it and orch-deslop after any later edit, and count every pass. -->
- **What changed:**
- **Proof of done**
  - <Criterion> — <pass | fail | not run> on <tested SHA and environment> — <check, observed result, and evidence link or output>
  <!-- One entry per criterion. For click-throughs, include actions, observed end state, and viewport if relevant. Attach a trace or screenshot when useful. A screenshot alone does not prove a transition or persistence. -->
  <!-- For a must-not-break check, record the command, broken SHA or fixture condition, expected failing assertion and observed failure, then the candidate SHA and passing result. Report any side of the comparison that was not run. -->
  <!-- For not run, say why. Report partial if required pre-merge proof is missing, or blocked if work cannot proceed. Name any separate staging, live, or device checks still pending. -->
- **Decisions made:** <anything a reviewer would ask "why?" about; flag any that deserve an ADR>
  - Assumed: <choice> — <why> <!-- one line per assumption, or "none" -->
- **Out-of-scope issues found:**
- **Follow-ups:**
- **For GBrain (lead to promote):** <lessons or gotchas worth remembering across projects>

End your final message with this line. `head` is the pushed head SHA, or your last commit if you couldn't push:
`RESULT <K> outcome=<done|partial|blocked> pr=<url|none> head=<sha> handoff=<path> assumptions=<n>`
