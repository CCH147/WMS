const express = require('express');
const pool = require('../db/pool');
const { authenticateToken } = require('../middleware/auth');

const router = express.Router();

router.get('/', authenticateToken, async (req, res) => {
  const result = await pool.query(
    `SELECT p.id, p.name, p.quantity, m.name AS material_name, mo.name AS mold_name
     FROM products p
     JOIN materials m ON m.id = p.material_id
     JOIN molds mo ON mo.id = p.mold_id
     ORDER BY p.id`
  );
  res.json(result.rows);
});

module.exports = router;
