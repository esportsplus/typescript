import type { Finding, Report, Summary } from './types';


const MS_PER_SECOND = 1000;


// A `.each` row can put a line break in the name; one finding stays on one line
function escape(name: string): string {
    return name.replaceAll('\r', '\\r').replaceAll('\n', '\\n');
}

function line(finding: Finding): string {
    let reasons = finding.reasons.map((reason) => reason.detail ? `${reason.code} (${reason.detail})` : reason.code).join('; '),
        timing = finding.duration === null ? '' : ` ${Math.round(finding.duration)} ms`;

    return `${String(finding.score).padStart(3)}  ${finding.file}:${finding.line}  ${escape(finding.name)}${timing}  [${reasons}]`;
}

function seconds(ms: number): string {
    return `${(ms / MS_PER_SECOND).toFixed(1)} s`;
}

function summarize(summary: Summary): string[] {
    let lines = [
        `Tests: ${summary.tests} in ${summary.files} files` + (summary.dynamic
            ? ` (${summary.failed} failed, ${summary.skipped} skipped; ${summary.cached} files from cache)`
            : ' (static only)'),
        `Flagged: ${summary.flagged}`
    ];

    if (summary.dynamic) {
        lines.push(
            `Redundant candidates (no unique coverage): ${summary.redundant}`,
            `Set-cover drop: ${summary.dropped} tests, saving ${seconds(summary.saved)} of ${seconds(summary.runtime)} test runtime`,
            `Coverage units: ${summary.units} V8 blocks`
        );
    }

    lines.push(`Audit: ${seconds(summary.elapsed)}`);

    return lines;
}


// One line per flagged test (score, location, name, runtime, reasons), then the summary
const text = (report: Report, top: number): string => {
    let lines = report.findings.slice(0, top).map(line);

    if (report.findings.length > top) {
        lines.push(`… ${report.findings.length - top} more (--top to show them)`);
    }

    if (lines.length > 0) {
        lines.push('');
    }

    lines.push(...summarize(report.summary));

    return lines.join('\n') + '\n';
};


export { text };
