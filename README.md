# 柯基查询

简洁的笔记本维修资料查询网站，原生 HTML/CSS/JavaScript 前端，Node.js HTTP 服务与 SQLite 文字留言。无需安装第三方运行依赖。

首页只显示名称、序列号、品牌和查询按钮。输入时提供品牌候选；品牌未知时保留序列号并提示选择。确认具体型号后才展示资料与该型号的维修补充。支持桌面和手机。

## 本地运行

需要 Node.js 22.16 或更新版本。

```sh
cp .env.example .env
npm start
```

在 `.env` 中把 `DATA_DIR` 设置为源码目录以外的私有绝对路径。没有设置时，程序使用源码目录旁的 `corgi-query-private` 文件夹。浏览器打开本机 3000 端口。

```sh
npm test
npm run check
npm run check:privacy
```

数据和部署设置不随源码分发。空资料库可以正常运行，不会用虚构材料填补空缺。

## 私有运行资料

将下列文件放进 `DATA_DIR`，或使用同名环境变量指定其他路径。更新 JSON 文件后，下次请求会读取新内容。

- `catalog.json`：顶层 `models` 数组，保存型号资料。
- `providers.json`：顶层 `brands` 数组，每项包含 `id` 和官方保修入口 `warrantyUrl`。
- `serial-index.json`：可选的 `mappings` 数组，每项包含 `fingerprint`、`brandId`、`modelId`。不能存放明文序列号。
- `.serial-key`：启动时生成的 HMAC 密钥，只留在私有数据目录；备份序列号映射时应一并保管。
- `comments.sqlite` 及其 WAL 文件：按型号保存、发布即显示的文字留言。

型号字段包括：`id`、`brandId`、`displayName`、`modelCode`、`year`、`configurationScope`、`cpuTim`、`gpuTim`、`invertedMotherboard`、`batteryConnector`、`memorySlotsTotal`、`ssdSlotsTotal`、`memoryType`、`ssdType`、`warrantyUrl`、`sources`、`resources`、`images`、`verificationStatus`。

未知的材料、结构和插槽数使用 `null`，不能填为“无”或 0。插槽字段表示总数，内存板载情况应在配置范围中注明。型号配置和材料来源必须对齐；原厂参考不等于维修后的实际用料。

`batteryConnector` 可以是短标签，或含 `label`、`description`、`imageUrl`、`animationUrl` 的对象。没有对应型号资料时不生成操作方向。

`sources` 和 `resources` 中每条资料可包含 `title`、HTTPS `url`、`kind`、`timestamp`、`reviewedAt` 和 `scope`；`images` 包含 `kind`、HTTPS `url`、`caption`。配图类别为 `screws`、`cables`、`battery`、`thermal`。只使用具备展示权限的资料。

品牌 ID：`asus`、`lenovo`、`dell`、`hp`、`acer`、`msi`、`xiaomi`、`mechrevo`、`gigabyte`、`other`。

## 序列号识别边界

格式规则只能产生品牌候选，不代表型号或保修已被厂商验证。没有已登记的序列号映射、也没有可用厂商渠道时，服务返回 `needs_model`，由用户按铭牌核对并选择已收录型号。

可使用私有环境变量 `RESOLVER_MODULE` 指向自建接入模块。该模块导出异步 `identify({serialNumber, brandId, signal})`，通过授权渠道返回已收录的 `modelId`。不得记录序列号或将其拼进公开 URL。仓库不包含厂商凭据、真实映射或任何客户资料。

当前保修界面提供官方新标签页入口；未接入授权保修服务时不会编造截止日期。

## 文字留言

留言按型号隔离，默认显示最近两条；纯文字、无需审核，不支持图片。本版本不包含更多留言独立页面。服务端限制长度、提交频率与跨来源写入，前端使用纯文本呈现内容。留言数据库保存在私有目录，重启不会丢失。

序列号仅用于本次请求，不写入留言数据库、浏览器存储、访问 URL 或请求日志。接口响应不回显序列号。按需登记识别时使用私有 HMAC 指纹。

## 在 Linux 服务器部署

可使用 GCP、Azure 或其他支持 Node.js 的 Linux VM。

原生部署将源码置于 `/opt/corgi-query`，创建独立的 `corgi-query` 服务用户，将私有资料置于 `/var/lib/corgi-query`。安装 `deploy/corgi-query.service` 前核对本机 Node.js 路径；私有环境配置置于 `/etc/corgi-query/app.env`。服务只监听回环地址，由反向代理提供 HTTPS。

`deploy/nginx.example.conf` 是不含站点身份的反向代理模板。实际域名、证书、原站回退设置、服务器地址和 DNS 配置应保存在服务器配置中，不能提交到此仓库。先在临时入口验证，再切换正式解析，保留旧部署以便回退。

也可使用 Docker：在源码目录外准备私有数据路径，通过私有环境变量设置 `DATA_PATH`，然后运行 `docker compose up -d --build`。数据目录需允许容器的 node 用户读写。容器只向回环地址映射端口，仍需 HTTPS 反向代理。

如果由受信任的反向代理提供客户端地址，开启 `TRUST_PROXY`，并由该代理覆盖 `X-Forwarded-For`。需要限制写入来源时，在私有配置中设置 `APP_ORIGIN` 为正式站点来源。

发布前可给隐私检查追加 `--forbid-string`，检查实际部署标识是否误入源码；真实值只作为命令参数传入，不能写进脚本或文档。
