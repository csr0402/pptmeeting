# 手勢操控簡報（第一階段：播放器 + 手勢）

規格書：[docs/SDD.md](docs/SDD.md)

## Windows 安裝與執行

1. 安裝 Node.js 20 以上（https://nodejs.org/）
2. 安裝 LibreOffice（.pptx 轉檔用）：`winget install TheDocumentFoundation.LibreOffice`
   - 若不是裝在 `C:\Program Files\LibreOffice`，請修改 `config.js` 的 `sofficePath`
3. 在專案資料夾執行：
   ```powershell
   npm install
   npm start
   ```
4. 用 Chrome 或 Edge 開 http://localhost:3000/

.pptx 上傳後由 LibreOffice 轉成 PDF，30 頁約 10 秒。隱藏投影片不會出現在 PDF。測試檔見 [samples/README.md](samples/README.md)。

## 設定
- `config.js`：port、soffice 路徑、上傳上限（50 MB）
- 上傳的簡報存在 `decks/<deckId>/`，網址帶 `?deck=<deckId>` 可直接重開

## 操作
- 翻頁：← → ↑ ↓、PageUp/PageDown、工具列按鈕
- PDF 中的超連結可直接點；外部連結開新分頁，內部連結跳頁
- 「手勢模式」按鈕：開啟攝影機小視窗，顯示手部骨架、手勢名稱、信心值與 FPS
  - 第一次開啟會從 Google 下載手勢模型（約 8 MB），之後瀏覽器會快取
  - 辨識完全在瀏覽器內執行，影像不會傳到伺服器
- 手勢門檻參數都在 `public/gesture.js` 開頭的 `CONFIG`
- `B` 或 `.`：黑屏／恢復（同 PowerPoint）

### 手勢一覽（手勢模式開啟時）
| 手勢 | 動作 | 需要先解鎖 |
|---|---|---|
| 張開手掌停留 1 秒 | 解鎖／鎖定（10 秒沒動作自動鎖回） | — |
| 張開手掌往自己的右邊傾斜 35° 以上 | 下一頁（扶正後才能再翻） | ✓ |
| 往左傾斜 | 上一頁 | ✓ |
| 張開手掌快速左右揮 | 下一頁／上一頁 | ✓ |
| 食指指向（Pointing_Up） | 雷射筆紅點跟著指尖 | ✓ |
| 握拳 | 黑屏／恢復（放開再握才會再切換） | ✓ |

### 轉場
.pptx 的換頁轉場會保留：淡化、推入、擦去、覆蓋、揭開、分割、縮放、切換（含方向與速度）。其他類型（漩渦、蜂巢…）一律淡入；直接上傳的 PDF 一律淡入；.pptx 沒設轉場的頁直接切換。往前翻時倒著演。

## 實測紀錄（除錯面板）

工具列「除錯」打開面板：即時顯示 FPS、推論時間、手勢、信心值、傾斜角度、鎖定狀態。

| 操作 | 說明 |
|---|---|
| `R` | 開始／停止記錄（面板外框變紅＝記錄中） |
| `0`～`5` | 標註「現在正確的答案」：0 None、1 Open_Palm、2 Pointing_Up、3 Closed_Fist、4 Next、5 Prev；`-` 取消標註 |
| 匯出 CSV | 下載 `gesture-log-日期-時間.csv`（UTF-8 BOM，Excel 可直接開） |
| 影片檔輸入 | 用自錄影片取代攝影機，**逐幀**辨識（不受電腦速度影響、不漏幀），預設自動記錄、處理完自動停止。檔名以標籤開頭（如 `Open_Palm_小明_暗_1.5m.mp4`）會自動帶入標籤 |

### CSV 欄位

| 欄位 | 意思 |
|---|---|
| `timestamp` | ISO 時間（UTC） |
| `t_ms` | 開始記錄後經過的毫秒（牆上時間） |
| `source` | `camera` 或影片檔名 |
| `media_time_s` | 影片檔中的時間（秒）；攝影機為空 |
| `label` | 你標註的正確答案 |
| `gesture` | 模型原始輸出：`Open_Palm`、`Pointing_Up`、`Closed_Fist`、`None`…；沒偵測到手為 `NoHand` |
| `score` | 信心值 |
| `stable` | 經信心值門檻＋連續幀數過濾後確認的手勢 |
| `tilt_deg` | 手掌傾斜角度（正值＝往講者右邊） |
| `wrist_x`, `wrist_y` | 手腕座標（0～1，原始未鏡像） |
| `locked` | 1＝鎖定 |
| `triggered` | 這一幀是否觸發動作（1／0） |
| `action` | `next`、`prev`、`unlock`、`lock`、`autoLock` |
| `fps` | 實際處理幀率（指數平均） |
| `infer_ms` | 這一幀 MediaPipe 推論耗時 |

### 對應測試
- **T-03 準確率／混淆矩陣**：影片檔輸入，`label` 對 `gesture`（逐幀）或 `stable`（過濾後）做交叉表
- **T-04 翻頁正確率**：攝影機，翻頁前按 `4`/`5` 標註，算 `action` 與 `label` 相符的比例
- **T-05 誤觸率**：攝影機，標註 `0`（None）講話 5 分鐘，`triggered=1` 的次數就是誤觸次數
- **T-06 FPS**：攝影機，`fps` 欄平均（面板也即時顯示平均值）
