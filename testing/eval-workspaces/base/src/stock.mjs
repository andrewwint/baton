export function reserve(stock, sku, quantity) {
  const available = stock.get(sku) ?? 0;
  if (quantity > available) throw new Error(`not enough stock for ${sku}`);
  stock.set(sku, available - quantity);
}
