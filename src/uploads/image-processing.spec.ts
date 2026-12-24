import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import {
  ImageRejectedError,
  MAX_INPUT_PIXELS,
  processImage,
} from './image-processing';

const fixture = (name: string) =>
  readFileSync(join(__dirname, '../../test/fixtures', name));

/** Phase 7, Step 4: what the image job does to one file (no storage, no DB). */
describe('processImage', () => {
  it('a JPEG → three WebP sizes, 200 / 600 / 1200 px wide', async () => {
    const result = await processImage(fixture('photo.jpg'));
    expect(result).toMatchObject({ width: 1600, height: 1200 });
    for (const [size, width] of [
      ['small', 200],
      ['medium', 600],
      ['large', 1200],
    ] as const) {
      const meta = await sharp(result.files[size]).metadata();
      expect(meta.format).toBe('webp');
      expect(meta.width).toBe(width);
      expect(meta.height).toBe((width * 3) / 4); // same shape as the photo
    }
  });

  it('other widths, for a banner', async () => {
    const { files } = await processImage(fixture('photo.jpg'), {
      small: 480,
      medium: 1000,
      large: 2000,
    });
    // The photo is 1600 wide: never made bigger.
    expect((await sharp(files.medium).metadata()).width).toBe(1000);
    expect((await sharp(files.large).metadata()).width).toBe(1600);
  });

  it('PNG and WebP are accepted too', async () => {
    await expect(processImage(fixture('small.png'))).resolves.toMatchObject({
      width: 300,
    });
    await expect(processImage(fixture('photo.webp'))).resolves.toMatchObject({
      width: 800,
    });
  });

  it('never makes an image bigger than the original', async () => {
    const result = await processImage(fixture('small.png'));
    const widths = await Promise.all(
      Object.values(result.files).map(
        async (file) => (await sharp(file).metadata()).width,
      ),
    );
    expect(widths).toEqual([200, 300, 300]);
  });

  it('a text file named .jpg → rejected: not an image', async () => {
    await expect(processImage(fixture('not-an-image.jpg'))).rejects.toThrow(
      new ImageRejectedError('not an image'),
    );
  });

  it('an SVG (sharp can read it!) → rejected: type not allowed', async () => {
    await expect(processImage(fixture('drawing.svg'))).rejects.toThrow(
      new ImageRejectedError('image type not allowed: svg'),
    );
  });

  it('the decompression bomb → rejected: too many pixels, quickly', async () => {
    expect(8000 * 8000).toBeGreaterThan(MAX_INPUT_PIXELS);
    const started = Date.now();
    await expect(processImage(fixture('bomb.png'))).rejects.toThrow(
      new ImageRejectedError('too many pixels'),
    );
    // Refused from the header, without decoding 64 million pixels.
    expect(Date.now() - started).toBeLessThan(500);
  });

  it('removes EXIF: no camera, no GPS in any copy', async () => {
    const input = fixture('gps.jpg');
    // The fixture really has it (so this test can fail).
    expect((await sharp(input).metadata()).exif?.toString('latin1')).toContain(
      'TestPhone',
    );
    const result = await processImage(input);
    for (const file of Object.values(result.files)) {
      const meta = await sharp(file).metadata();
      expect(meta.exif).toBeUndefined();
      expect(file.toString('latin1')).not.toContain('TestPhone');
    }
  });

  it('turns a sideways photo upright (rotation applied before EXIF is removed)', async () => {
    const result = await processImage(fixture('sideways.jpg'));
    // Stored 1200 × 800 with "rotate 90°": upright it's 800 × 1200.
    expect(result).toMatchObject({ width: 800, height: 1200 });
    const small = await sharp(result.files.small).metadata();
    expect(small.width).toBe(200);
    expect(small.height).toBe(300); // portrait: taller than wide
    expect(small.orientation).toBeUndefined();
  });
});
