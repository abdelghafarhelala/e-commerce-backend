// Makes the test images of Phase 7, Step 4. Run once: node test/fixtures/make-fixtures.mjs
// The files are committed; this script only shows (and can redo) how they were made.
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const dir = dirname(fileURLToPath(import.meta.url));
const out = (name) => join(dir, name);

/** A picture with some detail (not one flat colour), w × h. */
const picture = (width, height) =>
  sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: 40, g: 120, b: 200 },
    },
  }).composite([
    {
      input: Buffer.from(
        `<svg width="${width}" height="${height}"><circle cx="${width / 2}" cy="${height / 3}" r="${Math.min(width, height) / 4}" fill="orange"/></svg>`,
      ),
    },
  ]);

// 1. A normal photo, bigger than our largest size (1200 px).
await picture(1600, 1200).jpeg({ quality: 80 }).toFile(out('photo.jpg'));

// 2. A small PNG (300 px wide): we must never make it bigger.
await picture(300, 200).png().toFile(out('small.png'));

// 3. A WebP, to check the third allowed format.
await picture(800, 600).webp().toFile(out('photo.webp'));

// 4. A phone photo with hidden data: camera model and GPS position.
await picture(800, 600)
  .jpeg()
  .withExif({
    IFD0: { Make: 'TestPhone', Model: 'Secret Model 7' },
    IFD3: {
      GPSLatitudeRef: 'N',
      GPSLatitude: '30/1 2/1 4/1',
      GPSLongitudeRef: 'E',
      GPSLongitude: '31/1 14/1 9/1',
    },
  })
  .toFile(out('gps.jpg'));

// 5. A "sideways" phone photo: stored 1200 × 800 (landscape), with an EXIF
//    note "rotate 90°" (orientation 6). Upright, it is 800 × 1200 (portrait).
await picture(1200, 800)
  .jpeg()
  .withMetadata({ orientation: 6 })
  .toFile(out('sideways.jpg'));

// 6. A decompression bomb: 8,000 × 8,000 = 64 million pixels of one colour.
//    Tiny as a file, about 190 MB of memory once opened (RGB).
await sharp({
  create: { width: 8000, height: 8000, channels: 3, background: '#ffffff' },
})
  .png({ compressionLevel: 9 })
  .toFile(out('bomb.png'));

// 7. Not an image at all, named like one.
writeFileSync(out('not-an-image.jpg'), 'hello, I am a text file\n'.repeat(50));

// 8. An SVG (can contain JavaScript). sharp CAN read SVG: we must refuse it.
writeFileSync(
  out('drawing.svg'),
  '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400"><script>alert(1)</script><rect width="400" height="400" fill="red"/></svg>',
);

console.log('fixtures written to', dir);
