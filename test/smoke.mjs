// Runs on the oldest supported version of Node.js, where the development tools do not work
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

import { DataTypes, Sequelize } from 'sequelize';
import { z } from 'zod';

import * as esm from '../dist/index.js';

const cjs = createRequire(import.meta.url)('../dist/index.cjs');

assert.deepEqual(new Set(Object.keys(cjs)), new Set(Object.keys(esm)));
for (const { defineModel } of [esm, cjs]) {
  const sequelize = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false });
  const User = defineModel(sequelize, 'User', {
    email: { type: DataTypes.STRING, schema: z.email().toLowerCase() },
  });
  await sequelize.sync();
  await User.bulkCreate([{ email: 'ADA@example.com' }]);
  assert.equal((await User.findOne()).email, 'ada@example.com');
  await assert.rejects(User.create({ email: 'x' }), { name: 'SequelizeValidationError' });
  await sequelize.close();
}
console.log(`OK on Node.js ${process.version}`);
