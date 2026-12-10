# 厂商保修接入情况

核对日期：2026-12-08。这里区分“能打开官方页面”“能识别型号”“能自动返回保修日期”，并区分中国大陆与海外渠道。它们不是同一能力。本文不包含厂商凭据、用户序列号或部署设置。

| 品牌 | 本站自动查询情况 | 中国大陆官方入口 | 海外 / 国际官方入口与限制 |
| --- | --- | --- | --- |
| 联想 | 已接通国行+海外型号与保修日期（国行未命中或缺失保修时自动回退海外 `pcsupport.lenovo.com` `getIbaseInfo`）及国行出厂配置 | [大陆支持官网](https://newsupport.lenovo.com.cn/guardeploySearch.html) | [国际保修查询](https://pcsupport.lenovo.com/us/en/warranty-lookup)，已实测自动返回海外保修日期与服务明细 |
| 技嘉 | 试接适配器已实现；服务器访问大陆/全球入口均返回 HTTP 403，当前回退官网 | [大陆快速保修查询](https://www.gigabyte.cn/Support/Consumer/Warranty/Check) | [国际保修查询](https://www.gigabyte.com/Support/Consumer/Warranty)，官方明确无需注册或登录 |
| 惠普 | 已接通型号（国行 `cn-zh` 未命中 204 时自动回退海外 `us-en`）；保修日期需官网验证，客户端带参直达结果页 | [大陆官方保修页](https://support.hp.com/cn-zh/check-warranty) | [国际官方保修页](https://support.hp.com/us-en/check-warranty)，客户端可携带型号/SN 跳转 |
| 戴尔 / 外星人 | 正式 API 适配器已实现（未配置授权）；客户端输入 7 位 Service Tag 时支持带参直达官网概览页 | [大陆官方保修页](https://www.dell.com/support/contractservices/zh-cn/) | [国际支持页](https://www.dell.com/support/home/en-us)；需 TechDirect 审核开通 Warranty Management API |
| 华硕 / ROG | 试接适配器已实现（`eu-rma.asus.com` 表单 + CSRF，无验证码；住宅 IP 实测 HTTP 200，云主机 IP 触发 CloudFront 429 时自动回退官网） | [大陆保修查询](https://www.asus.com.cn/support/warranty-status-inquiry/) | [国际保修查询](https://www.asus.com/support/warranty-status-inquiry/) |
| 苹果 | 官方页面查询 | [大陆保障状态](https://checkcoverage.apple.com/?locale=zh_CN) | [国际保障状态](https://checkcoverage.apple.com/?locale=en_US) |
| 雷蛇 | 官方页面查询（服务器请求触发浏览器检查页） | [官方支持](https://mysupport.razer.com/app/warranty-support/) | 同左（全球统一入口） |
| 宏碁 | 已接通全球匿名型号识别（`service.acer.com` `/api/asset/validate`，支持 22 位 SN 与 11 位 SNID）及海外支持区域保修；国行保修回退官网验证 | [大陆保修入口](https://www.acer.com.cn/zbcx)（旧 `/ac/zh/CN/content/servicequery` 已 404） | [国际保修查询](https://service.acer.com/warranty/en/US) |
| 微星 | 官方账号页面查询 | [大陆保修服务](https://account.msi.com/zh-Hans/services/warranty-book) | [国际保修服务](https://account.msi.com/en/services/warranty-book) |
| 小米 / REDMI | 官方服务入口（需滑块/图形验证码 `captcha.hd.mi.com`） | [小米真伪与保修查询](https://www.mi.com/service/imei) | [国际防伪/保修查询](https://www.mi.com/global/verify/) |
| 机械革命 | 官方服务页/小程序查询（SN 校验接口 `/authed/repair_orders/verify_serial_number` 强制登录态 401） | [官方服务支持](https://www.mechrevo.com/cn/service) | 暂无独立海外保修入口 |

## 戴尔正式接入

申请入口：[Dell TechDirect API 说明](https://www.dell.com/support/contents/en-us/article/product-support/self-support-knowledgebase/technologies-and-tools/techdirect/self-dispatch-and-apis)。注册 TechDirect 后申请 API 服务，并明确选择 Warranty Management；审批通过后的订阅和凭据才可用于调用。仅注册账号不能视为已获准访问。

`providers/dell.mjs` 使用 Dell 官方 OAuth 和 Asset Entitlements v5 路径。将获准的 `DELL_WARRANTY_CLIENT_ID`、`DELL_WARRANTY_CLIENT_SECRET` 放入部署环境的私有配置后重启服务；不要放到网页、目录 JSON 或 Git 仓库。当前未配置凭据，不应将此品牌标为“已接通”。上线前须用有效设备验收身份、服务明细及主要硬件保修截止日期。

适配器只接受返回的 Service Tag 与请求完全一致的记录。基础硬件服务和延保单独计算；意外保障、软件服务、未来尚未开始的合约不延长当前硬件保修。无法分类的服务保留在明细中，整体状态保持未知。Token 仅在内存中短时复用，不保存设备查询响应。

## 惠普 API 申请条件

[HP Warranty API 官方说明](https://developers.hp.com/hp-warranty-api)当前面向有 HP 客户经理的大型企业设备管理，需人工审核；明确不向替客户查询的 IT 服务商、第三方软件服务以及个人开放。此维修查询网站不能假定注册 HP 开发者账号就能申请成功。公开官网仍可查询，本站目前仅自动识别型号，保修日期需要官网完成验证。

## 验收和回退

技嘉新增适配器按当前官方客户端字段 `productName`、`snCode`、`warrantyEndDate` 解析，并核对原始序列号。官方只返回到期日时，本站不推算开始日期。日期按官方客户端使用的 UTC+8 保修日结束计算。服务器环境分别核对大陆和全球官方入口均返回 HTTP 403，不能算自动接通；真实成功响应仍待验收。合成测试验证解析及异常处理，不替代实机验证。

厂商验证码、限流、拒绝访问和授权不足均不返回“没有这台电脑”或“已过保”。失败时保留输入，展示对应原因和官方新标签页入口。厂商查询不会因为增加本地型号条目而自动获得保修能力。所有原始序列号仅供本次请求使用，不写入型号资料或应用日志。
