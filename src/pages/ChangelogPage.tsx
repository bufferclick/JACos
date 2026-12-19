import { useDocumentTitle } from '../lib/router';
import { RELEASES } from '../lib/changelog';
import { appVersion } from '../lib/buildInfo';

/**
 * `/changelog` — every update, newest first.
 *
 * The point is that a user can see what changed without leaving the app or
 * reading a git log. Each release states its month, one line of shape, the
 * things it added and — separately — the things it fixed, because a repair is
 * not a feature and listing them together flatters the release.
 */
export default function ChangelogPage() {
  useDocumentTitle('Changelog');

  return (
    <div className="page container narrow changelog-page">
      <header className="changelog-head">
        <h1>Changelog</h1>
        <p>
          Everything that changed, newest first. You are running <strong>v{appVersion}</strong>.
        </p>
      </header>

      <ol className="changelog-list">
        {RELEASES.map((release) => {
          const isLatest = !release.milestone && release.version === appVersion;
          const heading = release.milestone ? 'JACos v1' : `v${release.version}`;
          const id = release.milestone ? 'v1' : `v${release.version}`;
          return (
            <li
              key={release.milestone ? 'jacos-v1-milestone' : release.version}
              id={id}
              className={`release${isLatest ? ' is-latest' : ''}${release.milestone ? ' is-milestone' : ''}`}
            >
              <div className="release-head">
                <h2>
                  {heading}
                  {isLatest && <span className="release-tag">latest</span>}
                  {release.milestone && <span className="release-tag release-tag-milestone">milestone</span>}
                </h2>
                <time dateTime={release.month}>{formatMonth(release.month)}</time>
              </div>
              <p className="release-headline">{release.headline}</p>

              {release.items.length > 0 && (
                <ul className="release-items">
                  {release.items.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              )}

              {release.fixes && release.fixes.length > 0 && (
                <>
                  <h3 className="release-sub">Fixed</h3>
                  <ul className="release-items release-fixes">
                    {release.fixes.map((item) => (
                      <li key={item}>{item}</li>
                    ))}
                  </ul>
                </>
              )}
            </li>
          );
        })}
      </ol>

      <p className="changelog-note">
        Version numbers are in <code>package.json</code>. The <a href="/">home page</a> footer shows the build you are
        actually running — if it is older than the top entry here, the deployed copy is stale, not the code.
      </p>
    </div>
  );
}

function formatMonth(isoMonth: string): string {
  const match = /^(\d{4})-(\d{2})$/.exec(isoMonth);
  if (!match) return isoMonth;
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (month < 1 || month > 12) return isoMonth;
  const date = new Date(Date.UTC(year, month - 1, 1));
  if (Number.isNaN(date.getTime())) return isoMonth;
  return new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(date);
}
