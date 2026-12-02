import { useEffect, useId, useRef, useState } from 'react';

interface TurnstileApi {
  render: (
    element: HTMLElement,
    options: {
      sitekey: string;
      callback: (token: string) => void;
      'expired-callback': () => void;
      'error-callback': () => void;
    },
  ) => string;
  reset: (widgetId?: string) => void;
  remove: (widgetId: string) => void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

interface PublicSubmissionVerificationProps {
  turnstileToken: string;
  onTokenChange: (token: string) => void;
  resetVersion: number;
  website: string;
  onWebsiteChange: (value: string) => void;
}

let turnstileScriptPromise: Promise<void> | null = null;

function loadTurnstile(): Promise<void> {
  if (window.turnstile) return Promise.resolve();
  if (turnstileScriptPromise) return turnstileScriptPromise;

  turnstileScriptPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () => {
      turnstileScriptPromise = null;
      reject(new Error('Turnstile could not be loaded.'));
    };
    document.head.appendChild(script);
  });
  return turnstileScriptPromise;
}

export function PublicSubmissionVerification({
  turnstileToken,
  onTokenChange,
  resetVersion,
  website,
  onWebsiteChange,
}: PublicSubmissionVerificationProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const widgetIdRef = useRef<string | null>(null);
  const [verificationError, setVerificationError] = useState<string | null>(null);
  const siteKey = import.meta.env.VITE_TURNSTILE_SITE_KEY?.trim() ?? '';
  const honeypotId = useId();

  useEffect(() => {
    onTokenChange('');
    if (!siteKey || !containerRef.current) return;

    let disposed = false;
    setVerificationError(null);
    loadTurnstile()
      .then(() => {
        if (disposed || !containerRef.current || !window.turnstile) return;
        widgetIdRef.current = window.turnstile.render(containerRef.current, {
          sitekey: siteKey,
          callback: onTokenChange,
          'expired-callback': () => onTokenChange(''),
          'error-callback': () => {
            onTokenChange('');
            setVerificationError('The spam check could not be completed. Please reload and try again.');
          },
        });
      })
      .catch(() => {
        if (!disposed) {
          onTokenChange('');
          setVerificationError('The spam check could not be loaded. Please try again later.');
        }
      });

    return () => {
      disposed = true;
      const widgetId = widgetIdRef.current;
      widgetIdRef.current = null;
      if (widgetId && window.turnstile) window.turnstile.remove(widgetId);
    };
  }, [siteKey, onTokenChange]);

  useEffect(() => {
    if (resetVersion === 0) return;
    onTokenChange('');
    setVerificationError(null);
    const widgetId = widgetIdRef.current;
    if (!widgetId || !window.turnstile) return;
    try {
      window.turnstile.reset(widgetId);
    } catch {
      setVerificationError('The spam check could not be refreshed. Please reload and try again.');
    }
  }, [onTokenChange, resetVersion]);

  return (
    <div className="space-y-2">
      <div
        className="absolute -left-[10000px] top-auto h-px w-px overflow-hidden"
        aria-hidden="true"
      >
        <label htmlFor={honeypotId}>Leave this field empty</label>
        <input
          id={honeypotId}
          name="website"
          type="text"
          tabIndex={-1}
          autoComplete="off"
          value={website}
          onChange={(event) => onWebsiteChange(event.target.value)}
        />
      </div>
      {siteKey ? (
        <div role="group" aria-label="Spam protection verification">
          <div ref={containerRef} />
          {verificationError && (
            <p role="alert" className="text-xs text-red-700 font-medium">
              {verificationError}
            </p>
          )}
          {!verificationError && turnstileToken && (
            <p className="text-xs text-[#031130]/60">Spam check complete.</p>
          )}
        </div>
      ) : (
        <p role="status" className="text-xs text-[#031130]/65">
          Online submissions are unavailable until spam verification is configured. WhatsApp drafts remain available.
        </p>
      )}
    </div>
  );
}
