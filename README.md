# 柯基查询

简洁的笔记本维修资料查询网站，原生 HTML/CSS/JavaScript 前端，Node.js HTTP 服务与 SQLite 文字留言。Node 服务无需安装 npm 运行依赖；官方 PDF 文字提取使用 Poppler 的 `pdftotext`。

首页只显示名称、序列号、品牌和查询按钮。输入时提供品牌候选；品牌未知时保留序列号并提示选择。确认具体型号后才展示资料与该型号的维修补充。支持桌面和手机。

## 本地运行

需要 Node.js 22.16 或更新版本。Linux 可通过系统软件源安装 `poppler-utils`；Windows 可将 Poppler 的 `pdftotext` 放入 PATH，或用私有环境变量 `PDFTOTEXT_BIN` 指定程序路径。未安装时仍能读取官方 HTML 规格，PDF 提取会保留未知字段。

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
- `comments.sqlite` 及其 WAL 文件：保存公开型号身份、搜索别名，以及按型号保存、发布即显示的文字留言。

型号字段包括：`id`、`brandId`、`displayName`、`modelCode`、可选厂商产品编号 `manufacturerSku`、`year`、`configurationScope`、`cpuTim`、`gpuTim`、`invertedMotherboard`、`batteryConnector`、`memorySlotsTotal`、`ssdSlotsTotal`、`memoryType`、`ssdType`、`warrantyUrl`、`sources`、`resources`、`images`、`verificationStatus`。

未知的材料、结构和插槽数使用 `null`，不能填为“无”或 0。插槽字段表示总数，内存板载情况应在配置范围中注明。型号配置和材料来源必须对齐；原厂参考不等于维修后的实际用料。

`batteryConnector` 可以是短标签，或含 `label`、`description`、`imageUrl`、`animationUrl` 的对象。没有对应型号资料时不生成操作方向。

`sources` 和 `resources` 中每条资料可包含 `title`、HTTPS `url`、`kind`、`timestamp`、`reviewedAt` 和 `scope`；`images` 包含 `kind`、HTTPS `url`、`caption`。配图类别为 `screws`、`cables`、`battery`、`thermal`。只使用具备展示权限的资料。

品牌 ID：`asus`、`lenovo`、`dell`、`hp`、`acer`、`msi`、`xiaomi`、`mechrevo`、`gigabyte`、`other`。

## 序列号识别边界

格式规则只能产生品牌候选，不代表型号或保修已被厂商验证。确认品牌后，服务向对应厂商查询设备身份和保修；成功时直接显示匹配结果。查询失败时保留序列号并显示具体状态，同时提供该品牌全部型号资料和可选关键词筛选，列表没有条数上限或分页。浏览列表不等于识别当前设备；这类结果明确标为“未核对当前设备”，不显示先前设备的保修，用户可返回列表。未输入序列号时不显示资料列表。

内置 `providers/lenovo.mjs` 接入联想大陆支持网站公开使用的型号、保修和出厂配置查询路径。三项查询并行，配置行必须与已验证的完整机器型号一致。只展示已安装的 CPU、GPU、内存、存储，以及明确返回的内存接口总数；容量或硬盘接口数不能推算 SSD 槽数。出厂配置不代表用户升级后的现状。

`providers/hp.mjs` 使用惠普官网的匿名序列号身份查询，校验返回序列号，按准确产品编号匹配资料。型号查询成功不代表保修日期也已取得：惠普保修日期请求需要官网验证时，保留已识别型号，显示“保修：官网查看”，不编造日期。其他品牌未取得可用渠道时返回 `not_configured`。这些公开网站路径不是厂商承诺稳定的第三方 API，发生变动时需要维护；失败、验证页和限流不伪装成匹配。

可使用私有环境变量 `RESOLVER_MODULE` 指向自建接入模块，导出异步 `identify({serialNumber, brandId, signal})`，返回 `{device, warranty}` 或明确的失败状态。`device` 包含 `displayName`、`modelCode`、可选 `machineType`、不含序列号的 `productUrl`；也可返回严格核实后的 `modelId`。`warranty` 包含硬件保修状态和起止日期，以及分别标记 `base`、`extension`、`service` 的服务条目。软件咨询有效期不得充当硬件保修截止日期。

