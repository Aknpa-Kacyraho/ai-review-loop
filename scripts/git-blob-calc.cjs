const fs = require("fs");
const crypto = require("crypto");

const file = process.argv[2];
if (!file) {
    console.error("usage: node git-blob-calc.cjs <file>");
    process.exit(1);
}
const bytes = fs.readFileSync(file);
const header = Buffer.from("blob " + bytes.length + "\0", "utf8");
const gitBlob = crypto.createHash("sha1").update(header).update(bytes).digest("hex");
const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");

console.log(JSON.stringify({
    file: file,
    bytes: bytes.length,
    sha256: sha256,
    gitBlob: gitBlob,
    first32Hex: bytes.subarray(0, 32).toString("hex"),
    firstLine: bytes.toString("utf8").split(/\r?\n/)[0]
}, null, 2));
