# Known test limitations

What the automation in this tree cannot or does not do today. Each line names what would unblock it.

| Limitation | Effect | Unblocked by |
| --- | --- | --- |
| No mobile E2E in CI (only 6 Maestro rider flows exist, no workflow runs them) | Rider, customer and seller UI behaviour is never executed automatically | An emulator-capable CI job; DEF-007 |
| No customer or seller Maestro flows | These surfaces have no automated journey at all | Writing flows + `testID`s on the screens |
| No iOS verification in CI beyond `ios-release.yml` | An Android run never proves iOS | macOS runner + simulator, or a device run |
| No cross-application simulation | A workflow split across apps is never asserted end to end | A Go integration test registering both routers |
| Gateway E2E probe needs a gateway | It runs on the throwaway compose stack `scripts/verify-e2e.sh` starts; without docker and without `vars.E2E_GATEWAY_URL` it skips loudly | docker on the runner (present); optionally `vars.E2E_GATEWAY_URL` pointed at staging; DEF-003 |
| No runtime assertion of `autoDispatch` | Background goroutine failure leaves an order stuck with no signal | Deterministic dispatch seam or an outbox assertion |
| No concurrency test for stock or payments | Overselling and duplicate rows can ship unnoticed | `-race` concurrency tests; DEF-002/DEF-006 |
| No Razorpay signature/replay contract test | Webhook verification is unproven | Razorpay test-mode key as a repository secret |
| No FCM/APNs delivery assertion | `notifyRider` is unproven end to end | A push-contract double or a device run; RISK-1 |
| Maps/Routes, R2, Valkey, MongoDB live paths | Only hermetic doubles can run without keys | Sandbox credentials |
| No visual regression baseline | UI drift is invisible | Playwright/Maestro screenshot baselines with deterministic data |
| No role × route authorization matrix | An authorization bypass could ship | A table-driven Go test per role |
| `verify-db` needs an unseeded database | The gate silently skips without `DATABASE_URL` | The service containers (`qa.yml` already sets them) |
| The agent that wrote this ran no command | Nothing here is runtime verified, including the new payment-idempotency fix | `make test-backend-race` on a machine with Go + Docker |
