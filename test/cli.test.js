const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const {
  buildUploadStream,
  createSplitArchive,
  getConfigDir,
  iterateUploadBody,
  normalizeIds,
  parseArgs,
} = require("../bin/gxyun-pan.js");

test("parseArgs handles flags, repeated flags, and positionals", () => {
  const parsed = parseArgs([
    "delete",
    "--file",
    "1",
    "--file",
    "2",
    "--folder",
    "9",
    "--api-key",
    "secret",
  ]);

  assert.deepEqual(parsed.positionals, ["delete"]);
  assert.deepEqual(parsed.options.file, ["1", "2"]);
  assert.equal(parsed.options.folder, "9");
  assert.equal(parsed.options.apiKey, "secret");
});

test("normalizeIds always returns an array", () => {
  assert.deepEqual(normalizeIds(undefined), []);
  assert.deepEqual(normalizeIds("a"), ["a"]);
  assert.deepEqual(normalizeIds(["a", "b"]), ["a", "b"]);
});

test("getConfigDir honors XDG_CONFIG_HOME", () => {
  const previous = process.env.XDG_CONFIG_HOME;
  process.env.XDG_CONFIG_HOME = "/tmp/custom-config";

  try {
    assert.equal(getConfigDir(), "/tmp/custom-config/gxyun-pan-cli");
  } finally {
    if (previous === undefined) {
      delete process.env.XDG_CONFIG_HOME;
    } else {
      process.env.XDG_CONFIG_HOME = previous;
    }
  }
});

test("parseArgs supports dashed auth mode flag", () => {
  const parsed = parseArgs(["ls", "--auth-mode", "query"]);
  assert.equal(parsed.options.authMode, "query");
});

test("buildUploadStream includes folder_id before file payload", () => {
  const tempFile = path.join(os.tmpdir(), `gxyun-pan-test-${process.pid}.bin`);
  fs.writeFileSync(tempFile, "demo");

  const upload = buildUploadStream(tempFile, "demo.bin", 42);
  const preamble = Buffer.concat(upload.headerBuffers).toString("utf8");

  try {
    assert.match(preamble, /name="folder_id"/);
    assert.match(preamble, /\r\n\r\n42\r\n/);
    assert.match(preamble, /name="file"; filename="demo\.bin"/);
    assert.match(upload.closingBuffer.toString("utf8"), /^\r\n--.*--\r\n$/);
    assert.equal(upload.filePath, tempFile);
  } finally {
    fs.unlinkSync(tempFile);
  }
});

test("iterateUploadBody streams headers, file bytes, and closing boundary", async () => {
  const tempFile = path.join(os.tmpdir(), `gxyun-pan-stream-${process.pid}.bin`);
  fs.writeFileSync(tempFile, "hello");

  try {
    const upload = buildUploadStream(tempFile, "demo.bin", 7);
    const chunks = [];

    for await (const chunk of iterateUploadBody(upload)) {
      chunks.push(Buffer.from(chunk));
    }

    const full = Buffer.concat(chunks).toString("utf8");
    assert.match(full, /name="folder_id"/);
    assert.match(full, /\r\n\r\n7\r\n/);
    assert.match(full, /name="file"; filename="demo\.bin"/);
    assert.match(full, /hello/);
    assert.match(full, /\r\n--.*--\r\n$/);
  } finally {
    fs.unlinkSync(tempFile);
  }
});

test("createSplitArchive creates zip parts", async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "gxyun-pan-archive-"));
  const sourceFile = path.join(tempDir, "big.bin");
  fs.writeFileSync(sourceFile, crypto.randomBytes(2 * 1024 * 1024));

  let archive;
  try {
    archive = await createSplitArchive(sourceFile, 1);
    assert.ok(archive.parts.length >= 2);
    assert.ok(archive.parts.some((part) => part.endsWith(".zip")));
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
    if (archive) {
      fs.rmSync(archive.tempDir, { recursive: true, force: true });
    }
  }
});
