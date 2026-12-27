/**
 * Development seed. Run with:  npm run seed
 *
 * - Deterministic: faker.seed(42) => everyone gets the same data.
 * - Idempotent: wipes the seeded collections first, so running it twice
 *   gives the same result.
 * - Refuses to run when NODE_ENV=production, and on a database with orders,
 *   or with products or accounts it didn't make (seed-guard.ts).
 *
 * See docs/phase-0-dev-environment.md (Step 5) for the problems this solves.
 */
import { faker } from '@faker-js/faker';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Connection, Model, Types } from 'mongoose';
import { AppModule } from '../app.module';
import { STARTER_LISTS } from '../attributes/starter-lists';
import { Attribute } from '../attributes/schemas/attribute.schema';
import { Category } from '../categories/schemas/category.schema';
import { DiscountType } from '../products/enums/discount-type.enum';
import { discountFields } from '../products/discount';
import { InventoryMovementType } from '../products/enums/inventory-movement-type.enum';
import { brandKeyOf, productSearchTexts } from '../common/text/search-text';
import { ProductGender, Season } from '../products/enums/audience.enum';
import { ProductStatus } from '../products/enums/product-status.enum';
import {
  computeProductSummary,
  SummaryVariant,
} from '../products/product-summary';
import { InventoryMovement } from '../products/schemas/inventory-movement.schema';
import { ProductVariant } from '../products/schemas/product-variant.schema';
import { Product } from '../products/schemas/product.schema';
import { SEED_CATEGORIES } from './seed-categories';
import { Gender } from '../users/enums/gender.enum';
import { Role } from '../users/enums/role.enum';
import { Upload } from '../uploads/schemas/upload.schema';
import { User } from '../users/schemas/user.schema';
import { seedSampleImages } from './seed-images';
import { MigrationRunner } from './migration-runner';
import { MIGRATIONS } from './migrations';
import { assertSeedable, markAsSeeded } from './seed-guard';

const BATCH_SIZE = 500;
const NORMAL_USERS = 20;
/** Sample product pictures, shared by all products (Phase 7, Step 8). */
const PRODUCT_PICTURES = 12;

const COLORS = STARTER_LISTS.color.values;
const SIZES = STARTER_LISTS.size.values;
const BRANDS = Array.from({ length: 25 }, () => faker.company.name());

/**
 * Real shops are uneven: a few big brands own most of the catalog.
 * The first 5 brands get weight 10, the other 20 get weight 1
 * => the big 5 own about 70% of the products.
 */
const WEIGHTED_BRANDS = BRANDS.map((value, i) => ({
  value,
  weight: i < 5 ? 10 : 1,
}));

/** Products are created over the last 2 years (for "newest first"). */
const TWO_YEARS_MS = 2 * 365 * 24 * 60 * 60 * 1000;

/**
 * Faker never names a product "Mug", and never in Arabic. The bench searches
 * for "mug", and Step 6 needs Arabic names with letter variants, so a few
 * products get names from these lists.
 */
const MUG_NAMES = ['Ceramic Mug', 'Travel Mug', 'Coffee Mug', 'Blue Mug'];
const ARABIC_NAMES = [
  'أكواب سيراميك',
  'اكواب زجاج',
  'كوب قهوة',
  'قميص قطن',
  'حذاء رياضي',
  'سماعة لاسلكية',
  'مَكتبة خشب',
  'إبريق شاي',
];

/** Arabic names for the products that faker named in English. */
const NAMES_AR = [
  'بيجامة قطن دبدوب',
  'سلوبيت نجوم',
  'فستان ورد',
  'طقم خروج',
  'تيشيرت قطن',
  'بنطلون مريح',
  'كوتشي خفيف',
  'طاقية شتوي',
];
const SEASONS = Object.values(Season);

