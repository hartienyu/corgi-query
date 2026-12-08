# 柯基查询 / Corgi Query

[简体中文](#简体中文) | [English](#english)

---

<a id="简体中文"></a>
## 简体中文

**柯基查询（Corgi Query）** 是一个轻量、无第三方 npm 运行依赖的笔记本电脑维修资料与保修查询 Web 应用。前端采用原生 HTML / CSS / JavaScript（支持桌面与移动端），后端基于 Node.js 22+ 原生 HTTP 服务与内置 `node:sqlite`。

### 核心特性

- **极简查询入口**：首页仅保留序列号/型号输入、品牌选择与查询按钮；留空点击查询即可按品牌或全库浏览平台/SKU 机型。
- **多维维修资料**：覆盖 CPU/GPU 导热材料、内存与 SSD 物理插槽总数及规格、主板正/倒装实证、BIOS 进入与启动快捷键、官方诊断码、精准板号与多源原理图 / 点位图 / BIOS 链接、官方手册与 iFixit 社区拆机指南。
- **低内存十万级目录索引**：自动将 `catalog.json` 构建为本地 SQLite 字节偏移索引（`catalog-index.sqlite`），支持 14 万+ 机型与 SKU 毫秒级检索，进程常驻内存可控；SKU 自动继承父平台拆机与主板资料而不串用单机导热用料。
- **多厂商序列号识别与保修核验**：内置联想（国行 + 海外回退）、惠普（国行 + 海外回退）、宏碁（海外匿名型号识别）、技嘉（公开快速查保）及戴尔（TechDirect OAuth2 凭据可选）适配器，其余品牌提供大陆/海外双官网直达入口。详见 [厂商保修接入说明](docs/warranty-channels.md)。
- **隐私优先设计**：序列号仅用于当次厂商查询，**不落盘、不写日志、不进本站 URL 或浏览器存储**；官网带参跳转链接仅在客户端构造。
- **开放式维修补充**：按型号隔离的纯文字维修留言板，支持匿名/昵称发布、编辑、软删除与撤销（保留私有修订历史）。

### 快速开始

#### 环境要求
- **Node.js >= 22.16**（使用内置 `node:sqlite`，无需 `npm install`）
- 可选：Poppler `pdftotext`（Linux 安装 `poppler-utils`，Windows 放入 `PATH` 或配置 `PDFTOTEXT_BIN`，用于官方 PDF 规格解析）

#### 1. 获取源码与配置
```sh
git clone https://github.com/hartienyu/corgi-query.git
cd corgi-query
cp .env.example .env
```

在 `.env` 中将 `DATA_DIR` 设置为源码目录外的私有目录（默认使用同级 `../corgi-query-private`）。

#### 2. 从 GitHub Releases 下载数据库

本仓库仅存放源码，完整机型资料库（`catalog.json`）通过 **GitHub Releases** 独立分发：

```sh
mkdir -p "$DATA_DIR"
# 下载最新 Release 中的 catalog.vXX.json.gz 与 SHA256SUMS.txt 后校验并解压：
gzip -dc catalog.v74.json.gz > "$DATA_DIR/catalog.json"
sha256sum -c SHA256SUMS.txt --ignore-missing
```

> 空资料库也可直接启动，系统不会虚构任何硬件或保修字段。

#### 3. 启动与校验
```sh
npm start
# 浏览器访问 http://127.0.0.1:3000

# 运行单元测试与隐私检查
npm test
npm run check
npm run check:privacy
```

### 私有运行目录（`DATA_DIR`）说明

| 文件 | 说明 |
|---|---|
| `catalog.json` | 静态型号资料库（顶层 `models` 数组，从 GitHub Releases 获取） |
| `catalog-index.sqlite` | 自动生成的本地只读目录索引（目录更新时自动重建） |
| `providers.json` | 可选，自定义品牌列表与官方保修入口 |
| `serial-index.json` | 可选，仅存 HMAC 指纹映射（禁止明文序列号） |
| `.serial-key` | 自动生成的本地 HMAC 密钥，严禁公开 |
| `comments.sqlite` | 公开型号别名、在线补充缓存及维修补充留言 |
| `contributions.sqlite` | 经 Ed25519 签名验证的外部研究提交记录 |

### 部署方式

- **Linux 原生部署**：将源码放至 `/opt/corgi-query`，私有数据放至 `/var/lib/corgi-query`，参考 [deploy/corgi-query.service](deploy/corgi-query.service) 与 [deploy/nginx.example.conf](deploy/nginx.example.conf) 通过反向代理提供 HTTPS。
- **Docker Compose**：在源码目录外准备 `DATA_PATH` 后运行 `docker compose up -d --build`（仅绑定回环端口，需前置 HTTPS 反向代理）。
- **外部研究数据提交**：`/contribute.html` 与 `/api/data/{export,preview,push}` 支持使用 OpenSSH Ed25519 私钥在客户端本地签名提交批次更新（需配置 `CONTRIBUTOR_PUBLIC_KEY_PATH` 与 `APP_ORIGIN`）。

---

<a id="english"></a>
## English

**Corgi Query** is a lightweight, zero-runtime-dependency web application for looking up laptop repair documentation, hardware specifications, and official warranty status. It pairs a vanilla HTML/CSS/JavaScript frontend (desktop & mobile friendly) with a Node.js 22+ HTTP server backed by built-in `node:sqlite`.

### Key Features

- **Focused Lookup UI**: Minimal home screen with serial/model search, brand selector, and instant catalog browsing (platform vs. SKU hierarchy) when submitted empty.
- **Comprehensive Repair Data**: CPU/GPU factory thermal materials (TIM), physical RAM/SSD slot totals & form factors, inverted motherboard verification, BIOS/boot keys, official diagnostic codes, verified motherboard numbers with multi-source schematics/boardviews/BIOS links, official manuals, and iFixit teardown guides.
- **Low-Memory 140k+ Catalog Indexing**: Automatically indexes `catalog.json` into a local SQLite byte-offset store (`catalog-index.sqlite`) for fast lookups with bounded RSS; SKU entries inherit parent platform board/image/resource data without leaking SKU-specific TIM.
- **Multi-OEM Serial & Warranty Adapters**: Built-in adapters for Lenovo (CN + Global fallback), HP (CN + Global fallback), Acer (Global anonymous model/SKU lookup), GIGABYTE (public quick check), and Dell (optional TechDirect OAuth2 credentials), plus direct CN/Global warranty portals for all 12 supported brands. See [Warranty Channels](docs/warranty-channels.md).
- **Privacy-First Architecture**: Serial numbers are used strictly for live OEM lookups and are **never persisted, logged, stored in browser storage, or placed in app URLs**. Parameterized official warranty links are constructed client-side only.
- **Open Repair Notes**: Per-model plain-text repair comments supporting optional nicknames, edits, soft deletes, and undo with private revision history.

### Quick Start

#### Requirements
- **Node.js >= 22.16** (uses built-in `node:sqlite`; no `npm install` needed)
- Optional: Poppler `pdftotext` (`poppler-utils` on Linux, or `PDFTOTEXT_BIN` on Windows) for official PDF specification extraction

#### 1. Clone & Configure
```sh
git clone https://github.com/hartienyu/corgi-query.git
cd corgi-query
cp .env.example .env
```

Set `DATA_DIR` in `.env` to a private directory outside the source checkout (defaults to `../corgi-query-private`).

#### 2. Download the Database from GitHub Releases

Source code and catalog data are distributed separately. Download the latest `catalog.v*.json.gz` and `SHA256SUMS.txt` from **GitHub Releases**:

```sh
mkdir -p "$DATA_DIR"
gzip -dc catalog.v74.json.gz > "$DATA_DIR/catalog.json"
sha256sum -c SHA256SUMS.txt --ignore-missing
```

> The server also runs cleanly with an empty catalog and never fabricates missing hardware or warranty data.

#### 3. Run & Verify
```sh
npm start
# Open http://127.0.0.1:3000

# Run tests, syntax checks, and privacy audit
npm test
npm run check
npm run check:privacy
```

### Private Runtime Directory (`DATA_DIR`)

| File | Purpose |
|---|---|
| `catalog.json` | Static laptop & motherboard catalog (from GitHub Releases) |
| `catalog-index.sqlite` | Auto-generated local SQLite byte-offset index |
| `providers.json` | Optional custom brand/warranty URL overrides |
| `serial-index.json` | Optional HMAC-fingerprint serial mappings (no plaintext SNs) |
| `.serial-key` | Auto-generated local HMAC key (keep private) |
| `comments.sqlite` | Public model aliases, enrichment cache, and repair notes |
| `contributions.sqlite` | Signed Ed25519 external research submissions |

### Deployment & Contributions

- **Linux / systemd**: Place source in `/opt/corgi-query` and private data in `/var/lib/corgi-query`. Use [deploy/corgi-query.service](deploy/corgi-query.service) and [deploy/nginx.example.conf](deploy/nginx.example.conf) behind an HTTPS reverse proxy.
- **Docker Compose**: Set `DATA_PATH` outside the repository and run `docker compose up -d --build` (binds to loopback only; place behind an HTTPS reverse proxy).
- **Signed Research Contributions**: `/contribute.html` and `/api/data/{export,preview,push}` accept OpenSSH Ed25519 client-signed JSON batches when `CONTRIBUTOR_PUBLIC_KEY_PATH` and `APP_ORIGIN` are configured.
