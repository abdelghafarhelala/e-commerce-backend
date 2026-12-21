import { Transform } from 'class-transformer';

/**
 * Trims a text field BEFORE it is validated, so "   " fails @MinLength(1)
 * with a 400 (instead of passing, being trimmed later, and failing in the
 * database with a 500). Phase 10, Step 1.
 */
export function Trim(): PropertyDecorator {
  return Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  );
}
