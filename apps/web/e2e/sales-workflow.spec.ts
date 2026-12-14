import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";

const credentialsPath = process.env.DAY20_CREDENTIALS_PATH;
if (!credentialsPath) throw new Error("Use the Day 20 verification runner");
const credentials = JSON.parse(readFileSync(credentialsPath, "utf8")) as Record<
  string,
  string
>;
const audits = new WeakMap<Page, { errors: string[]; external: string[] }>();

test.beforeEach(async ({ page, baseURL }) => {
  const audit = { errors: [] as string[], external: [] as string[] };
  audits.set(page, audit);
  page.on("pageerror", (error) => audit.errors.push(error.name));
  // A browser must only talk to Next.js, never directly to Python/Cognito/AWS.
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (["http:", "https:"].includes(url.protocol) && url.origin !== baseURL) {
      audit.external.push(url.origin);
      await route.abort();
    } else await route.continue();
  });
});

test.afterEach(async ({ page }) => {
  expect(audits.get(page)).toEqual({ errors: [], external: [] });
});

async function login(page: Page) {
  await page.goto("/login");
  await expect(page.locator("aside")).toHaveCount(0);
  await page.getByLabel("ユーザー名").fill("demo-admin");
  await page
    .getByLabel("パスワード", { exact: true })
    .fill(credentials["demo-admin"]);
  await page.getByRole("button", { name: "ログイン", exact: true }).click();
  await expect(page).not.toHaveURL(/\/login$/);
  await expect(
    page.getByRole("navigation", { name: "メインナビゲーション" }),
  ).toBeVisible();
}

async function product(page: Page, code: string, name: string, price: number) {
  await page.goto("/products/new");
  await page.getByLabel(/^商品コード/).fill(code);
  await page.getByLabel(/^商品名/).fill(name);
  await page.getByLabel(/^税込標準単価/).fill(String(price));
  await page.getByRole("button", { name: "商品を登録", exact: true }).click();
  await expect(page).toHaveURL(/\/products(?:\?|$)/);
  await expect(page.getByRole("row").filter({ hasText: code })).toBeVisible();
}

async function sale(
  page: Page,
  date: string,
  lines: { code: string; quantity: number }[],
  amount: string,
) {
  await page.goto("/sales/new");
  await page.getByLabel(/^計上日/).fill(date);
  for (let i = 0; i < lines.length; i++) {
    if (i) await page.getByRole("button", { name: "＋ 明細を追加" }).click();
    const row = page.locator(".sale-line").nth(i);
    const value = await row
      .getByRole("option")
      .filter({ hasText: ` / ${lines[i].code}` })
      .getAttribute("value");
    if (!value) throw new Error("Product choice was not found");
    await row.getByRole("combobox").selectOption(value);
    await row.getByLabel(/^数量/).fill(String(lines[i].quantity));
  }
  await expect(page.locator("#sale-preview-total")).toContainText(amount);
  let posts = 0;
  page.on("request", function count(request) {
    if (request.url().endsWith("/api/sales") && request.method() === "POST")
      posts++;
  });
  await page
    .getByRole("button", { name: "売上を登録", exact: true })
    .dblclick();
  await expect(
    page.getByRole("heading", { name: "売上を登録しました" }),
  ).toBeVisible();
  await expect(page.locator("#saved-sale-total")).toContainText(amount);
  expect(posts).toBe(1);
  const id = await page.locator("#saved-sale-id").textContent();
  if (!id) throw new Error("Saved sale ID was not found");
  await page.getByRole("link", { name: "売上詳細へ" }).click();
  await expect(page).toHaveURL(new RegExp(`/sales/${id}$`));
  return id;
}

async function dashboard(
  page: Page,
  start: string,
  end: string,
  amount: string,
  unit = "day",
) {
  await page.goto("/dashboard");
  await page.getByLabel("開始日", { exact: true }).fill(start);
  await page.getByLabel("終了日", { exact: true }).fill(end);
  await page.getByLabel("集計単位").selectOption(unit);
  await page.getByRole("button", { name: "集計する", exact: true }).click();
  await expect(page.locator("#metric-amount")).toContainText(amount);
}

