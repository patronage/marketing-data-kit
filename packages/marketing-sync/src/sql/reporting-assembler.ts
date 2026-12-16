/**
 * Assembles the Reporting Contract from an explicit list of providers.
 *
 * Each provider states its connection profiles, the views it owns, and its
 * branch of each shared view it feeds. The assembler owns what no single
 * provider does: the action helper functions, the drop-before-create refresh,
 * and the shared views (`ads_campaign_daily`, `ads_group_daily`,
 * `ads_ad_daily`, `ads_ad_context`) whose one grain several platforms serve.
 *
 * Two orders are in play. The list order is the render order: each shared
 * view unions its branches in it, and the provider-owned views follow in it.
 * The keyed records (profile tokens, profile providers, and the view map) are
 * in code-point order of their keys instead, so they read the same whatever
 * order a list names its providers in.
 */
import { assertPostgresIdentifier } from "./identifiers.js";
import { SHARED_REPORTING_VIEWS } from "./reporting-provider.js";
import type {
  ProviderReportingView,
  ReportingRenderTarget,
  ReportingSqlProvider,
  ReportingUnionBranch,
  ReportingViewSources,
  SharedReportingBranchKey,
} from "./reporting-provider.js";

type UnionToIntersection<Union> = (
  Union extends unknown ? (value: Union) => void : never
) extends (value: infer Intersection) => void
  ? Intersection
  : never;

type Flatten<Shape> = { readonly [Key in keyof Shape]: Shape[Key] };

type ProfileDeclarations<Providers extends readonly ReportingSqlProvider[]> =
  Flatten<UnionToIntersection<Providers[number]["connectionProfiles"]>>;

type ProfileKey<Providers extends readonly ReportingSqlProvider[]> = Extract<
  keyof ProfileDeclarations<Providers>,
  string
>;

type SchemaTokens<Providers extends readonly ReportingSqlProvider[]> = {
  readonly [
    Profile in ProfileKey<Providers>
  ]: ProfileDeclarations<Providers>[Profile] extends {
    readonly schemaToken: infer Token;
  }
    ? Token
    : never;
};

type ProviderOfProfiles<Provider> = Provider extends ReportingSqlProvider
  ? {
      readonly [
        Profile in keyof Provider["connectionProfiles"]
      ]: Provider["provider"];
    }
  : never;

type ProfileProviders<Providers extends readonly ReportingSqlProvider[]> =
  Flatten<UnionToIntersection<ProviderOfProfiles<Providers[number]>>>;

type ContractSources<Sources extends ReportingViewSources> = Pick<
  Sources,
  "optional" | "required"
>;

type OwnedViewEntry<View> = View extends ProviderReportingView
  ? Readonly<
      Record<
        View["name"],
        Readonly<Record<View["profile"], ContractSources<View["sources"]>>>
      >
    >
  : never;

type SharedViewEntry<Provider, Key extends SharedReportingBranchKey> =
  Provider extends Readonly<
    Record<Key, infer Branch extends ReportingUnionBranch>
  >
    ? Readonly<
        Record<
          (typeof SHARED_REPORTING_VIEWS)[Key],
          Readonly<
            Record<Branch["profile"], ContractSources<Branch["sources"]>>
          >
        >
      >
    : never;

type SharedViewEntries<Provider> = {
  [Key in SharedReportingBranchKey]: SharedViewEntry<Provider, Key>;
}[SharedReportingBranchKey];

type ProviderViewEntries<Provider> = Provider extends ReportingSqlProvider
  ? OwnedViewEntry<Provider["views"][number]> | SharedViewEntries<Provider>
  : never;

type ViewEntries<Providers extends readonly ReportingSqlProvider[]> =
  UnionToIntersection<ProviderViewEntries<Providers[number]>>;

type ContractViews<Providers extends readonly ReportingSqlProvider[]> = {
  readonly [View in keyof ViewEntries<Providers>]: Flatten<
    ViewEntries<Providers>[View]
  >;
};

/**
 * Where one rendering of the Reporting Contract reads from and writes to.
 *
 * The keys of `connectionSchemas` are the enrolled profiles. A profile with no
 * entry is not synced here, so its view is not created and no statement names
 * its schema at all.
 */
export interface ReportingViewSchemas<Profile extends string> {
  connectionSchemas: Readonly<Partial<Record<Profile, string>>>;
  controlSchema: string;
  reportingSchema: string;
}

