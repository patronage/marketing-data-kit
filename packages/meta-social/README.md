# @patronage/meta-social

Worker-safe Meta organic social Graph API primitives for Patronage Core.

This package covers organic Facebook Page and Instagram Business reads, publishing, insights, and discovery used by content promotion and creative analysis. Comment support is explicit: listing and moderation use Facebook Comment fields, while replies and deletion support both Facebook and Instagram. Paid account insights, Ad Library, audiences, leads, and Conversions API belong in `@patronage/meta-ads`.

## Runtime Boundary

The root and capability imports are safe to load in Worker runtimes without `nodejs_compat`:

```ts
import { createMetaSocialClient } from "@patronage/meta-social";
import { createMetaCommentsClient } from "@patronage/meta-social/comments";
import { createMetaInstagramClient } from "@patronage/meta-social/instagram";
import { createMetaPagesClient } from "@patronage/meta-social/pages";
```

Runtime code uses caller-provided auth material and `fetch`. It does not read environment variables, import `dotenv`, import `automation/meta`, load local client config, create module-level clients, or use Node-only APIs.

Reads retry HTTP 429 and 5xx responses up to three attempts, honouring `Retry-After`, with the same policy as `@patronage/meta-ads`. Writes (`POST` and `DELETE`) are sent once and never retried, because Meta may already have applied a write that returned an error. The default Graph API version is pinned to the `@patronage/meta-ads` default, and a test fails if the two drift.

## Provider Library Spike

The official `facebook-nodejs-business-sdk` / Meta Business SDK remains a candidate for the paid ads package, but this organic social first slice does not adopt it. The current needs are a small set of Graph API read edges, and the SDK brings a broad generated business object model plus Node/browser packaging that still needs explicit Cloudflare Worker import and module-load proof before it should sit behind a public package boundary.

Use the current fetch implementation until a later spike proves an SDK improves coverage without weakening the Worker-safe contract.

## Basic Usage

```ts
const client = createMetaSocialClient({ accessToken: pageAccessToken });

const posts = await client.getPagePosts({
  pageId: "123456789012345",
  since: "2026-03-31",
  until: "2026-03-31",
});
```

Pass a page token for Page/Instagram edges. If an appsecret proof is required, compute it outside this package and pass `appSecretProof` with the client options.

## Read-only live canary

`pnpm --filter @patronage/meta-social smoke:live` starts with a User Access Token from `META_SOCIAL_USER_ACCESS_TOKEN`. It uses that token only to discover `/me/accounts`, selects the Page linked to `META_SOCIAL_INSTAGRAM_USER_ID`, and uses the returned Page Access Token for subsequent Page and Page-linked Instagram reads. The canary never prints the returned Page token and excludes every mutation method.
