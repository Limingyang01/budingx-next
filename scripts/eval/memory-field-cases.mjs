// Independent initial holdout. Preserve all original labels and negatives between runs.
export const fieldEntries = [
  {"id":"M01","title":"Atlas 计费系统的金额精度","body":"Atlas Billing 项目中所有金额统一以整数分存储，接口也传 cents。只有展示时才转换为元，禁止使用浮点数参与结算。"},
  {"id":"M02","title":"Atlas 地图离线资源","body":"Atlas Maps 是外勤人员使用的地图应用。离线瓦片按城市下载，保留最近使用的三个城市，超过容量时优先淘汰最久未访问的地图。"},
  {"id":"M03","title":"Atlas Billing Webhook 重试规则纠正","body":"之前记成了回调失败最多重试五次，实际已经改为三次，间隔分别为 1 分钟、10 分钟和 1 小时。收到 HTTP 409 时直接结束，避免重复入账。"},
  {"id":"M04","title":"PR review preferences","body":"I prefer code reviews to lead with reproducible bugs and their impact. Include file paths and line numbers. Skip cosmetic suggestions unless they affect readability or violate an established convention."},
  {"id":"M05","title":"线上故障通报偏好","body":"给业务团队同步事故进展时，先说哪些用户受到影响、当前恢复程度和下次更新时间。根因尚未确认时明确写调查中，避免提前下结论。"},
  {"id":"M06","title":"Go 并发测试约定","body":"对 Go 服务修改共享状态或 goroutine 生命周期后，提交前执行 go test -race ./...。偶发失败要保留随机种子和失败日志，方便复现数据竞争。"},
  {"id":"M07","title":"UI 中文排版偏好","body":"桌面客户端的中文界面默认使用系统字体，正文至少 14px。表格里较长的文件名允许中间省略，必须保留扩展名和开头的项目编号。"},
  {"id":"M08","title":"EU tenant data residency","body":"Customer records for European tenants must stay in the Frankfurt region. This restriction also applies to database backups, search indexes and exported reports. Cross-region replication is disabled."},
  {"id":"M09","title":"导出任务队列积压处理","body":"报表导出超过十分钟还在排队时，先检查 export-worker 的消费速率和死信队列。如果数据库连接池已经耗尽，先降低并发，直接扩容消费者会加重故障。"},
  {"id":"M10","title":"桌面端导出成功却找不到文件","body":"桌面应用显示导出完成但下载目录为空时，优先检查用户上次选择的保存位置。客户端会记住最近一次另存为的目录，任务详情里的打开所在文件夹可以直接定位结果。"},
  {"id":"M11","title":"SSO certificate rotation","body":"For the staging identity provider, upload the new SAML signing certificate before retiring the old one. Keep both certificates active for 24 hours so cached metadata can refresh without interrupting sign-in."},
  {"id":"M12","title":"测试环境登录回调地址纠正","body":"上次排查时给出的 /auth/callback 已经过期。QA 环境浏览器登录现在使用 /sso/return，桌面客户端仍使用自定义协议回跳。修改白名单时要区分两端。"},
  {"id":"M13","title":"Orchid 数据库迁移约束","body":"Orchid 服务必须支持新旧版本同时运行。删除数据库列要拆成两次发布，第一轮停止读写旧字段，确认所有旧实例下线后，第二轮才能执行 DROP COLUMN。"},
  {"id":"M14","title":"Orchid deployment rollback","body":"If the error rate exceeds 2% for five consecutive minutes after a rollout, revert the application to the previous image tag. Leave the database schema in place and record the deployment ID in the incident timeline."}
]

export const fieldQueries = [
  {"query":"Atlas 的钱是按元还是按分传给后端？","expected":["M01"]},
  {"query":"Atlas 离线地图最多能存几个城市","expected":["M02"]},
  {"query":"计费回调失败不是重试五次吗？现在到底几次，409 怎么处理？","expected":["M03"]},
  {"query":"PR review","expected":["M04"]},
  {"query":"我希望你审代码的时候优先指出什么，哪些意见可以省掉？","expected":["M04"]},
  {"query":"服务还没恢复，原因也不清楚，怎么跟业务方汇报比较合适？","expected":["M05"]},
  {"query":"Go race","expected":["M06"]},
  {"query":"UI 文件名太长怎么截断","expected":["M07"]},
  {"query":"Can we copy EU customer backups to another region?","expected":["M08"]},
  {"query":"欧洲客户生成的报表能不能放到法兰克福以外的机房？","expected":["M08"]},
  {"query":"导出一直排队，数据库连接也用完了，要不要多开几个 worker？","expected":["M09"]},
  {"query":"电脑上提示已经导出好了，可是下载文件夹里什么都没有，去哪找？","expected":["M10"]},
  {"query":"staging SSO 轮换签名证书时旧证书留多久","expected":["M11"]},
  {"query":"QA 浏览器登录白名单还填 /auth/callback 吗","expected":["M12"]},
  {"query":"Orchid 新旧实例共存期间可以直接删掉不用的表字段吗？","expected":["M13"]},
  {"query":"Orchid 发布后错误率持续升高，应用怎么回滚，数据库结构和旧字段怎么办？","expected":["M13","M14"]},
  {"query":"Atlas 计费系统支持哪些信用卡品牌？","expected":[]},
  {"query":"What's the office Wi-Fi password for visiting contractors?","expected":[]}
]
