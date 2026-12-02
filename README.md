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
