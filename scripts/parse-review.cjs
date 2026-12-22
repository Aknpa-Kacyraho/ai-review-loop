const fs = require("fs");

const DECISION_RE = /^\s*(?:[-*]\s*)?\*{0,2}DECISION\*{0,2}\s*[:：]\s*(APPROVE|CHANGES_REQUESTED|REJECT|INSUFFICIENT_EVIDENCE)\b/i;
const FIELD_RE = /^\s*(?:[-*]\s*)?\*{0,2}(SEVERITY|FILE|LOCATION|DESCRIPTION|EVIDENCE|REQUIRED_CHANGE)\*{0,2}\s*[:：]\s*(.*)$/i;
const ID_RE = /^\s*(?:[-*]\s*)?\*{0,2}ID\*{0,2}\s*[:：]\s*(.+)$/i;
const QUOTE_HINTS = /(例如|示例|比如|举例|协议要求|模板|格式如下|可以写成|你提供的协议|e\.g\.|for example|example|template|you provided|your protocol)/i;

function escapeRegExp(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function headerRegExp(name) {
    return new RegExp(`^\\s*\\*{0,2}${escapeRegExp(name)}\\*{0,2}\\s*[:：]\\s*$`, "i");
}

function extractDecisionCandidates(text) {
    const lines = text.split(/\r?\n/);
    const candidates = [];
    for (let i = 0; i < lines.length; i++) {
        const match = lines[i].match(DECISION_RE);
        if (!match) continue;
        const start = Math.max(0, i - 2);
        const end = Math.min(lines.length, i + 3);
        const contextLines = lines.slice(start, end);
        const contextWithoutLine = contextLines
            .filter((_, index) => start + index !== i)
            .join("\n");
        const quoted = /^\s*>/.test(lines[i]) || QUOTE_HINTS.test(contextWithoutLine);
        candidates.push({
            decision: match[1].toUpperCase(),
            line: i + 1,
            raw: lines[i].trim(),
            quoted,
            context: contextLines.join("\n").trim()
        });
    }
    return candidates;
}

function extractFindingsSection(lines) {
    const header = headerRegExp("FINDINGS");
    const start = lines.findIndex((line) => header.test(line));
    if (start < 0) return null;

    const stop = new Set(["TEST_ASSESSMENT", "ARCHITECTURE_ASSESSMENT", "FINAL_RATIONALE"]);
    let end = lines.length;
    for (let i = start + 1; i < lines.length; i++) {
        const trimmed = lines[i].trim().replace(/^\*{0,2}|\*{0,2}$/g, "");
        const name = trimmed.split(/[:：]/)[0].trim().toUpperCase();
        if (stop.has(name)) {
            end = i;
            break;
        }
    }
    return lines.slice(start + 1, end);
}

function parseFindings(lines) {
    const findings = [];
    let current = null;
    let lastField = null;
    for (const raw of lines || []) {
        const line = raw.trim();
        if (!line) continue;
        const idMatch = line.match(ID_RE);
        if (idMatch) {
            if (current) findings.push(current);
            current = {
                id: idMatch[1].trim(),
                severity: "",
                file: "",
                location: "",
                description: "",
                evidence: "",
                requiredChange: "",
                blocking: false
            };
            lastField = null;
            continue;
        }
        if (!current) continue;
        const field = line.match(FIELD_RE);
        if (field) {
            const key = field[1].toLowerCase().replace(/_([a-z])/g, (_, c) => c.toUpperCase());
            current[key] = field[2].trim();
            lastField = key;
        } else if (lastField) {
            current[lastField] = current[lastField]
                ? current[lastField] + "\n" + line
                : line;
        }
    }
    if (current) findings.push(current);

    const warnings = [];
    const ids = new Set();
    for (const finding of findings) {
        const id = finding.id || "?";
        if (ids.has(id)) warnings.push("DUPLICATE_FINDING_ID:" + id);
        ids.add(id);
        finding.blocking = /^P[01]$/i.test(finding.severity);
        if (!/^P[0-3]$/i.test(finding.severity)) warnings.push("INVALID_SEVERITY:" + id);
        if (!finding.file) warnings.push("MISSING_FILE:" + id);
        if (!finding.description) warnings.push("MISSING_DESCRIPTION:" + id);
        if (!finding.evidence) warnings.push("MISSING_EVIDENCE:" + id);
        if (!finding.requiredChange) warnings.push("MISSING_REQUIRED_CHANGE:" + id);
    }
    return { findings, warnings };
}

function extractSection(text, name, nextNames) {
    const lines = text.split(/\r?\n/);
    const header = headerRegExp(name);
    const start = lines.findIndex((line) => header.test(line));
    if (start < 0) return "";

    const next = nextNames.map(headerRegExp);
    let end = lines.length;
    for (let i = start + 1; i < lines.length; i++) {
        if (next.some((re) => re.test(lines[i]))) {
            end = i;
            break;
        }
    }
    return lines.slice(start + 1, end).join("\n").trim();
}

function parseReview(text) {
    const lines = text.split(/\r?\n/);
    const candidates = extractDecisionCandidates(text);
    const warnings = [];

    const firstLineIndex = lines.findIndex((line) => line.trim().length > 0);
    const findingsIndex = lines.findIndex((line) => headerRegExp("FINDINGS").test(line));
    const startsWithDecision = firstLineIndex >= 0 && DECISION_RE.test(lines[firstLineIndex]);
    const protocolDetected = startsWithDecision || findingsIndex >= 0;

    let decision = "UNKNOWN";
    let valid = [];
    if (!protocolDetected) {
        warnings.push("NO_REVIEW_PROTOCOL");
    } else {
        valid = candidates.filter((candidate) => {
            if (candidate.quoted) return false;
            if (findingsIndex >= 0) return candidate.line - 1 < findingsIndex;
            return candidate.line - 1 === firstLineIndex;
        });
    }

    if (protocolDetected && valid.length === 0) {
        if (candidates.length === 0) warnings.push("DECISION_NOT_FOUND");
        else if (candidates.every((candidate) => candidate.quoted)) warnings.push("DECISION_ONLY_IN_QUOTED_CONTEXT");
        else warnings.push("DECISION_NOT_BEFORE_FINDINGS");
    } else if (valid.length > 0) {
        const values = [...new Set(valid.map((candidate) => candidate.decision))];
        if (values.length > 1) {
            warnings.push("CONFLICTING_DECISIONS");
        } else {
            decision = values[0];
            if (valid.length > 1) warnings.push("MULTIPLE_IDENTICAL_DECISIONS");
        }
    }

    const findingLines = extractFindingsSection(lines);
    const findingResult = parseFindings(findingLines || []);
    warnings.push(...findingResult.warnings);
    if (findingLines === null) warnings.push("FINDINGS_SECTION_NOT_FOUND");

    if (decision === "APPROVE" && findingResult.findings.some((finding) => finding.blocking)) {
        warnings.push("APPROVE_WITH_BLOCKING_FINDINGS");
        decision = "UNKNOWN";
    }
    if (decision === "CHANGES_REQUESTED" && findingResult.findings.length === 0) {
        warnings.push("CHANGES_REQUESTED_WITHOUT_FINDINGS");
        decision = "UNKNOWN";
    }
    if (candidates.some((candidate) => candidate.quoted)) {
        warnings.push("QUOTED_DECISION_IGNORED");
    }

    return {
        decision,
        findings: findingResult.findings,
        warnings,
        decisionCandidates: candidates,
        testAssessment: extractSection(text, "TEST_ASSESSMENT", ["ARCHITECTURE_ASSESSMENT", "FINAL_RATIONALE"]),
        architectureAssessment: extractSection(text, "ARCHITECTURE_ASSESSMENT", ["FINAL_RATIONALE"]),
        finalRationale: extractSection(text, "FINAL_RATIONALE", []),
        chars: text.length
    };
}

if (require.main === module) {
    const file = process.argv[2];
    if (!file) {
        console.error("usage: node parse-review.cjs <response.md>");
        process.exit(1);
    }
    const result = parseReview(fs.readFileSync(file, "utf8"));
    console.log(JSON.stringify(result, null, 2));
    if (result.decision === "UNKNOWN") process.exitCode = 2;
}

module.exports = { parseReview };
