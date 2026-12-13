/** The JACo's Soundcloud mark — the generated PNG, not drawn in code. */
export default function Logo({ size = 36, variant = 'full' }: { size?: number; variant?: 'full' | 'mark' }) {
  const cloud = (
    <img
      src="/favicon-192.png"
      width={size}
      height={size}
      alt=""
      aria-hidden="true"
      className="logo-mark"
      loading="eager"
      decoding="async"
    />
  );

  if (variant === 'mark') return cloud;

  /*
   * The header is the wordmark and nothing else: the drawn `[\]` glyph that sat
   * beside it said the same thing twice, and the user asked for it gone. The
   * glyph still exists as a standalone mark on the boot splash.
   */
  return (
    <a className="logo" href="/" aria-label="JACo's Soundcloud — home">
      <span className="logo-word">
        <span className="logo-bold">JACo&rsquo;s</span>
        <span className="logo-light">&nbsp;Soundcloud</span>
      </span>
    </a>
  );
}
