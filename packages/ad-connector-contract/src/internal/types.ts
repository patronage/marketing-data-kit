import type { GuardedMutationReceipt } from "@patronage/connector-lifecycle";

/** Equals the Provider Manifest id of the same platform. */
export type AdConnectorId = string;

export type CoreObjective =
  | "awareness"
  | "conversions"
  | "engagement"
  | "leads"
  | "traffic";

export type CoreLevel = "ad" | "campaign" | "group";

/** An ISO 4217 code and a decimal string checked against its exponent. */
export interface Money {
  readonly amount: string;
  readonly currency: string;
}

/** The period is required. No field anywhere holds a bare budget number. */
export type Budget =
  | { readonly amount: Money; readonly period: "daily" }
  | { readonly amount: Money; readonly period: "total" };

export type BidEvent = "click" | "result" | "thousand_impressions";

/**
 * `capped`: the platform bids automatically under a ceiling.
 * `manual`: the advertiser sets the bid, which is also the most one event costs.
 * Both report a capped bid in the Spend Effect.
 */
export type Bid =
  | { readonly kind: "automatic" }
  | { readonly kind: "capped"; readonly max: Money; readonly per: BidEvent }
  | { readonly kind: "manual"; readonly max: Money; readonly per: BidEvent };

export interface RelativeEnd {
  readonly afterDays: number;
}

/**
 * Dates are `YYYY-MM-DD` in the ad account's time zone. A relative value is
 * fingerprinted as written; the receipt records the date it resolved to.
 */
export interface Schedule {
  /** A total budget requires it. */
  readonly end?: RelativeEnd | string;
  readonly start: string;
}

export type GeoTarget =
  /** ISO 3166-1 alpha-2. */
  | { readonly code: string; readonly kind: "country" }
  /** ISO 3166-2. */
  | { readonly code: string; readonly kind: "region" }
  /** A platform's own location id, read only by that connector. */
  | {
      readonly connector: AdConnectorId;
      readonly id: string;
      readonly kind: "native";
    };

export interface Audience {
  /** ISO 639-1. */
  readonly languages?: readonly string[];
  readonly locations: {
    readonly exclude?: readonly GeoTarget[];
    readonly include: readonly GeoTarget[];
  };
}

/**
 * `ref` is an https URL a platform can fetch, or a reference the caller's
 * asset reader resolves. `sha256` pins the bytes the plan was approved with.
 */
export type Creative =
  | { readonly kind: "image"; readonly ref: string; readonly sha256: string }
  | { readonly kind: "video"; readonly ref: string; readonly sha256: string }
  | {
      readonly connector: AdConnectorId;
      readonly kind: "existing_post";
      readonly postId: string;
    }
  | { readonly kind: "text" };

export type CallToAction =
  | "apply_now"
  | "contact_us"
  | "donate_now"
  | "download"
  | "get_quote"
  | "learn_more"
  | "register"
  | "sign_up"
  | "subscribe";

export type TrackingKey = "campaign" | "content" | "medium" | "source";

/** Absent means `"default"`: silence means tagged. */
export type TrackingInstruction =
  | "default"
  | "off"
  | { readonly override: Partial<Readonly<Record<TrackingKey, string>>> };

export type TrackingValue =
  | { readonly derived: "ad_name" | "campaign_name" | "group_name" }
  | { readonly literal: string };

/**
 * A Project's defaults, passed by the caller. The connector never reads
 * config. A source or medium left out is the platform's own default.
 */
export type TrackingPolicy = Partial<
  Readonly<Record<TrackingKey, TrackingValue>>
>;

export interface Destination {
  readonly tracking?: TrackingInstruction;
  readonly url: string;
}

/** Keyed by connector id. Only that connector reads its entry. */
export type Extensions = Readonly<Record<AdConnectorId, unknown>>;

export interface SpecProblem {
  readonly message: string;
  readonly path: readonly (number | string)[];
}

/** Checks one connector's extension entry. An empty list means it is valid. */
export type ExtensionValidator = (
  value: unknown,
  path: readonly (number | string)[]
) => readonly SpecProblem[];

export interface AdText {
  readonly bodies: readonly string[];
  readonly headlines: readonly string[];
}

export interface AdSpec {
  readonly callToAction?: CallToAction;
  readonly creative: Creative;
  readonly destination: Destination;
  readonly extensions?: Extensions;
  readonly id: string;
  readonly name: string;
  readonly text: AdText;
}

export interface GroupSpec {
  readonly ads: readonly AdSpec[];
  readonly audience?: Audience;
  readonly bid?: Bid;
  /** Set on every group or on none, and never together with the campaign's. */
  readonly budget?: Budget;
  readonly extensions?: Extensions;
  readonly id: string;
  readonly name: string;
}

