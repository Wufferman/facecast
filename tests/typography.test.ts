import { describe, expect, it } from 'vitest';
import { applyCase, fontOf, FONT_OPTIONS, typeParams } from '../src/content/typography';
import { fontInfo } from '../src/content/fonts';

/** A minimal sfnt (TrueType) file with the given tables; "name" gets a Windows full name. */
function sfnt(tags: string[], fullName = '') {
  const nameTable = (() => {
    const utf16 = [...fullName].flatMap((c) => [0, c.charCodeAt(0)]);
    const t = new Uint8Array(6 + 12 + utf16.length);
    const v = new DataView(t.buffer);
    v.setUint16(2, 1); // count
    v.setUint16(4, 18); // string offset
    v.setUint16(6, 3); // platform: Windows
    v.setUint16(8, 1);
    v.setUint16(10, 0x409);
    v.setUint16(12, 4); // full name
    v.setUint16(14, utf16.length);
    v.setUint16(16, 0);
    t.set(utf16, 18);
    return t;
  })();
  const head = 12 + tags.length * 16;
  const out = new Uint8Array(head + nameTable.length);
  const v = new DataView(out.buffer);
  v.setUint32(0, 0x00010000);
  v.setUint16(4, tags.length);
  tags.forEach((tag, i) => {
    for (let k = 0; k < 4; k++) out[12 + i * 16 + k] = tag.charCodeAt(k);
    v.setUint32(12 + i * 16 + 8, tag === 'name' ? head : 0);
  });
  out.set(nameTable, head);
  return out;
}

describe('typography', () => {
  it('builds the CSS font for weight, italic and family', () => {
    expect(fontOf({ weight: '300', italic: true, font: 'Georgia, serif' }, 24)).toBe('italic 300 24px Georgia, serif');
    expect(fontOf({}, 10)).toBe(`700 10px ${FONT_OPTIONS[0].value}`);
  });

  it('changes case', () => {
    expect(applyCase('hello wide world', 'upper')).toBe('HELLO WIDE WORLD');
    expect(applyCase('HELLO World', 'lower')).toBe('hello world');
    expect(applyCase('the end-of-line (demo)', 'title')).toBe('The End-Of-Line (Demo)');
    expect(applyCase('as Typed', 'none')).toBe('as Typed');
  });

  it('keeps the original font choices so saved projects look the same', () => {
    expect(FONT_OPTIONS.slice(0, 4).map((o) => o.value)).toEqual([
      'system-ui, -apple-system, Segoe UI, Roboto, sans-serif',
      'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
      'Georgia, Times New Roman, serif',
      'Impact, Haettenschweiler, Arial Narrow Bold, sans-serif',
    ]);
    // Every stack ends in a generic family, so something always shows.
    for (const o of FONT_OPTIONS) expect(o.value).toMatch(/(sans-serif|serif|monospace|cursive)$/);
    expect(new Set(FONT_OPTIONS.map((o) => o.label)).size).toBe(FONT_OPTIONS.length);
    expect(typeParams({ lineHeight: false }).some((p) => p.key === 'lineHeight')).toBe(false);
  });
});

describe('font files', () => {
  it('tells variable fonts and reads their own name', () => {
    expect(fontInfo(sfnt(['fvar', 'name'], 'Example Sans Bold Italic'))).toEqual({ variable: true, name: 'Example Sans Bold Italic', italic: true });
    expect(fontInfo(sfnt(['glyf', 'name'], 'Example Serif'))).toMatchObject({ variable: false, name: 'Example Serif', italic: false });
    expect(fontInfo(new Uint8Array([0x77, 0x4f, 0x46, 0x32, 0, 0, 0, 0, 0, 0, 0, 0]))).toEqual({ variable: false });
    expect(fontInfo(new Uint8Array(3))).toEqual({ variable: false });
  });
});
