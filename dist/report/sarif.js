const LEVEL = {
    blocker: 'error', critical: 'error', major: 'warning', minor: 'note', info: 'note',
};
const RANK = { error: 3, warning: 2, note: 1 };
/**
 * SARIF 2.1.0, um "run" por ferramenta. Compatível com:
 *  - SonarQube (sonar.sarifReportPaths) — usa o level do resultado e o defaultConfiguration da regra
 *  - GitLab/GitHub e extensões de IDE (SARIF Viewer do VS Code)
 */
export function toSarif(results) {
    return {
        $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
        version: '2.1.0',
        runs: results.filter((r) => r.findings.length).map((r) => {
            const rules = new Map();
            for (const f of r.findings) {
                const level = LEVEL[f.severity];
                const prev = rules.get(f.ruleId);
                if (!prev || RANK[level] > RANK[prev.level])
                    rules.set(f.ruleId, { id: f.ruleId, helpUri: f.helpUri ?? prev?.helpUri, level });
            }
            return {
                tool: {
                    driver: {
                        name: `farol/${r.tool}`,
                        rules: [...rules.values()].map((x) => ({
                            id: x.id, ...(x.helpUri ? { helpUri: x.helpUri } : {}),
                            defaultConfiguration: { level: x.level },
                        })),
                    },
                },
                results: r.findings.map((f) => ({
                    ruleId: f.ruleId,
                    level: LEVEL[f.severity],
                    message: { text: f.message },
                    locations: [{
                            physicalLocation: {
                                artifactLocation: { uri: f.file },
                                region: { startLine: f.line, ...(f.column ? { startColumn: f.column } : {}), ...(f.endLine ? { endLine: f.endLine } : {}) },
                            },
                        }],
                    partialFingerprints: { farol: f.fingerprint },
                    properties: { severity: f.severity, category: f.category },
                })),
            };
        }),
    };
}
