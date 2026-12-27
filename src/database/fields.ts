import { Schema, SchemaDefinition } from 'mongoose';

export const text = {type:String, required:true, trim:true};
export const optionalText = {type:String, trim:true, minlength:1};
export const blockCode = { ...text, uppercase: true, maxlength: 64 };
export const optionalBlock = { ...blockCode, required: false, minlength: 1 };
export const flag = {type:Boolean, required:true};
export const date = {type:Date, required:true};
export const points = {type:Number, required:true, min:1, validate:Number.isFinite};
export const integer = {type:Number, required:true, min:1, validate:Number.isSafeInteger};
export const choice = (...values:string[]) => ({...text, enum:values});
export const ref = (name:string, required=true) => ({type:Schema.Types.ObjectId, ref:name, required});
export const id = {type:Schema.Types.ObjectId, required:true};
export const embedded = (fields:SchemaDefinition) => new Schema(fields,{_id:false, strict:'throw'});
export const distinct = (values:unknown[]) => new Set(values.map(String)).size === values.length;
export const list = (item:any, key?:string, min=1) => ({
  type:[item], default:undefined, required:true,
  validate: (items:any[]) => items.length >= min && items.every(x=>x!=null) &&
    distinct(items.map(x=>key ? x[key] : x)),
});
export const period = {classId:ref('classes'), periodId:ref('periods')};
export const versionList = list(embedded({gradeId:ref('grades'),version:integer}), 'gradeId');

