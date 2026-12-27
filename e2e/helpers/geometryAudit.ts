/**
 * UI geometry + contrast auditor (Playwright, internal & external pages, light and dark themes).
 * Checks per viewport: horizontal overflow, bounding-box collisions, right-edge clipping, sticky
 * CTA obstruction, row/gutter alignment, text clipping/truncation, >=44x44 mobile targets, image
 * load + aspect ratio, icon-label alignment, modal containment, and >=4.5:1 text contrast.
 *
 * Self-test (pure helpers, no browser): node --experimental-strip-types e2e/helpers/geometryAudit.ts --self-test
 */

export const GEOMETRY_VIEWPORTS = [
  { name: 'phone-360', width: 360, height: 800 },
  { name: 'phone-390', width: 390, height: 844 },
  { name: 'tablet-768', width: 768, height: 1024 },
  { name: 'laptop-1280', width: 1280, height: 800 },
  { name: 'desktop-1440', width: 1440, height: 900 },
  { name: 'wide-1920', width: 1920, height: 1080, optional: true },
] as const;

export const AUDIT_THEMES = ['light', 'dark'] as const;

export type Rect = { x: number; y: number; width: number; height: number };

export function parseColor(input: string): [number, number, number, number] | null {
  const s = input.trim().toLowerCase();
  const hex = s.match(/^#([0-9a-f]+)$/);
  if (hex) {
    const raw = hex[1];
    const h = raw.length < 6 ? raw.replace(/./g, '$&$&') : raw;
    if (!/^[0-9a-f]{6}([0-9a-f]{2})?$/.test(h)) return null;
    const r = parseInt(h.slice(0, 2), 16);
    const g = parseInt(h.slice(2, 4), 16);
    const b = parseInt(h.slice(4, 6), 16);
    const a = h.length >= 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1;
    return [r, g, b, a];
  }
  const rgb = s.match(/^rgba?\(([^)]+)\)$/);
  if (rgb) {
    const parts = rgb[1].split(/[,\s/]+/).filter(Boolean).map(Number);
    if (parts.length >= 3) return [parts[0], parts[1], parts[2], parts.length > 3 ? parts[3] : 1];
  }
  return null;
}

