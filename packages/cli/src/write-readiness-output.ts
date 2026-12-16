/** The shape every connector's write-readiness check returns. */
interface WriteReadinessReport {
  checks: {
    check: string;
    detail: string;
    fix?: string;
    status: "fail" | "pass" | "unproven";
  }[];
  ready: boolean;
}

const STATUS_LABELS = {
  fail: "FAIL",
  pass: "PASS",
  unproven: "UNPROVEN",
} as const;

/** Renders a write-readiness report as text, or as JSON when asked. */
function renderWriteReadiness(
  platform: string,
  report: WriteReadinessReport,
  format = "table"
): string {
  if (format === "json") {
    return `${JSON.stringify(report, null, 2)}\n`;
  }
  const lines = [
    `${platform}: ${report.ready ? "ready to write" : "not ready to write"}`,
  ];
  for (const { check, detail, fix, status } of report.checks) {
    lines.push(`  ${STATUS_LABELS[status].padEnd(8)} ${check}: ${detail}`);
    if (fix && status !== "pass") {
      lines.push(`           Fix: ${fix}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

/**
 * Writes the report and sets a failing exit code when the account is not
 * ready, so a script or agent can gate on the command alone.
 */
export function writeWriteReadiness(
  platform: string,
  report: WriteReadinessReport,
  format?: string
): void {
  process.stdout.write(renderWriteReadiness(platform, report, format));
  if (!report.ready) {
    process.exitCode = 1;
  }
}
