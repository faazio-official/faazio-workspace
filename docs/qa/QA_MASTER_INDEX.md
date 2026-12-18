# QA master index

Single entry point for the Faazio QA engineering work. Every document below is kept in step with
the tree: a change that alters behaviour, a test or a CI gate must update the document that names it.

| Document | What it holds |
| --- | --- |
| [FEATURE_INVENTORY.md](FEATURE_INVENTORY.md) | Every inspected feature, its screen, its API, its tables, its consumers and its status class |
| [END_TO_END_FLOW_CATALOG.md](END_TO_END_FLOW_CATALOG.md) | Every cross-application workflow traced action → handler → service → tables → downstream app |
| [DEFECT_REGISTER.md](DEFECT_REGISTER.md) | Confirmed defects, potential risks and unverified assumptions, with evidence |
| [TESTABILITY_MATRIX.md](TESTABILITY_MATRIX.md) | Which seams can be tested, at which level, and what blocks each one |
| [TEST_COVERAGE_MATRIX.md](TEST_COVERAGE_MATRIX.md) | Inventoried feature → its tests → execution level → current status |
| [CI_TEST_STRATEGY.md](CI_TEST_STRATEGY.md) | The three verification levels and the workflows (`verify.yml`, `qa.yml`) that run them |
| [QA_EXECUTION_GUIDE.md](QA_EXECUTION_GUIDE.md) | How to run each gate locally and in CI, and the safe-environment rules |
| [KNOWN_TEST_LIMITATIONS.md](KNOWN_TEST_LIMITATIONS.md) | What CI cannot run today and what is blocked on external configuration |
| [IMPLEMENTATION_PROGRESS.md](IMPLEMENTATION_PROGRESS.md) | Persistent progress journal: done, verified-by-reading, next |
| [QA_VERIFICATION_EVIDENCE.md](QA_VERIFICATION_EVIDENCE.md) | Consolidated runtime-evidence log: executed tests, asserted persisted outcomes, commands and open gaps |

## Status vocabulary (fixed, used by every document)

Feature implementation class — `REAL_AND_PERSISTED`, `PARTIALLY_IMPLEMENTED`, `CLIENT_ONLY`,
`MOCKED_OR_HARDCODED`, `TOAST_ONLY`, `DEAD_OR_UNUSED`, `READ_ONLY`, `BROKEN`, `UNKNOWN`.

Evidence class — `VERIFIED_STATIC` (source and data flow read), `VERIFIED_RUNTIME` (executed and
observed), `INFERRED` (implied by source, not proven), `UNKNOWN` (not enough evidence).

No document may report `VERIFIED_RUNTIME` for anything this session did not execute. Nothing in
this session was executed: the agent has no shell, so the only evidence class available here is
`VERIFIED_STATIC` on files read, and `INFERRED` on everything derived from them.

## Relationship to the earlier discovery report

`docs/engineering/QA_DISCOVERY.md` was a partial forensic inspection. Findings carried forward
from it are re-checked before a fix or a test is written; the re-check notes live in
[DEFECT_REGISTER.md](DEFECT_REGISTER.md) section "Revalidation log".
