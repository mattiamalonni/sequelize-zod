import {
  AggregateError,
  DataTypes,
  Model,
  Sequelize,
  ValidationError,
  type InferAttributes,
  type InferCreationAttributes,
} from 'sequelize';
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { z } from 'zod';

import registerZod, { defineModel, getSchema, sequelizeZod } from '../src/index.ts';

let sequelize: Sequelize;

beforeEach(() => {
  sequelize = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false });
  sequelizeZod(sequelize);
});

afterEach(async () => {
  await sequelize.close();
});

/** Its transform is visible when it runs twice. */
const name = z
  .string()
  .min(2)
  .transform((value) => `${value}!`);

async function createUser() {
  const User = sequelize.define('User', {
    email: { type: DataTypes.STRING, unique: true },
    name: { type: DataTypes.STRING, field: 'full_name', schema: name },
    age: { type: DataTypes.INTEGER, schema: z.number().positive().optional() },
  });
  await sequelize.sync();
  const read = async () =>
    (await User.findAll({ order: ['id'] })).map((user) => user.get('name') as string);
  return { User, read };
}

const catchError = async (promise: Promise<unknown>) => {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(ValidationError);
  return error as ValidationError;
};

describe('every way of saving', () => {
  it('create, save and update', async () => {
    const { User, read } = await createUser();
    const user = await User.create({ name: 'ada' });
    await user.save();
    await user.update({ age: 3 });
    expect(await read()).toEqual(['ada!']);

    await user.update({ name: 'bob' });
    expect(await read()).toEqual(['bob!']);
    await catchError(user.update({ name: 'b' }));
    await catchError(User.create({ name: 'b' }));
    await catchError(User.create({}));
    expect(await read()).toEqual(['bob!']);
  });

  it('findOrCreate', async () => {
    const { User, read } = await createUser();
    await User.findOrCreate({ where: { email: 'a' }, defaults: { name: 'ada' } });
    expect(await read()).toEqual(['ada!']);
  });

  it.each([
    {},
    { validate: true },
    { individualHooks: true },
    { individualHooks: true, validate: true },
  ])('bulkCreate with %j', async (options) => {
    const { User, read } = await createUser();
    const [created] = await User.bulkCreate([{ name: 'ada' }], options);
    expect(created!.get('name')).toBe('ada!');
    await User.bulkCreate([{ name: 'bob' }], options);
    expect(await read()).toEqual(['ada!', 'bob!']);

    const error = await User.bulkCreate(
      [{ name: 'eve' }, { name: 'x' }, { name: 'ada', age: -1 }],
      options,
    ).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(AggregateError);
    expect((error as AggregateError).errors).toMatchObject([
      { name: 'SequelizeBulkRecordError', errors: { errors: [{ path: 'name' }] } },
      { name: 'SequelizeBulkRecordError', errors: { errors: [{ path: 'age' }] } },
    ]);
    expect(await read()).toEqual(['ada!', 'bob!']);
  });

  it('bulkCreate with fields and without hooks', async () => {
    const { User, read } = await createUser();
    await User.bulkCreate([{ name: 'ada', age: -1 }], { fields: ['name'] });
    await User.bulkCreate([{ name: 'x' }], { hooks: false });
    expect(await read()).toEqual(['ada!', 'x']);
  });

  it.each([{}, { individualHooks: true }])('Model.update with %j', async (options) => {
    const { User, read } = await createUser();
    await User.bulkCreate([{ name: 'ada' }, { name: 'bob' }]);
    // The attributes that are not given are not missing
    await User.update({ age: 3 }, { where: {}, ...options });
    await User.update(Object.freeze({ name: 'eve' }), { where: {}, ...options });
    expect(await read()).toEqual(['eve!', 'eve!']);
    await catchError(User.update({ name: 'x' }, { where: {}, ...options }));
    await catchError(User.update({ age: -3 }, { where: {}, ...options }));
    expect(await read()).toEqual(['eve!', 'eve!']);
  });

  it('upsert', async () => {
    const { User, read } = await createUser();
    await User.upsert({ email: 'a', name: 'ada' });
    await User.upsert({ email: 'a', name: 'bob' });
    expect(await read()).toEqual(['bob!']);
    await catchError(User.upsert({ email: 'a', name: 'x' }));
  });

  it('an associated model', async () => {
    const { User, read } = await createUser();
    const Team = sequelize.define('Team', { name: { type: DataTypes.STRING, schema: name } });
    Team.hasMany(User);
    await sequelize.sync({ force: true });
    const include = [User];
    await Team.create({ name: 'one', Users: [{ name: 'ada' }] }, { include });
    await Team.bulkCreate([{ name: 'two', Users: [{ name: 'bob' }] }], { include });
    expect(await read()).toEqual(['ada!', 'bob!']);
    await catchError(Team.create({ name: 'one', Users: [{ name: 'x' }] }, { include }));
  });

  it('a scope, a class and a model defined before', async () => {
    const other = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false });
    class Account extends Model<InferAttributes<Account>, InferCreationAttributes<Account>> {
      declare name: string;
    }
    Account.init({ name: { type: DataTypes.STRING, schema: name } }, { sequelize: other });
    registerZod(other);
    await other.sync();
    await Account.scope().bulkCreate([{ name: 'ada' }]);
    expect((await Account.findOne())!.name).toBe('ada!');
    await other.close();
  });
});

