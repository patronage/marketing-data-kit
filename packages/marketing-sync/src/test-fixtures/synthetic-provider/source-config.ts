/**
 * The synthetic source config: the identity projection, the tenant template
 * and the run window.
 */
import { isRecord, stringValue } from "../../provider-contract.js";
import type {
  SourceIdentity,
  SourceWindow,
  TenantSourceTemplateInput,
} from "../../provider-contract.js";

/** Projects a synthetic source config onto its control-row identity. */
export function syntheticAdsSourceIdentityProjection(
  sourceConfig: unknown
): SourceIdentity {
  if (!isRecord(sourceConfig)) {
    return {};
  }
  return { account_id: stringValue(sourceConfig.account_id) ?? null };
}

/** The non-secret synthetic source config for one tenant. */
export function syntheticAdsTenantSourceTemplate(
  input: TenantSourceTemplateInput
): Record<string, unknown> {
  const accountId = stringValue(input.identity.account_id);
  if (!accountId) {
    throw new Error(
      "A synthetic source template states an account_id; the control row carries none"
    );
  }
  return { account_id: accountId, start_date: input.startDate.slice(0, 10) };
}

/** Applies one run window. The end date the source reads is inclusive. */
export function syntheticAdsApplyWindow(
  sourceConfig: Record<string, unknown>,
  _catalog: unknown,
  window: SourceWindow
): Record<string, unknown> {
  const endDate = window.endDate
    ? new Date(Date.parse(window.endDate) - 86_400_000)
        .toISOString()
        .slice(0, 10)
    : undefined;
  return {
    ...sourceConfig,
    ...(window.startDate ? { start_date: window.startDate.slice(0, 10) } : {}),
    ...(endDate ? { end_date: endDate } : {}),
  };
}
