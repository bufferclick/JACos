/**
 * "Site Owner" — the badge, not a permission.
 *
 * It used to be impossible to tell who runs the place except by knowing the
 * handle, and knowing the handle was also how the server decided who could
 * moderate. The permission is a flag on the account now; this is the label that
 * goes with it.
 */
export default function OwnerBadge({ compact = false }: { compact?: boolean }) {
  return (
    <span className={`owner-badge${compact ? ' is-compact' : ''}`} title="Site Owner">
      <svg viewBox="0 0 16 16" width={compact ? 10 : 11} height={compact ? 10 : 11} aria-hidden="true">
        <path d="M8 1.6 9.7 5l3.7.5-2.7 2.6.6 3.7L8 10.1l-3.3 1.7.6-3.7L2.6 5.5 6.3 5z" fill="currentColor" />
      </svg>
      {!compact && 'Site Owner'}
    </span>
  );
}
