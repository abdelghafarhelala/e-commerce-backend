/**
 * "How does the database answer each storefront request?" (Phase 6, Step 1)
 *
 * Plain words: we switch on MongoDB's profiler (a log of every database
 * question), call each of the 7 storefront requests ONCE, then read the log.
 * For every database question a request asked, we print:
 *   - plan:  IXSCAN (used an index) or COLLSCAN (read everything)
 *   - sort:  "in memory" if MongoDB had to sort the results itself
 *   - keys:  index entries read
 *   - docs:  documents read
 *   - out:   documents returned
 *   - ms:    time inside the database
 *
 * We log what the app REALLY sends, instead of copying its queries by hand,
 * so this table can't drift away from the code.
 *
 *   npm run build && APP_ROLE=api npm run start:prod   # terminal 1
 *   npm run bench:explain                              # terminal 2
 *
 * Settings: BENCH_URL (default http://127.0.0.1:3001),
 *           MONGO_URI (default: the dev database from .env.example),
 *           BENCH_OUT=bench/results/explain-before.json to save the rows.
 *
 * It only reads. It turns the profiler back off at the end.
 */
import mongoose from 'mongoose';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

const BASE = process.env.BENCH_URL ?? 'http://127.0.0.1:3001';
const MONGO_URI =
  process.env.MONGO_URI ?? 'mongodb://localhost:27018/ecommerce?replicaSet=rs0';

async function getJson(path) {
  const res = await fetch(`${BASE}${path}`);
  if (!res.ok) throw new Error(`GET ${path} -> ${res.status}`);
  return (await res.json()).data;
}

/** Same ids as bench/storefront.mjs: a real child category and product. */
async function discover() {
  const tree = await getJson('/store/categories/tree');
  const parent = tree.find((c) => c.subCategories?.length) ?? tree[0];
  const leaf = parent.subCategories?.[0] ?? parent;
  const [first] = await getJson('/store/products?limit=1');
  // Same far bookmark as bench/storefront.mjs (see the note there).
  const before = await getJson('/store/products?limit=20&page=2000');
  const last = before[before.length - 1];
  const farCursor = Buffer.from(
    JSON.stringify({ v: 1, c: last.createdAt, i: last._id }),
  ).toString('base64url');
  return { leafId: leaf._id, slug: first.slug, farCursor };
}

function scenarios({ leafId, slug, farCursor }) {
  return [
    {
      name: 'list',
      title: 'First page, newest first',
      path: '/store/products?limit=20',
    },
    {
      name: 'category',
      title: 'One category',
      path: `/store/products?limit=20&category=${leafId}`,
    },
    {
      name: 'price',
      title: 'Price 100-500 EGP, in stock',
      path: '/store/products?limit=20&minPrice=10000&maxPrice=50000&inStock=true',
    },
    {
      name: 'search',
      title: 'Search "mug"',
      path: '/store/products?limit=20&search=mug',
    },
    {
      name: 'searchnone',
      title: 'Search a word nobody has ("xylophone")',
      path: '/store/products?limit=20&search=xylophone',
    },
    // Brands from the seed (faker.seed(42)): the biggest and the smallest,
    // written in lowercase on purpose (the filter ignores case).
    {
      name: 'brand',
      title: 'Brand filter, a big brand (11,630 products)',
      path: `/store/products?limit=20&brand=${encodeURIComponent('harvey - willms-nader')}`,
    },
    {
      name: 'brandrare',
      title: 'Brand filter, a small brand (1,078 products)',
      path: `/store/products?limit=20&brand=${encodeURIComponent('wolf, emard and rippin')}`,
    },
    {
      name: 'brandnone',
      title: 'Brand filter, a brand nobody has',
      path: '/store/products?limit=20&brand=nobody',
    },
    {
      name: 'suggest',
      title: 'Suggest "ergo" (search as you type)',
      path: '/store/products/suggest?q=ergo',
    },
    {
      name: 'farpage',
      title: 'Far page (page=2000)',
      path: '/store/products?limit=20&page=2000',
    },
    {
      name: 'farcursor',
      title: 'Far page with a cursor (same spot)',
      path: `/store/products?limit=20&after=${farCursor}`,
    },
    {
      name: 'product',
      title: 'One product page',
      path: `/store/products/${slug}`,
    },
    { name: 'tree', title: 'Category tree', path: '/store/categories/tree' },
  ];
}

/** A short human label for one profiled database question. */
function describe(entry) {
  const collection = entry.ns.split('.').slice(1).join('.');
  const cmd = entry.command ?? {};
  if (cmd.aggregate) return `${collection}.aggregate`;
  if (cmd.count) return `${collection}.count`;
  if (cmd.find) return `${collection}.find`;
  return `${collection}.${entry.op}`;
}

async function main() {
  await mongoose.connect(MONGO_URI);
  const db = mongoose.connection.db;
  const ids = await discover();

  const rows = [];
  try {
    for (const scenario of scenarios(ids)) {
      // Fresh, empty log for each request (the log can only be dropped
      // while the profiler is off).
      await db.command({ profile: 0 });
      await db
        .collection('system.profile')
        .drop()
        .catch(() => {});
      await db.command({ profile: 2 });

      const started = performance.now();
      await getJson(scenario.path);
      const totalMs = Math.round(performance.now() - started);
      await db.command({ profile: 0 });

      const entries = await db
        .collection('system.profile')
        .find({ op: { $in: ['query', 'command'] }, ns: { $not: /\.system\./ } })
        .sort({ ts: 1 })
        .toArray();

      const queries = entries
        .filter((e) => !e.command?.profile && !e.command?.drop)
        .map((e) => ({
          question: describe(e),
          plan: e.planSummary ?? '-',
          sortInMemory: Boolean(e.hasSortStage),
          keys: e.keysExamined ?? 0,
          docs: e.docsExamined ?? 0,
          out: e.nreturned ?? e.nMatched ?? 0,
          ms: e.millis ?? 0,
        }));
      rows.push({ ...scenario, totalMs, queries });
    }
  } finally {
    await db.command({ profile: 0 });
  }

  for (const row of rows) {
    console.log(
      `\n### ${row.title}  (${row.totalMs} ms for the whole request, ${row.queries.length} database questions)`,
    );
    console.log(
      '| Question | Plan | Sort in memory | Keys read | Docs read | Returned | DB ms |',
    );
    console.log('|---|---|---|---|---|---|---|');
    for (const q of row.queries) {
      console.log(
        `| ${q.question} | ${q.plan} | ${q.sortInMemory ? 'yes' : 'no'} | ${q.keys} | ${q.docs} | ${q.out} | ${q.ms} |`,
      );
    }
  }

  if (process.env.BENCH_OUT) {
    await mkdir(dirname(process.env.BENCH_OUT), { recursive: true });
    await writeFile(
      process.env.BENCH_OUT,
      JSON.stringify({ at: new Date().toISOString(), rows }, null, 2),
    );
    console.log(`\nSaved ${process.env.BENCH_OUT}`);
  }
  await mongoose.disconnect();
}

main().catch(async (error) => {
  console.error(error);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
