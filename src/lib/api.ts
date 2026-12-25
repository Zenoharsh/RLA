import { WP_ORIGIN } from "./wp-origin";
import { DAILY_TRACKERS } from "./site";

// WP_API_URL lets local development point at a mirror/mock when the origin is unreachable.
const API_URL = process.env.WP_API_URL || `${WP_ORIGIN}/wp-json/wp/v2`;

export interface WPPost {
  id: number;
  date: string;
  modified?: string;
  slug: string;
  categories?: number[];
  title: {
    rendered: string;
  };
  excerpt: {
    rendered: string;
  };
  content: {
    rendered: string;
  };
  author: number;
  featured_media?: number;
  _embedded?: {
    author?: Array<{
      name: string;
      description?: string;
    }>;
    "wp:featuredmedia"?: Array<{
      source_url: string;
      alt_text?: string;
      media_details?: { width: number; height: number };
    }>;
    "wp:term"?: Array<
      Array<{
        id: number;
        name: string;
        slug: string;
        taxonomy: string;
      }>
    >;
  };
}

export interface WPCategory {
  id: number;
  name: string;
  slug: string;
  count: number;
  parent?: number;
}

export interface PostsPage {
  posts: WPPost[];
  total: number;
  totalPages: number;
}

const IS_BUILD = process.env.NEXT_PHASE === "phase-production-build";

// Only embed what the UI uses (full _embed also pulls replies etc. and is much slower on WP).
const EMBED = "author,wp:term,wp:featuredmedia";
// Pages are only used for their title and content.
const PAGE_FIELDS = "id,slug,title,content,date,modified";

/**
 * Cache tags on WordPress data, so /api/revalidate can refresh just what an edit touched instead
 * of waiting for the time-based revalidate. Every WP fetch also carries WP_TAG.
 */
export const WP_TAG = "wp";
export const POSTS_TAG = "wp-posts"; // post lists, counts and the sitemap index
export const MEDIA_TAG = "wp-media"; // media library lookups (digest/tracker PDFs, covers, images)
export const CATEGORIES_TAG = "wp-categories";
export const postTag = (slug: string) => `wp-post:${slug}`;
export const pageTag = (slug: string) => `wp-page:${slug}`;

/**
 * Fetch from the WP REST API with a timeout, retrying once at runtime.
 *
 * At runtime it throws on failure on purpose: during ISR a thrown error keeps the last good
 * page online, whereas returning [] would replace it with an empty page / 404. Callers that can
 * live without the data should `.catch()` with a fallback.
 *
 * During `next build` it never throws: WordPress is often too slow for the build's time limit,
 * so pages are generated with empty data and fill in on their first background revalidation.
 */
async function wpFetch(
  path: string,
  init: RequestInit & { next?: { revalidate?: number; tags?: string[] } }
): Promise<Response> {
  if (init.next) init = { ...init, next: { ...init.next, tags: [WP_TAG, ...(init.next.tags ?? [])] } };
  let lastError: unknown;
  for (let attempt = 0; attempt < (IS_BUILD ? 1 : 2); attempt++) {
    try {
      const res = await fetch(`${API_URL}${path}`, {
        ...init,
        signal: AbortSignal.timeout(IS_BUILD ? 50_000 : 55_000), // build: stay under the 60s per-page limit
      });
      if (res.ok) return res;
      lastError = new Error(`WP ${path} responded ${res.status}`);
      if (res.status < 500) break; // 4xx won't improve on retry
    } catch (error) {
      lastError = error;
    }
  }
  if (IS_BUILD) {
    console.warn(`WordPress unavailable during build (${path}); using empty data`, lastError);
    return new Response("[]", { headers: { "content-type": "application/json", "x-wp-total": "0", "x-wp-totalpages": "0" } });
  }
  throw lastError;
}

// Media lives on the WordPress host, which some visitors' networks can't reach. Point every
// uploads URL at our own domain instead; next.config rewrites /wp-content/uploads/* to WordPress,
// so browsers only ever talk to this site. Matches both plain and JSON-escaped (\/) forms.
// Covers the old host and the WordPress host (www. / cms.), since stored content mixes them.
const MEDIA_ORIGIN = /https?:(\\?\/)\\?\/(?:(?:www|cms)\.)?redlanternanalytica\.com\\?\/wp-content\\?\/uploads\\?\//g;

