'use client';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  filterRows, labelFor, sortRows, toCsv, toneFor,
  type Cell, type ColumnKind, type Tone,
} from '@/lib/sheet';

/** A server action taking the submitted form. Passed straight from a server page. */
type Action = (formData: FormData) => void | Promise<void>;

export type SheetColumn = {
  key: string;
  label: string;
  kind?: ColumnKind;
  /** Another cell key shown in small text under this one (e.g. email under name). */
  sub?: string;
  /** Allow wrapping for long text such as notes. */
  wrap?: boolean;
  /**
   * Makes the cell editable in place. The action receives `id`, `field` (this
   * column's key) and `value`, and must check the caller's role itself.
   */
  edit?: Action;
};

export type SheetRow = {
  id: string;
  cells: Record<string, Cell>;
  /** Cell key -> URL; that cell renders as a link. */
  links?: Record<string, string>;
  /** Used by the filter chips. */
  tags?: string[];
  /** A coloured stripe on the row's first cell, or a tinted row for 'primary'. */
  tone?: Tone;
  /** Server-rendered buttons and forms for this row. */
  actions?: ReactNode;
};

type Chip = { tag: string; label: string };
type View = { sort: string | null; dir: 'asc' | 'desc'; q: string; tag: string | null; dense: boolean };

/**
 * The admin spreadsheet: sticky header, frozen first column, click-to-sort,
 * search, filter chips, CSV download, optional row selection with bulk
 * actions, and in-place cell editing. Sort, search, chip and density are kept
 * per sheet in localStorage under `storageKey`.
 *
 * Everything here is presentation over rows the server already filtered
 * through the access policies; hiding a row client-side grants nothing.
 */
