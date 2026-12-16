const WINDOWS_SETUP_URL = 'https://github.com/bufferclick/JACos/releases/latest/download/jacossetup.exe';
const BOOKMARK_FILE_URL = '/jacos-bookmark.html';

function isWindowsDevice(): boolean {
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  const platform = nav.userAgentData?.platform || nav.platform || '';
  return /^win/i.test(platform) || /\bWindows(?: NT)?\b/i.test(nav.userAgent);
}

/** Platform-specific Get App download, shared by the desktop rail and phone menu. */
export default function InstallAppButton({ compact = false }: { compact?: boolean }) {
  const windows = isWindowsDevice();

  return (
    <a
      className={`get-app-button${compact ? ' get-app-button--compact' : ''}`}
      href={windows ? WINDOWS_SETUP_URL : BOOKMARK_FILE_URL}
      download={windows ? undefined : 'jacos-bookmark.html'}
      title={windows ? 'Download the JACos Windows installer' : 'Download a JACos bookmark'}
      aria-label={windows ? 'Get App: download the Windows installer' : 'Get App: download a JACos bookmark'}
    >
      <svg width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        {windows ? (
          <>
            <path d="M10 2.5v9m0 0 3.2-3.2M10 11.5 6.8 8.3" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
            <path d="M4 12.7v2.1c0 .9.7 1.7 1.7 1.7h8.6c.9 0 1.7-.7 1.7-1.7v-2.1" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </>
        ) : (
          <>
            <path d="M5.5 3.3h9a1.2 1.2 0 0 1 1.2 1.2v12.2L10 13.1l-5.7 3.6V4.5a1.2 1.2 0 0 1 1.2-1.2Z" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
            <path d="M7.4 6.7h5.2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </>
        )}
      </svg>
      <span>Get App</span>
    </a>
  );
}
