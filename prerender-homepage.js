#!/usr/bin/env node
// prerender-homepage.js — Inject crawlable HTML into index.html
// Pre-renders: popular body styles, popular makes, popular make-models, reviews fallback
// Run AFTER generate-vdp.js (needs inventory.json)

const fs = require('fs');
const path = require('path');
const {
  escapeHtml, escapeAttr, titleCase, formatMoney, loadAvailableVehicles,
  buildVDPPath, DOC_FEE, priceWithDocFee, cdnImgAttrs,
} = require('./build-utils');

// ── Helpers ──

function countBy(arr, keyFn) {
  const map = new Map();
  arr.forEach(item => {
    const k = keyFn(item);
    if (!k) return;
    map.set(k, (map.get(k) || 0) + 1);
  });
  return map;
}

function topEntries(map, limit = 10) {
  return Array.from(map.entries())
    .sort((a, b) => (b[1] - a[1]) || String(a[0]).localeCompare(String(b[0])))
    .slice(0, limit);
}

function typeLabel(t) {
  const type = String(t || '').toLowerCase();
  if (type === 'truck' || type.includes('pickup')) return 'Pickup Trucks';
  if (type === 'suv' || type.includes('crossover')) return 'SUVs';
  if (type === 'car' || type.includes('sedan')) return 'Cars';
  if (type === 'diesel') return 'Diesel Vehicles';
  return titleCase(type || 'Other');
}

// SVG icons for body styles (matches client-side getVehicleIconSVG)
function vehicleIconSVG(typeKey, size = 28, color = 'currentColor') {
  const s = Number(size);
  const icons = {
    truck: `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M1 14l1-4h8l2 4"/><path d="M12 14h5l3-3h1a2 2 0 0 1 2 2v3H1v-2"/><circle cx="6" cy="17" r="2"/><circle cx="17" cy="17" r="2"/></svg>`,
    suv: `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3 14l2-6h14l2 6"/><path d="M1 14h22v3H1z"/><circle cx="6" cy="17" r="2"/><circle cx="18" cy="17" r="2"/></svg>`,
    car: `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M5 14l2-5h10l2 5"/><path d="M3 14h18v4H3z"/><circle cx="7" cy="18" r="2"/><circle cx="17" cy="18" r="2"/></svg>`,
    diesel: `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M1 14l1-4h8l2 4"/><path d="M12 14h5l3-3h1a2 2 0 0 1 2 2v3H1v-2"/><circle cx="6" cy="17" r="2"/><circle cx="17" cy="17" r="2"/><path d="M15 7v3" stroke-width="2"/></svg>`,
  };
  return icons[typeKey] || icons.car;
}

// ── Nesting-aware div content replacement ──

function replaceContainerContent(html, elementId, newContent) {
  const openTagRegex = new RegExp(`<div[^>]*id="${elementId}"[^>]*>`);
  const match = openTagRegex.exec(html);
  if (!match) return html;

  const openTag = match[0];
  const contentStart = match.index + openTag.length;

  // Walk forward counting div depth to find the matching </div>
  let depth = 1;
  let i = contentStart;
  while (i < html.length && depth > 0) {
    if (html.startsWith('<div', i)) {
      depth++;
      i = html.indexOf('>', i) + 1;
    } else if (html.startsWith('</div>', i)) {
      depth--;
      if (depth === 0) break;
      i += 6;
    } else {
      i++;
    }
  }

  if (depth !== 0) return html; // malformed, skip
  return html.slice(0, contentStart) + newContent + html.slice(i);
}

// ── Build popular sections HTML ──

// ── Popular Makes / Popular Models: hide links with nothing in stock ──
// index.html keeps every logo and pill (so they come back when stock does); at build time a
// link whose make or landing page has no vehicles gets the `hidden` attribute.

