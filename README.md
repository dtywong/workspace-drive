# Workspace Drive

A local, mobile-first file dashboard with a Traditional Chinese interface. It indexes files in the current workspace, displays real disk capacity, and keeps uploads on disk. The server listens on localhost and is intended for a single user.

## Screenshots / 介面截圖

### Desktop / 桌面版

![Desktop view of the Workspace Drive dashboard](outputs/drive/桌面版.png)

### Mobile / 手機版

<img src="outputs/drive/手機版.png" alt="Mobile view of the Workspace Drive dashboard" width="390">

## Getting started

Install Node.js 24.22 or a compatible Node.js 24 release. From the repository root, run:

```powershell
npm.cmd --prefix outputs/drive ci
node outputs/drive/server.mjs
```

Open http://127.0.0.1:43127/ on the same computer. On Windows, `outputs/drive/啟動雲端硬碟.cmd` starts the server and opens the page. Keep the server window open. Use `outputs/drive/停止雲端硬碟.cmd` to stop it after transfers finish.

The first visit scans the repository workspace. The dashboard supports uploads, folders, searching, sorting, thumbnails, previews, downloads, and a manually editable subscription usage panel. Usage values are not retrieved automatically by the standalone server. An optional external Codex automation can update the weekly subscription figures using `maintain.mjs --usage-json`.

Files already in the workspace are indexed in place. Renaming and moving in the interface change their indexed display names and locations. Deleting an item removes it from the index and records a tombstone, while keeping its original bytes on disk. Uploads and the SQLite index live in the workspace's hidden `.drive-data` directory. Back up that directory along with the original files after stopping the server.

Run maintenance with `node outputs/drive/maintain.mjs` and tests with `npm.cmd --prefix outputs/drive test`. The maintenance script scans for changes, checks the index and disk space, and removes stale generated thumbnails. It does not set up a schedule by itself. See [使用說明.md](outputs/drive/使用說明.md) for details.

## 廣東話

Workspace Drive 係一個喺自己電腦運行、以手機畫面優先設計嘅檔案管理介面。介面使用繁體中文，會顯示工作區所在磁碟嘅真實容量，亦會將上傳檔案儲存喺磁碟。

先安裝 Node.js 24.22 或相容嘅 Node.js 24 版本，喺儲存庫根目錄執行上面兩行指令，然後用同一部電腦開啟 [http://127.0.0.1:43127/](http://127.0.0.1:43127/)。Windows 用戶亦可以雙擊 `outputs/drive/啟動雲端硬碟.cmd`。

第一次開啟會掃描工作區。你可以上傳檔案、建立資料夾、搜尋、排序、預覽同下載。用量面板可以手動更新。獨立伺服器唔會自動取得訂閱用量，需要另外設定外部 Codex 自動化先可以更新每週用量。

原有檔案會保留喺原本位置。介面入面改名同搬移只會改索引顯示。刪除會將項目移出清單並記錄刪除狀態，實體檔案仍然保留，所以唔會釋放空間。上傳檔案同資料庫儲存喺工作區嘅 `.drive-data`。備份前請先停止伺服器，再連同原有檔案一齊備份。

維護指令係 `node outputs/drive/maintain.mjs`，測試指令係 `npm.cmd --prefix outputs/drive test`。維護腳本會檢查檔案、索引同磁碟空間，並清理過期縮圖。腳本本身唔會自動建立排程。詳細資料請參閱 [使用說明](outputs/drive/使用說明.md)。
