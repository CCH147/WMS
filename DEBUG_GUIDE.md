# Debug + 操作（前端 / 後端 / Docker / Playwright）
---

## 0. 系統的「四層結構」

遇到任何錯誤，第一件事是判斷**是哪一層出問題**，因為每一層的 debug 方式完全不同。

```
[瀏覽器]  →  [前端 Frontend]  →  [後端 Backend API]  →  [資料庫 PostgreSQL]
 你操作畫面    React 網頁程式碼      Express 伺服器程式碼      存資料的地方
 localhost:5173  (跑在 frontend    (跑在 backend 容器裡)      (跑在 db 容器裡，
                  容器裡)                                       外部連不到)
```

- 畫面壞了、按鈕沒反應、跑版 → **前端問題**，去看瀏覽器 Console
- 畫面看起來對，但操作後沒反應、跳「伺服器錯誤」 → **後端問題**，去看 `docker compose logs backend`
- 後端一直說連不到資料庫 → **資料庫問題**，去看 `docker compose logs db`
- 執行 `npm test` 跑不動或紅字一堆 → **Playwright 問題**，通常是它連不到前端/後端

這四層全部都是靠 **Docker** 這個工具幫你「打包並同時啟動」，所以 Docker 本身也可能出問題
（跟上面四層都無關，是「啟動的容器」本身起不來）。

---

## 1. 完整啟動流程

### 步驟 1：確認 Docker Desktop 正常運作

```bash
docker version
```

**應該看到**：`Client` 和 `Server` 兩個區塊都印出版本號，沒有紅字錯誤。
**如果報錯**（例如 `error during connect`、`500 Internal Server Error`）→ 代表 Docker Desktop
本身沒啟動好，這是上一輪已經整理過的排查清單，先解決這個，後面才有意義。

### 步驟 2：準備環境變數

```bash
cd wms-mes
cp .env.example .env
```

打開 `.env`，至少要看得懂這幾個變數在幹嘛：

| 變數 | 意思 | 新手常犯的錯 |
|---|---|---|
| `DB_PASSWORD` | 資料庫密碼 | 留空、或用到特殊符號 `$` `#` 導致 shell 解析錯誤 |
| `JWT_SECRET` | 登入 Token 的簽章密鑰 | 忘記填，導致後端啟動就報錯或登入永遠失敗 |
| `SEED_ADMIN_PASSWORD` / `SEED_USER_PASSWORD` | 預設帳號密碼 | 改了 `.env` 但沒有重新跑 `npm run seed`，密碼還是舊的生效 |

> 改了 `.env` 之後，**要重啟容器才會生效**，光存檔沒有用。
> ```bash
> docker compose down
> docker compose up -d --build
> ```

### 步驟 3：啟動所有容器

```bash
docker compose up -d --build
```

**應該看到**：三行左右，每行結尾是 `Started` 或 `Running`，類似：
```
✔ Container wms-mes-db-1        Healthy
✔ Container wms-mes-backend-1   Started
✔ Container wms-mes-frontend-1  Started
```

**檢查是不是真的活著**：
```bash
docker compose ps
```
每個服務的 `STATUS` 欄要是 `Up`（`db` 那行最好是 `Up (healthy)`）。
如果有一行是 `Exited` 或 `Restarting`，代表那個服務啟動失敗，往下看第 3 章對應的排查表。

### 步驟 4：灌初始資料（seed）

```bash
docker compose exec backend npm run seed
```

**應該看到**最後一行類似：
```
[Seed] 完成。材料 4 種、模具 4 種、產品 16 種 (應為 16 種)。
```

**如果這步報錯**（例如 `ECONNREFUSED` 或 `password authentication failed`）→
代表後端連不到資料庫，通常是步驟 3 的 `db` 容器根本沒起來，回去檢查 `docker compose ps`。

### 步驟 5：打開網頁測試

瀏覽器開 http://localhost:5173，用 `admin` / 你在 `.env` 設的 `SEED_ADMIN_PASSWORD` 登入。
登入成功、看得到材料/模具/產品表格 → 環境正常，可以開始開發或測試了。

---

## 2. Docker 常見錯誤速查表

| 錯誤訊息關鍵字 | 白話翻譯 | 怎麼修 |
|---|---|---|
| `500 Internal Server Error ... dockerDesktopLinuxEngine` | Docker Desktop 本身故障（跟你的程式碼無關） | 重啟 Docker Desktop / `wsl --shutdown` 後重開 / 更新到最新版（上一輪已詳細列步驟） |
| `port is already allocated` / `Bind for 0.0.0.0:5173 failed` | 這台電腦上已經有別的程式佔用同一個 port | 關掉佔用的程式，或改 `docker-compose.yml` 裡的 port 對應，例如 `"5174:80"` |
| `pull access denied` / `manifest unknown` | image 名稱打錯字，或那個 image/tag 根本不存在 | 檢查 `docker-compose.yml` 裡 `image:` 那行拼字，例如 `postgres:16-alpine` 是否打對 |
| 某容器 `Exited (1)` | 那個容器啟動後馬上當掉 | 跑 `docker compose logs <服務名>`（例如 `docker compose logs backend`）看真正的錯誤訊息 |
| `unhealthy` | healthcheck 檢查一直沒過 | 通常是 `db` 容器，等久一點；還是不行就 `docker compose logs db` 看細節 |
| 改了程式碼但畫面/行為沒變 | Docker 用的是舊的 image，沒有重新 build | 加 `--build`：`docker compose up -d --build` |
| `no space left on device` | 你電腦硬碟被 Docker 的舊 image/container 塞滿了 | `docker system prune -a`（會刪掉沒在用的 image，注意這個指令有點暴力） |

