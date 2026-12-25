import { timingSafeEqual } from "node:crypto";
import { revalidateTag } from "next/cache";
import { NextResponse } from "next/server";
import { CATEGORIES_TAG, MEDIA_TAG, POSTS_TAG, WP_TAG, pageTag, postTag } from "@/lib/api";

/**
 * On-demand refresh, called by WordPress when content changes (see wordpress/rla-revalidate.php).
 *
 * POST with header `x-revalidate-secret: <REVALIDATE_SECRET>` and a JSON body:
 *   { "type": "post" | "page", "slug": "...", "oldSlug"?: "..." }
 *   { "type": "media" | "category" | "all" }
 *
 * The edited post or page itself expires immediately, so an editor who reloads it sees the change.
 * Lists and shared data use stale-while-revalidate: the next visitor triggers the refresh, which
 * keeps the slow WordPress origin off the request path.
 */
export async function POST(request: Request) {
  const secret = process.env.REVALIDATE_SECRET;
  if (!secret) {
    return NextResponse.json({ error: "REVALIDATE_SECRET is not set" }, { status: 500 });
  }
  if (!matches(request.headers.get("x-revalidate-secret") ?? "", secret)) {
    return NextResponse.json({ error: "Invalid secret" }, { status: 401 });
  }

  let body: { type?: string; slug?: string; oldSlug?: string };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Body must be JSON" }, { status: 400 });
  }
  const slugs = [body.slug, body.oldSlug].filter((s): s is string => typeof s === "string" && s !== "");

  const now: string[] = [];
  const soon: string[] = [];
  switch (body.type) {
    case "post":
      now.push(...slugs.map(postTag));
      soon.push(POSTS_TAG);
      break;
    case "page":
      now.push(...slugs.map(pageTag));
      break;
    case "media":
      soon.push(MEDIA_TAG);
      break;
    case "category":
      soon.push(CATEGORIES_TAG, POSTS_TAG);
      break;
    case "all":
      soon.push(WP_TAG);
      break;
    default:
      return NextResponse.json({ error: "Unknown type" }, { status: 400 });
  }
  if ((body.type === "post" || body.type === "page") && slugs.length === 0) {
    return NextResponse.json({ error: "slug is required" }, { status: 400 });
  }

  for (const tag of now) revalidateTag(tag, { expire: 0 });
  for (const tag of soon) revalidateTag(tag, "max");
  return NextResponse.json({ revalidated: [...now, ...soon] });
}

function matches(given: string, expected: string) {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
