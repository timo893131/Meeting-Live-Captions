# 聚會字幕 · Meeting Live Captions

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/timo893131/Meeting-Live-Captions)

給教會聚會使用的即時字幕網頁，第一版以繁體中文／國語為主。

## 開發工作流與 Skills

[AGENTS.md](AGENTS.md) 提供共通規則與任務路由；[完整工作流](docs/workflow.md) 分類 UI/UX、即時房間、資料蒐集／爬取、轉換、ASR／詞彙回測、模型微調及驗證發布。七個 Skills 位於 [.agents/skills](.agents/skills)，按任務載入；模板及資料 schema 可用來保存必要的交接與實驗證據。

**目前狀態與下一步見 [交接摘要](docs/handoff.md)；開發規格見 [大型聚會開發規格](docs/spec-large-meeting.md)。** 正式網站：https://meeting-live-captions.livecap-worker.workers.dev 。在 3 場聚會錄音的封存測試上，網站使用的 Workers AI Whisper＋教會專名校正：錯字率約 14.5%、教會專名正確率約 75%（Chrome 辨識約 32%）；[評估紀錄](docs/meet-evaluation.md)。電腦房主的新預設引擎「這台電腦」尚未部署到正式網站（[計畫與待測項目](docs/plan-2027-01.md)）。

## 功能

- **辨識**：電腦上預設「這台電腦」：X-ASR 串流模型在房主瀏覽器內辨識，免費、無時數限制、聲音不離開電腦，字幕約 1–2 秒出現。第一次使用下載約 170 MB（瀏覽器會快取），聚會前可按「檢查這台裝置」先下載並測速。速度低於即時的約 1.4 倍、積壓超過 10 秒音訊或引擎中斷時，自動改用 Whisper，再改用 Chrome。熱詞包含房主詞彙、本場綱要及內建教會詞。
- **第二次複查（選用，預設關閉）**：字幕照常先出現，再由第二個引擎（Fun-ASR-Nano，含語言模型）在房主電腦上重聽同一句，約 5–15 秒後自動換成較準的版本，所有觀看者同步。需桌面電腦、4 核以上、8 GB 記憶體以上；第一次另下載約 823 MB。電腦跟不上時自動關閉，字幕照常；房主改過的句子不會被覆蓋。
- **雲端辨識**：Workers AI 的 Whisper large-v3-turbo（手機／平板當房主時的預設；在停頓處切段，字幕約 8–12 秒後出現，免費額度每天約 3.5 小時，用完自動改用 Chrome；用 Chrome 時正在說的話先以灰字預覽）。也可改選「Chrome 即時辨識」。手機適合當觀看端。
- **教會專名校正**：同音校正內建書卷、教會專名、生命讀經常用專名、聖經人名地名與一律校正的一般詞（設定中可查看）；詞彙校正表預設空白，放自己的詞（講員姓名等）。
- **改一次就記住**：房主按字幕旁的「改」改正錯字，所有觀看者的同一句同步更新；改過的詞自動加入詞彙校正表，之後不再聽錯，最近 50 句裡相同的錯字也一併改正。改到常用詞時預設不記住，由房主勾選。觀看者不能改字幕。
- **用音檔測試辨識**：個人模式可選錄音檔，用「這台電腦」（比播放快數倍）、Whisper（幾分鐘完成）或 Chrome（正常速度）辨識後下載字幕。
- **個人模式**：在自己的瀏覽器收音、辨識與顯示字幕。
- **廣播模式**：房主裝置收音，經 WebSocket 分享校正後的字幕。
- **加入房間**：輸入房間代碼及密碼，或直接掃描 QR Code／開啟邀請連結。觀看者不需要麥克風。
- 淺藍色介面（可切換深色）、精簡頁首、專注閱讀、A−／A＋ 調整並記住字級；手機觀看時字幕填滿畫面，附經節的經文字幕另行標示；聚會前設定分為本場綱要、辨識方式、教會詞彙、音檔測試；閱讀歷史字幕時不會被新字幕拉走，可一鍵回到最新。
- 房間／收音狀態分開顯示，斷線最多自動重試五次（用「這台電腦」時短暫斷線不停止收音，重連後補送已完成字幕）；同頁籤重新整理可恢復房間，麥克風仍需手動開始。
- 支援的瀏覽器可保持螢幕亮起；手機鎖屏或背景限制仍可能暫停收音。
- 可下載目前保留的字幕。

## Cloudflare 免費方案部署與試用

