# 暗棋军棋 · 单机 AI 对弈

![封面图](./cover.jpg)

纯前端静态 H5 传统暗棋军棋单机小游戏，内置基于 WebAssembly（256n V4）的本地 AI 对弈引擎：

- **零后端、零联网、零内购**：全部逻辑与 AI 搜索均在浏览器本地 Web Worker 中运行。
- **开箱即玩**：直接托管为静态网页（GitHub Pages / itch.io / 任意静态服务器）即可运行。
- **核心文件**：`index.html`、`junqi_engine.wasm`、`ai-worker.js`、`engine.mjs`、`search.mjs`、`bot.mjs`、`evolved-setups.json`。
