/**
 * Development seed. Run with:  npm run seed
 *
 * - Deterministic: faker.seed(42) => everyone gets the same data.
 * - Idempotent: wipes the seeded collections first, so running it twice
 *   gives the same result.
 * - Refuses to run when NODE_ENV=production.
 *
 * See docs/phase-0-dev-environment.md (Step 5) for the problems this solves.
 */
import { faker } from '@faker-js/faker';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { getModelToken } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { AppModule } from '../app.module';
import { Attribute } from '../attributes/schemas/attribute.schema';
import { Category } from '../categories/schemas/category.schema';
import { DiscountType } from '../products/enums/discount-type.enum';
import { InventoryMovementType } from '../products/enums/inventory-movement-type.enum';
import { ProductStatus } from '../products/enums/product-status.enum';
import { InventoryMovement } from '../products/schemas/inventory-movement.schema';
import { ProductVariant } from '../products/schemas/product-variant.schema';
import { Product } from '../products/schemas/product.schema';
import { Gender } from '../users/enums/gender.enum';
import { Role } from '../users/enums/role.enum';
import { User } from '../users/schemas/user.schema';

const BATCH_SIZE = 500;
const NORMAL_USERS = 20;

const CATEGORY_TREE: Record<string, string[]> = {
  Electronics: ['Phones', 'Laptops', 'Headphones'],
  Fashion: ['Men', 'Women', 'Kids'],
  Shoes: ['Sneakers', 'Formal', 'Sandals'],
  Home: ['Kitchen', 'Furniture', 'Decor'],
  Beauty: ['Skincare', 'Makeup', 'Fragrance'],
  Sports: ['Fitness', 'Outdoor', 'Team Sports'],
  Books: ['Fiction', 'Business', 'Kids Books'],
  Toys: ['Educational', 'Games', 'Outdoor Toys'],
};

const COLORS = ['Black', 'White', 'Red', 'Blue', 'Green', 'Grey', 'Beige'];
const SIZES = ['XS', 'S', 'M', 'L', 'XL'];
const BRANDS = Array.from({ length: 25 }, () => faker.company.name());

const logger = new Logger('Seed');