/** Rewrite WordPress media URLs in any string (HTML, JSON text) to same-origin paths. */
export function proxyMedia(text: string) {
  return text.replace(MEDIA_ORIGIN, (_m, slash: string) =>
    slash === "\\/" ? "\\/wp-content\\/uploads\\/" : "/wp-content/uploads/"
  );
}

/** Parse a WP REST response with media URLs already pointed at this site. */
async function wpJson<T>(res: Response): Promise<T> {
  return JSON.parse(proxyMedia(await res.text())) as T;
}

/**
 * Paginated post query. `categories` / `exclude` are WP category IDs.
 */
export async function fetchPostsPage({
  perPage = 12,
  page = 1,
  categories,
  exclude,
}: {
  perPage?: number;
  page?: number;
  categories?: number[];
  exclude?: number[];
} = {}): Promise<PostsPage> {
  // Asking WP to _embed authors/terms/media into a list is very slow on this host, so lists are
  // fetched lean and the embedded data is filled in from three small, cacheable lookups below.
  const params = new URLSearchParams({ per_page: String(perPage), page: String(page), _fields: LIST_FIELDS });
  if (categories?.length) params.set("categories", categories.join(","));
  if (exclude?.length) params.set("categories_exclude", exclude.join(","));
  const res = await wpFetch(`/posts?${params}`, { next: { revalidate: 1800, tags: [POSTS_TAG] } });
  const posts = await wpJson<WPPost[]>(res);
  return {
    posts: await attachEmbeds(posts),
    total: Number(res.headers.get("x-wp-total") ?? 0),
    totalPages: Number(res.headers.get("x-wp-totalpages") ?? 1),
  };
}

const LIST_FIELDS = "id,date,modified,slug,title,excerpt,categories,author,featured_media";

/**
 * Rebuild the `_embedded` shape the UI reads (author, wp:term, wp:featuredmedia) for lean
 * post lists: category names from the cached category list, plus one request each for the
 * featured images and author names of the whole list.
 */
async function attachEmbeds(posts: WPPost[]): Promise<WPPost[]> {
  if (posts.length === 0) return posts;
  const mediaIds = [...new Set(posts.map((p) => p.featured_media).filter((id): id is number => !!id))];
  const authorIds = [...new Set(posts.map((p) => p.author).filter(Boolean))];

  const [cats, media, authors] = await Promise.all([
    fetchCategories(),
    mediaIds.length
      ? wpFetch(`/media?include=${mediaIds.join(",")}&per_page=${mediaIds.length}&_fields=id,source_url,alt_text`, {
          next: { revalidate: 86400, tags: [MEDIA_TAG] },
        }).then((r) => wpJson<{ id: number; source_url: string; alt_text?: string }[]>(r))
      : Promise.resolve([]),
    // Author names are cosmetic; some hosts hide /users, so fall back to the org name.
    wpFetch(`/users?include=${authorIds.join(",")}&per_page=${authorIds.length}&_fields=id,name`, {
      next: { revalidate: 86400 },
    })
      .then((r) => wpJson<{ id: number; name: string }[]>(r))
      .catch(() => []),
  ]);

  return posts.map((p) => {
    const terms = (p.categories ?? [])
      .map((id) => cats.find((c) => c.id === id))
      .filter((c): c is WPCategory => !!c)
      .map((c) => ({ id: c.id, name: c.name, slug: c.slug, taxonomy: "category" }));
    const image = media.find((m) => m.id === p.featured_media);
    const author = authors.find((a) => a.id === p.author);
    return {
      ...p,
      content: p.content ?? { rendered: "" },
      _embedded: {
        author: author ? [{ name: author.name }] : undefined,
        "wp:term": [terms],
        "wp:featuredmedia": image ? [{ source_url: image.source_url, alt_text: image.alt_text }] : undefined,
      },
    };
  });
}