/** One column of a shared view's projection, with the type a null fills it with. */
type ProjectionColumn = readonly [name: string, type: string];

/** The identity, cost and lineage columns every daily shared view carries. */
const sourceLineageColumns = [
  ["currency_code", "text"],
  ["source_table", "text"],
  ["source_generation_id", "text"],
  ["extracted_at", "timestamptz"],
  ["raw_record_id", "text"],
] as const satisfies readonly ProjectionColumn[];

/**
 * The delivery metrics `ads_group_daily` and `ads_ad_daily` carry. Most are
 * Meta Insights fields; a platform without one leaves it null.
 */
const deliveryMetricColumns = [
  ["impressions", "numeric"],
  ["reach", "numeric"],
  ["frequency", "numeric"],
  ["clicks", "numeric"],
  ["ctr", "numeric"],
  ["cpc", "numeric"],
  ["cpm", "numeric"],
  ["spend", "numeric"],
  ["unique_clicks", "numeric"],
  ["unique_ctr", "numeric"],
  ["inline_link_clicks", "numeric"],
  ["inline_link_click_ctr", "numeric"],
  ["cost_per_inline_link_click", "numeric"],
  ["actions", "jsonb"],
  ["action_values", "jsonb"],
  ["cost_per_action_type", "jsonb"],
  ["unique_actions", "jsonb"],
  ["cost_per_unique_action_type", "jsonb"],
  ["outbound_clicks", "jsonb"],
  ["outbound_clicks_ctr", "jsonb"],
  ["cost_per_outbound_click", "jsonb"],
  ["website_purchase_roas", "jsonb"],
  ["conversions", "numeric"],
  ["conversions_value", "numeric"],
  ["video_2_sec_views", "numeric"],
  ["hook_rate", "numeric"],
  ["thruplays", "numeric"],
  ["video_plays", "numeric"],
  ["video_avg_time_watched", "numeric"],
  ["video_p25_watched", "numeric"],
  ["video_p50_watched", "numeric"],
  ["video_p75_watched", "numeric"],
  ["video_p95_watched", "numeric"],
  ["video_p100_watched", "numeric"],
  ["cost_per_thruplay", "numeric"],
  ["inline_post_engagement", "numeric"],
] as const satisfies readonly ProjectionColumn[];

/** A shared view: its name, grain, drop position, and the columns its union projects. */
interface SharedViewDefinition {
  readonly columns: readonly ProjectionColumn[];
  /** See `ProviderReportingView.dropPosition`. */
  readonly dropPosition: number;
  /** See `ProviderReportingView.key`. */
  readonly key: readonly string[];
  readonly name: string;
}

/**
 * The shared views. Provider-owned views state their own drop positions;
 * these are the core's.
 */
const SHARED_VIEW_DEFINITIONS = {
  adContext: {
    columns: [
      ["platform", "text"],
      ["account_id", "text"],
      ["campaign_id", "text"],
      ["group_id", "text"],
      ["ad_id", "text"],
      ["ad_name", "text"],
      ["ad_status", "text"],
      ["ad_type", "text"],
      ["headline", "text"],
      ["body", "text"],
      ["destination_url", "text"],
      ["thumbnail_url", "text"],
      ["headlines", "jsonb"],
      ["descriptions", "jsonb"],
      ["source_table", "text"],
      ["source_generation_id", "text"],
      ["extracted_at", "timestamptz"],
      ["raw_record_id", "text"],
    ],
    dropPosition: 7,
    key: ["platform", "account_id", "group_id", "ad_id"],
    name: SHARED_REPORTING_VIEWS.adContext,
  },
  adDaily: {
    columns: [
      ["platform", "text"],
      ["account_id", "text"],
      ["account_name", "text"],
      ["date_day", "date"],
      ["campaign_id", "text"],
      ["campaign_name", "text"],
      ["group_id", "text"],
      ["group_name", "text"],
      ["ad_id", "text"],
      ["ad_name", "text"],
      ["ad_status", "text"],
      ...deliveryMetricColumns,
      ["quality_ranking", "text"],
      ["engagement_rate_ranking", "text"],
      ["conversion_rate_ranking", "text"],
      ...sourceLineageColumns,
    ],
    dropPosition: 0,
    key: ["platform", "account_id", "group_id", "ad_id", "date_day"],
    name: SHARED_REPORTING_VIEWS.adDaily,
  },
  adGroupDaily: {
    columns: [
      ["platform", "text"],
      ["account_id", "text"],
      ["account_name", "text"],
      ["date_day", "date"],
      ["campaign_id", "text"],
      ["campaign_name", "text"],
      ["group_id", "text"],
      ["group_name", "text"],
      ["group_status", "text"],
      ["optimization_goal", "text"],
      ...deliveryMetricColumns,
      ...sourceLineageColumns,
    ],
    dropPosition: 2,
    key: ["platform", "account_id", "group_id", "date_day"],
    name: SHARED_REPORTING_VIEWS.adGroupDaily,
  },
  campaignDaily: {
    columns: [
      ["platform", "text"],
      ["account_id", "text"],
      ["account_name", "text"],
      ["date_day", "date"],
      ["campaign_id", "text"],
      ["campaign_name", "text"],
      ["campaign_status", "text"],
      ["impressions", "numeric"],
      ["clicks", "numeric"],
      ["spend", "numeric"],
      ["conversions", "numeric"],
      ["conversions_value", "numeric"],
      ...sourceLineageColumns,
    ],
    dropPosition: 3,
    key: ["platform", "account_id", "campaign_id", "date_day"],
    name: SHARED_REPORTING_VIEWS.campaignDaily,
  },
} as const satisfies Record<SharedReportingBranchKey, SharedViewDefinition>;

