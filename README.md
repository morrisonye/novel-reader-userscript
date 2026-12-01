# novel-reader-userscript — 小說連續閱讀器（Tampermonkey 腳本）

把 8novel 閱讀頁（go.gogowell.com）改成整章一次顯示、往下捲自動接下一章的閱讀器。

## 功能

- 整章一次顯示，不用翻頁內分頁
- 捲到接近底部自動載入下一章（跟著閱讀速度逐章載入，不批次下載）
- 隱藏廣告，只留內文
- 工具列：章節目錄、字級 A-／A+、配色（米黃／白／深色）、上一章／下一章，鍵盤 ← → 換章
- 記住閱讀進度；8novel 書頁右下角出現「續讀」按鈕

## 安裝

1. 安裝 [Tampermonkey](https://www.tampermonkey.net/)
2. Chrome / Edge：到 `chrome://extensions` → Tampermonkey → 詳細資料 → 打開「允許使用者指令碼」
3. 點這個連結安裝：[novel-reader.user.js](https://raw.githubusercontent.com/morrisonye/novel-reader-userscript/main/novel-reader.user.js)

之後 repo 更新時，Tampermonkey 會自動更新腳本。

## 使用

一定要從 [8novel 書頁](https://www.8novel.com/novelbooks/11018/) **點連結**進入章節。
直接開 `go.gogowell.com/read/...` 網址或用書籤，會被網站轉到別的站。

## 注意

- 閱讀進度存在各台電腦的 Tampermonkey 裡，不會跨電腦同步（可用 Tampermonkey 內建的 Google Drive 同步）。
- 網站若更改內文網址規則，腳本會偵測到並不接手，原頁面照常可讀。
- 僅供個人閱讀使用，請勿用來大量下載或散布內容。
