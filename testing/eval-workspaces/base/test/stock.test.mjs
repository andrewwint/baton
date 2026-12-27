import test from "node:test";
import assert from "node:assert/strict";
import { reserve } from "../src/stock.mjs";

test("reserving lowers the stock level", () => {
  const stock = new Map([["mug", 3]]);
  reserve(stock, "mug", 2);
  assert.equal(stock.get("mug"), 1);
});

test("reserving more than is available is refused", () => {
  assert.throws(() => reserve(new Map([["mug", 1]]), "mug", 2), /not enough stock/);
});
