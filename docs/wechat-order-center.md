# 微信电商订单（订单中心）接入说明

微信对交易类小程序（运动户外属第二批强制名单）要求接入「发货信息管理」与「订单中心」能力，未按规范接入会被限制支付功能。本文记录 Wildboy 的接入现状、上线前人工步骤与代码能力。

## 现状

| 能力 | 状态 | 位置 |
| --- | --- | --- |
| 微信支付 V3（JSAPI/关单/查单/退款/回调验签） | ✅ 已接入 | `server/.../WechatPayService.java` |
| 发货信息管理（upload_shipping_info / is_trade_managed / 物流编码表） | ✅ 已接入，失败退避重试 + 后台补报 | `WechatShippingService`、`ShippingReportService`、后台 `/shipping-reports` |
| 订单中心：订单数据同步 | ✅ 自动（微信支付交易自动同步，无需逐单上报；旧版 upload API 已下线） | — |
| 订单中心：订单详情跳转路径 | ✅ 本次接入 | `WechatOrderCenterService.updateOrderDetailPath`，后台「基础配置 → 微信电商订单」一键配置 |
| 订单中心：小程序订单详情落地页 | ✅ 本次新增 | `pages/order-detail/index`（支持 `no=${商品订单号}&channel=1` 深链；装备/活动订单统一解析） |
| 确认收货闭环 | ✅ 本次接入 | weappOrderConfirm 组件 + 服务端 get_order 复核（`POST /api/v1/order-center/orders/{id}/confirm-receipt`）+ 发货满 72 小时且已登记实际快递签收时间后，由 `notify_confirm_receive` 提醒（`OrderConfirmReminderJob`，每单一次） |
| 微信消息推送（trade_manage_* 事件） | ⏸ 暂缓（用户确认，不影响支付与结算） | — |

## 上线前人工步骤（代码之外，必做）

1. **商户号关联**：微信支付商户平台提交商户号与小程序 AppID 的关联申请。
2. **交易结算管理确认**：小程序后台「支付与交易 → 微信支付」完成交易结算管理确认（对关联的所有商户号完成订单管理授权或解绑）。后台状态卡会显示完成度（`is_trade_management_confirmation_completed`）。
3. **签署订单中心授权协议**：小程序后台「支付与交易 → 订单管理」签署；未签署时配置路径会返回 10060034。
4. **配置订单详情路径**：后台「基础配置 → 微信电商订单 → 配置订单路径」，使用默认值
   `pages/order-detail/index?no=${商品订单号}`（必须包含占位符，微信跳转时替换为商户订单号）。
5. **类目与资质**：确认小程序类目覆盖实物电商（运动户外），具备对应资质。
6. **IP 白名单**：服务器出口 IP 需在小程序后台「开发管理 → IP 白名单」中，否则 access_token 获取失败（40164）。

## 运行开关

- `WILDBOY_SHIPPING_ENABLED` 控制发货上报和订单中心调用，默认关闭。关闭期间，已确认订单保留结果，待确认订单等待微信复核。
- `.env.example` 已列出该变量；`docker-compose.yml` 与 `deploy/compose.production-api.yml` 透传。

## 行为要点

- 订单数据展示在微信「我 → 服务 → 购物消费 → 小程序购物订单」，由支付交易自动同步（JSAPI 下单的 `description` 作为商品描述、`out_trade_no` 用于跳转）。
- 结算：实物订单用户确认收货后结算，未确认则发货后 T+10 自动确认；虚拟商品（活动报名）T+2。
- 服务端使用 `get_order` 复核确认收货。只有状态 3（确认收货）或 4（交易完成）才写入可信的 `receipt_verified_at`。旧版的 `receipt_confirmed_at` 保留供审计，后台按批复核历史记录。
- 管理员在网页后台“订单与发货”按承运商记录填写实际签收时间。请求以 Unix 秒传递 `received_time`。历史订单也可补录。微信受理或返回 10060030（已用过提醒机会）时记录完成，暂时失败每小时重试，最多八次。已退款、签收时间无效等情况停止重试，后台订单可查看状态及最近错误码。旧版未核实的尝试时间保存在 `legacy_reminder_attempt_at`。[微信签收提醒接口](https://developers.weixin.qq.com/miniprogram/dev/server/API/order_shipping/api_notifyconfirmreceive.html)
- 已发货的微信订单可在上报尚未核实成功时提交运单更正。系统先通过 `get_order` 核对微信运单及重新发货机会。确认成功后再更新用户可见运单，并清空原运单的签收时间。需人工核对的更正可在“发货上报”查看。
- 退款不需要也不允许更新发货管理状态（`order_state=5` 由微信依据退款结果自动维护；对已退款单上传发货会报 10060004）。
- 48 小时发货规范由既有流程满足：后台发货录入即触发 `upload_shipping_info`；活动订单支付成功即虚拟发货。

## 相关端点

- 用户：`GET /api/v1/order-center/resolve?no=`（按订单号解析本人订单）；`POST /api/v1/order-center/orders/{id}/confirm-receipt`
- 管理：`GET /api/v1/admin/wechat-order-center/status`；`PUT /api/v1/admin/wechat-order-center/order-detail-path`
- 管理员可通过 `PUT /api/v1/admin/orders/{id}/shipment` 提交订单版本、物流公司和运单号，通过 `PUT /api/v1/admin/orders/{id}/delivery-signature` 提交订单版本和含时区的 `signedAt`。
- V49 保存待确认的运单更正、收货复核时间和提醒重试结果。
