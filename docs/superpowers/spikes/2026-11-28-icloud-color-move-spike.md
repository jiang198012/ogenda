# iCloud 日历颜色与跨日历移动探针报告 (2026-11-28)

## 结论

- **普通事件用 `MOVE` 换日历：可行**，做 Task 8，跳过 Task 9。
- **带参与者的事件：没测成**（测试邮箱和账号的 Apple ID 是同一个，实际是邀请自己，见下文），`MOVE_POLICY.attendeeMoveAllowed` 保持 `false`。Ogenda 不移动这类事件，用户需要在 Apple 日历里换日历。
- **`calendar-color` 格式**是 `#RRGGBBAA`（大写），`normalizeCalendarColor` 现有测试已覆盖，不用加测试。

## 环境

- 账号：中国区 iCloud（CalDAV 主机 `p205-caldav.icloud.com.cn`），文中用 `<DSID>` 代替账号 ID。
- 测试日历：用户在 Apple 日历里新建的 `Ogenda Probe A`、`Ogenda Probe B`。
- 工具：`scripts/probe-icloud-phase2.mjs`。参与者重试用的是临时脚本，不进仓库：只读列出两个探针日历里的事件，并且只对这两个日历里的资源执行写操作。
- 凭据在运行时从测试 vault 的插件设置里读取。命令行、输出和本文都不含凭据。测试邮箱写作 `<test-mailbox>`。

## 观测

| 项目 | 观测 |
|---|---|
| `calendar-color` 原文（每个日历） | 家庭 `#E6C800FF`；家庭 `#FFCC00FF`；个人 `#34AADCFF`；提醒 `#FF9500FF`；工作 `#CC73E1FF`；Ogenda Probe A `#0088FFFF`；Ogenda Probe B `#FF8D28FF`。另外，有两个日历的显示名都叫「家庭」。 |
| 普通事件 MOVE：状态码、是否返回 ETag、目标 GET 结果、源 GET 结果、移动后 etag 是否变化 | PUT 到 A 返回 201，`ETag: "mx0ai8sd"`。随后 `MOVE`（`Destination` 为 B 下的同名资源，`Overwrite: F`，`If-Match: "mx0ai8sd"`）返回 **201，没有 ETag 头**。GET 目标返回 200，UID 不变，`ETag: "mx0ai9jv"`，**etag 变了**。GET 源返回 404。最后 DELETE 目标返回 204。 |
| 同 UID 在 B 里 PUT（A 里那份还在）：状态码、响应体 | **412**，响应体为空 |
| 先删后建：状态码 | DELETE A 返回 204，随后 PUT B 返回 **201**（`ETag: "mx0aimq5"`），清理时 DELETE 返回 204 |
| 带参与者事件 MOVE：状态码、目标里的 ORGANIZER/ATTENDEE 是否保留 | **未执行**，因为造不出带外部受邀人的事件，见下节。 |
| MOVE 后 10 分钟内两边邮箱是否收到任何邮件 | **未执行**，原因同上。 |

### 造不出带参与者的事件

1. **CalDAV 写入**：`attendee-create` 往 A 里 PUT 了一个事件，带 `ORGANIZER:mailto:<icloud-user>` 和 `ATTENDEE;RSVP=TRUE:mailto:<test-mailbox>`，返回 201，`ETag: "mx0atg1j"`。测试邮箱没收到邀请。随后 GET 这个事件，发现 iCloud 改写了内容：
   - `ORGANIZER` 换成了账号自己的 principal 路径，并带 `EMAIL=<icloud-user>`；
   - `ATTENDEE` 只剩组织者本人（`ROLE=CHAIR`），**外部受邀人被删掉了**。

   principal 的 `calendar-user-address-set` 是 `/<DSID>/principal/`、`/aM…/principal/`、`urn:uuid:<DSID>`、`mailto:<icloud-user>`。这个探针事件已删除（204）；删的时候已没有外部受邀人。
2. **Apple 日历 App**：用户在 Probe A 里新建了一个全天事件，两次添加受邀人 `<test-mailbox>` 并点了"发送"。测试邮箱都没收到邀请，App 里也看不到受邀人。服务器上这个事件始终没有 `ORGANIZER`/`ATTENDEE` 行，`SEQUENCE:0`，etag 一直是 `"mx0b4bos"`，也就是说加受邀人的修改从没传到服务器。

**原因（真机验收时发现）**：`<test-mailbox>` 正是这个 iCloud 账号的 Apple ID。两次都是邀请自己：iCloud 把这个 ATTENDEE 并进了组织者（`ROLE=CHAIR`），日历 App 则根本不保存自己邀请自己。所以上面两次失败都不能说明 iCloud 会丢掉外部受邀人；用真正的外部邮箱做的参与者测试**从未执行**。用户决定不再继续，`attendeeMoveAllowed` 保持 `false`。以后如果要放开，需要用一个不属于这个账号的邮箱重做 Step 4。

## 对实现的影响

- MOVE 成功后，iCloud 会给资源一个新的 etag，而且不在响应里返回。如果沿用移动前的 etag，下一轮同步会把移动后的服务器副本当成"服务器有改动"；这期间的本地编辑会被误判为冲突，带旧 `If-Match` 的更新会得到 412。所以 Task 8 的 `CalDavWriter.moveEvent` 在 MOVE 成功但没带 ETag 时，会 GET 一次目标资源取新 etag；这次 GET 失败也不影响移动本身。测试 fixture 的 MOVE 也模拟了换 etag。
- iCloud 不允许两个日历里出现同一个 UID（返回 412），所以 Task 9 的"先建后删"方案在 iCloud 上本来就走不通。
- 同一账号下日历可能重名，这一点印证了第一期的规则：勾选日历时，如果日历名已被别的日历占作分类，分类默认留空。

## 结论表

| 观测 | 结论 |
|---|---|
| 普通事件 MOVE 返回 2xx，目标 GET 200 且 UID 不变，源 GET 404 | ✅ 满足，做 Task 8，跳过 Task 9 |
| 带参与者事件：MOVE 满足上一条、参与者信息保留、两边都没收到邮件 | 未能验证，属于"其他任何情况"，`attendeeMoveAllowed: false` |
| `calendar-color` 格式不是 `#RRGGBB` 或 `#RRGGBBAA` | 不适用：格式是 `#RRGGBBAA` |