维修资料按本地优先处理，逐项补充空缺的 CPU/GPU 材料、内存和 SSD 总槽数、槽位规格，以及官方规格和手册链接。材料来源为联想官方 Thermal Grease Matrix；联想规格按准确平台读取 PSREF 官方 HTML/PDF，其他支持品牌可读取已有明确型号关联的官方规格文件。手册通过官方型号文档目录发现并验证链接，不从相近名称或目录中未经核实的 PDF 继承规格。来源无法访问、身份不明确或存在条件配置时保留未知。补全只接收公开品牌、型号、产品编号、机器类型和目录提示，不接收序列号、保修或单机配置。

联网结果和官方链接缓存到私有 SQLite 的 `model_enrichments` 表，重启后保留；同一精确身份并发合并。材料完整但规格或手册缺失仍会补充；只取得链接也会保存。版本未变的完整结果直接复用，未找到的结果24小时后重试，临时失败60秒后重试。默认补全最多8秒，某一来源超时时保留其他来源已经完成的结果、型号和实时保修。型号详情请求也可补资料，列表和评论请求不会批量联网。已有本地数字、规格和链接优先；0个插槽仅在官方明确说明无插槽时使用。官方维修材料的完整来源和适用范围保留在折叠资料中。

维修资料只按完整型号代码、准确厂商产品编号或唯一、明确覆盖全系列的 `machineTypes` 映射。不得给限定 GPU 的资料随意增加整族机器类型。厂商已识别、而资料库未收录的型号仍显示设备身份与保修，未知维修字段留空；其通用型号元数据及准确名称、产品代码别名保存在私有 SQLite 中，重启后仍可按名称或完整型号码搜索。原动态型号合并进已有资料时，通过严格身份别名关联原留言，保留所有旧留言记录；同一别名有歧义时不混合留言。不保存序列号和保修原始响应，不使用示例序列号硬编码识别。

保修明细区分标准保修、延保和其他服务，显示厂商返回的部件、人工与上门服务差异，官方查询入口在新标签页打开。仓库不包含厂商凭据、真实映射、用户序列号、资料库或部署域名。

## 文字留言

留言按型号隔离，默认显示最近两条；发布可填写昵称，空白默认为访客。所有访客均可编辑、删除或撤销本次删除，无需登录或作者认证。删除采用软删除，修改前的内容保存在私有修订表中；列表不显示已删除内容。纯文字、无需审核，不支持图片。本版本不包含更多留言独立页面。服务端限制长度、提交频率与跨来源写入，前端使用纯文本呈现内容。留言数据库保存在私有目录，重启不会丢失。

序列号用于本次厂商查询，不写入留言数据库、浏览器存储、本站访问 URL 或应用请求日志。接口响应不回显序列号。点击官网保修或官网配置时，浏览器在官方域名的链接中携带当前序列号，直接打开对应设备；该链接仅在客户端生成。按需登记识别时使用私有 HMAC 指纹。

## 在 Linux 服务器部署

可使用 GCP、Azure 或其他支持 Node.js 的 Linux VM。

原生部署将源码置于 `/opt/corgi-query`，创建独立的 `corgi-query` 服务用户，将私有资料置于 `/var/lib/corgi-query`。安装 `deploy/corgi-query.service` 前核对本机 Node.js 路径；私有环境配置置于 `/etc/corgi-query/app.env`。服务只监听回环地址，由反向代理提供 HTTPS。

`deploy/nginx.example.conf` 是不含站点身份的反向代理模板。实际域名、证书、原站回退设置、服务器地址和 DNS 配置应保存在服务器配置中，不能提交到此仓库。先在临时入口验证，再切换正式解析，保留旧部署以便回退。

也可使用 Docker：在源码目录外准备私有数据路径，通过私有环境变量设置 `DATA_PATH`，然后运行 `docker compose up -d --build`。数据目录需允许容器的 node 用户读写。容器只向回环地址映射端口，仍需 HTTPS 反向代理。

如果由受信任的反向代理提供客户端地址，开启 `TRUST_PROXY`，并由该代理覆盖 `X-Forwarded-For`。需要限制写入来源时，在私有配置中设置 `APP_ORIGIN` 为正式站点来源。

发布前可给隐私检查追加 `--forbid-string`，检查实际部署标识是否误入源码；真实值只作为命令参数传入，不能写进脚本或文档。
