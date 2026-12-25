import { describe, it, expect } from 'vitest';
import { detectImageMimeFromMagic, parseProductLabelText } from '../../apps/api/src/lib/labelOcrService';

describe('Product Label OCR Parser & Validation', () => {
  it('extracts English + Khmer product name, brand, size, unit, expiry date, and valid barcode without inventing price', () => {
    const sampleLabel = [
      'MONDULKIRI',
      'Arabica Coffee Roast 500g',
      'កាហ្វេអារ៉ាប៊ីកា ៥០០ក្រាម',
      'EXP: 12/2027',
      '5901234123457',
    ].join('\n');

    const res = parseProductLabelText(sampleLabel, 88.4);
    expect(res.confidence).toBe(88.4);
    expect(res.warnings).toHaveLength(0);
    expect(res.fields.brand).toBe('MONDULKIRI');
    expect(res.fields.nameEn).toBe('Arabica Coffee Roast 500g');
    expect(res.fields.nameKm).toBe('កាហ្វេអារ៉ាប៊ីកា ៥០០ក្រាម');
    expect(res.fields.size).toBe('500g');
    expect(res.fields.unit).toBe('g');
    expect(res.fields.expiryDate).toBe('12/2027');
    expect(res.fields.barcode).toBe('5901234123457');
    expect(res.fields.description).toContain('Brand: MONDULKIRI');
    expect(res.fields.description).toContain('Expiry: 12/2027');
    // Must never invent sellingPrice or purchaseCost
    expect((res.fields as unknown as Record<string, unknown>).sellingPrice).toBeUndefined();
  });

  it('adds warning on low confidence or empty text', () => {
    const empty = parseProductLabelText('   \n  ', 10);
    expect(empty.warnings.length).toBeGreaterThan(0);

    const low = parseProductLabelText('Green Tea 250ml', 41.2);
    expect(low.warnings.some((w) => w.includes('Low OCR confidence'))).toBe(true);
    expect(low.fields.size).toBe('250ml');
    expect(low.fields.unit).toBe('bottle');
  });

  it('validates JPEG, PNG, and WebP magic bytes and rejects non-images', () => {
    expect(detectImageMimeFromMagic(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]))).toBe('image/jpeg');
    expect(detectImageMimeFromMagic(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]))).toBe('image/png');
    expect(detectImageMimeFromMagic(Buffer.from('RIFF0000WEBP'))).toBe('image/webp');
    expect(detectImageMimeFromMagic(Buffer.from('not an image at all'))).toBeNull();
  });
});