function slugify(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** Money is an integer in minor units (piasters): 15050 = 150.50 EGP. */
function randomPrice(minPiasters: number, maxPiasters: number): number {
  return faker.number.int({ min: minPiasters, max: maxPiasters });
}

/** insertMany in chunks: one round trip per BATCH_SIZE docs, not per doc. */
async function insertInBatches<T>(
  model: Model<T>,
  docs: Record<string, unknown>[],
): Promise<void> {
  for (let i = 0; i < docs.length; i += BATCH_SIZE) {
    await model.insertMany(docs.slice(i, i + BATCH_SIZE), { ordered: false });
  }
}

async function bootstrap() {
  // Nest WITHOUT an HTTP server: we only need config + Mongoose models.
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error', 'warn'],
  });
  const config = app.get(ConfigService);

  if (config.get<string>('NODE_ENV') === 'production') {
    throw new Error('Refusing to seed when NODE_ENV=production');
  }

  const productCount = Number(config.get('SEED_PRODUCTS') ?? 1000);
  const adminEmail =
    config.get<string>('SEED_ADMIN_EMAIL') ?? 'admin@example.com';
  const adminPassword =
    config.get<string>('SEED_ADMIN_PASSWORD') ?? 'Admin12345';

  const userModel = app.get<Model<User>>(getModelToken(User.name));
  const attributeModel = app.get<Model<Attribute>>(
    getModelToken(Attribute.name),
  );
  const categoryModel = app.get<Model<Category>>(getModelToken(Category.name));
  const productModel = app.get<Model<Product>>(getModelToken(Product.name));
  const variantModel = app.get<Model<ProductVariant>>(
    getModelToken(ProductVariant.name),
  );
  const movementModel = app.get<Model<InventoryMovement>>(
    getModelToken(InventoryMovement.name),
  );

  faker.seed(42);
  const started = Date.now();

  // 1. Wipe: children before parents.
  console.log(`Wiping database "${userModel.db.name}"...`);
  await movementModel.deleteMany({});
  await variantModel.deleteMany({});
  await productModel.deleteMany({});
  await categoryModel.deleteMany({});
  await attributeModel.deleteMany({});
  await userModel.deleteMany({});

  // 2. Users. create() (not insertMany) so the pre('save') hook hashes passwords.
  const admin = await userModel.create({
    email: adminEmail,
    password: adminPassword,
    name: 'Admin',
    phone: '+201000000000',
    gender: Gender.Male,
    role: Role.Admin,
  });
  for (let i = 0; i < NORMAL_USERS; i++) {
    await userModel.create({
      email: `user${i + 1}@example.com`,
      password: 'User12345',
      name: faker.person.fullName(),
      phone: faker.phone.number({ style: 'international' }),
      gender: faker.helpers.enumValue(Gender),
      role: Role.User,
    });
  }

  // 3. Attributes (option keys on variants use these slugs).
  await attributeModel.insertMany([
    { name: 'Color', slug: 'color' },
    { name: 'Size', slug: 'size' },
  ]);

  // 4. Categories: parents first, so children can reference parent._id.
  const leafCategoryIds: Types.ObjectId[] = [];
  for (const [parentName, children] of Object.entries(CATEGORY_TREE)) {
    const parent = await categoryModel.create({
      name: parentName,
      slug: slugify(parentName),
      description: faker.commerce.productDescription(),
    });
    const created = await categoryModel.insertMany(
      children.map((name) => ({
        name,
        slug: slugify(`${parentName}-${name}`),
        parent: parent._id,
      })),
    );
    leafCategoryIds.push(...created.map((c) => c._id));
  }

  // 5. Products + variants + initial-stock movements.
  //    IDs are generated up front so we can link children without extra queries.
  const products: Record<string, unknown>[] = [];
  const variants: Record<string, unknown>[] = [];
  const movements: Record<string, unknown>[] = [];

  for (let i = 0; i < productCount; i++) {
    const productId = new Types.ObjectId();
    const name = faker.commerce.productName();
    // Suffix with the index: faker WILL repeat names => duplicate slug/SKU (E11000).
    const slug = `${slugify(name)}-${i + 1}`;
    const hasDiscount = faker.datatype.boolean({ probability: 0.2 });

    products.push({
      _id: productId,
      name,
      slug,
      description: faker.commerce.productDescription(),
      coverImage: faker.image.urlPicsumPhotos({ width: 600, height: 600 }),
      images: [],
      category: faker.helpers.arrayElement(leafCategoryIds),
      brand: faker.helpers.arrayElement(BRANDS),
      status: faker.helpers.weightedArrayElement([
        { weight: 8, value: ProductStatus.Published },
        { weight: 1, value: ProductStatus.Draft },
        { weight: 1, value: ProductStatus.Archived },
      ]),
      discountType: hasDiscount ? DiscountType.Percentage : null,
      discountValue: hasDiscount ? faker.number.int({ min: 5, max: 40 }) : null,
    });

    const basePrice = randomPrice(5_000, 500_000); // 50.00 - 5,000.00 EGP
    const colors = faker.helpers.arrayElements(COLORS, { min: 1, max: 2 });
    const sizes = faker.helpers.arrayElements(SIZES, { min: 1, max: 2 });
    let v = 0;
    for (const color of colors) {
      for (const size of sizes) {
        v += 1;
        const variantId = new Types.ObjectId();
        const stock = faker.number.int({ min: 0, max: 100 });
        variants.push({
          _id: variantId,
          product: productId,
          sku: `${slug.replace(/-/g, '_').toUpperCase()}_${v}`,
          options: { color: color.toLowerCase(), size },
          price: basePrice,
          stock,
          lowStockThreshold: 5,
          isActive: true,
          images: [],
          discountType: null,
          discountValue: null,
        });
        // The ledger must explain the stock: stock 20 => a +20 movement.
        if (stock > 0) {
          movements.push({
            variant: variantId,
            type: InventoryMovementType.Purchase,
            quantity: stock,
            balanceAfter: stock,
            reason: 'Seed initial stock',
            createdBy: admin._id,
          });
        }
      }
    }
  }

  await insertInBatches(productModel, products);
  await insertInBatches(variantModel, variants);
  await insertInBatches(movementModel, movements);

  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  console.log(
    `Done in ${seconds}s: 1 admin, ${NORMAL_USERS} users, 2 attributes, ` +
      `${leafCategoryIds.length + Object.keys(CATEGORY_TREE).length} categories, ` +
      `${products.length} products, ${variants.length} variants, ` +
      `${movements.length} inventory movements`,
  );
  console.log(`Admin login: ${adminEmail} (password from SEED_ADMIN_PASSWORD)`);

  await app.close();
}

bootstrap().catch((error) => {
  logger.error(error);
  process.exit(1);
});
