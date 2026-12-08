import {
  HARD_LIMIT_BYTES,
  IMAGE_PRESETS,
  ImageCompressError,
  MAX_INPUT_BYTES,
  checkInputFile,
  drawPlan,
  encodeWithinBudget,
  extensionFor,
  formatBytes,
  qualitySteps,
  type CompressedType,
  type Encoder,
} from './image-compress';

const blobOf = (size: number, type: string) => new Blob([new Uint8Array(size)], { type });

describe('drawPlan', () => {
  it('centre-crops a landscape photo to a 384 square', () => {
    expect(drawPlan(4000, 3000, 'photo')).toEqual({ sx: 500, sy: 0, sw: 3000, sh: 3000, width: 384, height: 384 });
  });

  it('centre-crops a portrait photo', () => {
    expect(drawPlan(1080, 1920, 'photo')).toEqual({ sx: 0, sy: 420, sw: 1080, sh: 1080, width: 384, height: 384 });
  });

  it('never upscales a small photo', () => {
    expect(drawPlan(200, 300, 'photo')).toMatchObject({ sw: 200, sh: 200, width: 200, height: 200 });
  });

  it('fits a logo inside 512×512 keeping the aspect ratio', () => {
    expect(drawPlan(2000, 1000, 'logo')).toEqual({ sx: 0, sy: 0, sw: 2000, sh: 1000, width: 512, height: 256 });
    expect(drawPlan(600, 1200, 'logo')).toMatchObject({ width: 256, height: 512 });
  });

  it('keeps a small logo at its own size', () => {
    expect(drawPlan(300, 120, 'logo')).toMatchObject({ width: 300, height: 120 });
  });

  it('shrinks further with a scale', () => {
    expect(drawPlan(4000, 3000, 'photo', 0.5)).toMatchObject({ width: 192, height: 192 });
    expect(drawPlan(1024, 1024, 'logo', 0.75)).toMatchObject({ width: 384, height: 384 });
  });
});

describe('qualitySteps', () => {
  it('starts at 0.82 and steps down to 0.4', () => {
    expect(qualitySteps()).toEqual([0.82, 0.74, 0.66, 0.58, 0.5, 0.42]);
  });
});

describe('encodeWithinBudget', () => {
  it('stops at the first quality under the target', async () => {
    const sizes: Record<string, number> = { '0.82': 90_000, '0.74': 70_000, '0.66': 55_000, '0.58': 40_000 };
    const calls: number[] = [];
    const encode: Encoder = async (type, quality) => {
      calls.push(quality);
      return blobOf(sizes[String(quality)] ?? 10_000, type);
    };
    const result = await encodeWithinBudget(encode, { targetBytes: IMAGE_PRESETS.photo.targetBytes, fallbackType: 'image/jpeg' });
    expect(calls).toEqual([0.82, 0.74, 0.66]);
    expect(result).toMatchObject({ type: 'image/webp', quality: 0.66, overTarget: false });
    expect(result!.blob.size).toBe(55_000);
  });

  it('returns the smallest attempt (over target) when nothing reaches the target but it fits the bucket', async () => {
    const encode: Encoder = async (type, quality) => blobOf(Math.round(200_000 * quality), type);
    const result = await encodeWithinBudget(encode, { targetBytes: 60 * 1024, fallbackType: 'image/jpeg' });
    expect(result).toMatchObject({ quality: 0.42, overTarget: true });
    expect(result!.blob.size).toBe(84_000);
  });

  it('returns null when even the smallest attempt is over the hard limit', async () => {
    const encode: Encoder = async (type) => blobOf(HARD_LIMIT_BYTES + 1, type);
    expect(await encodeWithinBudget(encode, { targetBytes: 60 * 1024, fallbackType: 'image/jpeg' })).toBeNull();
  });

  it('falls back to JPEG for photos when the browser returns PNG for WebP', async () => {
    const asked: Array<[CompressedType, number]> = [];
    const encode: Encoder = async (type, quality) => {
      asked.push([type, quality]);
      if (type === 'image/webp') return blobOf(300_000, 'image/png'); // old Safari
      return blobOf(quality > 0.7 ? 80_000 : 50_000, 'image/jpeg');
    };
    const result = await encodeWithinBudget(encode, { targetBytes: 60 * 1024, fallbackType: 'image/jpeg' });
    expect(asked).toEqual([['image/webp', 0.82], ['image/jpeg', 0.82], ['image/jpeg', 0.74], ['image/jpeg', 0.66]]);
    expect(result).toMatchObject({ type: 'image/jpeg', quality: 0.66 });
  });

  it('uses one PNG attempt for logos without WebP support', async () => {
    const asked: CompressedType[] = [];
    const encode: Encoder = async (type) => {
      asked.push(type);
      return blobOf(150_000, 'image/png');
    };
    const result = await encodeWithinBudget(encode, { targetBytes: 120 * 1024, fallbackType: 'image/png' });
    expect(asked).toEqual(['image/webp', 'image/png']);
    expect(result).toMatchObject({ type: 'image/png', overTarget: true });
  });

  it('throws a friendly error when the encoder fails', async () => {
    await expect(encodeWithinBudget(async () => null, { targetBytes: 1000, fallbackType: 'image/jpeg' })).rejects.toBeInstanceOf(ImageCompressError);
  });
});

describe('checkInputFile', () => {
  it('refuses non-images', () => {
    expect(() => checkInputFile({ type: 'application/pdf', size: 1000 })).toThrow(expect.objectContaining({ code: 'not-image' }));
  });

  it('refuses files over 25 MB', () => {
    expect(() => checkInputFile({ type: 'image/jpeg', size: MAX_INPUT_BYTES + 1 })).toThrow(expect.objectContaining({ code: 'too-large' }));
  });

  it('accepts images and files without a type', () => {
    expect(() => checkInputFile({ type: 'image/heic', size: 3_000_000 })).not.toThrow();
    expect(() => checkInputFile({ type: '', size: 3_000_000 })).not.toThrow();
  });
});

describe('formatBytes / extensionFor', () => {
  it('formats sizes', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(41 * 1024 + 100)).toBe('41 KB');
    expect(formatBytes(3.4 * 1024 * 1024)).toBe('3.4 MB');
    expect(formatBytes(12.6 * 1024 * 1024)).toBe('13 MB');
  });

  it('maps types to the allowed extensions', () => {
    expect(extensionFor('image/webp')).toBe('webp');
    expect(extensionFor('image/jpeg')).toBe('jpg');
    expect(extensionFor('image/png')).toBe('png');
  });
});
