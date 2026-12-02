export function centsForResponse(value: string) {
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : value;
}

export function basisPoints(rate: unknown) {
  const parts = /^(0|1)(?:\.([0-9]{1,4}))?$/.exec(String(rate));
  if (!parts) throw new Error('Invalid configured money rate');
  const value = BigInt(parts[1]) * 10000n + BigInt((parts[2] ?? '').padEnd(4, '0'));
  if (value > 10000n) throw new Error('Configured money rate exceeds 100 percent');
  return value;
}

export function configInteger(value: unknown, fallback?: number) {
  if (value === undefined && fallback !== undefined) return fallback;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error('Invalid configured integer');
  }
  return value;
}
