function round2(value) {
  const num = Number(value) || 0;
  return Math.round((num + Number.EPSILON) * 100) / 100;
}

function computeTotals(items = [], taxRate = 0, discount = 0) {
  const normalizedItems = (Array.isArray(items) ? items : []).map((item, index) => {
    const quantity = Number(item?.quantity) || 0;
    const rate = Number(item?.rate) || 0;
    const amount = round2(quantity * rate);

    return {
      description: String(item?.description ?? ""),
      quantity,
      rate,
      amount,
      position: item?.position ?? index,
    };
  });

  const subtotal = round2(
    normalizedItems.reduce((sum, item) => sum + item.amount, 0)
  );
  const appliedDiscount = Math.min(round2(Number(discount) || 0), subtotal);
  const taxableBase = round2(subtotal - appliedDiscount);
  const normalizedTaxRate = Number(taxRate) || 0;
  const taxAmount = round2((taxableBase * normalizedTaxRate) / 100);
  const total = round2(taxableBase + taxAmount);

  return {
    items: normalizedItems,
    subtotal,
    discount: appliedDiscount,
    taxableBase,
    taxAmount,
    total,
  };
}

function istToday() {
  return new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
}

function toDateString(val) {
  if (!val) return "";
  if (typeof val === "string") return val.slice(0, 10);
  if (val instanceof Date && !Number.isNaN(val.getTime())) {
    const y = val.getFullYear();
    const m = String(val.getMonth() + 1).padStart(2, "0");
    const d = String(val.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }
  return "";
}

function effectiveStatus(invoice = {}) {
  if (invoice.status === "paid") {
    return "paid";
  }

  if (invoice.status === "sent" && invoice.due_date) {
    const dueStr = toDateString(invoice.due_date);
    if (dueStr && dueStr < istToday()) {
      return "overdue";
    }
  }

  return invoice.status;
}

function serializeInvoice(row = {}, items = null) {
  const toNumber = (value) => (value == null ? 0 : Number(value));

  const serialized = {
    ...row,
    tax_rate: toNumber(row.tax_rate),
    discount: toNumber(row.discount),
    subtotal: toNumber(row.subtotal),
    tax_amount: toNumber(row.tax_amount),
    total: toNumber(row.total),
  };

  serialized.effective_status = effectiveStatus(serialized);

  if (Array.isArray(items)) {
    serialized.items = items.map((item) => ({
      ...item,
      quantity: toNumber(item.quantity),
      rate: toNumber(item.rate),
      amount: toNumber(item.amount),
    }));
  }

  return serialized;
}

module.exports = {
  round2,
  computeTotals,
  istToday,
  toDateString,
  effectiveStatus,
  serializeInvoice,
};
