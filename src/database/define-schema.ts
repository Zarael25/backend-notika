import { Schema, SchemaDefinition } from 'mongoose';
import indexes from './indexes.json';

type Rule = (condition: unknown, path: string) => void;
type Validate = (document: Record<string, any>, requireRule: Rule) => void;

export function defineSchema(collection: string, fields: SchemaDefinition, validate?: Validate) {
  const schema = new Schema(fields, {
    collection, strict: 'throw', autoCreate: false, autoIndex: false, versionKey: false,
  });
  if (validate) {
    schema.pre('validate', function () {
      validate(this.toObject(), (condition, path) => {
        if (!condition) this.invalidate(path, 'Invalid document state');
      });
    });
  }
  for (const { collection: target, key, ...options } of indexes) {
    if (target === collection) {
      schema.index(Object.fromEntries(Object.keys(key).map(field => [field, 1 as const])), options);
    }
  }
  return schema;
}
