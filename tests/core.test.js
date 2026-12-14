// Unit tests for the pure logic in core.js.
// Run with: npm test   (or: node --test tests/)

const test = require("node:test");
const assert = require("node:assert");
const { normalizeUrl, mergeTexts } = require("../core.js");

// --- mergeTexts: the de-duplication rules ----------------------------------

test("mergeTexts: identical text is ignored (no duplicate)", () => {
  assert.strictEqual(mergeTexts("Hello world", "Hello world", "\n\n"), null);
});

test("mergeTexts: grown selection replaces rather than appends", () => {
  // Shift-click extending "Hello" -> "Hello world" must NOT yield
  // "Hello\n\nHello world".
  assert.strictEqual(mergeTexts("Hello", "Hello world", "\n\n"), "Hello world");
});

test("mergeTexts: re-selecting contained text is ignored", () => {
  assert.strictEqual(mergeTexts("Hello world", "world", "\n\n"), null);
});

test("mergeTexts: disjoint text appends with the separator", () => {
  assert.strictEqual(mergeTexts("Hello", "Goodbye", "\n\n"), "Hello\n\nGoodbye");
});

test("mergeTexts: honours custom separators", () => {
  assert.strictEqual(mergeTexts("A", "B", " "), "A B");
  assert.strictEqual(mergeTexts("A", "B", "\n"), "A\nB");
  assert.strictEqual(mergeTexts("A", "B", ""), "AB");
});

test("mergeTexts: empty incoming is ignored", () => {
  assert.strictEqual(mergeTexts("Hello", "", "\n\n"), null);
});

test("mergeTexts: empty existing starts with the incoming text", () => {
  assert.strictEqual(mergeTexts("", "Hello", "\n\n"), "Hello");
});

// --- normalizeUrl: page-identity key --------------------------------------

test("normalizeUrl: drops the hash fragment", () => {
  assert.strictEqual(
    normalizeUrl("https://example.com/a/b?x=1#frag"),
    "https://example.com/a/b?x=1"
  );
});

test("normalizeUrl: keeps origin, path and query", () => {
  assert.strictEqual(
    normalizeUrl("https://example.com/page?query=2"),
    "https://example.com/page?query=2"
  );
});

test("normalizeUrl: hash-only change does not alter the key", () => {
  const a = normalizeUrl("https://example.com/x#top");
  const b = normalizeUrl("https://example.com/x#bottom");
  assert.strictEqual(a, b);
});

test("normalizeUrl: invalid / empty input is handled safely", () => {
  assert.strictEqual(normalizeUrl("not a url"), "not a url");
  assert.strictEqual(normalizeUrl(""), "");
  assert.strictEqual(normalizeUrl(null), "");
  assert.strictEqual(normalizeUrl(undefined), "");
});