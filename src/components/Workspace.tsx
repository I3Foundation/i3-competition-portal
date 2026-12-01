import type { ReactNode } from 'react';

/** The admin layout: the spreadsheet on the left, the summary panel on the right. */
export function Workspace({ sheet, summary }: { sheet: ReactNode; summary: ReactNode }) {
  return (
    <div className="workspace">
      <div>{sheet}</div>
      <aside aria-label="Summary">{summary}</aside>
    </div>
  );
}