describe('transforms', () => {
  it('run once when the same values are validated again', async () => {
    const { User, read } = await createUser();
    await User.create({ email: 'a', name: 'ada' });
    const user = User.build({ email: 'a', name: 'bob' });
    await user.validate();
    await expect(user.save()).rejects.toThrow();
    user.set('email', 'b');
    await user.save();
    expect(await read()).toEqual(['ada!', 'bob!']);
  });

  it('do not call the setter of the attribute again', async () => {
    const Post = sequelize.define('Post', {
      slug: {
        type: DataTypes.STRING,
        schema: z.string().toLowerCase(),
        get(): string {
          return `/${this.getDataValue('slug') as string}`;
        },
        set(value: string) {
          this.setDataValue('slug', `post-${value}`);
        },
      },
    });
    await sequelize.sync();
    const post = await Post.create({ slug: 'A' });
    expect(post.getDataValue('slug')).toBe('post-a');
    await post.update({ slug: 'B' });
    await post.reload();
    expect(post.get('slug')).toBe('/post-b');
  });

  it('support defaults, coercion, null and asynchronous schemas', async () => {
    const Settings = sequelize.define('Settings', {
      theme: { type: DataTypes.STRING, schema: z.string().default('light') },
      retries: { type: DataTypes.INTEGER, schema: z.coerce.number().int() },
      note: { type: DataTypes.STRING, schema: z.string().nullable() },
      label: { type: DataTypes.STRING, schema: z.string().optional() },
      at: { type: DataTypes.DATE, schema: z.date() },
      token: { type: DataTypes.STRING, schema: z.string().transform(async (v) => `${v}?`) },
    });
    await sequelize.sync();
    // Sequelize converts the string to a date before the schema
    const values = { retries: '2', note: null, token: 'a', at: '2026-01-02T03:04:05.000Z' };
    const settings = await Settings.create(values);
    expect(settings.get()).toMatchObject({
      theme: 'light',
      retries: 2,
      note: null,
      token: 'a?',
      at: new Date(values.at),
    });
    expect(settings.get('label')).toBeUndefined();
  });

  it('change nothing if another attribute is not valid', async () => {
    const { User } = await createUser();
    const user = User.build({ name: 'ada', age: -1 });
    await catchError(user.validate());
    expect(user.get('name')).toBe('ada');
    user.set('age', 1);
    await user.validate();
    expect(user.get('name')).toBe('ada!');
  });

  it('check an object again, because it can change in place', async () => {
    const Post = sequelize.define('Post', {
      meta: { type: DataTypes.JSON, schema: z.object({ tags: z.array(z.string()).max(1) }) },
    });
    await sequelize.sync();
    const post = await Post.create({ meta: { tags: ['a'] } });
    (post.get('meta') as { tags: string[] }).tags.push('b');
    const error = await catchError(post.validate());
    expect(error.errors[0]).toMatchObject({ path: 'meta.tags', value: ['a', 'b'] });
  });
});

