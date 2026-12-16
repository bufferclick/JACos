import { useEffect, useState } from 'react';

/**
 * A round picture for a person, wherever one is needed in a list.
 *
 * An account has three possible pictures, in this order: the cover it chose as
 * its profile picture, the cover of the song it plays most, and — when neither
 * exists — the same four-cover mosaic its profile shows. It used to be an
 * initial letter, which threw away perfectly good artwork: `@doue` has no
 * profile picture and still has played four songs with covers, so their entry
 * was a letter next to people's album art for no reason.
 *
 * Only a genuinely empty account (no picture, no plays) gets a letter.
 */
export default function AvatarMosaic({
  src,
  art,
  name,
  size = 34,
}: {
  src?: string | null;
  /** up to four covers from Most played */
  art?: string[] | null;
  /** the display name, for the letter fallback and the alt text */
  name: string;
  size?: number;
}) {
  const list = (art ?? []).filter((u): u is string => typeof u === 'string' && u.length > 0).slice(0, 4);
  const [broken, setBroken] = useState(false);
  const [brokenCovers, setBrokenCovers] = useState<string[]>([]);
  useEffect(() => {
    setBroken(false);
    setBrokenCovers([]);
  }, [src]);

  const covers = list.filter((u) => !brokenCovers.includes(u));
  const style = { width: size, height: size };

  if (src && !broken) {
    return (
      <img
        className="leaderboard-avatar"
        src={src}
        alt=""
        width={size}
        height={size}
        loading="lazy"
        style={style}
        onError={() => setBroken(true)}
      />
    );
  }

  if (covers.length > 0) {
    const cells = covers.length >= 4 ? 4 : covers.length;
    return (
      <span
        className={`leaderboard-mosaic cells-${cells}`}
        style={style}
        aria-hidden="true"
        title={`${name} — no profile picture; art from their most played`}
      >
        {covers.map((u, i) => (
          <img
            key={`${u}-${i}`}
            src={u}
            alt=""
            loading="lazy"
            onError={() => setBrokenCovers((prev) => (prev.includes(u) ? prev : [...prev, u]))}
          />
        ))}
      </span>
    );
  }

  return (
    <span className="leaderboard-mark" style={style} aria-hidden="true">
      {name.trim().slice(0, 1).toUpperCase() || '?'}
    </span>
  );
}
