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

  return (
    <a className="logo" href="/" aria-label="JACo's Soundcloud — home">
      <span className="logo-glyph" style={{ fontSize: Math.round(size * 0.78) }}>
        [\\]
      </span>
      <span className="logo-word">
        <span className="logo-bold">JACo&rsquo;s</span>
        <span className="logo-light">&nbsp;Soundcloud</span>
      </span>
    </a>
  );
}
