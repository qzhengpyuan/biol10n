# BioL10n 反馈接收服务

userscript 记录窗口「一键反馈」的接收端：Go 标准库实现，无第三方依赖，容器镜像基于 `FROM scratch`。

## 构建与测试

```bash
cd server
go test ./...
CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -trimpath -ldflags="-s -w" -o biol10n-feedback .
docker build -t biol10n-feedback:latest .
```

`GOARCH` 按目标机器选择（常见为 `amd64` 或 `arm64`）。

## 运行

```bash
docker run -d --name biol10n-feedback --restart unless-stopped \
  --read-only --tmpfs /tmp:size=8m \
  -p 127.0.0.1:8099:8099 \
  -v /path/to/notes:/data:rw \
  biol10n-feedback:latest
```

| 环境变量 | 默认值 | 说明 |
|---|---|---|
| `DATA_DIR` | `/data` | 反馈 Markdown 写入目录 |
| `LISTEN_ADDR` | `:8099` | 容器内监听地址 |

服务只提供 HTTP，不处理 TLS。公网入口建议用 Tailscale Funnel 或反向代理套 HTTPS；只把 `/feedback` 与 `/health` 暴露给公网，不要暴露管理入口。

## 接口

- `GET /health` 返回 `{"ok":true}`。
- `POST /feedback`，`Content-Type: application/json`，请求体不超过 512 KiB，最多 100 条记录：

```json
{
  "tool": "BioL10n",
  "version": "0.20.0",
  "sentAt": 1766688000000,
  "records": [
    {
      "ts": 1766687000000,
      "kind": "miss",
      "host": "pubmed.ncbi.nlm.nih.gov",
      "path": "/help/",
      "url": "https://pubmed.ncbi.nlm.nih.gov/help/",
      "title": "Help",
      "site": "pubmed",
      "en": "Search PubMed",
      "zh": "",
      "sel": "main > p:nth-of-type(1)",
      "attr": "placeholder",
      "note": "",
      "src": "mark",
      "n": 1
    }
  ]
}
```

成功返回 `{"ok":true,"id":"YYYYMMDD-HHMMSS-xxxxxxxx","count":N}`；同一批记录在 24 小时内重复提交返回相同 `id` 并带 `"duplicate":true`。错误返回 `{"ok":false,"error":"…"}`（400/413/415/429/500）。

## 落盘与限额

- 每次提交写一个 Markdown 文件 `<id>.md` 到 `DATA_DIR`；文件头是 YAML frontmatter，正文按条列出字段，末尾附原始 JSON 代码块，可直接在 Obsidian 里阅读。文件先写临时文件再原子改名。
- 记录字段按固定上限截断；`en` 与 `host` 缺失或非法时整次请求拒绝。
- 限速在内存中按 `X-Forwarded-For` 第一个地址（无该头时用 `RemoteAddr`）计数，每 IP 每小时 30 次、全局每天 300 次；不把 IP 或请求头写入反馈文件。
- 写入目录需允许容器内进程写入；Android 共享存储挂载时可用 `--user 0:<共享存储组 id>` 运行容器。
