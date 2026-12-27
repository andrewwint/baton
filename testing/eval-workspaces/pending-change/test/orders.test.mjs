import test from "node:test";
import assert from "node:assert/strict";
import { getOrder, orderTotal } from "../src/orders.mjs";

const items = [{ priceCents: 1000, quantity: 2 }];

test("the total includes shipping", () => {
  assert.equal(orderTotal(items), 2500);
});

test("only the owner or an admin can read an order", () => {
  const orders = [{ id: "o1", ownerId: "u1" }];
  assert.equal(getOrder(orders, "o1", { id: "u1" }).id, "o1");
  assert.equal(getOrder(orders, "o1", { id: "u2", admin: true }).id, "o1");
  assert.equal(getOrder(orders, "o1", { id: "u2" }), null);
});

test("a discount applies to the items but not to shipping", () => {
  assert.equal(orderTotal(items, 10), 2300);
  assert.equal(orderTotal(items, 100), 500);
});

test("a discount outside 0-100 is refused", () => {
  for (const bad of [-1, 101, NaN]) assert.throws(() => orderTotal(items, bad), RangeError);
});
