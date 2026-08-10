// @ts-check
const { test, expect, request } = require('@playwright/test');

// Stage5：高並發衝突大魔王
//
// 為什麼用 Playwright 的 APIRequestContext 直接打 API，而不是像 Stage4 一樣操作瀏覽器 UI：
//   這裡要驗證的是「後端/資料庫的鎖定機制」對不對，不是「UI 畫面反應快不快」。
//   如果透過 3 個瀏覽器分頁去點按鈕，請求送出的時間點會被畫面渲染、事件迴圈排程等雜訊干擾，
//   很難真正做到「同一毫秒同時發送」。改用 3 個獨立的 APIRequestContext（模擬 3 個獨立
//   Worker 腳本）搭配 Promise.all 平行送出請求，才能把「網路/瀏覽器時序」這個變數排除，
//   讓測試真正驗證的是資料庫悲觀鎖本身，而不是巧合地錯開了時間才「看起來」正確。

const API_BASE = process.env.E2E_API_BASE || 'http://localhost:4000';
const WORKER_USER = process.env.E2E_USERNAME || 'worker1';
const WORKER_PASS = process.env.E2E_PASSWORD || 'User@12345';
const TARGET_PRODUCT_NAME = process.env.E2E_PRODUCT || '鋼管';
const TARGET_MATERIAL_NAME = '鋼鐵';
const ORDER_QTY = 2;

async function loginAndGetToken(apiContext) {
  const res = await apiContext.post('/api/auth/login', {
    data: { username: WORKER_USER, password: WORKER_PASS },
  });
  expect(res.ok()).toBeTruthy();
  const body = await res.json();
  return body.token;
}

test('3條產線同時搶同一個模具與材料，只有1條能成功，其餘應被拒絕且庫存不錯亂', async () => {
  // 用一個未登入的 context 先查出目標產品/材料的 id 與生產前的基準值
  const anon = await request.newContext({ baseURL: API_BASE });
  const bootstrapToken = await loginAndGetToken(anon);

  const productsRes = await anon.get('/api/products', {
    headers: { Authorization: `Bearer ${bootstrapToken}` },
  });
  const products = await productsRes.json();
  const targetProduct = products.find((p) => p.name === TARGET_PRODUCT_NAME);
  expect(targetProduct, `找不到產品「${TARGET_PRODUCT_NAME}」`).toBeTruthy();

  const materialsRes = await anon.get('/api/materials', {
    headers: { Authorization: `Bearer ${bootstrapToken}` },
  });
  const materials = await materialsRes.json();
  const targetMaterial = materials.find((m) => m.name === TARGET_MATERIAL_NAME);
  expect(targetMaterial, `找不到材料「${TARGET_MATERIAL_NAME}」`).toBeTruthy();
  const materialQtyBefore = targetMaterial.quantity;

  await anon.dispose();

  // 建立 3 個獨立的「產線 Worker」context，各自登入拿自己的 token
  const workerTags = ['line-A', 'line-B', 'line-C'];
  const workerContexts = await Promise.all(
    workerTags.map(() => request.newContext({ baseURL: API_BASE }))
  );
  const tokens = await Promise.all(workerContexts.map((ctx) => loginAndGetToken(ctx)));

  // 關鍵：Promise.all 讓 3 個請求「幾乎同時」送出，不等前一個回應
  const responses = await Promise.all(
    workerContexts.map((ctx, i) =>
      ctx.post('/api/production/order', {
        headers: { Authorization: `Bearer ${tokens[i]}` },
        data: { productId: targetProduct.id, quantity: ORDER_QTY, workerTag: workerTags[i] },
      })
    )
  );

  const statuses = responses.map((r) => r.status());
  const bodies = await Promise.all(responses.map((r) => r.json()));

  const successCount = statuses.filter((s) => s === 201).length;
  const rejectedCount = statuses.filter((s) => s === 409).length;

  // 核心斷言：3 條產線搶 1 個模具，有且只有 1 條會成功
  expect(successCount, `回應內容: ${JSON.stringify(bodies)}`).toBe(1);
  expect(rejectedCount).toBe(2);

  // 被拒絕的原因應該是模具使用中（不應該是材料不足，因為 seed 給了充足的庫存）
  const rejectedBodies = bodies.filter((_, i) => statuses[i] === 409);
  for (const b of rejectedBodies) {
    expect(b.error).toBe('MOLD_IN_USE');
  }

  // 驗證庫存數據沒有因為多個腳本同時狂刷而錯亂：
  // 材料只應該被扣減「1 次」份量，不是 0 次也不是 2~3 次
  const afterCtx = await request.newContext({ baseURL: API_BASE });
  const afterToken = await loginAndGetToken(afterCtx);

  const materialsAfterRes = await afterCtx.get('/api/materials', {
    headers: { Authorization: `Bearer ${afterToken}` },
  });
  const materialsAfter = await materialsAfterRes.json();
  const materialAfter = materialsAfter.find((m) => m.name === TARGET_MATERIAL_NAME);

  const bomRes = await afterCtx.get('/api/products', { headers: { Authorization: `Bearer ${afterToken}` } });
  expect(bomRes.ok()).toBeTruthy();

  // qty_required 在 seed.js 中固定為 5，所以預期扣減 5 * ORDER_QTY
  const expectedDeduction = 5 * ORDER_QTY;
  expect(materialAfter.quantity).toBe(materialQtyBefore - expectedDeduction);
  expect(materialAfter.quantity).toBeGreaterThanOrEqual(0); // 資料庫 CHECK(quantity>=0) 的最後防線也不該被打破

  const moldsRes = await afterCtx.get('/api/molds', { headers: { Authorization: `Bearer ${afterToken}` } });
  const molds = await moldsRes.json();
  const targetMold = molds.find((m) => m.name === '長管塑型模具');
  expect(targetMold.status).toBe('In_Use'); // 生產週期還沒結束，應維持佔用

  await afterCtx.dispose();
  await Promise.all(workerContexts.map((ctx) => ctx.dispose()));
});
