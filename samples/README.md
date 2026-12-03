# 測試檔案

## 已附的（可重新產生）
| 檔案 | 產生方式 | 測什麼 |
|---|---|---|
| `links-test.pdf` | `node samples/make-test-pdf.js` | 5 頁 PDF；第 1 頁有外部連結與「跳到第 4 頁」內部連結（FR-16） |
| `video-test.pptx` | `python samples/make-video-pptx.py`（需 ffmpeg） | 5 張投影片（第 2 張隱藏且含影片）→ 4 頁；右下一支影片、兩支影片、YouTube 線上影片（FR-17）。`npm test` 會用它檢查解析結果 |
| `transition-test.pptx` | `python samples/make-transition-pptx.py` | 11 頁：無轉場、fade、push、wipe、cover（斜向）、pull、split、zoom、cut、p14 vortex（不支援 → 淡入）、包在 mc:AlternateContent 的 push（FR-19）。`npm test` 會檢查解析結果 |
| `chinese-30.pptx` | `python samples/make-test-pptx.py`（需 `pip install python-pptx`） | 30 頁、5 種中文字型（含一個未安裝字型）、第 5 頁隱藏 → PDF 應為 29 頁（FR-06、T-02、中文字型風險） |

## 請自己用 PowerPoint 準備的
| 檔案 | 內容 | 測什麼 |
|---|---|---|
| `transitions.pptx` | 8 頁以上，每頁設不同轉場：淡化、推入、擦去、覆蓋、揭開、分割、縮放、以及一個少見的（如「漩渦」「蜂巢」）；每種的方向也換一下 | FR-19：常見轉場要對應，少見的要變淡入 |
| `video-embedded.pptx` | 一頁插入本機 .mp4（插入 → 視訊 → 此裝置），影片不要放滿版、放在偏右下；另一頁放兩支影片 | FR-17：位置大小對不對、多支影片 |
| `video-online.pptx` | 插入 → 視訊 → 線上影片（YouTube 網址） | FR-17：線上影片改用 iframe |
| `links.pptx` | 文字超連結到網址、以及連到「第 3 張投影片」 | FR-16：.pptx 轉出來的連結能點 |
| `hidden.pptx` | 其中幾頁設為隱藏，且隱藏頁後面有影片 | 頁碼與影片位置不錯位 |
| `big.pdf` / `big.pptx` | 超過 50 MB 的檔案 | 上傳上限（應回 413） |
| 一般課堂簡報 | 你實際 Demo 要用的那份 | 全流程 |
