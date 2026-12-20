/**
 * Tests write and delete files. Like the `_test` database rule, they may
 * only ever touch a bucket whose name ends in `-test`.
 */
export function assertTestBucket(bucket: string | undefined): void {
  if (!bucket?.endsWith('-test')) {
    throw new Error(`Refusing to run tests against bucket "${bucket}"`);
  }
}