/** About 4% mugs, 10% Arabic names, the rest from faker. */
function productName(): string {
  const roll = faker.number.float({ min: 0, max: 1 });
  if (roll < 0.04) return faker.helpers.arrayElement(MUG_NAMES);
  if (roll < 0.14) return faker.helpers.arrayElement(ARABIC_NAMES);
  return faker.commerce.productName();
}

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

  const db = app.get<Connection>(getConnectionToken()).db!;
  await assertSeedable(db);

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
  const uploadModel = app.get<Model<Upload>>(getModelToken(Upload.name));

  faker.seed(42);
  const started = Date.now();

  // 1. Wipe: children before parents.
  // The products' ids are made now, so that the mark can name them.
  const productIds = Array.from(
    { length: productCount },
    () => new Types.ObjectId(),
  );
  await markAsSeeded(db, productIds);
  console.log(`Wiping database "${userModel.db.name}"...`);
  await movementModel.deleteMany({});
  await variantModel.deleteMany({});
  await productModel.deleteMany({});
  await categoryModel.deleteMany({});
  await attributeModel.deleteMany({});
  await userModel.deleteMany({});
  // The upload DOCUMENTS only. Files of real uploads stay in the bucket;
  // the sample pictures use fixed keys, so they are replaced, not added.
  await uploadModel.deleteMany({});

  // 2. Users. create() (not insertMany) so the pre('save') hook hashes passwords.
  const admin = await userModel.create({
    email: adminEmail,
    password: adminPassword,
    name: 'Admin',
    phone: '+201000000000',
    gender: Gender.Male,
    role: Role.Admin,
    emailVerifiedAt: new Date(),
  });
  for (let i = 0; i < NORMAL_USERS; i++) {
    await userModel.create({
      email: `user${i + 1}@example.com`,
      password: 'User12345',
      name: faker.person.fullName(),
      phone: faker.phone.number({ style: 'international' }),
      gender: faker.helpers.enumValue(Gender),
      role: Role.User,
      emailVerifiedAt: new Date(), // seeded users can check out right away
    });
  }

  // 3. Attributes (option keys on variants use these slugs).
  await attributeModel.insertMany([STARTER_LISTS.color, STARTER_LISTS.size]);

  // 3b. Sample pictures (Phase 7, Step 8), through the same path as an
  //     admin's upload: sharp → 3 WebP sizes → the bucket → `uploads`.
  console.log('Making sample pictures...');
  const productPictures = await seedSampleImages(app, {
    purpose: 'product-image',
    count: PRODUCT_PICTURES,
    uploadedBy: admin._id,
  });
  const categoryPictures = await seedSampleImages(app, {
    purpose: 'category-image',
    count: SEED_CATEGORIES.length,
    uploadedBy: admin._id,
  });
  /** One image, one owner: each picture belongs to the first that uses it. */
  const owners = new Map<string, { kind: string; id: Types.ObjectId }>();
  const own = (imageId: string, kind: string, id: Types.ObjectId) => {
    if (!owners.has(imageId)) owners.set(imageId, { kind, id });
  };

  // 4. Categories: parents first, so children can reference parent._id.
  const leafCategoryIds: Types.ObjectId[] = [];
  /** Things in Girls are for girls, in Boys for boys, the rest for both. */
  const genderOf = new Map<string, ProductGender>();
  for (const [p, { main, inside }] of SEED_CATEGORIES.entries()) {
    const [parentName, parentNameAr] = main;
    const picture = categoryPictures[p];
    const parent = await categoryModel.create({
      name: parentName,
      nameAr: parentNameAr,
      slug: slugify(parentName),
      description: faker.commerce.productDescription(),
      image: picture.item.medium,
      imageId: new Types.ObjectId(picture.id),
      imageSet: picture.item,
    });
    own(picture.id, 'category', parent._id);
    const created = await categoryModel.insertMany(
      inside.map(([name, nameAr]) => ({
        name,
        nameAr,
        slug: slugify(`${parentName}-${name}`),
        parent: parent._id,
      })),
    );
    leafCategoryIds.push(...created.map((c) => c._id));
    for (const { _id } of created) {
      genderOf.set(
        _id.toString(),
        parentName === 'Girls'
          ? ProductGender.Girl
          : parentName === 'Boys'
            ? ProductGender.Boy
            : ProductGender.Both,
      );
    }
  }

  // 5. Products + variants + initial-stock movements.
  //    IDs are generated up front so we can link children without extra queries.
  const products: Record<string, unknown>[] = [];
  const variants: Record<string, unknown>[] = [];
  const movements: Record<string, unknown>[] = [];

  for (let i = 0; i < productCount; i++) {
    const productId = productIds[i];
    const name = productName();
    // Suffix with the index: faker WILL repeat names => duplicate slug/SKU (E11000).
    // Arabic names slugify to "", so they fall back to "product".
    const slug = `${slugify(name) || 'product'}-${i + 1}`;
    const hasDiscount = faker.datatype.boolean({ probability: 0.2 });
    // Explicit dates: insertMany only fills createdAt when it is missing.
    const createdAt = new Date(
      Date.now() - faker.number.int({ min: 0, max: TWO_YEARS_MS }),
    );
    // ~8% of products are sold out (every variant at 0).
    const soldOut = faker.datatype.boolean({ probability: 0.08 });

    // Same order of faker calls as before Phase 7: description, then the
    // old picsum link. The link is no longer used, but removing the call
    // would change every random value after it, so every product (and
    // Phase 6 measured this exact data).
    const description = faker.commerce.productDescription();
    faker.image.urlPicsumPhotos({ width: 600, height: 600 });
    // The new fields (website, Step 1) make no faker call, for the same reason.
    const nameAr = /\p{Script=Arabic}/u.test(name)
      ? name
      : NAMES_AR[i % NAMES_AR.length];
    const product: Record<string, unknown> = {
      _id: productId,
      name,
      nameAr,
      // Same function the app uses on create / rename (Phase 6, Step 6).
      ...productSearchTexts(name, nameAr),
      slug,
      description,
      descriptionAr: 'قطن ناعم على بشرة الأطفال، ومريح في اللعب والنوم.',
      season: SEASONS[i % SEASONS.length],
      category: faker.helpers.arrayElement(leafCategoryIds),
      brand: faker.helpers.weightedArrayElement(WEIGHTED_BRANDS),
      status: faker.helpers.weightedArrayElement([
        { weight: 8, value: ProductStatus.Published },
        { weight: 1, value: ProductStatus.Draft },
        { weight: 1, value: ProductStatus.Archived },
      ]),
      ...discountFields(
        hasDiscount ? DiscountType.Percentage : null,
        hasDiscount ? faker.number.int({ min: 5, max: 40 }) : null,
      ),
      createdAt,
      updatedAt: createdAt,
    };
    // Same function the app uses (brandKeyOf). Set here, not above, so the
    // faker calls stay in the same order (same data as before).
    product.brandKey = brandKeyOf(product.brand as string);
    product.gender = genderOf.get(String(product.category));
    products.push(product);
    const productVariants: SummaryVariant[] = [];

    const basePrice = randomPrice(5_000, 500_000); // 50.00 - 5,000.00 EGP
    const colors = faker.helpers.arrayElements(COLORS, { min: 1, max: 2 });
    const sizes = faker.helpers.arrayElements(SIZES, { min: 1, max: 2 });
    // One picture for each color. Same fields the app writes for imageIds and
    // imageColors (products.service.ts).
    const pictures = colors.map(
      (_, c) => productPictures[(i + c) % productPictures.length],
    );
    for (const { id } of pictures) own(id, 'product', productId);
    Object.assign(product, {
      coverImage: pictures[0].item.medium,
      images: pictures.slice(1).map(({ item }) => item.medium),
      imageIds: pictures.map(({ id }) => new Types.ObjectId(id)),
      imageSet: pictures.map(({ item }) => item),
      imageColors: colors.map(({ key }, c) => ({
        imageId: new Types.ObjectId(pictures[c].id),
        colorKey: key,
      })),
    });
    let v = 0;
    for (const color of colors) {
      for (const size of sizes) {
        v += 1;
        const variantId = new Types.ObjectId();
        const stock = soldOut ? 0 : faker.number.int({ min: 0, max: 100 });
        // ~5% of variants have their own discount, ~5% are switched off.
        const variantDiscount = faker.datatype.boolean({ probability: 0.05 });
        const variant = {
          _id: variantId,
          product: productId,
          sku: `${slug.replace(/-/g, '_').toUpperCase()}_${v}`,
          // Same fields as pickOptions (variant-options.ts).
          sizeKey: size.key,
          colorKey: color.key,
          options: { color: color.name, size: size.name },
          // Bigger sizes cost a bit more: 0-10% on top of the base price.
          price:
            basePrice +
            faker.number.int({ min: 0, max: Math.floor(basePrice / 10) }),
          stock,
          lowStockThreshold: 5,
          isActive: faker.datatype.boolean({ probability: 0.95 }),
          images: [],
          ...discountFields(
            variantDiscount ? DiscountType.Percentage : null,
            variantDiscount ? faker.number.int({ min: 5, max: 30 }) : null,
          ),
          createdAt,
          updatedAt: createdAt,
        };
        variants.push(variant);
        productVariants.push(variant);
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
    // The variant summary (Phase 6, Step 5), computed by the same function
    // the app uses. insertMany skips ProductSummaryService, so we do it here.
    Object.assign(
      product,
      computeProductSummary(
        product as Parameters<typeof computeProductSummary>[0],
        productVariants,
      ),
    );
  }

  await insertInBatches(productModel, products);
  await insertInBatches(variantModel, variants);
  await insertInBatches(movementModel, movements);
  for (const [imageId, attachedTo] of owners) {
    await uploadModel.updateOne({ _id: imageId }, { attachedTo });
  }

  // A seeded database already has today's shape: every migration counts as
  // done, so `npm run migrate` won't run old ones on it (Phase 9, Step 0).
  await new MigrationRunner(userModel.db.db!, MIGRATIONS).markAllAsRun();

  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  console.log(
    `Done in ${seconds}s: 1 admin, ${NORMAL_USERS} users, 2 attributes, ` +
      `${leafCategoryIds.length + SEED_CATEGORIES.length} categories, ` +
      `${products.length} products, ${variants.length} variants, ` +
      `${movements.length} inventory movements, ` +
      `${productPictures.length + categoryPictures.length} sample pictures`,
  );
  console.log(`Admin login: ${adminEmail} (password from SEED_ADMIN_PASSWORD)`);

  await app.close();
}

bootstrap().catch((error) => {
  logger.error(error);
  process.exit(1);
});
