import { chromium } from "playwright";
import assert from "node:assert/strict";
const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({
    viewport: { width: 1280, height: 850 },
  });
  page.on("pageerror", (e) => console.log(e.message));
  page.on("response", (r) => {
    if (r.status() >= 400) console.log(r.url(), r.status());
  });
  await page.goto(process.env.CHAT_URL || "http://127.0.0.1:8080");
  await page.locator("strong").waitFor();
  await page.screenshot({ path: "../target/start.png" });
  const ask = async (text) => {
    await page.locator("textarea").fill(text);
    await page.getByLabel("Send question").click();
    await page.locator("article").last().locator("details").first().waitFor();
    await page.locator("article").last().locator("summary").first().click();
    await page.locator(".step").first().waitFor();
    await page.locator("article .answer").last().waitFor({ timeout: 90000 });
    const result = await page.locator("article .answer").last().innerText();
    console.log(result.slice(0, 650));
    return result;
  };
  const support = await ask(
    "For each queue, what percentage of chats received their first human reply within five minutes? Show met and total counts. Count unanswered chats as misses.",
  );
  for (const [name, met] of Object.entries({
    Returns: 240,
    Payments: 270,
    Orders: 285,
    Delivery: 255,
  }))
    assert.ok(
      support
        .split("\n")
        .some((line) => line.includes(name) && line.includes(String(met))),
    );
  await page.getByText("Save question", { exact: true }).click();
  await page.getByText("Question saved").waitFor();
  await page
    .locator("input[type=file]")
    .setInputFiles("../target/ecommerce.db");
  const connected = page.getByText("Connected ecommerce.db");
  const separate = page.getByRole("button", { name: "Add as separate database" });
  await connected.or(separate).first().waitFor();
  if (await separate.isVisible()) await separate.click();
  await connected.waitFor();
  await page.getByText("Schema", { exact: true }).first().click();
  await page.getByText("unit_price_inr", { exact: false }).first().waitFor();
  await page.getByText("Close", { exact: true }).click();
  const sales = await ask(
    "For each product category show total revenue in INR from paid purchases only, using units times unit price. Ignore cancellations.",
  );
  assert.match(sales.replaceAll(",", ""), /Audio.*2500/i);
  assert.match(sales.replaceAll(",", ""), /Books.*1200/i);
  await page.reload();
  await page.locator(".answer").first().waitFor();
  await page.getByLabel("Dataset", { exact: true }).selectOption("support");
  await page
    .locator("aside button")
    .filter({ has: page.locator(".lucide-message-square") })
    .first()
    .click();
  await page.locator(".answer").first().waitFor();
  assert.equal(await page.locator(".answer").first().innerText(), support);
  console.log("Restored support answer");
} finally {
  await browser.close();
}
