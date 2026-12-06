import { describe, expect, it } from 'vitest';
import { familyDir, parseFontMetadata, pickFontFiles } from '../src/content/fontFetch';

const VARIABLE = `name: "Oswald"
license: "OFL"
fonts {
  name: "Oswald"
  style: "normal"
  weight: 400
  filename: "Oswald[wght].ttf"
}
axes {
  tag: "wght"
  min_value: 200.0
  max_value: 700.0
}
`;
const STATIC = `name: "Lato"
license: "OFL"
${[100, 300, 400, 700, 900].map((w) => `fonts {\n  style: "normal"\n  weight: ${w}\n  filename: "Lato-W${w}.ttf"\n}\nfonts {\n  style: "italic"\n  weight: ${w}\n  filename: "Lato-W${w}Italic.ttf"\n}`).join('\n')}
`;

describe('fonts by name', () => {
  it('finds the collection folder and reads the metadata', () => {
    expect(familyDir('Noto Sans JP')).toBe('notosansjp');
    const m = parseFontMetadata(VARIABLE)!;
    expect(m).toMatchObject({ name: 'Oswald', license: 'OFL', weightRange: [200, 700] });
    expect(m.fonts).toEqual([{ style: 'normal', weight: 400, filename: 'Oswald[wght].ttf' }]);
    expect(parseFontMetadata('name: "x"')).toBeNull();
  });

  it('takes a variable font once, else the static files nearest the weights asked for', () => {
    expect(pickFontFiles(parseFontMetadata(VARIABLE)!, [400, 700], false).map((f) => f.filename)).toEqual(['Oswald[wght].ttf']);
    expect(pickFontFiles(parseFontMetadata(VARIABLE)!, [400], true)).toEqual([]);
    const lato = parseFontMetadata(STATIC)!;
    expect(pickFontFiles(lato, [400, 600, 700], false).map((f) => f.filename)).toEqual(['Lato-W400.ttf', 'Lato-W700.ttf']);
    expect(pickFontFiles(lato, [800], true).map((f) => f.filename)).toEqual(['Lato-W700Italic.ttf']);
  });
});
