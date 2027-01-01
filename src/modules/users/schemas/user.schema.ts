import { isEmail } from 'class-validator';
import { defineSchema } from '../../../database/define-schema';
import { integer, text, optionalText, flag, choice, embedded, date, ref } from '../../../database/fields';

const systemRole = { type: String, enum: ['owner', 'assistant'] };

export const mobilePattern = /^\+?[0-9]{7,15}$/;
const profile = {
  displayName: text,
  hasSingleSurname: {type:Boolean},
  firstName: optionalText,
  paternalSurname: optionalText,
  maternalSurname: optionalText,
  mobilePhone: { ...optionalText, match: mobilePattern, select: false },
  email: { ...optionalText, validate: (value: string) => isEmail(value), select: false },
};

export const userSchema = defineSchema('users', {profile,preferences:{theme:choice('system','light','dark')},active:flag,
    studentRevision:{...integer,required:false},
    systemRole, username:optionalText, studentCode:{...optionalText,immutable:true,match:/^EST-\d+$/},
    identityNumber:optionalText,classroomUserId:optionalText,passwordHash:{type:String,select:false},
    session:{select:false,type:embedded({
      tokenHash:text, transport:choice('cookie','bearer'),
      refreshHash:optionalText, previousRefreshHash:optionalText, refreshExpiresAt:Date,
      channel:choice('web','mobile'), pushDeviceId:ref('devices',false), systemRole, membershipId:ref('memberships', false), expiresAt:date,
    })}}, (d, requireRule) => {
  if (d.systemRole) requireRule(d.username && !d.studentCode, 'systemRole');
  if (d.session) {
    const web = d.session.channel === 'web';
    requireRule(web ? d.session.transport === 'cookie' && !d.session.refreshHash && !d.session.refreshExpiresAt
      : d.session.transport === 'bearer' && d.session.refreshHash && d.session.refreshExpiresAt >= d.session.expiresAt, 'session');
    requireRule(web
      ? d.systemRole && d.session.systemRole === d.systemRole && !d.session.membershipId
      : !d.systemRole && !d.session.systemRole && d.session.membershipId, 'session');
  }
  requireRule(d.username || (d.identityNumber && d.studentCode),'profile');
});
