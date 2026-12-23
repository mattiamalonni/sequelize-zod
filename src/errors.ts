import type * as SequelizeModule from 'sequelize';
import SequelizeDefault, { type Model, type ValidationErrorItem } from 'sequelize';
import type { core } from 'zod';

// Node.js finds them as named exports only since Sequelize 6.12
export const errors: Pick<
  typeof SequelizeModule,
  'AggregateError' | 'BulkRecordError' | 'ValidationError' | 'ValidationErrorItem'
> = SequelizeDefault as never;

/** Finds the value that an issue is about. */
function getValue(value: unknown, path: readonly PropertyKey[]): unknown {
  let result = value;
  for (const key of path) result = (result as Record<PropertyKey, unknown> | undefined)?.[key];
  return result;
}

/** Converts an issue of Zod to an error of Sequelize. */
export function toErrorItem(
  issue: core.$ZodIssue,
  instance: Model,
  value: unknown,
  parents: readonly string[] = [],
): ValidationErrorItem {
  const path = [...parents, ...issue.path].map(String).join('.');
  const name = [instance.constructor.name, path].filter(Boolean).join('.');
  return new errors.ValidationErrorItem(
    `${name}: ${issue.message}`,
    'Validation error' as never,
    path || 'modelSchema',
    getValue(value, issue.path) as string,
    instance,
    'zod',
    issue.code,
    [],
  );
}
