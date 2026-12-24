import { useMemo, useState } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';

/** Native-window controls and a draggable title area for the borderless desktop shell. */
export default function DesktopWindowBar() {
  const desktop = isTauri();
  const appWindow = useMemo(() => desktop ? getCurrentWindow() : null, [desktop]);
  const [maximized, setMaximized] = useState(false);

  if (!desktop || !appWindow) return null;

  const minimize = () => {
    void appWindow.minimize().catch((error) => console.error('Could not minimize JACos:', error));
  };

  const toggleMaximize = async () => {
    try {
      await appWindow.toggleMaximize();
      setMaximized((current) => !current);
    } catch (error) {
      console.error('Could not resize the JACos window:', error);
    }
  };

  const close = () => {
    void appWindow.close().catch((error) => console.error('Could not close JACos:', error));
  };

  return (
    <div className="desktop-windowbar" role="toolbar" aria-label="JACos window controls">
      <div
        className="desktop-windowbar-drag"
        data-tauri-drag-region
        onDoubleClick={() => void toggleMaximize()}
        title="JACos"
      >
        <img src="/favicon-32.png" alt="" width="17" height="17" draggable={false} />
        <span data-tauri-drag-region>JACos</span>
      </div>
      <div className="desktop-windowbar-controls">
        <button type="button" className="desktop-window-control" aria-label="Minimize window" title="Minimize" onClick={minimize}>
          <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 11.5h10" /></svg>
        </button>
        <button
          type="button"
          className="desktop-window-control"
          aria-label={maximized ? 'Restore window' : 'Maximize window'}
          title={maximized ? 'Restore' : 'Maximize'}
          onClick={() => void toggleMaximize()}
        >
          {maximized ? (
            <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5 3.5h7.5V11M3.5 5v7.5H11" /></svg>
          ) : (
            <svg viewBox="0 0 16 16" aria-hidden="true"><rect x="3.5" y="3.5" width="9" height="9" /></svg>
          )}
        </button>
        <button type="button" className="desktop-window-control is-close" aria-label="Close JACos" title="Close" onClick={close}>
          <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 4 8 8M12 4l-8 8" /></svg>
        </button>
      </div>
    </div>
  );
}