test("product_sale_search_correct_cancel_report_download_and_import_through_forms", async ({
  page,
}, info) => {
  const mobile = info.project.name === "mobile";
  const date = mobile ? "2026-04-01" : "2026-03-01";
  const tomorrow = mobile ? "2026-04-02" : "2026-03-02";
  const end = mobile ? "2026-04-30" : "2026-03-31";
  const coffee = `C20-${info.project.name.toUpperCase()}`;
  const tea = `T20-${info.project.name.toUpperCase()}`;
  await login(page);
  await product(page, coffee, `確認コーヒー${info.project.name}`, 550);
  await product(page, tea, `確認紅茶${info.project.name}`, 330);
  const first = await sale(
    page,
    date,
    [
      { code: coffee, quantity: 2 },
      { code: tea, quantity: 1 },
    ],
    "1,430",
  );
  const second = await sale(page, date, [{ code: tea, quantity: 2 }], "660");
  await sale(page, tomorrow, [{ code: coffee, quantity: 1 }], "550");
  await dashboard(page, date, end, "2,640");
  await expect(page.locator("#metric-sales")).toContainText("3");

  await page.goto("/sales");
  await page.getByLabel("開始日", { exact: true }).fill(date);
  await page.getByLabel("終了日", { exact: true }).fill(end);
  await page.getByRole("button", { name: "検索する", exact: true }).click();
  const found = page.getByRole("row").filter({ hasText: first });
  await found.getByRole("link", { name: "詳細", exact: true }).click();
  await page.getByRole("link", { name: "売上を訂正", exact: true }).click();
  await page.locator(".sale-line").first().getByLabel(/^数量/).fill("1");
  await page.getByLabel(/^訂正理由/).fill("数量の確認結果を反映");
  await page.getByRole("button", { name: "訂正を保存", exact: true }).click();
  await expect(page.locator("#detail-sale-total")).toContainText("880");
  await expect(
    page.getByRole("heading", { name: "版2：訂正", exact: true }),
  ).toBeVisible();
  await dashboard(page, date, end, "2,090");

  await page.goto(`/sales/${second}`);
  await page.getByRole("link", { name: "売上を取消", exact: true }).click();
  await page.getByLabel(/^取消理由/).fill("取消の確認");
  await page.getByRole("checkbox").check();
  await page
    .getByRole("button", { name: "売上を取り消す", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "版2：取消", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "売上を訂正", exact: true }),
  ).toHaveCount(0);
  await dashboard(page, date, end, "1,430", "month");
  await expect(page.locator("#metric-sales")).toContainText("2");
  await expect(page.locator("#metric-quantity")).toContainText("3");

  const jobResponse = page.waitForResponse(
    (r) => r.url().endsWith("/api/exports") && r.request().method() === "POST",
  );
  await page
    .getByRole("button", { name: "CSVを作成して保存", exact: true })
    .click();
  const response = await jobResponse;
  expect(response.status()).toBe(200);
  const { job } = await response.json();
  expect(job).toMatchObject({
    row_count: 3,
    sale_count: 2,
    quantity: 3,
    amount_yen: 1430,
  });
  await expect(page.locator("#export-result-summary")).toContainText("1,430");
  const downloading = page.waitForEvent("download");
  await page
    .getByRole("button", { name: "CSVをダウンロード", exact: true })
    .click();
  const download = await downloading;
  expect(await download.failure()).toBeNull();
  const path = await download.path();
  if (!path) throw new Error("Missing downloaded CSV");
  const bytes = readFileSync(path);
  expect(bytes.subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]));
  expect(bytes.length).toBe(job.byte_size);
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(job.sha256);

  const csv = `external_sale_id,sale_date,product_code,unit_price_yen,quantity\nIMPORT-${info.project.name},${date},${tea},330,2\n`;
  for (const duplicate of [false, true]) {
    await page.goto("/imports");
    await page.getByLabel("売上CSVファイル").setInputFiles({
      name: "local-test.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(csv),
    });
    await page.getByRole("button", { name: "CSVを検証", exact: true }).click();
    await expect(page.getByRole("region", { name: "検証結果" })).toContainText(
      duplicate ? "登録済み 1売上" : "新規 1売上",
    );
    await page
      .getByRole("button", { name: "確認して一括登録", exact: true })
      .click();
    await expect(
      page.getByRole("heading", { name: "取り込み完了", exact: true }),
    ).toBeVisible();
    await expect(page.locator(".import-result")).toContainText(
      duplicate ? "新規 0売上" : "新規 1売上",
    );
  }
  await dashboard(page, date, end, "2,090");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await page.getByRole("button", { name: "ログアウト", exact: true }).click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.locator("aside")).toHaveCount(0);
  await page.goto(`/sales/${first}`);
  await expect(page).toHaveURL(/\/login$/);
});

test("invalid_amount_inputs_never_post_and_missing_cookie_hides_navigation", async ({
  page,
  context,
}) => {
  await login(page);
  await page.goto("/products/new");
  await page.getByLabel(/^商品コード/).fill("INVALID-20");
  await page.getByLabel(/^商品名/).fill("小数の入力確認");
  await page.getByLabel(/^税込標準単価/).fill("550.5");
  const posts: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST") posts.push(new URL(r.url()).pathname);
  });
  await page.getByRole("button", { name: "商品を登録", exact: true }).click();
  await expect(page.locator("#price")).toHaveAttribute("aria-invalid", "true");
  expect(posts).toEqual([]);
  await page.goto("/sales/new");
  await page.getByLabel(/^計上日/).fill("2026-01-05");
  const row = page.locator(".sale-line").first();
  await row
    .getByRole("combobox")
    .selectOption({ label: "確認紅茶 / FLOW-TEA" });
  await row.getByLabel(/^数量/).fill("1.5");
  await page.getByRole("button", { name: "売上を登録", exact: true }).click();
  await expect(row.getByLabel(/^数量/)).toHaveAttribute("aria-invalid", "true");
  expect(posts).toEqual([]);
  await context.clearCookies();
  await page
    .getByRole("navigation", { name: "メインナビゲーション" })
    .getByRole("link", { name: "CSV取り込み", exact: true })
    .click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.locator("aside")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "ログアウト", exact: true }),
  ).toHaveCount(0);
});
