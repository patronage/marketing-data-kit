import { currencyExponent, moneyProblem } from "../money.js";
import type {
  AdConnectorManifest,
  AdSpec,
  Audience,
  Bid,
  Budget,
  CampaignSpec,
  CoreLevel,
  CoreObjective,
  Creative,
  SpecProblem,
} from "./types.js";

type Path = readonly (number | string)[];

export const CORE_OBJECTIVES: readonly CoreObjective[] = [
  "awareness",
  "conversions",
  "engagement",
  "leads",
  "traffic",
];
const BID_EVENTS = new Set(["click", "result", "thousand_impressions"]);
const CALLS_TO_ACTION = new Set([
  "apply_now",
  "contact_us",
  "donate_now",
  "download",
  "get_quote",
  "learn_more",
  "register",
  "sign_up",
  "subscribe",
]);
const TRACKING_KEYS = new Set(["campaign", "content", "medium", "source"]);
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;
const COUNTRY_PATTERN = /^[A-Z]{2}$/u;
const REGION_PATTERN = /^[A-Z]{2}-[A-Z0-9]{1,3}$/u;
const LANGUAGE_PATTERN = /^[a-z]{2}$/u;
const ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/u;
const SHA256_PATTERN = /^[a-f0-9]{64}$/u;
export const RELATIVE_STARTS: readonly string[] = ["on_execute", "on_turn_on"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function problem(path: Path, message: string): SpecProblem {
  return { message, path };
}

function nonEmptyString(
  value: unknown,
  path: Path,
  field: string
): SpecProblem[] {
  return typeof value === "string" && value.trim() !== ""
    ? []
    : [problem(path, `${field} must be a non-empty string.`)];
}

function isDate(value: string): boolean {
  if (!DATE_PATTERN.test(value)) {
    return false;
  }
  const parsed = new Date(`${value}T00:00:00Z`);
  return (
    !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value)
  );
}

function moneyProblems(
  value: unknown,
  path: Path,
  currency: string
): SpecProblem[] {
  const issue = moneyProblem(value);
  if (issue) {
    return [problem(path, `Money ${issue}.`)];
  }
  const money = value as { currency: string };
  return money.currency === currency
    ? []
    : [
        problem(
          [...path, "currency"],
          `Every amount must be in the spec's currency, ${currency}.`
        ),
      ];
}

export function budgetProblems(
  value: unknown,
  path: Path,
  currency: string
): SpecProblem[] {
  if (!isRecord(value)) {
    return [problem(path, "A budget must state its period and amount.")];
  }
  if (value.period !== "daily" && value.period !== "total") {
    return [
      problem(
        [...path, "period"],
        'A budget\'s period must be "daily" or "total". There is no default.'
      ),
    ];
  }
  return moneyProblems(value.amount, [...path, "amount"], currency);
}

export function bidProblems(
  value: unknown,
  path: Path,
  currency: string
): SpecProblem[] {
  if (!isRecord(value)) {
    return [problem(path, "A bid must be an object with a kind.")];
  }
  if (value.kind === "automatic") {
    return [];
  }
  if (value.kind !== "capped" && value.kind !== "manual") {
    return [
      problem(
        [...path, "kind"],
        'A bid\'s kind must be "automatic", "capped" or "manual".'
      ),
    ];
  }
  return [
    ...moneyProblems(value.max, [...path, "max"], currency),
    ...(BID_EVENTS.has(String(value.per))
      ? []
      : [
          problem(
            [...path, "per"],
            'A bid is per "click", "result" or "thousand_impressions".'
          ),
        ]),
  ];
}

