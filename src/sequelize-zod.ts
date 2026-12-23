import SequelizeDefault, {
  type BulkRecordError,
  type CreateOptions,
  type Model,
  type ModelStatic,
  type Sequelize,
  type ValidationErrorItem,
} from 'sequelize';
import { object, type ZodObject, type ZodType } from 'zod';

import { errors, toErrorItem } from './errors.ts';
import type { ModelOptions, ModelSchema, ZodAttributes, ZodModelStatic } from './types.ts';

const HOOK = 'sequelizeZod';
/** Marks the options of `bulkCreate` when the schemas have already run. */
const PARSED = Symbol(HOOK);

/** What the hooks receive, besides the types of Sequelize. */
interface HookOptions {
  instance?: Model;
  skip?: string[];
  type?: string;
  [PARSED]?: boolean;
}

const registered = new WeakSet<Sequelize>();

// What the schemas returned for each instance. Sequelize can validate the same values many times, for
// example when saving fails and is tried again, and a transform must not run on its own result
const results = new WeakMap<Model, Map<string, unknown>>();

const isPrimitive = (value: unknown): boolean => value === null || typeof value !== 'object';

/** Whether it is an expression such as `literal('count + 1')`, whose value only the database knows. */
const isExpression = (value: unknown): boolean =>
  value instanceof
  (SequelizeDefault as unknown as { Utils: { SequelizeMethod: new () => object } }).Utils
    .SequelizeMethod;

const getModel = (instance: Model): ModelStatic<Model> =>
  instance.constructor as ModelStatic<Model>;

/** Saves a value as Sequelize does, but without the setter of the attribute, which has already run. */
function setValue(instance: Model, name: string, value: unknown): void {
  if (Object.is(instance.getDataValue(name), value)) return;
  if (getModel(instance).rawAttributes[name]?.set) instance.setDataValue(name, value);
  else instance.set(name, value);
}

/** Runs the schemas of the attributes, and changes the values only if they are all valid. */
async function parseAttributes(
  instance: Model,
  skip: ReadonlySet<string>,
): Promise<ValidationErrorItem[]> {
  const known = results.get(instance);
  const parsed: [name: string, value: unknown][] = [];
  const items: ValidationErrorItem[][] = await Promise.all(
    Object.entries(getModel(instance).rawAttributes).map(async ([name, attribute]) => {
      const { schema } = attribute;
      if (!schema || skip.has(name)) return [];

      const value: unknown = instance.getDataValue(name);
      const isGenerated = attribute.autoIncrement && (value === undefined || value === null);
      const isResult = known?.has(name) && isPrimitive(value) && Object.is(known.get(name), value);
      if (isGenerated || isResult || isExpression(value)) return [];

      const result = await schema.safeParseAsync(value);
      if (!result.success) {
        return result.error.issues.map((issue) => toErrorItem(issue, instance, value, [name]));
      }
      parsed.push([name, result.data]);
      return [];
    }),
  );

  const failures = items.flat();
  if (failures.length === 0 && parsed.length > 0) {
    const values = known ?? new Map<string, unknown>();
    for (const [name, value] of parsed) {
      setValue(instance, name, value);
      values.set(name, instance.getDataValue(name));
    }
    results.set(instance, values);
  }
  return failures;
}

/** Which values an instance has: all of them, the ones given to `upsert`, or to `Model.update`. */
type Values = 'all' | 'given' | 'update';

/** Runs the schema of the model, if the values that it needs are there. */
async function checkModel(
  instance: Model,
  skip: ReadonlySet<string>,
  given: Values,
): Promise<ValidationErrorItem[]> {
  const { options, rawAttributes } = getModel(instance);
  const schema = options.modelSchema;
  if (!schema || given === 'update') return [];

  const shape = (schema as Partial<ZodObject>).shape as Record<string, ZodType> | undefined;
  const names = Object.keys(rawAttributes).filter((name) => !shape || name in shape);
  const values = Object.fromEntries(names.map((name) => [name, instance.getDataValue(name)]));
  if (names.every((name) => skip.has(name)) || Object.values(values).some(isExpression)) return [];

  // A query can load only some of the attributes. The others are undefined, and not null
  const { _options: origin } = instance as unknown as { _options?: { isNewRecord?: boolean } };
  const isComplete = given === 'all' && (instance.isNewRecord || origin?.isNewRecord);
  if (!isComplete && names.some((name) => values[name] === undefined)) return [];

  const result = await schema.safeParseAsync(values);
  return result.success ? [] : result.error.issues.map((i) => toErrorItem(i, instance, values));
}

