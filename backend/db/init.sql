-- WMS+MES 廠內智能生產與倉儲系統
-- Stage1: 資料庫 Schema
-- 設計理由：
--   1. molds.status 用 ENUM 而非字串，資料庫層面就防呆，不合法值直接被 Postgres 拒絕寫入。
--   2. materials.quantity 用 CHECK (quantity >= 0)，就算應用層邏輯漏寫防呆，資料庫也不會讓庫存變負數。
--   3. bom 表把 (product, material, mold) 三者關聯起來，Stage2 的「自動領料」邏輯只要查這張表
--      就知道生產某產品要扣哪個材料、佔用哪個模具，不用把配方寫死在程式碼裡。
--   4. products 額外記錄 material_id / mold_id，是為了支援 Stage 核心挑戰：
--      新增的材料/模具必須具備「通用性」——用 (material × mold) 的排列組合自動生成產品，
--      而不是每種產品都要工程師手動寫一組邏輯。詳見 seed.js 的 generateProducts()。

CREATE TYPE mold_status AS ENUM ('Idle', 'In_Use');
CREATE TYPE user_role AS ENUM ('Admin', 'User');

CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  username VARCHAR(50) UNIQUE NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  role user_role NOT NULL DEFAULT 'User',
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS materials (
  id SERIAL PRIMARY KEY,
  name VARCHAR(100) UNIQUE NOT NULL,
  quantity INT NOT NULL DEFAULT 0 CHECK (quantity >= 0),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS molds (
  id SERIAL PRIMARY KEY,
  name VARCHAR(100) UNIQUE NOT NULL,
  status mold_status NOT NULL DEFAULT 'Idle',
  updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS products (
  id SERIAL PRIMARY KEY,
  name VARCHAR(150) UNIQUE NOT NULL,
  quantity INT NOT NULL DEFAULT 0 CHECK (quantity >= 0),
  material_id INT NOT NULL REFERENCES materials(id),
  mold_id INT NOT NULL REFERENCES molds(id),
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  UNIQUE(material_id, mold_id)
);

-- Stage2: BOM (Bill of Materials)
-- 定義「生產某個產品需要哪些材料各幾個，以及使用哪一個模具」
CREATE TABLE IF NOT EXISTS bom (
  id SERIAL PRIMARY KEY,
  product_id INT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  material_id INT NOT NULL REFERENCES materials(id),
  mold_id INT NOT NULL REFERENCES molds(id),
  qty_required INT NOT NULL DEFAULT 5 CHECK (qty_required > 0),
  UNIQUE(product_id, material_id, mold_id)
);

-- 生產紀錄／全廠流水帳 -> 給 Admin 查看，也是 Stage5 併發測試驗證用的稽核軌跡
CREATE TABLE IF NOT EXISTS production_logs (
  id SERIAL PRIMARY KEY,
  product_id INT REFERENCES products(id),
  quantity INT NOT NULL,
  status VARCHAR(30) NOT NULL, -- SUCCESS / REJECTED_MOLD_BUSY / REJECTED_INSUFFICIENT_MATERIAL / ERROR
  message TEXT,
  requested_by INT REFERENCES users(id),
  worker_tag VARCHAR(50), -- Stage5 用來標示是哪一條「產線 Worker」發出的請求
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_logs_created_at ON production_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_bom_product ON bom(product_id);
