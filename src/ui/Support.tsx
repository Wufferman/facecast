import { useState } from 'react';
import { SUPPORT_QR, SUPPORT_URL } from '../support';

const HIDE_KEY = 'facecast.supportHidden';

function hidden() {
  try {
    return localStorage.getItem(HIDE_KEY) === '1';
  } catch {
    return false;
  }
}

/**
 * A quiet "Buy me a coffee" line with a QR code on hover/click. `dismissible` lets people
 * hide it for good (used after exports); in Help it always shows.
 */
export function SupportNote({ lead = 'Enjoying facecast?', dismissible = false }: { lead?: string; dismissible?: boolean }) {
  const [gone, setGone] = useState(() => dismissible && hidden());
  const [qr, setQr] = useState(false);
  if (gone || !SUPPORT_URL) return null;
  return (
    <div className="support-note" data-testid="support-note">
      <span className="support-cup" aria-hidden>
        ☕
      </span>
      <span>
        {lead}{' '}
        <a href={SUPPORT_URL} target="_blank" rel="noreferrer" data-testid="support-link">
          Buy me a coffee
        </a>{' '}
        <span className="muted">(PayPal)</span>
      </span>
      <button className="mini-btn support-qr-btn" onClick={() => setQr((v) => !v)} aria-expanded={qr} title="Show a QR code to pay from your phone">
        QR
      </button>
      {dismissible && (
        <button
          className="icon-btn support-hide"
          title="Don't show this again"
          aria-label="Don't show this again"
          onClick={() => {
            try {
              localStorage.setItem(HIDE_KEY, '1');
            } catch {
              // ignore
            }
            setGone(true);
          }}
        >
          ×
        </button>
      )}
      {qr && (
        <a className="support-qr" href={SUPPORT_URL} target="_blank" rel="noreferrer">
          <img src={SUPPORT_QR} width={132} height={132} alt={`QR code for ${SUPPORT_URL}`} />
          <span className="small muted">Scan with your phone</span>
        </a>
      )}
    </div>
  );
}
