import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  Eye,
  EyeOff,
  Loader2,
  Lock,
  LogIn,
  UserPlus,
  X,
} from 'lucide-react';
import { LIFE_QUOTES } from '../constants/lifeQuotes.ts';
import { useAuth } from '../context/AuthContext.tsx';

type ActivePopup = 'signin' | 'signup' | null;

interface ParticleSpec {
  id: number;
  leftPct: number;
  topPct: number;
  sizePx: number;
  durationSec: number;
  delaySec: number;
  tone: 'blue' | 'cyan' | 'violet';
}

const PARTICLES: readonly ParticleSpec[] = [
  { id: 1, leftPct: 8, topPct: 76, sizePx: 3, durationSec: 11, delaySec: 0, tone: 'cyan' },
  { id: 2, leftPct: 16, topPct: 38, sizePx: 2, durationSec: 14, delaySec: 2.1, tone: 'blue' },
  { id: 3, leftPct: 24, topPct: 84, sizePx: 4, durationSec: 13, delaySec: 1.2, tone: 'violet' },
  { id: 4, leftPct: 31, topPct: 62, sizePx: 2, durationSec: 10, delaySec: 3.4, tone: 'cyan' },
  { id: 5, leftPct: 39, topPct: 22, sizePx: 3, durationSec: 15, delaySec: 0.8, tone: 'blue' },
  { id: 6, leftPct: 46, topPct: 78, sizePx: 3, durationSec: 12, delaySec: 4.0, tone: 'violet' },
  { id: 7, leftPct: 54, topPct: 46, sizePx: 2, durationSec: 16, delaySec: 1.6, tone: 'cyan' },
  { id: 8, leftPct: 62, topPct: 88, sizePx: 4, durationSec: 13, delaySec: 2.8, tone: 'blue' },
  { id: 9, leftPct: 70, topPct: 28, sizePx: 2, durationSec: 11, delaySec: 0.4, tone: 'violet' },
  { id: 10, leftPct: 78, topPct: 68, sizePx: 3, durationSec: 14, delaySec: 3.1, tone: 'cyan' },
  { id: 11, leftPct: 86, topPct: 42, sizePx: 2, durationSec: 12, delaySec: 1.9, tone: 'blue' },
  { id: 12, leftPct: 92, topPct: 82, sizePx: 3, durationSec: 15, delaySec: 0.6, tone: 'violet' },
  { id: 13, leftPct: 12, topPct: 18, sizePx: 2, durationSec: 13, delaySec: 4.5, tone: 'blue' },
  { id: 14, leftPct: 50, topPct: 14, sizePx: 3, durationSec: 12, delaySec: 2.4, tone: 'cyan' },
  { id: 15, leftPct: 66, topPct: 58, sizePx: 2, durationSec: 11, delaySec: 5.1, tone: 'violet' },
  { id: 16, leftPct: 82, topPct: 18, sizePx: 3, durationSec: 14, delaySec: 3.8, tone: 'cyan' },
];

const QUOTE_STEP_MS = 4800;

const LifeSyncMark: React.FC<{ className?: string }> = ({ className = 'w-8 h-8' }) => (
  <svg
    viewBox="0 0 40 40"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    className={className}
    aria-hidden="true"
  >
    <defs>
      <linearGradient id="lifesync-mark-grad" x1="4" y1="4" x2="36" y2="36" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stopColor="#38BDF8" />
        <stop offset="50%" stopColor="#3B82F6" />
        <stop offset="100%" stopColor="#8B5CF6" />
      </linearGradient>
    </defs>
    <rect
      x="2"
      y="2"
      width="36"
      height="36"
      rx="10"
      fill="rgba(15, 23, 42, 0.85)"
      stroke="url(#lifesync-mark-grad)"
      strokeWidth="1.75"
    />
    <path
      d="M12.5 21.5C12.5 16.5294 16.5294 12.5 21.5 12.5C24.8137 12.5 27.7089 14.2917 29.2665 16.9598"
      stroke="#38BDF8"
      strokeWidth="2.2"
      strokeLinecap="round"
    />
    <path
      d="M27.5 18.5C27.5 23.4706 23.4706 27.5 18.5 27.5C15.1863 27.5 12.2911 25.7083 10.7335 23.0402"
      stroke="#818CF8"
      strokeWidth="2.2"
      strokeLinecap="round"
    />
    <circle cx="20" cy="20" r="2.75" fill="#F8FAFC" />
  </svg>
);

