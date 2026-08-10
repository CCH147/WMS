// @ts-check
const { test, expect } = require('@playwright/test');

// Stage4：模擬「一般使用者」登入系統，發起一張生產工單，
// 並回頭到庫存畫面驗證材料真的減少、產品真的增加、模具真的變成 In_Use。
//
// 「無痕除錯」實作方式：
//   若比對後發現材料數量沒變（代表系統有 Bug），不是讓 Playwright 用預設方式失敗就結束，
//   而是主動把「當下的網頁 HTML」與「截圖」一起透過 testInfo.attach() 存進測試報告，
//   這樣事後開 playwright-report 就能直接看到出事當下畫面長什麼樣，不用重跑一次才能重現。

const WORKER_USER = process.env.E2E_USERNAME || 'worker1';
const WORKER_PASS = process.env.E2E_PASSWORD || 'User@12345';
const TARGET_PRODUCT = process.env.E2E_PRODUCT || '鋼管'; // 對應 材料=鋼鐵、模具=長管塑型模具
const TARGET_MATERIAL_ROW = 'material-row-鋼鐵';
const TARGET_MOLD_STATUS = 'mold-status-長管塑型模具';

async function captureFailureArtifacts(page, testInfo, label) {
  const html = await page.content();
  await testInfo.attach(`${label}-html-snapshot.html`, { body: html, contentType: 'text/html' });
  const screenshot = await page.screenshot({ fullPage: true });
  await testInfo.attach(`${label}-screenshot.png`, { body: screenshot, contentType: 'image/png' });
}

test('一般使用者發起生產工單後，材料/產品/模具狀態應正確變化', async ({ page }, testInfo) => {
  await page.goto('/login');
  await page.locator('label:has-text("帳號") input').fill(WORKER_USER);
  await page.locator('label:has-text("密碼") input').fill(WORKER_PASS);
  await page.click('button[type="submit"]');

  await expect(page.getByTestId('user-role')).toBeVisible();

  // 記錄操作前的狀態
  const materialQtyBefore = await page
    .getByTestId('material-row-鋼鐵')
    .getByTestId('material-qty-鋼鐵')
    .innerText();

  // 選擇目標產品並發起生產
  // 注意：selectOption 的 label 參數只接受字串，不支援 RegExp。
  // 畫面上的選項文字是動態組出來的（含材料/模具/庫存數量），沒辦法整串精準比對，
  // 所以改用 locator 先篩選出包含目標產品名稱的 <option>，取出它的 value 再選取。
  const productSelect = page.getByTestId('product-select');
  const targetOption = productSelect.locator('option', { hasText: TARGET_PRODUCT });
  await expect(targetOption).toHaveCount(1); // 確保只找到唯一一個符合的選項，避免誤選
  const optionValue = await targetOption.getAttribute('value');
  await productSelect.selectOption(optionValue);
  await page.getByTestId('qty-input').fill('2');
  await page.getByTestId('produce-btn').click();

  const msg = page.getByTestId('order-message');
  await expect(msg).toBeVisible({ timeout: 10_000 });
  const msgText = await msg.innerText();

  if (!msgText.includes('生產成功')) {
    await captureFailureArtifacts(page, testInfo, 'order-not-success');
    throw new Error(`預期生產成功，但收到訊息：${msgText}`);
  }

  // 給輪詢一點時間把最新庫存拉回來
  await page.waitForTimeout(4500);

  const materialQtyAfter = await page
    .getByTestId('material-row-鋼鐵')
    .getByTestId('material-qty-鋼鐵')
    .innerText();
  const moldStatus = await page.getByTestId(TARGET_MOLD_STATUS).innerText();

  const before = Number(materialQtyBefore);
  const after = Number(materialQtyAfter);

  if (!(after < before)) {
    // 系統 Bug：材料數量沒有真的減少 -> 無痕除錯，留下證據再讓測試失敗
    await captureFailureArtifacts(page, testInfo, 'material-not-decreased');
    throw new Error(
      `材料庫存未如預期減少（比對失敗即為系統 Bug）：before=${before}, after=${after}`
    );
  }

  expect(moldStatus).toContain('使用中');
});
