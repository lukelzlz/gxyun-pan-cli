const test = require("node:test");
const assert = require("node:assert/strict");

const {
  getConfigDir,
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
