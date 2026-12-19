// Fit small exported tables to their current pane. Wide/manual tables keep scrolling.
export function fitImportedColumns<T extends { w: number; left: number; notion_import_manual_width?: unknown }>(columns: T[], available: number): T[] {
  if (!available || columns.length < 1 || columns.length > 2 || columns.some(c => c.notion_import_manual_width)) return columns;
  const budget = Math.max(140, available - 72); // title, plus native 64px controls and 8px gutter
  const other = columns.length === 2 ? Math.max(100, Math.min(columns[1].w, budget - 140)) : 0;
  const first = Math.max(140, budget - other);
  return columns.map((c, i) => ({ ...c, w: i === 0 ? first : other, left: i === 0 ? 0 : first }));
}

export function databasePanePadding(width: number, maximum: number): number {
  return width ? Math.floor(Math.max(24, Math.min(maximum, (width - 440) / 2)) / 4) * 4 : maximum;
}
