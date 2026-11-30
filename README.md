# xcpc-plugin-qoj

[XCPC Workstation](https://github.com/lihaoze123/xcpc-workstation) 的 QOJ（`qoj.ac`）OJ 数据源插件（`capabilities = ["oj_source"]`）。

## 功能特性

- **提交记录同步**：同步 QOJ 提交记录与过题统计，支持网页登录与可选 Cookie 凭据，无 Cookie 时优雅降级。
- **原生 0–10 难度档位**：内置 QOJ 原生 D0–D10 难度体系并缓存题目难度。
- **比赛与题面导入**：拉取近期及进行中赛事列表，支持解析 QOJ 题面与比赛题链接。

## 安装

在 XCPC Workstation 中前往 **设置 → 插件 → 添加 OJ…** 即可直接从默认索引一键安装，或在 [Releases](https://github.com/lihaoze123/xcpc-plugin-qoj/releases) 下载 `.zip` 后通过 `xcpc plugin install` / 桌面端本地导入。

## 开发与测试

```bash
npm test
npm run pack
```

## License

MIT
