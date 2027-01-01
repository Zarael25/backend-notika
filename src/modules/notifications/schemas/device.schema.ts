import { defineSchema } from '../../../database/define-schema';
import { flag, choice, ref } from '../../../database/fields';

export const deviceSchema = defineSchema('devices', {userId:ref('users'),platform:choice('android','ios'),pushEnabled:flag,active:flag,
    registeredAt:Date, pushToken:{type:String,select:false}});
