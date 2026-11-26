import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const live = process.argv.includes("--live");
const sites = [
  ["Product", "https://antigravity.google/", "p.feature-description"],
  ["Product", "https://www.apple.com/mac/", "main section p"],
  ["Product", "https://www.mozilla.org/en-US/firefox/new/"],
  ["Product", "https://duckduckgo.com/about"],
  ["Product", "https://www.blender.org/about/"],
  ["Product", "https://code.visualstudio.com/"],
  ["Docs", "https://developer.mozilla.org/en-US/docs/Web/API/MutationObserver", "#content p:has(code)"],
  ["Docs", "https://docs.python.org/3/tutorial/introduction.html"],
  ["Docs", "https://react.dev/learn"],
  ["Docs", "https://vite.dev/guide/"],
  ["Docs", "https://doc.rust-lang.org/book/ch01-00-getting-started.html"],
  ["Docs", "https://learn.microsoft.com/en-us/windows/wsl/about"],
  ["Docs", "https://kubernetes.io/docs/concepts/overview/"],
  ["Docs", "https://git-scm.com/docs/git-pull"],
  ["Docs", "https://docs.github.com/en/get-started/start-your-journey/hello-world", "main p"],
  ["Docs", "https://web.dev/learn/css"],
  ["Community", "https://news.ycombinator.com/item?id=37044745", ".commtext"],
  ["Community", "https://stackoverflow.com/questions/292357/what-is-the-difference-between-git-pull-and-git-fetch"],
  ["Community", "https://github.com/microsoft/vscode", ".markdown-body p"],
  ["Community", "https://discourse.org/about"],
  ["Community", "https://en.wikipedia.org/wiki/Space_Shuttle"],
  ["Community", "https://lobste.rs/about", "#inside p"],
  ["News", "https://www.theguardian.com/international"],
  ["News", "https://www.reuters.com/world/"],
  ["News", "https://arstechnica.com/"],
  ["News", "https://www.nasa.gov/mission/artemis-i/"],
  ["News", "https://www.esa.int/Science_Exploration/Space_Science", "h2,p"],
  ["Retail", "https://www.ikea.com/us/en/"],
  ["Retail", "https://www.lego.com/en-us/aboutus"],
  ["Public", "https://www.loc.gov/about/"],
  ["Public", "https://www.gutenberg.org/ebooks/1342"],
  ["Public", "https://arxiv.org/abs/1706.03762", "blockquote.abstract"],
  ["Social", "https://x.com/NASA", '[data-testid="tweetText"]'],
  ["Video", "https://www.youtube.com/watch?v=jfKfPfyJRdk", "#description-inline-expander"],
  ["Community", "https://news.ycombinator.com/item?id=8863", ".commtext"],
  ["Public", "https://www.iana.org/domains/reserved"],
  ["Public", "https://www.gov.uk/guidance/living-in-singapore", "main .govspeak p"],
  ["Public", "https://www.gnu.org/licenses/gpl-3.0.en.html"],
  ["Docs", "https://www.w3.org/TR/WCAG22/"],
  ["Retail", "https://www.raspberrypi.com/products/raspberry-pi-5/"],
  ["Retail", "https://www.adafruit.com/about"],
  ["News", "https://www.aljazeera.com/news/"],
  ["Community", "https://meta.discourse.org/t/discourse-new-user-guide/96331"],
  ["Docs", "https://en.cppreference.com/w/cpp/language/raii.html"],
];
const selected = sites.filter(([,url], i) =>
  process.argv.some(arg => /^(?:https?:\/\/|site:)/.test(arg))
    ? process.argv.some(arg => url.includes(arg.replace(/^site:/, "")))
    : !live || [0, 6, 16].includes(i));
