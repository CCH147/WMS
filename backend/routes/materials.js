const express = require('express');
const pool = require('../db/pool');
const { authenticateToken, requireAdmin } = require('../middleware/auth');

const router = express.Router();

// 一般使用者、Admin 皆可查看庫存
router.get('/', authenticateToken, async (req, res) => {
  const result = await pool.query('SELECT id, name, quantity, updated_at FROM materials ORDER BY id');
  res.json(result.rows);
});

// 僅 Admin：新增材料
router.post('/', authenticateToken, requireAdmin, async (req, res) => {
  const { name, quantity } = req.body || {};
  if (!name || typeof name !== 'string') {
    return res.status(400).json({ error: '材料名稱必填' });
  }
  const qty = Number.isFinite(Number(quantity)) ? Number(quantity) : 0;
  if (qty < 0) {
    return res.status(400).json({ error: '庫存數量不可為負數' });
  }
  try {
    const result = await pool.query(
      'INSERT INTO materials (name, quantity) VALUES ($1, $2) RETURNING id, name, quantity',
      [name, qty]
    );
    res.status(201).json(result.rows[0]);
  } catch (err) {
    if (err.code === '23505') {
      return res.status(409).json({ error: '此材料名稱已存在' });
    }
    console.error('[POST /materials]', err);
    res.status(500).json({ error: '伺服器錯誤' });
  }
});

// 僅 Admin：手動調整庫存數量（資料庫端 CHECK(quantity>=0) 是最後一道防線）
router.patch('/:id', authenticateToken, requireAdmin, async (req, res) => {
  const { quantity } = req.body || {};
  if (!Number.isFinite(Number(quantity)) || Number(quantity) < 0) {
    return res.status(400).json({ error: '庫存數量必須是不小於 0 的數字' });
  }
  try {
    const result = await pool.query(
      'UPDATE materials SET quantity = $1, updated_at = NOW() WHERE id = $2 RETURNING id, name, quantity',
      [Number(quantity), req.params.id]
    );
    if (result.rows.length === 0) return res.status(404).json({ error: '找不到該材料' });
    res.json(result.rows[0]);
  } catch (err) {
    // CHECK constraint 觸發時 Postgres 回傳 error code 23514
    if (err.code === '23514') {
      return res.status(400).json({ error: '庫存數量不可為負數（資料庫防呆擋下）' });
    }
    console.error('[PATCH /materials/:id]', err);
    res.status(500).json({ error: '伺服器錯誤' });
  }
});

module.exports = router;
