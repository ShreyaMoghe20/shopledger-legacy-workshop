const assert = require('node:assert/strict');
const test = require('node:test');
const invoice = require('../lib/invoice');
const orders = require('../lib/orders');
const pricing = require('../lib/pricing');

function billOrder(items, coupon = '') {
  const db = { nextOrderId: 1, orders: [] };
  const billed = pricing.computeTotals(items, coupon);
  const order = orders.add(db, { items, coupon, date: '2026-01-15', ...billed });
  return { billed, order, figures: invoice.computeInvoiceFigures(order) };
}

test('printed invoice matches checkout for a discounted order with mixed GST slabs', () => {
  const { order, figures } = billOrder([
    { name: 'Rice', hsn: '1006', price: 250, qty: 2 },
    { name: 'Ghee', hsn: '0405', price: 500, qty: 1 }
  ], 'SAVE10');

  assert.deepEqual({ total: figures.total, gst: figures.tax }, { total: 976.50, gst: 76.50 });
  assert.deepEqual([figures.cgst, figures.sgst], [38.25, 38.25]);
  assert.deepEqual(figures.rows.map(row => [row.gstPercent, row.lineTax]), [[5, 22.50], [12, 54]]);

  const html = invoice.render(order);
  assert.match(html, /CGST \+ SGST \(Total GST\)<\/td><td class="r">₹76\.50/);
  assert.match(html, /Invoice Total<\/td><td class="r">₹976\.50/);
  assert.doesNotMatch(html, /Accountant Reconciliation Notice/);
});

test('invoice agrees with billing for an explicit 5% rate and splits odd-paise GST', () => {
  const { order, figures } = billOrder([
    { name: 'Rice', sku: 'RICE', hsn: '1006', price: 0.20, qty: 1, gstRate: 5 }
  ]);

  assert.equal(order.total, 0.21);
  assert.deepEqual(figures, {
    subtotal: 0.20, discount: 0, tax: 0.01, cgst: 0.01, sgst: 0, total: 0.21,
    rows: [
      { name: 'Rice', sku: 'RICE', hsn: '1006', qty: 1, price: 0.20,
        gstPercent: 5, line: 0.20, lineTax: 0.01 }
    ]
  });
  assert.doesNotMatch(invoice.render(order), /Accountant Reconciliation Notice/);
});

test('invoice applies HSN slabs and calculates GST after allocating the coupon discount', () => {
  const { billed, order, figures } = billOrder([
    { id: 1, name: 'Rice', hsn: '1006', price: 250, qty: 2 },
    { id: 2, name: 'Ghee', hsn: '0405', price: 500, qty: 1 }
  ], 'SAVE10');

  assert.deepEqual(billed.lines.map(({ gstPercent, discount, taxable, tax }) =>
    [gstPercent, discount, taxable, tax]), [[5, 50, 450, 22.5], [12, 50, 450, 54]]);
  assert.deepEqual([order.subtotal, order.discount, order.tax, order.total],
    [1000, 100, 76.5, 976.5]);
  assert.deepEqual([billed.cgst, billed.sgst], [38.25, 38.25]);
  assert.deepEqual(figures.rows.map(({ gstPercent, lineTax }) =>
    [gstPercent, lineTax]), [[5, 22.5], [12, 54]]);
  assert.deepEqual(
    [figures.subtotal, figures.discount, figures.tax, figures.cgst, figures.sgst, figures.total],
    [1000, 100, 76.5, 38.25, 38.25, 976.5]
  );
});

test('invoice honors the checkout percentage coupon cap', () => {
  const { order, figures } = billOrder([
    { name: 'Tea', hsn: '0902', price: 2000, qty: 1 }
  ], 'SAVE10');

  assert.deepEqual([order.discount, order.tax, order.total], [150, 333, 2183]);
  assert.deepEqual([figures.discount, figures.tax, figures.total], [150, 333, 2183]);
});

test('invoice uses the billed discount when reprinting an order with an expired coupon', () => {
  const order = {
    items: [{ name: 'Tea', hsn: '0902', price: 1000, qty: 1 }],
    coupon: 'DIWALI20',
    subtotal: 1000,
    discount: 200,
    tax: 144,
    total: 944
  };

  const figures = invoice.computeInvoiceFigures(order);
  assert.deepEqual([figures.discount, figures.rows[0].lineTax, figures.tax, figures.total],
    [200, 144, 144, 944]);
  assert.doesNotMatch(invoice.render(order), /Accountant Reconciliation Notice/);
});

test('invoice preserves historical billed totals when line GST cannot be reconstructed', () => {
  const order = {
    items: [{ name: 'Rice', hsn: '1006', price: 100, qty: 1 }],
    subtotal: 100,
    discount: 0,
    tax: 18,
    total: 118
  };

  const figures = invoice.computeInvoiceFigures(order);
  assert.deepEqual([figures.tax, figures.cgst, figures.sgst, figures.total], [18, 9, 9, 118]);
  assert.deepEqual([figures.rows[0].gstPercent, figures.rows[0].lineTax], [null, null]);
  assert.match(invoice.render(order), /Historical line GST unavailable/);
});

test('invoice sums rounded line GST to match the amount billed', () => {
  const { billed, order, figures } = billOrder([
    { name: 'Rice', price: 0.10, qty: 1, gstRate: 5 },
    { name: 'Dal', price: 0.10, qty: 1, gstRate: 5 }
  ]);

  assert.deepEqual(billed.lines.map(line => line.tax), [0.01, 0.01]);
  assert.deepEqual([order.tax, order.total], [0.02, 0.22]);
  assert.deepEqual(figures.rows.map(row => row.lineTax), [0.01, 0.01]);
  assert.deepEqual([figures.tax, figures.cgst, figures.sgst, figures.total],
    [0.02, 0.01, 0.01, 0.22]);
});
