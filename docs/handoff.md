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

## 第二引擎複查（2026-12-28 完成）

使用者認為逐詞替換太硬編碼、換口音就失效：**不再為一般聽錯新增固定替換詞**。改由第二個引擎 Fun-ASR-Nano-2512（Apache-2.0，內建語言模型）在房主瀏覽器重聽已完成的句子。

- 流程：`local-asr-worker.js` 送出字幕與該句聲音 → `review.js` 排隊 → `second-asr-worker.js`／`second-asr.js`（onnxruntime-web 多執行緒 WASM）→ `fuseCaptions` 合併 → 房主送既有的 `edit` 事件。沒有新協定。
- 合併規則：預設採第二引擎；第一引擎聽到教會用語而第二引擎沒有、或第二引擎漏 3 字以上時保留第一引擎；標點沿用第一引擎；兩者差太多（六成以上）不改。已對齊的經文、房主改過的句子不動。
- 加速：第一引擎的文字當草稿，語言模型一次檢查整句，只在不同處逐字產生（步數約 19 → 5／10 秒音訊）；輸出層只算需要的位置。
- 預設關閉（「聚會前設定 → 辨識方式」）。條件：桌面、≥4 核、記憶體 ≥8 GB、COOP／COEP。等待超過 45 秒音訊就略過舊句，連續略過 6 句或讓即時辨識落後 30 秒即自動關閉。

| 前段其餘 66 分鐘（規則未看過；離線、網站的文字程式碼） | CER（去語助詞與重複） | 教會用語 | 人名 |
| --- | --- | --- | --- |
| 現在的網站 | 8.5% | 84/103 | 73/129 |
| 加上複查 | **6.1%** | **96/103** | **108/129** |

分講者：香港 9.4% → 7.1%，台灣 7.6% → 5.3%。之後修正了切聲音的位置，只在定規則用的 16.5 分鐘重測（7.4% → 5.7%）。保留的驗收段沒有使用。

瀏覽器實測（Chromium、4 核雲端容器、模擬麥克風即時播放、廣播房間）：連續 10 分鐘 47 句，46 句完成複查、沒有略過（最後一句在停止後 12 秒的觀察時間內未完成），33 句被改寫；替換延遲 5–20 秒（多為 8–15 秒），複查運算 0.72 倍即時，分頁行程記憶體 2.1–2.5 GB、沒有持續增長。

使用者電腦實跑（2026-12-29，第二場整場音檔測試，71 分鐘；對照昨天無複查的同場字幕＋現行更正）：前段 CER 7.4% → 5.0%、教會用語 47 → 52/54、人名 75 → 99/104；後段 9.4% → 7.4%、57 → 83/93、16 → 21/21（後段只看總分，不得據以調整）。約 45 分鐘跑完，其中三次各停約 4–5 分鐘，兩天都有，推測是分頁在背景時計時器被瀏覽器節流，未證實。

貼綱要再跑同一場（2026-12-29，第三次）：前段 CER 4.9%、教會用語 53/54、人名 100/104；後段 7.1%、85/93、21/21；25 分鐘跑完，沒有停頓。綱要只當詞表時幫助有限，因為剩下的錯多是常見字組（所是→瑣事、定旨→定職），單詞保護規則不會改。

**綱要整句比對**（`public/outline-align.js`）：字幕連續 5 字以上的讀音與綱要相同、其中 6 成以上已是同字，就照綱要的字寫；比對片段邊緣的不同字只有在綱要的句讀處才改。沒有詞表。以兩場調整用段落（扣除設計用的開頭）含複查、同樣貼綱要比較：錯字 357 → 348、286 → 268；只有第一引擎時 484 → 461、427 → 393；使用者第三次的前段字幕 346 → 329。正確文字配自己的綱要誤改 0 處；配另一場的綱要只有「他→祂」。後段保留未測。每句約 0.01 毫秒。

麥克風實測（2026-12-29，使用者以喇叭播放第二場開頭約 4 分鐘、麥克風收音）：CER 3.1%（22/705），同段音檔測試 2.8%（20/705），無複查 7.5%。樣本小、環境安靜，不代表會場。

**書卷所出的人名地名**（`BOOK_NAMES`，由書卷名推出，3 字以上）：內建詞原本只有「但以理書」沒有「但以理」，所以但以裡／但以黎不會改。只用於校正，不加入辨識引擎的提示詞。接在綱要整句比對之後：錯字 348 → 338、268 → 264；正確文字誤改 0。

試過不採用：「第一引擎是常用詞、第二引擎不是，就保留第一引擎」使 CER 6.1% → 6.3%（主啊→主要、三一→善意）。

模型檔：`scripts/export-review.py` 由官方 `FunAudioLLM/Fun-ASR-Nano-2512-hf`（revision 418ca82f…）轉出 `body.onnx`、`head.onnx`；`encoder.onnx` 取自 sherpa-onnx 社群轉檔（revision 6f16bd37…）。已公開放在 Hugging Face `timo893131/fun-asr-nano-2512-onnx-int8-web`（固定 revision 寫在 `prepare-review.mjs`；刪除該模型庫會使建置失敗）。
未測：使用者的電腦、會場麥克風、5 小時連續、WebGPU。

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
