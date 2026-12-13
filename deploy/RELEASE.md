# Wildboy 发布流程（固定流程）

一条命令完成从质量门禁到生产上线的全部步骤：

```sh
export WILDBOY_DEPLOY_HOST=<服务器地址>   # 一次性；建议写入本机环境
sh deploy/release.sh                      # 完整发布
sh deploy/release.sh --skip-tests         # 紧急修正时跳过 admin 门禁
sh deploy/release.sh --dry-run            # 预演（只打印步骤，不执行）
```

前置条件：本机 `main` 分支且工作区干净；SSH 免密可达服务器（首次配置见 [README](README.md)）；服务器 `/root/Wildboy` 部署检出与 `/root/Wildboy/.env` 机密文件就位。

## 发版前递增版本号

后台和小程序各自维护版本号。发布新版后台前递增 `admin/package.json` 的版本；上传新版小程序前递增 `miniprogram/package.json` 的版本。普通更新默认升补丁号；如已约定其他版本号，使用约定值。可在对应目录运行 `npm version patch --no-git-tag-version`，并把 `package.json` 和 `package-lock.json` 一起纳入本次发布提交。

后台构建会显示包版本和短提交号；短提交号用于定位代码。小程序用更新后的包版本重新构建并上传，常规发版直接使用构建版本，确保微信平台与包内显示一致。设为体验版、提审和发布正式版都在微信公众平台的版本管理中操作。

## release.sh 每一步做什么

| 步骤 | 内容 | 失败处理 |
| --- | --- | --- |
| 0 | 确认 main 分支、工作区干净，打印发布目标 | 阻断 |
| 1 | admin 门禁：`vue-tsc` + vitest + 生产构建 | 阻断（`--skip-tests` 可跳过，仅紧急修正） |
| 2 | 开发机执行 Maven `clean verify`，保留通过测试的 JAR | 阻断 |
| 3 | `git push origin main` 推送 GitHub | 阻断 |
| 4 | SSH 直推服务器 `deploy-staging` 分支并 `--ff-only` 快进 main；上传 `deploy/deploy-steps.sh` | 阻断 |
| 5 | 上传并校验 JAR，沿用原 API 镜像重建容器。构建管理后台并刷新公网 HTTPS 配置 | API 启动或本机冒烟失败时恢复上一套运行配置。管理后台步骤超时 10 分钟 |
| 6 | 验证两个公网域名的读取请求与 7 MiB 视频入口鉴权 | 阻断 |

步骤 4 通过 SSH 同步部署文件。只部署后端时，从开发机运行 `sh deploy/deploy-api.sh`。

## 迁移与数据库安全

- API 容器启动时 Flyway 自动校验并迁移；生产库当前在 V23。
- **涉及 `server/src/main/resources/db/migration/` 新增迁移的发布**，先做预检：临时库写入生产 `flyway_schema_history` 的 checksum，用新迁移文件跑一次 Flyway `validate`（参考 2026-11-14 的做法），避免校验失败导致 API 起不来。
- 已应用的迁移必须保留原文件和校验和。新增迁移使用新版本号。
- API 切换前，服务器用 Python 3 检查当前 JAR。若运行的是缺少 V43.1–43.3 的 V44 早鸟版，暂存目录会生成 `rollback.jar` 和 `compose.rollback.yml` 供自动恢复。兼容包包含旧版应用和原始迁移，继续使用严格校验。

## 回退

```sh
# 代码回退到某个提交（例：122aee7）后按同流程发布即可：
git revert <bad-commit>          # 推荐：正向回退
# 或强制回到历史点（需确认无他人提交）：
git reset --hard <good-commit> && git push origin main --force-with-lease
sh deploy/release.sh --skip-tests
```

- 管理后台产物挂载在 nginx 容器上，可单独运行服务器侧的 `deploy/deploy-steps.sh` 刷新。
- 数据库由 Flyway 管理：回退代码不会回滚已应用的迁移；涉及删列/删表的新迁移需确认旧代码兼容后再发布。
- 机密文件（`.env`、AnyService 凭据）在服务器上不入库，发布与回退均不影响。

## 检查与证据

- 每次发布的烟雾检查输出保留在服务器 `/root/deploy-run.log`。
- UI 类发布建议在本地先跑 `tests/e2e/admin-redesign-browser.cjs`（隔离 API + Vite，覆盖 7 视口 18 路由），把报告目录记入当次发布说明。

### V57：用户删除
删除释放原登录身份，但保留原账号编号和关联业务记录。已产生订单的历史微信支付身份只用于原交易核验与履约，不能再用来登录旧账号。后台用户管理仅向正式管理员提供删除入口，服务端再次校验操作者、会话和目标角色。

上线前核对合成账号删除、同身份重新注册、旧会话失效和旧订单的微信支付身份读取。V57 生效后，不要把旧版 JAR 仅补入迁移脚本作为回滚版本：旧版代码不会读取旧订单的历史支付身份。回滚须使用支持 V57 和历史支付身份读取的制品，或按备份恢复整套数据并先核对部署后新增业务数据。不得在生产环境用真实用户执行冒烟删除。

### V59：新活动发布提醒
新活动提醒默认关闭，独立于行前和活动变更提醒。在微信公众平台添加适用的一次性订阅模板，按 [.env.example](../.env.example) 设置独立模板 ID 和对应字段。含地点的模板填写活动名称、开始时间、地点和模板要求的发起方。仅含活动名称、报名开始时间和发起方的模板需留空地点字段，系统会用发布时间作为报名开始时间。

确认配置后将 `WILDBOY_ACTIVITY_PUSH_ENABLED` 设为 `true`。未启用或模板配置不完整时，活动仍可发布，系统保留用户订阅。

启用后，普通发布和复制后立即发布都会自动为发布前已订阅的用户创建发送记录。发布与入队在同一事务中完成，提交后由后台任务分批发送。每次订阅仅用于一场活动，同一活动对同一用户最多发送一次。升级不会自动补发历史活动。

在后台「消息管理 → 新活动发布提醒」选择活动，可查看发送状态。仅当活动尚未开始且有符合条件的用户没有发送记录时，才可使用「补发提醒」。微信返回结果不明时不会自动重试。生产验证不要触发真实用户订阅或推送。