export function scheduleProblems(value: unknown, path: Path): SpecProblem[] {
  if (!isRecord(value)) {
    return [problem(path, "A schedule needs a start.")];
  }
  const found: SpecProblem[] = [];
  const { end, start } = value;
  if (
    typeof start !== "string" ||
    !(RELATIVE_STARTS.includes(start) || isDate(start))
  ) {
    found.push(
      problem(
        [...path, "start"],
        'start must be a YYYY-MM-DD date, "on_execute" or "on_turn_on".'
      )
    );
  }
  if (end !== undefined) {
    if (isRecord(end)) {
      const days = end.afterDays;
      if (typeof days !== "number" || !Number.isSafeInteger(days) || days < 1) {
        found.push(
          problem(
            [...path, "end", "afterDays"],
            "afterDays must be a whole number of days, 1 or more."
          )
        );
      }
    } else if (typeof end !== "string" || !isDate(end)) {
      found.push(
        problem(
          [...path, "end"],
          "end must be a YYYY-MM-DD date or { afterDays }."
        )
      );
    } else if (typeof start === "string" && isDate(start) && end < start) {
      found.push(problem([...path, "end"], "end must not be before start."));
    }
  }
  return found;
}

export function audienceProblems(value: unknown, path: Path): SpecProblem[] {
  if (!isRecord(value) || !isRecord(value.locations)) {
    return [problem(path, "An audience needs locations to include.")];
  }
  const found: SpecProblem[] = [];
  const { exclude, include } = value.locations;
  if (!Array.isArray(include) || include.length === 0) {
    found.push(
      problem(
        [...path, "locations", "include"],
        "Include at least one location."
      )
    );
  }
  for (const [key, list] of [
    ["include", include],
    ["exclude", exclude ?? []],
  ] as const) {
    if (!Array.isArray(list)) {
      found.push(
        problem([...path, "locations", key], `${key} must be a list.`)
      );
      continue;
    }
    for (const [index, target] of list.entries()) {
      const at = [...path, "locations", key, index];
      if (!isRecord(target)) {
        found.push(problem(at, "A location must be an object."));
      } else if (target.kind === "country") {
        if (!COUNTRY_PATTERN.test(String(target.code))) {
          found.push(
            problem(
              [...at, "code"],
              "A country is an ISO 3166-1 alpha-2 code, such as US."
            )
          );
        }
      } else if (target.kind === "region") {
        if (!REGION_PATTERN.test(String(target.code))) {
          found.push(
            problem(
              [...at, "code"],
              "A region is an ISO 3166-2 code, such as US-CA."
            )
          );
        }
      } else if (target.kind === "native") {
        found.push(
          ...nonEmptyString(
            target.connector,
            [...at, "connector"],
            "connector"
          ),
          ...nonEmptyString(target.id, [...at, "id"], "id")
        );
      } else {
        found.push(
          problem(
            [...at, "kind"],
            'A location\'s kind is "country", "region" or "native".'
          )
        );
      }
    }
  }
  if (
    value.languages !== undefined &&
    (!Array.isArray(value.languages) ||
      value.languages.some((code) => !LANGUAGE_PATTERN.test(String(code))))
  ) {
    found.push(
      problem(
        [...path, "languages"],
        "languages are ISO 639-1 codes, such as en."
      )
    );
  }
  return found;
}

export function trackingProblems(value: unknown, path: Path): SpecProblem[] {
  if (value === undefined || value === "default" || value === "off") {
    return [];
  }
  if (!isRecord(value) || !isRecord(value.override)) {
    return [
      problem(path, 'tracking must be "default", "off" or { override }.'),
    ];
  }
  return Object.entries(value.override).flatMap(([key, entry]) => {
    if (!TRACKING_KEYS.has(key)) {
      return [
        problem(
          [...path, "override", key],
          "Override source, medium, campaign or content."
        ),
      ];
    }
    return typeof entry === "string" &&
      entry.trim() !== "" &&
      entry.length <= 255
      ? []
      : [
          problem(
            [...path, "override", key],
            "A tracking value is 1 to 255 characters."
          ),
        ];
  });
}

function urlProblems(value: unknown, path: Path): SpecProblem[] {
  if (typeof value !== "string") {
    return [problem(path, "url must be a string.")];
  }
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" || parsed.protocol === "http:"
      ? []
      : [problem(path, "url must be an http or https link.")];
  } catch {
    return [problem(path, "url must be an absolute link.")];
  }
}

