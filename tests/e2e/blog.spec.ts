import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

const articlePath = "/post/2025-12-14-1";
// 狭い画面で横にスクロールする表があり、表のキーボード操作を検証できる記事
const tableArticlePath = "/post/2024-12-09-1";

// E2Eは外部の広告配信や解析サービスに依存させない。
// AdSenseが読み込む子フレームがメインスレッドを数秒止め、短時間だけ表示される要素の確認が失敗することがある。
const thirdPartyHosts = [
  /(^|\.)googlesyndication\.com$/,
  /(^|\.)googletagmanager\.com$/,
  /(^|\.)google-analytics\.com$/,
  /(^|\.)doubleclick\.net$/,
  /(^|\.)adtrafficquality\.google$/,
  /^www\.google\.com$/,
];

test.beforeEach(async ({ page }) => {
  await page.route(
    (url) => thirdPartyHosts.some((host) => host.test(url.hostname)),
    (route) => route.abort(),
  );
});

test("主要ページと拡張子なしの記事URLを表示できる", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("kenchan0130 blog");
  await page.goto(articlePath);
  await expect(page).toHaveURL(new RegExp(`${articlePath}$`));
  await expect(page.getByRole("heading", { level: 1 })).toContainText("intunewin");
  await expect(page.locator("article iframe")).toHaveCount(0);
  await expect(page.locator('.toc-desktop a[aria-current="location"]')).toHaveText(
    "intunewinファイルとは",
  );
  await page.goto("/archives");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Archives");
  await expect(page.getByText(`© 2017–${new Date().getFullYear()} Tadayuki Onishi`)).toBeVisible();
  await page.getByRole("link", { name: "Search" }).click();
  await expect(page).toHaveURL(/\/search$/);
  const searchInput = page.getByRole("searchbox");
  await searchInput.fill("intunewin");
  await expect(
    page.getByRole("link", { name: /クロスプラットフォームで動作するintunewin/ }),
  ).toBeVisible();
  await expect(page.getByText("2025年12月14日").last()).toBeVisible();
});

test("URLコピーとテーマ切り替えをキーボードで利用できる", async ({ page }) => {
  await page.goto(articlePath);
  await page.getByRole("button", { name: "URLをコピー" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByText("コピーしました")).toBeVisible();
  const theme = page.locator("[data-theme-toggle]");
  await theme.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("html")).toHaveAttribute("data-theme", /dark|light/);
});

test("プロフィール画像をマウスとキーボードで切り替えられる", async ({ page }) => {
  await page.goto("/profile");
  const avatar = page.getByRole("button", {
    name: "Tadayuki Onishiのプロフィール画像。押すと表情が変わります",
  });
  const standard = avatar.locator('img[src="/assets/profile_standard.png"]');
  const greeting = avatar.locator('img[src="/assets/profile_hi.png"]');
  const criticalPass = avatar.locator('img[src="/assets/profile_critical_pass.png"]');

  await expect(standard).toHaveClass(/is-visible/);
  await avatar.hover();
  await expect(greeting).toHaveClass(/is-visible/);
  await page.mouse.move(0, 0);
  await expect(standard).toHaveClass(/is-visible/);

  await avatar.focus();
  await expect(greeting).toHaveClass(/is-visible/);
  await page.keyboard.press("Enter");
  await expect(greeting).toHaveClass(/is-visible/);
  await page.keyboard.press("Enter");
  await expect(criticalPass).toHaveClass(/is-visible/);
  await page.keyboard.press("Enter");
  await expect(standard).toHaveClass(/is-visible/);
});

test("ダークテーマのコードブロックに十分なコントラストがある", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("theme", "dark"));
  await page.goto(articlePath);
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

  const results = await new AxeBuilder({ page })
    .include(".expressive-code")
    .withRules(["color-contrast"])
    .analyze();
  expect(results.violations).toEqual([]);
});

test("狭い画面で広告が記事より広くなっても、広告より下の要素は記事の幅に収まる", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(articlePath);
  // AdSenseの全幅のレスポンシブ広告は、insに画面の幅を超えるpxの幅を指定することがある。
  // E2Eでは広告を読み込まないため、同じ状態をinsの幅で再現する。
  await page.locator("ins.adsbygoogle").evaluate((ins) => {
    (ins as HTMLElement).style.width = "600px";
  });

  const footer = await page.locator(".post-footer").boundingBox();
  if (!footer) throw new Error(".post-footerが表示されていません");
  for (const selector of [".ad-slot", ".coffee", ".related"]) {
    const box = await page.locator(selector).boundingBox();
    if (!box) throw new Error(`${selector}が表示されていません`);
    expect(box.x + box.width, selector).toBeLessThanOrEqual(footer.x + footer.width + 1);
  }
});

test("狭い画面で記事の下とフッターの間がほかのページと同じになる", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const gapAbove = async (selector: string) =>
    page.evaluate((lastSelector) => {
      const last = document.querySelector(lastSelector);
      const footer = document.querySelector("footer.site-footer");
      if (!last || !footer) throw new Error("要素が見つかりません");
      return footer.getBoundingClientRect().top - last.getBoundingClientRect().bottom;
    }, selector);

  await page.goto("/archives");
  const archivesGap = await gapAbove("main");
  await page.goto(articlePath);
  expect(await gapAbove(".post-footer")).toBe(archivesGap);
});

for (const path of ["/", articlePath, tableArticlePath]) {
  test(`axeで重大なアクセシビリティ違反がない: ${path}`, async ({ page }) => {
    await page.goto(path);
    const results = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
      .analyze();
    expect(results.violations).toEqual([]);
  });
}