describe('what is validated', () => {
  it('follows fields and skip', async () => {
    const { User } = await createUser();
    const user = await User.create({ name: 'ada' });
    user.dataValues.age = -1;
    await user.validate({ fields: ['name'] });
    await user.validate({ skip: ['age'] });
    await catchError(user.validate());
    await User.create({ name: 'x' }, { validate: false });
    await User.create({ name: 'x' }, { fields: ['email'] });
  });

  it('is not an expression or a generated value', async () => {
    const Counter = sequelize.define('Counter', {
      id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true, schema: z.number() },
      count: { type: DataTypes.INTEGER, schema: z.number() },
    });
    await sequelize.sync();
    const counter = await Counter.create({ count: 1 });
    await Counter.update({ count: sequelize.literal('count + 1') }, { where: {} });
    await counter.reload();
    expect(counter.get()).toMatchObject({ id: 1, count: 2 });
  });
});

describe('errors', () => {
  it('are the ones of Sequelize', async () => {
    const User = sequelize.define('User', {
      name: { type: DataTypes.STRING, schema: z.string().min(3) },
      address: { type: DataTypes.JSON, schema: z.object({ city: z.string('No city') }) },
    });
    const error = await catchError(User.create({ name: 'x', address: { city: 1 } }));
    expect(error.errors).toMatchObject([
      {
        path: 'name',
        value: 'x',
        type: 'Validation error',
        origin: 'FUNCTION',
        validatorKey: 'zod',
        validatorName: 'too_small',
      },
      { path: 'address.city', value: 1, message: 'User.address.city: No city' },
    ]);
    expect(error.message).toContain('User.name: ');
    expect(error.message).toContain('User.address.city: No city');
    expect(error.get('name')).toHaveLength(1);
  });

  it('do not hide the ones of a schema', async () => {
    const User = sequelize.define('User', {
      name: {
        type: DataTypes.STRING,
        schema: z.string().transform((): string => {
          throw new Error('Unexpected');
        }),
      },
    });
    await sequelize.sync();
    await expect(User.create({ name: 'x' })).rejects.toThrow('Unexpected');
    await expect(User.bulkCreate([{ name: 'x' }])).rejects.toThrow('Unexpected');
  });

  it('need Sequelize', () => {
    expect(() => sequelizeZod(undefined as never)).toThrow(TypeError);
  });

  it('come once, when the hooks are registered again', async () => {
    const refine = vi.fn<() => boolean>(() => true);
    sequelizeZod(sequelize);
    const User = sequelize.define('User', {
      name: { type: DataTypes.STRING, schema: z.string().refine(refine) },
    });
    await sequelize.sync();
    await User.create({ name: 'x' });
    await User.bulkCreate([{ name: 'x' }]);
    expect(refine).toHaveBeenCalledTimes(2);
  });
});

const createEvent = async () => {
  const Event = sequelize.define(
    'Event',
    {
      title: { type: DataTypes.STRING },
      start: { type: DataTypes.INTEGER, schema: z.coerce.number() },
      end: { type: DataTypes.INTEGER, schema: z.number().nullish() },
    },
    {
      modelSchema: z
        .strictObject({ start: z.number(), end: z.number().nullish() })
        .refine(({ start, end }) => !end || start < end, {
          path: ['end'],
          error: 'It must follow the start',
        }),
    },
  );
  await sequelize.sync();
  return Event;
};