export function DataSheet({
  columns, rows, chips = [], defaultTag = null, defaultSort = null, storageKey, csvName = 'export',
  bulk = [], actionsLabel = '', empty = 'Nothing here yet.',
}: {
  columns: SheetColumn[];
  rows: SheetRow[];
  chips?: Chip[];
  defaultTag?: string | null;
  defaultSort?: { key: string; dir: 'asc' | 'desc' } | null;
  storageKey?: string;
  csvName?: string;
  /** Actions on the ticked rows. `fields` renders extra inputs (e.g. a template picker) inside the form. */
  bulk?: { label: string; action: Action; fields?: ReactNode }[];
  actionsLabel?: string;
  empty?: string;
}) {
  const initial: View = {
    sort: defaultSort?.key ?? null, dir: defaultSort?.dir ?? 'asc', q: '', tag: defaultTag, dense: false,
  };
  const [view, setView] = useState<View>(initial);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const loaded = useRef(false);

  // Restore the saved view once, after hydration (localStorage is browser-only).
  // An explicit defaultTag from the URL wins over the saved chip.
  useEffect(() => {
    if (!storageKey) { loaded.current = true; return; }
    try {
      const saved = JSON.parse(localStorage.getItem(`sheet:${storageKey}`) ?? 'null') as Partial<View> | null;
      if (saved) setView((v) => ({ ...v, ...saved, tag: defaultTag ?? saved.tag ?? null }));
    } catch { /* a corrupt saved view is just ignored */ }
    loaded.current = true;
  }, [storageKey, defaultTag]);

  useEffect(() => {
    if (storageKey && loaded.current) localStorage.setItem(`sheet:${storageKey}`, JSON.stringify(view));
  }, [storageKey, view]);

  const visible = useMemo(() => {
    const kind = columns.find((c) => c.key === view.sort)?.kind ?? 'text';
    return sortRows(filterRows(rows, view.q, view.tag), view.sort, view.dir, kind);
  }, [rows, columns, view]);
  const counts = useMemo(() => Object.fromEntries(
    chips.map((c) => [c.tag, rows.filter((r) => r.tags?.includes(c.tag)).length])), [chips, rows]);

  const toggleSort = (key: string) => setView((v) =>
    v.sort !== key ? { ...v, sort: key, dir: 'asc' }
      : v.dir === 'asc' ? { ...v, dir: 'desc' }
      : { ...v, sort: null, dir: 'asc' });

  const download = () => {
    const blob = new Blob([toCsv(columns, visible)], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${csvName}-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const selectable = bulk.length > 0;
  const visibleIds = visible.map((r) => r.id);
  const allOn = selectable && visibleIds.length > 0 && visibleIds.every((id) => selected.has(id));
  const toggleAll = () => setSelected(allOn ? new Set() : new Set(visibleIds));
  const toggleOne = (id: string) => setSelected((s) => {
    const n = new Set(s);
    if (n.has(id)) n.delete(id); else n.add(id);
    return n;
  });
  const hasActions = rows.some((r) => r.actions);

  return (
    <div className={`sheet${view.dense ? ' dense' : ''}`}>
      <div className="sheet-toolbar">
        <input type="search" placeholder="Search…" value={view.q} aria-label="Search rows"
          onChange={(e) => setView((v) => ({ ...v, q: e.target.value }))} />
        <span className="sheet-count">
          {visible.length === rows.length ? `${rows.length} rows` : `showing ${visible.length} of ${rows.length}`}
        </span>
        <div className="spacer" />
        <button type="button" className="ghost sm" onClick={() => setView((v) => ({ ...v, dense: !v.dense }))}
          title="Toggle row density">{view.dense ? 'Comfortable' : 'Compact'}</button>
        {storageKey && (
          <button type="button" className="ghost sm" onClick={() => setView(initial)}
            title="Clear search, sort and filter">Reset view</button>
        )}
        <button type="button" className="sm" onClick={download}>Download CSV</button>
      </div>

      {chips.length > 0 && (
        <div className="chips" role="group" aria-label="Filter">
          <button type="button" className={`chip${view.tag === null ? ' on' : ''}`}
            onClick={() => setView((v) => ({ ...v, tag: null }))}>All<span className="n">{rows.length}</span></button>
          {chips.map((c) => (
            <button type="button" key={c.tag} className={`chip${view.tag === c.tag ? ' on' : ''}`}
              onClick={() => setView((v) => ({ ...v, tag: v.tag === c.tag ? null : c.tag }))}>
              {c.label}<span className="n">{counts[c.tag]}</span>
            </button>
          ))}
        </div>
      )}

      {selectable && (
        // Always rendered, so ticking the first row does not shift the rows under the cursor.
        <div className={`bulkbar${selected.size ? '' : ' idle'}`}>
          <span className="count">{selected.size ? `${selected.size} selected` : 'Tick rows to act on several at once'}</span>
          {bulk.map((b) => (
            <form key={b.label} action={b.action} className="row">
              {[...selected].map((id) => <input key={id} type="hidden" name="id" value={id} />)}
              {b.fields}
              <button className="sm primary" disabled={!selected.size}>{b.label}</button>
            </form>
          ))}
          {selected.size > 0 && (
            <button type="button" className="ghost sm" onClick={() => setSelected(new Set())}>Clear</button>
          )}
        </div>
      )}

      <div className="sheet-scroll">
        {visible.length === 0 ? <div className="sheet-empty">{rows.length ? 'No rows match.' : empty}</div> : (
          <table>
            <thead>
              <tr>
                {selectable && (
                  <th className="sel frozen nosort">
                    <input type="checkbox" checked={allOn} onChange={toggleAll} aria-label="Select all visible rows" />
                  </th>
                )}
                {columns.map((c, i) => (
                  <th key={c.key} onClick={() => toggleSort(c.key)}
                    className={[c.kind === 'num' ? 'num' : '', i === 0 ? (selectable ? 'frozen2' : 'frozen') : ''].join(' ')}
                    aria-sort={view.sort === c.key ? (view.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
                    {c.label}
                    {view.sort === c.key && <span className="sort">{view.dir === 'asc' ? '▲' : '▼'}</span>}
                  </th>
                ))}
                {hasActions && <th className="nosort act">{actionsLabel}</th>}
              </tr>
            </thead>
            <tbody>
              {visible.map((r) => (
                <tr key={r.id} className={r.tone ? `tone-row-${r.tone}` : undefined}>
                  {selectable && (
                    <td className="sel frozen">
                      <input type="checkbox" checked={selected.has(r.id)} onChange={() => toggleOne(r.id)}
                        aria-label="Select row" />
                    </td>
                  )}
                  {columns.map((c, i) => (
                    <td key={c.key}
                      className={[c.kind === 'num' ? 'num' : '', c.wrap ? 'wrap' : '',
                        i === 0 ? (selectable ? 'frozen2' : 'frozen') : ''].join(' ')}>
                      <CellView row={r} col={c} />
                    </td>
                  ))}
                  {hasActions && <td className="act"><div className="actions">{r.actions}</div></td>}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

function CellView({ row, col }: { row: SheetRow; col: SheetColumn }) {
  const v = row.cells[col.key] ?? null;
  const href = row.links?.[col.key];
  const sub = col.sub ? row.cells[col.sub] : null;

  if (col.edit) return <EditableCell id={row.id} field={col.key} value={v} action={col.edit} />;

  let main: ReactNode;
  if (col.kind === 'badge') {
    main = v === null || v === '' ? <span className="empty">—</span>
      : <span className={`badge tone-${toneFor(v)}`}>{labelFor(v)}</span>;
  } else if (v === null || v === '') {
    main = <span className="empty">—</span>;
  } else {
    main = String(v);
  }
  return (
    <>
      {href ? <a href={href}>{main}</a> : main}
      {sub !== null && sub !== '' && sub !== undefined && <span className="sub">{String(sub)}</span>}
    </>
  );
}

/** Click to edit; Enter or leaving the field saves, Escape cancels. */
function EditableCell({ id, field, value, action }: { id: string; field: string; value: Cell; action: Action }) {
  const [editing, setEditing] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const original = value === null ? '' : String(value);

  if (!editing) {
    return (
      <span className="cell-view" role="button" tabIndex={0} title="Click to edit"
        onClick={() => setEditing(true)} onKeyDown={(e) => { if (e.key === 'Enter') setEditing(true); }}>
        {original || <span className="empty">—</span>}
      </span>
    );
  }
  return (
    <form ref={form} action={action} className="cell-edit">
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="field" value={field} />
      <input name="value" defaultValue={original} autoFocus aria-label={`Edit ${field}`}
        onKeyDown={(e) => { if (e.key === 'Escape') setEditing(false); }}
        onBlur={(e) => {
          if (e.currentTarget.value === original) setEditing(false);
          else form.current?.requestSubmit();
        }} />
    </form>
  );
}
