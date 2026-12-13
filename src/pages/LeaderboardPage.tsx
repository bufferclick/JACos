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
            Listening, fame and hype, counted across the site. Private profiles are not ranked — hiding your
            numbers means they are not yours to compare.
          </p>
        </div>
      </header>
      <Leaderboard limit={20} />
    </div>
  );
}
