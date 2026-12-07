# 支付诊断与发货补报可靠性

本次修复不改 `prepayWithRequestPayment`、JSON `package` 或小程序 `wx.requestPayment` 参数，不代表已确认真实微信支付失败的根因。

## 补报状态与重试

- 受理成功写 `REPORTED`，清空后续重试时间。`REPORTED` 或存在 `reported_at` 的记录都不再领取，包括历史状态被错误回退但保留成功时间的记录。
- 无交易号、真正非微信身份、已退款/取消等永久不适用情况写 `SKIPPED`。未知身份查询错误不能当作非微信身份。
- 网络、access_token、开通状态查询错误、物流资料暂不可用写 `FAILED`。自动尝试总预算为 8 次，间隔为 1、5、15、60、240、1440、1440 分钟，耗尽后停止自动外呼。
- 明确“尚未开通”单独记录 `trade_management_not_open`，至少间隔 6 小时重试，同样受总预算约束。
- 开关关闭时保持待办，不领取、不消耗预算。开启后的扫描会接续处理；关闭期间不会把记录改为永久跳过。
- 单实例共享开通探测缓存：查询故障按 1、2、4、8、16、32、60 分钟退避，尚未开通缓存 6 小时，避免每个订单都重复查询。
- 每次扫描最多处理 50 条。人工补报也遵守当前租约和重试时间；已耗尽/永久跳过记录至少冷却 1 分钟后才可人工重试，仍会复核订单资格。

物流公司或运单号填错时，在网页后台“订单与发货”按订单号找到已发货记录，点“更正物流”。系统先对账，再按微信当前状态决定是否上报新运单。更正成功后才更新用户看到的单号。微信已登记相同运单时直接完成对账，重新发货机会耗尽时保留待核对的更正供人工处理。

## 并发与中断

`register` 只在不存在时插入，再读取持久化 ID；重复登记不修改旧状态、次数、错误或成功时间。初次发送、人工补报与自动任务共用领取逻辑。

领取独立提交尝试次数、2 分钟租约和随机尝试令牌。每次完成只能消费当前令牌一次；重复、迟到和过期令牌的结果不回写。进程在领取后中断仍会消耗本次预算并保留退避，租约到期后可恢复；达到上限则留待人工核对。

外呼前重新读取并锁定订单，再锁定报告，检查商城已发货/活动已确认、交易号和退款风险。同步外呼期间保留订单锁，避免退款在检查与发送之间提交。HTTP 连接/读取有超时；处理事务设置 75 秒超时。提交后回调使用独立事务持久化结果，异常兜底也使用独立事务。业务回滚不外呼。

这不能提供跨数据库和微信的分布式“恰好一次”：微信已受理而本地结果提交前进程崩溃时，仍可能补报同一微信交易。已持久化成功的记录不会重新发送；上游结果不明时保留可审计的重试记录。

## V27 历史恢复策略

`V27__shipping_report_recovery.sql` 为未来部署准备，仅恢复以下旧 `SKIPPED` 原因：`disabled`、`not_trade_managed`、`shipping_payload_unavailable`、`no_wechat_identity`。

恢复条件必须全部成立：没有成功时间、次数不足 8、有非空微信交易号及微信身份、商城已发货且物流/明细完整，或活动为 `PAID` 且未被组织者取消，以及不存在状态为申请中、处理中、未知、成功或异常的退款记录。其他记录保持原样，需独立核对，不能全表清零重放。

恢复只改为 `PENDING` 并按每分钟 50 条错峰安排，保留原次数、错误原因和业务数据。真正发送前还会再次检查最新资格。开关关闭时恢复记录会保留到开启后。本轮只在临时测试数据库验证迁移，未对生产执行恢复或部署。

## 支付安全诊断

预配置检查和预支付错误日志只记录随机 `ref`、固定阶段、固定异常分类、安全错误码白名单和合法 HTTP 状态。未知错误码统一记为 `UNKNOWN`。不输出异常 message/stack、完整响应、请求、Authorization、密钥、签名、openid、订单号或个人资料。

