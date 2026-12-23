/**
 * "Do the website's filters need new indexes?" (the website, Step 2)
 *
 * Fills a throwaway database with 100,000 made-up products, asks the app's
 * own services for lists and for filter numbers, and prints how MongoDB
 * answered: first without an index for them, then with each candidate.
 * At the end it deletes the database.
 *
 *   npm run bench:filters
 *
 *   BENCH_PART=sort npm run bench:filters   # the lists sorted by price
 *
 * Settings: BENCH_PRODUCTS (default 100000), BENCH_RUNS (default 9),
 *           BENCH_OUT=bench/results/filters.json to save the rows.
 *
 * It needs the local MongoDB and Redis (npm run db:up), and never reads or
 * writes another database: the name below is fixed and ends in "_test".
 * No variants are stored, so the times are of the filters only.
 */
import './filters-env';
import { writeFile } from 'node:fs/promises';
import { NestFactory } from '@nestjs/core';
import { getConnectionToken } from '@nestjs/mongoose';
import type Redis from 'ioredis';
import { type Connection, Types } from 'mongoose';
import { AppModule } from '../src/app.module';
import { STARTER_LISTS } from '../src/attributes/starter-lists';
import { CACHE_REDIS } from '../src/cache/cache.constants';
import { computeProductSummary } from '../src/products/product-summary';
import {
  ProductsService,
  type StorefrontListQuery,
} from '../src/products/products.service';
import { StoreFiltersService } from '../src/products/store-filters.service';
import { encodePriceCursor, StoreSort } from '../src/products/store-sort';

const PRODUCTS = Number(process.env.BENCH_PRODUCTS ?? 100_000);
const RUNS = Number(process.env.BENCH_RUNS ?? 9);
const SORT = process.env.BENCH_PART === 'sort';
const TAIL = { createdAt: -1, _id: -1 } as const;
const SORT_CANDIDATES: [string, Record<string, 1 | -1>][] = [
  ['price', { status: 1, minPrice: 1, _id: -1 }],
  ['category+price', { status: 1, category: 1, minPrice: 1, _id: -1 }],
];
const CANDIDATES: [string, Record<string, 1 | -1>][] = [
  ['size', { status: 1, 'choices.sizeKey': 1, ...TAIL }],
  ['color', { status: 1, 'choices.colorKey': 1, ...TAIL }],
  [
    'size+color+stock',
    {
      status: 1,
      'choices.sizeKey': 1,
      'choices.colorKey': 1,
      'choices.inStock': 1,
      ...TAIL,
    },
  ],
];

