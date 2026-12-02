export function couponDiscount(amount: bigint, type: string, value: bigint) {
  if (value < 0n || (type === 'percent' && value > 10000n))
    throw new Error('Invalid coupon monetary value');
  const discount = type === 'fixed' ? value : (amount * value) / 10000n;
  return discount > amount ? amount : discount;
}
