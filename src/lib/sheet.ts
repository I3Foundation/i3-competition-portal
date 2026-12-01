/**
 * Pure helpers behind DataSheet: tones, sorting, filtering, CSV. No React and
 * no server imports, so they are shared by server pages, the client sheet and
 * the tests.
 */

export type Tone = 'green' | 'amber' | 'red' | 'blue' | 'slate' | 'violet' | 'primary';
export type Cell = string | number | null;
export type ColumnKind = 'text' | 'num' | 'date' | 'badge';
export type SheetRowData = { id: string; cells: Record<string, Cell>; tags?: string[] };
export type SheetColumnData = { key: string; label: string; kind?: ColumnKind; sub?: string };

/** One colour per status-like value, used for badges everywhere. */
const TONES: Record<string, Tone> = {
  // thread_status
  draft: 'slate', sent: 'blue', replied: 'green', interested: 'green', declined: 'red',
  no_response: 'amber', bounced: 'red',
  // recruiting states shown in the sheet
  'never contacted': 'slate', waiting: 'amber', 'no reply': 'amber', 'opted out': 'red',
  // suppression reasons
  unsubscribed: 'red', hard_bounce: 'red', invalid_address: 'red', soft_bounce: 'amber', manual: 'red',
  // roles
  admin: 'violet', mentor: 'blue', student: 'primary',
  // claims and slots
  active: 'green', released: 'slate', converted: 'green', expired: 'amber',
  open: 'green', booked: 'blue', cancelled: 'slate',
  unclaimed: 'slate', claimed: 'blue', yes: 'green', no: 'slate',
  // contact kinds (templates)
  teacher: 'blue', business_owner: 'violet',
};

export function toneFor(value: Cell): Tone {
  if (value === null) return 'slate';
  return TONES[String(value).toLowerCase()] ?? 'slate';
}

/** "no_response" -> "no response". */
export const labelFor = (value: Cell) => (value === null ? '' : String(value).replace(/_/g, ' '));

/** Ascending comparison with empty values always last. */
export function compareCells(a: Cell, b: Cell, kind: ColumnKind = 'text'): number {
  const ea = a === null || a === '', eb = b === null || b === '';
  if (ea || eb) return ea === eb ? 0 : ea ? 1 : -1;
  if (kind === 'num') return Number(a) - Number(b);
  return String(a).localeCompare(String(b), 'en', { sensitivity: 'base', numeric: true });
}

export function sortRows<R extends SheetRowData>(
  rows: R[], key: string | null, dir: 'asc' | 'desc', kind: ColumnKind = 'text',
): R[] {
  if (!key) return rows;
  const sign = dir === 'asc' ? 1 : -1;
  return [...rows].sort((x, y) => {
    const a = x.cells[key] ?? null, b = y.cells[key] ?? null;
    const ea = a === null || a === '', eb = b === null || b === '';
    if (ea || eb) return ea === eb ? 0 : ea ? 1 : -1; // empties last in both directions
    return sign * compareCells(a, b, kind);
  });
}

/** Every word of `query` must appear somewhere in the row; `tag` must be on it. */
export function filterRows<R extends SheetRowData>(rows: R[], query: string, tag: string | null): R[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return rows.filter((r) => {
    if (tag && !(r.tags ?? []).includes(tag)) return false;
    if (!words.length) return true;
    const hay = Object.values(r.cells).map((v) => labelFor(v)).join(' ').toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

/**
 * RFC 4180 CSV. Cells a spreadsheet would read as a formula (=, +, -, @) are
 * prefixed with a quote so an imported name cannot run in Excel.
 */
export function toCsv(columns: SheetColumnData[], rows: SheetRowData[]): string {
  const esc = (v: Cell) => {
    let s = v === null ? '' : String(v);
    if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const cols = columns.flatMap((c) => (c.sub ? [c, { key: c.sub, label: `${c.label} (detail)` }] : [c]));
  return [
    cols.map((c) => esc(c.label)).join(','),
    ...rows.map((r) => cols.map((c) => esc(r.cells[c.key] ?? null)).join(',')),
  ].join('\r\n');
}
