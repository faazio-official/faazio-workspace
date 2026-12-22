# Evidence template for docs/SUPERADMIN_AUDIT.md

Paste this block verbatim under the route being audited. Fill every line; write "Not verified" where
a step could not be run (never "pass").

```markdown
### <route> — <iteration date> — <DONE | PARTIAL | BLOCKED>

- Environment: prod read-only (https://app.faazio.com<route>) / local (<url>)
- Viewports checked: 390x844, 768x1024, 1280x800

Console
- error/warning: <verbatim message> at <file:line> (or "none observed")

Network
- 4xx/5xx: <METHOD> <URL> -> <status> | response: <verbatim snippet> (or "none observed")
- slow (>2s): <METHOD> <URL> -> <ms> (or "none observed")

DOM geometry (getBoundingClientRect)
- horizontal overflow: <documentElement.scrollWidth vs clientWidth> (or "none")
- clipped text: <selector> scrollWidth=<> clientWidth=<> (or "none")
- overlaps: <selector A> vs <selector B> (or "none")
- wrapped tabs/buttons: <selector> lines=<> (or "none")
- KPI card heights: <min>..<max> px (mismatch if > 2px)
- click targets < 36px: <selector> w=<> h=<> (or "none")

Rubric metrics (docs/UI_AUDIT_RUBRIC.md)
- expected columns/metrics: <list>
- missing: <list>
- present but wrong source: <list>

Steps run
1. <action> -> <observed> (or "Not verified: <reason>")

Open findings
- <finding with file:line and likely cause>

Mutations tested locally
- <action> -> <result> (prod: never)
```

## Rules

- Paste raw console and network strings verbatim; redact tokens/cookies/emails (PII).
- Record geometry numbers, not adjectives ("card 216px vs 232px", not "cards uneven").
- Every claim cites `file:line` or the selector/URL it came from.
- Do not run migrations against prod from this protocol without the safe-migration checklist
  (`server/AGENTS.md`, `docs/RUNBOOKS/DATABASE_MIGRATIONS.md`).