/** Every item of a REST list, fetched 100 at a time. Keep `_fields` small: this is for indexes. */
async function fetchAllPages<T>(path: string, tags: string[]): Promise<T[]> {
  const fetchPage = (page: number) => wpFetch(`${path}&per_page=100&page=${page}`, { next: { revalidate: 3600, tags } });
  const first = await fetchPage(1);
  const totalPages = Number(first.headers.get("x-wp-totalpages") ?? 1);
  const rest = await Promise.all(Array.from({ length: Math.max(0, totalPages - 1) }, (_, i) => fetchPage(i + 2)));
  return (await Promise.all([first, ...rest].map((res) => wpJson<T[]>(res)))).flat();
}

/** Slug and last-modified date of every post, for the sitemap. */
export function fetchPostIndex(): Promise<{ slug: string; modified: string }[]> {
  return fetchAllPages(`/posts?_fields=slug,modified`, [POSTS_TAG]);
}

export async function fetchPosts(limit = 5): Promise<WPPost[]> {
  return (await fetchPostsPage({ perPage: limit })).posts;
}

export async function fetchCategories(): Promise<WPCategory[]> {
  const res = await wpFetch(`/categories?per_page=100`, { next: { revalidate: 86400, tags: [CATEGORIES_TAG] } });
  return wpJson<WPCategory[]>(res);
}

/**
 * Resolve a category by exact slug. Sub-categories (e.g. china under asia) are
 * returned in `ids` so a parent archive also lists its children's posts.
 */
export async function resolveCategory(
  slug: string
): Promise<{ category: WPCategory; ids: number[] } | null> {
  const categories = await fetchCategories();
  const category = categories.find((c) => c.slug === slug);
  if (!category) return null;
  const ids = [category.id, ...categories.filter((c) => c.parent === category.id).map((c) => c.id)];
  return { category, ids };
}

export async function fetchPostsByCategory(slug: string, limit = 20): Promise<WPPost[]> {
  const resolved = await resolveCategory(slug);
  if (!resolved) return [];
  return (await fetchPostsPage({ perPage: limit, categories: resolved.ids })).posts;
}

/** Returns null when no post has this slug; throws when WordPress can't be reached. */
export async function fetchPostBySlug(slug: string): Promise<WPPost | null> {
  const res = await wpFetch(`/posts?slug=${encodeURIComponent(slug)}&_embed=${EMBED}`, {
    next: { revalidate: 3600, tags: [postTag(slug)] },
  });
  const posts = await wpJson<WPPost[]>(res);
  return posts[0] ?? null;
}

/** Returns null when no page has this slug; throws when WordPress can't be reached. */
export async function fetchPageBySlug(slug: string): Promise<WPPost | null> {
  const res = await wpFetch(`/pages?slug=${encodeURIComponent(slug)}&_fields=${PAGE_FIELDS}`, {
    next: { revalidate: 3600, tags: [pageTag(slug)] },
  });
  const pages = await wpJson<WPPost[]>(res);
  return pages[0] ?? null;
}

export async function searchPosts(query: string, limit = 20): Promise<WPPost[]> {
  try {
    const res = await wpFetch(`/posts?search=${encodeURIComponent(query)}&per_page=${limit}&_embed=${EMBED}`, {
      cache: "no-store", // Search results shouldn't be cached aggressively
    });
    return await wpJson<WPPost[]>(res);
  } catch (error) {
    console.error("Error searching posts:", error);
    return [];
  }
}

const NAMED_ENTITIES: Record<string, string> = {
  nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'",
  hellip: "\u2026", ndash: "\u2013", mdash: "\u2014",
  lsquo: "\u2018", rsquo: "\u2019", ldquo: "\u201C", rdquo: "\u201D",
};

/**
 * Decode HTML entities (WP titles arrive as e.g. "India&#8217;s"). Safe to render as text.
 */
export function decodeEntities(text: string) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, code: string) => {
    if (code[0] === "#") {
      const n = code[1].toLowerCase() === "x" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : match;
    }
    return NAMED_ENTITIES[code.toLowerCase()] ?? match;
  });
}

/**
 * Utility function to strip HTML tags from a string
 */
export function stripHtml(html: string) {
  return decodeEntities(html.replace(/<[^>]*>?/gm, ""))
    .replace(/\s+/g, " ")
    .trim();
}

/* ------------------------------------------------------------------ */
/* Trackers (digests)                                                  */
/* ------------------------------------------------------------------ */

