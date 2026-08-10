const express = require('express');
const pool = require('../db/pool');
const { authenticateToken, requireAdmin } = require('../middleware/auth');

const router = express.Router();

/**
 * 發起生產工單
 *
 * 併發防呆設計（Stage5 高並發衝突大魔王）：
 *   用 PostgreSQL 交易 + `SELECT ... FOR UPDATE` 對 molds 與 materials 這兩張表的相關列做
 *   「悲觀鎖」。當 3 條產線同時搶同一個模具/同一批材料時：
 *     - 第一個拿到鎖的交易先讀到 Idle / 庫存足夠 -> 扣料、佔用模具、COMMIT。
 *     - 其餘交易會被資料庫擋在 FOR UPDATE 那一行，直到第一個交易 COMMIT 釋放鎖，
 *       接著才讀到「已經是 In_Use / 庫存已經不夠」，於是被程式邏輯拒絕並 ROLLBACK。
 *   為什麼選悲觀鎖而不是「先扣、扣完發現變負的再回補」的樂觀鎖：
 *     - 模具狀態是 In_Use/Idle 這種「獨佔資源」，樂觀鎖的重試在這裡沒有意義
 *       （重試也只會再次搶輸，不像扣庫存數字可以重算），悲觀鎖用資料庫原生機制
 *       直接序列化這些請求最單純可靠，也不會有「A 讀到、B 讀到、兩個都改」的競態窗口。
 *   FOR UPDATE 的鎖定順序固定為「先鎖 mold，再鎖 material」，避免不同請求以相反順序
 *   鎖兩張表造成 deadlock。
 */
router.post('/order', authenticateToken, async (req, res) => {
  const { productId, quantity, workerTag } = req.body || {};
  const qty = Number(quantity);
  const userId = req.user.id;

  if (!productId || !Number.isInteger(qty) || qty <= 0) {
    return res.status(400).json({ error: '請提供有效的 productId 與正整數 quantity' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const bomRes = await client.query(
      `SELECT b.material_id, b.mold_id, b.qty_required
       FROM bom b WHERE b.product_id = $1
       LIMIT 1`,
      [productId]
    );
    if (bomRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: '找不到此產品的 BOM 配方' });
    }
    const { material_id: materialId, mold_id: moldId, qty_required: qtyRequired } = bomRes.rows[0];
    const neededQty = qtyRequired * qty;

    // 1) 先鎖模具
    const moldRes = await client.query(
      'SELECT id, name, status FROM molds WHERE id = $1 FOR UPDATE',
      [moldId]
    );
    const mold = moldRes.rows[0];
    if (!mold) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: '找不到模具' });
    }
    if (mold.status === 'In_Use') {
      await client.query('ROLLBACK');
      await logAttempt({ productId, qty, status: 'REJECTED_MOLD_BUSY', message: `模具「${mold.name}」使用中`, userId, workerTag });
      console.warn(`[Production] REJECTED MOLD_IN_USE — product=${productId} mold=${mold.name} user=${req.user.username} worker=${workerTag || '-'}`);
      return res.status(409).json({ error: 'MOLD_IN_USE', message: `模具「${mold.name}」目前正被其他產線使用` });
    }

    // 2) 再鎖材料
    const matRes = await client.query(
      'SELECT id, name, quantity FROM materials WHERE id = $1 FOR UPDATE',
      [materialId]
    );
    const material = matRes.rows[0];
    if (!material) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: '找不到材料' });
    }
    if (material.quantity < neededQty) {
      await client.query('ROLLBACK');
      await logAttempt({ productId, qty, status: 'REJECTED_INSUFFICIENT_MATERIAL', message: `材料「${material.name}」庫存不足（需要 ${neededQty}，現有 ${material.quantity}）`, userId, workerTag });
      console.warn(`[Production] REJECTED INSUFFICIENT_MATERIAL — product=${productId} material=${material.name} needed=${neededQty} available=${material.quantity} user=${req.user.username} worker=${workerTag || '-'}`);
      return res.status(409).json({ error: 'INSUFFICIENT_MATERIAL', message: `材料「${material.name}」庫存不足` });
    }

    // 3) 通過檢查：扣料、佔用模具、增加產品庫存
    await client.query('UPDATE materials SET quantity = quantity - $1, updated_at = NOW() WHERE id = $2', [neededQty, materialId]);
    await client.query(`UPDATE molds SET status = 'In_Use', updated_at = NOW() WHERE id = $1`, [moldId]);
    const prodRes = await client.query(
      'UPDATE products SET quantity = quantity + $1 WHERE id = $2 RETURNING id, name, quantity',
      [qty, productId]
    );

    await client.query(
      `INSERT INTO production_logs (product_id, quantity, status, message, requested_by, worker_tag)
       VALUES ($1, $2, 'SUCCESS', '生產成功，材料已扣減、模具已佔用', $3, $4)`,
      [productId, qty, userId, workerTag || null]
    );

    await client.query('COMMIT');
    console.log(`[Production] SUCCESS — product=${productId} qty=${qty} mold=${mold.name} material=${material.name}(-${neededQty}) user=${req.user.username} worker=${workerTag || '-'}`);

    // 模擬機台生產週期：N 秒後自動釋放模具，讓下一張工單可以排入
    const cycleMs = Number(process.env.PRODUCTION_CYCLE_MS || 5000);
    setTimeout(() => {
      pool.query(`UPDATE molds SET status = 'Idle', updated_at = NOW() WHERE id = $1`, [moldId])
        .catch((e) => console.error('[auto-release mold]', e));
    }, cycleMs);

    res.status(201).json({
      success: true,
      product: prodRes.rows[0],
      materialDeducted: { id: material.id, name: material.name, deducted: neededQty },
      mold: { id: mold.id, name: mold.name, status: 'In_Use' },
    });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('[POST /production/order]', err);
    // CHECK constraint (quantity < 0) 被資料庫擋下的情況
    if (err.code === '23514') {
      return res.status(409).json({ error: '資料庫防呆擋下：庫存不可為負數' });
    }
    res.status(500).json({ error: '伺服器錯誤' });
  } finally {
    client.release();
  }
});

// Admin 專用：全廠生產流水帳
router.get('/logs', authenticateToken, requireAdmin, async (req, res) => {
  const result = await pool.query(
    `SELECT l.id, l.quantity, l.status, l.message, l.worker_tag, l.created_at,
            p.name AS product_name, u.username AS requested_by
     FROM production_logs l
     LEFT JOIN products p ON p.id = l.product_id
     LEFT JOIN users u ON u.id = l.requested_by
     ORDER BY l.created_at DESC
     LIMIT 200`
  );
  res.json(result.rows);
});

async function logAttempt({ productId, qty, status, message, userId, workerTag }) {
  try {
    await pool.query(
      `INSERT INTO production_logs (product_id, quantity, status, message, requested_by, worker_tag)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [productId, qty, status, message, userId, workerTag || null]
    );
  } catch (e) {
    console.error('[logAttempt]', e);
  }
}

module.exports = router;
