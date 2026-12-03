// 本機設定：路徑或上限要改都改這裡
export default {
  port: Number(process.env.PORT) || 3000,
  // Windows 上 soffice 通常不在 PATH，請改成實際安裝路徑
  sofficePath: 'C:\\Program Files\\LibreOffice\\program\\soffice.exe',
  convertTimeoutMs: 120_000,
  maxUploadMB: 50,
  decksDir: import.meta.dirname + '/decks',
};
