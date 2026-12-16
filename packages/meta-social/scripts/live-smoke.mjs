import {
  createMetaSocialClient,
  runMetaSocialReadCanary,
} from "../dist/index.js";

const userAccessToken = requiredEnv("META_SOCIAL_USER_ACCESS_TOKEN");
const instagramUserId = requiredEnv("META_SOCIAL_INSTAGRAM_USER_ID");
const until = process.env.META_SOCIAL_CANARY_UNTIL ?? today();
const since = process.env.META_SOCIAL_CANARY_SINCE ?? daysBefore(until, 1);
const client = createMetaSocialClient({ accessToken: userAccessToken });
const results = await runMetaSocialReadCanary(client, {
  businessDiscoveryUsername:
    process.env.META_SOCIAL_BUSINESS_DISCOVERY_USERNAME,
  hashtagQuery: process.env.META_SOCIAL_HASHTAG_QUERY,
  instagramUserId,
  sensitiveValues: [userAccessToken],
  since,
  until,
});

console.log(
  JSON.stringify(
    {
      instagramUserId,
      mode: "read-only",
      provider: "meta-social",
      results,
      since,
      until,
    },
    null,
    2
  )
);
if (results.some(({ status }) => status === "failed")) {
  process.exitCode = 1;
}

function requiredEnv(name) {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`Set ${name} before running the Meta Social canary.`);
  }
  return value;
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

function daysBefore(value, days) {
  const date = new Date(`${value}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - days);
  return date.toISOString().slice(0, 10);
}
