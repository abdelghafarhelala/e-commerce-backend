import { registerDecorator, type ValidationOptions } from 'class-validator';

const MAX_ENTRIES = 20;
const MAX_KEY = 50;
const MAX_VALUE = 100;

/** A plain object of short text keys and text values: { "Color": "Red" }. */
export function isTextMap(value: unknown): boolean {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const entries = Object.entries(value);
  return (
    entries.length <= MAX_ENTRIES &&
    entries.every(
      ([key, text]) =>
        key.length > 0 &&
        key.length <= MAX_KEY &&
        // "$..." is an operator, "a.b" a path inside a document.
        !key.startsWith('$') &&
        !key.includes('.') &&
        typeof text === 'string' &&
        text.length > 0 &&
        text.length <= MAX_VALUE,
    )
  );
}

/**
 * For "free-form" objects such as variant options. @IsObject() alone accepts
 * anything inside ({ "color": { "$ne": 1 } }, { "color": 5 }), which then
 * crashed the SKU builder (`.trim()` on a number): a 500 instead of a 400.
 */
export function IsTextMap(options?: ValidationOptions): PropertyDecorator {
  return (target, propertyName) =>
    registerDecorator({
      name: 'isTextMap',
      target: target.constructor,
      propertyName: propertyName as string,
      options: {
        message: `$property must be an object of text values, like { "Color": "Red" } (at most ${MAX_ENTRIES})`,
        ...options,
      },
      validator: { validate: isTextMap },
    });
}