export interface TrackerIssue {
  title: string;
  period: string;
  cover?: string;
  pdf: string;
}

export interface Tracker {
  slug: string;
  title: string;
  description: string;
  issues: TrackerIssue[];
  modified?: string;
}

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

/**
 * Derive a human period ("February 2026", "1\u201315 August 2025") from a PDF file name.
 * When the name has no year, the upload folder (/uploads/YYYY/MM/) is used to infer it.
 */
function issuePeriod(pdfUrl: string): string {
  const file = decodeURIComponent(pdfUrl.split("/").pop() || "").replace(/\.pdf$/i, "").toLowerCase();
  const words = file.split(/[^a-z0-9]+/).filter(Boolean);

  let month = -1;
  for (const w of words) {
    // Abbreviations ("feb", "sept") or near-misspellings ("janurary"), but not words like "decision"
    const idx = MONTHS.findIndex(
      (m) =>
        (w.length >= 3 && m.startsWith(w)) ||
        (w.length > 4 && m.slice(0, 4) === w.slice(0, 4) && Math.abs(m.length - w.length) <= 1)
    );
    if (idx !== -1) { month = idx; break; }
  }
  const yearMatch = file.match(/20\d\d/);
  let year = yearMatch ? Number(yearMatch[0]) : undefined;

  if (!year && month !== -1) {
    const upload = pdfUrl.match(/uploads\/(20\d\d)\/(\d\d)\//);
    if (upload) {
      year = Number(upload[1]);
      if (month + 1 > Number(upload[2])) year -= 1;
    }
  }

  const range = file.match(/(?:^|[^0-9])(\d{1,2})(?:st|nd|rd|th)?[- ](?:to|t0)?-?(\d{1,2})(?:st|nd|rd|th)?(?=[^0-9])/);
  const dayRange = range && Number(range[1]) <= 31 && Number(range[2]) <= 31 ? `${Number(range[1])}\u2013${Number(range[2])} ` : "";

  if (month === -1) return year ? String(year) : "";
  const monthName = MONTHS[month][0].toUpperCase() + MONTHS[month].slice(1);
  return `${dayRange}${monthName}${year ? ` ${year}` : ""}`;
}

/** Pick the widest srcset candidate up to `maxWidth`, falling back to src. */
function bestImage(tag: string, maxWidth = 1100): string | undefined {
  const src = tag.match(/\ssrc=["']([^"']+)["']/i)?.[1];
  const srcset = tag.match(/\ssrcset=["']([^"']+)["']/i)?.[1];
  if (!srcset) return src;
  const candidates = srcset
    .split(",")
    .map((c) => c.trim().split(/\s+/))
    .map(([url, w]) => ({ url, w: parseInt(w, 10) || 0 }))
    .filter((c) => c.w && c.w <= maxWidth)
    .sort((a, b) => b.w - a.w);
  return candidates[0]?.url ?? src;
}

/**
 * Digest pages in WordPress are Elementor layouts of (cover image -> "View More" PDF button)
 * pairs. Walk the markup in document order and pair each PDF link with the image before it.
 */
export function parseTrackerHtml(html: string): Omit<Tracker, "slug" | "title"> {
  const issues: TrackerIssue[] = [];
  const seen = new Set<string>();
  let pendingCover: string | undefined;

  const tagRe = /<img\b[^>]*>|<a\b[^>]*href=["']([^"']+\.pdf)["'][^>]*>/gi;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(html))) {
    if (m[0].toLowerCase().startsWith("<img")) {
      pendingCover = bestImage(m[0]);
      continue;
    }
    const pdf = m[1];
    if (seen.has(pdf)) continue;
    seen.add(pdf);
    const period = issuePeriod(pdf);
    issues.push({ pdf, cover: pendingCover, period, title: period || "Issue" });
    pendingCover = undefined;
  }

  // First meaningful paragraph (skip "Home / ..." breadcrumbs) is the tracker's description.
  const description =
    [...html.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)]
      .map((p) => stripHtml(p[1]))
      .find((t) => t.length > 60 && !/^home\s*\//i.test(t)) ?? "";

  return { description, issues };
}

