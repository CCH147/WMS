const express = require('express');
const pool = require('../db/pool');
const { authenticateToken, requireAdmin } = require('../middleware/auth');

const router = express.Router();

router.get('/', authenticateToken, async (req, res) => {
  const result = await pool.query('SELECT id, name, status, updated_at FROM molds ORDER BY id');
  res.json(result.rows);
});

// Admin 手動釋放模具（模擬「這台機台的這一輪生產已完成，可以再被搶」）
router.patch('/:id/release', authenticateToken, requireAdmin, async (req, res) => {
  const result = await pool.query(
    `UPDATE molds SET status = 'Idle', updated_at = NOW() WHERE id = $1 RETURNING id, name, status`,
    [req.params.id]
  );
  if (result.rows.length === 0) return res.status(404).json({ error: '找不到該模具' });
  res.json(result.rows[0]);
});

module.exports = router;
