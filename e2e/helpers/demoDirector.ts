import type { Locator, Page } from "@playwright/test";

/**
 * RECORDING-ONLY "Demo Director" overlay for story-video specs.
 *
 * Inject strictly with `installDemoDirector(page)` inside story recording specs. Nothing here
 * changes app code: every visual is a fixed-position DOM overlay rendered above the page, and
 * `nextjs-portal` (Next.js dev indicator) is hidden with recording-only CSS.
 *
 * Geometry audits must run in a separate context WITHOUT `installDemoDirector` so these overlays
 * never cause false collisions or contrast findings.
 */

type RectInfo = { x: number; y: number; width: number; height: number; radius: number };

type DemoDirectorApi = {
  moveTo(x: number, y: number, duration: number): Promise<void>;
  spotlight(rect: RectInfo, ms: number): void;
  ripple(x: number, y: number): void;
  press(): void;
  caption(text: string | null): void;
  getPos(): { x: number; y: number };
};

// Runs inside the browser via addInitScript. Must be fully self-contained.
function demoDirectorInit() {
  const w = window as unknown as { __demoDirector?: DemoDirectorApi };
  if (w.__demoDirector) return;

  const doc = document;
  if (!doc.documentElement) {
    // addInitScript runs before the root element exists on full navigations.
    const boot = () => {
      if (!doc.documentElement) return;
      doc.removeEventListener("DOMContentLoaded", boot);
      demoDirectorInit();
    };
    const observer = new MutationObserver(() => {
      if (!doc.documentElement) return;
      observer.disconnect();
      doc.removeEventListener("DOMContentLoaded", boot);
      demoDirectorInit();
    });
    observer.observe(doc, { childList: true, subtree: true });
    doc.addEventListener("DOMContentLoaded", boot, { once: true });
    return;
  }
  const root = doc.documentElement;

  const style = doc.createElement("style");
  style.id = "__demo-director-style";
  style.textContent = `
    nextjs-portal { display: none !important; }
    #__demo-cursor {
      position: fixed; left: 0; top: 0; width: 28px; height: 34px;
      z-index: 2147483646; pointer-events: none; will-change: transform;
      filter: drop-shadow(0 2px 3px rgba(0, 0, 0, 0.45));
    }
    #__demo-cursor svg { display: block; width: 28px; height: 34px; transform-origin: 4px 4px; }
    .__demo-ripple {
      position: fixed; width: 22px; height: 22px; margin-left: -11px; margin-top: -11px;
      border-radius: 9999px; border: 3px solid #2563eb;
      box-shadow: 0 0 0 2px rgba(255, 255, 255, 0.9), 0 0 18px rgba(37, 99, 235, 0.55);
      z-index: 2147483645; pointer-events: none;
    }
    .__demo-spot {
      position: fixed; z-index: 2147483644; pointer-events: none;
      border: 2.5px solid #2563eb;
      box-shadow: 0 0 0 4px rgba(37, 99, 235, 0.22), inset 0 0 0 1px rgba(255, 255, 255, 0.85);
    }
    #__demo-caption {
      position: fixed; left: 50%; bottom: 28px; transform: translate(-50%, 8px);
      max-width: min(760px, calc(100vw - 32px)); padding: 10px 18px; border-radius: 9999px;
      background: rgba(15, 23, 42, 0.84); color: #ffffff;
      font: 600 13px/1.35 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
      letter-spacing: 0.01em; text-align: center; white-space: nowrap; overflow: hidden;
      text-overflow: ellipsis; border: 1px solid rgba(255, 255, 255, 0.16);
      box-shadow: 0 10px 28px rgba(0, 0, 0, 0.35);
      backdrop-filter: blur(12px) saturate(1.4); -webkit-backdrop-filter: blur(12px) saturate(1.4);
      z-index: 2147483647; pointer-events: none; opacity: 0;
      transition: opacity 180ms ease-out, transform 180ms ease-out;
    }
    #__demo-caption[data-visible="true"] { opacity: 1; transform: translate(-50%, 0); }
    @media (prefers-reduced-motion: reduce) { #__demo-caption { transition: none; } }
  `;
  (doc.head || root).appendChild(style);

  const cursor = doc.createElement("div");
  cursor.id = "__demo-cursor";
  cursor.setAttribute("aria-hidden", "true");
  cursor.innerHTML = `<svg viewBox="0 0 28 34" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
    <path d="M4 3.5 L4 26 L10.2 20 L14.8 30 L19.2 28 L14.5 18.2 L23 17.6 Z"
      fill="#ffffff" stroke="#111827" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round"/>
  </svg>`;
  root.appendChild(cursor);
  const cursorSvg = cursor.querySelector("svg") as SVGSVGElement;

  const captionEl = doc.createElement("div");
  captionEl.id = "__demo-caption";
  captionEl.setAttribute("aria-hidden", "true");
  root.appendChild(captionEl);

  const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

  const pos = { x: Math.round(window.innerWidth * 0.5), y: Math.round(window.innerHeight * 0.42) };
  const placeCursor = () => {
    cursor.style.transform = `translate3d(${pos.x - 4}px, ${pos.y - 4}px, 0)`;
  };
  placeCursor();

  let activeAnim: Animation | null = null;

  function moveTo(x: number, y: number, duration: number): Promise<void> {
    if (activeAnim) {
      activeAnim.cancel();
      activeAnim = null;
    }
    const from = { x: pos.x, y: pos.y };
    const dist = Math.hypot(x - from.x, y - from.y);
    const ms = clamp(duration, 450, 650);
    if (reducedMotion() || dist < 1) {
      pos.x = x;
      pos.y = y;
      placeCursor();
      return Promise.resolve();
    }
    const nx = -(y - from.y);
    const ny = x - from.x;
    const len = Math.max(1, dist);
    const bend = Math.min(70, dist * 0.16) * (Math.sin(dist) >= 0 ? 1 : -1);
    const cx = (from.x + x) / 2 + (nx / len) * bend;
    const cy = (from.y + y) / 2 + (ny / len) * bend;
    const frames: Keyframe[] = [];
    const steps = 10;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const u = 1 - Math.pow(1 - t, 2.2);
      const bx = (1 - u) * (1 - u) * from.x + 2 * (1 - u) * u * cx + u * u * x;
      const by = (1 - u) * (1 - u) * from.y + 2 * (1 - u) * u * cy + u * u * y;
      frames.push({ offset: t, transform: `translate3d(${bx - 4}px, ${by - 4}px, 0)` });
    }
    const anim = cursor.animate(frames, { duration: ms, easing: "linear", fill: "forwards" });
    activeAnim = anim;
    return anim.finished
      .then(() => {
        pos.x = x;
        pos.y = y;
        placeCursor();
        anim.cancel();
        if (activeAnim === anim) activeAnim = null;
      })
      .catch(() => {
        pos.x = x;
        pos.y = y;
        placeCursor();
        if (activeAnim === anim) activeAnim = null;
      });
  }

  function press(): void {
    if (reducedMotion()) return;
    cursorSvg.animate(
      [{ transform: "scale(1)" }, { transform: "scale(0.82)" }, { transform: "scale(1)" }],
      { duration: 160, easing: "ease-out" },
    );
  }

  function ripple(x: number, y: number): void {
    const el = doc.createElement("div");
    el.className = "__demo-ripple";
    el.style.left = `${x}px`;
    el.style.top = `${y}px`;
    root.appendChild(el);
    const anim = el.animate(
      [
        { transform: "scale(0.35)", opacity: 0.95 },
        { transform: "scale(2.8)", opacity: 0 },
      ],
      { duration: 350, easing: "ease-out" },
    );
    const cleanup = () => el.remove();
    anim.finished.then(cleanup).catch(cleanup);
  }

  function spotlight(rect: RectInfo, ms: number): void {
    const el = doc.createElement("div");
    el.className = "__demo-spot";
    el.style.left = `${rect.x - 4}px`;
    el.style.top = `${rect.y - 4}px`;
    el.style.width = `${rect.width + 8}px`;
    el.style.height = `${rect.height + 8}px`;
    el.style.borderRadius = `${clamp(rect.radius + 4, 8, 28)}px`;
    root.appendChild(el);
    const cleanup = () => el.remove();
    const anim = el.animate(
      [
        { opacity: 0 },
        { opacity: 1, offset: 0.18 },
        { opacity: 1, offset: 0.75 },
        { opacity: 0 },
      ],
      { duration: ms, easing: "ease-out" },
    );
    anim.finished.then(cleanup).catch(cleanup);
  }

  // Keep the caption pill clear of fixed bottom bars, drawer CTAs and open dialogs.
  function blocksCaption(node: Element): boolean {
    const interactive = node.closest("button, a, input, select, textarea, [role='button']");
    if (interactive) {
      const r = interactive.getBoundingClientRect();
      if (r.bottom > window.innerHeight - 120 && r.height < 120) return true;
    }
    let cur: Element | null = node;
    for (let i = 0; cur && i < 8; i++, cur = cur.parentElement) {
      const role = cur.getAttribute("role");
      if (role === "dialog" || role === "alertdialog") {
        const r = cur.getBoundingClientRect();
        if (r.bottom > window.innerHeight - 160) return true;
      }
      const cs = getComputedStyle(cur);
      if (cs.position === "fixed" || cs.position === "sticky") {
        const r = cur.getBoundingClientRect();
        if (r.bottom > window.innerHeight - 40 && r.top < window.innerHeight && r.height < 480) return true;
      }
    }
    return false;
  }

  function placeCaption(): void {
    captionEl.style.bottom = "28px";
    for (let attempt = 0; attempt < 5; attempt++) {
      const r = captionEl.getBoundingClientRect();
      const cx = r.left + r.width / 2;
      const points: Array<[number, number]> = [
        [cx, r.top - 8],
        [r.left + 24, r.top - 8],
        [r.right - 24, r.top - 8],
      ];
      let blocked = false;
      for (const [px, py] of points) {
        if (px < 0 || py < 0) continue;
        const stack = doc.elementsFromPoint(px, py);
        for (const el of stack.slice(0, 3)) {
          if (el.id === "__demo-caption" || el.id === "__demo-cursor" || el.id === "__demo-director-style") continue;
          if (blocksCaption(el)) {
            blocked = true;
            break;
          }
        }
        if (blocked) break;
      }
      if (!blocked) return;
      const current = parseInt(captionEl.style.bottom || "28", 10);
      captionEl.style.bottom = `${current + 54}px`;
    }
  }

  let hideTimer: number | null = null;
  function caption(text: string | null): void {
    if (hideTimer !== null) {
      window.clearTimeout(hideTimer);
      hideTimer = null;
    }
    if (!text) {
      captionEl.dataset.visible = "false";
      hideTimer = window.setTimeout(() => {
        if (captionEl.dataset.visible !== "true") captionEl.textContent = "";
      }, 200);
      return;
    }
    captionEl.textContent = text;
    captionEl.dataset.visible = "true";
    placeCaption();
  }

  w.__demoDirector = {
    moveTo,
    spotlight,
    ripple,
    press,
    caption,
    getPos: () => ({ x: pos.x, y: pos.y }),
  };
}