/**
 * Which uploaded PDFs belong to which digest, matched on the (inconsistently named) file name,
 * e.g. "MEA-DIGEST-OCT.pdf", "Inside-the-Great-Firewall-RLAs-China-Digest-…", "eurpe-digest-sept".
 */
const DIGEST_FILES: Record<string, RegExp> = {
  "indias-diplomatic-digest": /diplomatic-digest|mea-digest/,
  "china-digest": /chin[ae]-digest/,
  "indian-ocean-region-digest": /indian-ocean-region|(^|-)ior-/,
  "tibet-brief": /tibet(?!-daily)/,
  "neighbourhood-digest": /neighbou?rhood-digest/,
  "europe-digest": /eu\w*pe-digest/,
  "africa-digest": /africa-digest/,
  "america-digest": /americas?-digest/,
  "tech-ai-digest": /tech-ai-digest/,
  "west-asia-digest": /west-asia-digest/,
};

interface Upload {
  pdf: string;
  cover?: string;
  /** Upload date, "YYYY-MM-DD". */
  date: string;
}

const DAILY_FILE = /daily-tracker/;

type MediaItem = { source_url: string; media_details?: { sizes?: Record<string, { source_url: string }> } };

const mediaImage = (m: MediaItem) => m.media_details?.sizes?.large?.source_url ?? m.media_details?.sizes?.full?.source_url ?? m.source_url;

/**
 * File name reduced to what a PDF and its cover image share: covers are uploaded as
 * "<pdf name>-images-0.jpg", and WordPress/compressors add "-1", "-scaled", "_2_11zon", "_compressed".
 */
function fileKey(url: string) {
  return decodeURIComponent(url.split("/").pop() ?? "")
    .toLowerCase()
    .replace(/\.[a-z0-9]+$/, "")
    .split("-images-0")[0]
    .replace(/_\d+_11zon|_compressed|-scaled/g, "")
    .replace(/(-\d)+$|-+$/, "");
}

/**
 * Every PDF in the media library, newest first, each with its cover: the image uploaded alongside
 * it when there is one, otherwise the preview WordPress renders from its first page
 * ("<name>-pdf.jpg"). Lets a digest issue, report or daily tracker appear by just uploading it.
 * All of them are listed (not just the latest 100) because daily trackers add ~60 PDFs a month.
 */
async function fetchUploads(): Promise<Upload[]> {
  const [pdfs, images] = await Promise.all([
    fetchAllPages<{ source_url: string; date: string }>(`/media?mime_type=application/pdf&_fields=source_url,date`, [MEDIA_TAG]),
    wpFetch(`/media?media_type=image&search=images-0&per_page=100&_fields=source_url,media_details`, {
      next: { revalidate: 3600, tags: [MEDIA_TAG] },
    }).then((res) => wpJson<MediaItem[]>(res)),
  ]);
  const covers = new Map<string, string>();
  for (const image of images) {
    const key = fileKey(image.source_url);
    if (!covers.has(key)) covers.set(key, mediaImage(image)); // newest first
  }
  return pdfs.map((m) => ({
    pdf: m.source_url,
    cover: covers.get(fileKey(m.source_url)) ?? m.source_url.replace(/-*\.pdf$/i, "-pdf.jpg"),
    date: m.date.slice(0, 10),
  }));
}

/**
 * Upload folders whose files went missing from the WordPress server (found December 2026): the media
 * library still lists them, but they 404. Another copy of the same file is preferred where one exists.
 */
const LOST_UPLOADS = /uploads\/(2025\/(08|09|10|11|12)|2026\/(01|02|03|10))\//;

/** The newest copy of each uploaded PDF that still exists on the server, by fileKey(). */
function survivingCopies(uploads: Upload[]): Map<string, Upload> {
  const copies = new Map<string, Upload>();
  for (const upload of uploads) {
    const key = fileKey(upload.pdf);
    if (!LOST_UPLOADS.test(upload.pdf) && !copies.has(key)) copies.set(key, upload); // newest first
  }
  return copies;
}