function togglePopularLinks(html, vehicles) {
  const { CATEGORIES, isLive } = require('./generate-category-pages');
  const makeCount = countBy(vehicles, v => String(v.make || '').toLowerCase().trim());
  const live = new Set(CATEGORIES.filter(c => isLive(c, vehicles)).map(c => c.slug));
  const setHidden = (tag, hide) => {
    const clean = tag.replace(/ hidden(?=[\s>])/g, '');
    return hide ? clean.replace(/>$/, ' hidden>') : clean;
  };
  html = html.replace(/<a [^>]*data-makes="([^"]+)"[^>]*>/g, (tag, makes) =>
    setHidden(tag, !makes.split(',').some(m => (makeCount.get(m.trim()) || 0) > 0)));
  html = html.replace(/<a [^>]*data-category="([^"]+)"[^>]*>/g, (tag, slug) =>
    setHidden(tag, !live.has(slug)));
  return html;
}

function buildPopularHTML(vehicles) {
  // Use _inferredType from loadAvailableVehicles
  const typeCounts = countBy(vehicles, v => (v._inferredType || '').toLowerCase().trim() || 'other');
  const makeCounts = countBy(vehicles, v => titleCase(v.make));
  const makeModelCounts = countBy(vehicles, v => {
    const mk = titleCase(v.make);
    const md = titleCase(v.model);
    return (mk && md) ? `${mk}||${md}` : '';
  });

  const topTypes = topEntries(typeCounts, 9).map(([key, count]) => ({
    label: `${typeLabel(key)} (${count})`,
    href: `/inventory?type=${encodeURIComponent(key)}`,
    typeKey: key,
  }));

  const topMakes = topEntries(makeCounts, 12).map(([key, count]) => ({
    label: `${key} (${count})`,
    href: `/inventory?make=${encodeURIComponent(key)}`,
  }));

  const topMakeModels = topEntries(makeModelCounts, 20).map(([key, count]) => {
    const parts = String(key).split('||');
    const mk = parts[0] || '';
    const model = parts[1] || '';
    return {
      label: `${mk} ${model} (${count})`.trim(),
      href: `/inventory?make=${encodeURIComponent(mk)}&model=${encodeURIComponent(model)}`,
    };
  });

  const bodyStylesHTML = topTypes.map(i => {
    const icon = vehicleIconSVG(i.typeKey, 28, 'currentColor');
    return `<a href="${i.href}">${icon} ${escapeHtml(i.label)}</a>`;
  }).join('');

  const makesHTML = topMakes.map(i =>
    `<a href="${i.href}">${escapeHtml(i.label)}</a>`
  ).join('');

  const makeModelsHTML = topMakeModels.map(i =>
    `<a href="${i.href}">${escapeHtml(i.label)}</a>`
  ).join('');

  return { bodyStylesHTML, makesHTML, makeModelsHTML };
}

// ── Build featured vehicle cards HTML ──

function resolveImageUrl(img) {
  if (!img) return '';
  if (img.startsWith('http')) return img;
  if (img.startsWith('blob:')) return 'photos/' + img.slice(5);
  return 'assets/vehicles/' + img;
}

function buildFeaturedHTML(vehicles) {
  // Priority 1: vehicles marked as featured
  let featured = vehicles.filter(v => v.featured === true);

  // Priority 2: fallback to last 5 by dateAdded
  if (featured.length === 0) {
    featured = [...vehicles].sort((a, b) => {
      const dateA = a.dateAdded ? new Date(a.dateAdded) : new Date(0);
      const dateB = b.dateAdded ? new Date(b.dateAdded) : new Date(0);
      return dateB - dateA;
    });
  }

  featured = featured.slice(0, 5);
  if (featured.length === 0) return '';

  const now = Date.now();
  return featured.map(v => {
    const make = titleCase(v.make);
    const model = titleCase(v.model);
    const yearMake = `${v.year || ''} ${make}`.trim();
    const href = buildVDPPath(v);
    const pubImages = v._publicImages || v.images || [];
    const mainImage = pubImages.length > 0 ? pubImages[0] : '';
    const imgSrc = resolveImageUrl(mainImage);

    const daysAgo = v.dateAdded ? Math.floor((now - new Date(v.dateAdded).getTime()) / 86400000) : 999;
    const isNew = daysAgo <= 7;
    const badgeText = isNew ? 'Just Added' : 'Shop Online';
    const badgeStyle = isNew ? ' style="background:#ffc107;color:#111;"' : '';

    const imgHtml = imgSrc
      ? `<img ${cdnImgAttrs(imgSrc, 600)} alt="${escapeAttr(yearMake + ' ' + model)}" width="280" height="180" loading="lazy">`
      : `<div style="width:100%;height:100%;display:flex;align-items:center;justify-content:center;color:#666;background:#e9e9e9;">
           <svg width="60" height="60" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
             <rect x="3" y="7" width="18" height="10" rx="2"></rect>
             <circle cx="7.5" cy="17.5" r="1.3"></circle>
             <circle cx="16.5" cy="17.5" r="1.3"></circle>
           </svg>
         </div>`;

    return `<a class="featured-card" href="${href}">
        <div class="featured-img">
          ${imgHtml}
          <span class="featured-badge"${badgeStyle}>${badgeText}</span>
        </div>
        <div class="featured-body">
          <p class="featured-ymm">${escapeHtml(yearMake)}</p>
          <p class="featured-model">${escapeHtml(model)}</p>
          ${v.price ? `<p class="featured-price">${formatMoney(v.price)}</p>` : ''}
          ${priceWithDocFee(v.price) ? `<p class="featured-fees">Doc Fees ${formatMoney(DOC_FEE)}<strong>Total ${formatMoney(priceWithDocFee(v.price))}</strong></p>` : ''}
        </div>
      </a>`;
  }).join('\n');
}