type WindowWithDirector = { __demoDirector?: DemoDirectorApi };

function directorHandle(page: Page) {
  return page.evaluateHandle(() => (window as unknown as WindowWithDirector).__demoDirector);
}

/** Install the recording-only overlay on every navigation of this page (and the current doc). */
export async function installDemoDirector(page: Page): Promise<void> {
  await page.addInitScript(demoDirectorInit);
  await page.evaluate(demoDirectorInit).catch(() => undefined);
}

/** Spread into `browser.newContext(...)` for recording contexts (clears "Alerts are blocked"). */
export function demoContextOptions(): { permissions: string[] } {
  return { permissions: ["notifications"] };
}

export async function demoPause(page: Page, ms: number): Promise<void> {
  await page.waitForTimeout(ms);
}

async function resolveLocator(page: Page, target: Locator | string): Promise<Locator> {
  const loc = typeof target === "string" ? page.locator(target).first() : target;
  await loc.waitFor({ state: "visible", timeout: 15_000 });
  return loc;
}

async function isFixedPosition(loc: Locator): Promise<boolean> {
  return loc
    .evaluate((el) => {
      let cur: Element | null = el;
      for (let i = 0; cur && i < 6; i++, cur = cur.parentElement) {
        if (getComputedStyle(cur).position === "fixed") return true;
      }
      return false;
    })
    .catch(() => false);
}

