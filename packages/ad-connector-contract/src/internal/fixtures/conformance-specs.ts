import type { CampaignSpec } from "../types.js";

const SHA256_PLACEHOLDER: string = "0".repeat(64);

/** One campaign Google, Meta and LinkedIn each draft. */
export const exampleSpec: CampaignSpec = {
  audience: {
    languages: ["en"],
    locations: { include: [{ code: "US", kind: "country" }] },
  },
  bid: {
    kind: "capped",
    max: { amount: "4.00", currency: "USD" },
    per: "click",
  },
  budget: { amount: { amount: "20.00", currency: "USD" }, period: "daily" },
  currency: "USD",
  extensions: {
    linkedin_ads: {
      organization: "urn:li:organization:1000001",
      politicalIntent: "not_political",
    },
    meta_ads: { pageId: "1000000000000001", specialAdCategories: [] },
  },
  groups: [
    {
      ads: [
        {
          callToAction: "learn_more",
          creative: {
            kind: "image",
            ref: "https://example.org/assets/faster-pages.png",
            sha256: SHA256_PLACEHOLDER,
          },
          destination: { url: "https://example.org/migrate?v=faster" },
          id: "faster-pages-1",
          name: "Faster pages 1",
          text: {
            bodies: [
              "Keep your content and drop the plugin updates.",
              "Get a migration plan for your site in a week.",
            ],
            headlines: [
              "Move off WordPress",
              "Faster pages, less upkeep",
              "Plan your site migration",
            ],
          },
        },
      ],
      extensions: {
        google_ads: {
          keywords: [
            { match: "phrase", text: "wordpress migration" },
            { match: "exact", text: "move off wordpress" },
          ],
        },
      },
      id: "faster-pages",
      name: "Faster pages",
    },
  ],
  name: "Spring site migration",
  objective: "traffic",
  schedule: { end: "2027-03-31", start: "on_turn_on" },
};

/** #2899's second use case: a nonprofit lead-generation campaign in Canada, in CAD. */
export const canadaLeadSpec: CampaignSpec = {
  audience: {
    languages: ["en", "fr"],
    locations: { include: [{ code: "CA", kind: "country" }] },
  },
  bid: { kind: "automatic" },
  budget: { amount: { amount: "35.00", currency: "CAD" }, period: "daily" },
  currency: "CAD",
  extensions: {
    linkedin_ads: {
      organization: "urn:li:organization:1000002",
      politicalIntent: "not_political",
    },
    meta_ads: { pageId: "1000000000000002", specialAdCategories: [] },
  },
  groups: [
    {
      ads: [
        {
          callToAction: "sign_up",
          creative: {
            kind: "image",
            ref: "https://example.org/assets/volunteer.png",
            sha256: SHA256_PLACEHOLDER,
          },
          destination: {
            tracking: { override: { campaign: "volunteer-drive" } },
            url: "https://example.org/volunteer?ref=ads",
          },
          id: "volunteer-1",
          name: "Volunteer 1",
          text: {
            bodies: [
              "Give two hours a month to a neighbour who needs it.",
              "Training is free and takes one evening.",
            ],
            headlines: [
              "Volunteer this spring",
              "Two hours a month helps",
              "Join our volunteer team",
            ],
          },
        },
      ],
      extensions: {
        google_ads: {
          keywords: [
            { match: "phrase", text: "volunteer opportunities" },
            { match: "phrase", text: "volunteer near me" },
          ],
        },
      },
      id: "volunteers",
      name: "Volunteers",
    },
  ],
  name: "Spring volunteer drive",
  objective: "leads",
  schedule: { end: { afterDays: 30 }, start: "on_execute" },
};

/** The shared specs every connector's conformance run drafts. */
export const CONFORMANCE_SPECS: readonly CampaignSpec[] = [
  exampleSpec,
  canadaLeadSpec,
];
