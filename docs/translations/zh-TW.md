# Traditional Chinese, Taiwan (`zh-TW`)

Catalog: `src/i18n/locales/zh-TW.json`. Overrides: `src/i18n/zh-TW-overrides.json`. General rules: [TRANSLATORS.md](../TRANSLATORS.md).

`zh-TW` is Traditional Chinese in the wording people use in Taiwan (影片, 伺服器, 載入, 圖示). It serves Taiwan tags (`zh-TW`, `zh-Hant-TW`). [`zh-Hant`](./zh-Hant.md) stays the script-only conversion of `zh-CN` for Hong Kong, Macau and explicit `zh-Hant` tags.

**Do not edit `zh-TW.json`: it is generated.** To add or change an entry, edit the `zh-CN` catalog, then run:

```sh
npm run i18n -- --zh-hant        # rewrite zh-Hant.json and zh-TW.json from zh-CN.json
```

The command converts every `zh-CN` entry with OpenCC `s2twp` ([opencc-js](https://github.com/nk2028/opencc-js), `cn` → `twp`), which changes the characters and swaps in Taiwan vocabulary. The conversion has no context, so it misses or misreads some UI text: it turns every 项目 into 專案 (project) even where the English means an item (項目), and it keeps Mainland terms it has no entry for (攝像頭, 空間站, 震級, 數據塊). `src/i18n/zh-TW-overrides.json` fixes those entries one by one:

```json
{
  "Cameras": { "from": "攝像頭", "to": "攝影機" },
  "Cleared {count} data layers": {
    "other": { "from": "已清除 {count} 個數據圖層", "to": "已清除 {count} 個資料圖層" }
  }
}
```

- An override replaces the whole entry. There is no find-and-replace: the same Mainland word can need different Taiwan words in different entries.
- `from` is the conversion the override was written for. When `zh-CN` changes, the conversion changes, and `npm test` reports the override as stale instead of applying it to text it was not written for. Check `to` against the new text, set `from` to the current conversion, and run the command.
- An override whose key `zh-CN` no longer has fails the check too; `npm run i18n -- --prune` drops it with the entry.
- A new `zh-CN` entry needs no override when the conversion already reads right.

`npm test` fails when `zh-TW.json` differs from `zh-CN.json` converted with its overrides, naming the entry, and `npm run i18n -- --missing zh-TW` points to the command. An entry `zh-CN` keeps in English on purpose needs the same line under `zh-TW` in `src/i18n/same-as-english.json`.

The overrides started from a review of every entry against its English key, assisted by AI and checked against how the code uses each string. Corrections from native Taiwan readers are welcome: change `to` and run the command.

## Style

- Punctuation, spacing, units and the separators `·`, `—`, `→`, `↗`, `…` follow [zh-CN.md](./zh-CN.md). Quotation marks are 「」 (inner 『』), not “”. The Chinese dash is 「——」 without spaces.
- Unit symbols stay as written: km, m, km/h, m/s, kn, ft, MW, °, %. Megawatts are `MW`, never 兆瓦 (in Taiwan 兆 is 10¹²).
- Keyboard keys stay in English: 「按住 Space 鍵」.
- Address the user neutrally, as in `zh-CN`: 你 or no subject, not 您.
- The picker displays 中文（台灣） / Chinese (Taiwan).

## Plurals

`Intl.PluralRules('zh-TW')` uses only `other`. The measure words come from the `zh-CN` entry: 「{count} 架飛機」、「{count} 艘船」.

## Glossary

Where Taiwan usage differs from [zh-CN.md](./zh-CN.md):

| English | zh-CN | zh-TW |
| --- | --- | --- |
| data / feed | 数据 / 数据源 | 資料 / 資料來源 |
| load / loading | 加载 | 載入 |
| live (status) | 实时 | 即時 |
| click / tap | 点击 | 點選 / 點一下 |
| icon / settings / search | 图标 / 设置 / 搜索 | 圖示 / 設定 / 搜尋 |
| information / network / sign in | 信息 / 网络 / 登录 | 資訊 / 網路 / 登入 |
| current / default | 当前 / 默认 | 目前 / 預設 |
| preset | 预设 | 預設集 (a preset place: 預設地點) |
| save / export / import | 保存 / 导出 / 导入 | 儲存 / 匯出 / 匯入 |
| file / project / object | 文件 / 项目 / 对象 | 檔案 / 專案 / 物件 |
| access / permission / support | 访问 / 权限 / 支持 | 存取 / 權限 / 支援 |
| session / response / timeout | 会话 / 响应 / 超时 | 工作階段 / 回應 / 逾時 |
| API key / API token | 密钥 / 令牌 | 金鑰 / Token |
| provider / Provider Settings | 服务商 | 供應商 / 供應商設定 |
| exit (a mode) / replay | 退出 / 回放 | 離開 / 重播 |
| unavailable | 不可用 | by cause: 無法使用 (service down), 無法取得 (value missing), 不支援 (no such feature), 無法顯示 (embed or photo failed) |
| rate-limited | 限流 | 已達速率限制 / 請求過於頻繁 |
| map tile / GIS feature | 瓦片 / 要素 | 圖磚 / 圖徵 (GeoJSON's `Feature` type stays English) |
| camera (CCTV, traffic) / camera (3D view) | 摄像头 / 相机 | 攝影機 / 相機 |
| spotlight / focus | 高亮 / 聚焦 | 醒目標示 / 聚焦 |
| active fire / confidence (FIRMS) | 活跃火点 / 置信度 | 活躍火點 / 可信度 |
| earthquake magnitude | 震级 | 規模 |
| space station / spacecraft / payload | 空间站 / 航天器 / 有效载荷 | 太空站 / 太空載具 / 酬載 |
| rocket stage | 子级 | 火箭節 |
| local (your own receiver) / local (nearby) | 本地 | 本機 / 當地 |
| frame (single image) / frames per second | 帧 | 畫格 / 影格 |
| Global Context | 全局态势 | 全域態勢 (a 250 km picture, not global) |
| Clean UI / AI agent | 纯净界面 / AI 智能体 | 簡潔介面 / AI 代理 |
| compass points | 北东北, 南西南, … | 北北東, 東北東, 東南東, 南南東, 南南西, 西南西, 西北西, 北北西 |