function creativeProblems(value: unknown, path: Path): SpecProblem[] {
  if (!isRecord(value)) {
    return [problem(path, "A creative must be an object with a kind.")];
  }
  switch (value.kind) {
    case "text": {
      return [];
    }
    case "image":
    case "video": {
      return [
        ...nonEmptyString(value.ref, [...path, "ref"], "ref"),
        ...(SHA256_PATTERN.test(String(value.sha256))
          ? []
          : [
              problem(
                [...path, "sha256"],
                "sha256 must be 64 lowercase hex characters."
              ),
            ]),
      ];
    }
    case "existing_post": {
      return [
        ...nonEmptyString(value.connector, [...path, "connector"], "connector"),
        ...nonEmptyString(value.postId, [...path, "postId"], "postId"),
      ];
    }
    default: {
      return [
        problem(
          [...path, "kind"],
          'A creative is "image", "video", "existing_post" or "text".'
        ),
      ];
    }
  }
}

function textListProblems(
  value: unknown,
  path: Path,
  field: string
): SpecProblem[] {
  if (!Array.isArray(value) || value.length === 0) {
    return [problem(path, `${field} needs at least one entry.`)];
  }
  return value.flatMap((entry, index) =>
    nonEmptyString(entry, [...path, index], field)
  );
}

function idProblems(value: unknown, path: Path): SpecProblem[] {
  return typeof value === "string" && ID_PATTERN.test(value)
    ? []
    : [
        problem(
          path,
          "id is 1 to 64 letters, digits, dots, dashes or underscores."
        ),
      ];
}

export function adSpecProblems(value: unknown, path: Path): SpecProblem[] {
  if (!isRecord(value)) {
    return [problem(path, "An ad must be an object.")];
  }
  const { destination } = value;
  return [
    ...idProblems(value.id, [...path, "id"]),
    ...nonEmptyString(value.name, [...path, "name"], "name"),
    ...creativeProblems(value.creative, [...path, "creative"]),
    ...(isRecord(value.text)
      ? [
          ...textListProblems(
            value.text.headlines,
            [...path, "text", "headlines"],
            "headlines"
          ),
          ...textListProblems(
            value.text.bodies,
            [...path, "text", "bodies"],
            "bodies"
          ),
        ]
      : [
          problem(
            [...path, "text"],
            "An ad needs text with headlines and bodies."
          ),
        ]),
    ...(value.callToAction === undefined ||
    CALLS_TO_ACTION.has(String(value.callToAction))
      ? []
      : [problem([...path, "callToAction"], "Unknown call to action.")]),
    ...(isRecord(destination)
      ? [
          ...urlProblems(destination.url, [...path, "destination", "url"]),
          ...trackingProblems(destination.tracking, [
            ...path,
            "destination",
            "tracking",
          ]),
        ]
      : [
          problem(
            [...path, "destination"],
            "An ad needs a destination with a url."
          ),
        ]),
  ];
}

function duplicateIds(
  ids: readonly string[],
  path: Path,
  what: string
): SpecProblem[] {
  const seen = new Set<string>();
  return ids.flatMap((id) => {
    if (seen.has(id)) {
      return [problem(path, `${what} id ${id} is used twice.`)];
    }
    seen.add(id);
    return [];
  });
}

/**
 * The daily-or-total rule: a budget sits on the campaign or on every group,
 * never both; every group uses one period; a total budget needs an end.
 */
