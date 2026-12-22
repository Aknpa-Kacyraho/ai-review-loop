const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { execFileSync } = require("child_process");

function getOption(args, name) {
    const index = args.indexOf(name);
    return index >= 0 && index + 1 < args.length ? args[index + 1] : undefined;
}

function git(repo, args, encoding = "utf8") {
    return execFileSync("git", args, {
        cwd: repo,
        encoding,
        maxBuffer: 50 * 1024 * 1024
    });
}

function sha256(buffer) {
    return crypto.createHash("sha256").update(buffer).digest("hex");
}

function checkFreshness(manifest, repo) {
    const repoReal = fs.realpathSync(path.resolve(repo));
    const currentHead = git(repoReal, ["rev-parse", "HEAD"]).trim();
    const reasons = [];
    let currentDiffSha256 = "";
    let worktreeChanged = false;

    if (manifest.candidate_sha !== currentHead) {
        reasons.push("CANDIDATE_SHA_CHANGED");
    }

    try {
        const diff = git(
            repoReal,
            ["diff", "--binary", `${manifest.base_sha}..${currentHead}`],
            null
        );
        currentDiffSha256 = sha256(diff);
        if (manifest.diff && manifest.diff.sha256 && manifest.diff.sha256 !== currentDiffSha256) {
            reasons.push("DIFF_SHA256_CHANGED");
        }
    } catch (error) {
        reasons.push("DIFF_RECOMPUTE_FAILED");
    }

    try {
        const currentStatus = git(repoReal, ["status", "--porcelain"])
            .split(/\r?\n/)
            .map((line) => line.trimEnd())
            .filter(Boolean);
        const previous = Array.isArray(manifest.worktree_status)
            ? manifest.worktree_status.map((line) => String(line).trimEnd())
            : [];
        worktreeChanged = JSON.stringify(currentStatus) !== JSON.stringify(previous);
    } catch (error) {
        reasons.push("WORKTREE_STATUS_FAILED");
    }

    const status = reasons.length === 0 ? "FRESH" : "STALE";
    return {
        status,
        reasons,
        expected_candidate_sha: manifest.candidate_sha,
        current_head: currentHead,
        expected_diff_sha256: manifest.diff?.sha256 || "",
        current_diff_sha256: currentDiffSha256,
        worktree_changed: worktreeChanged
    };
}

if (require.main === module) {
    const args = process.argv.slice(2);
    const manifestPath = getOption(args, "--manifest");
    if (!manifestPath) {
        console.error("usage: node check-review-freshness.cjs --manifest <review-manifest.json> [--repo <dir>]");
        process.exit(1);
    }

    let manifest;
    try {
        manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    } catch (error) {
        console.error("manifest read failed: " + String(error));
        process.exit(1);
    }

    let result;
    try {
        result = checkFreshness(manifest, getOption(args, "--repo") || process.cwd());
    } catch (error) {
        console.error(String(error));
        process.exit(1);
    }

    console.log(JSON.stringify(result, null, 2));
    process.exitCode = result.status === "FRESH" ? 0 : 3;
}

module.exports = { checkFreshness };
