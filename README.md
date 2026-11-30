# 鳥巢 H3 大師 · Birdnest H3 Studio

**繁體中文** · [English](README.en.md)

鳥巢 H3 大師是 MiniMax H3 的網頁創作室。創作者在瀏覽器整理提示詞和參考素材，管理員透過 Google Colab 啟動 GPU，由 ComfyUI 和 H3 Toybox 執行生成。

![鳥巢 H3 大師創作工作台，顯示繁中提示、影片設定和兩張參考素材卡](docs/studio-ui.jpg)

## 功能

- **影片、圖片與配音**：支援文生影片、首尾格和圖／影／音參考素材。
- **素材卡**：96×96 px 縮圖、放大預覽、滑鼠拖曳排序。重新排序會同步更新提示內的 `@` 標籤，維持素材對應。
- **提示詞**：以繁中編輯，送出時將描述轉英文、中文對白轉簡中。英文對白保留原文。
- **運算管理**：申請 Colab GPU、查看配發與 Drive 掛載狀態、設定運行上限與閒置釋放。
- **作品與靈感庫**：工作清單、生成進度與作品記錄，支援自訂靈感條目。公開版附兩組原創範例。

## 本機開發

需要 Node.js 22.13 以上、npm 與 Python 3。以下指令從儲存庫根目錄執行。

```bash
git clone https://github.com/josefhsu/birdnest-h3-studio.git
cd birdnest-h3-studio
npm ci
npm run build
for migration in drizzle/*.sql; do
  npx wrangler d1 execute DB --local --config dist/server/wrangler.json \
    --persist-to .wrangler/state --file "$migration"
done
cp .dev.vars.example .dev.vars
npm run dev
```

`npm run dev` 會在終端列出網址。遷移適用於新建的本機資料庫，請依檔名順序執行一次。Loopback 開發模式可用 `/signin-with-chatgpt?return_to=/admin` 模擬登入；要進入管理員工作區，仍需通過所設定的 Google 帳號驗證。建置與自動測試可在沒有 GPU、Google OAuth 憑證或 Drive 的環境執行。

## 部署設定

正式部署以 **OpenAI Sites** 的身分驗證入口與 Cloudflare Worker 資源為前提。建立自己的 Sites 專案，綁定 D1 為 `DB`、R2 為 `BUCKET`，按順序將 `drizzle/` 的 SQL 遷移套用到該 D1。公開版的 .openai/hosting.json 只宣告綁定名稱，發布到自己的 Sites 時需填入該專案 ID。

| 變數 | 用途 |
| --- | --- |
| `ADMIN_GOOGLE_EMAIL` | 唯一可完成 Colab 管理驗證的 Google 電郵 |
| `COLAB_OAUTH_CONFIG` | 部署方自己的 Colab 相容 OAuth 用戶端 JSON，含 `installed` 或 `web` 設定 |
| `COLAB_ENCRYPTION_KEY` | 32 位元組的隨機金鑰，使用標準 Base64 編碼，例如以 `openssl rand -base64 32` 產生 |
| `CREATOR_USERNAME` | 創作者登入帳號，預設為 `creator` |
| `CREATOR_SHARED_PASSWORD` | 創作者登入密碼，應使用長而隨機的值 |
| `TRUST_SITES_IDENTITY` | 只有當流量經過會驗證身分並覆寫 `oai-authenticated-user-*` 的 Sites 入口時，才設為 `true`。一般公開 Worker 保持停用 |

應用程式使用 Colab CLI 相容的 OAuth 流程。部署方須備妥與該流程和範圍相容的用戶端，且能使用 Colab GPU 與 Drive。管理員在 `/admin` 完成 Google 驗證後，可到「運算」啟動 GPU、掛載自己的 Drive。創作者由 `/creator` 登入。Colab 會依帳號權限、配額與當時容量配發 GPU，環境安裝、模型下載與生成均有可能消耗運算單元。

## 每日 GPU 排程

管理員在「運算 → 每日 GPU 排程」設定每日開機和關機時間，採 24 小時制台北時間（UTC+8）。例如，開機 `23:00`、關機 `01:00` 會在隔日凌晨釋放 GPU。

1. 自架時，展開背景時鐘設定，按「取得安裝程式碼」，複製到自己的 Google Apps Script 新專案。在編輯器選擇 `installGpuClock`，執行並授權一次。等到後台顯示時鐘已連線，即可關閉瀏覽器。Google 約每分鐘檢查一次。
2. 選擇 GPU、閒置時間與運行上限。要讓既有排程改用這組設定，按「套用目前運算設定」。
3. 開啟「啟用每日排程」，填入時間並按「儲存排程」。「下次執行」與「最近執行」可查看下一次開關機和最近一次處理結果。

正式站另有 GitHub Actions 時鐘，每五分鐘排程檢查一次，GitHub 忙碌時可能延遲。自架站可直接使用上述 Google 時鐘。若開機時間已過逾 10 分鐘且尚未申請 GPU，工作室會略過這次開機；延遲的關機仍會檢查與釋放當次執行階段。

啟用後從下一個排定時間開始。若 Google 要求同意 Drive 權限，回到「運算」完成授權。閒置釋放與運行上限仍然有效。排定關機時間到達時，工作室會釋放 GPU，執行中的生成可能中斷。

## 測試

```bash
npx tsc --noEmit
node --experimental-vm-modules --test tests/*.test.mjs
python3 tests/test_watchdog.py
```

## 授權與致謝

自行撰寫的應用程式碼與文件採 [MIT 授權](LICENSE)。第三方程式碼、模型及 LoRA 各依其來源授權。公開快照使用範例資料，不含正式站的資料庫、作品、憑證及原有靈感素材包。詳見 [第三方授權與來源](THIRD_PARTY_NOTICES.md)。

感謝 [松音（dseditor／DSLab）](https://github.com/dseditor) 分享 H3 Colab 工作流與 H3 Toybox。
