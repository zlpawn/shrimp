import assert from "node:assert/strict";
import test from "node:test";
import { normalizeToolArguments, normalizeArgumentsJson } from "../scripts/lib/adapters/tool-arguments.mjs";

test("a well-formed object string round-trips unchanged", () => {
  assert.deepEqual(normalizeToolArguments('{"q":"x","n":2}'), { q: "x", n: 2 });
  assert.equal(normalizeArgumentsJson('{"q":"x"}'), '{"q":"x"}');
});

test("empty arguments become an empty object", () => {
  assert.deepEqual(normalizeToolArguments(""), {});
  assert.deepEqual(normalizeToolArguments(null), {});
  assert.equal(normalizeArgumentsJson(""), "{}");
});

test("a bare scalar is wrapped instead of dropped", () => {
  assert.deepEqual(normalizeToolArguments("42"), { value: 42 });
  assert.deepEqual(normalizeToolArguments('"hello"'), { value: "hello" });
});

test("an array is wrapped under value", () => {
  assert.deepEqual(normalizeToolArguments("[1,2]"), { value: [1, 2] });
});

test("truncated JSON is preserved raw rather than discarded", () => {
  assert.deepEqual(normalizeToolArguments('{"path":"/tmp'), { raw: '{"path":"/tmp' });
});

test("every result is serializable to a parseable JSON object", () => {
  for (const input of ["", "42", "[1]", '{"a":', "not json at all", '{"a":1}']) {
    const parsed = JSON.parse(normalizeArgumentsJson(input));
    assert.equal(typeof parsed, "object");
    assert.equal(Array.isArray(parsed), false);
  }
});