async function waitScrollSettle(page: Page, maxMs = 520): Promise<void> {
  let lastY = Number.NaN;
  const start = Date.now();
  let stable = 0;
  while (Date.now() - start < maxMs) {
    const y = await page.evaluate(() => window.scrollY).catch(() => 0);
    if (y === lastY) {
      stable++;
      if (stable >= 2) return;
    } else {
      stable = 0;
      lastY = y;
    }
    await page.waitForTimeout(55);
  }
}

/** Smoothly scroll the target to the centre of the viewport and let it settle. */
export async function demoScrollTo(page: Page, target: Locator | string): Promise<void> {
  const loc = await resolveLocator(page, target);
  if (await isFixedPosition(loc)) {
    await demoPause(page, 100);
    return;
  }
  await loc.evaluate((el) => {
    el.scrollIntoView({ behavior: "smooth", block: "center", inline: "nearest" });
  });
  await waitScrollSettle(page, 520);
  await demoPause(page, 80);
}

async function readBox(loc: Locator): Promise<RectInfo & { cx: number; cy: number }> {
  const box = await loc.boundingBox();
  if (!box) throw new Error("demoDirector: target has no bounding box");
  const radius = await loc
    .evaluate((el) => {
      const value = getComputedStyle(el).borderTopLeftRadius || "8px";
      const parsed = parseFloat(value);
      return Number.isFinite(parsed) ? parsed : 8;
    })
    .catch(() => 8);
  return {
    x: box.x,
    y: box.y,
    width: box.width,
    height: box.height,
    radius,
    cx: box.x + box.width / 2,
    cy: box.y + box.height / 2,
  };
}

