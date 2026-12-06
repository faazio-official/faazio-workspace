# Rider (Delivery Partner) Maestro flows

UI flows for the Android `delivery` flavour — `appId: com.faazio.deliverypartner`. Pair them with
the Go orchestrator in `server/gateway/cmd/rider-qa`, which creates the real order, dispatches it,
verifies the seller QR and reads the customer's handover OTP:

| Flow | Run with | Asserts |
| --- | --- | --- |
| `01-login.yaml` | phone + real OTP (`TEST_RIDER_PHONE`, `TEST_RIDER_OTP`) | OTP sign-in lands on Offers |
| `02-online-toggle.yaml` | signed-in rider | presence flips Online/Offline against the gateway |
| `03-accept-offer.yaml` | `--scenario=full-trip` started after the flow | live offer → Route screen |
| `04-pickup-scanner.yaml` | active route | scanner opens, Cancel keeps the route |
| `05-otp-handover.yaml` | `TEST_DELIVERY_OTP` from the customer inbox | COD + OTP completes the drop |
| `06-reject-offer.yaml` | `--scenario=fleet-cascade` | reject returns to Offers, rider stays online |

```bash
maestro test client/mobile/.maestro/rider/02-online-toggle.yaml \
  -e TEST_RIDER_PHONE=9876543210 -e TEST_RIDER_OTP=123456
```

Maestro cannot drive the camera or read SMS, so QR pickup and the Firebase OTP are supplied by the
orchestrator / by hand; everything else is asserted from the gateway's real state.
