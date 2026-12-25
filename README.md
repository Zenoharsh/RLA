This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.

## Instant refresh from WordPress

Pages are cached and refresh on a timer (10 min to 1 h). So edits show up right away, WordPress
calls `POST /api/revalidate` whenever a post, page, media file or category changes:

1. In Vercel, add an environment variable `REVALIDATE_SECRET` with a long random value
   (e.g. `openssl rand -hex 32`), then redeploy.
2. On WordPress, copy `wordpress/rla-revalidate.php` into `wp-content/mu-plugins/`
   (or paste it into the Code Snippets plugin).
3. In `wp-config.php`, add `define( 'RLA_REVALIDATE_SECRET', '<same value>' );`

The edited post or page expires immediately; lists (home, categories) refresh on their next visit.
Without the secret everything still works on the timer.
