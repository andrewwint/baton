import test from "node:test";
import assert from "node:assert/strict";
import { createUser } from "../src/users.mjs";
import { currentUserId, signIn, signOut } from "../src/auth.mjs";

test("a user needs an email address", () => {
  assert.throws(() => createUser("u1", "nope"), /invalid email/);
});

test("a session lasts until sign-out", () => {
  const token = signIn(createUser("u1", "a@example.com"));
  assert.equal(currentUserId(token), "u1");
  signOut(token);
  assert.equal(currentUserId(token), null);
});
