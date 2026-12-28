# 交接摘要（2026-11-16；2026-12-28 換路線）

> **先讀 [plan-2027-01.md](plan-2027-01.md)**：目標、引擎決策、實測與一月時程。它取代 spec 的 M3–M6 主線；本檔其餘內容是既有功能與資料的背景。

新對話先讀本檔，再讀 **[spec-large-meeting.md](spec-large-meeting.md)**（目前要做的開發），然後依 AGENTS.md 路由。
本檔只寫現況、決策與下一步，不重述歷史。

## 分支上的現況（2026-12-28，尚未部署）

- 電腦房主預設「這台電腦」：X-ASR 串流 960 ms int8＋sherpa-onnx WASM（`public/local-asr.js`、`local-asr-worker.js`、`scripts/prepare-asr.mjs`）；太慢、積壓超過 10 秒或中斷時自動改 Whisper，再改 Chrome；手機／平板房主預設 Whisper。
- UI：精簡頁首、手機觀看端字幕填滿畫面、經文字幕另行標示、深色按鈕、A−／A＋、「聚會前設定」分組。
- **未做**：部署、會場真實麥克風、一般筆電、MEET 封存測試、5 小時即時連續執行。

## 房主改字幕、自動學習（2026-12-28）

- `public/learn.js`：從房主改的一句找出「聽成=正確」，寫入詞彙校正表（localStorage `churchGlossary`）；正確詞若是內建詞，讀音相近也會改正（同本場綱要的規則），其他詞加入同音校正。
- 協定：房主送 `{type:'edit', id, text}`，兩個後端更新保存的字幕並廣播 `{type:'edit', entry}`；非房主、空白或找不到的 id 一律忽略。
- 開發集（真實聚會錄音 1 場前 41.6 分鐘，一位香港口音講者；資料不在 Git）：模擬房主改 3 句，人名 5/46 → 36/46，去語助詞與重複後 CER 8.7% → 8.0%。2.6 萬字正確文字誤改 0。模擬依參考答案選句，不代表現場實測。
- 第二場（台灣講者，前 41 分鐘，標準答案未經人工聽校）：現行設定人名 39/104、CER 8.0%；貼綱要 78/104、7.4%；改 2 句 78/104，改 8 句 94/104、7.0%。
- 第一場前 8.3 分鐘同段比較：Whisper large-v3-turbo CER 5.4%，這台電腦 8.2%（樣本小；Whisper 較準但延遲與免費時數受限）。
- `諾亞→挪亞` 內建固定更正（`OTHER_SPELLINGS`，使用者 2026-12-28 確認）：第二場人名 39/104 → 77/104。
- **驗收（2026-12-28，兩場保留的後段各約 30 分鐘，跑一次、只看分數）**：正式網站現況人名 22/67、教會用語 105/147、CER 11.2%（去語助詞與重複；不去為 16.6%）；貼綱要 45/67、10.9%；沿用第一場前段學到的 3 個詞 54/67、10.7%。內建「諾亞→挪亞」在後段沒有命中。標準答案的後段未經人工聽校。此段已用過一次：不得據以調整詞彙或規則，下次驗收需新錄音。
- 整場字幕（2026-12-28）：`history.js` 供兩個後端共用；`ready` 帶最新一頁與 `more`，客戶端送 `{type:'history',before:id}` 取更早的（觀看者也可以）。
- 修正：「音檔測試」配「這台電腦」引擎時沒載入讀音資料，同音更正整場未生效（使用者第二場的測試檔即如此：前段人名 40/104，補更正後 75/104）。現場收音不受影響。
- MEET 封存錄音已由使用者刪除；改用新聚會錄音，每場留一段作驗收，不據以調整。
- 耐久：加速連續辨識 92 分鐘音訊無錯誤、記憶體無增長；未做實時 5 小時測試。

## 第二引擎複查（2026-12-28 實驗，網站尚未採用）

使用者認為逐詞替換太硬編碼、換口音就失效：**不再為一般聽錯新增固定替換詞**。改測第二個引擎 Fun-ASR-Nano（Apache-2.0，內建語言模型，int8 共約 1 GB），與 X-ASR 結果逐字比對：預設採 Fun-ASR；只有 X-ASR 聽到教會用語、或 Fun-ASR 漏掉 3 字以上時採 X-ASR。

