// 本機設定：路徑或上限要改都改這裡
export default {
  port: Number(process.env.PORT) || 3000,
  // Windows 上 soffice 通常不在 PATH，請改成實際安裝路徑
  sofficePath: 'C:\\Program Files\\LibreOffice\\program\\soffice.exe',
  convertTimeoutMs: 120_000,
  maxUploadMB: 50,
  // 視訊連線：STUN 用來查自己的對外位址；網路擋直連時要加 TURN 中繼（帳密用環境變數，不要寫進程式碼）
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    ...(process.env.TURN_URL
      ? [{ urls: process.env.TURN_URL.split(','), username: process.env.TURN_USER, credential: process.env.TURN_PASS }] : []),
  ],
  decksDir: import.meta.dirname + '/decks',
};
