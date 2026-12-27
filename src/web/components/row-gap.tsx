/**
 * Stands in for the rows of a table that are not drawn. It moves and changes its height as others are
 * drawn, so the browser must not hold on to it to keep the page still: it would scroll to and fro.
 */
export function RowGap({ height }: { height: number }) {
  if (height <= 0) return null;
  return (
    <tr aria-hidden className="[overflow-anchor:none]">
      <td style={{ height, padding: 0 }} />
    </tr>
  );
}
