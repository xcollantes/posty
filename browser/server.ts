/**
 * Finishes a DeviantArt tier post: opens the private Sta.sh draft Posty
 * uploaded, limits it to the chosen tiers, checks the page and submits it.
 * DeviantArt's API can't set a tier.
 *
 * One job at a time, each in its own Chromium. Any step that doesn't go as
 * expected ends the job and leaves the draft private. It never tries to get
 * past a login or a bot check.
 */
import { createServer, type IncomingMessage } from "node:http";
import { chromium, type Locator, type Page } from "playwright";
import {
  controls, LEVELS, MATURE, REASONS, SUBSCRIBERS, tierName, tierProblems, type Wanted,
} from "./check.ts";

type Cookies = Parameters<import("playwright").BrowserContext["addCookies"]>[0];
type Job = Wanted & { itemid: number; title: string; cookies: Cookies };
type Result =
  | { ok: true; url: string }
  | { ok: false; reason: string; submitted: boolean; screenshot?: string };

const JOB_MS = 90_000;
const STEP_MS = 15_000;
const MAX_BODY = 1_000_000;
const HOSTS = /(^|\.)(deviantart\.com|deviantart\.net|wixmp\.com)$/;

// ponytail: guesses from DeviantArt's help text, never run against the real
// page. If a redesign breaks tier posts, fix them here and in check.ts.
const STEPS = {
  // Sta.sh's old address scheme; the API docs give no address for a draft.
  draftUrl: (itemid: number) => `https://www.deviantart.com/stash/0${itemid.toString(36)}`,
  login: /\/(users\/login|join)\b/,
  botCheck: /verify (that )?you('re| are) (a )?human|are you a robot|just a moment|request blocked|captcha/i,
  // Reason: only Edit. A Submit button here could publish it to everyone.
  openForm: (page: Page) => page.getByRole("button", { name: /^edit\b/i }),
  audience: (page: Page) => page.getByRole("radio", { name: SUBSCRIBERS }),
  submit: (page: Page) => page.getByRole("button", { name: /^submit( now)?$/i }),
  published: /^https:\/\/www\.deviantart\.com\/[^/]+\/art\//,
};

class Stop extends Error {}

const box = (root: Page | Locator, name: RegExp) =>
  root.getByRole("checkbox", { name }).or(root.getByRole("switch", { name }));

async function step<T>(what: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (err instanceof Stop) throw err;
    console.log(`${what}: ${(err as Error).message}`);
    throw new Stop(`couldn't ${what}`);
  }
}

async function refuseChallenge(page: Page) {
  if (STEPS.login.test(page.url())) {
    throw new Stop("DeviantArt signed the saved session out. Upload a new one on the Accounts page");
  }
  const text = `${await page.title()}\n${await page.locator("body").innerText()}`;
  // Reason: a real page is long and may mention these words in passing.
  if (text.length < 3000 && STEPS.botCheck.test(text)) {
    throw new Stop("DeviantArt asked for a bot check");
  }
}

async function fillAndCheck(page: Page, job: Job) {
  await step("open the draft", () =>
    page.goto(STEPS.draftUrl(job.itemid), { waitUntil: "domcontentloaded", timeout: 30_000 }),
  );
  await step("read the page", () => refuseChallenge(page));
  await step("find the draft", () => page.getByText(job.title, { exact: true }).first().waitFor());

  const audience = STEPS.audience(page);
  await step("open the submit form", async () => {
    const edit = STEPS.openForm(page);
    await audience.or(edit).first().waitFor();
    if (!(await audience.count())) await edit.click();
    await audience.waitFor();
  });
  await step("choose Your subscribers", () => audience.check());
  for (const tier of job.tiers) {
    await step(`pick the tier ${tier}`, () => box(page, tierName(tier)).check());
  }
  if (job.mature !== "none") {
    const { mature, reasons } = job;
    await step("set the mature level", async () => {
      const level = page.getByRole("radio", { name: LEVELS[mature] });
      if (!(await level.count())) await box(page, MATURE).check();
      await level.check();
      for (const reason of reasons) await box(page, REASONS[reason]).check();
    });
  }

  await step("check the form", async () => {
    // The smallest part of the page holding the audience and every tier.
    let part = page.locator("*").filter({ has: audience });
    for (const tier of job.tiers) part = part.filter({ has: box(page, tierName(tier)) });
    const problems = tierProblems(
      controls(await part.last().ariaSnapshot()),
      controls(await page.locator("body").ariaSnapshot()),
      job,
    );
    if (problems.length) throw new Stop(`the form looked wrong: ${problems.join(", ")}`);
  });
}

