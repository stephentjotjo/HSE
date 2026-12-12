import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { AlertTriangle, Check, Copy, Download, QrCode, Smartphone } from 'lucide-react';

interface MobileAppQrCardProps {
  compact?: boolean;
}

const LEGACY_SHARED_URL = 'https://ais-pre-2irl56zov7je43fsbybtoh-157873041592.europe-west2.run.app';
const CONFIGURED_PUBLIC_URL = (import.meta.env.VITE_PUBLIC_APP_URL || '').trim().replace(/\/$/, '');

function sanitizeHttpUrl(raw: string, fallback: string): string {
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString().replace(/\/$/, '');
    }
  } catch {
    // ignore invalid URL
  }
  return fallback;
}

function getDefaultStandaloneUrl(): string {
  if (CONFIGURED_PUBLIC_URL) return CONFIGURED_PUBLIC_URL;
  if (typeof window !== 'undefined') {
    const { origin, hostname } = window.location;
    if (!hostname.startsWith('ais-dev-')) {
      return origin;
    }
  }
  return LEGACY_SHARED_URL;
}

export const MobileAppQrCard: React.FC<MobileAppQrCardProps> = ({ compact = false }) => {
  const defaultPublicUrl = getDefaultStandaloneUrl();
  const currentOrigin =
    typeof window !== 'undefined' ? window.location.origin : defaultPublicUrl;
  const [targetUrl, setTargetUrl] = useState<string>(() => defaultPublicUrl);
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [copied, setCopied] = useState(false);

  const safeUrl = sanitizeHttpUrl(targetUrl, defaultPublicUrl);
  const isDevPrivateUrl = safeUrl.includes('://ais-dev-');

  useEffect(() => {
    let cancelled = false;
    QRCode.toDataURL(safeUrl, {
      width: compact ? 320 : 384,
      margin: 4, // ISO/IEC 18004 standard 4-module quiet zone for reliable iOS Camera scanning
      color: {
        dark: '#000000',
        light: '#FFFFFF',
      },
      errorCorrectionLevel: 'M',
    })
      .then((url) => {
        if (!cancelled) setQrDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setQrDataUrl('');
      });
    return () => {
      cancelled = true;
    };
  }, [safeUrl, compact]);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(safeUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard blocked in some iframe contexts; input remains selectable
    }
  }

  function handleDownloadPng() {
    if (!qrDataUrl) return;
    const link = document.createElement('a');
    link.href = qrDataUrl;
    link.download = 'thor-iso-mobile-app-qr.png';
    link.click();
  }

  return (
    <div className="bg-white rounded-md border border-[#E5E7EB] p-4 space-y-3 text-xs">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 font-semibold text-[#222528] text-sm">
          <QrCode className="w-4 h-4 text-[#4CAF50] shrink-0" />
          <span>Scan QR Code to Open on iOS &amp; Android</span>
        </div>
        <span className="text-[11px] font-medium text-[#2E7D32]">iOS Safari &amp; Android</span>
      </div>

      <div className="flex flex-col sm:flex-row items-center gap-4">
        <div className="p-2 bg-white rounded-lg border border-neutral-200 shrink-0 flex items-center justify-center">
          {qrDataUrl ? (
            <img
              src={qrDataUrl}
              alt="QR code to open THOR_ISO ESH Compliance mobile app on iPhone or Android"
              referrerPolicy="no-referrer"
              className={`${compact ? 'w-44 h-44' : 'w-48 h-48'} block`}
            />
          ) : (
            <div className="w-44 h-44 flex items-center justify-center bg-neutral-100 text-neutral-400">
              Generating QR...
            </div>
          )}
        </div>

        <div className="flex-1 min-w-0 space-y-2.5 w-full">
          <p className="text-neutral-600 leading-relaxed">
            Scan with your <strong>iPhone Camera</strong> (opens in Safari) or <strong>Android Camera</strong>. On iPhone, tap <strong>Share</strong> then <strong>Add to Home Screen</strong> to install like a native app.
          </p>

          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={() => setTargetUrl(defaultPublicUrl)}
              className={`px-2.5 py-1 rounded border text-[11px] font-medium cursor-pointer transition-colors whitespace-nowrap ${
                safeUrl === defaultPublicUrl
                  ? 'border-[#4CAF50] bg-green-50 text-[#1B5E20]'
                  : 'border-neutral-300 bg-white text-neutral-700 hover:bg-neutral-50'
              }`}
            >
              {currentOrigin === defaultPublicUrl ? 'Live Portal URL' : 'Public Mobile URL (Recommended)'}
            </button>
            {currentOrigin !== defaultPublicUrl && (
              <button
                type="button"
                onClick={() => setTargetUrl(currentOrigin)}
                className={`px-2.5 py-1 rounded border text-[11px] font-medium cursor-pointer transition-colors whitespace-nowrap ${
                  safeUrl === currentOrigin
                    ? 'border-[#4CAF50] bg-green-50 text-[#1B5E20]'
                    : 'border-neutral-300 bg-white text-neutral-700 hover:bg-neutral-50'
                }`}
              >
                Current Browser URL
              </button>
            )}
          </div>

          {isDevPrivateUrl && (
            <div className="px-2.5 py-1.5 rounded bg-amber-50 border border-amber-200 text-[11px] text-amber-900 flex items-start gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-700" />
              <span>
                <strong>ais-dev</strong> links require your developer login on phone. Switch to <strong>Shared Mobile URL</strong> or paste your published URL for iOS testing.
              </span>
            </div>
          )}

          <div className="flex items-center gap-1.5">
            <input
              type="url"
              value={targetUrl}
              onChange={(e) => setTargetUrl(e.target.value)}
              aria-label="App download URL"
              className="flex-1 min-w-0 px-2.5 py-1.5 border border-neutral-300 rounded font-mono text-[11px] text-[#222528] bg-neutral-50"
            />
            <button
              type="button"
              onClick={() => void handleCopy()}
              className="px-2.5 py-1.5 rounded border border-neutral-300 hover:bg-neutral-100 text-[#222528] font-medium inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-[#4CAF50]" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copied ? 'Copied' : 'Copy'}</span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            <button
              type="button"
              onClick={handleDownloadPng}
              disabled={!qrDataUrl}
              className="px-3 py-1.5 rounded bg-[#222528] hover:bg-[#31363B] text-white font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5 text-[#4CAF50]" />
              <span>Download QR PNG</span>
            </button>
            <span className="inline-flex items-center gap-1 text-[11px] text-neutral-500">
              <Smartphone className="w-3.5 h-3.5 text-[#4CAF50]" />
              <span>iOS Camera &amp; Android Compatible</span>
            </span>
          </div>
        </div>
      </div>
    </div>
  );
};
