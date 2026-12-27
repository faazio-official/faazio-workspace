---
name: systematic-debugging
description: Use when encountering any bug, test failure, or unexpected behavior, before proposing fixes
---

# Systematic Debugging

**Core principle:** ALWAYS find root cause before attempting fixes. Symptom fixes are failure.

**The Iron Law:** `NO FIXES WITHOUT ROOT CAUSE INVESTIGATION FIRST`. If you haven't completed Phase 1, you cannot propose fixes.

## When to Use

Use for ANY technical issue: test failures, bugs in production, unexpected behavior, performance problems, build failures, integration issues.

**Use especially when:** under time pressure, a "quick fix" seems obvious, you've already tried multiple fixes, a previous fix didn't work, or you don't fully understand the issue.

**Don't skip when** the issue seems simple, you're in a hurry, or a manager wants it fixed NOW — systematic is faster than thrashing.

## The Four Phases

Complete each phase before moving to the next.

### Phase 1: Root Cause Investigation

1. **Read error messages carefully** — read warnings and stack traces fully; note file paths, line numbers, codes.
2. **Reproduce consistently** — exact steps, every time; if not reproducible, gather more data, don't guess.
3. **Check recent changes** — git diff/commits, new dependencies, config and environment differences.
4. **Gather evidence in multi-component systems** — instrument each boundary, run once, see which layer fails (example in `references/process-details.md`).
5. **Trace data flow** — where does the bad value originate? Follow callers up to the source; fix at source. Technique: `references/root-cause-tracing.md`.

### Phase 2: Pattern Analysis

1. Locate similar working code in the same codebase.
2. Read any reference implementation COMPLETELY, not skimmed.
3. List every difference between working and broken, however small.
4. Understand dependencies, settings, config, environment, assumptions.

### Phase 3: Hypothesis and Testing

1. Form one specific hypothesis: "X is the root cause because Y".
2. Test minimally — smallest change, one variable at a time.
3. Verify before continuing; if it failed, form a NEW hypothesis, don't stack fixes.
4. If you don't know, say "I don't understand X" and gather more evidence.

### Phase 4: Implementation

1. **Create a failing test case** — simplest reproduction, automated if possible; MUST exist before fixing.
2. **Implement a single fix** — address the root cause; no "while I'm here" edits or bundled refactoring.
3. **Verify the fix** — test passes, no other tests broken, issue resolved; use the `superpowers:verification-before-completion` skill before claiming success.
4. **If the fix doesn't work** — with < 3 attempts, return to Phase 1 with new information; with ≥ 3, STOP and question the architecture (`references/process-details.md`).

## Quick Reference

| Phase | Key Activities | Success Criteria |
|-------|---------------|------------------|
| **1. Root Cause** | Read errors, reproduce, check changes, gather evidence | Understand WHAT and WHY |
| **2. Pattern** | Find working examples, compare | Identify differences |
| **3. Hypothesis** | Form theory, test minimally | Confirmed or new hypothesis |
| **4. Implementation** | Create test, fix, verify | Bug resolved, tests pass |

## Red Flags — STOP and Return to Phase 1

"Quick fix now, investigate later" · "Just try changing X" · multiple changes at once · skipping the test · "It's probably X" · proposing fixes before tracing data flow · "One more fix attempt" after 2+ failures · each fix reveals a new problem elsewhere.

Full rationalization table and partner redirection signals: `references/process-details.md`.

## References

- `references/process-details.md` — multi-layer instrumentation example, architecture question after 3+ failed fixes, rationalizations, "no root cause" handling.
- `references/root-cause-tracing.md` — trace bugs backward through the call stack to the original trigger.
- `references/find-polluter.sh` — bisection script to find which test pollutes shared state.
- `references/defense-in-depth.md` — add validation at multiple layers after finding the root cause.
- `references/condition-based-waiting.md` — replace arbitrary timeouts with condition polling.
- `references/condition-based-waiting-example.ts` — worked example for condition-based waiting.
