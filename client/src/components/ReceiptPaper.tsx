import type { ReactNode } from 'react';
import { code39 } from '../lib/code39';
import { STORE } from '../lib/store';

/** Branded 80mm paper: logo header, faint logo watermark behind the content, barcode footer. */
export function ReceiptPaper({ title, number, children, footer }: { title: string; number: string; children: ReactNode; footer?: ReactNode }) {
  return (
    <article className="paper">
      <header className="paper-head">
        <img src="/hufan-mark.png" alt="" />
        <div>
          <span className="paper-brand">{STORE.brand}</span>
          <span className="paper-tagline">{STORE.tagline}</span>
        </div>
      </header>
      <div className="paper-body">
        <img className="paper-watermark" src="/hufan-mark.png" alt="" aria-hidden />
        <p className="paper-contact">
          {STORE.location} · {STORE.phone}
          <br />
          {STORE.email}
        </p>
        <div className="paper-title">
          <span>{title}</span>
          <strong>{number}</strong>
        </div>
        {children}
        <footer className="paper-foot">
          {footer}
          <Barcode value={number} />
        </footer>
      </div>
    </article>
  );
}

/** Scan it in the receipt search on Sales history to open the sale. */
function Barcode({ value }: { value: string }) {
  const code = code39(value);
  if (!code) return null;
  return (
    <div className="paper-barcode">
      <svg viewBox={`0 0 ${code.width} 30`} preserveAspectRatio="none" shapeRendering="crispEdges" role="img" aria-label={`Barcode ${value}`}>
        {code.bars.map(([x, w]) => <rect key={x} x={x} y={0} width={w} height={30} />)}
      </svg>
      <span>{value}</span>
    </div>
  );
}

/** Dashed-rule block of label/value rows. */
export function PaperRow({ label, value, grand }: { label: ReactNode; value: ReactNode; grand?: boolean }) {
  return (
    <div className={`paper-row ${grand ? 'paper-grand' : ''}`}>
      <span>{label}</span>
      <span>{value}</span>
    </div>
  );
}

/**
 * Prints only the open receipt. A copy goes into its own 80mm page that is exactly as long
 * as the receipt, so thermal printers do not feed blank paper and long receipts are not cut off.
 */
export async function printPaper() {
  const paper = document.querySelector('.modal .paper');
  if (!paper) return window.print();

  const sheet = document.createElement('div');
  sheet.className = 'print-sheet';
  sheet.append(paper.cloneNode(true));
  const page = document.createElement('style');
  document.body.append(sheet, page);

  const cleanUp = () => {
    document.body.classList.remove('printing-paper');
    sheet.remove();
    page.remove();
    window.removeEventListener('afterprint', cleanUp);
  };
  await Promise.all([...sheet.querySelectorAll('img')].map((img) => img.decode().catch(() => undefined)));
  const heightMm = Math.ceil((sheet.getBoundingClientRect().height * 25.4) / 96) + 2;
  page.textContent = `@page { size: 80mm ${Math.max(heightMm, 81)}mm; margin: 0; }`;
  document.body.classList.add('printing-paper');
  window.addEventListener('afterprint', cleanUp);
  window.print();
}
