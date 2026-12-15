// Phase 6, Step 9: the write cost of indexes. Copies 20,000 products and
// 40,000 variants into scratch collections (zz_wc_*, dropped at the end),
// once per index set, and times inserts and updates (median of 3 rounds).
//   docker cp bench/index-write-cost.mongosh.js ecommerce-mongo:/tmp/wc.js
//   docker exec ecommerce-mongo mongosh --quiet "mongodb://localhost:27018/ecommerce?replicaSet=rs0" /tmp/wc.js
// Write cost: same documents, two index sets, scratch collections (dropped at the end).
const N = 20000;
const docs = db.products.find({}, {_id: 0}).limit(N).toArray();
const variants = db.product_variants.find({}, {_id: 0}).limit(2 * N).toArray();
const text = [{ searchText: 'text' }, { name: 'product_search_text', default_language: 'none' }];
const sets = {
  current: {
    p: [[{status:1,category:1,createdAt:-1,_id:-1}],[{status:1,createdAt:-1,_id:-1}],[{createdAt:-1,_id:-1}],text,[{status:1,searchText:1}],
        [{category:1,brand:1,status:1}],[{name:1}],[{status:1}],[{category:1}],[{brand:1}],[{slug:1},{unique:true}]],
    v: [[{product:1}],[{product:1,price:1,stock:1,isActive:1}],[{sku:1},{unique:true}]],
  },
  planned: {
    p: [[{status:1,category:1,createdAt:-1,_id:-1}],[{status:1,createdAt:-1,_id:-1}],[{createdAt:-1,_id:-1}],text,[{status:1,searchText:1}],
        [{category:1,createdAt:-1,_id:-1}],[{slug:1},{unique:true}]],
    v: [[{product:1}],[{sku:1},{unique:true}]],
  },
};
const result = {};
for (const [name, set] of Object.entries(sets)) {
  const times = { insertProducts: [], insertVariants: [], updateProducts: [] };
  let sizes;
  for (let round = 0; round < 3; round++) {
    const p = db.getCollection('zz_wc_p'), v = db.getCollection('zz_wc_v');
    p.drop(); v.drop();
    db.createCollection('zz_wc_p'); db.createCollection('zz_wc_v');
    for (const [k, o] of set.p) p.createIndex(k, o || {});
    for (const [k, o] of set.v) v.createIndex(k, o || {});
    let t = Date.now();
    for (let i = 0; i < N; i += 1000) p.insertMany(docs.slice(i, i + 1000), { ordered: false });
    times.insertProducts.push(Date.now() - t);
    t = Date.now();
    for (let i = 0; i < variants.length; i += 1000) v.insertMany(variants.slice(i, i + 1000), { ordered: false });
    times.insertVariants.push(Date.now() - t);
    // An admin edit / summary refresh: change one indexed field per product.
    const ids = p.find({}, { _id: 1 }).toArray().map(d => d._id);
    t = Date.now();
    for (let i = 0; i < ids.length; i += 1000) p.bulkWrite(ids.slice(i, i + 1000).map((_id, j) => ({ updateOne: { filter: { _id }, update: { $set: { status: (i + j) % 2 ? 'published' : 'draft', brand: 'B' + j } } } })), { ordered: false });
    times.updateProducts.push(Date.now() - t);
    const ps = p.stats(), vs = v.stats();
    sizes = { productIndexesMB: +(ps.totalIndexSize / 1048576).toFixed(1), variantIndexesMB: +(vs.totalIndexSize / 1048576).toFixed(1), productIndexes: Object.keys(ps.indexSizes).length, variantIndexes: Object.keys(vs.indexSizes).length };
    p.drop(); v.drop();
  }
  const med = a => a.slice().sort((x, y) => x - y)[1];
  result[name] = { ...sizes, insert20kProductsMs: med(times.insertProducts), insert40kVariantsMs: med(times.insertVariants), update20kProductsMs: med(times.updateProducts), raw: times };
}
print(JSON.stringify(result, null, 2));