const reportRoot = path.join(root, "work");
await fs.mkdir(reportRoot, { recursive: true });
const profile = await fs.mkdtemp(path.join(reportRoot, "web-smoke-"));
const extension = process.env.CLEAR_TRANSLATE_EXTENSION || path.join(root, "extension");
const context = await chromium.launchPersistentContext(profile, {
  executablePath: process.env.CLEAR_TRANSLATE_CHROMIUM || chromium.executablePath(),
  headless: true,
  args: ["--headless=new", `--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  viewport: { width: 1440, height: 1000 },
});
const own = "[data-clear-translate]";

async function smoke([category, url, preferred]) {
  const outcome = { category, url, status: "blocked", first: false, scroll: "unavailable", restored: false };
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", error => pageErrors.push(error.message.split("\n")[0]));
  try {
    const res = await page.goto(url, { waitUntil: "commit", timeout: 22000 });
    outcome.http = res?.status();
    outcome.finalUrl = page.url().replace(/[?&]__cf_chl_rt_tk=[^&#]*/, "");
    if (!res?.ok()) return outcome;
    const orb = page.locator("button.orb");
    await orb.waitFor({timeout: 16000});
    await page.waitForLoadState("load", { timeout: 5000 }).catch(() => {});
    const selector = preferred || 'main p,article p,[role="main"] p,p,blockquote,.post-text,h1,h2,h3';
    const candidates = page.locator(selector);
    const findLabels = elements => elements.flatMap((el, index) => {
      const box = el.getBoundingClientRect(), css = getComputedStyle(el);
      const prose = (el.innerText || "").trim();
      const wordCount = (prose.match(/[a-zA-Z]{2,}/g) || []).length;
      const region = el.closest('nav,aside,header,footer,[inert],[aria-hidden="true"],[role="navigation"],[role="banner"]');
      const articleHeader = region?.matches("header,footer") && region.closest("article,[role=article]");
      return box.width > 10 && box.height > 8 && box.right > 0 &&
        !['hidden','collapse'].includes(css.visibility) && Number(css.opacity) > 0 &&
        (!region || articleHeader) &&
        (wordCount >= 7 || (/^H[1-3]$/.test(el.tagName) && wordCount >= 3))
        ? [{ index, top: Math.round(box.top), words: wordCount }] : [];
    });
    let labels = await candidates.evaluateAll(findLabels);
    for (let attempt = 0; !labels.length && attempt < 5; attempt++) {
      await page.waitForTimeout(600);
      labels = await candidates.evaluateAll(findLabels);
    }
    outcome.candidates = labels.length;
    if (!labels.length) {
      outcome.detail = "No measurable English content";
      return outcome;
    }
    const first = [...labels].sort((a, b) => a.top - b.top).find(item => item.top >= 0) || labels[0];
    const later = labels.find(item => item.top > 2500 && item.words >= 7);
    const translated = async (handle) => {
      const deadline = Date.now() + (live ? 32000 : 11000);
      // 直接检查真实节点，避免页面 CSP 拒绝浏览器内的字符串轮询。
      while (Date.now() < deadline) {
        if (await handle.evaluate(el => {
          const hasChinese = text => /[\p{Script=Han}]/u.test(text || "");
          const ownsTranslation = host => hasChinese(host?.shadowRoot?.querySelector(".translation")?.textContent);
          return el.isConnected && ([...el.querySelectorAll("[data-clear-translate]")].some(ownsTranslation) ||
            ownsTranslation(el.nextElementSibling) || hasChinese(el.title));
        })) return true;
        await new Promise(resolve => setTimeout(resolve, 150));
      }
      outcome.anchor = await handle.evaluate(el => ({
        tag: el.tagName, id: el.id, classes: [...el.classList].slice(0, 4),
        near: Math.round(el.getBoundingClientRect().top),
        optedOut: Boolean(el.closest('[translate=no],.notranslate')),
        connected: el.isConnected,
      })).catch(() => null);
      return false;
    };
    const firstTarget = await candidates.nth(first.index).elementHandle();
    const laterTarget = later && await candidates.nth(later.index).elementHandle();
    await firstTarget.scrollIntoViewIfNeeded({timeout: 4500});
    await orb.click({timeout: 4000});
    outcome.status = "failed";
    outcome.first = await translated(firstTarget);
    if (outcome.first && process.argv.includes("--capture")) {
      await page.mouse.move(0, 0);
      await page.locator(".panel").waitFor({state: "hidden", timeout: 1500}).catch(() => {});
      outcome.screenshot = path.join(profile, new URL(url).hostname + ".png");
      await page.screenshot({path: outcome.screenshot});
    }
    if (laterTarget && outcome.first && !live) {
      await laterTarget.scrollIntoViewIfNeeded({timeout: 4500});
      outcome.scroll = await translated(laterTarget);
    }
    outcome.translations = await page.locator(".translation").count();
    outcome.feedback = await orb.getAttribute("title");
    if (!outcome.first || outcome.scroll === false) {
      outcome.progress = await page.locator(".panel .status").textContent({timeout:2000});
      outcome.pageErrors = pageErrors.slice(0, 4);
    }
    await orb.click({timeout: 4000});
    outcome.restored = await page.locator('.translation,[title*="双语测试译文"]').count() === 0;
    if (outcome.first && outcome.scroll !== false && outcome.restored) outcome.status = "passed";
  } catch (error) {
    // 报告阶段和错误类型，避免输出网站内容或内部浏览器信息。
    outcome.detail = error.message.split("\n")[0];
  } finally {
    console.log(JSON.stringify(outcome));
    await page.close();
  }
  return outcome;
}

try {
  const isExtensionWorker = worker => /^chrome-extension:\/\/[^/]+\/background\.js$/.test(worker.url());
  const worker = context.serviceWorkers().find(isExtensionWorker) ||
    await context.waitForEvent("serviceworker", { predicate: isExtensionWorker });
  await worker.evaluate(async mock => {
    for (let i = 0; i < 40 && !globalThis.chrome?.storage; i++)
      await new Promise(resolve => setTimeout(resolve, 50));
    await chrome.storage.local.set({ engine: "microsoft", autoEnglish: false });
    if (!mock) return;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (url, options) => {
      if (!String(url).startsWith("https://edge.microsoft.com/translate/")) return originalFetch(url,options);
      const texts = JSON.parse(options.body);
      return new Response(JSON.stringify(texts.map(text => ({
        translations: [{ text: `双语测试译文 ${Array.from(text).length} 字`, to: "zh-Hans" }],
      }))), {status: 200});
    };
  }, !live);
  const results = [];
  for (let i = 0; i < selected.length; i += live ? 1 : 4)
    results.push(...await Promise.all(selected.slice(i, i + (live ? 1 : 4)).map(smoke)));
  const summary = { engine: live ? "microsoft" : "mock", tested: results.length,
    passed: results.filter(r => r.status === "passed").length,
    skipped: results.filter(r => r.status === "blocked").length,
    failed: results.filter(r => r.status === "failed").length,
    scrollPassed: results.filter(r => r.scroll === true).length };
  const report = path.join(profile, "results.json");
  await fs.writeFile(report, JSON.stringify({summary, results}, null, 2));
  console.log(JSON.stringify({summary, report}));
  if (summary.failed) process.exitCode = 1;
} finally {
  await context.close();
}
