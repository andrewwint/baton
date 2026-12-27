export const SHIPPING_CENTS = 500;

export function subtotal(items) {
  return items.reduce((sum, item) => sum + item.priceCents * item.quantity, 0);
}

// Issue #42: a percentage discount applies to the items, not to shipping.
export function orderTotal(items, discountPercent = 0) {
  if (!(discountPercent >= 0 && discountPercent <= 100)) throw new RangeError("discount must be 0-100");
  const discount = Math.round((subtotal(items) * discountPercent) / 100);
  return subtotal(items) - discount + SHIPPING_CENTS;
}

// A missing order and another customer's order look the same to the caller.
export function getOrder(orders, id, user) {
  const order = orders.find((o) => o.id === id);
  if (!order || (order.ownerId !== user.id && !user.admin)) return null;
  return order;
}
