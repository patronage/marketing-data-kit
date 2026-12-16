# @patronage/ad-connector-contract

Google Ads, Meta Ads and LinkedIn Ads use this package for their existing **Ad Connector Manifests**. Each manifest offers six **Standard Ad Actions** (draft, add ads, edit, turn on, pause and remove), and draft accepts a platform-neutral **Campaign Spec**. Loop's ad work calls each connector's own methods through **Code Mode** ([ADR 0080](../../../docs/adr/0080-operator-code-mode-calls-run-on-the-operators-workos-pipes-connection.md)).

The package holds types, validators and helpers only. It depends on `@patronage/connector-lifecycle` and on nothing else, and it never reads credentials, persists receipts or calls a platform.

## Entry points

| Entry | What it holds |
| --- | --- |
| `.` | The contract types, Campaign Spec validators (`campaignSpecProblems`, `prepareSpecFor`), spend-effect helpers, the step runner and `reconcileAdActionSteps`. |
| `./money` | ISO 4217 decimal-string money and conversion to each platform's native unit. |
| `./tracking` | Resolves a link's UTM parameters from the Project policy, the campaign and the ad, then applies them through the manifest's `linkTracking` mechanism. |
| `./conformance` | `verifyAdConnectorConformance`, the eight manifest checks, and the shared fixture campaigns. |

## Maintaining a manifest

1. Export the manifest from the connector package's `./manifest` entry point.
2. Build each action's plan with `createAdActionPlan`, and refuse a spec it cannot express with `refuse` and a problem that names the part.
3. Run multi-step writes through `runAdActionSteps`, so the connector rechecks the Spend Effect before its first write and resumes from the same receipt.
4. Add a conformance test that calls `assertAdConnectorConformance` with a fake client over recorded fixtures.
5. Regenerate the registry: `pnpm --filter @patronage/ad-connectors generate`.

The Google Ads, Meta Ads and LinkedIn Ads packages are the working examples.
