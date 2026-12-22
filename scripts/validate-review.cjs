const fs = require("fs");

const DECISIONS = new Set([
    "APPROVE",
    "CHANGES_REQUESTED",
    "REJECT",
    "INSUFFICIENT_EVIDENCE"
]);
const SEVERITIES = new Set(["P0", "P1", "P2", "P3"]);
const CONFIDENCE = new Set(["high", "medium", "low"]);
const STATUS_EXIT_CODES = {
    VALID_REVIEW: 0,
    PARSE_ERROR: 1,
    SCHEMA_ERROR: 2,
    IDENTITY_MISMATCH: 3,
    INVALID_REVIEW: 4
};

function isNonEmptyString(value) {
    return typeof value === "string" && value.trim().length > 0;
}

function isStringArray(value) {
    return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function findBalancedEnd(text, start) {
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < text.length; i++) {
        const char = text[i];
        if (inString) {
            if (escaped) escaped = false;
            else if (char === "\\") escaped = true;
            else if (char === "\"") inString = false;
            continue;
        }
        if (char === "\"") {
            inString = true;
        } else if (char === "{") {
            depth++;
        } else if (char === "}") {
            depth--;
            if (depth === 0) return i;
        }
    }
    return -1;
}

function extractJsonCandidates(text) {
    const source = String(text || "");
    const candidates = [];
    const seen = new Set();

    const push = (raw) => {
        const trimmed = String(raw || "").trim();
        if (!trimmed || seen.has(trimmed)) return;
        try {
            const value = JSON.parse(trimmed);
            seen.add(trimmed);
            candidates.push({ value, raw: trimmed });
        } catch (error) {
            // Ignore non-JSON blocks; the caller will report a parse error if none parse.
        }
    };

    const fenced = source.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi);
    for (const match of fenced) push(match[1]);

    let start = source.indexOf("{");
    let attempts = 0;
    while (start >= 0 && attempts < 50) {
        const end = findBalancedEnd(source, start);
        if (end > start) push(source.slice(start, end + 1));
        start = source.indexOf("{", start + 1);
        attempts++;
    }

    return candidates;
}

function normalizeLocation(location) {
    if (isNonEmptyString(location)) return location.trim();
    if (location && typeof location === "object" && !Array.isArray(location)) {
        const start = location.start_line ?? location.startLine ?? location.start;
        const end = location.end_line ?? location.endLine ?? location.end;
        if (Number.isInteger(start) && Number.isInteger(end)) return `${start}-${end}`;
        if (Number.isInteger(start)) return String(start);
    }
    return "";
}

function normalizeEvidence(evidence) {
    if (isNonEmptyString(evidence)) return [evidence.trim()];
    if (Array.isArray(evidence)) {
        return evidence.filter(isNonEmptyString).map((item) => item.trim());
    }
    return [];
}

function baseResult(status, text, data = {}) {
    return {
        status,
        decision: data.decision || "UNKNOWN",
        review_run_id: data.review_run_id || "",
        candidate_sha: data.candidate_sha || "",
        findings: data.findings || [],
        test_assessment: data.test_assessment || null,
        architecture_assessment: data.architecture_assessment || null,
        final_rationale: data.final_rationale || "",
        errors: data.errors || [],
        warnings: data.warnings || [],
        chars: String(text || "").length
    };
}