function glideDuration(distance: number, explicit?: number): number {
  if (typeof explicit === "number") return explicit;
  return Math.min(560, Math.max(450, Math.round(460 + distance * 0.08)));
}

/** Glide the visible cursor along an eased curve to the target (450–650 ms). */
export async function demoMoveTo(
  page: Page,
  target: Locator | { x: number; y: number },
  opts: { scroll?: boolean; durationMs?: number } = {},
): Promise<{ x: number; y: number }> {
  let x: number;
  let y: number;
  if ("boundingBox" in target) {
    if (opts.scroll !== false) await demoScrollTo(page, target);
    const box = await readBox(target);
    x = box.cx;
    y = box.cy;
  } else {
    x = target.x;
    y = target.y;
  }
  const start = await page.evaluate(
    ({ px, py }) => {
      const api = (window as unknown as WindowWithDirector).__demoDirector;
      return api ? api.getPos() : { x: px, y: py };
    },
    { px: x, py: y },
  );
  const duration = glideDuration(Math.hypot(x - start.x, y - start.y), opts.durationMs);
  await page.evaluate(
    ({ tx, ty, ms }) => {
      const api = (window as unknown as WindowWithDirector).__demoDirector;
      return api ? api.moveTo(tx, ty, ms) : undefined;
    },
    { tx: x, ty: y, ms: duration },
  );
  return { x, y };
}

async function spotlightTarget(page: Page, loc: Locator, ms = 300): Promise<RectInfo & { cx: number; cy: number }> {
  const box = await readBox(loc);
  await page.evaluate(
    ({ rect, duration }) => {
      const api = (window as unknown as WindowWithDirector).__demoDirector;
      if (api) api.spotlight(rect, duration);
    },
    {
      rect: { x: box.x, y: box.y, width: box.width, height: box.height, radius: box.radius },
      duration: ms,
    },
  );
  return box;
}

/** Show the bottom-centre frosted caption pill. Pass null (or "") to hide it cleanly. */
export async function demoCaption(page: Page, text: string | null): Promise<void> {
  await page
    .evaluate((value) => {
      const api = (window as unknown as WindowWithDirector).__demoDirector;
      if (api) api.caption(value);
    }, text ?? null)
    .catch(() => undefined);
}

/** `Step 2/5 · Creating district TE1` caption helper. */
export async function demoStep(page: Page, step: number, total: number, label: string): Promise<void> {
  await demoCaption(page, `Step ${step}/${total} · ${label}`);
}

/** Glide, spotlight, click, ripple, then pause so the viewer sees the click land. */
export async function demoClick(
  page: Page,
  target: Locator | string,
  opts: { pauseMs?: number; scroll?: boolean; caption?: string; spotlightMs?: number } = {},
): Promise<void> {
  const loc = await resolveLocator(page, target);
  if (opts.caption) await demoCaption(page, opts.caption);
  if (opts.scroll !== false) await demoScrollTo(page, loc);
  const box = await spotlightTarget(page, loc, opts.spotlightMs ?? 240);
  await demoMoveTo(page, loc, { scroll: false });
  await demoPause(page, 60);
  // Visibility, scroll and spotlight are already verified; force skips Playwright's long
  // stability polling on heavy animated admin pages so the 450–650 ms glide stays the pace setter.
  await loc.click({ force: true });
  await page
    .evaluate(
      ({ x, y }) => {
        const api = (window as unknown as WindowWithDirector).__demoDirector;
        if (!api) return;
        api.press();
        api.ripple(x, y);
      },
      { x: box.cx, y: box.cy },
    )
    .catch(() => undefined);
  await demoPause(page, opts.pauseMs ?? 600);
}

