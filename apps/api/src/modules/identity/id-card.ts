import { ApiError } from '../../common/http';

const checksumWeights = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
const checkDigits = '10X98765432';

export function requireAdultCard(card: string, now = new Date()): string {
  const canonical = card.toUpperCase();
  const checksum = checksumWeights.reduce(
    (sum, weight, index) => sum + weight * Number(canonical[index]),
    0,
  );
  if (checkDigits[checksum % 11] !== canonical[17]) throw new ApiError(40001, '证件号码无效');

  const year = Number(canonical.slice(6, 10));
  const month = Number(canonical.slice(10, 12));
  const day = Number(canonical.slice(12, 14));
  const birth = new Date(Date.UTC(year, month - 1, day));
  if (
    year < 1900 ||
    birth.getUTCFullYear() !== year ||
    birth.getUTCMonth() + 1 !== month ||
    birth.getUTCDate() !== day
  ) {
    throw new ApiError(40001, '证件出生日期无效');
  }

  const today = new Date(now.getTime() + 8 * 3600 * 1000);
  if (birth > today) throw new ApiError(40001, '证件出生日期无效');
  const years = today.getUTCFullYear() - year;
  const birthdayReached =
    today.getUTCMonth() + 1 > month ||
    (today.getUTCMonth() + 1 === month && today.getUTCDate() >= day);
  if (years < 18 || (years === 18 && !birthdayReached)) {
    throw new ApiError(40301, '未满 18 周岁，无法完成实名认证');
  }
  return canonical;
}
