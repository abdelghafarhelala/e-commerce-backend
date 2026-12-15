/**
 * Storefront load test (Phase 6, Step 0). Plain words:
 * it acts like 20 phones using the shop nonstop, one request type at a time,
 * and writes down how long each answer took.
 *
 * Run it against the BUILT app, never start:dev (dev mode restarts and
 * watches files, so the numbers jump around):
 *
 *   npm run build && npm run start:prod      # terminal 1
 *   npm run bench                            # terminal 2
 *
 * Settings (all optional):
 *   BENCH_URL=http://127.0.0.1:3001   which API to hit
 *   BENCH_DURATION=30                 seconds per request type
 *   BENCH_CONNECTIONS=20              "phones" at the same time
 *   BENCH_ONLY=search,tree            run only these scenarios
 *   BENCH_OUT=bench/results/before.json   also save the numbers as JSON
 *
 * Why we collect every response time ourselves: autocannon's summary has
 * p50, p97.5 and p99, but no p95. With every time in a list, any
 * percentile is exact.
 */
import autocannon from 'autocannon';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

const BASE = process.env.BENCH_URL ?? 'http://127.0.0.1:3001';
const DURATION = Number(process.env.BENCH_DURATION ?? 30);
const CONNECTIONS = Number(process.env.BENCH_CONNECTIONS ?? 20);
const ONLY = process.env.BENCH_ONLY?.split(',').map((s) => s.trim());
const WARMUP_SECONDS = 5;

async function getJson(path) {
  const res = await fetch(`${BASE}${path}`);
  if (!res.ok) throw new Error(`GET ${path} -> ${res.status}`);
  return (await res.json()).data;
}

/** Real ids from the database, so the requests ask for things that exist. */
async function discover() {
  const tree = await getJson('/store/categories/tree');
  const firstParent = tree.find((c) => c.subCategories?.length) ?? tree[0];
  const leaf = firstParent.subCategories?.[0] ?? firstParent;
  const leafId = leaf._id ?? leaf.id;

  const products = await getJson('/store/products?limit=1');
  const slug = products[0].slug;

  // A bookmark at the same spot as page 2000 (after 39,980 products), to
  // compare "skip" with "cursor". Apps must never build cursors; the bench
  // does it only to avoid walking 2,000 pages first. Same format as
  // src/common/pagination/cursor.ts.
  const before = await getJson('/store/products?limit=20&page=2000');
  const last = before[before.length - 1];
  const farCursor = last
    ? Buffer.from(
        JSON.stringify({ v: 1, c: last.createdAt, i: last._id }),
      ).toString('base64url')
    : null;
  return { leafId, slug, farCursor };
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

/** The value below which p% of the sorted times fall. */
function percentile(sorted, p) {
  if (!sorted.length) return NaN;
  const index = Math.min(
    sorted.length - 1,
    Math.ceil((p / 100) * sorted.length) - 1,
  );
  return sorted[Math.max(0, index)];
}

function run(path, seconds, collect) {
  return new Promise((resolve, reject) => {
    const instance = autocannon(
      { url: `${BASE}${path}`, connections: CONNECTIONS, duration: seconds },
      (err, result) => (err ? reject(err) : resolve(result)),
    );
    if (collect) {
      instance.on('response', (_client, statusCode, _bytes, responseTime) => {
        collect(statusCode, responseTime);
      });
    }
  });
}

async function measure(scenario) {
  // Warm-up: the first seconds are slower (cold caches, JIT). Not counted.
  await run(scenario.path, WARMUP_SECONDS);

  const times = [];
  let errors = 0;
  const result = await run(scenario.path, DURATION, (status, ms) => {
    times.push(ms);
    if (status >= 400) errors += 1;
  });
  times.sort((a, b) => a - b);
  const round = (n) => Math.round(n * 10) / 10;
  return {
    ...scenario,
    requests: times.length,
    reqPerSec: round(times.length / DURATION),
    p50: round(percentile(times, 50)),
    p95: round(percentile(times, 95)),
    p99: round(percentile(times, 99)),
    max: round(times[times.length - 1] ?? NaN),
    errors: errors + result.errors + result.timeouts,
  };
}

async function main() {
  console.log(
    `Target ${BASE}: ${CONNECTIONS} connections, ${DURATION}s each (+${WARMUP_SECONDS}s warm-up)\n`,
  );
  const ids = await discover();
  const list = scenarios(ids).filter((s) => !ONLY || ONLY.includes(s.name));

  const rows = [];
  for (const scenario of list) {
    process.stdout.write(`- ${scenario.title}... `);
    const row = await measure(scenario);
    rows.push(row);
    console.log(`p50 ${row.p50} ms, p95 ${row.p95} ms, p99 ${row.p99} ms`);
  }

  console.log(
    '\n| Request | p50 (ms) | p95 (ms) | p99 (ms) | max (ms) | req/s | errors |',
  );
  console.log('|---|---|---|---|---|---|---|');
  for (const r of rows) {
    console.log(
      `| ${r.title} | ${r.p50} | ${r.p95} | ${r.p99} | ${r.max} | ${r.reqPerSec} | ${r.errors} |`,
    );
  }

  if (process.env.BENCH_OUT) {
    await mkdir(dirname(process.env.BENCH_OUT), { recursive: true });
    const report = {
      at: new Date().toISOString(),
      base: BASE,
      durationSeconds: DURATION,
      connections: CONNECTIONS,
      rows,
    };
    await writeFile(process.env.BENCH_OUT, JSON.stringify(report, null, 2));
    console.log(`\nSaved ${process.env.BENCH_OUT}`);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
