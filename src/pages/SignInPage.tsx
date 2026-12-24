import { useEffect } from 'react';
import { jacosProfilePath, openSignIn, useDocumentTitle } from '../lib/router';
import { isSignedIn, currentUsername } from '../lib/account';
import Logo from '../components/Logo';

/** /signin — a real route so the account sheet can be linked to. */
export default function SignInPage() {
  useDocumentTitle('Sign in');
  useEffect(() => {
    if (!isSignedIn()) openSignIn();
  }, []);

  return (
    <div className="page container resolve-page">
      <Logo size={52} variant="mark" />
      {isSignedIn() ? (
        <p className="resolve-text">
          You are signed in as <strong>{currentUsername()}</strong>.{' '}
          <a className="linkish" href={jacosProfilePath(currentUsername() ?? '')}>Open your profile</a>
        </p>
      ) : (
        <p className="resolve-text">
          <button className="btn btn-orange-solid btn-sm" onClick={() => openSignIn()}>Open the account sheet</button>
        </p>
      )}
    </div>
  );
}
