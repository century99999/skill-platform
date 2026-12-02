export function centsForResponse(value: string) {
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : value;
}