function budgetPlacementProblems(
  value: Record<string, unknown>,
  groups: readonly unknown[]
): SpecProblem[] {
  const found: SpecProblem[] = [];
  const withBudget = groups.filter(
    (group) => isRecord(group) && group.budget !== undefined
  );
  if (value.budget !== undefined && withBudget.length > 0) {
    found.push(
      problem(
        ["budget"],
        "Put the budget on the campaign or on every group, not both."
      )
    );
  } else if (
    value.budget === undefined &&
    withBudget.length !== groups.length
  ) {
    found.push(
      problem(
        ["groups"],
        "With no campaign budget, every group needs its own budget."
      )
    );
  }
  const periods = new Set(
    withBudget.map(
      (group) => (group as { budget: { period?: unknown } }).budget.period
    )
  );
  if (periods.size > 1) {
    found.push(
      problem(["groups"], "Every group's budget must use the same period.")
    );
  }
  const usesTotal =
    (isRecord(value.budget) && value.budget.period === "total") ||
    periods.has("total");
  if (
    usesTotal &&
    (!isRecord(value.schedule) || value.schedule.end === undefined)
  ) {
    found.push(
      problem(["schedule", "end"], "A total budget needs an end date.")
    );
  }
  return found;
}

function groupProblems(
  group: unknown,
  path: Path,
  currency: string
): SpecProblem[] {
  const found: SpecProblem[] = [];
  if (!isRecord(group)) {
    found.push(problem(path, "A group must be an object."));
    return found;
  }
  found.push(
    ...idProblems(group.id, [...path, "id"]),
    ...nonEmptyString(group.name, [...path, "name"], "name")
  );
  if (group.budget !== undefined) {
    found.push(...budgetProblems(group.budget, [...path, "budget"], currency));
  }
  if (group.bid !== undefined) {
    found.push(...bidProblems(group.bid, [...path, "bid"], currency));
  }
  if (group.audience !== undefined) {
    found.push(...audienceProblems(group.audience, [...path, "audience"]));
  }
  if (!Array.isArray(group.ads) || group.ads.length === 0) {
    found.push(problem([...path, "ads"], "A group needs at least one ad."));
    return found;
  }
  for (const [adIndex, ad] of group.ads.entries()) {
    found.push(...adSpecProblems(ad, [...path, "ads", adIndex]));
  }
  return found;
}

/**
 * Every structural problem in a Campaign Spec, platform aside. The daily-
 * or-total rule lives here: a period is always stated, a total budget needs
 * an end, and a budget sits on the campaign or on every group, never both.
 */
export function campaignSpecProblems(value: unknown): readonly SpecProblem[] {
  if (!isRecord(value)) {
    return [problem([], "A Campaign Spec must be an object.")];
  }
  const found: SpecProblem[] = [];
  const currency = typeof value.currency === "string" ? value.currency : "";
  try {
    currencyExponent(currency);
  } catch {
    found.push(
      problem(["currency"], "currency must be a three-letter ISO 4217 code.")
    );
    return found;
  }
  found.push(...nonEmptyString(value.name, ["name"], "name"));
  if (!CORE_OBJECTIVES.includes(value.objective as CoreObjective)) {
    found.push(
      problem(
        ["objective"],
        `objective is one of ${CORE_OBJECTIVES.join(", ")}.`
      )
    );
  }
  found.push(
    ...bidProblems(value.bid, ["bid"], currency),
    ...scheduleProblems(value.schedule, ["schedule"]),
    ...audienceProblems(value.audience, ["audience"]),
    ...trackingProblems(value.tracking, ["tracking"])
  );
  if (value.budget !== undefined) {
    found.push(...budgetProblems(value.budget, ["budget"], currency));
  }
  if (!Array.isArray(value.groups) || value.groups.length === 0) {
    found.push(problem(["groups"], "A campaign needs at least one group."));
    return found;
  }
  const groups = value.groups as unknown[];
  found.push(...budgetPlacementProblems(value, groups));
  for (const [index, group] of groups.entries()) {
    found.push(...groupProblems(group, ["groups", index], currency));
  }
  const groupIds = groups.flatMap((group) =>
    isRecord(group) && typeof group.id === "string" ? [group.id] : []
  );
  const adIds = groups.flatMap((group) =>
    isRecord(group) && Array.isArray(group.ads)
      ? group.ads.flatMap((ad) =>
          isRecord(ad) && typeof ad.id === "string" ? [ad.id] : []
        )
      : []
  );
  found.push(
    ...duplicateIds(groupIds, ["groups"], "Group"),
    ...duplicateIds(adIds, ["groups"], "Ad")
  );
  return found;
}