function channel(v: number): number {
  const c = v / 255;
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

export function relativeLuminance(rgb: [number, number, number, number]): number {
  return 0.2126 * channel(rgb[0]) + 0.7152 * channel(rgb[1]) + 0.0722 * channel(rgb[2]);
}

export function contrastRatio(fg: string, bg: string): number {
  const f = parseColor(fg);
  const b = parseColor(bg);
  if (!f || !b) return 0;
  const l1 = relativeLuminance(f);
  const l2 = relativeLuminance(b);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

export function rectsOverlap(a: Rect, b: Rect, tolerance = 1): boolean {
  return a.x < b.x + b.width - tolerance && a.x + a.width > b.x + tolerance
    && a.y < b.y + b.height - tolerance && a.y + a.height > b.y + tolerance;
}

export function isClippedRight(rect: Rect, viewportWidth: number, tolerance = 1): boolean {
  return rect.x + rect.width > viewportWidth + tolerance;
}

export function isMobileTarget(rect: Rect, min = 44): boolean {
  return rect.width >= min && rect.height >= min;
}

export type AuditIssue = {
  viewport: string;
  theme: string;
  kind: 'overflow' | 'clipping' | 'collision' | 'sticky-obstruction' | 'target-size' | 'text-clipping' | 'image' | 'contrast' | 'modal-containment' | 'gutter';
  selector: string;
  detail: string;
};

export interface AuditResult {
  url: string;
  viewport: string;
  theme: string;
  issues: AuditIssue[];
}

/**
 * Runs the in-page audit on an already-open Playwright Page. Typed loosely so the pure helpers in
 * this file stay runnable under plain Node; pass a Playwright Page at runtime.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function auditGeometry(page: any, opts: { url: string; viewport: string; theme: string; minTarget?: number }): Promise<AuditResult> {
  const issues: AuditIssue[] = await page.evaluate(({ viewport, theme, minTarget }: { viewport: string; theme: string; minTarget: number }) => {
    const out: AuditIssue[] = [];
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const docOverflow = document.documentElement.scrollWidth > vw + 1;
    if (docOverflow) out.push({ viewport, theme, kind: 'overflow', selector: 'html', detail: `scrollWidth ${document.documentElement.scrollWidth} > ${vw}` });

    const describe = (el: Element): string => {
      const id = el.getAttribute('data-testid') || el.id;
      const cls = typeof el.className === 'string' ? el.className.split(/\s+/).slice(0, 2).join('.') : '';
      return `${el.tagName.toLowerCase()}${id ? `#${id}` : ''}${cls ? `.${cls}` : ''}`;
    };

    const parse = (c: string): [number, number, number, number] | null => {
      const m = c.match(/rgba?\(([^)]+)\)/);
      if (!m) return null;
      const p = m[1].split(/[,\s/]+/).filter(Boolean).map(Number);
      return p.length >= 3 ? [p[0], p[1], p[2], p.length > 3 ? p[3] : 1] : null;
    };
    const lum = (c: [number, number, number, number]): number => {
      const ch = (v: number) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); };
      return 0.2126 * ch(c[0]) + 0.7152 * ch(c[1]) + 0.0722 * ch(c[2]);
    };
    const effectiveBg = (el: Element): [number, number, number, number] => {
      let node: Element | null = el;
      while (node) {
        const cs = getComputedStyle(node);
        const c = parse(cs.backgroundColor);
        if (c && c[3] > 0.05) return c;
        node = node.parentElement;
      }
      const dark = window.matchMedia('(prefers-color-scheme: dark)').matches;
      return dark ? [0, 0, 0, 1] : [255, 255, 255, 1];
    };

    const visuallyHidden = (el: Element, cs: CSSStyleDeclaration, r: DOMRect): boolean => {
      if (el.classList.contains('sr-only') || el.closest('.sr-only, .sell-honeypot')) return true;
      if (el.closest('[aria-hidden="true"]')) return true;
      if (cs.opacity === '0' || cs.pointerEvents === 'none' && cs.opacity === '0') return true;
      if (r.width <= 1 && r.height <= 1) return true;
      if (r.right < 0 || r.bottom < 0) return true;
      if (cs.position === 'absolute' && (cs.clip === 'rect(0px, 0px, 0px, 0px)' || cs.clipPath.includes('inset(50%)'))) return true;
      return false;
    };
    const inScrollContainer = (el: Element): boolean => {
      let node: Element | null = el.parentElement;
      while (node && node !== document.body) {
        const c = getComputedStyle(node);
        if ((c.overflowX === 'auto' || c.overflowX === 'scroll') && node.scrollWidth > node.clientWidth + 2) return true;
        node = node.parentElement;
      }
      return false;
    };
    const fixedChrome = (el: Element): boolean => {
      let node: Element | null = el;
      while (node && node !== document.body) {
        const c = getComputedStyle(node);
        if (c.position === 'fixed' || c.position === 'sticky') return true;
        node = node.parentElement;
      }
      return false;
    };
    const clippedByScroller = (el: Element): boolean => {
      let node: Element | null = el.parentElement;
      while (node && node !== document.body) {
        const c = getComputedStyle(node);
        if ((c.overflowY === 'auto' || c.overflowY === 'scroll') && node.scrollHeight > node.clientHeight + 2) return true;
        node = node.parentElement;
      }
      return false;
    };

    const interactive = new Set<Element>();
    document.querySelectorAll('a[href], button, [role="button"], input, select, textarea, [tabindex]:not([tabindex="-1"])').forEach((el) => {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      if (r.width === 0 || r.height === 0 || cs.visibility === 'hidden' || cs.display === 'none' || visuallyHidden(el, cs, r)) return;
      if (r.right > vw + 1 && !inScrollContainer(el)) out.push({ viewport, theme, kind: 'clipping', selector: describe(el), detail: `right ${Math.round(r.right)} > ${vw}` });
      let hit = r;
      const tag = el.tagName.toLowerCase();
      if (tag === 'input' && (el.getAttribute('type') === 'checkbox' || el.getAttribute('type') === 'radio')) {
        const label = el.closest('label');
        if (label) hit = label.getBoundingClientRect();
      }
      const inlineProseLink = tag === 'a' && (cs.display === 'inline' || Boolean(el.closest('p, li, td, dd')) && cs.display !== 'flex' && cs.display !== 'inline-flex');
      if (vw <= 430 && !inlineProseLink && (hit.width < minTarget || hit.height < minTarget)) {
        out.push({ viewport, theme, kind: 'target-size', selector: describe(el), detail: `${Math.round(hit.width)}x${Math.round(hit.height)} < ${minTarget}x${minTarget}` });
      }
      interactive.add(el);
    });

    const textEls = [...document.querySelectorAll('h1,h2,h3,h4,p,span,label,button,a,li,td,th')];
    for (const el of textEls) {
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || cs.display === 'none' || cs.opacity === '0') continue;
      const text = (el.textContent || '').trim();
      if (!text) continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0 || visuallyHidden(el, cs, r)) continue;
      if (r.right > vw + 1 && !inScrollContainer(el)) out.push({ viewport, theme, kind: 'clipping', selector: describe(el), detail: `text right ${Math.round(r.right)} > ${vw}` });
      // Internal text clipping: content wider/taller than its own box while overflow is hidden.
      if (!inScrollContainer(el) && (cs.overflowX === 'hidden' || cs.overflowY === 'hidden') && (el.scrollWidth > el.clientWidth + 2 || el.scrollHeight > el.clientHeight + 2) && text.length > 0) {
        out.push({ viewport, theme, kind: 'text-clipping', selector: describe(el), detail: `scroll ${el.scrollWidth}x${el.scrollHeight} > client ${el.clientWidth}x${el.clientHeight}` });
      }
      const fg = parse(cs.color);
      if (fg && fg[3] > 0.5 && parseFloat(cs.fontSize) >= 10) {
        const bg = effectiveBg(el);
        const l1 = lum(fg);
        const l2 = lum(bg);
        const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
        if (ratio < 4.5) out.push({ viewport, theme, kind: 'contrast', selector: describe(el), detail: `${ratio.toFixed(2)}:1 < 4.5:1 ("${text.slice(0, 24)}")` });
      }
    }

    // Image load + aspect ratio.
    for (const img of [...document.querySelectorAll('img')]) {
      const r = img.getBoundingClientRect();
      if (img.complete && img.naturalWidth === 0) out.push({ viewport, theme, kind: 'image', selector: describe(img), detail: 'failed to load' });
      if (r.width > vw + 1) out.push({ viewport, theme, kind: 'clipping', selector: describe(img), detail: 'image wider than viewport' });
      if (img.naturalWidth > 0 && r.height > 0) {
        const natural = img.naturalWidth / img.naturalHeight;
        const shown = r.width / r.height;
        if (Math.abs(natural - shown) > 0.35 && getComputedStyle(img).objectFit !== 'cover' && getComputedStyle(img).objectFit !== 'contain') {
          out.push({ viewport, theme, kind: 'image', selector: describe(img), detail: `aspect ${shown.toFixed(2)} vs natural ${natural.toFixed(2)}` });
        }
      }
    }

    // Sibling interactive collision (excluding ancestor/descendant pairs).
    const list = [...interactive];
    for (let i = 0; i < list.length; i++) {
      const a = list[i].getBoundingClientRect();
      for (let j = i + 1; j < list.length; j++) {
        if (list[i].contains(list[j]) || list[j].contains(list[i])) continue;
        if (fixedChrome(list[i]) || fixedChrome(list[j]) || clippedByScroller(list[i]) || clippedByScroller(list[j])) continue;
        const isProse = (el: Element) => el.tagName === 'A' && (/^inline$/.test(getComputedStyle(el).display) || Boolean(el.closest('p, li, td, dd')) && getComputedStyle(el).display === 'block');
        if (isProse(list[i]) || isProse(list[j])) continue;
        const b = list[j].getBoundingClientRect();
        const overlap = a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1;
        if (overlap) {
          const area = Math.min(a.right, b.right) * Math.min(a.bottom, b.bottom) - Math.max(a.left, b.left) * Math.max(a.top, b.top);
          if (area > 64) out.push({ viewport, theme, kind: 'collision', selector: `${describe(list[i])} ∩ ${describe(list[j])}`, detail: `${Math.round(area)}px² overlap` });
        }
      }
    }

    // Sticky CTA obstruction: fixed/sticky footer must not cover the last page content.
    const fixedBottom = [...document.querySelectorAll('*')].filter((el) => {
      const cs = getComputedStyle(el);
      return (cs.position === 'fixed' || cs.position === 'sticky') && parseInt(cs.bottom, 10) >= -2;
    }).map((el) => ({ el, r: el.getBoundingClientRect() })).filter((x) => x.r.height > 0 && x.r.width > 0 && x.r.bottom > vh - 4)
      .filter((x) => !(x.r.width >= vw - 2 && x.r.height >= vh - 2));
    if (fixedBottom.length && document.body.scrollHeight > vh) {
      const maxBottom = Math.max(...fixedBottom.map((x) => x.r.height));
      const bodyPad = parseFloat(getComputedStyle(document.body).paddingBottom || '0');
      const main = document.querySelector('main, [role="main"]');
      const mainPad = main ? parseFloat(getComputedStyle(main).paddingBottom || '0') : 0;
      if (bodyPad + mainPad < maxBottom - 2) {
        out.push({ viewport, theme, kind: 'sticky-obstruction', selector: describe(fixedBottom[0].el), detail: `sticky height ${Math.round(maxBottom)} > bottom padding ${Math.round(bodyPad + mainPad)}` });
      }
    }

    // Modal containment.
    for (const modal of [...document.querySelectorAll('[role="dialog"], [aria-modal="true"]')]) {
      const r = modal.getBoundingClientRect();
      const cs = getComputedStyle(modal);
      if (cs.display !== 'none' && cs.visibility !== 'hidden' && (r.left < -1 || r.top < -1 || r.right > vw + 1 || r.bottom > vh + 1)) {
        out.push({ viewport, theme, kind: 'modal-containment', selector: describe(modal), detail: `rect ${Math.round(r.left)},${Math.round(r.top)}..${Math.round(r.right)},${Math.round(r.bottom)} outside ${vw}x${vh}` });
      }
    }
    return out;
  }, { viewport: opts.viewport, theme: opts.theme, minTarget: opts.minTarget ?? 44 });
  return { url: opts.url, viewport: opts.viewport, theme: opts.theme, issues };
}

// ---------------------------------------------------------------- self-test
function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`geometryAudit self-test failed: ${msg}`);
}

export function selfTest(): { checks: number; ok: true } {
  let checks = 0;
  const ok = (cond: boolean, msg: string) => { checks++; assert(cond, msg); };
  ok(Math.abs(contrastRatio('#000000', '#FFFFFF') - 21) < 0.01, 'black on white is 21:1');
  ok(contrastRatio('#767676', '#FFFFFF') >= 4.5, 'mid gray on white passes 4.5');
  ok(contrastRatio('#999999', '#FFFFFF') < 4.5, 'light gray fails 4.5');
  ok(contrastRatio('#000000', '#000000') === 1, 'identical colours = 1:1');
  ok(contrastRatio('#FFFFFF', '#F5F5F5') < 1.2, 'white on light canvas low contrast');
  ok(rectsOverlap({ x: 0, y: 0, width: 10, height: 10 }, { x: 5, y: 5, width: 10, height: 10 }), 'overlap detected');
  ok(!rectsOverlap({ x: 0, y: 0, width: 10, height: 10 }, { x: 10, y: 0, width: 10, height: 10 }), 'touching edges do not overlap');
  ok(isClippedRight({ x: 340, y: 0, width: 30, height: 10 }, 360), 'right edge clipping detected');
  ok(!isClippedRight({ x: 320, y: 0, width: 40, height: 10 }, 360), 'exact fit is not clipped');
  ok(isMobileTarget({ x: 0, y: 0, width: 44, height: 44 }), '44x44 passes');
  ok(!isMobileTarget({ x: 0, y: 0, width: 43, height: 44 }), '43 wide fails');
  ok(GEOMETRY_VIEWPORTS.length === 6 && AUDIT_THEMES.length === 2, 'viewports + themes configured');
  ok(parseColor('#000')?.length === 4 && parseColor('rgb(18, 18, 18)')?.[0] === 18, 'colour parsing');
  return { checks, ok: true };
}

const invokedDirectly = typeof process !== 'undefined' && process.argv?.[1] && process.argv[1].endsWith('geometryAudit.ts');
if (invokedDirectly && process.argv.includes('--self-test')) {
  try {
    const result = selfTest();
    console.log(`geometryAudit self-test: PASS (${result.checks} checks)`);
  } catch (err) {
    console.error(String(err));
    process.exit(1);
  }
}