/** Sortable value for an issuePeriod() string ("1–15 August 2025" → 20250801); 0 if unknown. */
function periodKey(period: string): number {
  const m = period.match(/(?:(\d{1,2})–\d{1,2} )?([A-Za-z]+)(?: (20\d\d))?/);
  const month = m ? MONTHS.indexOf(m[2].toLowerCase()) : -1;
  if (!m || month === -1 || !m[3]) return 0;
  return Number(m[3]) * 10000 + (month + 1) * 100 + Number(m[1] ?? 1);
}

/** Add uploaded issues the digest page doesn't link yet (by period), newest first. */
function withUploads(slug: string, linked: TrackerIssue[], uploads: Upload[]): TrackerIssue[] {
  const match = DIGEST_FILES[slug];
  if (!match) return linked;
  const surviving = survivingCopies(uploads);
  const issues = linked.map((issue) => {
    const copy = LOST_UPLOADS.test(issue.pdf) && surviving.get(fileKey(issue.pdf));
    return copy ? { ...issue, pdf: copy.pdf } : issue;
  });
  const periods = new Set(issues.map((i) => i.period));
  const extra: TrackerIssue[] = [];
  for (const upload of uploads) {
    const file = decodeURIComponent(upload.pdf.split("/").pop() ?? "").toLowerCase();
    const period = issuePeriod(upload.pdf);
    // Needs a recognisable month so it can be dated; re-uploads of a listed issue are skipped.
    if (!match.test(file) || DAILY_FILE.test(file) || !periodKey(period) || periods.has(period)) continue;
    periods.add(period);
    extra.push({ pdf: upload.pdf, cover: upload.cover, period, title: period });
  }
  if (!extra.length) return issues;
  return [...issues, ...extra].sort((a, b) => periodKey(b.period) - periodKey(a.period));
}

const SMALL_WORDS = new Set(["a", "an", "and", "as", "at", "by", "for", "from", "in", "of", "on", "or", "the", "to", "under", "vs", "with"]);
const ACRONYMS = new Set(["ai", "aagc", "imec", "ior", "mea", "nscm", "opec", "prc", "rla", "uae", "us"]);

/** Readable title from a report's file name ("THE-PRCS-RECENT-NAVAL-DRILLS-BY-TEAM-RLA.pdf" → "The PRC's Recent Naval Drills"). */
function reportTitle(pdf: string): string {
  const stem = decodeURIComponent(pdf.split("/").pop() ?? "")
    .replace(/\.pdf$/i, "")
    .replace(/_\d+_11zon|_compressed|_revised|_\d{8}_\d{6}_\d{4}/gi, "")
    .replace(/(-\d)+$|-+$/, "")
    .replace(/[-_](rla-report|report-by-(the-)?team-rla|(report-)?by-(the-)?(team-rla|rla|red-lantern-analytica))$/i, "");
  const shouting = stem === stem.toUpperCase();
  return stem
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((word, i) => {
      const lower = word.toLowerCase();
      if (ACRONYMS.has(lower)) return lower.toUpperCase();
      if (/^(prc|imec|rla)s$/.test(lower)) return `${lower.slice(0, -1).toUpperCase()}’s`;
      if (/^(india|china|myanmar)s$/.test(lower)) return `${lower[0].toUpperCase()}${lower.slice(1, -1)}’s`;
      if (i > 0 && SMALL_WORDS.has(lower)) return lower;
      const w = shouting ? lower : word;
      return w[0].toUpperCase() + w.slice(1);
    })
    .join(" ");
}