### Docker 除錯三招

```bash
docker compose ps                    # 誰活著、誰死了
docker compose logs -f <服務名>       # 看某個服務的即時log（Ctrl+C離開）
docker compose exec <服務名> sh      # 直接「進去」容器裡面看，像進一台小電腦
```

例如懷疑後端連不到資料庫：
```bash
docker compose logs -f backend
```
看到 `ECONNREFUSED` 或 `getaddrinfo ENOTFOUND db` → 代表 `db` 容器沒啟動好或還沒準備完成。

---

## 3. 後端（Backend / Express + PostgreSQL）常見錯誤

看 log：
```bash
docker compose logs -f backend
```

| 錯誤訊息關鍵字 | 意思 | 怎麼修 |
|---|---|---|
| `password authentication failed for user` | `.env` 裡的 `DB_PASSWORD` 跟資料庫實際的密碼對不上 | 通常是因為你**改過 `.env` 但資料庫是舊的 volume**，密碼還是第一次建立時的舊密碼。解法：`docker compose down -v`（清空資料庫重來，注意會刪除所有資料）再重新 `up` |
| `database "wms_mes" does not exist` | 資料庫根本沒被建立 | 確認 `db` 容器真的有跑起來，且 `.env` 裡 `DB_NAME` 跟 `docker-compose.yml` 用的變數一致 |
| `relation "materials" does not exist` | Table 沒建立（`init.sql` 沒被執行） | 這通常發生在資料庫是「舊的、已經初始化過一次」的情況——Postgres 只有在**第一次建立**volume 時才會跑 `init.sql`。解法：`docker compose down -v` 後重新 `up`，讓資料庫從全新開始 |
| `secretOrPrivateKey must have a value` | `.env` 裡 `JWT_SECRET` 是空的 | 打開 `.env` 補上一段字串（隨便打一串英數字也可以，只是正式環境要用夠亂的） |
| 前端呼叫 API 一直 `401 Unauthorized` | 沒登入、或 Token 過期/無效 | 重新登入一次；如果剛改過 `JWT_SECRET`，舊的登入 Token 會全部失效，一定要重新登入 |
| 前端呼叫 API 一直 `403 Forbidden` | 你是 User 身份，卻在打 Admin 專屬的 API（例如新增材料） | 這是**設計上故意的**行為，不是 bug；換 Admin 帳號登入即可 |
| `409` + `MOLD_IN_USE` | 模具正被別的生產工單佔用 | 正常的商業邏輯拒絕，不是錯誤；等模具自動釋放，或請 Admin 手動釋放 |
| `EADDRINUSE: address already in use :::4000` | 4000 port 已經被佔用（可能你本機同時開了另一份專案） | 關掉佔用的程式，或改 `.env` 的 `PORT` |

**判斷「是不是 API 本身在報錯**：用瀏覽器開
`http://localhost:4000/health`，如果看到 `{"ok":true}`，代表後端本身活著、有在聽 port，
問題出在更細節的路由或資料庫連線。如果連這個都打不開，代表後端容器根本沒起來。

---

## 4. 前端（Frontend / React + Vite）常見錯誤

前端的 log 分成**兩個地方**：

1. **終端機 / `docker compose logs frontend`**：Vite 建置時的錯誤（語法錯誤、import 路徑錯誤）
2. **瀏覽器開發者工具（按 F12）的 Console 分頁**：程式**執行時**的錯誤，最常用

### 打開瀏覽器開發者工具

按 `F12`（或右鍵 → 檢查），切到：
- **Console** 分頁：看紅字錯誤訊息
- **Network** 分頁：看每個 API 請求的狀態碼（綠色=成功，紅色=失敗），點進去可以看到後端回傳的完整錯誤內容——**這是排查「前端明明有動作、但沒反應」最有用的地方**

| 現象 | 去哪裡看 | 常見原因 |
|---|---|---|
| 畫面整個空白 | Console 分頁的紅字 | React 元件裡有語法錯誤，通常訊息裡會標出檔名和行數 |
| 按鈕按下去沒反應 | Network 分頁 | API 請求根本沒送出（前端邏輯問題），或送出去但回傳錯誤（看 Response） |
| 登入一直失敗但帳密確定沒打錯 | Network 分頁點 `/api/auth/login` 那筆請求 | 看 Response 內容，通常後端會回傳具體錯誤訊息 |
| 畫面顯示的資料一直不會變 | Network 分頁 | 檢查是不是 API 回應是舊資料（快取問題），或前端輪詢邏輯沒觸發 |
| `Failed to fetch` / `ERR_CONNECTION_REFUSED` | Console | 後端根本沒在跑，或 `nginx.conf` 裡的 proxy 設定沒把 `/api` 轉發到正確的位置 |
| 改了 `.jsx` 檔案但畫面沒變 | - | 用 `docker compose up -d --build` 重新 build（開發模式才有「存檔自動更新」，用 docker build 出來的是打包好的靜態檔） |