export function editPatchProblems(
  value: unknown,
  currency: string
): readonly SpecProblem[] {
  if (!isRecord(value) || Object.keys(value).length === 0) {
    return [problem(["patch"], "An edit needs at least one field to change.")];
  }
  const found: SpecProblem[] = [];
  if (value.budget !== undefined) {
    found.push(...budgetProblems(value.budget, ["patch", "budget"], currency));
  }
  if (value.bid !== undefined) {
    found.push(...bidProblems(value.bid, ["patch", "bid"], currency));
  }
  if (value.schedule !== undefined) {
    found.push(...scheduleProblems(value.schedule, ["patch", "schedule"]));
  }
  if (value.audience !== undefined) {
    found.push(...audienceProblems(value.audience, ["patch", "audience"]));
  }
  if (value.name !== undefined) {
    found.push(...nonEmptyString(value.name, ["patch", "name"], "name"));
  }
  if (value.destination !== undefined) {
    found.push(
      ...(isRecord(value.destination)
        ? [
            ...urlProblems(value.destination.url, [
              "patch",
              "destination",
              "url",
            ]),
            ...trackingProblems(value.destination.tracking, [
              "patch",
              "destination",
              "tracking",
            ]),
          ]
        : [problem(["patch", "destination"], "destination needs a url.")])
    );
  }
  const known = new Set([
    "audience",
    "bid",
    "budget",
    "destination",
    "extensions",
    "name",
    "schedule",
  ]);
  for (const key of Object.keys(value)) {
    if (!known.has(key)) {
      found.push(problem(["patch", key], `${key} is not an editable field.`));
    }
  }
  return found;
}

export interface OmittedText {
  readonly ad: string;
  readonly field: "bodies" | "headlines";
  readonly text: string;
}

export interface PreparedSpec {
  /** Where the platform holds the budget. */
  readonly budgetLevel: Exclude<CoreLevel, "ad">;
  readonly omittedText: readonly OmittedText[];
  readonly spec: CampaignSpec;
}

function bidSupportProblems<TClient>(
  bid: Bid,
  path: Path,
  manifest: AdConnectorManifest<string, TClient>
): SpecProblem[] {
  const support = manifest.bids[bid.kind];
  if ("unsupported" in support) {
    return [
      problem(
        [...path, "kind"],
        `${manifest.displayName} does not support a ${bid.kind} bid: ${support.unsupported}`
      ),
    ];
  }
  if (bid.kind !== "automatic" && !support.includes(bid.per)) {
    return [
      problem(
        [...path, "per"],
        `${manifest.displayName} does not take a ${bid.kind} bid per ${bid.per}.`
      ),
    ];
  }
  return [];
}

function audienceSupportProblems<TClient>(
  audience: Audience,
  path: Path,
  manifest: AdConnectorManifest<string, TClient>
): SpecProblem[] {
  const found: SpecProblem[] = [];
  const all = [
    ...audience.locations.include.map((target, index) => ({
      index,
      key: "include",
      target,
    })),
    ...(audience.locations.exclude ?? []).map((target, index) => ({
      index,
      key: "exclude",
      target,
    })),
  ];
  const geoKinds = new Set<string>(manifest.audience.geo);
  for (const { index, key, target } of all) {
    if (!geoKinds.has(target.kind)) {
      found.push(
        problem(
          [...path, "locations", key, index],
          `${manifest.displayName} cannot target a location of kind ${target.kind}.`
        )
      );
    } else if (target.kind === "native" && target.connector !== manifest.id) {
      found.push(
        problem(
          [...path, "locations", key, index],
          `This location belongs to ${target.connector}, not ${manifest.id}.`
        )
      );
    }
  }
  if (audience.languages !== undefined && !manifest.audience.languages) {
    found.push(
      problem(
        [...path, "languages"],
        `${manifest.displayName} cannot target languages.`
      )
    );
  }
  return found;
}

