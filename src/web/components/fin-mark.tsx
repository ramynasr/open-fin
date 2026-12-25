/** The Open Fin mark: a single dorsal fin. Decorative, so always pair it with text. */
export function FinMark({ className }: { className?: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 21 20" className={className} fill="currentColor">
      <path d="M0.5 19C2.5 9 8.5 2.5 19.5 0.5c-3.5 6-3.5 12.5 1 18.5Z" />
    </svg>
  );
}