/**
 * The order a refresh renders the shared views in: the campaign union first,
 * as it always rendered, then the finer grains.
 */
const SHARED_VIEW_RENDER_ORDER = [
  "campaignDaily",
  "adGroupDaily",
  "adDaily",
  "adContext",
] as const satisfies readonly SharedReportingBranchKey[];

/**
 * One branch's arm of a shared view's union: every projected column, with a
 * typed null for each one the branch states it has no value for.
 */
const unionArm = (
  definition: SharedViewDefinition,
  branch: ReportingUnionBranch
) => {
  const absent = new Set(branch.absentColumns);
  const columns = definition.columns.map(([name, type]) =>
    absent.has(name) ? `NULL::${type} AS ${name}` : name
  );
  return `    SELECT
${columns.map((column) => `      ${column}`).join(",\n")}
    FROM ${branch.dedupedCte}`;
};

/** Refuses a branch that names a column its view does not project. */
const assertAbsentColumns = (
  definition: SharedViewDefinition,
  branch: ReportingUnionBranch
) => {
  const projected = new Set(definition.columns.map(([name]) => name));
  for (const column of branch.absentColumns ?? []) {
    if (!projected.has(column)) {
      throw new Error(
        `${branch.profile}'s branch of ${definition.name} leaves out ${column}, which the view does not project`
      );
    }
  }
};

export const actionHelperFunctionsSql = (
  reportingSchema: string
) => `CREATE OR REPLACE FUNCTION ${reportingSchema}.airbyte_action_sum(
  actions jsonb,
  action_types text[]
) RETURNS numeric
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT COALESCE(SUM((entry ->> 'value')::numeric), 0)
  FROM jsonb_array_elements(
    CASE
      WHEN jsonb_typeof(actions) = 'array' THEN actions
      ELSE '[]'::jsonb
    END
  ) AS entry
  WHERE entry ->> 'action_type' = ANY(action_types)
$$;

CREATE OR REPLACE FUNCTION ${reportingSchema}.airbyte_action_total(
  actions jsonb
) RETURNS numeric
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT NULLIF(SUM((entry ->> 'value')::numeric), 0)
  FROM jsonb_array_elements(
    CASE
      WHEN jsonb_typeof(actions) = 'array' THEN actions
      ELSE '[]'::jsonb
    END
  ) AS entry
$$;`;

/** Code-point order, so a keyed record does not depend on the host locale. */
const compareKeys = (left: string, right: string) => {
  if (left < right) {
    return -1;
  }
  return left > right ? 1 : 0;
};

const assertUnique = (values: readonly (number | string)[], what: string) => {
  const seen = new Set<number | string>();
  for (const value of values) {
    if (seen.has(value)) {
      throw new Error(
        `Reporting Contract providers declare ${what} twice: ${value}`
      );
    }
    seen.add(value);
  }
};

/** One contract view with every profile that can fill it. */
interface ContractView {
  dropPosition: number;
  key: readonly string[];
  name: string;
  sources: readonly (readonly [string, ReportingViewSources])[];
  usesActionHelpers: boolean;
}