客户端保留原 HTTP 状态与错误码，使用通用提示和同一个随机排查编号。运营者可用该编号关联日志；内部配置和上游明文不会返回客户端。诊断覆盖配置、请求构造、SDK 初始化、预支付和响应映射阶段。

## 商品订单支付恢复

- 预支付重试成功、支付回调、或查单得到微信权威的「未支付/查无此单」应答后，都会解除 `reconciliation_required` 待核对状态；只有查询失败、结果不匹配或渠道身份不一致时保留。核对响应返回与数据库已提交状态一致的最新订单。
- `closeOrder` 失败且微信 `ORDER_NOT_EXIST` 时不再永久占用库存：按活动订单同等的缺席确认纪律处理——订单过期 60 秒后、两次独立探测（间隔至少 60 秒）都查无此单，才认定微信从未建单，取消订单并回补库存（`payment_not_found_at` 记录首次探测，V28 迁移新增）。首次探测或未到期成熟时取消请求返回 `PAYMENT_UNCERTAIN` 并保留库存，由过期任务每 5 分钟自动重试。
- 缺席确认必须核对原支付商户/AppID（提交支付意图时记录，V30 迁移新增 `payment_merchant_id`/`payment_app_id`/`payment_gateway_seen`）：切换商户号后别家渠道的「查无此单」不能证明本渠道从未建单；预支付成功或查单命中即置「曾见网关订单」，此后查无此单永不释放库存；渠道身份未知的在途订单保留库存交人工核对。跨商户重试支付同样被 `PAYMENT_UNCERTAIN` 拒绝，防止旧渠道订单在途时换渠道重复建单。
- 用户主动取消在缺席未确认前同样返回 `PAYMENT_UNCERTAIN`；已支付/已关闭的微信单仍分别按对账成功或正常取消处理，行为不变。

## 退款重新申请（商城）

被拒绝（REJECTED）或被微信关闭（CLOSED）的退款单可以重新发起申请：进行中的申请仍幂等返回，`own` 接口优先展示进行中记录。V29 迁移把「每订单一条退款」的全局唯一约束放宽为「每订单最多一条进行中」的部分唯一索引，终态记录保留为历史。迟到的网关回调不能复活已终结申请。小程序订单页退款弹窗同样只对 REJECTED/CLOSED 开放重新提交，进行中（待审核/退款中/待核对/异常）与已退款不放开。

## 收货确认与提醒

