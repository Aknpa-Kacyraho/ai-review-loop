const fs = require("fs");
const path = require("path");
const { validateReview } = require("./validate-review.cjs");

function getOption(args, name) {
    const index = args.indexOf(name);
    return index >= 0 && index + 1 < args.length ? args[index + 1] : undefined;
}

function normalizeLocation(location) {
    return typeof location === "string" ? location.trim() : "";
}

function parseLineRange(location, lineCount) {
    const match = normalizeLocation(location).match(/^(\d+)(?:\s*[-–]\s*(\d+))?$/);
    if (!match) return null;
    const start = parseInt(match[1], 10);
    const end = match[2] ? parseInt(match[2], 10) : start;
    if (start < 1 || end < start || end > lineCount) return null;
    return { start, end };
}

function findCodeEvidence(fileText, evidenceItems) {
    const snippets = [];
    for (const item of evidenceItems || []) {
        if (typeof item !== "string") continue;
        const matches = item.match(/`([^`]+)`/g) || [];
        for (const match of matches) {
            const snippet = match.slice(1, -1).trim();
            if (snippet.length >= 3) snippets.push(snippet);
        }
    }
    return snippets.filter((snippet) => fileText.includes(snippet));
}

function verifyFindings(review, options = {}) {
    const repo = path.resolve(options.repo || process.cwd());
    const repoReal = fs.realpathSync(repo);
    const results = [];
    const summary = { verified: 0, needs_evidence: 0, rejected: 0 };

    for (const finding of review.findings || []) {
        const base = {
            id: finding.id,
            severity: finding.severity,
            file: finding.file,
            location: finding.location || "",
            status: "",
            reason: "",
            line_excerpt: "",
            evidence_matches: []
        };

        if (!finding.file) {
            results.push({ ...base, status: "REJECTED", reason: "MISSING_FILE" });
            summary.rejected++;
            continue;
        }

        const absolute = path.resolve(repoReal, finding.file);
        const relative = path.relative(repoReal, absolute);
        if (relative.startsWith("..") || path.isAbsolute(relative)) {
            results.push({ ...base, status: "REJECTED", reason: "UNSAFE_PATH" });
            summary.rejected++;
            continue;
        }

        if (!fs.existsSync(absolute) || !fs.statSync(absolute).isFile()) {
            results.push({ ...base, status: "REJECTED", reason: "FILE_NOT_FOUND" });
            summary.rejected++;
            continue;
        }

        const stat = fs.statSync(absolute);
        if (stat.size > 2 * 1024 * 1024) {
            results.push({ ...base, status: "NEEDS_EVIDENCE", reason: "FILE_TOO_LARGE" });
            summary.needs_evidence++;
            continue;
        }

        const fileText = fs.readFileSync(absolute, "utf8");
        const lines = fileText.split(/\r?\n/);
        const range = parseLineRange(finding.location, lines.length);
        let locationFound = false;
        let excerpt = "";

        if (range) {
            locationFound = true;
            excerpt = lines
                .slice(range.start - 1, range.end)
                .map((line, index) => `${range.start + index}: ${line}`)
                .join("\n");
        } else if (normalizeLocation(finding.location) && normalizeLocation(finding.location) !== "unknown") {
            locationFound = fileText.includes(normalizeLocation(finding.location));
        }

        const evidenceMatches = findCodeEvidence(fileText, finding.evidence);
        const enriched = {
            ...base,
            reason: locationFound ? "LOCATION_FOUND" : "LOCATION_NOT_FOUND",
            line_excerpt: excerpt,
            evidence_matches: evidenceMatches
        };

        if (locationFound) {
            results.push({ ...enriched, status: "VERIFIED" });
            summary.verified++;
        } else {
            results.push({ ...enriched, status: "NEEDS_EVIDENCE" });
            summary.needs_evidence++;
        }
    }

    return {
        schema_version: "1.0",
        review_run_id: review.review_run_id,
        candidate_sha: review.candidate_sha,
        repo: repoReal,
        findings: results,
        summary
    };
}

if (require.main === module) {
    const args = process.argv.slice(2);
    const file = args.find((arg, index) => !arg.startsWith("--") && !args[index - 1]?.startsWith("--"));
    if (!file) {
        console.error(
            "usage: node verify-findings.cjs <response.md> --repo <dir> [--manifest <manifest.json>] [--out <file>]"
        );
        process.exit(1);
    }

    let text;
    try {
        text = fs.readFileSync(file, "utf8");
    } catch (error) {
        console.error(String(error));
        process.exit(1);
    }

    const review = validateReview(text);
    if (review.status !== "VALID_REVIEW") {
        console.log(JSON.stringify(review, null, 2));
        console.error("review is not VALID_REVIEW: " + review.status);
        process.exit(4);
    }

    const manifestPath = getOption(args, "--manifest");
    if (manifestPath) {
        try {
            const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
            if (
                manifest.candidate_sha &&
                review.candidate_sha &&
                manifest.candidate_sha !== review.candidate_sha
            ) {
                console.error("CANDIDATE_SHA_MISMATCH");
                process.exit(3);
            }
        } catch (error) {
            console.error("manifest read failed: " + String(error));
            process.exit(1);
        }
    }

    const result = verifyFindings(review, { repo: getOption(args, "--repo") || process.cwd() });
    const output = JSON.stringify(result, null, 2);
    console.log(output);
    const outPath = getOption(args, "--out");
    if (outPath) {
        fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
        fs.writeFileSync(path.resolve(outPath), output, "utf8");
    }
    process.exitCode = result.summary.needs_evidence || result.summary.rejected ? 4 : 0;
}

module.exports = { verifyFindings };
