import React, { useEffect, useState } from 'react';
import {
  ShieldCheck,
  Lock,
  Mail,
  ArrowRight,
  Building2,
  HardHat,
  Cloud,
  KeyRound,
  ArrowLeft,
  Scale,
  UserPlus,
} from 'lucide-react';
import { onAuthStateChanged } from 'firebase/auth';
import { apiFetch, setAuthToken } from '../lib/api';
import { auth, signInWithGooglePopup } from '../lib/firebase';
import { PWAInstallButton } from './PWAInstallButton';
import { LegalTermsModal } from './LegalTermsModal';
import { SubscriberRegistrationStage } from './SubscriberRegistrationStage';
import { BrandLogo } from './BrandLogo';
import type { UserAccount } from '../types/she';

export type PortalChoice = 'ADMIN' | 'CONTRACTOR';

interface LoginScreenProps {
  onLoginSuccess: (user: UserAccount, portal: PortalChoice) => void;
}

interface LoginResponse {
  token?: string;
  user?: UserAccount;
  requiresTwoFactor?: boolean;
  challengeToken?: string;
  userHint?: { email: string; name: string };
}

export const LoginScreen: React.FC<LoginScreenProps> = ({ onLoginSuccess }) => {
  const [selectedPortal, setSelectedPortal] = useState<PortalChoice>('ADMIN');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');

  const [challengeToken, setChallengeToken] = useState<string | null>(null);
  const [challengePortal, setChallengePortal] = useState<PortalChoice>('ADMIN');
  const [challengeUserHint, setChallengeUserHint] = useState<{ email: string; name: string } | null>(
    null
  );
  const [totpCode, setTotpCode] = useState('');

  // Private Master Owner access — visible ONLY when verified via the owner's Google session
  const [ownerPanelOpen, setOwnerPanelOpen] = useState(false);
  const [ownerStatus, setOwnerStatus] = useState<{
    isOwner: boolean;
    ownerEmail?: string;
    passwordClaimed?: boolean;
  } | null>(null);
  const [claimEmail, setClaimEmail] = useState('');
  const [claimPassword, setClaimPassword] = useState('');
  const [claimConfirm, setClaimConfirm] = useState('');

  const [entryMode, setEntryMode] = useState<'SIGN_IN' | 'SUBSCRIBE'>(() => {
    const params = new URLSearchParams(window.location.search);
    const hasPaymentReturn = Boolean(params.get('payment_ref') || params.get('payment_cancelled'));
    const hasRegClaim = Boolean(sessionStorage.getItem('thor_pending_reg_claim'));
    const hasBillingReturn = Boolean(sessionStorage.getItem('thor_billing_return_token'));
    return hasPaymentReturn && hasRegClaim && !hasBillingReturn ? 'SUBSCRIBE' : 'SIGN_IN';
  });
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [legalOpen, setLegalOpen] = useState(false);

  useEffect(() => {
    let active = true;
    const unsub = onAuthStateChanged(auth, async (fbUser) => {
      if (!fbUser) {
        if (active) setOwnerStatus(null);
        return;
      }
      try {
        const idToken = await fbUser.getIdToken();
        const res = await apiFetch<{
          isOwner: boolean;
          ownerEmail?: string;
          passwordClaimed?: boolean;
        }>('/api/auth/owner-status', {
          method: 'POST',
          body: JSON.stringify({ idToken }),
        });
        if (active) {
          setOwnerStatus(res.isOwner ? res : null);
        }
      } catch {
        if (active) setOwnerStatus(null);
      }
    });
    return () => {
      active = false;
      unsub();
    };
  }, []);

  function switchPortal(portal: PortalChoice) {
    setSelectedPortal(portal);
    setOwnerPanelOpen(false);
    setChallengeToken(null);
    setTotpCode('');
    setError('');
    setEmail('');
    setPassword('');
  }

  function openOwnerAccess() {
    if (!ownerStatus?.isOwner) return;
    setSelectedPortal('ADMIN');
    setOwnerPanelOpen(true);
    setError('');
    setEmail(ownerStatus.ownerEmail || '');
    setPassword('');
    setClaimEmail(ownerStatus.ownerEmail || '');
    setClaimPassword('');
    setClaimConfirm('');
  }

  function completePortalSignIn(user: UserAccount, token: string, portalTarget: PortalChoice) {
    if (portalTarget === 'ADMIN' && user.role === 'CONTRACTOR') {
      setAuthToken(null);
      setChallengeToken(null);
      setTotpCode('');
      setError('Contractor accounts must sign in using Registered User.');
      return;
    }

    setAuthToken(token);
    const resolvedPortal: PortalChoice =
      user.role === 'CONTRACTOR' ? 'CONTRACTOR' : portalTarget;
    onLoginSuccess(user, resolvedPortal);
  }

  async function handleLogin(
    targetEmail: string,
    targetPassword: string,
    portalTarget: PortalChoice
  ) {
    setError('');
    setLoading(true);
    try {
      const data = await apiFetch<LoginResponse>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: targetEmail, password: targetPassword }),
      });

      if (data.requiresTwoFactor && data.challengeToken) {
        setChallengeToken(data.challengeToken);
        setChallengePortal(portalTarget);
        setChallengeUserHint(data.userHint || { email: targetEmail, name: '' });
        setTotpCode('');
        return;
      }

      if (data.token && data.user) {
        completePortalSignIn(data.user, data.token, portalTarget);
      } else {
        setError('Unexpected authentication response from server.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to sign in');
    } finally {
      setLoading(false);
    }
  }

  async function handleVerifyTwoFactor(e: React.FormEvent) {
    e.preventDefault();
    if (!challengeToken) return;
    setError('');
    setLoading(true);
    try {
      const data = await apiFetch<{
        token: string;
        user: UserAccount;
      }>('/api/auth/login/verify-2fa', {
        method: 'POST',
        body: JSON.stringify({
          challengeToken,
          code: totpCode.trim(),
        }),
      });
      completePortalSignIn(data.user, data.token, challengePortal);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Two-factor verification failed');
    } finally {
      setLoading(false);
    }
  }

  async function handleOwnerClaim(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    if (claimPassword !== claimConfirm) {
      setError('Owner password confirmation does not match.');
      return;
    }
    setLoading(true);
    try {
      const idToken = auth.currentUser ? await auth.currentUser.getIdToken() : '';
      const res = await apiFetch<{ token: string; user: UserAccount }>('/api/auth/owner-claim', {
        method: 'POST',
        body: JSON.stringify({
          idToken,
          email: claimEmail.trim(),
          password: claimPassword,
        }),
      });
      completePortalSignIn(res.user, res.token, 'ADMIN');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to set initial owner password');
    } finally {
      setLoading(false);
    }
  }

  async function handleGoogleLogin() {
    setError('');
    setLoading(true);
    try {
      const { idToken } = await signInWithGooglePopup();
      const data = await apiFetch<{ token: string; user: UserAccount }>('/api/auth/google', {
        method: 'POST',
        body: JSON.stringify({ idToken, portal: selectedPortal }),
      });
      setAuthToken(data.token);
      const resolvedPortal: PortalChoice =
        data.user.role === 'CONTRACTOR' ? 'CONTRACTOR' : selectedPortal;
      onLoginSuccess(data.user, resolvedPortal);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Google sign-in failed');
    } finally {
      setLoading(false);
    }
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    void handleLogin(email, password, selectedPortal);
  }

  return (
    <div className="min-h-screen relative flex flex-col items-center justify-center p-4 sm:p-6 bg-[#11161C] overflow-hidden">
      {/* App-like Construction Background Picture */}
      <img
        src="/src/assets/images/thor_construction_bg_1796641933422.jpg"
        alt="Construction site backdrop"
        referrerPolicy="no-referrer"
        className="absolute inset-0 w-full h-full object-cover"
      />
      <div
        className="absolute inset-0 bg-gradient-to-b from-black/70 via-black/45 to-black/80"
        aria-hidden="true"
      />

      {/* Front Title (Strictly ONE Writing) + Clean Sign-In / Subscribe Card */}
      <div
        className={`relative z-10 w-full flex flex-col items-center transition-all ${
          entryMode === 'SUBSCRIBE' ? 'max-w-3xl' : 'max-w-md'
        }`}
      >
        <div className="mb-5 flex items-center gap-3 text-center">
          <BrandLogo size="md" className="shadow-lg" />
          <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-white drop-shadow-sm text-balance">
            THOR_ISO ESH Compliance
          </h1>
        </div>

        <div className="w-full bg-white/95 backdrop-blur-md rounded-xl shadow-2xl border border-white/30 p-5 sm:p-6">
          {!challengeToken && !ownerPanelOpen && (
            <div className="grid grid-cols-2 gap-1.5 p-1 bg-neutral-100 rounded-lg mb-4">
              <button
                type="button"
                onClick={() => {
                  setEntryMode('SIGN_IN');
                  setError('');
                }}
                className={`py-2 px-3 rounded-md text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                  entryMode === 'SIGN_IN'
                    ? 'bg-white text-[#222528] shadow-xs'
                    : 'text-neutral-600 hover:text-black'
                }`}
              >
                <Lock className="w-3.5 h-3.5 text-[#4CAF50]" />
                <span>Sign In</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setEntryMode('SUBSCRIBE');
                  setError('');
                }}
                className={`py-2 px-3 rounded-md text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                  entryMode === 'SUBSCRIBE'
                    ? 'bg-[#222528] text-white shadow-xs'
                    : 'text-neutral-600 hover:text-black'
                }`}
              >
                <UserPlus className="w-3.5 h-3.5 text-[#4CAF50]" />
                <span>Register &amp; Subscribe</span>
              </button>
            </div>
          )}

          {entryMode === 'SUBSCRIBE' && !challengeToken && !ownerPanelOpen ? (
            <SubscriberRegistrationStage
              onEnterPortal={(newUser) => onLoginSuccess(newUser, 'ADMIN')}
              onSwitchToSignIn={(prefillEmail) => {
                setEntryMode('SIGN_IN');
                setSelectedPortal('ADMIN');
                if (prefillEmail) {
                  setEmail(prefillEmail);
                  setPassword('');
                }
                setError('');
              }}
            />
          ) : challengeToken ? (
            <div className="space-y-4">
              <div className="flex items-start gap-3">
                <div className="w-9 h-9 rounded-lg bg-[#E8F5E9] border border-[#A5D6A7] flex items-center justify-center shrink-0">
                  <KeyRound className="w-4 h-4 text-[#2E7D32]" />
                </div>
                <div>
                  <h2 className="text-sm font-bold text-[#222528]">
                    Two-Factor Authentication Required
                  </h2>
                  <p className="text-xs text-neutral-600 mt-0.5">
                    Enter the 6-digit code from your Authenticator app or an 8-character recovery code for{' '}
                    <strong className="text-[#222528]">
                      {challengeUserHint?.email || email}
                    </strong>
                    .
                  </p>
                </div>
              </div>

              {error && (
                <div className="px-3 py-2 rounded-md bg-red-50 border border-red-200 text-xs text-red-700">
                  {error}
                </div>
              )}

              <form onSubmit={handleVerifyTwoFactor} className="space-y-3">
                <div>
                  <label className="block text-xs font-medium text-neutral-700 mb-1">
                    Authenticator Code or Backup Code
                  </label>
                  <input
                    type="text"
                    required
                    autoFocus
                    autoComplete="one-time-code"
                    value={totpCode}
                    onChange={(e) => setTotpCode(e.target.value)}
                    placeholder="123456 or ABCD-EFGH"
                    className="w-full px-3 py-2.5 text-center text-base font-mono tracking-widest border border-neutral-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-[#4CAF50]"
                  />
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full py-2.5 px-4 bg-[#4CAF50] hover:bg-[#43A047] text-white text-sm font-semibold rounded-lg transition-colors flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
                >
                  <span>{loading ? 'Verifying...' : 'Verify & Complete Sign In'}</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </form>

              <button
                type="button"
                onClick={() => {
                  setChallengeToken(null);
                  setTotpCode('');
                  setError('');
                }}
                className="w-full py-2 px-3 rounded-lg border border-neutral-200 hover:bg-neutral-50 text-xs font-medium text-neutral-700 flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Back to Email &amp; Password</span>
              </button>
            </div>
          ) : ownerPanelOpen ? (
            <div className="space-y-3.5">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h2 className="text-sm font-bold text-[#222528]">
                    Master Owner Finance Access
                  </h2>
                  <p className="text-[11px] text-neutral-600 mt-0.5">
                    Restricted exclusively to the verified platform owner email.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setOwnerPanelOpen(false);
                    setError('');
                  }}
                  className="text-xs text-neutral-600 hover:text-black font-medium inline-flex items-center gap-1 cursor-pointer"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Back</span>
                </button>
              </div>

              {error && (
                <div className="px-3 py-2 rounded-md bg-red-50 border border-red-200 text-xs text-red-700">
                  {error}
                </div>
              )}

              <button
                type="button"
                disabled={loading}
                onClick={() => void handleGoogleLogin()}
                className="w-full py-2.5 px-4 bg-[#222528] hover:bg-[#31363B] text-white text-xs font-semibold rounded-lg transition-colors flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
              >
                <Cloud className="w-4 h-4 text-[#4CAF50]" />
                <span>Sign In as Owner with Google</span>
              </button>

              {ownerStatus && !ownerStatus.passwordClaimed ? (
                <form
                  onSubmit={handleOwnerClaim}
                  className="pt-3 border-t border-neutral-200 space-y-2.5"
                >
                  <div className="text-xs font-semibold text-[#222528]">
                    First-Time Setup: Claim Owner Password
                  </div>
                  <p className="text-[11px] text-neutral-600">
                    Confirm your authorized owner email and set a strong private password (8+ chars, upper/lower/number/symbol). This locks permanently after setup.
                  </p>
                  <input
                    type="email"
                    required
                    placeholder="Authorized owner email"
                    value={claimEmail}
                    onChange={(e) => setClaimEmail(e.target.value)}
                    className="w-full px-3 py-2 text-xs border border-neutral-300 rounded-lg bg-white"
                  />
                  <input
                    type="password"
                    required
                    placeholder="New strong owner password"
                    value={claimPassword}
                    onChange={(e) => setClaimPassword(e.target.value)}
                    className="w-full px-3 py-2 text-xs border border-neutral-300 rounded-lg bg-white"
                  />
                  <input
                    type="password"
                    required
                    placeholder="Confirm owner password"
                    value={claimConfirm}
                    onChange={(e) => setClaimConfirm(e.target.value)}
                    className="w-full px-3 py-2 text-xs border border-neutral-300 rounded-lg bg-white"
                  />
                  <button
                    type="submit"
                    disabled={loading}
                    className="w-full py-2.5 px-4 bg-[#4CAF50] hover:bg-[#43A047] text-white text-xs font-semibold rounded-lg transition-colors cursor-pointer disabled:opacity-60"
                  >
                    {loading ? 'Activating Owner Account...' : 'Set Owner Password & Enter'}
                  </button>
                </form>
              ) : (
                <form
                  onSubmit={handleSubmit}
                  className="pt-3 border-t border-neutral-200 space-y-2.5"
                >
                  <div className="text-xs font-semibold text-[#222528]">
                    Owner Email &amp; Password
                  </div>
                  <input
                    type="email"
                    required
                    placeholder="Owner email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="w-full px-3 py-2 text-xs border border-neutral-300 rounded-lg bg-white"
                  />
                  <input
                    type="password"
                    required
                    placeholder="Owner password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="w-full px-3 py-2 text-xs border border-neutral-300 rounded-lg bg-white"
                  />
                  <button
                    type="submit"
                    disabled={loading}
                    className="w-full py-2.5 px-4 bg-[#4CAF50] hover:bg-[#43A047] text-white text-xs font-semibold rounded-lg transition-colors cursor-pointer disabled:opacity-60"
                  >
                    {loading ? 'Signing in...' : 'Sign In to THOR-ISO'}
                  </button>
                </form>
              )}
            </div>
          ) : (
            <>
              {/* Portal Selector */}
              <div className="grid grid-cols-2 gap-1.5 p-1 bg-neutral-100 rounded-lg mb-4">
                <button
                  type="button"
                  onClick={() => switchPortal('ADMIN')}
                  className={`py-2 px-3 rounded-md text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap ${
                    selectedPortal === 'ADMIN'
                      ? 'bg-[#222528] text-white shadow-xs'
                      : 'text-neutral-600 hover:text-black'
                  }`}
                >
                  <Building2 className="w-3.5 h-3.5 text-[#4CAF50]" />
                  <span>Administrator</span>
                </button>
                <button
                  type="button"
                  onClick={() => switchPortal('CONTRACTOR')}
                  className={`py-2 px-3 rounded-md text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap ${
                    selectedPortal === 'CONTRACTOR'
                      ? 'bg-[#4CAF50] text-white shadow-xs'
                      : 'text-neutral-600 hover:text-black'
                  }`}
                >
                  <HardHat className="w-3.5 h-3.5" />
                  <span>Registered User</span>
                </button>
              </div>

              {selectedPortal === 'CONTRACTOR' && (
                <div className="mb-3 px-3 py-2 rounded-lg bg-amber-50 border border-amber-200 text-[11px] text-amber-900">
                  Registered User access is granted by your Company Administrator. Sign in using the email registered for you inside the company portal.
                </div>
              )}

              {error && (
                <div className="mb-3.5 px-3 py-2 rounded-md bg-red-50 border border-red-200 text-xs text-red-700">
                  {error}
                </div>
              )}

              <form onSubmit={handleSubmit} className="space-y-3 mb-3.5">
                <div>
                  <label className="block text-xs font-medium text-neutral-700 mb-1">Email</label>
                  <div className="relative">
                    <Mail className="w-4 h-4 text-neutral-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="email"
                      required
                      autoComplete="email"
                      placeholder={
                        selectedPortal === 'ADMIN' ? 'name@company.co.za' : 'contractor@company.co.za'
                      }
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      className="w-full pl-9 pr-3 py-2.5 text-sm border border-neutral-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-[#4CAF50]"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-neutral-700 mb-1">Password</label>
                  <div className="relative">
                    <Lock className="w-4 h-4 text-neutral-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="password"
                      required
                      autoComplete="current-password"
                      placeholder="Enter your password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      className="w-full pl-9 pr-3 py-2.5 text-sm border border-neutral-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-[#4CAF50]"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full py-2.5 px-4 bg-[#4CAF50] hover:bg-[#43A047] text-white text-sm font-semibold rounded-lg transition-colors flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
                >
                  <span>{loading ? 'Signing in...' : 'Sign In'}</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </form>

              <button
                type="button"
                disabled={loading}
                onClick={() => void handleGoogleLogin()}
                className="w-full mb-3 py-2.5 px-4 bg-[#222528] hover:bg-[#31363B] text-white text-xs font-semibold rounded-lg transition-colors flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
              >
                <Cloud className="w-4 h-4 text-[#4CAF50]" />
                <span>Continue with Google (Cloud Sync)</span>
              </button>

              {selectedPortal === 'ADMIN' && ownerStatus?.isOwner && (
                <div className="pt-3 border-t border-neutral-200">
                  <button
                    type="button"
                    disabled={loading}
                    onClick={openOwnerAccess}
                    className="w-full px-3 py-2 rounded-lg border border-neutral-300 hover:border-[#222528] hover:bg-neutral-50 transition-colors flex items-center justify-center gap-1.5 text-xs font-semibold text-[#222528] cursor-pointer"
                  >
                    <ShieldCheck className="w-3.5 h-3.5 text-[#4CAF50] shrink-0" />
                    <span>THOR-ISO</span>
                  </button>
                </div>
              )}

              <div className="mt-3 pt-2.5 border-t border-neutral-200 flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setLegalOpen(true)}
                  className="text-[11px] font-medium text-neutral-600 hover:text-[#2E7D32] inline-flex items-center gap-1 cursor-pointer"
                >
                  <Scale className="w-3 h-3 text-[#4CAF50]" />
                  <span>SA Terms, POPIA &amp; IP Rights</span>
                </button>
                <PWAInstallButton variant="card" />
              </div>
            </>
          )}
        </div>
      </div>

      <LegalTermsModal open={legalOpen} onClose={() => setLegalOpen(false)} />
    </div>
  );
};
