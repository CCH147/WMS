require('dotenv').config();
const express = require('express');
const cors = require('cors');
const morgan = require('morgan');

const authRoutes = require('./routes/auth');
const materialRoutes = require('./routes/materials');
const moldRoutes = require('./routes/molds');
const productRoutes = require('./routes/products');
const productionRoutes = require('./routes/production');

const app = express();
app.use(cors());
app.use(express.json());

// 請求記錄中介層：每個進來的 API 請求都會即時印一行 log
// （方法 / 路徑 / 狀態碼 / 耗時），debug 時不用每次都去查資料庫才知道有沒有打到後端。
// 格式範例：POST /api/production/order 409 12.345 ms - 58
app.use(morgan('tiny'));

app.get('/health', (req, res) => res.json({ ok: true }));

app.use('/api/auth', authRoutes);
app.use('/api/materials', materialRoutes);
app.use('/api/molds', moldRoutes);
app.use('/api/products', productRoutes);
app.use('/api/production', productionRoutes);

app.use((req, res) => res.status(404).json({ error: 'Not Found' }));

// 集中錯誤處理，避免未預期例外洩漏堆疊資訊給前端
app.use((err, req, res, next) => {
  console.error('[Unhandled]', err);
  res.status(500).json({ error: '伺服器錯誤' });
});

const PORT = process.env.PORT || 4000;
app.listen(PORT, () => {
  console.log(`[Server] WMS+MES backend listening on port ${PORT}`);
});