export interface CampaignSpec {
  readonly audience: Audience;
  readonly bid: Bid;
  readonly budget?: Budget;
  /** Every `Money` in the spec uses it, and it equals the account's. */
  readonly currency: string;
  readonly extensions?: Extensions;
  readonly groups: readonly GroupSpec[];
  readonly name: string;
  readonly objective: CoreObjective;
  readonly schedule: Schedule;
  readonly tracking?: TrackingInstruction;
}

/** Every part the platform cannot express, at once. Data, not an exception. */
export interface SpecRefusal {
  readonly connector: AdConnectorId;
  readonly problems: readonly SpecProblem[];
  readonly status: "refused";
}

export interface AdObjectRef {
  readonly id: string;
  readonly level: CoreLevel;
}

export type BidEffect =
  | { readonly kind: "automatic" }
  | { readonly kind: "capped"; readonly max: Money; readonly per: BidEvent }
  | { readonly kind: "none" };

export interface GoverningBudget {
  readonly daily?: Money;
  readonly total?: Money;
  readonly uncappedTotal?: true;
}

export interface GoverningSpend {
  readonly bid: BidEffect;
  readonly budget: GoverningBudget | null;
}

export type SpendEffect =
  | {
      readonly after: GoverningSpend;
      readonly before: GoverningSpend;
      readonly status: "computed";
      /** Empty for draft, pause and remove. */
      readonly turnsOn: readonly AdObjectRef[];
    }
  | { readonly reason: string; readonly status: "unprovable" };

export type StandardAdActionKind =
  | "addAds"
  | "draft"
  | "edit"
  | "pause"
  | "remove"
  | "turnOn";

export type AdObjectState = "draft" | "on" | "paused" | "removed";

export interface AdPlanReviewObject {
  /** Set for an object that exists; absent for one the plan creates. */
  readonly id?: string;
  readonly level: CoreLevel;
  readonly name: string;
  /** The state the object is in once the plan has run. */
  readonly state: AdObjectState;
}

export interface AdPlanReview {
  /** Every ad's final link, tagged as the platform will serve it. */
  readonly links: readonly { readonly ad: string; readonly url: string }[];
  /** Plain notes a person should read before approving. */
  readonly notes: readonly string[];
  readonly objects: readonly AdPlanReviewObject[];
  /** Headlines and bodies the platform takes fewer of than the spec carried. */
  readonly omittedText: readonly {
    readonly ad: string;
    readonly field: "bodies" | "headlines";
    readonly text: string;
  }[];
  readonly summary: string;
}

export interface AdActionPlan<TNative = unknown> {
  readonly account: string;
  readonly action: StandardAdActionKind | `extra.${string}`;
  readonly authorization: "connection" | "person";
  readonly connector: AdConnectorId;
  readonly effect: SpendEffect;
  /** Over `native`, `effect` and `authorization` (ADR 0029). */
  readonly fingerprint: string;
  /** Exactly what `execute` sends. */
  readonly native: TNative;
  readonly review: AdPlanReview;
  readonly target?: AdObjectRef;
}

export interface PlanContext<TClient> {
  readonly account: string;
  /** Read-only use only while planning. */
  readonly client: TClient;
  readonly tracking?: TrackingPolicy;
}

export type AdActionStatus =
  | "ambiguous"
  | "failed"
  | "manual-review"
  | "pending"
  | "succeeded";

export interface AdActionStep {
  attempted: boolean;
  failureDetail?: string;
  key: string;
  providerRequestId?: string;
  providerResourceId?: string;
  stableIdentity?: string;
  status: AdActionStatus;
}

export interface AdActionReceipt extends GuardedMutationReceipt<
  AdActionStep,
  AdActionStatus
> {
  /** The connector's own receipt, handed back on resume. */
  native?: unknown;
  /** Relative schedule values as they resolved when the plan ran. */
  resolvedSchedule?: { end?: string; start?: string };
}

export interface AdActionValidation {
  readonly detail?: string;
  readonly providerRequestId?: string;
  readonly status: "invalid" | "stale" | "valid";
}

export interface ExecuteInput<TClient> {
  readonly client: TClient;
  /** The clock relative schedules resolve against. Defaults to now. */
  readonly now?: Date;
  readonly operationId: string;
  readonly resumeReceipt?: AdActionReceipt;
}

export interface AdAction<TClient, TInput, TNative = unknown> {
  readonly execute: (
    plan: AdActionPlan<TNative>,
    input: ExecuteInput<TClient>
  ) => Promise<AdActionReceipt>;
  readonly plan: (
    input: TInput,
    context: PlanContext<TClient>
  ) => Promise<AdActionPlan<TNative> | SpecRefusal>;
  readonly validate: (
    plan: AdActionPlan<TNative>,
    client: TClient
  ) => Promise<AdActionValidation>;
}

export interface EditPatch {
  readonly audience?: Audience;
  readonly bid?: Bid;
  readonly budget?: Budget;
  readonly destination?: Destination;
  readonly extensions?: Extensions;
  readonly name?: string;
  readonly schedule?: Schedule;
}