### 前端開發模式

如果你要頻繁修改前端程式碼，不需要每次都重新 build docker image，可以直接在本機跑：
```bash
cd frontend
npm install
npm run dev
```
這樣存檔會自動刷新畫面。但記得後端 API 還是要透過 `docker compose up -d backend db` 跑著。

---

## 5. Playwright（自動化測試）常見錯誤

先確認你有裝好瀏覽器驅動（**這是新手最容易漏掉的一步**）：
```bash
cd e2e
npm install
npx playwright install --with-deps chromium
```

| 錯誤訊息關鍵字 | 意思 | 怎麼修 |
|---|---|---|
| `browserType.launch: Executable doesn't exist` | 沒裝瀏覽器驅動 | 跑 `npx playwright install --with-deps chromium` |
| `net::ERR_CONNECTION_REFUSED at http://localhost:5173` | Playwright 連不到你的網頁，代表系統根本沒啟動 | 先確認 `docker compose ps` 都是 `Up`，網頁瀏覽器能不能手動打開 http://localhost:5173 |
| `Timeout 30000ms exceeded waiting for locator` | 測試在等某個畫面元素出現，但一直等不到 | 通常代表**畫面壞了**（可能是前面的操作失敗、或畫面文字/結構被改過但測試腳本沒同步更新）。開 `e2e/playwright-report/index.html` 看截圖，會看到當下畫面長怎樣 |
| 帳密登入失敗導致整個測試失敗 | `E2E_USERNAME` / `E2E_PASSWORD` 跟你 `.env` 裡 seed 出來的密碼對不上 | 跑測試前先設定環境變數，例如：`E2E_PASSWORD=你的User密碼 npm test` |
| Stage5 併發測試斷言 `successCount` 不是 1 | 悲觀鎖沒生效，或材料/模具的初始資料被改過導致條件不成立 | 先確認測試前有重新 seed 過乾淨的資料（`docker compose down -v` → `up` → `seed`），再重跑測試 |
| 測試「有時候過、有時候不過」（不穩定） | 通常是輪詢/等待時間不夠，或上一次測試留下的資料污染了這一次 | 每次測試前重新 seed 一份乾淨資料，避免庫存/模具狀態被上一輪測試改過 |

### 看測試報告DEBUG

測試跑完後：
```bash
npx playwright show-report
```
或直接用瀏覽器打開 `e2e/playwright-report/index.html`。失敗的測試點進去可以看到：
- 失敗當下的截圖
- 完整的操作錄影（trace）
- Stage4 測試額外附上的「當下網頁 HTML 快照」

Playwright 報錯時，看報告裡的截圖，能看出畫面卡在哪一步，
不用光看文字錯誤訊息猜。

---

## 6. 清空指令

```bash
# 1. 關閉並清空所有容器與資料（資料庫資料會不見，測試環境無所謂）
docker compose down -v

# 2. 重新建置（不用快取，確保是最新的程式碼）
docker compose build --no-cache

# 3. 重新啟動
docker compose up -d

# 4. 等 db healthy 之後，重新灌資料
docker compose exec backend npm run seed
```

這四步做完，等於整個環境從零開始，可以排除掉 90% 「莫名其妙壞掉」的狀況。

---

## 7. 常用指令速查表

```bash
# 啟動 / 關閉
docker compose up -d --build     # 啟動並重新建置
docker compose down              # 關閉（資料保留）
docker compose down -v           # 關閉並清空資料

# 查看狀態 / log
docker compose ps                # 各容器狀態
docker compose logs -f backend   # 後端即時log
docker compose logs -f frontend  # 前端即時log
docker compose logs -f db        # 資料庫即時log

# 進容器內部看
docker compose exec backend sh   # 進去後端容器
docker compose exec db psql -U <DB_USER> -d <DB_NAME>   # 直接下SQL查資料庫

# 資料
docker compose exec backend npm run seed   # 重新灌初始資料

# 測試
cd e2e && npm test                         # 跑全部E2E測試
npx playwright show-report                 # 看上次測試報告
```

---

## 8. 判斷

- Docker 起不來、`500 Internal Server Error`、`dockerDesktopLinuxEngine` → 是 Docker Desktop 環境問題。
- 後端 log 出現 SQL 相關的錯誤（`relation does not exist`、`password authentication failed`）→ **資料庫狀態問題**，通常 `down -v` 重來最快。
- 前端 Console 出現的紅字**指到你自己寫/改過的檔案**（例如 `Dashboard.jsx:42`）→ **是程式碼有語法或邏輯錯誤**，回去看那一行。
- Playwright 報錯但**沒有改過前端/後端程式碼** → 通常是環境沒啟動好或資料被污染，先按第6章重來一次再說。
