/**
 * Seed script
 *
 * 核心挑戰的實作方式：
 * 「新人新增的材料與模具必須具備通用性，透過動態排列組合，最終系統必須能支援並產出至少 16 種不同的產品。」
 *
 * 設計決策與理由（為什麼採用這個做法，而不是把 16 個產品寫死）：
 *   - 題目給的 4 個固定產品其實就是 2 材料 × 2 模具 的排列組合：
 *       鋼管   = 鋼鐵 + 長管塑型模具
 *       塑膠管 = 塑膠 + 長管塑型模具
 *       鐵水壺 = 鋼鐵 + 水壺模具
 *       水壺   = 塑膠 + 水壺模具
 *   - 所以只要材料與模具各自擴充到 4 種（2 固定 + 2 新增），
 *     笛卡兒積 4×4 = 16，就自然長出 16 種產品，完全不用手寫 16 條規則。
 *   - 這也是「通用性」的具體定義：任何材料放進任何模具都應該產生一個合法產品，
 *     而不是新增的材料/模具只能配特定夥伴。
 *   - 之所以接受這個做法而不是讓 AI 自己掰產品名稱清單，是因為排列組合的方式可以在
 *     「之後又新增第 5 種材料」時自動多出 4 個新產品，不用回頭改程式碼——這比寫死清單更符合
 *     「可維護」的工程要求。
 */
require('dotenv').config();
const bcrypt = require('bcryptjs');
const pool = require('./pool');

const BASE_MATERIALS = ['鋼鐵', '塑膠'];
// 新人自選新增至少 2 項材料（此處示範新增 2 項，具通用性、可被任何模具使用）
const EXTRA_MATERIALS = ['橡膠', '鋁合金'];

const BASE_MOLDS = ['長管塑型模具', '水壺模具'];
// 新人自選新增至少 2 項模具
const EXTRA_MOLDS = ['板材沖壓模具', '齒輪成型模具'];

// 固定產品名稱對照表（只用來讓「基礎 2x2 組合」維持題目指定的產品名稱，
// 其餘 12 種組合則用「材料+模具」自動命名）
const FIXED_NAME_MAP = {
  '鋼鐵|長管塑型模具': '鋼管',
  '塑膠|長管塑型模具': '塑膠管',
  '鋼鐵|水壺模具': '鐵水壺',
  '塑膠|水壺模具': '水壺',
};

function productName(materialName, moldName) {
  const key = `${materialName}|${moldName}`;
  return FIXED_NAME_MAP[key] || `${materialName}製${moldName.replace('模具', '成品')}`;
}

async function seed() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // --- 使用者 ---
    const adminHash = await bcrypt.hash(process.env.SEED_ADMIN_PASSWORD || 'Admin@12345', 10);
    const userHash = await bcrypt.hash(process.env.SEED_USER_PASSWORD || 'User@12345', 10);
    await client.query(
      `INSERT INTO users (username, password_hash, role) VALUES
         ('admin', $1, 'Admin'),
         ('worker1', $2, 'User')
       ON CONFLICT (username) DO NOTHING`,
      [adminHash, userHash]
    );

    // --- 材料 ---
    const allMaterials = [...BASE_MATERIALS, ...EXTRA_MATERIALS];
    const materialIds = {};
    for (const name of allMaterials) {
      const res = await client.query(
        `INSERT INTO materials (name, quantity) VALUES ($1, $2)
         ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name
         RETURNING id`,
        [name, 500] // 每種材料預設庫存 500，方便測試
      );
      materialIds[name] = res.rows[0].id;
    }

    // --- 模具 ---
    const allMolds = [...BASE_MOLDS, ...EXTRA_MOLDS];
    const moldIds = {};
    for (const name of allMolds) {
      const res = await client.query(
        `INSERT INTO molds (name, status) VALUES ($1, 'Idle')
         ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name
         RETURNING id`,
        [name]
      );
      moldIds[name] = res.rows[0].id;
    }

    // --- 產品 + BOM：4材料 x 4模具 = 16 種組合，自動生成 ---
    let count = 0;
    for (const materialName of allMaterials) {
      for (const moldName of allMolds) {
        const name = productName(materialName, moldName);
        const materialId = materialIds[materialName];
        const moldId = moldIds[moldName];

        const prodRes = await client.query(
          `INSERT INTO products (name, quantity, material_id, mold_id) VALUES ($1, 0, $2, $3)
           ON CONFLICT (material_id, mold_id) DO UPDATE SET name = EXCLUDED.name
           RETURNING id`,
          [name, materialId, moldId]
        );
        const productId = prodRes.rows[0].id;

        await client.query(
          `INSERT INTO bom (product_id, material_id, mold_id, qty_required)
           VALUES ($1, $2, $3, 5)
           ON CONFLICT (product_id, material_id, mold_id) DO NOTHING`,
          [productId, materialId, moldId]
        );
        count++;
      }
    }

    await client.query('COMMIT');
    console.log(`[Seed] 完成。材料 ${allMaterials.length} 種、模具 ${allMolds.length} 種、產品 ${count} 種 (應為 16 種)。`);
    console.log('[Seed] 帳號：admin / worker1（密碼見 .env 的 SEED_ADMIN_PASSWORD / SEED_USER_PASSWORD，未設定則用預設值，正式環境請務必修改）。');
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('[Seed] 失敗:', err);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

seed();