- 确认收货在单个事务内持有订单行锁完成微信 `get_order` 复核与落库，复核期间退款/取消无法插队改写状态；落库带 `SHIPPED` 状态守卫并复读校验，订单已退款等场景整体回滚拒绝。
- 微信支付订单必须取得有效的平台确认收货结果才落库；集成关闭、缺少配置、跳过核验或调用失败均拒绝本地确认，且不修改订单。
- 订单发货满 72 小时且已有实际快递签收时间时，任务用该时间的 Unix 秒值提交 `received_time`。微信返回 0 或 10060030 时记录 `confirm_reminded_at`。暂时失败每小时重试，最多八次。平台确认已退款或拒绝签收时间等情形停止自动重试，后台可查看原因及更正签收时间。[微信签收提醒接口](https://developers.weixin.qq.com/miniprogram/dev/server/API/order_shipping/api_notifyconfirmreceive.html)

## 验证方式

后端以既有 Java 21、Maven 和缓存依赖离线运行；集成与迁移测试使用临时 EmbeddedPostgres，微信接口全部模拟。重点测试包括失败恢复、开关切换、历史过滤/错峰、重复登记、并发领取/完成、过期令牌、成功不回退、退款锁、异常兜底提交和诊断脱敏。实际执行结果以本次提交报告为准，测试通过不能代替微信真机支付或生产根因排查。

## Follow-up verification safeguards

- Real WeChat receipt confirmation rejects skipped verification, including disabled integration.
- Payment verification and closing require the original merchant/AppID identity before any gateway request. Unknown legacy identities retain stock for manual reconciliation.
- Positive gateway evidence survives an unsuccessful close, preventing a later not-found response from releasing reserved stock.

## 发货管理闭环补充（消息推送、预警、对账、消息跳转）

- **消息推送接收**（`/api/v1/wechat/messages`，`WechatMessagePushController`）：按官方规范实现 GET 验证（sha1(token,timestamp,nonce) 字典序拼接，回显 echostr）与 POST 事件接收；明文模式验 `signature`，安全模式验 `msg_signature` 并 AES-256-CBC 解密（密文结构 random(16B)+len(4B 网络字节序)+msg+appid），解密后校验尾部 appid 归属，跨小程序密文重放被拒。发货信息管理四类事件（催接入、48 小时催发货、结算通知、管控提醒）写入 `audit_event`（`actor_id=system`，仅事件名与订单标识，不落 openid/消息文本）；客服用户消息按下述方式转接，其余事件确认接收不入库。Token/EncodingAESKey 未配置时端点一律 503，绝不在无验签下接收。上线需在 mp 后台「消息推送」配置 URL/Token/EncodingAESKey（数据格式 JSON，推荐安全模式），对应环境变量 `WECHAT_PUSH_TOKEN`/`WECHAT_PUSH_AES_KEY`。
- **微信客服转接**：保留 JSON 安全模式的共用推送配置。已验签的文本、图片和小程序卡片消息回包指示微信将原消息转到人工客服工具；自有服务的内层为 `transfer_customer_service` XML，外层为 JSON 安全回包，按微信要求使用 32 字节 PKCS#7 填充。仅交换访客与小程序路由标识，不存储、打印或回显消息正文；进入会话等事件仍只返回 `success`。小程序管理员需绑定客服人员；请用另一微信账号发一条测试消息，确认已绑定的客服能在官方客服工具接收并人工回复。转接不等于自动回复。参见[官方转发说明](https://developers.weixin.qq.com/miniprogram/dev/framework/open-ability/customer-message/trans.html)及[消息推送规范](https://developers.weixin.qq.com/miniprogram/dev/framework/server-ability/message-push.html)。
- **本地 48 小时发货预警**（`OrderShippingOverdueJob`，扫描间隔 `wildboy.orders.shipping-due-scan-ms` 默认 10 分钟）：微信平台对超 48 小时未发货订单催办；本地在 24h/40h 两级各告警一次（`SHIPPING_DUE_24H`/`SHIPPING_DUE_40H` 审计事件），仅限有微信交易号的实物订单，退款处理中不告警；运营看板新增 `shippingDueSoon`/`shippingOverdue` 计数，超时订单进入异常列表（kind=SHIPPING）。与官方催办推送互补兜底。
- **消息跳转路径**（`set_msg_jump_path`）：管理后台「基础配置-微信电商订单」可设置发货/确认收货消息点击后的跳转页面；校验仅接受小程序页面路径（拒绝完整 URL），微信会在路径后追加 transaction_id 等参数，路径为空或不存在时仍跳平台默认页。
- **微信订单对账**（`get_order_list`）：管理后台按支付时间/状态（1-6）/openid 直通查询微信侧支付单（lastIndex 翻页，page_size 上限 100），用于核对发货/确认收货/结算与纠纷标记；仅作对账，不回写本地订单。

### 商城现场自提
- 基础配置 → 商城自提：默认关闭；开启前填写对买家公开的领取说明。说明只是约定方式，订单不自动绑定活动。
- 结算选择现场自提：只填写取货人和手机号，不需要配送地址。订单保存当时的取货说明；之后关停不影响已下单订单。
- 订单与发货 → 待自提：核对买家出示的订单号，实际交货后点击「确认已自提」。不要提前确认，也不用填写运单。
- 已付款订单使用微信发货管理的用户自提类型（4）异步同步；免支付订单没有微信交易，不会发起上报。上报失败从现有发货上报入口核对；不能重复交付。
- 真机验收应在目标版本另用授权的实际测试订单，验证买家订单和微信交易的状态；自动化测试不代替微信线上结算。
