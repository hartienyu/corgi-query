# 厂商保修接入情况

核对日期：2026-11-02。这里区分“能打开官方页面”“能识别型号”“能自动返回保修日期”。它们不是同一能力。本文不包含厂商凭据、用户序列号或部署设置。

| 品牌 | 本站自动查询情况 | 官方入口与限制 |
| --- | --- | --- |
| 联想 | 已接通型号、保修日期、出厂配置 | [大陆支持官网](https://newsupport.lenovo.com.cn/guardeploySearch.html)，公开网站接口可能变动 |
| 技嘉 | 试接适配器已实现；服务器访问返回 HTTP 403，当前回退官网 | [快速保修查询](https://www.gigabyte.cn/Support/Consumer/Warranty/Check)，官方明确无需注册或登录；其他访问环境曾返回 `status:0,data:null`，不能据此认定服务器已接通 |
| 惠普 | 已接通型号；未自动取得保修日期 | [官方保修页](https://support.hp.com/cn-zh/check-warranty)，已测试的保修请求要求官网验证 |
| 戴尔 / 外星人 | 正式 API 适配器已实现，未配置授权 | [官方保修页](https://www.dell.com/support/contractservices/zh-cn/)；需 TechDirect 审核并开通 Warranty Management API，未获密钥时不发请求 |
| 华硕 / ROG | 官方页面查询 | [保修查询](https://www.asus.com.cn/support/warranty-status-inquiry/)，当前网页调用 reCAPTCHA Enterprise |
| 苹果 | 官方页面查询 | [保障状态](https://checkcoverage.apple.com/?locale=zh_CN)，尚未接通本站自动查询 |
| 雷蛇 | 新增品牌、官方型号目录及支持链接；保修未自动接通 | [官方支持](https://mysupport.razer.com/app/warranty-support/)，服务器请求转浏览器检查页，普通浏览器可打开；未验证出可靠的匿名保修接口 |
| 宏碁 | 官方页面查询 | [大陆保修入口](https://www.acer.com.cn/ac/zh/CN/content/servicequery)，尚未核实可供本站使用的返回接口 |
| 微星 | 官方账号页面查询 | [保修服务](https://account.msi.com/zh-Hans/services/warranty-book)，未接通后台接口 |
| 小米 / REDMI | 官方服务入口 | [小米服务](https://www.mi.com/service)，未接通后台保修日期查询；驱动页识别型号不等于查到保修 |
| 机械革命 | 官方小程序查询 | [官方说明与二维码](https://www.mechrevo.com/cn/policy)，通过“机械革命服务”绑定设备查看权益 |

## 戴尔正式接入

申请入口：[Dell TechDirect API 说明](https://www.dell.com/support/contents/en-us/article/product-support/self-support-knowledgebase/technologies-and-tools/techdirect/self-dispatch-and-apis)。注册 TechDirect 后申请 API 服务，并明确选择 Warranty Management；审批通过后的订阅和凭据才可用于调用。仅注册账号不能视为已获准访问。

`providers/dell.mjs` 使用 Dell 官方 OAuth 和 Asset Entitlements v5 路径。将获准的 `DELL_WARRANTY_CLIENT_ID`、`DELL_WARRANTY_CLIENT_SECRET` 放入部署环境的私有配置后重启服务；不要放到网页、目录 JSON 或 Git 仓库。当前未配置凭据，不应将此品牌标为“已接通”。上线前须用有效设备验收身份、服务明细及主要硬件保修截止日期。

适配器只接受返回的 Service Tag 与请求完全一致的记录。基础硬件服务和延保单独计算；意外保障、软件服务、未来尚未开始的合约不延长当前硬件保修。无法分类的服务保留在明细中，整体状态保持未知。Token 仅在内存中短时复用，不保存设备查询响应。

## 惠普 API 申请条件

[HP Warranty API 官方说明](https://developers.hp.com/hp-warranty-api)当前面向有 HP 客户经理的大型企业设备管理，需人工审核；明确不向替客户查询的 IT 服务商、第三方软件服务以及个人开放。此维修查询网站不能假定注册 HP 开发者账号就能申请成功。公开官网仍可查询，本站目前仅自动识别型号，保修日期需要官网完成验证。

## 验收和回退

技嘉新增适配器按当前官方客户端字段 `productName`、`snCode`、`warrantyEndDate` 解析，并核对原始序列号。官方只返回到期日时，本站不推算开始日期。日期按官方客户端使用的 UTC+8 保修日结束计算。服务器环境分别核对大陆和全球官方入口均返回 HTTP 403，不能算自动接通；真实成功响应仍待验收。合成测试验证解析及异常处理，不替代实机验证。

厂商验证码、限流、拒绝访问和授权不足均不返回“没有这台电脑”或“已过保”。失败时保留输入，展示对应原因和官方新标签页入口。厂商查询不会因为增加本地型号条目而自动获得保修能力。所有原始序列号仅供本次请求使用，不写入型号资料或应用日志。