| 前段其餘 66 分鐘（合併規則未看過；離線模擬） | CER（去語助詞與重複） | 教會用語 | 人名 |
| --- | --- | --- | --- |
| 現在的網站 | 8.5% | 84/103 | 74/129 |
| 只用 Fun-ASR | 6.9% | 80/103 | 100/129 |
| 合併 | **6.7%** | **95/103** | **107/129** |

分講者：香港 9.1% → 8.0%，台灣 8.0% → 5.4%。設計規則用的另外 16.5 分鐘為 8.0% → 5.6%。
同段比較：Qwen3-ASR 0.6B 較差且較慢。加熱詞或改用停頓切段，沒有明顯改善。

可行性：sherpa-onnx 2.0.4 的 WASM 已含 Fun-ASR，在 Node 執行成功；單執行緒約 0.94–1.01 倍即時運算、行程記憶體約 1.9 GB（4 核容器）。目標需 ≤0.7，所以要多執行緒建置（需 COOP/COEP）或 WebGPU。未測：瀏覽器、使用者的電腦、與 X-ASR 同時執行。

## 使用者與工作方式

- 繁體中文溝通。服務教會聚會（地方召會；恢復本、生命讀經用語）。
- **零費用、全部雲端、沒有自己的伺服器或 GPU**：網站用 Cloudflare 免費方案；GPU 工作用 Google Colab（免費 T4）；資料在使用者 Google Drive（`twgbr-archive/`）。即時微調模型的部署選 Modal 免費額度（見 spec）。
- 發布：開發分支 → PR → 使用者審核合併 → main 自動部署 → 用正式網址驗證（health、房間、瀏覽器實測）。不 force-push。
- 介面維持原本的**淺藍風格**。
- 使用者在 Colab 跑筆記本後，會說「直接讀」：用 Google Drive 工具讀 `eval-runs/<最新>/summary.md` 等結果。

## 正式網站

（下表是目前已部署版本，不含上述分支變更。）

https://meeting-live-captions.livecap-worker.workers.dev（Worker `meeting-live-captions`，main 自動部署）

| 功能 | 現況 |
| --- | --- |
| 辨識 | 預設 Workers AI Whisper large-v3-turbo（`POST /api/transcribe`）：瀏覽器停頓切段（5 秒後遇 0.3 秒停頓、或 1.5 秒停頓、最長 9 秒）；Worker 轉繁體、濾幻聽。Chrome `SpeechRecognition` 當灰字預覽；額度用完／連續失敗改用 Chrome。 |
| 額度 | 每天 10,000 neurons ≈ 214 音訊分鐘，UTC 0 點（台灣 08:00）重置；`SpeechLimit` 每 IP 每天 4 小時、每分鐘 40 段。 |
| 校正 | 同音教會專名校正 `public/phonetic.js`（書卷、教會專名、人名地名、一律校正詞）；詞彙校正表預設空白。 |
| 本場綱要 | 設定裏貼上當堂綱要（只存在房主瀏覽器）：綱要用到的內建專名本場接受相近讀音，綱要中的新詞加入同音校正（`public/outline.js`，M1，2026-11-16 上線）。綱要 PDF／掃描檔用 `notebooks/outline_ocr.ipynb` 轉成每篇 Markdown（[outline-conversion.md](outline-conversion.md)）。 |
| 房間 | 個人／廣播／加入（密碼、邀請連結、QR）；Workers 版字幕存 Durable Object，結束或 12 小時刪除；Node 版只存記憶體。 |

## 量測基準

| 資料 | 用途 | 網站現況 |
| --- | --- | --- |
| MEET 3 場（Drive `twgbr-archive/MEET/`） | **封存測試**：只驗收一次，不訓練、不依它調整 | CER 14.49%、教會專名 93/124、延遲中位數 10.3／P95 13.1 秒 |
| 生命讀經開發集 16 篇（`life-study-dev-v1/`） | 找詞、調規則；音訊是導讀不是逐字 → 用「專名找到／多出」 | 教會專名 805/1037（多出 63）、人名地名 368/428（多出 89） |
| 恢復本開發集（`bible-dev-v1`，`scripts/build_bible_dev_set.py`） | 章朗讀＋經文，接近逐字 | — |
| 恢復本＋生命讀經正確全文 | 校正規則誤改檢查（`scripts/term-precision.mjs`） | 網站現況 359 處 |