async function parse(
  instance: Model,
  skipped: readonly string[],
  given: Values = 'all',
): Promise<void> {
  const skip = new Set(skipped);
  const items = await parseAttributes(instance, skip);
  if (items.length === 0) items.push(...(await checkModel(instance, skip, given)));
  // Without a message, Sequelize creates it from the items
  if (items.length > 0) throw new errors.ValidationError('', items);
}

async function parseAll(instances: readonly Model[], options: CreateOptions): Promise<void> {
  const failures: BulkRecordError[] = [];
  await Promise.all(
    instances.map(async (instance) => {
      const { fields } = options;
      const names = Object.keys(getModel(instance).rawAttributes);
      const skip = fields ? names.filter((name) => !fields.includes(name)) : [];
      try {
        await parse(instance, skip);
      } catch (error) {
        if (!(error instanceof errors.ValidationError)) throw error;
        failures.push(new errors.BulkRecordError(error, instance as never));
      }
    }),
  );
  if (failures.length > 0) throw new errors.AggregateError(failures);
  (options as HookOptions)[PARSED] = true;
}

/** On the model and not on Sequelize, to run before the hooks added later, such as the ones of sequelize-bcrypt. */
function addBulkHook(model: ModelStatic<Model>): void {
  model.removeHook('beforeBulkCreate', HOOK);
  model.addHook('beforeBulkCreate', HOOK, parseAll);
}

/**
 * Runs the `schema` of the attributes, and the `modelSchema` of the models, before saving. Call it
 * before defining the models.
 *
 * @example
 *   sequelizeZod(sequelize);
 *   const User = sequelize.define('User', {
 *     email: { type: DataTypes.STRING, schema: z.email() },
 *   });
 */
export function sequelizeZod(sequelize: Sequelize): void {
  if (!sequelize) throw new TypeError('The required sequelize instance option is missing');
  if (registered.has(sequelize)) return;
  registered.add(sequelize);

  sequelize.addHook('beforeValidate', HOOK, async (instance: Model, options: unknown) => {
    const { instance: upserted, skip = [], type, [PARSED]: isParsed } = options as HookOptions;
    if (isParsed) return;
    const given = upserted === instance ? 'given' : 'all';
    await parse(instance, skip, type === 'BULKUPDATE' ? 'update' : given);
  });
  for (const model of Object.values(sequelize.models)) addBulkHook(model);
  sequelize.addHook('afterDefine', HOOK, (model: unknown) =>
    addBulkHook(model as ModelStatic<Model>),
  );
}

/**
 * Defines a model whose types come from the schemas of its attributes.
 *
 * @example
 *   const User = defineModel(sequelize, 'User', {
 *     email: { type: DataTypes.STRING, schema: z.email() },
 *   });
 *   const user = await User.create({ email: 'ada@example.com' });
 *   user.email; // string
 */
export function defineModel<
  const Attributes extends ZodAttributes,
  const Options extends ModelOptions = ModelOptions,
>(
  sequelize: Sequelize,
  name: string,
  attributes: Attributes,
  options?: Options,
): ZodModelStatic<Attributes, Options> {
  sequelizeZod(sequelize);
  return sequelize.define(name, attributes, options) as never;
}

/**
 * Creates an object schema from the ones of the attributes, for example to validate a request.
 *
 * @example
 *   const body = getSchema(User).pick({ email: true });
 */
export function getSchema<Static extends ModelStatic<Model>>(model: Static): ModelSchema<Static> {
  const shape: Record<string, ZodType> = {};
  for (const [name, { schema }] of Object.entries(model.rawAttributes)) {
    if (schema) shape[name] = schema;
  }
  return object(shape) as unknown as ModelSchema<Static>;
}
