import assert from "node:assert/strict";
import { test } from "node:test";
import { clampPosition, speechSegments } from "./speechSegments.ts";

test("individual sentences can be selected independently", () => {
  assert.deepEqual(speechSegments("Hello! How are you?\nFine."), ["Hello!", "How are you?", "Fine."]);
});

test("empty passages and long sentences are handled", () => {
  assert.deepEqual(speechSegments(" \n "), []);
  assert.deepEqual(speechSegments("one two three", 7), ["one two", "three"]);
  assert.deepEqual(speechSegments("abcdefgh", 3), ["abc", "def", "gh"]);
});

test("saved positions are safely clamped", () => {
  assert.equal(clampPosition(-5, 10), 0);
  assert.equal(clampPosition(500, 10), 9);
  assert.equal(clampPosition(NaN, 10), 0);
});
