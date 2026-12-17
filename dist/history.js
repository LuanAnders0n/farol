import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
export const HISTORY_FILE = 'history.jsonl';
export function appendHistory(outDir, entry) {
    appendFileSync(path.join(outDir, HISTORY_FILE), JSON.stringify(entry) + '\n');
}
export function readHistory(outDir, limit = 60) {
    const file = path.join(outDir, HISTORY_FILE);
    if (!existsSync(file))
        return [];
    return readFileSync(file, 'utf8').split('\n').filter(Boolean).slice(-limit).flatMap((l) => {
        try {
            return [JSON.parse(l)];
        }
        catch {
            return [];
        }
    });
}
export function severityCounts(findings) {
    const c = { blocker: 0, critical: 0, major: 0, minor: 0, info: 0 };
    for (const f of findings)
        c[f.severity]++;
    return c;
}
