# WMS+MES 廠內智能生產與倉儲系統


## 目錄

1. [系統概述](#1-系統概述)
2. [系統架構圖](#2-系統架構圖)
3. [資料庫 ER 圖與設計](#3-資料庫-er-圖與設計)
4. [關鍵流程圖](#4-關鍵流程圖)
5. [API 規劃](#5-api-規劃)
6. [設計概念與決策理由](#6-設計概念與決策理由)
7. [測試策略](#7-測試策略)

---

## 1. 系統概述

一套廠內用的「倉儲 + 生產」管理系統：一般使用者可以查看材料/模具/產品庫存，並在網頁上
發起生產工單；系統自動查詢配方（BOM）、檢查資源可用性、扣減材料、佔用模具、增加產品庫存。
管理員額外擁有新增材料、調整庫存、釋放模具、查看全廠生產流水帳的權限。

**技術棧**：React (Vite) + Node.js/Express + PostgreSQL，透過 Docker Compose 容器化部署，
並以 Playwright 撰寫 E2E 自動化測試（含高併發壓力測試）。

---

## 2. 系統架構圖

### 2.1 整體容器架構（Docker 化）

```mermaid
graph TB
    subgraph Client["使用者端"]
        Browser["瀏覽器<br/>React SPA 執行環境"]
    end

    subgraph DockerHost["Docker Host（docker-compose 管理的內部網路 internal）"]
        subgraph FrontendContainer["frontend 容器"]
            Nginx["Nginx<br/>服務靜態檔案 +
             /api 反向代理"]
        end

        subgraph BackendContainer["backend 容器"]
            Express["Express API Server<br/>Port 4000"]
            Auth["JWT 驗證中介層"]
            Routes["路由：auth / materials / molds 
            / products / production"]
        end

        subgraph DBContainer["db 容器（不對外開放 port，僅內部網路可見）"]
            Postgres[("PostgreSQL 16<br/>Port 5432")]
        end
    end

    Browser -- "HTTP :5173" --> Nginx
    Nginx -- "/api/* 反向代理" --> Express
    Express --> Auth --> Routes
    Routes -- "SQL（含 SELECT...FOR UPDATE 交易）" --> Postgres

    style DBContainer fill:#2c343c,color:#fff
    style DockerHost fill:#14181c,color:#fff,stroke:#8f9ba5
```

**架構重點 (stage3步驟C)**：
- 只有 `frontend`（80→5173）與 `backend`（4000）對外開放 port，`db` 只用 `expose`，
  外部網路連不到 PostgreSQL，即使是同一台主機上的其他程式也連不到。
- 前端不直接連資料庫，所有資料存取都必須經過 `backend` 的 API + 權限驗證，
  資料庫的存取邏輯完全集中在後端，方便稽核與維護。

### 2.2 後端內部分層架構

```mermaid
graph LR
    Req["HTTP 請求"] --> MW1["morgan<br/>請求記錄中介層"]
    MW1 --> MW2["express.json<br/>解析 body"]
    MW2 --> MW3["cors"]
    MW3 --> Route{"比對路由"}
    Route -->|"/api/auth"| A["auth.js<br/>登入、簽發JWT"]
    Route -->|"/api/materials"| B["materials.js"]
    Route -->|"/api/molds"| C["molds.js"]
    Route -->|"/api/products"| D["products.js"]
    Route -->|"/api/production"| E["production.js<br/>核心：交易+悲觀鎖"]
    B & C & D & E --> Auth["authenticateToken<br/>驗證JWT"]
    Auth -->|"Admin專屬"| Admin["requireAdmin"]
    Auth --> Pool["pg Pool<br/>資料庫連線池"]
    Admin --> Pool
    Pool --> DB[("PostgreSQL")]
```

---

## 3. 資料庫 ER 圖與設計

```mermaid
erDiagram
    USERS {
        int id PK
        varchar username UK
        varchar password_hash
        enum role "Admin | User"
    }
    MATERIALS {
        int id PK
        varchar name UK
        int quantity "CHECK >= 0"
    }
    MOLDS {
        int id PK
        varchar name UK
        enum status "Idle | In_Use"
    }
    PRODUCTS {
        int id PK
        varchar name UK
        int quantity "CHECK >= 0"
        int material_id FK
        int mold_id FK
    }
    BOM {
        int id PK
        int product_id FK
        int material_id FK
        int mold_id FK
        int qty_required "CHECK > 0"
    }
    PRODUCTION_LOGS {
        int id PK
        int product_id FK
        int quantity
        varchar status "SUCCESS|REJECTED_MOLD_BUSY|REJECTED_INSUFFICIENT_MATERIAL"
        text message
        int requested_by FK
        varchar worker_tag
        timestamp created_at
    }

    MATERIALS ||--o{ PRODUCTS : "用於生產"
    MOLDS ||--o{ PRODUCTS : "用於成型"
    PRODUCTS ||--o{ BOM : "配方定義"
    MATERIALS ||--o{ BOM : "配方引用"
    MOLDS ||--o{ BOM : "配方引用"
    USERS ||--o{ PRODUCTION_LOGS : "發起"
    PRODUCTS ||--o{ PRODUCTION_LOGS : "被生產"
```

**16 種產品的生成邏輯**（核心挑戰）：`PRODUCTS` 表用 `(material_id, mold_id)` 做
`UNIQUE` 約束，`seed.js` 對 4 種材料 × 4 種模具做笛卡兒積，自動 insert 出 16 筆
`products` + 對應的 16 筆 `bom`（詳見第 6 章）。

---

## 4. 關鍵流程圖

### 4.1 使用者登入流程（JWT 驗證）

```mermaid
sequenceDiagram
    participant U as 使用者
    participant F as 前端 React
    participant B as 後端 Express
    participant DB as PostgreSQL

    U->>F: 輸入帳號密碼，點擊登入
    F->>B: POST /api/auth/login {username, password}
    B->>DB: SELECT * FROM users WHERE username=$1
    DB-->>B: 回傳 user 列（含 password_hash）
    B->>B: bcrypt.compare(password, password_hash)
    alt 密碼正確
        B->>B: jwt.sign({id, username, role}, JWT_SECRET, 8h)
        B-->>F: 200 {token, user}
        F->>F: localStorage 儲存 token
        F-->>U: 導向 Dashboard
    else 密碼錯誤 / 帳號不存在
        B-->>F: 401 {error: "帳號或密碼錯誤"}
        F-->>U: 顯示錯誤訊息
    end
```

之後每一次 API 請求，前端都會在 `Authorization: Bearer <token>` header 帶上這個 token，
後端的 `authenticateToken` 中介層驗證通過才放行，角色是 `Admin` 的請求再過
`requireAdmin` 這一關。

### 4.2 單一產線發起生產工單（Stage2：自動領料邏輯）

```mermaid
flowchart TD
    Start(["使用者點擊「發起生產」"]) --> Req["POST /api/production/order<br/>{productId, quantity}"]
    Req --> Begin["BEGIN 交易"]
    Begin --> QueryBOM["查詢 BOM 表<br/>取得 material_id / mold_id / qty_required"]
    QueryBOM --> LockMold["SELECT molds FOR UPDATE<br/>（悲觀鎖：鎖住這一列模具）"]
    LockMold --> CheckMold{"模具狀態<br/>是 In_Use 嗎？"}
    CheckMold -->|是| RejectMold["ROLLBACK<br/>記錄log: REJECTED_MOLD_BUSY<br/>回傳 409 MOLD_IN_USE"]
    CheckMold -->|否 Idle| LockMat["SELECT materials FOR UPDATE<br/>（悲觀鎖：鎖住這一列材料）"]
    LockMat --> CheckMat{"庫存 ≥<br/>需求量 × 數量？"}
    CheckMat -->|否| RejectMat["ROLLBACK<br/>記錄log: REJECTED_INSUFFICIENT_MATERIAL<br/>回傳 409 INSUFFICIENT_MATERIAL"]
    CheckMat -->|是| Deduct["UPDATE materials 扣減庫存<br/>UPDATE molds SET status='In_Use'<br/>UPDATE products 增加庫存"]
    Deduct --> InsertLog["INSERT production_logs<br/>status=SUCCESS"]
    InsertLog --> Commit["COMMIT"]
    Commit --> Timer["setTimeout：<br/>N 秒後自動釋放模具為 Idle"]
    Timer --> Success(["回傳 201 生產成功"])
    RejectMold --> End(["結束"])
    RejectMat --> End
    Success --> End

    style RejectMold fill:#d9584f,color:#fff
    style RejectMat fill:#d9584f,color:#fff
    style Success fill:#4caf7d,color:#fff
```

### 4.3 三條產線併發搶同一模具/材料（Stage5：高並發衝突大魔王）

```mermaid
sequenceDiagram
    participant L1 as 產線A(Worker)
    participant L2 as 產線B(Worker)
    participant L3 as 產線C(Worker)
    participant API as 後端 API
    participant DB as PostgreSQL（模具/材料列）

    par 三條產線幾乎同時發送請求
        L1->>API: POST /production/order (productId=1)
        L2->>API: POST /production/order (productId=1)
        L3->>API: POST /production/order (productId=1)
    end

    API->>DB: [交易A] SELECT mold FOR UPDATE
    Note over DB: 交易A取得鎖，交易B/C的 FOR UPDATE 被阻塞、排隊等待
    API->>DB: [交易A] 檢查Idle → 扣材料 → 設為In_Use
    API->>DB: [交易A] COMMIT（釋放鎖）
    API-->>L1: 201 生產成功

    Note over DB: 交易A COMMIT後，交易B取得鎖，讀到最新狀態 = In_Use
    API->>DB: [交易B] SELECT mold FOR UPDATE → 讀到 In_Use
    API->>DB: [交易B] ROLLBACK
    API-->>L2: 409 MOLD_IN_USE

    Note over DB: 交易C同樣讀到 In_Use
    API->>DB: [交易C] SELECT mold FOR UPDATE → 讀到 In_Use
    API->>DB: [交易C] ROLLBACK
    API-->>L3: 409 MOLD_IN_USE
```

**為什麼結果保證只有 1 條成功**：`SELECT ... FOR UPDATE` 讓 PostgreSQL 把「讀取該列 + 後續修改」
這整段變成原子操作。交易 A 拿到鎖之後，交易 B、C 的同一句 `SELECT FOR UPDATE`
會被資料庫**擋住、排隊等待**，不會讀到「舊的 Idle 狀態」。等交易 A `COMMIT`
真正把資料寫進去、鎖釋放，B、C 才被放行讀取，這時讀到的已經是最新的 `In_Use`，
於是正確地被拒絕。整個過程材料只會被扣一次，不會發生「三個交易都以為自己搶到、
各自扣一次庫存」的錯亂。

---

## 5. API 規劃

Base URL：`http://localhost:4000/api`（透過前端 Nginx 也可用 `/api` 相對路徑存取）

所有需要登入的 API 都要帶 `Authorization: Bearer <token>`；標示「Admin」的 API
額外要求 token 內的 `role` 是 `Admin`，否則回傳 `403`。

### 5.1 認證

| Method | Path | 權限 | Request Body | 成功回應 | 失敗情境 |
|---|---|---|---|---|---|
| POST | `/auth/login` | 公開 | `{ username, password }` | `200 { token, user: {id, username, role} }` | `400` 缺欄位／`401` 帳密錯誤 |

### 5.2 材料 Materials

| Method | Path | 權限 | Request Body | 成功回應 | 失敗情境 |
|---|---|---|---|---|---|
| GET | `/materials` | 已登入 | - | `200 [{id, name, quantity, updated_at}]` | `401` 未登入 |
| POST | `/materials` | **Admin** | `{ name, quantity }` | `201 {id, name, quantity}` | `400` 參數錯誤／`403` 非Admin／`409` 名稱重複 |
| PATCH | `/materials/:id` | **Admin** | `{ quantity }` | `200 {id, name, quantity}` | `400` 負數／`404` 找不到／`403` 非Admin |

### 5.3 模具 Molds

| Method | Path | 權限 | Request Body | 成功回應 | 失敗情境 |
|---|---|---|---|---|---|
| GET | `/molds` | 已登入 | - | `200 [{id, name, status, updated_at}]` | `401` 未登入 |
| PATCH | `/molds/:id/release` | **Admin** | - | `200 {id, name, status:'Idle'}` | `404` 找不到／`403` 非Admin |

### 5.4 產品 Products

| Method | Path | 權限 | Request Body | 成功回應 | 失敗情境 |
|---|---|---|---|---|---|
| GET | `/products` | 已登入 | - | `200 [{id, name, quantity, material_name, mold_name}]` | `401` 未登入 |

### 5.5 生產工單（核心）

| Method | Path | 權限 | Request Body | 成功回應 | 失敗情境 |
|---|---|---|---|---|---|
| POST | `/production/order` | 已登入 | `{ productId, quantity, workerTag? }` | `201 { success:true, product, materialDeducted, mold }` | `400` 參數錯誤／`404` 找不到BOM／`409 MOLD_IN_USE`／`409 INSUFFICIENT_MATERIAL` |
| GET | `/production/logs` | **Admin** | - | `200 [{id, product_name, quantity, status, message, worker_tag, requested_by, created_at}]`（最新200筆） | `403` 非Admin |

### 5.6 統一錯誤格式

所有失敗回應都採用同一種格式，前端可以直接讀 `error` 或 `message` 欄位顯示：

```json
{ "error": "MOLD_IN_USE", "message": "模具「長管塑型模具」目前正被其他產線使用" }
```

---

## 6. 設計概念與決策理由

### 6.1 為什麼資料庫要有 `CHECK` / `ENUM`，不是只靠後端擋

後端程式碼一定有漏寫防呆邏輯的風險（人為疏忽、未來改動時漏改）。資料庫是最後一道防線：
即使 API 層邏輯有漏洞，`CHECK (quantity >= 0)` 與 `ENUM('Idle','In_Use')` 也不可能讓
負數庫存或非法狀態字串寫入。成本是一行 SQL constraint，但能杜絕整類 bug，這是防禦式設計
「不要只信任單一層」的基本原則。

### 6.2 為什麼 16 種產品用「材料 × 模具」排列組合生成，而不是寫死清單

任務書要求「新增的材料與模具必須具備通用性」。用笛卡兒積（4材料 × 4模具 = 16）而非手寫
16 條規則，好處是：以後再新增第 5 種材料，系統會自動多出 4 個新產品，不用回頭改程式碼，
真正符合「通用性」的定義，也比手寫清單更不容易在擴充時漏改或打錯字。

### 6.3 為什麼用悲觀鎖（`SELECT...FOR UPDATE`）而不是樂觀鎖

模具是「獨佔資源」（同一時間只能一條產線用），樂觀鎖「先讀、算完再比對版本號重試」在這裡
沒有意義——重試也只會再搶輸一次，不像數字型欄位可以重算後成功寫入。悲觀鎖讓 PostgreSQL
原生地把並發請求序列化處理，邏輯最單純、最不容易漏掉邊界情況。鎖定順序固定「先鎖模具、
再鎖材料」，避免不同請求以相反順序鎖兩張表造成 deadlock。

### 6.4 為什麼資料庫不對外開放 port（Stage3步驟C「資料庫隱形」）

`docker-compose.yml` 的 `db` 服務只用 `expose`（容器間內部可見），沒有 `ports`（對外開放）。
只有 `backend` 因為在同一個 docker network，才能用 service name `db` 連進去；本機或外部
網路即使掃 port 也連不到 5432。這是「最小權限原則」的實踐——資料庫不需要被任何非 backend
的東西直接連線，就不該開放。

### 6.5 為什麼權限檢查放在後端，前端只是「體驗優化」

`Dashboard.jsx` 依角色隱藏 Admin 按鈕，純粹是 UX——**真正擋住非法操作的是後端**的
`authenticateToken` + `requireAdmin` 中介層。前端隱藏的按鈕理論上使用者還是能繞過（改
localStorage、直接打 API），如果權限只靠前端隱藏，等於沒有防護，所以每個 Admin 專屬的
API endpoint 都必須自己再驗證一次角色。

### 6.6 為什麼 Stage5 的併發測試直接打 API，不操作瀏覽器 UI

要驗證的是「後端/資料庫鎖定機制」對不對，不是「UI 反應快不快」。如果用 3 個瀏覽器分頁去
點按鈕，請求送出的時間點會被畫面渲染、事件迴圈排程等雜訊干擾，很難真正做到「同一毫秒同時
發送」。改用 3 個獨立的 `APIRequestContext`（模擬 3 個獨立 Worker）搭配 `Promise.all`
平行送出請求，排除掉瀏覽器時序這個變數，測試驗證的才是資料庫悲觀鎖本身。

---

## 7. 測試策略

| 階段 | 測試檔案 | 驗證重點 |
|---|---|---|
| Stage4 | `e2e/tests/single-order.spec.js` | 模擬一般使用者登入 → 發起生產 → 驗證材料減少、產品增加、模具變 In_Use；失敗時自動存下 HTML 快照與截圖（無痕除錯） |
| Stage5 | `e2e/tests/concurrent-race.spec.js` | 3 條產線同時搶同一模具/材料，驗證有且僅有 1 條成功、其餘被正確拒絕、庫存無錯亂 |

兩支測試都可以用 `docker compose logs -f backend` 搭配新加入的請求記錄中介層
（`morgan('tiny')`）與明確的 `console.log/warn`（`[Production] SUCCESS` /
`[Production] REJECTED ...`）即時觀察後端的鎖定行為，不需要每次都手動查資料庫。