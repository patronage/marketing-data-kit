import type {
  LinkedInAnalyticsElement,
  LinkedInDate,
  LinkedInPaging,
} from "./internal/types.js";

export interface LinkedInNormalizedReportRow {
  attribution: { clickThroughDays?: number; viewThroughDays?: number };
  clicks: number;
  currency: string;
  date: string;
  endDate?: LinkedInDate;
  impressions: number;
  leads: number;
  pivotValues: string[];
  raw: LinkedInAnalyticsElement;
  spend: number;
  startDate?: LinkedInDate;
}

export interface LinkedInNormalizedReport {
  currency: string;
  endDate?: string;
  pagination: LinkedInPaging & { nextStart?: number };
  rows: LinkedInNormalizedReportRow[];
  startDate?: string;
  totals: Pick<
    LinkedInNormalizedReportRow,
    "clicks" | "impressions" | "leads" | "spend"
  >;
}

export function normalizeLinkedInReport(input: {
  attribution?: { clickThroughDays?: number; viewThroughDays?: number };
  currency: string;
  paging?: LinkedInPaging & { nextStart?: number };
  rows: LinkedInAnalyticsElement[];
}): LinkedInNormalizedReport {
  const rows = input.rows.map((raw) => {
    const startDate = raw.dateRange?.start;
    const endDate = raw.dateRange?.end;
    return {
      attribution: input.attribution ?? {},
      clicks: raw.clicks ?? 0,
      currency: input.currency,
      date: formatLinkedInDate(startDate ?? endDate),
      ...(endDate ? { endDate } : {}),
      impressions: raw.impressions ?? 0,
      leads: raw.oneClickLeads ?? 0,
      pivotValues: raw.pivotValues ?? [],
      raw,
      spend: Number(raw.costInLocalCurrency ?? 0),
      ...(startDate ? { startDate } : {}),
    };
  });
  const totals = { clicks: 0, impressions: 0, leads: 0, spend: 0 };
  for (const row of rows) {
    totals.clicks += row.clicks;
    totals.impressions += row.impressions;
    totals.leads += row.leads;
    totals.spend += row.spend;
  }
  return {
    currency: input.currency,
    ...(rows[0]?.startDate
      ? { startDate: formatLinkedInDate(rows[0].startDate) }
      : {}),
    ...(rows.at(-1)?.endDate
      ? { endDate: formatLinkedInDate(rows.at(-1)?.endDate) }
      : {}),
    pagination: input.paging ?? {
      count: rows.length,
      start: 0,
      total: rows.length,
    },
    rows,
    totals,
  };
}

function formatLinkedInDate(date?: LinkedInDate): string {
  return date
    ? `${date.year}-${String(date.month).padStart(2, "0")}-${String(date.day).padStart(2, "0")}`
    : "";
}