已提供 Workers + Static Assets + SQLite Durable Objects 版本。請依 [Cloudflare 部署與試用](docs/cloudflare.md) 將 `main` 匯入 Workers，或在自己的電腦登入 Wrangler 後執行 `npm run deploy`。部署成功後才有可跨裝置試用的 HTTPS 網址；免費方案仍有用量上限。

[架構、輕量模型選擇與訓練流程](docs/architecture-and-speech.md) 說明目前使用的瀏覽器辨識及後續自有模型方案。

## 開發（Node 版本）

使用 Node.js 22 以上（本環境驗證於 Node.js 24）。

```sh
npm ci
npm test
npm run dev
```

正式啟動：`npm start`，預設 port 3000，可透過 `PORT` 調整。無資料庫、無需 API key。

要使用「這台電腦」辨識，先執行一次 `npm run prepare:asr`：下載固定版本的模型（Hugging Face `FreedomX77/X-ASR-960ms-INT8`，第三方 int8 轉換）、核對 SHA-256，切成不超過 20 MB 的分段放到 `.asr-assets/`（不進 Git；下載快取在 `models/asr-cache/`）。沒有 `.asr-assets/` 時該選項停用。「第二次複查」另需 `npm run prepare:review`（輸出 `.review-assets/`；模型來源設定見 `scripts/prepare-review.mjs`），沒有時不顯示該選項。

### 外部裝置與 QR Code

請將服務部署在支援 WebSocket 的 **HTTPS** 網站，並設定 `PUBLIC_URL=https://你的網站網域`；QR Code 會使用這個網址。未設定時僅使用 localhost，其他裝置無法透過該 QR Code 連線。瀏覽器收音需要 HTTPS，localhost 開發為例外。不要把 Node 服務直接當作公開的 HTTP 麥克風網站使用。

Node 版本的房間存於單一 Node 程序記憶體；部署請使用一個實例。重啟會清除房間及字幕，房間最長保留 12 小時。房主離線時會顯示離線狀態；暫時的網路中斷會嘗試重連；用 Chrome 辨識時房主需重新開始收音。房主／觀看者的房間資料保留於同頁籤 sessionStorage，可在重新整理後恢復尚未結束的房間；不會自動重新開啟麥克風。關閉頁籤後不應依賴恢復，離開聚會前請先結束房間。

## 指定來源資料準備

已登錄使用者指定的兩個 TWGBR 資源，提供有限量來源檢查工具、robots／權利線索及雜湊記錄。[目前來源狀態與執行方式](docs/twgbr-source-review.md)。目前已抽查恢復本《創世記》及生命讀經前兩篇，確認音訊索引與編碼規格；使用者尚未取得訓練授權，本階段只做來源盤點與技術檢查，未做批量下載、逐字對齊或訓練。後續已擷取 132 頁文字建立待審詞彙候選，並以 3 段生命讀經音訊做無 reference 的詞彙提示對照，仍未訓練；見 [教會詞彙調適](docs/church-vocabulary-adaptation.md)。

## 詞彙分類與回測

已提供八類詞彙分類、21 個人工合成開發案例與離線回測工具，衡量 CER、標註詞彙出現位置及誤改。執行 `npm run eval:glossary`；[結果、候選實驗與限制](docs/glossary-evaluation.md)。這不是 TWGBR 擷取語料或真人語音準確率，正式詞彙表尚未更改。

## 教會詞彙調整

電腦房主預設在瀏覽器內用 X-ASR（sherpa-onnx WebAssembly）辨識；Cloudflare 版另有 Workers AI 的 Whisper large-v3-turbo（免費方案每天約 3.5 小時，用完自動改用 Chrome），最後備援是瀏覽器的 `SpeechRecognition`（建議桌面版 Chrome）。三者都不是本專案訓練的模型。瀏覽器及語音供應商的支援情況、網路及麥克風品質都會影響辨識效果；台語與混語辨識尚未提供。

設定每行 `辨識結果=正確詞彙`，例如：

```text
耶蘇=耶穌
創世紀=創世記
腓力比=腓立比
以馬內力=以馬內利
```

校正以最長匹配的文字為優先，替換結果不會再次被替換；不是模型訓練（「這台電腦」引擎另把詞彙當熱詞）。相同詞彙的項目僅整理專有名詞，不會改善辨識。對詞彙的替換也可能誤改一般語句，請以實際講道評估，針對特定講員加入常見誤識、姓名、書卷及教會名稱。房主端校正後的文字才廣播，參與者不需要相同詞彙表。

