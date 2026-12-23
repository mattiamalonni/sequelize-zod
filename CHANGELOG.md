# Changelog

## 2.0.0

### Changed

- **Breaking:** `bulkCreate` runs the schemas also without `validate: true` and `individualHooks: true`. Use `hooks: false` to skip them.
- **Breaking:** the errors have the same format as the ones of Sequelize: `type` is `Validation error`, `message` lists every error, `value` is the original value instead of the string `undefined`, and `validatorName` is the code of the issue.
- **Breaking:** a schema receives the value in the instance, and not the result of the `get` of its attribute.
- It works with Node.js 18 or later, instead of 24.

### Added

- `defineModel`, which infers the types of a model from its schemas.
- `modelSchema`, for the rules about several attributes.
- `getSchema`, which creates an object schema from a model.

### Fixed

- `Model.update` and `upsert` failed unless they received every attribute with a required schema.
- Updating an instance ran the transforms twice, and saving it again after an error ran them once more.
- `fields` and `skip` were ignored when creating an instance.
- `bulkCreate` with only `validate: true` did not run the schemas.
- The `set` of an attribute ran again on the result of its schema.
- Expressions such as `literal('count + 1')` were rejected.

## 1.0.1

- First version.
