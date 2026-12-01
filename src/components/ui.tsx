import type { ReactNode } from 'react';
import { labelFor, toneFor, type Cell, type Tone } from '@/lib/sheet';

/** Small presentational pieces shared by every page. No state, server-safe. */

export function Badge({ tone = 'slate', children }: { tone?: Tone; children: ReactNode }) {
  return <span className={`badge tone-${tone}`}>{children}</span>;
}

/** A badge whose colour follows the value: replied is green, bounced red, and so on. */
export function StatusBadge({ status, tone }: { status: Cell; tone?: Tone }) {
  if (status === null || status === '') return <span className="empty">—</span>;
  return <Badge tone={tone ?? toneFor(status)}>{labelFor(status)}</Badge>;
}

export function Stat({ label, value, hint, tone = 'primary', href }: {
  label: string; value: ReactNode; hint?: ReactNode; tone?: Tone; href?: string;
}) {
  const body = (
    <>
      <div className="stat-label">{label}</div>
      <div className="stat-value">{value}</div>
      {hint && <div className="stat-hint">{hint}</div>}
    </>
  );
  return (
    <div className={`stat tone-${tone}`}>
      {href ? <a href={href}>{body}</a> : body}
    </div>
  );
}

/** Horizontal bars scaled to the largest value. A chart without a chart library. */
export function BarList({ items, total }: {
  items: { label: string; n: number; tone?: Tone }[]; total?: number;
}) {
  const max = total ?? Math.max(1, ...items.map((i) => i.n));
  if (!items.length) return <p className="empty">Nothing yet.</p>;
  return (
    <ul className="bars">
      {items.map((i) => (
        <li key={i.label} className={`tone-${i.tone ?? toneFor(i.label)}`}>
          <div className="bar-head"><span>{labelFor(i.label)}</span><span>{i.n}</span></div>
          <div className="bar-track">
            <div className="bar-fill" style={{ width: `${Math.round((i.n / max) * 100)}%` }} />
          </div>
        </li>
      ))}
    </ul>
  );
}

export function Card({ title, children, className = '' }: {
  title?: ReactNode; children: ReactNode; className?: string;
}) {
  return (
    <section className={`card ${className}`}>
      {title && <h3 className="card-title">{title}</h3>}
      {children}
    </section>
  );
}

export function PageHeader({ title, children, right }: {
  title: ReactNode; children?: ReactNode; right?: ReactNode;
}) {
  return (
    <div className="page-head">
      <div>
        <h1>{title}</h1>
        {children && <p>{children}</p>}
      </div>
      {right && <><div className="spacer" />{right}</>}
    </div>
  );
}

/** "42%" with no division by zero. */
export const pct = (n: number, of: number) => (of ? `${Math.round((n / of) * 100)}%` : '—');