下一階段若需要可量測的教會辨識改善，應收集取得授權的代表性音檔和人工逐字稿，評估字錯誤率及專有名詞正確率，再選擇支援繁中、自訂詞彙提示或微調的語音服務。本版未整合雲端語音 API 或訓練流程。

## 隱私與限制（Node 版本）

Cloudflare 版本為支援休眠會將房間驗證資訊及確定字幕儲存在 Durable Object；結束或到期時應用會刪除。詳見 [Cloudflare 的資料保留](docs/cloudflare.md#cloudflare-版本的資料保留)。

- 本伺服器只接收字幕，不接收音訊；「這台電腦」只在房主電腦上辨識，改用 Chrome 辨識時瀏覽器可能將音訊傳至其語音服務，請事先告知參與者並取得同意。
- 每間房保留整場字幕（上限 10,000 段／100 萬字，遠超過 12 小時聚會）；加入時先顯示最新 200 段，其餘自動在背景補齊，「下載字幕」包含整場。個人模式的字幕只在網頁記憶體，重新整理或關閉分頁就會消失。
- 詞彙表存在瀏覽器 localStorage。房間密碼採 salted scrypt 驗證，QR Code／邀請連結包含觀看用憑證（網址 fragment），不包含密碼或房主憑證；取得邀請連結的人可直接觀看。
- 房主及有密碼的觀眾可以看到房間最近的字幕，不適合公開分享敏感聚會內容。這不是完整的使用者帳號／審計系統。
- 已加入基礎請求限流、內容大小及房間數量限制；大量公開部署仍需 TLS 反向代理及適當的連線／流量管理。
- 字幕可能有誤，經文與神學用語請人工核對。

## 驗證

`npm test` 涵蓋詞彙最長匹配及不重複替換、房間密碼、房主權限、暫定／確定字幕同步、加入後歷史、QR PNG 與房間結束。實際麥克風辨識需在支援的瀏覽器手動驗證：個人模式收音、確認校正，開廣播房間，讓第二台裝置掃 QR Code 並核對字幕同步，再確認手動輸入房間代碼與密碼也能加入。

### UI 與現場流程回歸

```sh
npm ci
npx playwright install chromium
npm run test:ui
```

若系統已裝 Chromium，可用 `CHROMIUM_PATH=/usr/bin/chromium npm run test:ui`。測試自行啟動本機 Node 服務，涵蓋字幕閱讀、收音事件、權限錯誤、房間加入／恢復、有限重連、長字幕與手機版；語音輸入為模擬事件，不代表真實麥克風或模型準確率。沒有安裝瀏覽器時不要把 UI 測試標為通過。

房間憑證存在同頁籤 sessionStorage，與原本僅在頁面記憶體的行為不同；它不提供跨裝置恢復，也不是帳號系統。共享裝置請結束房間並關閉頁籤，請勿匯出或分享瀏覽器儲存內容。

人工審閱：[教會詞彙清單](docs/glossary-review.md)。真實錄音接入：[manifest 檢查與 split 審計](docs/audio-manifest-check.md)；工具只在本機查核，不會上傳、辨識或訓練。

目標詞／概念已經使用者確認，核准範圍見 [approved-targets.json](evaluation/glossary/approved-targets.json)。下一階段採用已有且獲准評估的聚會錄音：[錄音盤點與真實回測接軌](docs/meeting-audio-evaluation.md)；已收到首份音檔與待核對文字；[本機辨識準備與網路狀態](docs/local-asr.md)。已完成首份實錄的本機 Whisper small 基線，人工稿核對及正式準確率量測待完成；尚未微調模型。

下一輪詞彙調整採 [上下文候選逐段核對](docs/context-correction-review.md)：保留原始辨識，只有符合上下文時提出建議，再回聽採用／拒絕；不會直接變更正式網站的替換表。

下一批請先準備兩份獨立場次的錄音與對應文字：[資料提供方式與已固定的回測計畫](docs/next-recording-batch.md)。第三份可保留到最後測試再提供內容。

台灣華語語音資料 Agent：[小樣本流程、來源／模型盤點、實際阻礙與微調方案](docs/tasks/2026-11-02-taiwan-mandarin-pilot.md)。預設15段、100MiB語料預算，不自動擴量或訓練；目前網路攔截使實錄基準仍未完成。

微調運算平台已選定 **Google Colab GPU（先嘗試免費配額）**：[開啟訓練 Notebook](https://colab.research.google.com/github/timo893131/Meeting-Live-Captions/blob/main/notebooks/cloud_whisper_lora.ipynb) · [資料格式、checkpoint 與驗證限制](docs/cloud-training.md)。目前尚未開始GPU訓練。
