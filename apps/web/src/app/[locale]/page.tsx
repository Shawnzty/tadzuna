import { getTranslations, setRequestLocale } from 'next-intl/server';
import Link from 'next/link';
import { HeroIntro } from '@/components/hero/HeroIntro';
import { Reveal } from '@/components/Reveal';

const PRINCIPLES = ['custom', 'owned', 'delivered'] as const;
const DISPLAY = { fontFamily: 'var(--font-quicksand), sans-serif' };

export default async function HomePage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);
  const t = await getTranslations('home');

  return (
    <div>
      <HeroIntro
        locale={locale}
        tagline={t.rich('tagline', {
          rein: (chunks) => (
            <span data-rein className="hero-rein">
              {chunks}
            </span>
          ),
        })}
        intro={t('intro')}
        cta={t('cta')}
        scrollLabel={t('scroll')}
        replayLabel={t('replay')}
      />

      {/* What we believe */}
      <section className="px-6 py-28 sm:py-40">
        <div className="mx-auto max-w-4xl">
          <Reveal>
            <h2
              className="text-3xl font-bold leading-tight tracking-tight text-balance text-ink sm:text-5xl dark:text-gray-50"
              style={DISPLAY}
            >
              {t('beliefTitle')}
            </h2>
          </Reveal>
          <Reveal delay={200}>
            <span
              className="rein-line mt-12 block h-px w-full bg-gradient-to-r from-leather via-leather-light/60 to-transparent dark:from-leather-light"
              aria-hidden="true"
            />
          </Reveal>
          <Reveal delay={350}>
            <p className="mt-12 max-w-3xl text-lg leading-relaxed text-gray-600 sm:text-xl dark:text-gray-300">
              {t('beliefBody')}
            </p>
          </Reveal>
        </div>
      </section>

      {/* Principles */}
      <section className="px-6 pb-28 sm:pb-40">
        <div className="mx-auto grid max-w-5xl grid-cols-1 gap-14 sm:grid-cols-3 sm:gap-10">
          {PRINCIPLES.map((key, i) => (
            <Reveal key={key} delay={i * 150}>
              <span
                className="rein-line block h-px w-full bg-leather/50 dark:bg-leather-light/40"
                aria-hidden="true"
              />
              <p className="mt-6 text-xs font-medium tracking-[0.3em] text-leather dark:text-leather-light">
                {String(i + 1).padStart(2, '0')}
              </p>
              <h3 className="mt-3 text-xl font-semibold text-ink dark:text-gray-100" style={DISPLAY}>
                {t(`principles.${key}.title`)}
              </h3>
              <p className="mt-3 text-sm leading-relaxed text-gray-600 dark:text-gray-400">
                {t(`principles.${key}.body`)}
              </p>
            </Reveal>
          ))}
        </div>
      </section>

      {/* Closing CTA */}
      <section className="relative overflow-hidden px-6 py-32 text-center sm:py-44">
        <div
          className="pointer-events-none absolute inset-0 -z-10 bg-[radial-gradient(ellipse_at_center,rgba(122,78,42,0.14),transparent_65%)] dark:bg-[radial-gradient(ellipse_at_center,rgba(199,154,106,0.12),transparent_65%)]"
          aria-hidden="true"
        />
        <Reveal>
          <h2
            className="text-3xl font-bold tracking-tight text-balance text-ink sm:text-5xl dark:text-gray-50"
            style={DISPLAY}
          >
            {t('closingTitle')}
          </h2>
        </Reveal>
        <Reveal delay={200}>
          <Link
            href={`/${locale}/contact`}
            className="mt-10 inline-flex items-center gap-2 rounded-full bg-leather px-7 py-3.5 text-sm font-medium text-[#FBF4EC] transition-opacity hover:opacity-90"
          >
            {t('closingCta')}
            <span aria-hidden="true">→</span>
          </Link>
        </Reveal>
      </section>
    </div>
  );
}