async function run(job: Job): Promise<Result> {
  let submitted = false;
  let page: Page | undefined;
  const browser = await chromium.launch({ chromiumSandbox: true, timeout: 30_000 });
  // Closing the browser makes whatever step is running fail.
  let late = false;
  const timer = setTimeout(async () => {
    late = true;
    await browser.close().catch(() => {});
  }, JOB_MS);
  try {
    const context = await browser.newContext({
      locale: "en-US",
      viewport: { width: 1280, height: 900 },
      serviceWorkers: "block", // they'd get around the route below
    });
    context.setDefaultTimeout(STEP_MS);
    await context.addCookies(job.cookies);
    // ponytail: covers what pages ask for, not redirects or the container's
    // network. Put an egress proxy in front if that ever matters.
    await context.route("**/*", (route) => {
      const req = route.request();
      const { protocol, hostname } = new URL(req.url());
      const allowed = protocol === "https:" && HOSTS.test(hostname);
      const heavy = ["image", "media", "font"].includes(req.resourceType());
      return allowed && !heavy ? route.continue() : route.abort();
    });
    page = await context.newPage();
    await fillAndCheck(page, job);
    const submit = STEPS.submit(page);
    await step("find the Submit button", () => submit.click({ trial: true }));
    submitted = true;
    await submit.click();
    await page.waitForURL(STEPS.published, { timeout: 30_000 });
    return { ok: true, url: page.url() };
  } catch (err) {
    const reason = late
      ? "it took too long"
      : err instanceof Stop
        ? err.message
        : submitted
          ? "DeviantArt didn't confirm it"
          : "the browser failed";
    if (!(err instanceof Stop)) console.log((err as Error).message);
    // The site header shows the account's name, balance and notifications.
    const shot = await page
      ?.screenshot({ type: "jpeg", quality: 60, timeout: 10_000, mask: [page.locator("header")] })
      .catch(() => undefined);
    return { ok: false, reason, submitted, screenshot: shot?.toString("base64") };
  } finally {
    clearTimeout(timer);
    await browser.close().catch(() => {});
  }
}

async function readJob(req: IncomingMessage): Promise<Job> {
  let body = "";
  for await (const chunk of req.setEncoding("utf8")) {
    body += chunk;
    if (body.length > MAX_BODY) throw new Error("too big");
  }
  const job = JSON.parse(body) as Job;
  const strings = (v: unknown) => Array.isArray(v) && v.every((s) => typeof s === "string" && s);
  if (
    !Number.isSafeInteger(job.itemid) || job.itemid <= 0 ||
    typeof job.title !== "string" || !job.title ||
    !strings(job.tiers) || !job.tiers.length ||
    !["none", "moderate", "strict"].includes(job.mature) ||
    !strings(job.reasons) || !job.reasons.every((r) => Object.hasOwn(REASONS, r)) ||
    !Array.isArray(job.cookies)
  ) {
    throw new Error("bad job");
  }
  return job;
}

let queue: Promise<unknown> = Promise.resolve();

const server = createServer(async (req, res) => {
  if (req.method === "GET" && req.url === "/health") return void res.end("ok");
  if (req.method !== "POST" || req.url !== "/tier-post") return void res.writeHead(404).end();
  let job: Job;
  try {
    job = await readJob(req);
  } catch {
    return void res.writeHead(400).end("Bad job");
  }
  res.writeHead(200, { "Content-Type": "application/json" });
  // Reason: Node's fetch gives up after 5 quiet minutes, and a job can wait
  // its turn longer than that. JSON allows leading spaces.
  res.write(" ");
  const alive = setInterval(() => res.write(" "), 30_000);
  queue = queue.then(async () => {
    // Reason: Posty already reported this one as failed, so don't post it.
    if (res.destroyed) return;
    const result = await run(job).catch((err: Error): Result => {
      console.log(err.message);
      return { ok: false, reason: "Chromium couldn't start", submitted: false };
    });
    console.log(result.ok ? `posted ${result.url}` : `stopped: ${result.reason}`);
    res.end(JSON.stringify(result));
  }).finally(() => clearInterval(alive));
});

server.listen(3000, () => console.log("browser helper ready"));
process.on("SIGTERM", () => process.exit(0));
