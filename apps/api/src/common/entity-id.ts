import { ValidateBy } from 'class-validator';

export function isEntityId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[1-9][0-9]{0,18}$/.test(value) &&
    BigInt(value) <= 9223372036854775807n
  );
}

export function IsEntityId() {
  return ValidateBy({
    name: 'isEntityId',
    validator: {
      validate: isEntityId,
      defaultMessage: () => '必须是有效的正整数编号',
    },
  });
}
