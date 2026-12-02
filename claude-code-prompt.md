我要做影像處理課的期末專題「手勢操控簡報的線上會議系統」：網頁版線上會議，分享連結就能加入，講者匯入簡報後可以對著鏡頭用手勢翻頁。完整設計規格在 docs/SDD.md，請先完整讀過再動手，所有功能、手勢規則、門檻參數、API 與事件格式都以規格書為準。

## 這次的範圍：只做第一階段（簡報播放器 + 手勢控制）
規格書第 3 節功能需求中的 FR-06、FR-08、FR-10～FR-17、FR-19，以及第 8 節驗收測試的 T-02（只測上傳與顯示）、T-03～T-06。
會議相關功能（第二階段）先不要做：FR-01～FR-05、FR-07、FR-09、FR-18，以及第 7 節的 WebSocket 事件、WebRTC、Socket.IO 都先不做。但程式結構要留好擴充空間（見「架構要求」）。
FR-12（雷射筆）、FR-15（黑屏）、FR-19（轉場）是 P1，放在最後做。

## 開發環境：Windows 本機
- 後端用 Node.js，用 http://localhost:<port>/ 開啟。攝影機只能在 localhost 或 HTTPS 下使用，本機測試用 localhost 就好
- .pptx 轉 PDF 要用 LibreOffice headless。Windows 上 soffice 通常不在 PATH 裡，路徑請集中放在設定檔，方便我修改
- 開始前先確認我的環境：請我執行 node -v、npm -v，並確認 LibreOffice 有沒有安裝、soffice 在哪裡。缺什麼就告訴我怎麼安裝，不要自己安裝系統軟體
- 確認 LibreOffice 轉中文 .pptx 時字型正常，不會變成方塊（規格書第 9 節風險表）

## 技術要求
- 後端：Node.js + Express；前端：原生 HTML/CSS/JavaScript（ES modules），不用 React 或其他前端框架
- 簡報顯示：PDF.js（pdfjs-dist），要開 annotation layer，讓 PDF 裡的超連結可以點（FR-16）
- 手勢辨識：MediaPipe Gesture Recognizer（@mediapipe/tasks-vision），完全在瀏覽器內執行，影像不上傳伺服器（NFR-05）
- 靜態手勢直接用模型內建類別（Open_Palm、Pointing_Up、Closed_Fist）；左右揮手用手腕座標自寫規則判斷，邏輯照規格書第 6 節「辨識流程」。注意攝影機畫面是水平鏡像
- 防誤觸規則照規格書第 6 節：預設鎖定、信心值 ≥ 0.8、連續 5 幀、冷卻 800 ms、10 秒無動作自動鎖回。**所有門檻集中放在一個設定物件**，我實測時要一直調
- .pptx 解析：
  - 轉場：讀 ppt/slides/slideN.xml 的 `<p:transition>`，包含包在 mc:AlternateContent 裡的 p14 新式轉場
  - 影片：從 ppt/media/ 取出影片檔，從投影片 XML 和 _rels 找出對應檔案、位置與大小（EMU），用 ppt/presentation.xml 的 sldSz 換算成 0～1 的比例座標；外部連結的線上影片記錄網址
  - 結果存成規格書第 7 節的 meta.json 格式
- 轉場用 CSS 動畫實作常見的 5～8 種，不支援的類型和直接上傳的 PDF 一律淡入（FR-19）
- 物件動畫（文字、圖片逐一飛入）不做，這是規格書明列的範圍外項目
- 上傳要在伺服器端檢查副檔名、MIME 和 50 MB 上限

## 架構要求
- 所有翻頁都經過同一個函式，例如 `goToPage(page, source)`，source 是 "gesture" 或 "key"；影片的播放和暫停也集中在同一處處理。第二階段會在這裡接上規格書第 7 節的 slide-change、video-state 事件
- 手勢模組和簡報播放器分開，彼此只用事件溝通（例如手勢模組發出 next、prev、toggleLock）
- 第 7 節 API 第一階段還沒有房間的概念：上傳先用 POST /api/deck，其他 /decks/:deckId/... 路徑照規格書
- 不要過度設計，檔案越少越好

## 檔案結構
- server.js：Express、上傳、轉檔、.pptx 解析、靜態檔案
- lib/：pptx 解析（轉場、影片）、LibreOffice 呼叫
- config.js：port、soffice 路徑、上傳上限
- public/index.html、public/player.js（簡報播放器、轉場、影片疊加）、public/gesture.js（MediaPipe、揮手規則、防誤觸）、public/style.css
- 另外產出：
  - samples/：測試用的說明，告訴我要準備哪些 .pptx 和 PDF（例如有轉場、有內嵌影片、有超連結、有中文字型）
  - README.md：在 Windows 上的安裝與執行步驟

## 實測紀錄工具（報告要用）
- 除錯面板：即時顯示 FPS、目前手勢類別、信心值、鎖定狀態
- 可以匯出 CSV：時間戳、手勢類別、信心值、是否觸發動作、觸發了什麼動作、FPS
- 這是我做規格書第 8 節 T-03～T-06 的資料來源，欄位要能直接拿來算準確率和誤觸率

## 做法
1. 先讀規格書，列出你的實作計畫和檔案清單，等我確認再開始寫
2. 依照下面的順序一次做一個里程碑，做完告訴我怎麼在瀏覽器測，等我確認再繼續，每個里程碑完成後 git commit：
   1. 上傳 PDF 並顯示、方向鍵翻頁、超連結可點
   2. 上傳 .pptx 轉 PDF
   3. 影片取出與疊加播放
   4. 接上 MediaPipe：攝影機小視窗、骨架、手勢名稱與信心值
   5. 揮手翻頁、張開手掌解鎖與鎖定、防誤觸
   6. 除錯面板與 CSV 匯出
   7. （P1）轉場、雷射筆、黑屏
3. 規格書沒寫清楚、或碰到第 9 節「待確認」的事項，先問我，不要自己決定
4. 最後對照第 8 節 T-02～T-06 和上面列的 FR 逐項檢查，告訴我哪些通過、哪些沒有，沒通過的原因是什麼