細節見 [meet-evaluation.md](meet-evaluation.md)。

## 資料與權利

- TWGBR（恢復本經文＋音訊、生命讀經文字＋音訊）在 Drive `twgbr-archive/`。版權臺灣福音書房。
- **2026-11-16 使用者決定**：只在內部使用，取消「不用於訓練」限制，可用於微調；未取得出版者授權。音訊、文字、模型權重都不進 Git、不公開。
- MEET 仍封存。

## 最近完成（PR #16，待使用者審核）

- 上下文校正實驗（Whisper 提示／Workers AI 語言模型）：**未通過、不採用**，見 [context-correction-experiment.md](context-correction-experiment.md)。
- 同音放寬 `phoneticCorrect(..., {near:true})`（預設關閉）：第 1、2 輪未通過；第 3 輪只對書卷與教會用語放寬（排除 `NEAR_SKIP`、`NEAR_PROTECT`），離線估計開發集多改 54 處（約 1 處錯）、正確全文多改約 12 處，**等 Colab `notebooks/phonetic_near_check.ipynb`（COMMIT 121384b）結果**。

## 下一步

1. 依 [plan-2027-01.md](plan-2027-01.md) 時程：完成待測項目後部署、現場試用、MEET 封存測試、彩排。M3 訓練資料、M4 微調、M5 Modal GPU 暫停。
2. 綱要範例在 Drive（`ex_TS26TRN_zht.pdf`），轉換方法與工具見 [outline-conversion.md](outline-conversion.md)。
3. 收音：現場用混音器直接接線，仍是最便宜、效果最大的改善。

## 主要程式與筆記本

| 用途 | 檔案 |
| --- | --- |
| 前端 | `public/app.js`、`speech-chunker.js`、`phonetic.js`、`church-terms.js`、`always-corrected.js`、`bible-names.js`、`pinyin-zh.js`（產生檔）、`context-correct.js`（實驗，未載入） |
| 瀏覽器辨識 | `public/local-asr.js`、`local-asr-worker.js`、`scripts/prepare-asr.mjs`（`npm run prepare:asr`；`build:assets` 會自動執行） |
| Worker | `cloudflare/worker.js`、`cloudflare/transcript.js`、`wrangler.jsonc` |
| 讀音表 | `scripts/build-pinyin-table.py`（改 church-terms 後重建） |
| 評估 | `scripts/evaluate_meet.py`（`--reuse`、`--development`、`--loose-reference`、`--phonetic-near`）、`scripts/term-precision.mjs`、`scripts/context_experiment.py`／`context-experiment.mjs` |
| 資料 | `scripts/download_twgbr_archive.py`、`build_life_study_dev_set.py`、`build_bible_dev_set.py`、`cloud_training_data.py` |
| 訓練 | `scripts/train_cloud_whisper.py`、`notebooks/cloud_whisper_lora.ipynb`（舊版：whisper-small、20 步 smoke，M4 改寫） |
| Colab | `evaluate_meet_captions.ipynb`、`evaluate_workers_ai.ipynb`、`phonetic_near_check.ipynb`、`context_correction_experiment.ipynb`、`life_study_terms.ipynb`、`download_twgbr_archive.ipynb` |

筆記本以 `COMMIT = '<sha>'` 釘住程式版本；改程式後更新 COMMIT（筆記本產生器放在對話 scratchpad，不在 repo；直接改 .ipynb 的 COMMIT 字串即可）。

## 驗證方式（此雲端環境）

- `npm test`；`CHROMIUM_PATH=/opt/pw-browsers/chromium node --test scripts/ui-smoke.mjs`；`npm run check:cloudflare`。
- Python：`.venv/bin/python -m unittest test.test_evaluate_meet test.test_context_experiment`（`.venv` 需 rapidfuzz==3.14.1、opencc-python-reimplemented==0.1.7、numpy；讀音表另需 pypinyin==0.55.0、jieba==0.42.1）。
- Node fetch 不走代理：正式站 API 測試用 `NODE_USE_ENV_PROXY=1 NODE_EXTRA_CA_CERTS=/root/.ccr/ca-bundle.crt`；Playwright 用 `proxy: {server: process.env.HTTPS_PROXY}`。
- 已知：網站缺 favicon。
