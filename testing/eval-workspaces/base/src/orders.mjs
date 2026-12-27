export const SHIPPING_CENTS = 500;

export function subtotal(items) {
  return items.reduce((sum, item) => sum + item.priceCents * item.quantity, 0);
}

export function orderTotal(items) {
  return subtotal(items) + SHIPPING_CENTS;
}

// A missing order and another customer's order look the same to the caller.
export function getOrder(orders, id, user) {
  const order = orders.find((o) => o.id === id);
  if (!order || (order.ownerId !== user.id && !user.admin)) return null;
  return order;
}
