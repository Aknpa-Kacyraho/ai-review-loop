const fs = require("fs");
const path = require("path");
const { parseReview } = require("./parse-review.cjs");
const { validateReview } = require("./validate-review.cjs");

const dir = path.resolve(process.argv[2] || process.cwd());
const files = fs.readdirSync(dir)
    .filter((f) => /^round-\d+-response\.md$/.test(f))
    .sort((a, b) => parseInt(a.match(/\d+/)[0], 10) - parseInt(b.match(/\d+/)[0], 10));

const rounds = [];
for (const file of files) {
    const text = fs.readFileSync(path.join(dir, file), "utf8");
    const looksLikeJsonReview =
        /^\s*\{/.test(text) || /^\s*```(?:json)?\s*\{/i.test(text);
    const validated = looksLikeJsonReview
        ? validateReview(text)
        : { status: "PARSE_ERROR", errors: [], warnings: [] };
    const parsed = parseReview(text);

    let decision = parsed.decision;
    let findings = parsed.findings;
    let source = "text";
    let warnings = parsed.warnings;

    if (validated.status === "VALID_REVIEW") {
        decision = validated.decision;
        findings = validated.findings;
        source = "json";
        warnings = validated.warnings;
    } else if (validated.status !== "PARSE_ERROR") {
        decision = "UNKNOWN";
        findings = [];
        source = "json-invalid";
        warnings = [...validated.errors, ...validated.warnings];
    }

    rounds.push({
        round: parseInt(file.match(/\d+/)[0], 10),
        file,
        decision,
        source,
        json_status: validated.status,
        warnings,
        findings: findings.map((f) => ({ id: f.id, severity: f.severity, blocking: f.blocking })),
        chars: text.length
    });
}

const history = {
    directory: dir,
    rounds,
    finalDecision: rounds.length ? rounds[rounds.length - 1].decision : "UNKNOWN",
    generatedAt: new Date().toISOString()
};
fs.writeFileSync(path.join(dir, "history.json"), JSON.stringify(history, null, 2), "utf8");
console.log(JSON.stringify(history, null, 2));
