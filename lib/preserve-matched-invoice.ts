type InvoiceIdentity = {
  category: string;
  invoiceNo: string | null;
  invoiceDate: string | null;
  differenceAmount: string | null;
  verificationStatus?: string;
};

function cents(value: string | null): bigint | null | undefined {
  if (value === null) return null;
  if (!/^-?\d+(?:\.\d{1,2})?$/.test(value.trim())) return undefined;
  const [integer, fraction = ""] = value.trim().replace("-", "").split(".");
  const amount = BigInt(integer) * 100n + BigInt(fraction.padEnd(2, "0"));
  return value.trim().startsWith("-") ? -amount : amount;
}

export function preserveMatchedInvoice(
  stored: InvoiceIdentity | undefined,
  next: InvoiceIdentity,
): boolean {
  if (!stored || stored.verificationStatus !== "matched" || stored.category !== next.category) return false;
  const nextAmount = cents(next.differenceAmount);
  return nextAmount !== undefined &&
    stored.invoiceNo === next.invoiceNo &&
    stored.invoiceDate === next.invoiceDate &&
    cents(stored.differenceAmount) === nextAmount;
}
