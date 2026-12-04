import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';

// Responsive audit helpers (used by e2e/responsive.spec.ts). Every check runs inside the page and returns plain data,
// so the spec can both assert (hard rules) and record (report-only rules) the same measurements.

export interface Viewport {
  name: string;
  width: number;
  height: number;
}

export const VIEWPORTS: Viewport[] = [
  { name: '320x568', width: 320, height: 568 },
  { name: '360x740', width: 360, height: 740 },
  { name: '390x844', width: 390, height: 844 },
  { name: '412x915', width: 412, height: 915 },
  { name: '768x1024', width: 768, height: 1024 },
  { name: '1024x768', width: 1024, height: 768 },
  { name: '820x1180', width: 820, height: 1180 },
  { name: '1280x800', width: 1280, height: 800 },
  { name: '1440x900', width: 1440, height: 900 },
  { name: '1920x1080', width: 1920, height: 1080 },
  // Extra: phone in landscape (short viewport: sticky header + bottom tab bar eat most of the height).
  { name: '844x390', width: 844, height: 390 },
];

/** Optional filter for quick re-runs: RESPONSIVE_VIEWPORTS=320x568,768x1024 */
export function selectedViewports(): Viewport[] {
  const only = process.env.RESPONSIVE_VIEWPORTS?.split(',').map((s) => s.trim()).filter(Boolean);
  return only?.length ? VIEWPORTS.filter((v) => only.includes(v.name)) : VIEWPORTS;
}

// Results and screenshots go under test-results/ (uploaded by CI); override with RESPONSIVE_OUT.
export const OUT_DIR = process.env.RESPONSIVE_OUT ?? 'test-results/responsive';
export const SHOTS_DIR = path.join(OUT_DIR, 'responsive-shots');
export const RESULTS_DIR = path.join(OUT_DIR, 'responsive-results');

export interface Offender {
  selector: string;
  text: string;
  left: number;
  right: number;
  width: number;
}

export interface Audit {
  /** documentElement.scrollWidth - innerWidth (> 0 = sideways page scroll). */
  overflowPx: number;
  overflowOffenders: Offender[];
  /** Interactive elements < 44x44 (only measured at widths <= 820). */
  smallTargets: { selector: string; text: string; w: number; h: number; inlineLink: boolean }[];
  clippedText: { selector: string; text: string; scrollWidth: number; clientWidth: number }[];
  dialog: null | {
    selector: string;
    rect: { top: number; bottom: number; left: number; right: number };
    fitsViewport: boolean;
    unreachableButtons: string[];
  };
  /** Content covered by a fixed bottom nav / fixed top bar. */
  covered: { bar: string; content: string; overlapPx: number }[];
  /** Pairs of fixed elements that overlap each other. */
  fixedOverlaps: { a: string; b: string; area: number }[];
  /** Horizontally scrolling tab strips with tabs fully out of view (needs a visible scroll affordance). */
  hiddenTabs: { selector: string; hidden: string[] }[];
}

