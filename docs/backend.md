# Wildboy 后端

## 技术选择
- Java 21 LTS + Spring Boot 3.5.16（成熟兼容线，不声称最新大版本），Spring MVC / Security / JDBC。
- PostgreSQL + Flyway 数据迁移。报名容量使用 PostgreSQL 行锁和事务，不是内存计数。
- Maven 3.9.x。API `/api/v1`，端口 8080，JSON 直接返回。时间 ISO-8601 带偏移，数据库 TIMESTAMPTZ，前端按 Asia/Shanghai 展示。
- 原生小程序调用 `wx.login` 后仅将临时 code 发到服务端；服务端固定官方域名 `https://api.weixin.qq.com/sns/jscode2session` 交换身份。OpenID/session_key 不发前端，AppSecret 不入库、不入日志、不进前端。

官方参考：[Spring Boot 3.5 系统要求](https://docs.spring.io/spring-boot/3.5/system-requirements.html)、[微信 code2Session](https://developers.weixin.qq.com/miniprogram/dev/OpenApiDoc/user-login/code2Session.html)。微信文档抓取受限，正式接入还须通过官方控制台和真实小程序联调；当前未作真实微信认证成功承诺。

## 启动
```
export DATABASE_URL=jdbc:postgresql://localhost:5432/wildboy
export DATABASE_USER=wildboy
export DATABASE_PASSWORD='your-local-secret'
export ADMIN_USERNAME='your-admin'
export ADMIN_PASSWORD_HASH='your-bcrypt-hash'
export WECHAT_APP_ID='your-appid'
export WECHAT_APP_SECRET='your-appsecret'
# 管理后台允许的精确 Origin，逗号分隔，不使用通配符。
export CORS_ORIGINS=http://localhost:5173
mvn verify
mvn spring-boot:run
```
配置名可见 `server/.env.example`。不要将真实 `.env` 或凭据提交到 GitHub。生产不启用 dev profile。通过 HTTPS 反向代理发布，并限制 API 请求体、连接和登录请求频率。

### 调用微信服务端接口
向 `api.weixin.qq.com` 发请求的 RestClient 统一经 `WechatApiClients.create` 创建，不要各自 `RestClient.builder()`。请求体必须按定长（`Content-Length`）发送：JDK 的 HttpClient 默认把请求体按 chunked 分块发送，微信对分块传输的 POST 直接回 HTTP 412 且没有响应体，表现为取令牌成功（GET）而所有带请求体的 POST 失败。没有请求体的 GET 不受影响。本机若开着会改写请求的代理工具则复现不出来，回归测试见 `WechatApiClientsTest`。

### 管理员密码
`ADMIN_PASSWORD_HASH` 是 BCrypt hash，建议 cost 12；不是明文密码。可在受信任本地环境通过 Spring Security `BCryptPasswordEncoder(12).encode(password)` 生成，将 hash 放在部署环境变量。密码不要作为命令行参数或写进 shell 历史。已有 Python bcrypt 环境可执行以下交互式脚本，仅输出 hash：
```
python3 -c 'import bcrypt,getpass; print(bcrypt.hashpw(getpass.getpass("Admin password: ").encode(),bcrypt.gensalt(rounds=12)).decode())'
```
账号、hash 任一缺失，管理登录返回 503，不启用默认管理员密码。

### 本地演示
`SPRING_PROFILES_ACTIVE=dev` 才允许 `POST /auth/dev-login {"role":"ADMIN"}` 或 USER，并在空库生成明确标注“演示”的四类活动。即使单独将 dev-login-enabled=true，默认/生产 profile 仍拒绝；与 prod 同时开启也拒绝。演示登录不应开放公网。正式环境不自动造活动、用户或装备库存。

## 业务约束
1. 草稿、已发布、已取消；公开列表仅已发布，公开详情允许已发布/已取消。后台能见草稿。
2. title<=120，summary<=300，description<=20000，location/meetingPoint<=200，gallery<=12，capacity 1–10000。
3. 图片只允许 HTTPS 或 `/assets/` 路径，前端展示普通文本，不能当 HTML 执行。没有服务端 URL 抓取或开放上传。
4. endAt>startAt，registrationDeadline<=startAt；发布时开始/截止均须在未来。已开始活动不能通过改日期重新激活。
5. 活动创建/普通编辑的兼容 DTO 仍使用 priceCents=0，草稿可通过独立价格接口设置收费。收费报名走独立活动订单，currency CNY；免费活动保留原报名流程。装备商品以独立订单销售，金额由服务端按商品快照计算；支付状态只能经可信微信支付通知推进，不伪造支付或退款状态。
6. 免费报名每用户每活动一条主记录，可包含多位参与人。填写姓名、手机号，活动要求时再填写身份证号。相同请求返回原报名（200），新报名或取消后重报返回 201。人员写入、容量、用户唯一性和状态变更在同一事务中处理。
7. 用户读取和取消本人报名。管理员查看活动名单，收费参与者在活动订单中查看。公开活动对象不含参与者资料，要求证件时服务端校验出生日期、校验码和同单重复证件。
8. 用户可在报名截止前自助取消。活动取消后，已确认的免费报名同步转为已取消，名额释放，历史记录保留。后台可删除没有报名、订单或通知历史且已解除引用的草稿和已取消活动。
9. 编辑/发布/取消必须携带 version。活动报名变化也增加 version，因此管理员遇409应刷新再编辑，不自动覆盖。
10. GET `/activities/{id}/registrations/me` 返回当前用户有效报名或 JSON null；取消历史在 `/me/registrations` 可见。

## 商城与微信支付

商品和订单使用独立 `product`、`shop_order`、`shop_order_item` 表。下单按排序后的商品行锁检查并扣减库存，服务端重算价格，保存商品与金额快照。订单仅所有者可读，管理员发货要求 PAID；待支付取消时若已发起预支付，先调用微信关单再恢复库存。

微信支付使用官方 `wechatpay-java` SDK 的 JSAPI 下单和通知解析，采用微信支付公钥模式。需配置：

```
WECHAT_PAY_MERCHANT_ID=商户号
WECHAT_PAY_PRIVATE_KEY_PATH=/run/secrets/apiclient_key.pem
WECHAT_PAY_MERCHANT_SERIAL_NUMBER=商户证书序列号
WECHAT_PAY_PUBLIC_KEY_PATH=/run/secrets/wechatpay_public_key.pem
WECHAT_PAY_PUBLIC_KEY_ID=微信支付公钥ID
WECHAT_PAY_API_V3_KEY=APIv3密钥
WECHAT_PAY_NOTIFY_URL=https://你的API域名/api/v1/payments/wechat/notify
```

商户私钥、公钥文件通过部署密钥卷挂载，路径必须在容器内可读；不要将密钥提交到仓库或复制到小程序。回调必须是公网 HTTPS，且商户平台与小程序 AppID 已正确绑定。配置不完整返回 503，开发账号不能代替真实 OpenID 发起支付。`wx.requestPayment` 成功不等于已入账，只有验签、解密并核对商户/订单/金额后的 SUCCESS 通知才将订单改为 PAID；重复通知幂等处理，冲突进入人工核对而不自动放行。

已实现已支付且未发货订单的全额退款申请、管理员审核和微信退款结果核对，详见 [运营功能](operations.md)。发票、购物车和物流跟踪尚未实现；不要以发货状态代替真实物流操作。

## 安全边界
- 256-bit 随机 bearer token；数据库仅保存 SHA-256 hash。管理员8小时、用户7天到期。请求不得把 token 写日志。
- 仅通过服务端微信交换建立 USER 身份，不能由客户端 openid/role 提升。管理员使用独立 BCrypt 登录。
- Stateless bearer 模式不用 Cookie 认证，因此关闭 CSRF；精确 Origin CORS，不允许 credentials 通配符。
- 每实际远端 IP 每分钟最多20次登录 POST，忽略不可信转发头；单实例内存限流是基础保护，多实例及公网应加网关级集中限流。失败返回统一错误；微信 URL 中的 secret 不在异常响应/日志打印。
- 数据库连接使用最小权限账户，报名姓名、身份证号、手机号属于私密资料，身份证号属于敏感个人信息。部署需设置传输与备份加密、严格访问权限、留存/删除政策，并在隐私协议中明确身份核验用途；当前不采集健康信息，未成年人参与规则需运营方另行明确。
- 审计表仅记录 actor/entity/action/time，不保存报名姓名、身份证号、手机号、密码或上游敏感响应。历史报名迁移前未收集的身份证号以空值保留，新报名必须填写有效值。

## 验证
`mvn verify` 使用 Zonky Embedded PostgreSQL 实际运行 PostgreSQL，不是 H2，也不要求 Docker。Linux 非 root 运行；首次从 Maven Central 下载官方依赖中的 PostgreSQL 二进制。覆盖 HTTP权限、生产关闭dev-login、数据库Flyway、重复报名/取消重报、20人并发争3名额、同用户并发、乐观锁、报名截止、活动取消联动、支付拒绝、令牌hash/过期、真实密码校验等。

`LocalSmokeServer` 是 test-only QA入口，不打进正式jar，用于启动真实 PostgreSQL + 8080 HTTP dev服务让独立端到端测试接入。生产Jar启动验收仍应使用生产环境参数和独立数据库。

当前已实现微信支付 V3、全额退款及小程序订阅消息队列，但商户开通、密钥配置、订阅模板和真实扣款/退款/通知联调仍需运营方完成。订阅消息默认关闭，站内消息可查询，不保证微信送达。范围不包括装备购物车、微信公众号消息、用户资料删除后台。

### 本轮实际验证记录（2026-10-26）
- Java 21.0.13 / Maven 3.9.11，`mvn verify` 成功，13 个 PostgreSQL 14.19 集成测试全通过，0 跳过。
- 独立 HTTP 端到端验收 29 项通过，包括完整发布/编辑/报名/取消、权限、容量、分页与资产响应。
- 实际启动最终 Spring Boot 可执行 JAR（不是只启动测试类）：新 PostgreSQL + Flyway 成功，Tomcat8081、health UP、公开活动/首页接口、支付关闭检查通过，进程已正常关闭。
- 本机不支持 Unix-domain socket，所以嵌入式数据库测试使用其官方配置关闭 Unix socket、通过127.0.0.1 TCP连接；Mockito 使用官方 subclass mock-maker避免动态 JVM attach，未修改或跳过验收断言。
- 尚未真实微信 AppID/code 登录、微信开发者工具预览、真机报名或正式服务器部署。数据库测试版本与生产镜像版本可能不同，发布前须在目标 PostgreSQL 版本做一次部署验收。

## 后台身份与全局筛选

网页后台使用 `POST /api/v1/auth/admin` 登录，通过 `GET /api/v1/me` 校验身份。服务端按 `ADMIN` 角色授权 `/api/v1/admin/**`。小程序使用微信登录，展示该账号的报名和订单。

- `GET /api/v1/admin/activities?status=DRAFT|PUBLISHED|CANCELLED`：可选全局状态筛选，可与 `category`、`page`、`size` 组合。不传 `status` 返回全部状态。无效状态返回 400。
- `GET /api/v1/me/registrations?status=CONFIRMED|CANCELLED`：仅当前用户，按全库匹配记录筛选后分页。不传返回全部状态；无效状态返回 400。
- 两者 `total`、`hasMore` 均依据数据库中的完整筛选结果计算，不是前端当前页过滤。
- 管理员名单只对管理员可见，活动取消后保留取消报名历史；公开活动接口不返回参与人姓名或电话。

本次移动管理增量已运行 `mvn verify`：19 项真实 PostgreSQL 集成测试，0 失败/错误/跳过。新增覆盖普通用户对全部管理路由的拒绝、伪造 role/header、过期管理员会话、真实管理员 HTTP 登录与创建/编辑/发布/取消/名单流程，以及两类全局状态筛选的分页与用户隔离。最终可执行 JAR 已连接独立 PostgreSQL 启动，健康、公开首页/活动、支付关闭和匿名管理访问 401 冒烟通过。这不代表真实微信登录、真机或生产部署已验证。

### Order reliability and recovery

- New clients send a stable `requestId` (8–80 ASCII letters/digits/underscore/hyphen) to `POST /orders`. Same owner/key and normalized payload returns the original order without re-reserving stock; different payload returns `409 IDEMPOTENCY_CONFLICT`. The field is optional only for legacy-client compatibility. `GET /orders/by-request/{requestId}` is owner-scoped recovery after a lost response; it returns 404 if no committed order exists. Never put address, phone or identity information in a request ID.
- Orders expire after 30 minutes (`expiresAt`), with at most 10 unpaid orders per owner. A minute-based worker closes expired orders. It reserves each retry for five minutes independently of gateway rollback so uncertain orders cannot starve the remainder of a batch.
- Payment intent is committed before calling WeChat. Prepay, cancellation, expiry and notifications serialize on the order row. The same order number is reused. Prepay includes the same gateway expiry time. A failed/unknown gateway close never releases inventory; a verified successful query reconciles payment, and a verified CLOSED query permits release. NOT_EXIST after an uncertain prepay is deliberately not proof that a late request cannot create a payable order.
- Configuration missing before prepay does not mark an order initiated. Unknown gateway orders remain reserved and retried; monitor `Order expiry deferred` logs and pending orders past `expiresAt`, then reconcile through the merchant console. Do not manually set CANCELLED or restock until gateway final state is established. This conservative recovery can retain stock during an outage and is intentional to avoid accepting payment for released stock.
- No real merchant credentials or live payment were used by the regression suite; gateway mocks plus real PostgreSQL exercise timeout, concurrency, idempotency and rollback.

### 收货地址

`V8` 增加按账号隔离的地址簿，最多 20 条。`GET /api/v1/me/addresses` 返回 `{items:[{id,recipientName,phone,address,isDefault}]}`；`POST` 新增（201），`PUT /{id}` 修改，`DELETE /{id}` 删除（204）。输入为姓名、手机号、完整地址与 `isDefault`。姓名 2–40 字、手机号为中国大陆 11 位、地址 5–300 字；所有操作必须登录，不能访问其他账号地址。

首条自动设为默认；切换默认及删除后的默认递补在同一事务内完成，并按账号串行化写入。非空地址簿始终保留一个默认地址。修改、删除地址簿不改变已创建订单的收货快照。接口禁止缓存；地址不写入操作日志，生产存储、备份与传输应按既有个人信息保护配置管理。

### 微信登录与支付确认

参考 Pike 的微信接口隔离、错误分类及主动查单流程，保留 Wildboy 当前协议确认和用户会话隔离，不复制其账号配置、凭据或自动登录行为。微信登录 code 使用服务端交换；客户端校验完整会话响应，取消、切号或超时后丢弃迟到结果。微信繁忙、限流、配置错误与无效 code 分别返回可识别错误，不输出微信敏感响应。

`POST /api/v1/orders/{id}/verify` 仅允许订单本人主动查询微信并核对交易，返回最新订单。客户端支付弹窗成功后最多确认四次；也可从结算结果或订单列表点击“刷新支付结果”。只有服务端核实的支付状态作为成功依据。查询失败或状态不明保留订单和库存，不自动新建订单、取消或重付。地址簿和既有订单快照保持不变。

真实微信登录、商户支付和通知域名联调仍需部署环境的有效配置，本轮仅使用合成测试身份、签名/密文与隔离数据库，不启用实际收款。

## 会员与收费活动增量

V15–V17 分别增加会员等级、商城价格快照和活动独立订单，沿用恢复包的迁移编号与校验和。V18–V22 对应已合入的管理员配置、候补退休、联系人、微信角色和商品分类及原价。V23 增加活动支付尝试和查单记录，用于安全释放超时未付款订单的名额，并补充报名历史和待支付订单索引。新库按编号迁移。见 [会员设置与金额规则](memberships.md) 和 [收费活动订单](activity-orders-api.md)。

运行过 V44 早鸟版本的数据库若仅缺 V43.1、V43.2 或 V43.3，API 启动时会按顺序补齐这些迁移并继续升级。此路径沿用 Flyway 的校验和检查，保持默认的严格版本顺序。

API 按 Flyway 历史中的 V47 脚本选择迁移目录，保留已执行的 V47 及其校验和。新库和已有建议装备 V47 的数据库通过 V47.1 增加快递签收字段。已有快递签收 V47 的数据库通过 V50.1 增加建议装备字段。

若既有库已经应用 V18–V22，且经 `flyway_schema_history` 确认缺少 V15–V17、其余校验和匹配，备份后可仅在首次升级设置 `SPRING_FLYWAY_OUT_OF_ORDER=true`，让 Flyway 补执行这三条迁移。升级完成后移除此环境变量，再以默认配置验证。使用隔离 PostgreSQL 验证了这条路径及历史订单价格回填。
