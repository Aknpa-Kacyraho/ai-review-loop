const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { execFileSync } = require("child_process");

function usage() {
    console.log(
        [
            "usage: node build-review-manifest.cjs [options]",
            "",
            "options:",
            "  --task <dir>         output directory (default: current directory)",
            "  --base <sha>         base commit (default: HEAD~1)",
            "  --candidate <sha>    candidate commit (default: HEAD)",
            "  --packet <file>      optional review packet to hash",
            "  --test-log <file>    test log to hash; repeatable",
        ].join("\n")
    );
}

function getOption(args, name) {
    const index = args.indexOf(name);
    return index >= 0 && index + 1 < args.length ? args[index + 1] : undefined;
}

function getAllOptions(args, name) {
    const values = [];
    for (let i = 0; i < args.length; i++) {
        if (args[i] === name && i + 1 < args.length) {
            values.push(args[i + 1]);
            i++;
        }
    }
    return values;
}

function sha256Buffer(buffer) {
    return crypto.createHash("sha256").update(buffer).digest("hex");
}

function readFileInfo(file) {
    const absolute = path.resolve(file);
    const buffer = fs.readFileSync(absolute);
    return {
        path: absolute,
        bytes: buffer.length,
        sha256: sha256Buffer(buffer),
    };
}

function git(repo, args, encoding = "utf8") {
    return execFileSync("git", args, {
        cwd: repo,
        encoding,
        maxBuffer: 50 * 1024 * 1024,
    });
}

function main() {
    const args = process.argv.slice(2);
    if (args.includes("--help") || args.includes("-h")) {
        usage();
        return;
    }

    const taskDir = path.resolve(getOption(args, "--task") || process.cwd());
    const baseRef = getOption(args, "--base") || "HEAD~1";
    const candidateRef = getOption(args, "--candidate") || "HEAD";
    const packetFile = getOption(args, "--packet");
    const testLogs = getAllOptions(args, "--test-log");

    const repoRoot = git(process.cwd(), ["rev-parse", "--show-toplevel"]).trim();
    const candidateSha = git(repoRoot, ["rev-parse", "--verify", candidateRef]).trim();
    const baseSha = git(repoRoot, ["rev-parse", "--verify", baseRef]).trim();

    const candidateSubject = git(repoRoot, [
        "log",
        "-1",
        "--format=%s",
        candidateSha,
    ]).trim();
    const baseSubject = git(repoRoot, ["log", "-1", "--format=%s", baseSha]).trim();

    const worktreeStatus = git(repoRoot, ["status", "--porcelain"])
        .split(/\r?\n/)
        .map((line) => line.trimEnd())
        .filter(Boolean);

    const diffBuffer = git(
        repoRoot,
        ["diff", "--binary", `${baseSha}..${candidateSha}`],
        null
    );
    const diffStat = git(repoRoot, [
        "diff",
        "--stat",
        `${baseSha}..${candidateSha}`,
    ]).trim();
    const changedFiles = git(repoRoot, [
        "diff",
        "--name-only",
        `${baseSha}..${candidateSha}`,
    ])
        .split(/\r?\n/)
        .filter(Boolean);

    const tests = testLogs.map(readFileInfo);
    const packet = packetFile ? readFileInfo(packetFile) : null;

    const manifest = {
        schema_version: "1.0",
        generated_at: new Date().toISOString(),
        repo_root: repoRoot,
        base_sha: baseSha,
        candidate_sha: candidateSha,
        base_subject: baseSubject,
        candidate_subject: candidateSubject,
        worktree_status: worktreeStatus,
        diff: {
            sha256: sha256Buffer(diffBuffer),
            bytes: diffBuffer.length,
            stat: diffStat,
            changed_files: changedFiles,
        },
        tests,
        packet,
    };

    fs.mkdirSync(taskDir, { recursive: true });
    const output = path.join(taskDir, "review-manifest.json");
    fs.writeFileSync(output, JSON.stringify(manifest, null, 2), "utf8");
    console.log(JSON.stringify({ output, manifest }, null, 2));
}

try {
    main();
} catch (error) {
    console.error(String(error && error.stack ? error.stack : error));
    process.exitCode = 1;
}
