import Link from "@/components/Link";
import TrackerIssueCard from "@/components/TrackerIssueCard";
import type { DailyTracker } from "@/lib/api";
import { DAILY_TRACKERS } from "@/lib/site";

const longDate = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const weekday = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { weekday: "long", timeZone: "UTC" });
const monthOf = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });

/** A daily tracker: the latest edition up top, then every earlier one by month. */
export default function DailyTrackerView({ tracker }: { tracker: DailyTracker }) {
  const [latest, ...archive] = tracker.issues;
  const months = new Map<string, typeof archive>();
  for (const issue of archive) months.set(monthOf(issue.date), [...(months.get(monthOf(issue.date)) ?? []), issue]);
  const others = DAILY_TRACKERS.filter((t) => t.slug !== tracker.slug);

  return (
    <>
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-14 items-start mb-16">
        {latest && (
          <div className="lg:col-span-4 lg:order-2">
            <TrackerIssueCard
              issue={{ title: longDate(latest.date), period: longDate(latest.date), pdf: latest.pdf, cover: latest.cover }}
              trackerTitle={tracker.title}
              latest
              size="lg"
            />
          </div>
        )}
        <div className="lg:col-span-8 lg:order-1 space-y-6">
          <div className="space-y-3">
            <div className="flex items-center gap-2">
              <span className="h-2 w-2 rounded-full bg-primary" />
              <span className="font-label-caps text-label-caps uppercase tracking-widest text-primary font-semibold">
                RLA BRIEFS · DAILY TRACKER
              </span>
            </div>
            <h1 className="font-headline-lg text-headline-lg text-on-surface tracking-tight">{tracker.title}</h1>
            <p className="text-on-surface-variant font-body-md max-w-2xl leading-relaxed">{tracker.blurb}</p>
          </div>
          {latest ? (
            <a
              href={latest.pdf}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-2 rounded-full bg-primary px-6 py-3 m3-label-lg uppercase tracking-widest text-white hover:bg-primary/90 transition-colors"
            >
              Read today&apos;s edition · {longDate(latest.date)}
              <span className="material-symbols-outlined text-[18px]">open_in_new</span>
            </a>
          ) : (
            <p className="rounded-3xl border border-dashed border-outline/30 p-8 text-on-surface-variant">
              The first edition will appear here as soon as it is published.
            </p>
          )}
        </div>
      </div>

      {[...months].map(([month, issues]) => (
        <section key={month} className="mb-12">
          <h2 className="m3-headline-sm text-on-surface mb-4">{month}</h2>
          <ul className="divide-y divide-outline/10 rounded-3xl border border-outline/10 overflow-hidden">
            {issues.map((issue) => (
              <li key={issue.pdf}>
                <a
                  href={issue.pdf}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center justify-between gap-4 px-6 py-4 hover:bg-surface-container transition-colors group"
                >
                  <span className="m3-title-md text-on-surface group-hover:text-primary transition-colors">{longDate(issue.date)}</span>
                  <span className="flex items-center gap-4 text-on-surface-variant">
                    <span className="hidden sm:inline m3-label-md">{weekday(issue.date)}</span>
                    <span className="inline-flex items-center gap-1 m3-label-sm uppercase tracking-widest">
                      PDF <span className="material-symbols-outlined text-[16px]">open_in_new</span>
                    </span>
                  </span>
                </a>
              </li>
            ))}
          </ul>
        </section>
      ))}

      <section className="mt-20 pt-10 border-t border-outline/10">
        <h2 className="m3-label-lg uppercase tracking-widest text-on-surface-variant mb-4">Other daily trackers</h2>
        <div className="flex flex-wrap gap-2">
          {others.map((t) => (
            <Link
              key={t.slug}
              href={`/${t.slug}`}
              className="rounded-full bg-surface-container px-4 py-1.5 m3-label-md text-on-surface hover:bg-primary hover:text-white transition-colors"
            >
              {t.label}
            </Link>
          ))}
        </div>
      </section>
    </>
  );
}