export interface AddAdsInput {
  readonly ads: readonly AdSpec[];
  /** The campaign's name, for link tracking. Read from the platform when absent. */
  readonly campaignName?: string;
  readonly group: AdObjectRef;
  readonly tracking?: TrackingInstruction;
}

export interface TargetInput {
  readonly target: AdObjectRef;
}

export interface TurnOnInput extends TargetInput {
  readonly scope: "object" | "tree";
}

export interface EditInput extends TargetInput {
  readonly patch: EditPatch;
}

export interface StandardAdActions<TClient> {
  readonly addAds: AdAction<TClient, AddAdsInput>;
  readonly draft: AdAction<TClient, CampaignSpec>;
  readonly edit: AdAction<TClient, EditInput>;
  readonly pause: AdAction<TClient, TargetInput>;
  readonly remove: AdAction<TClient, TargetInput>;
  readonly turnOn: AdAction<TClient, TurnOnInput>;
}

export type EditEffectClass =
  | "bid"
  | "delivery"
  | "money"
  | "none"
  | "review"
  | "schedule";

export interface EditableField {
  readonly effect: EditEffectClass;
  /** An `EditPatch` key, or `extensions.<id>.<key>`. */
  readonly field: string;
}

/** How the platform adds tracking to a link, and its own source and medium. */
export type LinkTrackingMechanism = {
  readonly defaults: { readonly medium: string; readonly source: string };
} & (
  | { readonly field: string; readonly mechanism: "native" }
  | { readonly mechanism: "append" }
);

export type NativeMoneyUnit = "decimal_string" | "major" | "micros" | "minor";

export interface TextLimit {
  /** How many the platform takes; more are left out and named in the review. */
  readonly max: number;
  readonly maxLength: number;
  /** Fewer is refused. */
  readonly min: number;
}

export interface TextLimits {
  readonly bodies: TextLimit;
  readonly headlines: TextLimit;
}

export interface AccountSpend {
  readonly account: string;
  /** Every object that can deliver now, with what governs its spend. */
  readonly delivering: readonly {
    readonly object: AdObjectRef;
    readonly spend: GoverningSpend;
  }[];
}

export type FailureKind =
  | "authentication"
  | "permission"
  | "provider"
  | "rate_limit"
  | "validation";

export interface ClassifiedFailure {
  readonly detail?: string;
  readonly kind: FailureKind;
  readonly outcome: "ambiguous" | "failed";
  readonly providerRequestId?: string;
}

export interface Unsupported {
  readonly unsupported: string;
}

export interface AdConnectorCapabilities<TClient> {
  readonly extensions?: {
    readonly ad?: ExtensionValidator;
    readonly campaign?: ExtensionValidator;
    readonly group?: ExtensionValidator;
  };
  readonly extraActions?: Readonly<Record<string, AdAction<TClient, never>>>;
  readonly personAuthorization?: true;
  readonly rateLimit?: { readonly description: string };
}

export interface AdConnectorManifest<
  Id extends AdConnectorId = AdConnectorId,
  TClient = never,
> {
  readonly actions: StandardAdActions<TClient>;
  readonly audience: {
    readonly geo: readonly GeoTarget["kind"][];
    readonly languages: boolean;
  };
  readonly bids: Readonly<
    Record<Bid["kind"], readonly BidEvent[] | Unsupported>
  >;
  readonly budgets: Readonly<
    Record<Budget["period"], readonly Exclude<CoreLevel, "ad">[]>
  >;
  readonly capabilities: AdConnectorCapabilities<TClient>;
  readonly classifyFailure: (error: unknown) => ClassifiedFailure;
  readonly creatives: {
    readonly kinds: readonly Creative["kind"][];
    readonly text: TextLimits;
  };
  readonly displayName: string;
  readonly editable: Readonly<Record<CoreLevel, readonly EditableField[]>>;
  readonly effects: {
    readonly readAccount: (
      client: TClient,
      account: string
    ) => Promise<AccountSpend>;
    readonly readTree: (
      client: TClient,
      account: string,
      target: AdObjectRef
    ) => Promise<GoverningSpend | { readonly reason: string }>;
  };
  /** Relative to the package root. */
  readonly fixtures: { readonly directory: string };
  readonly id: Id;
  readonly levels: Readonly<Record<CoreLevel, string>>;
  readonly linkTracking: LinkTrackingMechanism;
  readonly money: {
    readonly currencies: "any" | readonly string[];
    /** Per native money field, such as `campaign_budget.amount_micros`. */
    readonly units: Readonly<Record<string, NativeMoneyUnit>>;
  };
  readonly objectives: Readonly<Record<CoreObjective, string | Unsupported>>;
  readonly reconcile: (
    client: TClient,
    receipt: AdActionReceipt
  ) => Promise<AdActionReceipt>;
  readonly statuses: {
    readonly draft: string;
    readonly on: string;
    readonly paused: string;
    readonly removed: {
      readonly mode: "archive" | "delete";
      readonly status: string;
    };
  };
}
