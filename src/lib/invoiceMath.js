// Invoice arithmetic in whole cents, so totals never drift by a cent from
// floating-point maths. Identical on the server and in the app.

const cents = (n) => Math.round(Number(n) * 100 + (Number(n) >= 0 ? 1e-7 : -1e-7));

// Returns { lines, groups, netCents, vatCents, grossCents }.
//   items:      [{ description, quantity, unitPrice, taxRate, discountPercent? }]  (discountPercent = discount on that line)
//   includeTax: unit prices already contain the tax
//   taxEnabled: false means no tax at all (small business, no VAT, ...)
//   discount:   { type: 'percent' | 'amount', value } taken off the lines before tax is worked out
//               (shared out over the tax rates in proportion, so the tax is charged on the reduced amount)
// Also returns itemsTotalCents (the lines after any line discounts, before the order discount) and discountCents.
export function computeInvoice(items, { includeTax = false, taxEnabled = true, discount = null } = {}) {
  const lines = (items || []).map((it) => {
    const qtyMilli = Math.round(Number(it.quantity || 0) * 1000);
    const unit = cents(it.unitPrice || 0);
    const undiscountedCents = Math.floor((qtyMilli * unit + 500) / 1000); // half-up
    // Optional discount on this one line, in percent (up to two decimals).
    const discountPercent = Math.min(100, Math.max(0, Number(it.discountPercent || 0)));
    const lineDiscountCents = Math.floor((undiscountedCents * Math.round(discountPercent * 100) + 5000) / 10000);
    const amountCents = undiscountedCents - lineDiscountCents;
    const rate = taxEnabled ? Number(it.taxRate || 0) : 0;
    return { ...it, quantity: Number(it.quantity || 0), unitPrice: Number(it.unitPrice || 0), taxRate: rate, discountPercent, lineDiscountCents, undiscountedCents, amountCents };
  });

  // Tax is worked out once per rate (not per line), the usual way on invoices.
  const byRate = new Map();
  for (const l of lines) byRate.set(l.taxRate, (byRate.get(l.taxRate) || 0) + l.amountCents);

  let entries = [...byRate.entries()];
  const itemsTotalCents = entries.reduce((sum, [, v]) => sum + v, 0);
  let discountCents = 0;
  if (discount && Number(discount.value) > 0) {
    discountCents = discount.type === 'percent'
      ? Math.floor((itemsTotalCents * Math.round(Number(discount.value) * 100) + 5000) / 10000)
      : cents(discount.value);
    discountCents = Math.max(0, Math.min(discountCents, itemsTotalCents));
  }
  if (discountCents > 0 && itemsTotalCents > 0) {
    // Share the discount over the tax rates by size (largest remainder, so the cents add up exactly).
    const shares = entries.map(([rate, sum]) => {
      const exact = (discountCents * sum) / itemsTotalCents;
      return { rate, sum, part: Math.floor(exact), rem: exact - Math.floor(exact) };
    });
    let left = discountCents - shares.reduce((a, x) => a + x.part, 0);
    [...shares].sort((a, b) => b.rem - a.rem).forEach((x) => { if (left > 0) { x.part += 1; left -= 1; } });
    entries = shares.map((x) => [x.rate, x.sum - x.part]);
  }

  const groups = entries.sort((a, b) => b[0] - a[0]).map(([rate, sum]) => {
    const r = Math.round(rate * 100); // basis points
    let net; let vat; let gross;
    if (includeTax) {
      gross = sum;
      vat = r === 0 ? 0 : Math.floor((2 * gross * r + (10000 + r)) / (2 * (10000 + r)));
      net = gross - vat;
    } else {
      net = sum;
      vat = Math.floor((net * r + 5000) / 10000);
      gross = net + vat;
    }
    return { rate, netCents: net, vatCents: vat, grossCents: gross };
  });

  return {
    lines,
    groups,
    itemsTotalCents,
    discountCents,
    netCents: groups.reduce((s, g) => s + g.netCents, 0),
    vatCents: groups.reduce((s, g) => s + g.vatCents, 0),
    grossCents: groups.reduce((s, g) => s + g.grossCents, 0),
  };
}

export const fromCents = (c) => Math.round(c) / 100;

// The discount stored on an invoice row, in the shape computeInvoice wants (or null).
export const discountOf = (inv) => (inv && inv.discount_type && Number(inv.discount_value) > 0
  ? { type: inv.discount_type, value: Number(inv.discount_value) } : null);
