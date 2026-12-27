import type { INestApplicationContext } from '@nestjs/common';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import type { Connection, Model } from 'mongoose';
import { Attribute } from '../attributes/schemas/attribute.schema';
import { STARTER_LISTS } from '../attributes/starter-lists';
import { Category } from '../categories/schemas/category.schema';
import { Gender } from '../users/enums/gender.enum';
import { Role } from '../users/enums/role.enum';
import { User } from '../users/schemas/user.schema';
import { MigrationRunner } from './migration-runner';
import { MIGRATIONS } from './migrations';
import { SEED_CATEGORIES } from './seed-categories';

/** Clothes and what goes with them; the sample shop sells more. */
const NOT_SOLD = ['Toys', 'Baby Essentials'];
export const SHOP_CATEGORIES = SEED_CATEGORIES.filter(
  ({ main: [name] }) => !NOT_SOLD.includes(name),
);

const slugify = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

/**
 * What a new shop needs before its first product: one admin, the categories,
 * the lists of sizes and colors. No products and no invented people. It only
 * adds, and only to a database without a shop in it.
 */
export async function prepareShop(
  app: INestApplicationContext,
  admin: { email: string; password: string },
): Promise<void> {
  const db = app.get<Connection>(getConnectionToken()).db!;
  for (const name of ['orders', 'products', 'categories', 'users']) {
    if (await db.collection(name).countDocuments({}, { limit: 1 })) {
      throw new Error(
        `"${db.databaseName}" is not empty: it has ${name}. Nothing was changed.`,
      );
    }
  }
  const model = <T>(name: string) => app.get<Model<T>>(getModelToken(name));

  // A server that already started here may have made these lists.
  for (const list of [STARTER_LISTS.color, STARTER_LISTS.size]) {
    const attributes = model<Attribute>(Attribute.name);
    if (!(await attributes.exists({ kind: list.kind }))) {
      await attributes.create(list);
    }
  }
  const categories = model<Category>(Category.name);
  for (const { main, inside } of SHOP_CATEGORIES) {
    const [name, nameAr] = main;
    const parent = await categories.create({
      name,
      nameAr,
      slug: slugify(name),
    });
    await categories.insertMany(
      inside.map(([childName, childNameAr]) => ({
        name: childName,
        nameAr: childNameAr,
        slug: slugify(`${name}-${childName}`),
        parent: parent._id,
      })),
    );
  }
  // Last: without an admin, a run that stopped half-way is easy to notice.
  // create(), so that the password is hashed.
  await model<User>(User.name).create({
    ...admin,
    name: 'Admin',
    gender: Gender.Male,
    role: Role.Admin,
    emailVerifiedAt: new Date(),
  });
  // A new database has today's shape: no old change is left to do.
  await new MigrationRunner(db, MIGRATIONS).markAllAsRun();
}
