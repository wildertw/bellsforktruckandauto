import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const require = createRequire(import.meta.url);
const {
  renderPostPage,
  postMeta,
  displayDate,
  isoDate,
  BLOG_ORIGIN,
  GENERATED_MARKER,
} = require('../prerender-blog');
const { selectPublished } = require('../blog-source');

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const template = fs.readFileSync(path.join(root, 'blog-post.html'), 'utf8');
const fixture = JSON.parse(
  fs.readFileSync(path.join(root, 'tests/fixtures/blog-posts.json'), 'utf8')
);
const quietLog = { warn: () => {} };
const published = selectPublished(fixture, quietLog);
const towing = published.find((p) => p.slug.startsWith('towing-capacity'));
const diesel = published.find((p) => p.slug === 'diesel-vs-gas-trucks');

describe('selectPublished', () => {
  it('keeps only published posts (missing status counts as draft)', () => {
    expect(published.map((p) => p.slug).sort()).toEqual([diesel.slug, towing.slug].sort());
  });

  it('sorts newest first', () => {
    expect(published[0].slug).toBe(towing.slug);
  });

  it('skips unsafe slugs', () => {
    const out = selectPublished(
      [{ slug: '../etc/passwd', title: 't', content: 'c', status: 'published' }],
      quietLog
    );
    expect(out).toEqual([]);
  });
});

describe('renderPostPage', () => {
  const html = renderPostPage(template, towing);

  it('contains the full article body without JS', () => {
    expect(html).toContain('Nested div content survives.');
    expect(html).toContain('<h1 id="postTitle" class="fw-bold mb-2">Towing Capacity Explained');
    expect(html).not.toContain('Loading article...');
    expect(html).not.toContain('Post not found');
    expect(html).not.toMatch(/<article id="article"[^>]*display:none/);
  });

  it('self-canonicalizes to its own www URL', () => {
    const url = `${BLOG_ORIGIN}/blog/${towing.slug}`;
    expect(html).toContain(`<link rel="canonical" id="canonicalLink" href="${url}" />`);
    expect(html).toContain(`<meta property="og:url" id="ogUrl" content="${url}" />`);
    expect(html.match(/rel="canonical"/g)).toHaveLength(1);
  });

  it('marks the page as prerendered for blog-post.js', () => {
    expect(html).toContain(`data-prerendered="true" data-slug="${towing.slug}"`);
    expect(html).toContain(GENERATED_MARKER);
  });

  it('escapes post fields in markup', () => {
    const out = renderPostPage(template, diesel);
    expect(out).toContain('Diesel vs. Gas Trucks: &quot;Which&quot; Is Right for &lt;You&gt;?');
    expect(out).not.toContain('<You>');
    expect(out).not.toContain('id="postHero"'); // no featured image -> no empty hero
  });
});

describe('per-post <head> metadata', () => {
  const html = renderPostPage(template, towing);
  const head = html.slice(0, html.indexOf('</head>'));

  it('uses the post title and CMS meta description', () => {
    expect(head).toContain(
      '<title id="pageTitle">Towing Capacity Explained: How to Choose a Used Truck That Can Handle Your Load in Eastern NC | Bells Fork Truck &amp; Auto</title>'
    );
    expect(head).toContain(
      'name="description" id="metaDescription" content="Learn how GVWR, GCWR &amp; payload work'
    );
    expect(head).not.toContain('Blog Post | Bells Fork');
    expect(head).not.toContain('Read the latest Bells Fork Truck &amp; Auto article.');
  });

  it('emits Open Graph, article:* and Twitter tags', () => {
    expect(head).toContain('<meta property="og:type" content="article" />');
    expect(head).toContain(
      '<meta property="og:image" id="ogImage" content="https://www.bellsforktruckandauto.com/.netlify/functions/blog?action=image&amp;id=1750000000000-towing.jpg" />'
    );
    expect(head).toContain(
      '<meta property="article:published_time" content="2026-05-12T14:30:00.000Z" />'
    );
    expect(head).toContain(
      '<meta property="article:modified_time" content="2026-06-02T09:15:00.000Z" />'
    );
    expect(head).toContain('<meta property="article:tag" content="Greenville NC" />');
    expect(head).toContain('<meta name="twitter:card" content="summary_large_image" />');
    expect(head).toContain('name="twitter:title" id="twTitle" content="Towing Capacity Explained');
  });

  it('falls back to excerpt and the shop-front image', () => {
    const m = postMeta(diesel);
    expect(m.description).toBe(
      'Diesel or gas? We break down fuel costs, maintenance & resale value for Eastern NC drivers...'
    );
    expect(m.image).toBe(`${BLOG_ORIGIN}/assets/hero/shop-front-og.jpg`);
    expect(m.title).toBe(
      'Diesel vs. Gas Trucks: "Which" Is Right for <You>? | Bells Fork Truck & Auto'
    );
  });

  it('escapes values inside attributes', () => {
    const out = renderPostPage(template, diesel);
    expect(out).toContain(
      'property="og:title" id="ogTitle" content="Diesel vs. Gas Trucks: &quot;Which&quot; Is Right for &lt;You&gt;? | Bells Fork Truck &amp; Auto"'
    );
  });
});