/**
 * The Reporting Contract for one list of providers.
 *
 * The result carries the keyed facts the contract states and a renderer for
 * one destination. Nothing about it is fixed to this package's providers: a
 * deployment that names a different set gets the contract for that set.
 */
export const assembleReportingContract = <
  const Providers extends readonly ReportingSqlProvider[],
>(
  providers: Providers
) => {
  const profiles = providers
    .flatMap(({ connectionProfiles, provider }) =>
      Object.entries(connectionProfiles).map(([profile, declaration]) => ({
        ...declaration,
        profile,
        provider,
      }))
    )
    .toSorted((left, right) => compareKeys(left.profile, right.profile));
  assertUnique(
    profiles.map(({ profile }) => profile),
    "a connection profile"
  );

  /** Each shared view with the branches that feed it, in list order. */
  const sharedViews = SHARED_VIEW_RENDER_ORDER.flatMap((key) => {
    const definition: SharedViewDefinition = SHARED_VIEW_DEFINITIONS[key];
    const branches = providers.flatMap((provider) => {
      const branch = provider[key];
      return branch === undefined ? [] : [branch];
    });
    for (const branch of branches) {
      assertAbsentColumns(definition, branch);
    }
    return branches.length === 0 ? [] : [{ branches, definition }];
  });
  const contractViews: ContractView[] = providers.flatMap(({ views }) =>
    views.map((view) => ({
      dropPosition: view.dropPosition,
      key: view.key,
      name: view.name,
      sources: [[view.profile, view.sources] as const],
      usesActionHelpers: view.usesActionHelpers,
    }))
  );
  for (const { branches, definition } of sharedViews) {
    // A shared view's body may call the action helpers whichever branches it
    // binds, so a tenant that syncs only Google Ads still gets them.
    contractViews.push({
      dropPosition: definition.dropPosition,
      key: definition.key,
      name: definition.name,
      sources: branches.map(
        (branch) => [branch.profile, branch.sources] as const
      ),
      usesActionHelpers: true,
    });
  }
  assertUnique(
    contractViews.map(({ name }) => name),
    "a contract view"
  );
  assertUnique(
    contractViews.map(({ dropPosition }) => dropPosition),
    "a view drop position"
  );

  const views = Object.fromEntries(
    contractViews
      .toSorted((left, right) => compareKeys(left.name, right.name))
      .map(({ name, sources }) => [
        name,
        Object.fromEntries(
          sources
            .toSorted(([left], [right]) => compareKeys(left, right))
            .map(([profile, { optional, required }]) => [
              profile,
              { required, optional },
            ])
        ),
      ])
  ) as ContractViews<Providers>;
  const viewNames = Object.keys(views) as (keyof ContractViews<Providers> &
    string)[];
  const dropOrder = contractViews
    .toSorted((left, right) => left.dropPosition - right.dropPosition)
    .map(({ name }) => name);
  const actionHelperViews = new Set<string>();
  for (const { name, usesActionHelpers } of contractViews) {
    if (usesActionHelpers) {
      actionHelperViews.add(name);
    }
  }

  /**
   * The views a set of enrolled connection profiles materializes: every view
   * at least one of them can fill.
   */
  const viewsForProfiles = (enrolledProfiles: readonly string[]) => {
    const enrolled = new Set(enrolledProfiles);
    return viewNames.filter((view) =>
      Object.keys(views[view] as object).some((profile) =>
        enrolled.has(profile)
      )
    );
  };

  /**
   * One shared view across every platform that feeds it.
   *
   * Each platform contributes a CTE chain and an arm of the union, and an
   * enrolled platform whose Direct Load table does not exist yet contributes
   * the typed empty row source instead. A platform this deployment does not
   * sync contributes neither, so the rendered view names only schemas the
   * caller enrolled. Every platform's row source is still declared, so the
   * block reads the same for every tenant of one provider set.
   */
  const sharedViewSql = (
    { branches, definition }: (typeof sharedViews)[number],
    target: Omit<ReportingRenderTarget, "schema">,
    schemaFor: ReadonlyMap<string, string>
  ) => {
    const { reportingSchema } = target;
    const enrolled = branches.flatMap((branch) => {
      const schema = schemaFor.get(branch.profile);
      return schema === undefined ? [] : [{ branch, schema }];
    });
    const declarations = branches
      .map(
        ({ rowsVariable }) =>
          `  ${rowsVariable} text := 'SELECT NULL::jsonb AS row WHERE false';`
      )
      .join("\n");
    const guards = enrolled.map(({ branch, schema }) =>
      branch.renderGuard(schema)
    );
    const ctes = enrolled.map(({ branch, schema }) =>
      branch.renderCtes({ ...target, schema })
    );
    const arms = enrolled.map(({ branch }) => unionArm(definition, branch));
    const formatArguments = enrolled.map(({ branch }) => branch.rowsVariable);
    return `DO $$
DECLARE
${declarations}
BEGIN
${guards.map((guard) => `${guard}\n\n`).join("")}  EXECUTE format($view$
    CREATE OR REPLACE VIEW ${reportingSchema}.${definition.name} AS
    WITH ${ctes.join(",\n    ")}
${arms.join("\n    UNION ALL\n")}
  $view$, ${formatArguments.join(", ")});
END $$;`;
  };

  /**
   * The one definition of the Reporting Contract, rendered for one destination.
   *
   * Every identifier that reaches the statement text is checked against
   * `POSTGRES_IDENTIFIER_PATTERN` first, so the interpolation carries a
   * lower-case, unquoted, length-bounded Postgres identifier and nothing else.
   *
   * The script is safe to run before any Direct Load table exists. Each view
   * checks its source with `to_regclass` and falls back to a typed empty
   * placeholder, so first-run provisioning creates the whole contract without
   * waiting on a connector, and a later refresh replaces each placeholder with
   * the bound view.
   */
  const render = (schemas: ReportingViewSchemas<ProfileKey<Providers>>) => {
    const controlSchema = assertPostgresIdentifier(
      schemas.controlSchema,
      "controlSchema"
    );
    const reportingSchema = assertPostgresIdentifier(
      schemas.reportingSchema,
      "reportingSchema"
    );
    const connectionSchemas: Readonly<Record<string, string | undefined>> =
      schemas.connectionSchemas;
    const schemaFor = new Map<string, string>();
    for (const { profile } of profiles) {
      const name = connectionSchemas[profile];
      if (name !== undefined) {
        schemaFor.set(
          profile,
          assertPostgresIdentifier(name, `${profile} connection schema`)
        );
      }
    }
    const target = { controlSchema, reportingSchema };
    const enrolledViews = viewsForProfiles(Object.keys(connectionSchemas));
    const enrolled = new Set<string>(enrolledViews);
    const blocks: string[] = [];
    if (enrolledViews.some((view) => actionHelperViews.has(view))) {
      blocks.push(actionHelperFunctionsSql(reportingSchema));
    }
    blocks.push(
      dropOrder
        .map((view) => `DROP VIEW IF EXISTS ${reportingSchema}.${view};`)
        .join("\n")
    );
    for (const sharedView of sharedViews) {
      if (enrolled.has(sharedView.definition.name)) {
        blocks.push(sharedViewSql(sharedView, target, schemaFor));
      }
    }
    for (const { views: ownedViews } of providers) {
      for (const view of ownedViews) {
        const schema = schemaFor.get(view.profile);
        if (schema !== undefined) {
          blocks.push(view.render({ ...target, schema }));
        }
      }
    }
    return `\n${blocks.join("\n\n")}\n`;
  };

  return {
    connectionProfileProviders: Object.fromEntries(
      profiles.map(({ profile, provider }) => [profile, provider])
    ) as ProfileProviders<Providers>,
    connectionSchemaTokens: Object.fromEntries(
      profiles.map(({ profile, schemaToken }) => [profile, schemaToken])
    ) as SchemaTokens<Providers>,
    render,
    /** The fixed Direct Load schema a single deployment reads each profile from. */
    singleDeploymentSchemas: Object.fromEntries(
      profiles.map(({ profile, singleDeploymentSchema }) => [
        profile,
        singleDeploymentSchema,
      ])
    ) as Record<ProfileKey<Providers>, string>,
    /** Each contract view's grain: the columns no two of its rows share. */
    viewKeys: Object.fromEntries(
      contractViews
        .toSorted((left, right) => compareKeys(left.name, right.name))
        .map(({ key, name }) => [name, key])
    ) as Record<keyof ContractViews<Providers> & string, readonly string[]>,
    views,
    viewsForProfiles,
  };
};