function adSupportProblems<TClient>(
  ad: AdSpec,
  path: Path,
  manifest: AdConnectorManifest<string, TClient>,
  omitted: OmittedText[]
): SpecProblem[] {
  const found: SpecProblem[] = [];
  const creative: Creative = ad.creative;
  if (!manifest.creatives.kinds.includes(creative.kind)) {
    found.push(
      problem(
        [...path, "creative", "kind"],
        `${manifest.displayName} cannot build a ${creative.kind} creative here.`
      )
    );
  }
  if (creative.kind === "existing_post" && creative.connector !== manifest.id) {
    found.push(
      problem(
        [...path, "creative", "connector"],
        `This post belongs to ${creative.connector}, not ${manifest.id}.`
      )
    );
  }
  for (const field of ["headlines", "bodies"] as const) {
    const limit = manifest.creatives.text[field];
    const texts = ad.text[field];
    if (texts.length < limit.min) {
      found.push(
        problem(
          [...path, "text", field],
          `${manifest.displayName} needs at least ${limit.min} ${field}.`
        )
      );
    }
    for (const [index, text] of texts.entries()) {
      if (index >= limit.max) {
        omitted.push({ ad: ad.id, field, text });
      } else if (text.length > limit.maxLength) {
        found.push(
          problem(
            [...path, "text", field, index],
            `${manifest.displayName} allows ${limit.maxLength} characters here; this has ${text.length}.`
          )
        );
      }
    }
  }
  found.push(
    ...extensionProblems(ad.extensions, [...path, "extensions"], manifest, "ad")
  );
  return found;
}

function extensionProblems<TClient>(
  extensions: CampaignSpec["extensions"],
  path: Path,
  manifest: AdConnectorManifest<string, TClient>,
  level: CoreLevel
): SpecProblem[] {
  const entry = extensions?.[manifest.id];
  const validator = manifest.capabilities.extensions?.[level];
  if (validator) {
    return [...validator(entry, [...path, manifest.id])];
  }
  return entry === undefined
    ? []
    : [
        problem(
          [...path, manifest.id],
          `${manifest.displayName} takes no extension at the ${level} level.`
        ),
      ];
}

function currencyProblems<TClient>(
  manifest: AdConnectorManifest<string, TClient>,
  spec: CampaignSpec,
  accountCurrency: string | undefined
): SpecProblem[] {
  const found: SpecProblem[] = [];
  const { currencies } = manifest.money;
  if (currencies !== "any" && !currencies.includes(spec.currency)) {
    found.push(
      problem(
        ["currency"],
        `${manifest.displayName} supports ${currencies.join(", ")}, not ${spec.currency}.`
      )
    );
  }
  if (accountCurrency !== undefined && accountCurrency !== spec.currency) {
    found.push(
      problem(
        ["currency"],
        `The ad account bills in ${accountCurrency}, not ${spec.currency}.`
      )
    );
  }
  return found;
}

/**
 * Where the platform holds the spec's budget. The one-group rule: in a spec
 * with one group, a platform that holds that period only on groups holds the
 * campaign's budget on its one group. A budget never changes period.
 */
function budgetLevelFor<TClient>(
  manifest: AdConnectorManifest<string, TClient>,
  spec: CampaignSpec
):
  | { readonly level: Exclude<CoreLevel, "ad"> }
  | { readonly problem: SpecProblem } {
  const level: Exclude<CoreLevel, "ad"> = spec.budget ? "campaign" : "group";
  const budget: Budget | undefined = spec.budget ?? spec.groups[0]?.budget;
  if (!budget) {
    return { level };
  }
  const levels = manifest.budgets[budget.period];
  if (levels.includes(level)) {
    return { level };
  }
  if (
    level === "campaign" &&
    levels.includes("group") &&
    spec.groups.length === 1
  ) {
    return { level: "group" };
  }
  const path = [level === "campaign" ? "budget" : "groups"];
  if (levels.length === 0) {
    return {
      problem: problem(
        path,
        `${manifest.displayName} does not accept a ${budget.period} budget.`
      ),
    };
  }
  const names = levels.map((entry) => manifest.levels[entry]).join(" or ");
  return {
    problem: problem(
      path,
      `${manifest.displayName} holds a ${budget.period} budget only on its ${names}.`
    ),
  };
}

