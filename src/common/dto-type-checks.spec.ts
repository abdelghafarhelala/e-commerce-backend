import 'reflect-metadata';
import { getMetadataStorage } from 'class-validator';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Phase 8, Step 5: NoSQL injection means sending an OBJECT where a value was
 * expected: `{ "email": { "$ne": null } }`. A type check (@IsString,
 * @IsEmail, @IsMongoId...) refuses objects with 400. So: every field of every
 * DTO must have one. A new DTO field without a type check fails this test.
 */

/** Validators that refuse an object like { "$ne": null }. */
const TYPE_CHECKS = new Set([
  'isString',
  'isEmail',
  'isMongoId',
  'isInt',
  'isNumber',
  'isPositive',
  'isBoolean',
  'isEnum',
  'isIn',
  'isDate',
  'isDateString',
  'isIso8601',
  'isTextMap', // our own: an object of text values only
  'isUUID',
  'isUrl',
  'matches',
  'isArray', // its items are then checked one by one (each: true)
  'nestedValidation', // @ValidateNested: the nested class has its own checks
]);

/** Every file under src/ in a dto/ folder. */
function dtoFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return dtoFiles(path);
    }
    const inDtoFolder = dir.split(/[\\/]/).includes('dto');
    return inDtoFolder && path.endsWith('.ts') && !path.endsWith('.spec.ts')
      ? [path]
      : [];
  });
}

/**
 * Fields kept on purpose WITHOUT a type check, and why. They never reach a
 * query: the service refuses them as soon as they're present.
 */
const ALLOWED_WITHOUT_TYPE_CHECK = [
  // Old image links (before Phase 7): any value -> 400 USE_IMAGE_IDS.
  /\.(image|images|coverImage)$/,
];

describe('every DTO field has a type check', () => {
  it('finds no field that would accept an object', async () => {
    const files = dtoFiles(join(__dirname, '..'));
    expect(files.length).toBeGreaterThan(20);
    for (const file of files) {
      await import(file);
    }

    const checksByField = new Map<string, Set<string>>();
    // class-validator keeps every decorator it has seen, for every class.
    const storage = getMetadataStorage() as unknown as {
      validationMetadatas: Map<
        unknown,
        {
          target: { name: string };
          propertyName: string;
          name?: string;
          type: string;
        }[]
      >;
    };
    for (const list of storage.validationMetadatas.values()) {
      for (const meta of list) {
        const field = `${meta.target.name}.${meta.propertyName}`;
        const checks = checksByField.get(field) ?? new Set<string>();
        checks.add(meta.name ?? meta.type);
        checksByField.set(field, checks);
      }
    }
    expect(checksByField.size).toBeGreaterThan(50);

    const unchecked = [...checksByField]
      .filter(([, checks]) => ![...checks].some((c) => TYPE_CHECKS.has(c)))
      .filter(
        ([field]) => !ALLOWED_WITHOUT_TYPE_CHECK.some((r) => r.test(field)),
      )
      .map(([field, checks]) => `${field} (only: ${[...checks].join(', ')})`);
    expect(unchecked).toEqual([]);
  });
});