async function main() {
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error'],
  });
  const connection = app.get<Connection>(getConnectionToken());
  const db = connection.db!;
  if (db.databaseName !== 'filters_bench_test') {
    throw new Error(`Refusing to run on "${db.databaseName}"`);
  }
  try {
    await db.dropDatabase();
    for (const model of Object.values(connection.models)) {
      await model.createIndexes();
    }
    const products = db.collection('products');
    // The ones this bench led to: out, so the first round is the "before".
    const names = Object.keys(await products.indexInformation());
    for (const led of SORT
      ? ['status_1_minPrice_1__id_-1']
      : ['status_1_choices.sizeKey_1_createdAt_-1__id_-1']) {
      if (names.includes(led)) await products.dropIndex(led);
    }

    // ---- 1. The shop. A small generator with a fixed start: same data always.
    let state = 42;
    const random = () => {
      state = (state * 1664525 + 1013904223) % 4294967296;
      return state / 4294967296;
    };
    const upTo = (n: number) => Math.floor(random() * n);
    const one = <T>(list: readonly T[]) => list[upTo(list.length)];
    const sizes = STARTER_LISTS.size.values.map(({ key }) => key);
    // "mint" is rare on purpose: the last scenarios look for few or none.
    const colors = STARTER_LISTS.color.values
      .map(({ key }) => key)
      .filter((key) => key !== 'mint');

    const parents = Array.from({ length: 6 }, () => new Types.ObjectId());
    const leaves = Array.from({ length: 48 }, (_, i) => ({
      _id: new Types.ObjectId(),
      parent: parents[i % 6],
    }));
    await db
      .collection('categories')
      .insertMany([
        ...parents.map((_id, i) => ({ _id, name: `P${i}`, slug: `p${i}` })),
        ...leaves.map((leaf, i) => ({ ...leaf, name: `L${i}`, slug: `l${i}` })),
      ]);
    await db
      .collection('attributes')
      .insertMany(
        [STARTER_LISTS.size, STARTER_LISTS.color].map((l) => ({ ...l })),
      );

    const now = Date.now();
    const product = (i: number) => {
      const first = upTo(8);
      const ownColors = [one(colors), one(colors)].slice(0, 1 + upTo(2));
      if (random() < 0.002) ownColors.push('mint');
      const price = 5000 + upTo(95_000);
      const variants = sizes
        .slice(first, first + 3 + upTo(4))
        .flatMap((sizeKey) =>
          ownColors.map((colorKey) => ({
            sizeKey,
            colorKey,
            price,
            stock: random() < 0.7 ? 5 : 0,
          })),
        );
      const createdAt = new Date(now - i * 60_000);
      return {
        name: `Product ${i}`,
        slug: `product-${i}`,
        searchText: `product ${i}`,
        searchTextAr: null,
        brandKey: `brand ${i % 25}`,
        description: 'Soft cotton. '.repeat(20),
        imageSet: ownColors.map((color) => ({
          small: `https://images.example.com/${i}/${color}/small.webp`,
          medium: `https://images.example.com/${i}/${color}/medium.webp`,
          large: `https://images.example.com/${i}/${color}/large.webp`,
        })),
        imageIds: [],
        category: one(leaves)._id,
        status: random() < 0.8 ? 'published' : one(['draft', 'archived']),
        gender: one(['girl', 'boy', 'both']),
        season: one(['summer', 'winter', 'all_year']),
        ...computeProductSummary({}, variants),
        hasDiscount: random() < 0.2,
        createdAt,
        updatedAt: createdAt,
      };
    };
    const insert = async (from: number, count: number) => {
      const started = performance.now();
      for (let i = from; i < from + count; i += 1000) {
        const batch = Array.from({ length: Math.min(1000, from + count - i) });
        await products.insertMany(
          batch.map((_, n) => product(i + n)),
          { ordered: false },
        );
      }
      return performance.now() - started;
    };
    await insert(0, PRODUCTS);

    // ---- 2. The questions, through the app's own services.
    const lists = app.get(ProductsService);
    const filters = app.get(StoreFiltersService);
    const shown = STARTER_LISTS;
    const optionLists = { size: shown.size, color: shown.color };
    const parent = parents[0].toString();
    type Query = Parameters<typeof filters.match>[0];
    const LISTS: [string, Query][] = [
      ['no filter', {}],
      ['one size', { size: ['6-9m'] }],
      [
        'size + color + in stock',
        { size: ['6-9m'], color: ['blue'], inStock: true },
      ],
      [
        'age + girl + winter + in stock',
        {
          age: ['6-12m'],
          gender: ['girl'],
          season: ['winter'],
          inStock: true,
        } as Query,
      ],
      ['main category + size', { category: parent, size: ['6-9m'] }],
      [
        'six filters at once',
        {
          size: ['0-3m'],
          color: ['blue'],
          gender: ['girl'],
          season: ['winter'],
          maxPrice: 10_000,
          hasDiscount: true,
          inStock: true,
        } as Query,
      ],
      [
        'size, no color, few found',
        {
          size: ['0-3m'],
          gender: ['girl'],
          season: ['winter'],
          maxPrice: 7_000,
          hasDiscount: true,
          inStock: true,
        } as Query,
      ],
      ['a rare color', { color: ['mint'] }],
      ['nothing found', { size: ['0-3m'], color: ['no-such-color'] }],
    ];
    const cheapest = { sort: StoreSort.PriceAsc };
    const leaf = leaves[0]._id.toString();
    const id = new Types.ObjectId();
    const SORT_LISTS: [string, Query & StorefrontListQuery][] = [
      ['whole shop, cheapest', cheapest],
      ['whole shop, most expensive', { sort: StoreSort.PriceDesc }],
      [
        'whole shop, halfway down',
        {
          ...cheapest,
          after: encodePriceCursor(StoreSort.PriceAsc, { price: 50_000, id }),
        },
      ],
      ['main category', { ...cheapest, category: parent }],
      ['small category', { ...cheapest, category: leaf }],
      ['one size', { ...cheapest, size: ['6-9m'] }],
      [
        'girl + winter + in stock',
        { ...cheapest, gender: ['girl'], season: ['winter'], inStock: true },
      ] as [string, Query & StorefrontListQuery],
      ['a rare color', { ...cheapest, color: ['mint'] }],
      ['nothing found', { ...cheapest, color: ['no-such-color'] }],
    ];
    const NUMBERS: [string, Query][] = [
      ['no filter', {}],
      ['main category', { category: parent }],
      [
        'size + color + in stock',
        { size: ['6-9m'], color: ['blue'], inStock: true },
      ],
      [
        'main category + size + girl',
        { category: parent, size: ['6-9m'], gender: ['girl'] } as Query,
      ],
    ];

    const measure = async (ask: () => Promise<unknown>) => {
      const times: number[] = [];
      await ask(); // the first one warms up MongoDB's memory: not counted
      for (let i = 0; i < RUNS; i++) {
        const started = performance.now();
        await ask();
        times.push(performance.now() - started);
      }
      times.sort((a, b) => a - b);
      // Once more with the profiler on: what did MongoDB really do?
      await db
        .collection('system.profile')
        .drop()
        .catch(() => undefined);
      await db.command({ profile: 2 });
      await ask();
      await db.command({ profile: 0 });
      const entries = await db
        .collection('system.profile')
        .find({ ns: `${db.databaseName}.products` })
        .toArray();
      const total = (field: string) =>
        entries.reduce((sum, e) => sum + Number(e[field] ?? 0), 0);
      const at = (p: number) =>
        Math.round(times[Math.ceil(p * RUNS) - 1] * 10) / 10;
      return {
        p50: at(0.5),
        p95: at(0.95),
        questions: entries.length,
        keys: total('keysExamined'),
        docs: total('docsExamined'),
        sorted: entries.some((e) => e.hasSortStage),
        plan: [...new Set(entries.map((e) => String(e.planSummary)))].join(
          ' | ',
        ),
      };
    };

    const rows: Record<string, unknown>[] = [];
    const round = async (indexes: string) => {
      const all = [
        ...(SORT ? SORT_LISTS : LISTS).map(
          ([name, q]) =>
            [
              'list',
              name,
              () => lists.findPublished({ ...q, limit: 20 }),
            ] as const,
        ),
        // Past the cache: how long the counting itself takes.
        // Without a size or a color, a new index can't change them: once.
        ...NUMBERS.filter(
          ([, q]) =>
            !SORT &&
            (q.size || !rows.some((r) => r.sizeMb || r.indexes !== indexes)),
        ).map(
          ([name, q]) =>
            [
              'numbers',
              name,
              () => filters['countAll'](q, optionLists),
            ] as const,
        ),
      ];
      console.log(`\n### ${indexes}\n`);
      console.log(
        '| What | Filters | p50 ms | p95 ms | Questions | Keys read | Docs read | Sort in memory | Plan |',
      );
      console.log('|---|---|---|---|---|---|---|---|---|');
      for (const [what, name, ask] of all) {
        const row = await measure(ask);
        rows.push({ indexes, what, name, ...row });
        console.log(
          `| ${what} | ${name} | ${row.p50} | ${row.p95} | ${row.questions} | ${row.keys} | ${row.docs} | ${row.sorted ? 'yes' : 'no'} | ${row.plan} |`,
        );
      }
    };

    // Cost of a save: always the same number of new products.
    const saveCost = async () => {
      const times: number[] = [];
      for (let i = 0; i < 6; i++) {
        times.push(await insert(PRODUCTS, 3000));
        // Gone again, so every round asks the same shop.
        await products.deleteMany({
          createdAt: { $lte: new Date(now - PRODUCTS * 60_000) },
        });
      }
      return Math.round(times.slice(1).sort((a, b) => a - b)[2]);
    };
    await round('no new index');
    const stats = await db.command({ collStats: 'products' });
    console.log(
      `\n${PRODUCTS} products, ${Math.round(stats.size / PRODUCTS)} bytes each`,
    );
    const plain = await saveCost();
    console.log(`3,000 new products: ${plain} ms`);

    for (const [name, keys] of SORT ? SORT_CANDIDATES : CANDIDATES) {
      await products.createIndex(keys, { name });
      await round(`+ ${name}`);
      const { indexSizes } = await db.command({ collStats: 'products' });
      const save = await saveCost();
      const mb = Math.round(indexSizes[name] / 1e5) / 10;
      rows.push({
        indexes: name,
        sizeMb: mb,
        saveMs: save,
        saveMsBefore: plain,
      });
      console.log(`\nindex: ${mb} MB; 3,000 new products: ${save} ms`);
      await products.dropIndex(name);
    }
    if (process.env.BENCH_OUT) {
      await writeFile(
        process.env.BENCH_OUT,
        JSON.stringify(
          {
            at: new Date().toISOString(),
            products: PRODUCTS,
            runs: RUNS,
            rows,
          },
          null,
          2,
        ),
      );
    }
  } finally {
    await db.command({ profile: 0 }).catch(() => undefined);
    await db.dropDatabase();
    const redis = app.get<Redis>(CACHE_REDIS);
    const keys = await redis.keys(`${process.env.QUEUE_PREFIX}:*`);
    if (keys.length) await redis.del(...keys);
    await app.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