/**
 * Checks a valid spec against what one connector can express, and states
 * where the budget goes. The one-group rule: in a spec with one group, a
 * platform that holds that period only on groups holds the campaign's
 * budget on its one group. A budget never changes period.
 */
export function prepareSpecFor<TClient>(
  manifest: AdConnectorManifest<string, TClient>,
  spec: CampaignSpec,
  accountCurrency?: string
): PreparedSpec | { readonly problems: readonly SpecProblem[] } {
  const structural = campaignSpecProblems(spec);
  if (structural.length > 0) {
    return { problems: structural };
  }
  const found: SpecProblem[] = [];
  const omitted: OmittedText[] = [];
  const objective = manifest.objectives[spec.objective];
  if (typeof objective !== "string") {
    found.push(
      problem(
        ["objective"],
        `${manifest.displayName} does not support ${spec.objective}: ${objective.unsupported}`
      )
    );
  }
  found.push(...currencyProblems(manifest, spec, accountCurrency));
  const placed = budgetLevelFor(manifest, spec);
  if ("problem" in placed) {
    found.push(placed.problem);
  }
  const budgetLevel = "problem" in placed ? "campaign" : placed.level;
  found.push(
    ...bidSupportProblems(spec.bid, ["bid"], manifest),
    ...audienceSupportProblems(spec.audience, ["audience"], manifest),
    ...extensionProblems(spec.extensions, ["extensions"], manifest, "campaign")
  );
  for (const [index, group] of spec.groups.entries()) {
    const path = ["groups", index];
    if (group.bid) {
      found.push(...bidSupportProblems(group.bid, [...path, "bid"], manifest));
    }
    if (group.audience) {
      found.push(
        ...audienceSupportProblems(
          group.audience,
          [...path, "audience"],
          manifest
        )
      );
    }
    found.push(
      ...extensionProblems(
        group.extensions,
        [...path, "extensions"],
        manifest,
        "group"
      )
    );
    for (const [adIndex, ad] of group.ads.entries()) {
      found.push(
        ...adSupportProblems(ad, [...path, "ads", adIndex], manifest, omitted)
      );
    }
  }
  return found.length > 0
    ? { problems: found }
    : { budgetLevel, omittedText: omitted, spec };
}

/** The ads checked against a connector, for `addAds`. */
export function prepareAdsFor<TClient>(
  manifest: AdConnectorManifest<string, TClient>,
  ads: readonly unknown[]
):
  | {
      readonly ads: readonly AdSpec[];
      readonly omittedText: readonly OmittedText[];
    }
  | { readonly problems: readonly SpecProblem[] } {
  if (ads.length === 0) {
    return { problems: [problem(["ads"], "Add at least one ad.")] };
  }
  const structural = ads.flatMap((ad, index) =>
    adSpecProblems(ad, ["ads", index])
  );
  if (structural.length > 0) {
    return { problems: structural };
  }
  const omitted: OmittedText[] = [];
  const typed = ads as readonly AdSpec[];
  const found = [
    ...typed.flatMap((ad, index) =>
      adSupportProblems(ad, ["ads", index], manifest, omitted)
    ),
    ...duplicateIds(
      typed.map((ad) => ad.id),
      ["ads"],
      "Ad"
    ),
  ];
  return found.length > 0
    ? { problems: found }
    : { ads: typed, omittedText: omitted };
}

export function isSpecRefusal(value: unknown): value is { status: "refused" } {
  return isRecord(value) && value.status === "refused";
}
