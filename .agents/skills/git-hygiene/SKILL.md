---
name: git-hygiene
description: "Use when staging, committing, branching, squashing, or preparing to push changes in this repo — enforces strict branch checks, secret/junk audits, atomic commit consolidation, Conventional Commit messages, and pre-push verification."
---

# Git hygiene (strict)

Apply before any commit, amend, squash, or push. Never push without explicit user confirmation.

## Hard rules

- Never commit or push directly to protected branches (`main`, `master`, `client/updatedwebui`).
- Never rewrite pushed history on `main` or `client/updatedwebui` (Lovable-connected).
- Never commit secrets, `.env` values, tokens, credentials, DB URLs, PII, build artifacts or logs.
- One logical change = one commit; no WIP, lint-fix, typo or follow-up commits.
- Prefer `git commit --amend --no-edit` when the previous unpushed commit is the same task.
- Ask before `git push` or `git push --force-with-lease`.

## 5-step checklist

1. **Branch check**
   - Run `git status` and `git branch --show-current`.
   - If on `main`, `master` or `client/updatedwebui`, create a feature branch first:
     `git switch -c <type>/<short-kebab-description>` (or `ai/<task-name>`).
   - Preserve any unrelated uncommitted work; never discard it to clean a branch.

2. **Secret & junk audit**
   - Inspect `git status` and `git diff --cached --stat` before staging.
   - Refuse to stage `.env`, `.env.*` (except tracked `.env.example`), credentials, key/keystore
     files (`*.p8`, `*.jks`, `*.mobileprovision`), build outputs (`build/`, `dist/`, `.vite/`),
     `node_modules/`, temp logs (`*.log`), `graphify-out/`, or agent scratchpads.
   - Never use blind `git add .`; stage explicit paths or `git add -p`.

3. **Consolidate into atomic commits**
   - Group staged changes by logical concern; split unrelated concerns into separate commits.
   - For a messy unpushed branch with many WIP commits, squash cleanly:
     `git fetch origin main && git reset --soft origin/main` (only when the branch has no
     meaningful history to preserve and nothing is pushed).
   - Re-stage by logical concern, then commit once per concern.

4. **Message formatting**
   - Subject: `<type>(<scope>): <imperative summary>` ≤50 chars, no trailing period.
   - Allowed types: `feat`, `fix`, `refactor`, `test`, `docs`, `chore`.
   - When touching more than 3 files (or non-obvious changes), add a body separated by a blank
     line, wrapped at 72 chars, with bullet points explaining what and why.

5. **Pre-push verification**
   - For any local runtime/DB/E2E check, run it through `scripts/verify-local.sh` (blocks hosted
     DSNs/URLs from `.env`).
   - Run `make verify-probe`.
   - If `TERMINAL`, run `make verify` (or the relevant area target) and report real results.
   - If `REMOTE`, push only the feature branch and read the CI `Verify` result.
   - Never push `main`; open/update the PR and configure **Squash and Merge**.
