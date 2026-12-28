import { BadRequestException } from '@nestjs/common';
import { isEmail } from 'class-validator';
import { mobilePattern } from './schemas/user.schema';

type StudentInput = {
  identityNumber: string | number;
  displayName: string;
  hasSingleSurname?: boolean | string;
  active?: boolean | string;
  email?: string;
  mobilePhone?: string | number;
};

function cellText(value: unknown, field: string): string {
  if (value == null) return '';
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0)
    return String(value);
  throw new BadRequestException(field);
}

function mark(value: unknown, field: string, fallback: boolean): boolean {
  if (typeof value === 'boolean') return value;
  const text = cellText(value, field).toLowerCase();
  if (!text) return fallback;
  if (text === 'true' || text === 'false') return text === 'true';
  throw new BadRequestException(field);
}

// Defaults apply to new accounts only. Existing accounts require an explicit update.
export function prepareNewStudent(input: StudentInput) {
  const identityNumber = cellText(input.identityNumber, 'identityNumber');
  if (!identityNumber || identityNumber.length > 100) throw new BadRequestException('identityNumber');
  if (typeof input.displayName !== 'string' || !input.displayName.trim())
    throw new BadRequestException('displayName');
  const email = cellText(input.email, 'email');
  const mobilePhone = cellText(input.mobilePhone, 'mobilePhone');
  if (email && !isEmail(email)) throw new BadRequestException('email');
  if (mobilePhone && !mobilePattern.test(mobilePhone)) throw new BadRequestException('mobilePhone');
  return {
    account: {
      identityNumber,
      active: mark(input.active, 'active', true),
      profile: {
        displayName: input.displayName.trim(),
        hasSingleSurname: mark(input.hasSingleSurname, 'hasSingleSurname', false),
        ...(email ? { email } : {}),
        ...(mobilePhone ? { mobilePhone } : {}),
      },
    },
  };
}
