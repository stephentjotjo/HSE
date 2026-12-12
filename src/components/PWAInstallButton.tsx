import React, { useState } from 'react';
import { Download, QrCode, Smartphone, X } from 'lucide-react';
import { useOnlineStatus, usePWAInstall } from '../hooks/usePWAInstall';
import { MobileAppQrCard } from './MobileAppQrCard';

interface PWAInstallButtonProps {
  variant?: 'header' | 'card';
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({ variant = 'header' }) => {
  const { isInstallable, isInstalled, isIOS, isIOSSafari, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  const buttonClass =
    variant === 'header'
      ? 'inline-flex items-center gap-1.5 text-[11px] font-medium bg-white/15 hover:bg-white/25 text-white px-2.5 py-1 rounded cursor-pointer whitespace-nowrap transition-colors'
      : 'inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-[#222528] hover:bg-[#31363B] text-white text-xs font-semibold cursor-pointer transition-colors whitespace-nowrap';

  return (
    <>
      <div className="inline-flex items-center gap-1.5">
        {!isInstalled && isInstallable ? (
          <button type="button" onClick={() => void install()} className={buttonClass}>
            <Download className="w-3.5 h-3.5 text-[#4CAF50]" />
            <span>Install App</span>
          </button>
        ) : !isInstalled ? (
          <button type="button" onClick={() => setShowGuide(true)} className={buttonClass}>
            <Smartphone className="w-3.5 h-3.5 text-[#4CAF50]" />
            <span>{isIOS ? 'Install on iOS' : 'Get Mobile App'}</span>
          </button>
        ) : null}

        <button
          type="button"
          onClick={() => setShowGuide(true)}
          className={
            variant === 'header'
              ? 'inline-flex items-center gap-1 text-[11px] font-medium bg-white/15 hover:bg-white/25 text-white px-2 py-1 rounded cursor-pointer whitespace-nowrap transition-colors'
              : 'inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border border-neutral-300 bg-white hover:bg-neutral-50 text-[#222528] text-xs font-semibold cursor-pointer transition-colors whitespace-nowrap'
          }
          title="Scan QR code to open mobile app on iOS or Android"
        >
          <QrCode className="w-3.5 h-3.5 text-[#4CAF50]" />
          <span>QR Code</span>
        </button>
      </div>

      {showGuide && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 text-left overflow-y-auto">
          <div className="w-full max-w-lg rounded-lg bg-white border border-neutral-200 shadow-2xl overflow-hidden my-auto">
            <div className="px-4 py-3 bg-[#222528] text-white flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-semibold">
                <QrCode className="w-4 h-4 text-[#4CAF50]" />
                <span>THOR_ISO Mobile App QR &amp; Install (iOS &amp; Android)</span>
              </div>
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                className="text-neutral-400 hover:text-white cursor-pointer"
                aria-label="Close mobile QR modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 space-y-3 text-xs text-neutral-700 leading-relaxed">
              <MobileAppQrCard compact />

              {!isInstalled && isInstallable && (
                <button
                  type="button"
                  onClick={() => void install()}
                  className="w-full py-2 px-4 rounded bg-[#4CAF50] hover:bg-[#43A047] text-white font-semibold inline-flex items-center justify-center gap-2 cursor-pointer"
                >
                  <Download className="w-4 h-4" />
                  <span>Install Directly on This Device</span>
                </button>
              )}

              {isIOS && !isIOSSafari && (
                <div className="p-3 rounded bg-amber-50 border border-amber-200 text-amber-900">
                  <strong>iOS Browser Notice:</strong> You are viewing inside an in-app or third-party browser. Tap the <strong>Safari</strong> icon (or <strong>Share -&gt; Open in Safari</strong>) to add THOR_ISO to your Home Screen.
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div className="p-3 rounded bg-neutral-50 border border-neutral-200 space-y-1">
                  <div className="font-semibold text-[#222528]">iPhone / iPad (Current iOS)</div>
                  <p>
                    1. Scan the QR code with iPhone Camera to open in <strong>Safari</strong>.<br />
                    2. Tap <strong>Share</strong> (box with up arrow), scroll down, and tap <strong>Add to Home Screen</strong>.
                  </p>
                </div>

                <div className="p-3 rounded bg-neutral-50 border border-neutral-200 space-y-1">
                  <div className="font-semibold text-[#222528]">Android Chrome &amp; Play Store</div>
                  <p>
                    1. Scan with Camera / Google Lens to open in Chrome, then tap <strong>Install app</strong>.<br />
                    2. Play Store <span className="font-mono text-[11px]">.aab</span> supported via <span className="font-mono text-[11px]">manifest.webmanifest</span>.
                  </p>
                </div>
              </div>

              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => setShowGuide(false)}
                  className="px-4 py-2 rounded bg-[#222528] hover:bg-[#31363B] text-white font-semibold cursor-pointer"
                >
                  Done
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
};

export const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();

  if (isOnline) return null;

  return (
    <div className="fixed bottom-4 left-4 z-50 flex items-center gap-2 rounded bg-amber-600 px-3 py-1.5 text-xs font-medium text-white shadow-lg">
      <span className="h-2 w-2 rounded-full bg-white animate-pulse" />
      <span>Offline Mode — Cached SHE File &amp; logs active</span>
    </div>
  );
};
