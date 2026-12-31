import { defineSchema } from '../../../database/define-schema';
import { flag, integer, ref, text, embedded } from '../../../database/fields';

const institutionId = ref('institutions');

const annual = {institutionId,academicYear:integer};

const destination=embedded({classId:ref('classes'),courseId:ref('courses'),subjectId:ref('subjects'),
  tabId:{type:Number,required:true,min:0,validate:Number.isSafeInteger},tabTitle:text});
export const periodSchema = defineSchema('periods', {...annual,
  sheetFileId:{...text,required:false},sheetFileName:{...text,required:false},
  sheetRevision:{...integer,required:false},sheetDestinations:{type:[destination],default:undefined},
  annualPractice:{...integer,required:false},annualExam:{...integer,required:false},
  limitsRevision:{...integer,required:false},assignmentRevision:{...integer,required:false},
  ordinal:{...integer,max:3},isCurrent:flag});