/** "uploads/2026/03/…" → 202603, for newest-first ordering; 0 if the path has no date. */
const uploadMonth = (url: string) => Number(url.match(/uploads\/(20\d\d)\/(\d\d)\//)?.slice(1).join("") ?? 0);

/** Uploads older than this are only shown if the reports page links them (they're mostly news trackers). */
const REPORTS_SINCE = "2026-03-01";

/**
 * Report PDFs: the ones linked on the WordPress "reports" page plus any report uploaded to the
 * media library since (any PDF that isn't a digest), newest first. Re-uploads are listed once.
 */
export async function fetchReportLibrary(): Promise<TrackerIssue[]> {
  const [page, uploads] = await Promise.all([fetchPageBySlug("reports"), fetchUploads()]);
  const listed = page ? parseTrackerHtml(page.content.rendered).issues : [];
  const surviving = survivingCopies(uploads);
  const seen = new Set<string>();
  const reports: (TrackerIssue & { month: number })[] = [];
  for (const { pdf, cover } of [...listed, ...uploads.filter((u) => u.date >= REPORTS_SINCE)]) {
    const key = fileKey(pdf);
    // Digests have their own pages; a name without letters ("1.pdf") can't be titled.
    if (seen.has(key) || /digest|tibet-the-monthly|(^|-)ior-|daily-tracker/.test(key) || !/[a-z]{3}/.test(key)) continue;
    seen.add(key);
    const month = uploadMonth(pdf);
    const period = month ? `${MONTHS[(month % 100) - 1][0].toUpperCase()}${MONTHS[(month % 100) - 1].slice(1)} ${Math.floor(month / 100)}` : "";
    // Short names ("bfr.pdf") say nothing; use a generic title rather than "Bfr".
    const title = key.length < 6 ? "RLA Report" : reportTitle(pdf);
    // Keep the listed report's title and date, but open a copy that still exists.
    const file = (LOST_UPLOADS.test(pdf) && surviving.get(key)) || { pdf, cover };
    reports.push({ pdf: file.pdf, cover: file.cover, period, title, month });
  }
  return reports.sort((a, b) => b.month - a.month);
}

export interface DailyTracker {
  slug: string;
  title: string;
  blurb: string;
  /** Newest first, one per day. */
  issues: { date: string; pdf: string; cover?: string }[];
}

/**
 * The day a daily-tracker PDF covers, "YYYY-MM-DD", read from its file name:
 * "…-13-December-2026", "…-December-13-2026", "…-2026-12-13" or "…-13-12-2026".
 */
function dailyDate(pdf: string): string | null {
  const file = decodeURIComponent(pdf.split("/").pop() ?? "").toLowerCase();
  const month = (word: string) => MONTHS.findIndex((m) => word.length >= 3 && m.startsWith(word.slice(0, 3))) + 1;
  let m: RegExpMatchArray | null;
  let y = 0, mo = 0, d = 0;
  if ((m = file.match(/(?:^|[^0-9])(\d{1,2})(?:st|nd|rd|th)?[-_ .]+([a-z]{3,})[-_ ,.]+(20\d\d)/))) [d, mo, y] = [+m[1], month(m[2]), +m[3]];
  else if ((m = file.match(/([a-z]{3,})[-_ .]+(\d{1,2})(?:st|nd|rd|th)?[-_ ,.]+(20\d\d)/))) [mo, d, y] = [month(m[1]), +m[2], +m[3]];
  else if ((m = file.match(/(20\d\d)[-_.](\d{1,2})[-_.](\d{1,2})(?!\d)/))) [y, mo, d] = [+m[1], +m[2], +m[3]];
  else if ((m = file.match(/(?:^|[^0-9])(\d{1,2})[-_.](\d{1,2})[-_.](20\d\d)/))) [d, mo, y] = [+m[1], +m[2], +m[3]];
  if (!y || mo < 1 || mo > 12 || new Date(Date.UTC(y, mo - 1, d)).getUTCDate() !== d) return null;
  return `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** A daily tracker's editions from the media library; null if the slug isn't a daily tracker. */
export async function fetchDailyTracker(slug: string): Promise<DailyTracker | null> {
  const tracker = DAILY_TRACKERS.find((t) => t.slug === slug);
  if (!tracker) return null;
  const byDate = new Map<string, DailyTracker["issues"][number]>();
  for (const upload of await fetchUploads()) {
    const file = decodeURIComponent(upload.pdf.split("/").pop() ?? "").toLowerCase();
    if (!tracker.file.test(file)) continue;
    const date = dailyDate(upload.pdf) ?? upload.date; // undated name: use the day it was uploaded
    if (!byDate.has(date)) byDate.set(date, { date, pdf: upload.pdf, cover: upload.cover }); // newest upload wins
  }
  return {
    slug,
    title: tracker.label,
    blurb: tracker.blurb,
    issues: [...byDate.values()].sort((a, b) => b.date.localeCompare(a.date)),
  };
}

export interface TeamMember {
  name: string;
  title: string;
  img?: string;
}

/**
 * People on a WordPress "team member" page (Team, Mentors): each card's photo, name and role,
 * in page order. Lets the team be edited in WordPress.
 */
export async function fetchTeamMembers(slug: string): Promise<TeamMember[]> {
  const page = await fetchPageBySlug(slug);
  if (!page) return [];
  return page.content.rendered
    .split(/class="wpr-team-member"/)
    .slice(1)
    .map((card) => ({
      img: card.match(/<img\b[^>]*\ssrc="([^"]+)"/)?.[1],
      name: stripHtml(card.match(/class="wpr-member-name"[^>]*>([\s\S]*?)<\/h\d>/)?.[1] ?? ""),
      title: stripHtml(card.match(/class="wpr-member-job"[^>]*>([\s\S]*?)<\/div>/)?.[1] ?? ""),
    }))
    .filter((member) => member.name);
}

export async function fetchTracker(slug: string): Promise<Tracker | null> {
  const [page, uploads] = await Promise.all([fetchPageBySlug(slug), fetchUploads()]);
  if (!page) return null;
  const parsed = parseTrackerHtml(page.content.rendered);
  return {
    slug,
    title: decodeEntities(page.title.rendered),
    modified: page.modified ?? page.date,
    ...parsed,
    issues: withUploads(slug, parsed.issues, uploads),
  };
}

/**
 * Format a WP date string into a more readable format
 */
export function formatDate(dateString: string) {
  const date = new Date(dateString);
  return date.toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
  }).toUpperCase();
}

export interface YouTubeVideo {
  id: string;
  title: string;
  link: string;
  thumbnail: string;
  published: string;
}

export async function fetchYouTubeVideos(channelId: string, limit = 4): Promise<YouTubeVideo[]> {
  try {
    const res = await fetch(`https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}`, {
      next: { revalidate: 3600 }
    });
    
    if (!res.ok) throw new Error("Failed to fetch YT RSS");
    const xml = await res.text();
    
    // We can use simple regex matching to extract entry fields since RSS XML structure from YT is very stable
    const entries: YouTubeVideo[] = [];
    const entryRegex = /<entry>([\s\S]*?)<\/entry>/g;
    let match;
    
    while ((match = entryRegex.exec(xml)) !== null && entries.length < limit) {
      const entryStr = match[1];
      const idMatch = entryStr.match(/<yt:videoId>([^<]+)<\/yt:videoId>/);
      const titleMatch = entryStr.match(/<title>([^<]+)<\/title>/);
      const linkMatch = entryStr.match(/<link rel="alternate" href="([^"]+)"/);
      const pubMatch = entryStr.match(/<published>([^<]+)<\/published>/);
      
      if (idMatch && titleMatch) {
        entries.push({
          id: idMatch[1],
          title: titleMatch[1].replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'"),
          link: linkMatch ? linkMatch[1] : `https://www.youtube.com/watch?v=${idMatch[1]}`,
          thumbnail: `https://i.ytimg.com/vi/${idMatch[1]}/maxresdefault.jpg`, // Using maxresdefault or hqdefault
          published: pubMatch ? pubMatch[1] : new Date().toISOString()
        });
      }
    }
    
    return entries;
  } catch (err) {
    console.error("Error fetching YT videos:", err);
    return [];
  }
}

/**
 * Fetch several digest pages in a single request (WP accepts a comma-separated slug list),
 * returned in the order given. Pages that are missing or have no issues are left out.
 */
export async function fetchTrackers(slugs: string[]): Promise<Tracker[]> {
  const [pages, uploads] = await Promise.all([
    wpFetch(`/pages?slug=${slugs.map(encodeURIComponent).join(",")}&per_page=${slugs.length}&_fields=${PAGE_FIELDS}`, {
      next: { revalidate: 3600, tags: slugs.map(pageTag) },
    }).then((res) => wpJson<WPPost[]>(res)),
    fetchUploads(),
  ]);
  return slugs.flatMap((slug) => {
    const page = pages.find((p) => p.slug === slug);
    if (!page) return [];
    const parsed = parseTrackerHtml(page.content.rendered);
    const issues = withUploads(slug, parsed.issues, uploads);
    return issues.length
      ? [{ slug, title: decodeEntities(page.title.rendered), modified: page.modified ?? page.date, ...parsed, issues }]
      : [];
  });
}