/** Human-paced typing: character by character, slower for short codes and names. */
export async function demoType(
  page: Page,
  target: Locator | string,
  text: string,
  opts: { delayMs?: number; pauseMs?: number; scroll?: boolean; append?: boolean } = {},
): Promise<void> {
  const loc = await resolveLocator(page, target);
  if (opts.scroll !== false) await demoScrollTo(page, loc);
  await spotlightTarget(page, loc, 220);
  await demoMoveTo(page, loc, { scroll: false });
  await demoPause(page, 60);
  await loc.click({ force: true });
  const delay = opts.delayMs ?? (text.length <= 10 ? 55 : 45);
  const existing = await loc.inputValue().catch(() => "");
  if (!opts.append) {
    if (existing) await loc.fill("");
  } else if (existing) {
    await loc.press("End");
  }
  await loc.pressSequentially(text, { delay });
  await demoPause(page, opts.pauseMs ?? 140);
}

/** Select an option on a native <select>, or click a custom combobox trigger then its option. */
export async function demoSelect(
  page: Page,
  target: Locator | string,
  valueOrLabel: string,
  opts: { option?: Locator; pauseMs?: number } = {},
): Promise<void> {
  const loc = await resolveLocator(page, target);
  const isNative = await loc.evaluate((el) => el.tagName === "SELECT").catch(() => false);
  if (isNative) {
    await demoScrollTo(page, loc);
    await spotlightTarget(page, loc, 220);
    await demoMoveTo(page, loc, { scroll: false });
    await demoPause(page, 80);
    const options = await loc
      .locator("option")
      .evaluateAll((els) =>
        els.map((o) => ({
          value: (o as HTMLOptionElement).value,
          label: (o.textContent ?? "").trim(),
        })),
      );
    const needle = valueOrLabel.toLowerCase();
    const match =
      options.find((o) => o.value === valueOrLabel) ??
      options.find((o) => o.label === valueOrLabel) ??
      options.find((o) => o.label.toLowerCase().includes(needle));
    if (!match) throw new Error(`demoSelect: option "${valueOrLabel}" not found`);
    await loc.selectOption(match.value);
    await demoPause(page, opts.pauseMs ?? 250);
    return;
  }
  await demoClick(page, loc, { pauseMs: 300 });
  const escaped = valueOrLabel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const option =
    opts.option ?? page.getByRole("option", { name: new RegExp(escaped, "i") }).first();
  await demoClick(page, option, { pauseMs: opts.pauseMs ?? 400 });
}

/** Toggle a switch/checkbox with human pacing. */
export async function demoToggle(
  page: Page,
  target: Locator | string,
  opts: { pauseMs?: number; caption?: string } = {},
): Promise<void> {
  await demoClick(page, target, { pauseMs: opts.pauseMs ?? 600, caption: opts.caption });
}

/** Wait for a toast/modal/row to appear, glide the cursor to it, and hold 2.0–2.5 s to read it. */
export async function demoHoldResult(
  page: Page,
  target: Locator | string,
  opts: { holdMs?: number; caption?: string; timeout?: number } = {},
): Promise<void> {
  const loc = typeof target === "string" ? page.locator(target).first() : target;
  await loc.waitFor({ state: "attached", timeout: opts.timeout ?? 20_000 });
  // Move the real pointer onto the result as soon as it attaches: this pauses sonner's
  // auto-dismiss timer so a slow map/render frame never eats the 2.0–2.5 s reading hold.
  const early = await loc.boundingBox({ timeout: 3_000 }).catch(() => null);
  if (early) {
    await page.mouse.move(early.x + early.width / 2, early.y + early.height / 2);
  }
  await loc.waitFor({ state: "visible", timeout: opts.timeout ?? 20_000 });
  if (opts.caption) await demoCaption(page, opts.caption);
  const fixed = await isFixedPosition(loc);
  if (!fixed) {
    await loc
      .evaluate((el) => el.scrollIntoView({ behavior: "smooth", block: "center", inline: "nearest" }))
      .catch(() => undefined);
    await waitScrollSettle(page, 520);
    await demoPause(page, 80);
  }
  await demoMoveTo(page, loc, { scroll: false });
  await demoPause(page, opts.holdMs ?? 2100);
}

export { directorHandle };