// ── Build reviews fallback HTML ──
// No placeholder reviews — show a loading spinner that JS will replace with real Google reviews

function buildReviewsHTML() {
  return '<div class="col-12 text-center py-4"><div class="spinner-border text-muted" role="status"><span class="visually-hidden">Loading reviews...</span></div></div>';
}

// ── Main ──

function main() {
  const indexPath = path.join(__dirname, 'index.html');
  if (!fs.existsSync(indexPath)) {
    console.error('Error: index.html not found');
    process.exit(1);
  }

  const vehicles = loadAvailableVehicles();
  console.log(`Pre-rendering homepage with ${vehicles.length} vehicles...`);

  let html = fs.readFileSync(indexPath, 'utf-8');

  // Inject popular sections
  const { bodyStylesHTML, makesHTML, makeModelsHTML } = buildPopularHTML(vehicles);

  // Use function replacements to avoid $ in content being interpreted as back-refs
  html = html.replace(
    /(<div[^>]*id="popularBodyStyles"[^>]*>)([\s\S]*?)(<\/div>)/,
    (_m, open, _c, close) => `${open}${bodyStylesHTML}${close}`
  );
  html = html.replace(
    /(<div[^>]*id="popularMakes"[^>]*>)([\s\S]*?)(<\/div>)/,
    (_m, open, _c, close) => `${open}${makesHTML}${close}`
  );
  html = html.replace(
    /(<div[^>]*id="popularMakeModels"[^>]*>)([\s\S]*?)(<\/div>)/,
    (_m, open, _c, close) => `${open}${makeModelsHTML}${close}`
  );

  // Inject featured vehicle cards (client-side JS will overwrite for freshness)
  const featuredHTML = buildFeaturedHTML(vehicles);
  if (featuredHTML) {
    html = replaceContainerContent(html, 'featuredGrid', featuredHTML);
  }

  // Inject hero vehicle count
  html = html.replace(
    /(<strong\s+id="heroCount">)\d+(<\/strong>)/,
    `$1${vehicles.length}$2`
  );

  // Inject reviews fallback HTML (client-side JS will overwrite with live data)
  const reviewsHTML = buildReviewsHTML();
  html = replaceContainerContent(html, 'homeReviews', reviewsHTML);

  // Hide Popular Makes / Models links that would lead to nothing in stock
  html = togglePopularLinks(html, vehicles);

  fs.writeFileSync(indexPath, html, 'utf-8');
  console.log('Homepage pre-rendered:');
  console.log(`  - Popular Body Styles: ${bodyStylesHTML ? 'injected' : 'empty'}`);
  console.log(`  - Popular Makes: ${makesHTML ? 'injected' : 'empty'}`);
  console.log(`  - Popular Make Models: ${makeModelsHTML ? 'injected' : 'empty'}`);
  console.log(`  - Featured Vehicles: ${featuredHTML ? 'injected' : 'empty'}`);
  console.log(`  - Hero Count: ${vehicles.length}`);
  console.log(`  - Reviews fallback: injected`);
}

main();
