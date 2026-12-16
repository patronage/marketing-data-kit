/**
 * Google Ads REST endpoint version used when a caller does not provide an
 * override. Google applies compatible minor releases (for example `v24.1`) to
 * the existing major endpoint, so this value always uses the major form.
 *
 * @see https://developers.google.com/google-ads/api/docs/concepts/versioning
 */
export const DEFAULT_GOOGLE_ADS_API_VERSION = "v24";

export interface GoogleAdsApiVersionPolicy {
  defaultVersion: string;
  overrideBehavior: "provider-visible";
  reviewCadence: "before-each-public-release";
}

export const GOOGLE_ADS_API_VERSION_POLICY: GoogleAdsApiVersionPolicy = {
  defaultVersion: DEFAULT_GOOGLE_ADS_API_VERSION,
  overrideBehavior: "provider-visible",
  reviewCadence: "before-each-public-release",
} as const;