function validateReview(text, options = {}) {
    const candidates = extractJsonCandidates(text);
    if (candidates.length === 0) {
        return baseResult("PARSE_ERROR", text, {
            errors: ["NO_PARSEABLE_JSON_OBJECT"]
        });
    }

    const reviewCandidates = candidates.filter(
        (candidate) => candidate.value && DECISIONS.has(candidate.value.decision)
    );
    const identityMatched = options.runId
        ? reviewCandidates.filter(
              (candidate) => candidate.value.review_run_id === options.runId
          )
        : [];
    const selected =
        identityMatched[identityMatched.length - 1] ||
        reviewCandidates[reviewCandidates.length - 1] ||
        candidates[candidates.length - 1];

    const review = selected.value;
    const schemaErrors = [];
    const identityErrors = [];
    const reviewErrors = [];
    const warnings = [];
    const findings = [];

    if (!review || typeof review !== "object" || Array.isArray(review)) {
        schemaErrors.push("ROOT_NOT_OBJECT");
    } else {
        if (review.schema_version !== "1.0") {
            schemaErrors.push("UNSUPPORTED_SCHEMA_VERSION");
        }
        if (!isNonEmptyString(review.review_run_id)) {
            schemaErrors.push("MISSING_REVIEW_RUN_ID");
        }
        if (typeof review.candidate_sha !== "string") {
            schemaErrors.push("MISSING_CANDIDATE_SHA");
        } else if (!review.candidate_sha.trim()) {
            warnings.push("EMPTY_CANDIDATE_SHA");
        }
        if (!DECISIONS.has(review.decision)) {
            schemaErrors.push("INVALID_DECISION");
        }

        if (!Array.isArray(review.findings)) {
            schemaErrors.push("FINDINGS_NOT_ARRAY");
        } else {
            const ids = new Set();
            for (const [index, finding] of review.findings.entries()) {
                const prefix = `findings[${index}]`;
                if (!finding || typeof finding !== "object" || Array.isArray(finding)) {
                    schemaErrors.push(prefix + ":NOT_OBJECT");
                    continue;
                }
                const id = isNonEmptyString(finding.id) ? finding.id.trim() : "";
                if (!id) schemaErrors.push(prefix + ":MISSING_ID");
                else if (ids.has(id)) schemaErrors.push(prefix + ":DUPLICATE_ID:" + id);
                ids.add(id);

                const severity = isNonEmptyString(finding.severity)
                    ? finding.severity.trim().toUpperCase()
                    : "";
                if (!SEVERITIES.has(severity)) {
                    schemaErrors.push(prefix + ":INVALID_SEVERITY");
                }
                if (!isNonEmptyString(finding.file)) {
                    schemaErrors.push(prefix + ":MISSING_FILE");
                }
                const location = normalizeLocation(finding.location);
                if (!location) warnings.push(prefix + ":MISSING_LOCATION");
                if (!isNonEmptyString(finding.description)) {
                    schemaErrors.push(prefix + ":MISSING_DESCRIPTION");
                }
                const evidence = normalizeEvidence(finding.evidence);
                if (evidence.length === 0) {
                    schemaErrors.push(prefix + ":MISSING_EVIDENCE");
                }
                const requiredChange = isNonEmptyString(finding.required_change)
                    ? finding.required_change.trim()
                    : isNonEmptyString(finding.requiredChange)
                      ? finding.requiredChange.trim()
                      : "";
                if (!requiredChange) {
                    schemaErrors.push(prefix + ":MISSING_REQUIRED_CHANGE");
                }

                let confidence;
                if (finding.confidence !== undefined) {
                    if (CONFIDENCE.has(finding.confidence)) {
                        confidence = finding.confidence;
                    } else {
                        warnings.push(prefix + ":INVALID_CONFIDENCE");
                    }
                }

                const normalized = {
                    id,
                    severity,
                    file: isNonEmptyString(finding.file) ? finding.file.trim() : "",
                    location,
                    description: isNonEmptyString(finding.description)
                        ? finding.description.trim()
                        : "",
                    evidence,
                    required_change: requiredChange,
                    category: isNonEmptyString(finding.category)
                        ? finding.category.trim()
                        : undefined,
                    confidence,
                    blocking: severity === "P0" || severity === "P1"
                };
                if (finding.blocking !== undefined && typeof finding.blocking !== "boolean") {
                    warnings.push(prefix + ":INVALID_BLOCKING_FLAG");
                } else if (
                    typeof finding.blocking === "boolean" &&
                    finding.blocking !== normalized.blocking
                ) {
                    warnings.push(prefix + ":BLOCKING_FLAG_INCONSISTENT");
                }
                findings.push(normalized);
            }
        }

        if (!review.test_assessment || typeof review.test_assessment !== "object") {
            schemaErrors.push("MISSING_TEST_ASSESSMENT");
        } else {
            for (const key of ["passed", "failed", "not_run", "insufficient_evidence"]) {
                if (!isStringArray(review.test_assessment[key])) {
                    schemaErrors.push(`test_assessment.${key}:NOT_STRING_ARRAY`);
                }
            }
        }

        const architectureKeys = [
            "contract_consistency",
            "lifecycle_correctness",
            "compatibility",
            "regression_risk"
        ];
        if (
            !review.architecture_assessment ||
            typeof review.architecture_assessment !== "object"
        ) {
            schemaErrors.push("MISSING_ARCHITECTURE_ASSESSMENT");
        } else {
            for (const key of architectureKeys) {
                if (!isNonEmptyString(review.architecture_assessment[key])) {
                    schemaErrors.push(`architecture_assessment.${key}:MISSING`);
                }
            }
        }

        if (!isNonEmptyString(review.final_rationale)) {
            schemaErrors.push("MISSING_FINAL_RATIONALE");
        }

        if (options.runId && review.review_run_id !== options.runId) {
            identityErrors.push("REVIEW_RUN_ID_MISMATCH");
        }
        if (
            options.candidateSha &&
            review.candidate_sha &&
            review.candidate_sha !== options.candidateSha
        ) {
            identityErrors.push("CANDIDATE_SHA_MISMATCH");
        }

        if (review.decision === "APPROVE" && findings.some((finding) => finding.blocking)) {
            reviewErrors.push("APPROVE_WITH_BLOCKING_FINDINGS");
        }
        if (review.decision === "CHANGES_REQUESTED" && findings.length === 0) {
            reviewErrors.push("CHANGES_REQUESTED_WITHOUT_FINDINGS");
        }
        if (findings.length === 0 && review.decision !== "APPROVE") {
            warnings.push("NO_FINDINGS");
        }
    }

    const data = {
        decision: review && DECISIONS.has(review.decision) ? review.decision : "UNKNOWN",
        review_run_id: isNonEmptyString(review?.review_run_id) ? review.review_run_id.trim() : "",
        candidate_sha: typeof review?.candidate_sha === "string" ? review.candidate_sha.trim() : "",
        findings,
        test_assessment: review?.test_assessment || null,
        architecture_assessment: review?.architecture_assessment || null,
        final_rationale: isNonEmptyString(review?.final_rationale)
            ? review.final_rationale.trim()
            : "",
        errors: [],
        warnings
    };

    if (schemaErrors.length > 0) {
        return baseResult("SCHEMA_ERROR", text, {
            ...data,
            errors: schemaErrors
        });
    }
    if (identityErrors.length > 0) {
        return baseResult("IDENTITY_MISMATCH", text, {
            ...data,
            errors: identityErrors
        });
    }
    if (reviewErrors.length > 0) {
        return baseResult("INVALID_REVIEW", text, {
            ...data,
            errors: reviewErrors
        });
    }
    return baseResult("VALID_REVIEW", text, data);
}

function getOption(args, name) {
    const index = args.indexOf(name);
    return index >= 0 && index + 1 < args.length ? args[index + 1] : undefined;
}

if (require.main === module) {
    const args = process.argv.slice(2);
    const file = args.find((arg, index) => !arg.startsWith("--") && !args[index - 1]?.startsWith("--"));
    if (!file) {
        console.error("usage: node validate-review.cjs <response.md> [--run-id <id>] [--candidate-sha <sha>]");
        process.exit(5);
    }

    let text;
    try {
        text = fs.readFileSync(file, "utf8");
    } catch (error) {
        console.error(String(error));
        process.exit(5);
    }

    const result = validateReview(text, {
        runId: getOption(args, "--run-id"),
        candidateSha: getOption(args, "--candidate-sha")
    });
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = STATUS_EXIT_CODES[result.status] ?? 5;
}

module.exports = { validateReview, extractJsonCandidates };
