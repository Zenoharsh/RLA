import { fetchPageBySlug } from "@/lib/api";
import Footer from "@/components/Footer";
import { notFound } from "next/navigation";

export const metadata = { title: "Submissions | Red Lantern Analytica", alternates: { canonical: "/submission" } };

// Static page regenerated in the background (ISR); a failed refresh keeps the last good version.
export const revalidate = 3600;

export default async function SubmissionPage() {
  const page = await fetchPageBySlug("submissions") || await fetchPageBySlug("submission");

  if (!page) {
    notFound();
  }

  return (
    <main className="w-full bg-background min-h-screen flex flex-col">
      <div className="flex-1 w-full max-w-4xl mx-auto px-4 sm:px-6 py-16 lg:py-24">
        {/* Page Header */}
        <header className="space-y-4 mb-16 border-b border-surface-container-high pb-8">
          <div className="flex items-center gap-2 mb-4">
            <span className="h-1.5 w-1.5 rounded-full bg-primary animate-pulse"></span>
            <span className="font-label-caps text-label-caps uppercase tracking-widest text-primary font-semibold">CONTRIBUTE</span>
          </div>
          <h1 
            className="text-on-surface font-display-hero text-[36px] sm:text-[48px] tracking-tight leading-[1.1]"
            dangerouslySetInnerHTML={{ __html: page.title.rendered }}
          />
        </header>

        {/* Page Body */}
        <div 
          className="wp-content max-w-none"
          dangerouslySetInnerHTML={{ __html: page.content.rendered }}
        />
      </div>

      <Footer />
    </main>
  );
}
