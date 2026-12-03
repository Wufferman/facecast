import { useEffect, useMemo, useState } from 'react';
import { Icon } from './icons';

/** A font installed on this computer (Local Font Access API). */
interface LocalFont {
  family: string;
  fullName: string;
  style: string;
  postscriptName: string;
  blob(): Promise<Blob>;
}

type QueryLocalFonts = () => Promise<LocalFont[]>;
const query = () => (window as unknown as { queryLocalFonts?: QueryLocalFonts }).queryLocalFonts;

/** The browser can list the fonts installed on this computer (Chromium-based browsers). */
export const canPickLocalFonts = () => typeof window !== 'undefined' && typeof query() === 'function';

/** Turns an installed font into a file that can be embedded in the project. */
export async function localFontFile(font: LocalFont): Promise<File> {
  const blob = await font.blob();
  const head = new Uint8Array(await blob.slice(0, 4).arrayBuffer());
  const otf = String.fromCharCode(...head) === 'OTTO';
  const name = font.fullName.replace(/[\\/:*?"<>|]+/g, ' ').trim() || font.postscriptName;
  return new File([blob], `${name}.${otf ? 'otf' : 'ttf'}`, { type: otf ? 'font/otf' : 'font/ttf' });
}

/** Lists the fonts installed on this computer, by family, with a preview; picking one embeds it. */
export function LocalFontPicker({ onPick, onClose, sample }: { onPick: (f: LocalFont) => void; onClose: () => void; sample?: string }) {
  const [fonts, setFonts] = useState<LocalFont[] | null>(null);
  const [error, setError] = useState('');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    const list = query();
    if (!list) return setError('This browser cannot list installed fonts. Upload the font file instead.');
    list()
      .then((all) => (all.length ? setFonts(all) : setError('No fonts were shared. Allow access to local fonts when the browser asks, or upload the font file.')))
      .catch((e: Error) => setError(e.name === 'NotAllowedError' || e.name === 'SecurityError' ? 'Access to installed fonts was not allowed. You can allow it in the site settings, or upload the font file.' : e.message));
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const families = useMemo(() => {
    const by = new Map<string, LocalFont[]>();
    for (const f of fonts ?? []) by.set(f.family, [...(by.get(f.family) ?? []), f]);
    const needle = q.trim().toLowerCase();
    return [...by.entries()].filter(([fam]) => !needle || fam.toLowerCase().includes(needle)).sort((a, b) => a[0].localeCompare(b[0]));
  }, [fonts, q]);
  const text = sample?.trim().slice(0, 40) || 'The quick brown fox 0123';

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal font-picker" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Fonts on this computer" data-testid="font-picker">
        <header>
          <h2>Fonts on this computer</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            <Icon name="x" />
          </button>
        </header>
        {error ? (
          <p className="muted">{error}</p>
        ) : !fonts ? (
          <p className="muted">Loading the list of fonts…</p>
        ) : (
          <>
            <input className="font-search" autoFocus placeholder={`Search ${new Set(fonts.map((f) => f.family)).size} families`} value={q} onChange={(e) => setQ(e.target.value)} />
            <ul className="font-families">
              {families.slice(0, 300).map(([family, styles]) => (
                <li key={family}>
                  <button className="font-family-row" onClick={() => (styles.length === 1 ? onPick(styles[0]) : setOpen(open === family ? null : family))}>
                    <span className="font-family-name">
                      {family}
                      {styles.length > 1 && <span className="muted small"> · {styles.length} styles</span>}
                    </span>
                    <span className="font-preview" style={{ fontFamily: `"${family}", system-ui` }}>
                      {text}
                    </span>
                  </button>
                  {open === family && (
                    <div className="font-styles">
                      {styles.map((s) => (
                        <button key={s.postscriptName} className="btn small" onClick={() => onPick(s)} title={s.fullName}>
                          {s.style}
                        </button>
                      ))}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </>
        )}
        <p className="muted small">
          The font you pick is embedded in the project, so it shows the same in exports, viewers and on other computers. Check that its license allows
          embedding.
        </p>
      </div>
    </div>
  );
}
