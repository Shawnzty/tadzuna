'use client';

import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import Link from 'next/link';
import type { HorseHero } from './horseScene';

type Phase = 'loading' | 'playing' | 'revealed';

interface HeroIntroProps {
  locale: string;
  /** May contain a [data-rein] element: that word forms from the reins. */
  tagline: ReactNode;
  intro: string;
  cta: string;
  scrollLabel: string;
  replayLabel: string;
}

const MODEL_URL = '/models/horse-rider.glb';
// If the scene isn't up by then, show the text and keep only the ambient field.
const FAILSAFE_MS = 5000;

function hasWebGL() {
  try {
    return !!document.createElement('canvas').getContext('webgl2');
  } catch {
    return false;
  }
}

const delay = (ms: number) => ({ '--d': `${ms}ms` }) as CSSProperties;

export function HeroIntro({ locale, tagline, intro, cta, scrollLabel, replayLabel }: HeroIntroProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const heroRef = useRef<HorseHero | null>(null);
  const [phase, setPhase] = useState<Phase>('loading');
  const [played, setPlayed] = useState(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    const title = titleRef.current;
    if (!canvas || !title) return;

    let disposed = false;
    let timedOut = false;
    const reveal = () => setPhase('revealed');
    const failsafe = window.setTimeout(() => {
      timedOut = true;
      reveal();
    }, FAILSAFE_MS);

    const io = new IntersectionObserver(([entry]) => heroRef.current?.setActive(entry.isIntersecting));
    io.observe(canvas);

    (async () => {
      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches || !hasWebGL()) {
        throw new Error('motion disabled');
      }
      await document.fonts.ready;
      const { createHorseHero } = await import('./horseScene');
      const hero = await createHorseHero({
        canvas,
        textEl: title,
        modelUrl: MODEL_URL,
        ambientOnly: timedOut,
        onReveal: () => {
          reveal();
          setPlayed(true);
        },
      });
      if (disposed) {
        hero.dispose();
        return;
      }
      window.clearTimeout(failsafe);
      heroRef.current = hero;
      if (!timedOut) setPhase('playing');
      if (process.env.NODE_ENV !== 'production') {
        (window as unknown as { __horseHero?: HorseHero }).__horseHero = hero;
      }
    })().catch(() => {
      window.clearTimeout(failsafe);
      reveal();
    });

    return () => {
      disposed = true;
      window.clearTimeout(failsafe);
      io.disconnect();
      heroRef.current?.dispose();
      heroRef.current = null;
    };
  }, []);

  const replay = () => {
    setPhase('playing');
    heroRef.current?.replay();
  };

  return (
    <section
      data-phase={phase}
      className="hero relative isolate flex h-[calc(100svh-3.5rem)] min-h-[560px] flex-col overflow-hidden bg-[#0b0908] text-[#F4EBDD]"
    >
      <canvas ref={canvasRef} className="absolute inset-0 -z-10 h-full w-full" aria-hidden="true" />
      <div className="hero-grain pointer-events-none absolute -inset-[10%] -z-10" aria-hidden="true" />

      <div className="flex flex-1 flex-col items-center justify-center px-6 pb-10 text-center">
        <h1
          ref={titleRef}
          className="hero-reveal hero-title max-w-5xl text-4xl font-bold tracking-tight text-balance sm:text-6xl lg:text-7xl"
          style={{ fontFamily: 'var(--font-quicksand), sans-serif' }}
        >
          {tagline}
        </h1>
        <span
          className="hero-reveal hero-rise mt-8 block h-px w-24 bg-gradient-to-r from-transparent via-leather-light to-transparent"
          style={delay(300)}
          aria-hidden="true"
        />
        <p
          className="hero-reveal hero-rise mt-8 max-w-2xl text-lg leading-relaxed text-[#F4EBDD]/70 sm:text-xl"
          style={delay(450)}
        >
          {intro}
        </p>
        <div className="hero-reveal hero-rise mt-10" style={delay(700)}>
          <Link
            href={`/${locale}/contact`}
            className="inline-flex items-center gap-2 rounded-full border border-leather-light/40 bg-leather/90 px-7 py-3.5 text-sm font-medium text-[#FBF4EC] shadow-[0_0_40px_-8px_rgba(201,138,75,0.6)] transition hover:bg-leather"
          >
            {cta}
            <span aria-hidden="true">→</span>
          </Link>
        </div>
      </div>

      <div
        className="hero-reveal pointer-events-none absolute inset-x-0 bottom-20 flex flex-col items-center gap-3"
        style={delay(1400)}
        aria-hidden="true"
      >
        <span className="text-[10px] uppercase tracking-[0.35em] text-[#F4EBDD]/50">{scrollLabel}</span>
        <span className="relative block h-10 w-px overflow-hidden bg-[#F4EBDD]/15">
          <span className="scroll-cue absolute inset-0 bg-leather-light" />
        </span>
      </div>

      {played && (
        <button
          type="button"
          onClick={replay}
          className="hero-reveal absolute bottom-20 right-6 flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs text-[#F4EBDD]/50 transition hover:bg-white/5 hover:text-[#F4EBDD]/90"
          style={delay(1600)}
        >
          <span aria-hidden="true">↻</span>
          {replayLabel}
        </button>
      )}

      <div
        className="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-gradient-to-b from-transparent to-gray-50 dark:to-gray-950"
        aria-hidden="true"
      />

      <noscript>
        <style>{'.hero-reveal,.reveal{opacity:1!important;filter:none!important;transform:none!important}'}</style>
      </noscript>
    </section>
  );
}