describe('modelSchema', () => {
  it('checks several attributes', async () => {
    const Event = await createEvent();
    const event = await Event.create({ start: '1', end: 2 });
    const error = await catchError(event.update({ start: 3 }));
    expect(error.errors).toMatchObject([
      { path: 'end', value: 2, message: 'Event.end: It must follow the start' },
    ]);
    await catchError(Event.create({ start: 3, end: 2 }));
    await expect(Event.bulkCreate([{ start: 3, end: 2 }])).rejects.toBeInstanceOf(AggregateError);
    await catchError(Event.upsert({ start: 3, end: 2 }));
    expect(await Event.count()).toBe(1);
  });

  it('also checks an instance with a missing optional value', async () => {
    const Event = sequelize.define(
      'Event',
      { start: DataTypes.INTEGER, end: DataTypes.INTEGER },
      {
        modelSchema: z
          .object({ start: z.number(), end: z.number().nullish() })
          .refine(({ start, end }) => end || start < 10),
      },
    );
    await sequelize.sync();
    const event = await Event.create({ start: 1 });
    const error = await catchError(event.update({ start: 10 }));
    expect(error.errors).toMatchObject([{ path: 'modelSchema' }]);
  });

  it('does not run without the values that it needs', async () => {
    const Event = await createEvent();
    const { id } = (await Event.create({ title: 'a', start: 1, end: 2 })).get() as { id: number };
    await Event.update({ start: 0 }, { where: {} });
    const partial = (await Event.findOne({ attributes: ['id', 'start'] }))!;
    await partial.update({ start: 1 });
    await Event.upsert({ id, start: 1 });
    await (await Event.findOne())!.update({ title: 'b' });
    await catchError((await Event.findOne())!.update({ start: 5 }));
  });
});

describe('types', () => {
  it('come from the schemas', async () => {
    const User = defineModel(sequelize, 'User', {
      email: { type: DataTypes.STRING, schema: z.email() },
      role: { type: DataTypes.STRING, schema: z.enum(['admin', 'guest']).default('guest') },
      age: { type: DataTypes.INTEGER, schema: z.coerce.number<string>().nullish() },
      score: { type: DataTypes.INTEGER, defaultValue: 0 },
    });
    await sequelize.sync();
    const user = await User.create({ email: 'ada@example.com', age: '3' });
    expect(user).toMatchObject({ role: 'guest', age: 3, score: 0 });
    expectTypeOf(user.id).toEqualTypeOf<number>();
    expectTypeOf(user.role).toEqualTypeOf<'admin' | 'guest'>();
    expectTypeOf(user.age).toEqualTypeOf<number | null | undefined>();
    expectTypeOf(user.score).toEqualTypeOf<unknown>();
    expectTypeOf(user.createdAt).toEqualTypeOf<Date>();
    expectTypeOf(user.get('email')).toEqualTypeOf<string>();
    await user.update({ role: 'admin' });
    expect(await User.findOne({ where: { role: 'admin' } })).not.toBeNull();

    // @ts-expect-error -- the email is required
    await catchError(User.create({ role: 'admin' }));
    // @ts-expect-error -- it is not one of the roles
    await catchError(User.create({ email: 'ada@example.com', role: 'other' }));
  });

  it('follow the options of the model', () => {
    const Tag = defineModel(
      sequelize,
      'Tag',
      { slug: { type: DataTypes.STRING, primaryKey: true, schema: z.string() } },
      { timestamps: false },
    );
    type Values = InstanceType<typeof Tag>['_attributes'];
    expectTypeOf<Values>().toEqualTypeOf<{ slug: string }>();
    // @ts-expect-error -- the slug is required
    expect(() => Tag.build({})).not.toThrow();
  });

  it('are in the schema of the model', () => {
    const User = defineModel(sequelize, 'User', {
      email: { type: DataTypes.STRING, schema: z.email() },
      age: { type: DataTypes.INTEGER, schema: z.number().optional() },
      note: { type: DataTypes.STRING },
    });
    const schema = getSchema(User);
    expectTypeOf<z.infer<typeof schema>>().toEqualTypeOf<{
      email: string;
      age?: number | undefined;
    }>();
    expect(Object.keys(schema.shape)).toEqual(['email', 'age']);
    const email = getSchema(User).pick({ email: true });
    expect(email.safeParse({ email: 'x' }).success).toBe(false);
    expect(email.parse({ email: 'ada@example.com', admin: true })).toEqual({
      email: 'ada@example.com',
    });

    const Post = sequelize.define('Post', { title: { type: DataTypes.STRING, schema: name } });
    expect(getSchema(Post).parse({ title: 'ab' })).toEqual({ title: 'ab!' });
  });
});
