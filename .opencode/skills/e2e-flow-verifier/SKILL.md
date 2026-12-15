---
name: e2e-flow-verifier
description: "Use when writing, running or repairing Playwright E2E specs under e2e/ — sells the real flow (landing-page seller application, portal seller review), proves a typed error envelope reaches the UI, and never reports a skip or a missing stack as a pass."
---

# E2E flow verifier

The browser is the last gate: it proves the control, the wire form and the rendered message agree.

## Rules

1. **Drive the real stack.** `make verify-e2e` starts the landing page and the portal, and talks to
   the gateway named by `E2E_GATEWAY_URL`. Never stub the API in a spec that claims to verify a
   flow; a stub proves the mock, not the product.
2. **Assert the envelope, not the colour.** The durable assertion is that a `409` duplicate answers
   the typed card (`matchedField` on phone or email), that `shop_photo_unavailable` reaches the
   recovery step, and that no raw `500` reaches the page. Selectors and copy change; codes do not.
3. **Skip loudly, never silently.** A spec that needs the gateway uses
   `test.skip(!process.env.E2E_GATEWAY_URL, "...")` with the reason, and the run reports skips as
   skips. A skip is never a pass and is never reported as "verified".
4. **One call, whole path.** A browser call keeps the state it needs: navigate, fill, submit, reload,
   assert — in one spec, because a fresh context per call loses everything.
5. **Clean up what you created.** A spec that submits an application uses a unique email/phone per
   run (`e2e-${Date.now()}@example.com`) so a re-run never trips the duplicate guard it is not
   testing.
6. **Repair from the failure.** Read the Playwright trace/screenshot and the failed step, fix the
   spec or the product at the line it names. Never retry a red run hoping for green, never delete
   an assertion to make it pass.

## When a spec fails

Name the step, the expected text, the received text and the URL. If the failure is in the product,
fix the product and say which `file:line` changed; if the stack was missing, report the spec as not
run, with the env var that was absent.
