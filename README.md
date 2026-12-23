# sequelize-zod

[![npm](https://img.shields.io/npm/v/sequelize-zod)](https://www.npmjs.com/package/sequelize-zod)
[![CI](https://github.com/mattiamalonni/sequelize-zod/actions/workflows/ci.yml/badge.svg)](https://github.com/mattiamalonni/sequelize-zod/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/npm/l/sequelize-zod)](LICENSE)

Validates and transforms the attributes of your [Sequelize](https://sequelize.org) models with [Zod](https://zod.dev), whichever way you save them, and infers their types.

```ts
import { DataTypes, Sequelize } from 'sequelize';
import { defineModel } from 'sequelize-zod';
import { z } from 'zod';

const sequelize = new Sequelize('sqlite::memory:');

const User = defineModel(sequelize, 'User', {
  email: { type: DataTypes.STRING, unique: true, schema: z.email().toLowerCase() },
  role: { type: DataTypes.STRING, schema: z.enum(['admin', 'guest']).default('guest') },
});

const user = await User.create({ email: 'ADA@example.com' });
user.email; // 'ada@example.com', a string
user.role; // 'guest', 'admin' | 'guest'

await User.create({ email: 'ada' }); // ValidationError: User.email: Invalid email address
```

## Installation

```sh
npm install sequelize-zod sequelize zod
```

It needs Sequelize 6, Zod 4 and Node.js 18 or later. It works with both `import` and `require`.

## With your own models

`defineModel` is optional. Call `sequelizeZod` once, before defining the models, and add a `schema` to the attributes of `sequelize.define` or `Model.init`:

```ts
import { sequelizeZod } from 'sequelize-zod';

sequelizeZod(sequelize);

class User extends Model<InferAttributes<User>, InferCreationAttributes<User>> {
  declare email: string;
}

User.init({ email: { type: DataTypes.STRING, schema: z.email() } }, { sequelize });
```

## What is validated

| Method                                    | Validated attributes |
| ----------------------------------------- | -------------------- |
| `create`, `findOrCreate`                  | All                  |
| `save` and `update` of an instance        | The changed ones     |
| `bulkCreate`                              | All                  |
| `Model.update`, `upsert`                  | The given ones       |
| `validate`                                | All                  |
| Anything with `hooks: false`, and raw SQL | None                 |

- `fields`, `skip` and `validate: false` work as for the validators of Sequelize. `bulkCreate` does not need `validate: true`: use `hooks: false` to skip the schemas.
- The attributes change only if all of them are valid.
- Schemas can be asynchronous.
- Expressions such as `sequelize.literal('count + 1')` are not validated.
- The other validators of Sequelize run after the schemas, on their results.

A schema receives the value that is in the instance. Sequelize has already converted a string to a date for `DataTypes.DATE`, so use `z.date()`.

A transform does not run again on its own result, for example when you save an instance twice. The exception are objects, such as the ones of `DataTypes.JSON` and dates, which can change in place: their transforms must accept their own results.

## Rules about several attributes

```ts
const Event = defineModel(
  sequelize,
  'Event',
  {
    start: { type: DataTypes.DATE, schema: z.date() },
    end: { type: DataTypes.DATE, schema: z.date().nullish() },
  },
  {
    modelSchema: z
      .object({ start: z.date(), end: z.date().nullish() })
      .refine(({ start, end }) => !end || start < end, {
        path: ['end'],
        error: 'It must follow the start',
      }),
  },
);
```

`modelSchema` runs after the schemas of the attributes, when one of its attributes is saved. It checks the values without changing them.

It does not run when some of the values are unknown: in `Model.update`, and if an `upsert` or the query of the instance did not include all of its attributes.

## Validating requests

`getSchema` creates an object schema from a model, so you do not have to write the same rules twice:

```ts
import { getSchema } from 'sequelize-zod';

const signUp = getSchema(User).pick({ email: true });

signUp.parse({ email: 'ada@example.com', role: 'admin' }); // { email: 'ada@example.com' }
```

It works with any library that accepts Zod, such as [express-zod-validations](https://github.com/mattiamalonni/express-zod-validations).

## Errors

They are the ones of Sequelize, so your code that handles them does not change. `bulkCreate` throws an `AggregateError` with one error for each wrong record.

```ts
import { ValidationError } from 'sequelize';

try {
  await User.create({ email: 'ada' });
} catch (error) {
  if (error instanceof ValidationError) {
    for (const { path, message, value, validatorName } of error.errors) {
      // 'email', 'User.email: Invalid email address', 'ada', 'invalid_format'
    }
  }
}
```

`path` includes the keys inside an object, such as `address.city`. `validatorKey` is always `zod`, and `validatorName` is the code of the issue. `value` is what was given, so do not send it to a log if it can be secret.

## Types

With `defineModel`:

- The instance has the types that the schemas return, and `create` accepts the ones that they receive.
- Attributes with `defaultValue` or `autoIncrement`, and the ones whose schema accepts `undefined`, are optional in `create`.
- `id`, `createdAt` and `updatedAt` are there, unless you define a primary key or set `timestamps: false`.
- Attributes without a schema are `unknown`.

`InferZodAttributes<typeof attributes>` and `InferZodCreationAttributes<typeof attributes>` return the same types without a model.

## With sequelize-bcrypt

[sequelize-bcrypt](https://github.com/mattiamalonni/sequelize-bcrypt) hashes the password after its schema has checked it:

```ts
const User = useBcrypt(
  defineModel(sequelize, 'User', {
    password: { type: DataTypes.STRING, schema: z.string().min(12).max(72) },
  }),
);
```

## Development

```sh
npm install
npm run check # formatting, lint, types and tests
npm run build
```

Publishing a GitHub release whose tag is the version in `package.json` publishes the package to npm.

## License

[MIT](LICENSE)
