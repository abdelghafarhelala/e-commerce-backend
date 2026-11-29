/**
 * Money is stored as an INTEGER number of minor units (piasters for EGP):
 * 15050 = 150.50 EGP. Floats can't represent most decimals exactly
 * (0.1 + 0.2 = 0.30000000000000004), so totals would drift.
 *
 * DTOs already check this with @IsInt(), but data also arrives through seed
 * scripts, migrations and the Mongo shell. The schema must protect itself.
 */
export const integerMinorUnits = {
  validator: (value: unknown) => value == null || Number.isInteger(value),
  message: (props: { path: string; value: unknown }) =>
    `${props.path} must be an integer amount in minor units (got ${String(props.value)})`,
};