export const AuthLandingPage: React.FC = () => {
  const { authNotice, signIn, signUp } = useAuth();

  const [activePopup, setActivePopup] = useState<ActivePopup>(null);

  // Separate form states for Sign In modal and Create Account modal
  const [signInEmail, setSignInEmail] = useState('');
  const [signInPassword, setSignInPassword] = useState('');
  const [showSignInPassword, setShowSignInPassword] = useState(false);

  const [signUpName, setSignUpName] = useState('');
  const [signUpEmail, setSignUpEmail] = useState('');
  const [signUpPassword, setSignUpPassword] = useState('');
  const [showSignUpPassword, setShowSignUpPassword] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Continuous sequential 30-quote loop: 0..29 -> 0..29
  const [quoteStep, setQuoteStep] = useState(0);
  const [reducedMotion, setReducedMotion] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  });

  const parallaxStageRef = useRef<HTMLDivElement | null>(null);
  const pointerRafRef = useRef<number | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = () => setReducedMotion(mq.matches);
    onChange();
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, []);

  // Close popup on Escape
  useEffect(() => {
    if (!activePopup) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) {
        setActivePopup(null);
        setError(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activePopup, submitting]);

  const advanceQuote = useCallback(() => {
    setQuoteStep((prev) => prev + 1);
  }, []);

  useEffect(() => {
    const delay = reducedMotion ? QUOTE_STEP_MS : QUOTE_STEP_MS + 650;
    const timer = window.setTimeout(() => {
      advanceQuote();
    }, delay);
    return () => window.clearTimeout(timer);
  }, [quoteStep, reducedMotion, advanceQuote]);

  const activeQuoteIndex = quoteStep % LIFE_QUOTES.length;
  const activeQuote = LIFE_QUOTES[activeQuoteIndex];
  const formattedQuoteNumber = String(activeQuoteIndex + 1).padStart(2, '0');
  const totalQuotesCount = String(LIFE_QUOTES.length).padStart(2, '0');

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (reducedMotion || e.pointerType === 'touch') return;
      const el = parallaxStageRef.current;
      if (!el) return;
      const rect = e.currentTarget.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const nx = (e.clientX - rect.left) / rect.width - 0.5;
      const ny = (e.clientY - rect.top) / rect.height - 0.5;
      if (pointerRafRef.current !== null) {
        cancelAnimationFrame(pointerRafRef.current);
      }
      pointerRafRef.current = requestAnimationFrame(() => {
        el.style.transform = `perspective(1200px) rotateX(${(-ny * 5).toFixed(2)}deg) rotateY(${(nx * 6).toFixed(2)}deg)`;
      });
    },
    [reducedMotion],
  );

  const handlePointerLeave = useCallback(() => {
    if (pointerRafRef.current !== null) {
      cancelAnimationFrame(pointerRafRef.current);
      pointerRafRef.current = null;
    }
    if (parallaxStageRef.current) {
      parallaxStageRef.current.style.transform = 'perspective(1200px) rotateX(0deg) rotateY(0deg)';
    }
  }, []);

  useEffect(() => {
    return () => {
      if (pointerRafRef.current !== null) {
        cancelAnimationFrame(pointerRafRef.current);
      }
    };
  }, []);

  const openPopup = (popup: 'signin' | 'signup') => {
    setError(null);
    setActivePopup(popup);
  };

  const closePopup = () => {
    if (submitting) return;
    setError(null);
    setActivePopup(null);
  };

  const handleSignInSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const result = await signIn({
        email: signInEmail.trim(),
        password: signInPassword,
      });
      if (!result.ok) {
        setError(result.error || 'Invalid email or password.');
      } else {
        setSignInPassword('');
        setActivePopup(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign in failed. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSignUpSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const result = await signUp({
        name: signUpName.trim(),
        email: signUpEmail.trim(),
        password: signUpPassword,
      });
      if (!result.ok) {
        setError(result.error || 'Could not create account.');
      } else {
        setSignUpName('');
        setSignUpEmail('');
        setSignUpPassword('');
        setActivePopup(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Registration failed. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const progressRatio = useMemo(() => (activeQuoteIndex + 1) / LIFE_QUOTES.length, [activeQuoteIndex]);

  return (
    <div
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
      className="relative min-h-screen w-full overflow-x-hidden bg-[#050814] text-slate-100 flex flex-col selection:bg-cyan-500/30 selection:text-cyan-100"
    >
      {/* Ambient Deep 3D Lighting & Particle Backdrop */}
      <div className="pointer-events-none fixed inset-0 overflow-hidden" aria-hidden="true">
        <div
          className="absolute -top-40 -left-32 w-[540px] h-[540px] rounded-full opacity-45 blur-[110px]"
          style={{ background: 'radial-gradient(circle, rgba(37,99,235,0.48) 0%, rgba(15,23,42,0) 70%)' }}
        />
        <div
          className="absolute top-1/4 -right-36 w-[520px] h-[520px] rounded-full opacity-40 blur-[120px]"
          style={{ background: 'radial-gradient(circle, rgba(124,58,237,0.42) 0%, rgba(15,23,42,0) 70%)' }}
        />
        <div
          className="absolute -bottom-44 left-1/3 w-[560px] h-[460px] rounded-full opacity-35 blur-[120px]"
          style={{ background: 'radial-gradient(circle, rgba(6,182,212,0.38) 0%, rgba(15,23,42,0) 70%)' }}
        />

        {/* Subtle perspective grid floor */}
        <div
          className="absolute inset-x-0 bottom-0 h-[44vh] opacity-[0.16]"
          style={{
            backgroundImage:
              'linear-gradient(to right, rgba(148,163,184,0.28) 1px, transparent 1px), linear-gradient(to bottom, rgba(148,163,184,0.28) 1px, transparent 1px)',
            backgroundSize: '56px 56px',
            transform: 'perspective(900px) rotateX(68deg) translateY(28%) scale(1.4)',
            transformOrigin: 'center bottom',
            maskImage: 'linear-gradient(to top, rgba(0,0,0,0.85), transparent 88%)',
            WebkitMaskImage: 'linear-gradient(to top, rgba(0,0,0,0.85), transparent 88%)',
          }}
        />

        {/* Floating atmospheric light particles */}
        {PARTICLES.map((p) => {
          const colorClass =
            p.tone === 'cyan'
              ? 'bg-cyan-300/70 shadow-[0_0_10px_rgba(34,211,238,0.65)]'
              : p.tone === 'violet'
                ? 'bg-violet-300/65 shadow-[0_0_10px_rgba(167,139,250,0.6)]'
                : 'bg-blue-300/70 shadow-[0_0_10px_rgba(96,165,250,0.65)]';
          return (
            <span
              key={p.id}
              className={`lifesync-particle absolute rounded-full ${colorClass}`}
              style={{
                left: `${p.leftPct}%`,
                top: `${p.topPct}%`,
                width: `${p.sizePx}px`,
                height: `${p.sizePx}px`,
                animationDuration: `${p.durationSec}s`,
                animationDelay: `${p.delaySec}s`,
              }}
            />
          );
        })}
      </div>

      {/* Minimal Top Brand Header (Brand Identity Only — No Duplicate Auth Buttons) */}
      <header className="relative z-20 w-full border-b border-white/[0.07] bg-slate-950/35 backdrop-blur-md">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-6">
          <div className="flex items-center gap-3 shrink-0">
            <LifeSyncMark className="w-8 h-8 shrink-0" />
            <span className="font-display text-lg font-bold tracking-tight text-white whitespace-nowrap">
              LifeSync
            </span>
          </div>
          <span className="text-xs text-slate-400 whitespace-nowrap hidden sm:inline">
            Attendance &amp; Personal Rhythm OS
          </span>
        </div>
      </header>

      {/* Main Immersive 3D Quotes + Single Centralized Authentication Section */}
      <main className="relative z-10 flex-1 flex items-center justify-center px-4 sm:px-6 lg:px-8 py-8 sm:py-12">
        <div className="w-full max-w-6xl mx-auto grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-10 items-stretch">
          {/* Left 3D Animated Quotes Showcase (7 cols) */}
          <section
            aria-label="Motivational Life Quotes"
            className="lg:col-span-7 relative flex flex-col justify-between rounded-3xl border border-white/[0.09] bg-gradient-to-br from-slate-900/55 via-slate-950/60 to-indigo-950/45 backdrop-blur-xl p-6 sm:p-10 overflow-hidden shadow-[0_24px_80px_rgba(2,6,23,0.7)]"
          >
            {/* 3D Floating Orbital Rings & Geometric Prisms */}
            <div
              ref={parallaxStageRef}
              className="pointer-events-none absolute inset-0 flex items-center justify-center transition-transform duration-300 ease-out lifesync-3d-preserve"
              aria-hidden="true"
            >
              <div className="lifesync-orbit-slow absolute w-[300px] h-[300px] sm:w-[420px] sm:h-[420px] rounded-full border border-cyan-400/20 shadow-[0_0_40px_rgba(34,211,238,0.08)]" />
              <div className="lifesync-orbit-reverse absolute w-[220px] h-[220px] sm:w-[320px] sm:h-[320px] rounded-full border border-indigo-400/20" />
              <div className="lifesync-float-3d hidden sm:block absolute top-10 left-10 w-16 h-16 rounded-2xl border border-white/15 bg-gradient-to-br from-blue-500/20 via-white/[0.04] to-cyan-400/15 backdrop-blur-md shadow-[0_12px_32px_rgba(37,99,235,0.2)]" />
              <div
                className="lifesync-float-3d hidden sm:block absolute bottom-12 right-12 w-14 h-14 rounded-xl border border-violet-300/20 bg-gradient-to-tr from-violet-500/20 via-white/[0.03] to-cyan-400/15 backdrop-blur-md"
                style={{ animationDelay: '-4.5s' }}
              />
            </div>

            {/* Quiet Top Editorial Index */}
            <div className="relative z-10 flex items-center justify-between gap-4 text-xs text-slate-300/90">
              <div className="flex items-center gap-2 font-medium tracking-wide">
                <span className="text-cyan-300">Daily Perspective</span>
                <span aria-hidden="true" className="text-slate-500">
                  ·
                </span>
                <span className="text-slate-400">Personal Rhythm</span>
              </div>
              <span className="font-mono tabular-nums text-slate-300">
                {formattedQuoteNumber} / {totalQuotesCount}
              </span>
            </div>

            {/* Continuous Bottom-to-Top 3D Perspective Quote Stage */}
            <div className="relative z-10 my-6 sm:my-10">
              <div
                className="lifesync-3d-stage relative h-[180px] sm:h-[220px] flex items-center justify-center overflow-hidden"
                style={{
                  maskImage:
                    'linear-gradient(to bottom, transparent 0%, rgba(0,0,0,0.9) 18%, rgba(0,0,0,1) 50%, rgba(0,0,0,0.9) 82%, transparent 100%)',
                  WebkitMaskImage:
                    'linear-gradient(to bottom, transparent 0%, rgba(0,0,0,0.9) 18%, rgba(0,0,0,1) 50%, rgba(0,0,0,0.9) 82%, transparent 100%)',
                }}
              >
                <blockquote
                  key={quoteStep}
                  onAnimationEnd={() => {
                    if (!reducedMotion) {
                      advanceQuote();
                    }
                  }}
                  aria-live="off"
                  className={`${
                    reducedMotion ? 'opacity-100' : 'lifesync-quote-ascend'
                  } w-full max-w-xl text-center px-2 sm:px-4 select-none`}
                >
                  <p className="font-display text-2xl sm:text-3xl lg:text-[2.35rem] font-bold tracking-tight leading-[1.24] text-transparent bg-clip-text bg-gradient-to-b from-white via-slate-100 to-cyan-200 drop-shadow-[0_10px_28px_rgba(6,182,212,0.2)]">
                    “{activeQuote}”
                  </p>
                </blockquote>
              </div>

              <div className="mt-2 flex flex-col items-center gap-2">
                <div className="w-40 h-[2px] rounded-full bg-white/10 overflow-hidden">
                  <div
                    className="h-full w-full bg-gradient-to-r from-cyan-400 via-blue-500 to-violet-400 origin-left transition-transform duration-500 ease-out"
                    style={{ transform: `scaleX(${progressRatio})` }}
                  />
                </div>
              </div>
            </div>

            {/* Bottom Summary */}
            <div className="relative z-10 pt-4 border-t border-white/[0.08]">
              <h1 className="font-display text-lg sm:text-xl font-semibold text-white">
                Align your work shifts, focus, and daily life.
              </h1>
              <p className="text-xs sm:text-sm text-slate-300 leading-relaxed mt-1">
                Private attendance tracking, shift governance, and personal schedules remain securely protected until you sign in.
              </p>
            </div>
          </section>

          {/* Right Single Centralized Glassmorphism Authentication Section (5 cols) */}
          <section
            aria-label="Account Access"
            className="lg:col-span-5 flex flex-col justify-center rounded-3xl border border-white/[0.11] bg-slate-900/60 backdrop-blur-2xl p-6 sm:p-8 shadow-[0_24px_80px_rgba(2,6,23,0.75)]"
          >
            {/* Brand Lockup */}
            <div className="flex items-center gap-3.5 pb-6 border-b border-white/[0.08]">
              <LifeSyncMark className="w-10 h-10 shrink-0" />
              <div className="min-w-0">
                <h2 className="font-display text-lg font-bold text-white truncate">LifeSync</h2>
                <p className="text-xs text-slate-400 truncate">Secure Account Access</p>
              </div>
            </div>

            {authNotice && (
              <div className="mt-5 p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-400/25 flex items-start gap-2.5 text-xs text-emerald-200 leading-relaxed">
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                <span>{authNotice}</span>
              </div>
            )}

            <div className="py-6 space-y-6">
              <div className="space-y-2">
                <h3 className="font-display text-2xl font-bold text-white tracking-tight">
                  Access Your Workspace
                </h3>
                <p className="text-sm text-slate-300 leading-relaxed">
                  Sign in with your registered email and password, or create a new LifeSync account to get started.
                </p>
              </div>

              {/* Exactly TWO Centralized Auth Buttons */}
              <div className="space-y-3.5">
                <button
                  type="button"
                  onClick={() => openPopup('signin')}
                  className="group w-full min-h-[54px] flex items-center justify-between gap-3 px-5 py-3.5 rounded-2xl bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 border border-blue-400/35 text-white shadow-[0_12px_32px_rgba(37,99,235,0.35)] transition-all duration-200 hover:-translate-y-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400"
                >
                  <span className="flex items-center gap-3.5">
                    <span className="w-9 h-9 rounded-xl bg-white/15 flex items-center justify-center shrink-0">
                      <LogIn className="w-4 h-4" />
                    </span>
                    <span className="text-left">
                      <span className="block text-sm font-semibold">Sign In</span>
                      <span className="block text-xs text-blue-100/85">
                        Open your existing LifeSync account
                      </span>
                    </span>
                  </span>
                  <ArrowRight className="w-4 h-4 transition-transform duration-200 group-hover:translate-x-0.5 shrink-0" />
                </button>

                <button
                  type="button"
                  onClick={() => openPopup('signup')}
                  className="group w-full min-h-[54px] flex items-center justify-between gap-3 px-5 py-3.5 rounded-2xl bg-white/[0.05] hover:bg-white/[0.1] border border-white/15 hover:border-cyan-400/35 text-white transition-all duration-200 hover:-translate-y-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400"
                >
                  <span className="flex items-center gap-3.5">
                    <span className="w-9 h-9 rounded-xl bg-cyan-500/15 border border-cyan-400/20 flex items-center justify-center shrink-0 text-cyan-300">
                      <UserPlus className="w-4 h-4" />
                    </span>
                    <span className="text-left">
                      <span className="block text-sm font-semibold">Create Account</span>
                      <span className="block text-xs text-slate-300">
                        Register permanently with your email
                      </span>
                    </span>
                  </span>
                  <ArrowRight className="w-4 h-4 text-slate-300 transition-transform duration-200 group-hover:translate-x-0.5 group-hover:text-white shrink-0" />
                </button>
              </div>
            </div>

            <div className="pt-4 border-t border-white/[0.08] flex items-center gap-2 text-xs text-slate-400">
              <Lock className="w-3.5 h-3.5 text-cyan-300 shrink-0" />
              <span>Protected session authentication · Your history stays saved</span>
            </div>
          </section>
        </div>
      </main>

      {/* Quiet Footer */}
      <footer className="relative z-10 w-full px-4 sm:px-6 lg:px-8 py-4 text-center text-xs text-slate-500">
        <span>LifeSync</span>
        <span aria-hidden="true" className="mx-2">
          ·
        </span>
        <span>Personal Attendance &amp; Shift Life Management</span>
      </footer>

      {/* Dedicated Sign In Popup Modal */}
      {activePopup === 'signin' && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/75 backdrop-blur-md overflow-y-auto"
          onClick={(e) => {
            if (e.target === e.currentTarget) closePopup();
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="signin-modal-title"
            className="lifesync-modal-pop w-full max-w-md rounded-3xl border border-white/15 bg-slate-900/90 backdrop-blur-2xl shadow-[0_28px_90px_rgba(2,6,23,0.9)] overflow-hidden my-auto"
          >
            <div className="px-6 py-5 border-b border-white/10 flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <LifeSyncMark className="w-8 h-8 shrink-0" />
                <div className="min-w-0">
                  <h2 id="signin-modal-title" className="font-display text-lg font-bold text-white truncate">
                    Sign In to LifeSync
                  </h2>
                  <p className="text-xs text-slate-400 truncate">
                    Enter your registered email and password
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={closePopup}
                disabled={submitting}
                className="p-2 rounded-xl text-slate-400 hover:text-white hover:bg-white/10 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400"
                aria-label="Close Sign In popup"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSignInSubmit} className="p-6 space-y-4">
              <div className="space-y-1.5">
                <label htmlFor="signin-email" className="block text-xs font-medium text-slate-200">
                  Email Address
                </label>
                <input
                  id="signin-email"
                  type="email"
                  required
                  autoFocus
                  value={signInEmail}
                  onChange={(e) => setSignInEmail(e.target.value)}
                  placeholder="you@example.com"
                  autoComplete="email"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-white/15 bg-slate-950/75 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-cyan-400 focus:border-transparent"
                />
              </div>

              <div className="space-y-1.5">
                <label htmlFor="signin-password" className="block text-xs font-medium text-slate-200">
                  Password
                </label>
                <div className="relative">
                  <input
                    id="signin-password"
                    type={showSignInPassword ? 'text' : 'password'}
                    required
                    value={signInPassword}
                    onChange={(e) => setSignInPassword(e.target.value)}
                    placeholder="Enter your password"
                    autoComplete="current-password"
                    className="w-full pl-3.5 pr-11 py-2.5 rounded-xl border border-white/15 bg-slate-950/75 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-cyan-400 focus:border-transparent"
                  />
                  <button
                    type="button"
                    onClick={() => setShowSignInPassword((v) => !v)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 rounded-lg text-slate-400 hover:text-white transition-colors"
                    aria-label={showSignInPassword ? 'Hide password' : 'Show password'}
                  >
                    {showSignInPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              {error && (
                <div className="p-3 rounded-xl bg-rose-500/15 border border-rose-400/30 flex items-start gap-2 text-xs text-rose-200">
                  <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                  <span>{error}</span>
                </div>
              )}

              <button
                type="submit"
                disabled={submitting}
                className="w-full min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 disabled:opacity-60 py-2.5 px-4 text-sm font-semibold text-white shadow-[0_10px_28px_rgba(37,99,235,0.35)] transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400"
              >
                {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <LogIn className="w-4 h-4" />}
                <span>{submitting ? 'Signing In...' : 'Sign In'}</span>
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Separate Create Account Popup Modal */}
      {activePopup === 'signup' && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/75 backdrop-blur-md overflow-y-auto"
          onClick={(e) => {
            if (e.target === e.currentTarget) closePopup();
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="signup-modal-title"
            className="lifesync-modal-pop w-full max-w-md rounded-3xl border border-white/15 bg-slate-900/90 backdrop-blur-2xl shadow-[0_28px_90px_rgba(2,6,23,0.9)] overflow-hidden my-auto"
          >
            <div className="px-6 py-5 border-b border-white/10 flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <LifeSyncMark className="w-8 h-8 shrink-0" />
                <div className="min-w-0">
                  <h2 id="signup-modal-title" className="font-display text-lg font-bold text-white truncate">
                    Create LifeSync Account
                  </h2>
                  <p className="text-xs text-slate-400 truncate">
                    One unique account per email address
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={closePopup}
                disabled={submitting}
                className="p-2 rounded-xl text-slate-400 hover:text-white hover:bg-white/10 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400"
                aria-label="Close Create Account popup"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSignUpSubmit} className="p-6 space-y-4">
              <div className="space-y-1.5">
                <label htmlFor="signup-name" className="block text-xs font-medium text-slate-200">
                  Full Name
                </label>
                <input
                  id="signup-name"
                  type="text"
                  required
                  minLength={2}
                  autoFocus
                  value={signUpName}
                  onChange={(e) => setSignUpName(e.target.value)}
                  placeholder="Your full name"
                  autoComplete="name"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-white/15 bg-slate-950/75 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-cyan-400 focus:border-transparent"
                />
              </div>

              <div className="space-y-1.5">
                <label htmlFor="signup-email" className="block text-xs font-medium text-slate-200">
                  Email Address
                </label>
                <input
                  id="signup-email"
                  type="email"
                  required
                  value={signUpEmail}
                  onChange={(e) => setSignUpEmail(e.target.value)}
                  placeholder="you@example.com"
                  autoComplete="email"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-white/15 bg-slate-950/75 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-cyan-400 focus:border-transparent"
                />
              </div>

              <div className="space-y-1.5">
                <label htmlFor="signup-password" className="block text-xs font-medium text-slate-200">
                  Password
                </label>
                <div className="relative">
                  <input
                    id="signup-password"
                    type={showSignUpPassword ? 'text' : 'password'}
                    required
                    minLength={8}
                    value={signUpPassword}
                    onChange={(e) => setSignUpPassword(e.target.value)}
                    placeholder="Min 8 characters with letters & numbers"
                    autoComplete="new-password"
                    className="w-full pl-3.5 pr-11 py-2.5 rounded-xl border border-white/15 bg-slate-950/75 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-cyan-400 focus:border-transparent"
                  />
                  <button
                    type="button"
                    onClick={() => setShowSignUpPassword((v) => !v)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 rounded-lg text-slate-400 hover:text-white transition-colors"
                    aria-label={showSignUpPassword ? 'Hide password' : 'Show password'}
                  >
                    {showSignUpPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
                <p className="text-[11px] text-slate-400">
                  Use at least 8 characters including both letters and numbers.
                </p>
              </div>

              {error && (
                <div className="p-3 rounded-xl bg-rose-500/15 border border-rose-400/30 flex items-start gap-2 text-xs text-rose-200">
                  <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                  <span>{error}</span>
                </div>
              )}

              <button
                type="submit"
                disabled={submitting}
                className="w-full min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-cyan-600 to-blue-600 hover:from-cyan-500 hover:to-blue-500 disabled:opacity-60 py-2.5 px-4 text-sm font-semibold text-white shadow-[0_10px_28px_rgba(6,182,212,0.28)] transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400"
              >
                {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <UserPlus className="w-4 h-4" />}
                <span>{submitting ? 'Creating Account...' : 'Create Account'}</span>
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
