const jwt = require('jsonwebtoken');

// Stage1「多角色權限」：所有需要登入的路由先過 authenticateToken，
// 需要 Admin 專屬功能的路由再疊加 requireAdmin。
// 這樣「一般使用者只能查看庫存、發起生產」「管理員才能新增/修改/查全廠流水帳」
// 這條規則就是後端強制的，不是只靠前端隱藏按鈕（前端隱藏只是體驗優化，防呆要在後端）。

function authenticateToken(req, res, next) {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];
  if (!token) {
    return res.status(401).json({ error: '未登入或缺少 Token' });
  }
  jwt.verify(token, process.env.JWT_SECRET, (err, payload) => {
    if (err) {
      return res.status(403).json({ error: 'Token 無效或已過期' });
    }
    req.user = payload; // { id, username, role }
    next();
  });
}

function requireAdmin(req, res, next) {
  if (!req.user || req.user.role !== 'Admin') {
    return res.status(403).json({ error: '此操作僅限管理員 (Admin)' });
  }
  next();
}

module.exports = { authenticateToken, requireAdmin };
