import type { Finding } from '../types.js';
import { categoryLabel } from '../util.js';

/** Formato do relatório "Code Quality" do GitLab (artifacts:reports:codequality). */
export function toGitlabCodeQuality(findings: Finding[]) {
  return findings.map((f) => ({
    description: `[${categoryLabel[f.category]}] ${f.message}`,
    check_name: f.ruleId,
    fingerprint: f.fingerprint,
    severity: f.severity,
    location: { path: f.file, lines: { begin: f.line } },
  }));
}