describe('BlogPosting JSON-LD', () => {
  function extractSchema(html) {
    const blocks = [
      ...html.matchAll(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g),
    ];
    expect(blocks).toHaveLength(1);
    return JSON.parse(blocks[0][1]);
  }

  it('describes this post with Google Article properties', () => {
    const s = extractSchema(renderPostPage(template, towing));
    const url = `${BLOG_ORIGIN}/blog/${towing.slug}`;
    expect(s['@context']).toBe('https://schema.org');
    expect(s['@type']).toBe('BlogPosting');
    expect(s.headline).toBe(towing.title);
    expect(s.description).toBe(towing.metaDescription);
    expect(s.image).toEqual([
      `${BLOG_ORIGIN}/.netlify/functions/blog?action=image&id=1750000000000-towing.jpg`,
    ]);
    expect(s.datePublished).toBe('2026-05-12T14:30:00.000Z');
    expect(s.dateModified).toBe('2026-06-02T09:15:00.000Z');
    expect(s.author).toEqual({
      '@type': 'Organization',
      name: 'Bells Fork Truck & Auto',
      url: `${BLOG_ORIGIN}/`,
    });
    expect(s.publisher['@type']).toBe('Organization');
    expect(s.publisher.logo).toEqual({
      '@type': 'ImageObject',
      url: `${BLOG_ORIGIN}/assets/logo.png`,
    });
    expect(s.mainEntityOfPage).toEqual({ '@type': 'WebPage', '@id': url });
    expect(s.url).toBe(url);
  });

  it('cannot be broken out of by post content', () => {
    const evil = { ...diesel, metaDescription: 'x</script><script>alert(1)</script>' };
    const html = renderPostPage(template, evil);
    expect(html).not.toContain('</script><script>alert(1)');
    expect(extractSchema(html).description).toBe('x</script><script>alert(1)</script>');
  });
});

describe('post dates', () => {
  // The admin date picker saves publishedAt as "YYYY-MM-DD". Parsed as UTC midnight and shown
  // in Eastern time, that used to print the day before (Dec 17 post bylined Dec 16).
  it('shows a bare calendar day as that day', () => {
    expect(displayDate('2026-12-17')).toBe('December 17, 2026');
    expect(displayDate('2026-04-28')).toBe('April 28, 2026');
    expect(isoDate('2026-12-17')).toBe('2026-12-17');
  });

  it('shows full timestamps in Eastern time', () => {
    expect(displayDate('2026-03-05T03:30:00.000Z')).toBe('March 4, 2026');
    expect(isoDate('2026-03-05T03:30:00.000Z')).toBe('2026-03-05T03:30:00.000Z');
  });

  it('puts the right day in the prerendered byline', () => {
    const html = renderPostPage(template, { ...towing, publishedAt: '2026-12-17' });
    expect(html).toContain('<time datetime="2026-12-17">December 17, 2026</time>');
  });

  it('returns empty strings for missing or bad dates', () => {
    expect(displayDate('')).toBe('');
    expect(displayDate('not a date')).toBe('');
    expect(isoDate(null)).toBe('');
  });
});
