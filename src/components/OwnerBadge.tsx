/**
 * The badge beside an account's name.
 *
 * There are two kinds now:
 *
 *  - a **named badge** the server hands back (`badge: "Buffer's Personal
 *    Account"`), which is just a label and can belong to any account;
 *  - **Site Owner**, the flag that also carries the powers.
 *
 * An account with both shows both. Keeping them separate matters: the personal
 * account has the same abilities as the site owner but should not be introduced
 * to every visitor as *the* site owner.
 */
export default function OwnerBadge({
  compact = false,
  label,
}: {
  compact?: boolean;
  /** when present, this is the text — otherwise "Site Owner" */
  label?: string | null;
}) {
  const text = label?.trim() || 'Site Owner';
  return (
    <span className={`owner-badge${compact ? ' is-compact' : ''}`} title={text}>
      <svg viewBox="0 0 16 16" width={compact ? 10 : 11} height={compact ? 10 : 11} aria-hidden="true">
        <path d="M8 1.6 9.7 5l3.7.5-2.7 2.6.6 3.7L8 10.1l-3.3 1.7.6-3.7L2.6 5.5 6.3 5z" fill="currentColor" />
      </svg>
      {!compact && text}
    </span>
  );
}
