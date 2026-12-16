import { useDocumentTitle } from '../lib/router';
import Leaderboard from '../components/Leaderboard';

export default function LeaderboardPage() {
  useDocumentTitle('Leaderboard');
  return (
    <div className="page container narrow">
      <header className="page-head">
        <div>
          <p className="page-eyebrow">Who is doing what</p>
          <h1 className="page-title">Leaderboard</h1>
          <p className="page-sub">
            Time spent listening, then songs played, fame and hype. <strong>Listening</strong> is the clock: every
            second of audio that actually played is counted, so a long favourite beats forty skips. Private
            profiles are not ranked — hiding your numbers means they are not yours to compare.
          </p>
        </div>
      </header>
      <Leaderboard limit={20} />
    </div>
  );
}