/** Runs every measurement in the page. Pure DOM: no app internals. */
export async function auditPage(page: Page, opts: { measureTargets: boolean }): Promise<Audit> {
  return page.evaluate(({ measureTargets }) => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const doc = document.documentElement;

    const sel = (el: Element): string => {
      const parts: string[] = [];
      let node: Element | null = el;
      for (let depth = 0; node && depth < 4 && node !== document.body; depth++) {
        let part = node.tagName.toLowerCase();
        if (node.id) part += `#${node.id}`;
        const role = node.getAttribute('role');
        if (role) part += `[role=${role}]`;
        const aria = node.getAttribute('aria-label');
        if (aria) part += `[aria-label="${aria.slice(0, 40)}"]`;
        const cls = (node.getAttribute('class') ?? '').split(/\s+/).filter(Boolean).slice(0, 4).join('.');
        if (cls && !node.id) part += `.${cls}`;
        parts.unshift(part);
        if (node.id) break;
        node = node.parentElement;
      }
      return parts.join(' > ');
    };
    const text = (el: Element) => ((el as HTMLElement).innerText ?? el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);
    const visible = (el: Element) => {
      const s = getComputedStyle(el);
      if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) === 0) return false;
      const r = el.getBoundingClientRect();
      return r.width > 1 && r.height > 1;
    };
    const clipsX = (el: Element) => {
      const s = getComputedStyle(el);
      return ['hidden', 'auto', 'scroll', 'clip'].includes(s.overflowX);
    };

    // (1) Horizontal page overflow and the elements that cause it.
    const overflowPx = Math.max(doc.scrollWidth, document.body.scrollWidth) - vw;
    const overflowOffenders: Offender[] = [];
    if (overflowPx > 0) {
      const all = Array.from(document.body.querySelectorAll('*'));
      for (const el of all) {
        if (!visible(el)) continue;
        const r = el.getBoundingClientRect();
        const right = r.right + window.scrollX;
        if (right <= vw + 1 && r.left + window.scrollX >= -1) continue;
        // Inside a clipping ancestor (table scroller, carousel): does not move the page.
        let clipped = false;
        let parentOffends = false;
        for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
          if (clipsX(p)) {
            const pr = p.getBoundingClientRect();
            if (pr.right + window.scrollX <= vw + 1) { clipped = true; break; }
          }
          if (p === el.parentElement) {
            const pr = p.getBoundingClientRect();
            if (pr.right + window.scrollX > vw + 1 || pr.left + window.scrollX < -1) parentOffends = true;
          }
        }
        if (clipped) continue;
        if (getComputedStyle(el).position === 'fixed' && r.right <= vw + 1) continue;
        // Report the outermost culprit (its parent fits) — that is where the fix goes.
        if (parentOffends) continue;
        overflowOffenders.push({ selector: sel(el), text: text(el), left: Math.round(r.left), right: Math.round(right), width: Math.round(r.width) });
        if (overflowOffenders.length >= 8) break;
      }
    }

    // (2) Small touch targets.
    const smallTargets: Audit['smallTargets'] = [];
    if (measureTargets) {
      const interactive = document.querySelectorAll(
        'a[href], button, input:not([type=hidden]), select, textarea, summary, [role=button], [role=tab], [role=link], [role=checkbox], [role=radio], [role=switch], [role=menuitem], [role=option]',
      );
      const seen = new Set<string>();
      for (const el of Array.from(interactive)) {
        if (!visible(el)) continue;
        if (el.closest('[aria-hidden=true], .sr-only')) continue;
        let r = el.getBoundingClientRect();
        if (el instanceof HTMLInputElement && ['checkbox', 'radio'].includes(el.type)) {
          const label = el.closest('label') ?? (el.id ? document.querySelector(`label[for="${el.id}"]`) : null);
          if (label) r = label.getBoundingClientRect();
        }
        if (r.width >= 44 && r.height >= 44) continue;
        // A ::before/::after hit-area extender (e.g. toast close: 20px icon, 44px pseudo) counts as the target size.
        const pseudoOk = ['::before', '::after'].some((pseudo) => {
          const ps = getComputedStyle(el, pseudo);
          if (ps.content === 'none' || ps.content === 'normal') return false;
          const absolute = ps.position === 'absolute';
          // `inset: -12px` style extenders: the used size is the box minus both (negative) insets.
          const w = absolute && ps.left.endsWith('px') && ps.right.endsWith('px') ? r.width - parseFloat(ps.left) - parseFloat(ps.right) : parseFloat(ps.width);
          const h = absolute && ps.top.endsWith('px') && ps.bottom.endsWith('px') ? r.height - parseFloat(ps.top) - parseFloat(ps.bottom) : parseFloat(ps.height);
          return w >= 44 && h >= 44;
        });
        if (pseudoOk) continue;
        // Inputs/selects/textareas: height is what matters; their width is the field width.
        if (['INPUT', 'SELECT', 'TEXTAREA'].includes(el.tagName) && r.height >= 44) continue;
        const display = getComputedStyle(el).display;
        const inlineLink = el.tagName === 'A' && display === 'inline' && !!el.parentElement && /^(P|LI|SPAN|TD|DD|SMALL|LABEL)$/.test(el.parentElement.tagName);
        const s = sel(el);
        const key = `${s}|${Math.round(r.width)}x${Math.round(r.height)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        smallTargets.push({ selector: s, text: text(el) || el.getAttribute('aria-label') || '', w: Math.round(r.width), h: Math.round(r.height), inlineLink });
      }
    }

    // (3) Clipped text: content wider than an overflow:hidden box with no ellipsis/line-clamp intent.
    const clippedText: Audit['clippedText'] = [];
    for (const el of Array.from(document.body.querySelectorAll('*'))) {
      if (clippedText.length >= 15) break;
      const s = getComputedStyle(el);
      if (!['hidden', 'clip'].includes(s.overflowX)) continue;
      if (s.textOverflow === 'ellipsis' || s.webkitLineClamp !== 'none' && s.webkitLineClamp !== '') continue;
      if (!visible(el)) continue;
      const he = el as HTMLElement;
      if (he.clientWidth <= 2 || he.scrollWidth <= he.clientWidth + 1) continue;
      if (el.classList.contains('sr-only') || s.position === 'absolute' && he.clientWidth <= 1) continue;
      // Only text-bearing boxes (direct text node), not layout containers whose children scroll.
      const ownText = Array.from(el.childNodes).some((n) => n.nodeType === Node.TEXT_NODE && (n.textContent ?? '').trim().length > 0);
      if (!ownText) continue;
      clippedText.push({ selector: sel(el), text: text(el), scrollWidth: he.scrollWidth, clientWidth: he.clientWidth });
    }

    // (4) Dialogs fit and their buttons are reachable without page scroll.
    let dialog: Audit['dialog'] = null;
    const dialogs = Array.from(document.querySelectorAll('[role=dialog], [role=alertdialog]')).filter(visible);
    const dlg = dialogs.at(-1);
    if (dlg) {
      const r = dlg.getBoundingClientRect();
      const fitsViewport = r.top >= -1 && r.left >= -1 && r.bottom <= vh + 1 && r.right <= vw + 1;
      const unreachableButtons: string[] = [];
      for (const b of Array.from(dlg.querySelectorAll('button, a[href], input[type=submit]'))) {
        if (!visible(b)) continue;
        const br = b.getBoundingClientRect();
        if (br.top >= -1 && br.bottom <= vh + 1 && br.left >= -1 && br.right <= vw + 1) continue;
        // Reachable if a scroll container inside the dialog can bring it into view.
        let scrollable = false;
        for (let p = b.parentElement; p && p !== dlg.parentElement; p = p.parentElement) {
          const ps = getComputedStyle(p);
          const pr = p.getBoundingClientRect();
          if (['auto', 'scroll'].includes(ps.overflowY) && p.scrollHeight > p.clientHeight + 1 && pr.bottom <= vh + 1 && pr.top >= -1) {
            scrollable = true;
            break;
          }
        }
        if (!scrollable) unreachableButtons.push(`${text(b) || b.getAttribute('aria-label') || sel(b)} (top ${Math.round(br.top)}, bottom ${Math.round(br.bottom)})`);
      }
      dialog = { selector: sel(dlg), rect: { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right) }, fitsViewport, unreachableButtons };
    }

    // (5)+(6) Fixed bars covering content; fixed elements overlapping each other.
    const fixed = Array.from(document.body.querySelectorAll('*')).filter((el) => {
      if (!visible(el)) return false;
      const s = getComputedStyle(el);
      if (s.position !== 'fixed') return false;
      if (el.closest('[role=dialog], [role=alertdialog], [data-radix-portal], [data-sonner-toaster], [role=region][aria-label*="otification" i]')) return false;
      const r = el.getBoundingClientRect();
      // Full-screen overlays/backdrops are not bars.
      if (r.width >= vw - 1 && r.height >= vh - 1) return false;
      // Nested fixed (fixed child of a fixed parent): keep only the outermost.
      for (let p = el.parentElement; p; p = p.parentElement) if (getComputedStyle(p).position === 'fixed') return false;
      return true;
    });
    const covered: Audit['covered'] = [];
    const main = document.querySelector('main');
    if (main && dialogs.length === 0) {
      for (const bar of fixed) {
        const br = bar.getBoundingClientRect();
        const isBottom = br.bottom >= vh - 2 && br.top > vh / 2;
        const isTop = br.top <= 2 && br.bottom < vh / 2;
        if (!isBottom && !isTop) continue;
        if (br.width < vw * 0.5) continue; // FABs etc. are handled by the overlap check
        if (isBottom) {
          // Scroll to the very bottom: the last piece of content must end above the bar.
          const maxScroll = doc.scrollHeight - vh;
          window.scrollTo(0, maxScroll);
          const leaves = Array.from(main.querySelectorAll('*')).filter((el) => visible(el) && el.children.length === 0 && text(el).length > 0);
          const last = leaves.reduce<Element | null>((acc, el) => (!acc || el.getBoundingClientRect().bottom > acc.getBoundingClientRect().bottom ? el : acc), null);
          const barTop = bar.getBoundingClientRect().top;
          if (last) {
            const lb = last.getBoundingClientRect().bottom;
            if (lb > barTop + 1) covered.push({ bar: sel(bar), content: `${sel(last)} "${text(last)}"`, overlapPx: Math.round(lb - barTop) });
          }
          window.scrollTo(0, 0);
        } else {
          const h1 = main.querySelector('h1');
          if (h1 && visible(h1)) {
            const hr = h1.getBoundingClientRect();
            if (hr.top < br.bottom - 1 && hr.bottom > br.top) covered.push({ bar: sel(bar), content: `h1 "${text(h1)}"`, overlapPx: Math.round(br.bottom - hr.top) });
          }
        }
      }
    }
    const fixedOverlaps: Audit['fixedOverlaps'] = [];
    for (let i = 0; i < fixed.length; i++) {
      for (let j = i + 1; j < fixed.length; j++) {
        const a = fixed[i]!.getBoundingClientRect();
        const b = fixed[j]!.getBoundingClientRect();
        if (fixed[i]!.contains(fixed[j]!) || fixed[j]!.contains(fixed[i]!)) continue;
        const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (w > 2 && h > 2) fixedOverlaps.push({ a: sel(fixed[i]!), b: sel(fixed[j]!), area: Math.round(w * h) });
      }
    }

    const hiddenTabs: Audit['hiddenTabs'] = [];
    for (const list of Array.from(document.querySelectorAll('[role=tablist]'))) {
      if (!visible(list)) continue;
      let strip: Element | null = list;
      while (strip && strip !== document.body && !(['auto', 'scroll'].includes(getComputedStyle(strip).overflowX) && strip.scrollWidth > strip.clientWidth + 1)) strip = strip.parentElement;
      if (!strip || strip === document.body) continue;
      const sr = strip.getBoundingClientRect();
      const hidden = Array.from(list.querySelectorAll('[role=tab]'))
        .filter((t) => { const r = t.getBoundingClientRect(); return r.left >= sr.right - 1 || r.right <= sr.left + 1; })
        .map((t) => text(t));
      if (hidden.length) hiddenTabs.push({ selector: sel(strip), hidden });
    }

    return { overflowPx, overflowOffenders, smallTargets, clippedText, dialog, covered, fixedOverlaps, hiddenTabs };
  }, opts);
}

export interface RouteResult {
  route: string;
  viewport: string;
  url: string;
  audit: Audit | null;
  consoleErrors: string[];
  error?: string;
}

export function writeResults(routeId: string, results: RouteResult[]) {
  fs.mkdirSync(RESULTS_DIR, { recursive: true });
  fs.writeFileSync(path.join(RESULTS_DIR, `${routeId}.json`), JSON.stringify(results, null, 2));
}

export function shotPath(viewport: string, routeId: string) {
  return path.join(SHOTS_DIR, viewport, `${routeId}.png`);
}
