  # Faazio SuperApp

Bare React Native superapp. All active work lives in `client/mobile/`.

## Start

```bash
cd client/mobile
npm install
gh workflow run android-debug.yml -f app=customer   # CI build; native Gradle is CI-only
```

Verify: `npm run ts:check` and `npm run check:boundaries` (run from `client/mobile/`), or from
the repo root `make verify-probe` then `make verify-all` — a harness without a shell reads the
`Verify` workflow instead (AGENTS.md → "Verification runner").

## Docs

- [docs/README.md](docs/README.md) — index + reading order
- [docs/DEVELOPER_ONBOARDING.md](docs/DEVELOPER_ONBOARDING.md) — getting started
- `data/DATA_CONTROL.md` — data ownership & status matrix
- [SELLER_WORKFLOWS.md](SELLER_WORKFLOWS.md) — every seller workflow, its surface, writes and doc
- [PAGE_CATALOG.md](PAGE_CATALOG.md) — every screen/path
