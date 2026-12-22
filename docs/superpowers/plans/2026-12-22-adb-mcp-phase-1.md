# Android ADB MCP 第一阶段开发计划

> 2026-12-22 · 批次 A 已按用户授权在本地完成开发和批次验证，B–E 尚未开始。后续按 `superpowers:executing-plans` 逐项推进。提交、推送和发布需另行授权。

**目标**　在已有 10 个工具的基础上完成 F01–F12，证明单台 Android TV 的操作、日志、画面和文件可关联，多设备、断线和取消不造成串机或误清理。

**架构**　保留单进程 stdio 和现有入口。先补测试、命令执行与设备绑定，再接入各工具。日志和录屏共享会话状态与资源回收，各自负责文件格式和终止语义。

**技术栈**　TypeScript 5、NodeNext、Node.js 22/24、MCP SDK 1.x、Zod 3、Node 内置测试和 ADB。仅 XML 解析建议新增生产依赖，候选 `saxes`，引入前核对 NodeNext 导入、许可证、DTD 行为及锁文件差异。

**设计依据**　[第一阶段设计方案](../specs/2026-12-22-adb-mcp-phase-1-design.md)。分支 `dev`，代码基线 `0e0b543`，npm 1.0.1。本轮执行批次 A，以下为本地工作区验证记录。

## 全局约束

- 保留 `adb://version`、`adb://devices` 和原有 10 个工具。每增加入口，都在同一任务更新 `test/release.mjs` 的精确名称集合、工具描述及 README。最终 17 个，不能改成只检查数量。
- 锁文件 SDK 1.9.0 和安装包实际消费的兼容版本都要走 stdio 握手。新增结果用 `content` 中的 JSON 文本或 image，旧接口按设计第 3、5 节判断首块内容。保留 `mcpName`、shebang、`dist/index.js` 入口和版本一致性检查。
- 现有 `npm test` 依赖设备，不能作为无人值守离线测试。T00 起使用模拟 ADB，真机测试显式指定设备和目录。禁止自动连接局域网设备、执行全局断开或清理公共设备目录。
- 所有 ADB 进程通过 runner，`ADB_PATH` 优先。短命令默认 15 秒，传输、安装和下载 120 秒，输入范围 100–300000 ms，普通文本上限 10 MiB。取消后给子进程 2 秒退出，整个服务退出最多等 10 秒。
- 文件根来自 `ADB_MCP_OUTPUT_DIR` 和 `ADB_MCP_INPUT_DIR`，默认 `~/.android-adb-mcp/artifacts`。`ADB_MCP_MAX_FILE_BYTES` 默认 512 MiB，内联文件或图片 4 MiB，PNG 最大 64 MiB。保留持久文件，只清理本次私有暂存。
- 任务只活在当前进程。每设备最多一个日志会话、一个录屏会话，进程最多 8 个活动后台任务。终态上限 64 条、30 分钟。超过限制可观测，不能无提示覆盖。
- 分支同步不等于发布。各任务以独立可审查差异为边界，提交与发布沿用用户授权范围。后续如获准提交，按任务拆分，不把格式化、版本升级或其他项目改动夹入。

## 复核重点

| 风险 | 防止遗漏的用例 | 归属 |
|---|---|---|
| SDK 请求取消后没有响应，子进程却仍在运行 | `abort_reaps_child` 检查子进程退出、锁释放和后续调用 | T01 |
| 设备名称未变，实际连接已替换 | `same_serial_new_transport` 拒绝继续上传、按键和录屏清理 | T02、T11 |
| 校验通过后，其他请求抢先创建同名文件 | `destination_created_during_pull` 确认原文件未改动 | T04 |
| 搜索分页中发生轮转，同时又写入新匹配行 | `rotated_search_snapshot` 验证缺口和固定上界 | T08 |
| 录屏到时、主动停止和客户端退出重叠 | `record_finish_race` 验证一次收尾，PID 复用时零误杀 | T11、T12 |

## 批次、依赖和验收节点

按交付依赖排期，F 编号沿用用户优先级清单。人日为单人开发与自测的初步估算，未计入等待设备、特定厂商适配和发布审批。完成 T02、T07 后分别用实测结果校正。

| 批次 | 任务 | 预计人日 | 完成后可演示的场景 |
|---|---|---|---|
| A 基础与连接 | T00 → T01 → T02 → T03 | 3–5 | 有目标地连接、查询并取消，目标异常时停止 |
| B 证据文件 | T04 → T05 | 2–3 | 本地文件往返及 AI 查看真实 PNG |
| C 持续日志 | T06 → T07 → T08 | 3–5 | 采集、翻页检索、停止后打开文件 |
| D TV 交互 | T09 → T10 | 2–4 | 遥控器导航，比较按键前后窗口和控件 |
| E 录屏与集成 | T11 → T12 → T13 | 4–6 | 双设备演练，日志、按键、截图与 MP4 互不干扰 |
| 合计 | 14 个可验收任务 | **14–23** | 含离线、安装包与已授权设备的验收 |

T02 后可独立推进 T03、T04、T06。T07 依赖 T04 的产物管理和 T06 的解码器，T09 依赖 T04，T11 依赖 T07 的会话管理。T13 汇总全部结果。若按并行方式工作，共享的注册、测试清单和 README 按合入顺序复核，不能覆盖其他批次。

## 文件与接口地图

| 路径（仓库内） | 变动与职责 |
|---|---|
| `src/index.ts`、`src/types.ts` | 逐步迁出业务逻辑，保留服务器组装、资源、工具注册、旧 schema 和 SDK 类型 |
| `src/core/runner.ts`、`result.ts` | 新增执行、取消、错误及内容块适配 |
| `src/core/target.ts`、`artifacts.ts`、`sessions.ts` | 新增目标租约、文件归属、有限生命周期 |
| `src/tools/devices.ts`、`transfer.ts`、`screenshot.ts` | 设备、路径传输、截图 |
| `src/tools/logcat.ts`、`log-store.ts`、`log-session.ts` | 单次查询、分段存储与游标、采集控制 |
| `src/tools/ui.ts`、`foreground.ts`、`keyevent.ts` | UI 快照、窗口与按键 |
| `src/tools/record.ts`、`mp4.ts` | 录制控制和容器检查 |
| `test/support/`、`test/offline/`、`test/device/` | 模拟器和驱动、离线契约与故障注入、显式真机验收 |
| `test/release.mjs`、`package.json`、`package-lock.json`、`.github/workflows/release.yml`、`README.md` | 清单、递归打包、依赖、工作流和用法 |

下文签名是建议的 TypeScript 边界。`Call` 为 `{signal:AbortSignal,deadline:number}`，deadline 为单调毫秒。`Target` 为 `{serial:string,transportId?:string,generation:number}`。`Artifact` 为 `{localPath:string,bytes:number,sha256:string}`。`SessionView` 至少含 `sessionId,kind,device,state,startedAt` 及可选终态结果、原因。具体工具的 input 类型由 Zod schema 推导。请求级 schema 使用 SDK 支持的对象字段，跨字段互斥在回调前统一校验，不能把 `.refine()` 后的对象强转为 `.shape` 而丢失校验。

## 执行方法

每个任务按“写用例 → 观察预期失败 → 实现 → 重跑 → 审查差异”进行。`单测 X` 表示以下命令，将 X 换为任务写明的文件名，不含扩展名。涉及多个测试文件时逐个执行。T00 建立脚本后，每批补跑完整离线验收。缺依赖、错误目录、环境不可用不算有效的失败用例。

```bash
npm run build && node --test test/offline/X.test.mjs
npm run test:offline
git diff --check
```

下列断言片段使用 T00 测试驱动。`call` 返回原始 MCP 响应，`data` 解析成功 JSON 的 data，`errorCode` 先确认 isError 再读取错误码。示例序列号 A、B 均来自模拟器。

## A. 基础与连接

### T00　锁定原有契约并建立离线测试

**涉及文件**　新增 `test/support/fake-adb.mjs`、`test/support/client.mjs`、`test/offline/legacy.test.mjs`。修改 `package.json`、`test/release.mjs`。先读 `test/test-client.ts` 对首块文本的断言。

- [x] 用 Node 内置 `node:test` 建立 `openFixture(scenario): Promise<Fixture>`。每个测试独享临时目录，生成名为 adb 的可执行模拟入口，使用绝对 Node 路径。显式给 StdioClientTransport 设置 `env.PATH` 和 `env.ADB_PATH`，PATH 只包含模拟入口。模拟器记录 argv、进程开始/退出、模拟设备文件，支持延迟、stderr、断线和分块输出。任何未声明的命令失败，不委托系统 ADB。
- [x] 写 `legacy_contract`，验证 10 个旧名字全部存在、两个资源可读、devices 表头、旧 XML、截图首文本、Base64 首块、AM/PM 参数和 Shell 错误。先让模拟器故意缺少版本响应，确认测试能查出错误来源。恢复后原代码应通过。新增工具只在发布清单中逐项追加。
- [x] 定义 `npm run test:offline` 为编译后运行 `node --test test/offline/*.test.mjs` 以及隔离 PATH 的发布握手。`test/release.mjs` 支持显式传入模拟环境，不得继承真实设备。驱动在 finally 关闭 stdio 和本次临时目录。
- [x] 跑 `单测 legacy` 和全量脚本。验收不依赖主机 ADB，断言模拟器的调用记录非空，零跳过。保留原 `npm test` 作为需设备的手工入口。

**T00 记录**　在指定的 dev 工作区执行，不新建分支。T00→T01 提供独立 PATH 与进程事件，T01→T02 共用 Call 信号和截止时间，T02→T03 共用设备快照与连接租约。故意移除模拟版本后 legacy_contract 失败，恢复后通过。`npm run test:offline` 1/1，发布握手 10 项。

### T01　统一执行与取消 · F07

**涉及文件**　新增 `src/core/runner.ts`、`src/core/result.ts`、`test/offline/runner.test.mjs`，修改 `src/index.ts`、`src/types.ts` 和 `package.json` 的 files。依赖 T00。

- [x] 写 `abort_reaps_child`、`timeout_wall_clock`、`adb_path_wins`、`stderr_warning`、`byte_limit`。先跑 `单测 runner`，确认旧实现忽略 ADB_PATH 或取消。用外层测试超时和 finally 清场，防止故意阻塞留下进程。
- [x] 实现 `runText(argv:string[],ctx:Call):Promise<ExecResult>` 和 `spawnAdb(argv:string[],ctx:Call):RunningAdb`。后者提供二进制 stdout、受限 stderr、`closed` Promise 和幂等 `terminate()`。统一接入启动检查、两个资源和所有工具。实现 `jsonResult(data,meta):CallToolResult` 及 `toolError(code,details):CallToolResult`。长流由独立控制器拥有。
- [x] 将 `dist/*.js` 改成覆盖根入口及嵌套模块的 `dist/**/*.js`。模拟 ADB 退出码 0 写入警告仍能得到有效 stdout，非零不能因出现 Success 标识误判。断言日志没有原始 shell 内容。
- [x] 重跑 `单测 runner`、`单测 legacy`，检查中止后模拟子进程已退出，下一次请求成功。`npm pack --dry-run --json` 中同时有 `dist/index.js` 和 `dist/core/runner.js`。

**T01 记录**　旧代码上 6 个 runner 用例全部失败，接入统一执行器后 `npm run test:offline` 7/7 通过。`npm pack --dry-run --json` 包含入口、runner 与 result。SDK 在客户端取消后不保证返回业务错误，实际校验子进程退出和随后调用。

### T02　固定目标和隔离操作 · F12

**涉及文件**　新增 `src/core/target.ts`、`test/offline/target.test.mjs`，修改 `src/index.ts`。依赖 T01。

- [x] 写 `same_serial_new_transport` 和无设备、单设备、双设备、一台在线另一台离线、unauthorized、无 transport ID、并发两次同类写入用例。跑 `单测 target`，证明旧逻辑可能派发无选择器命令。
- [x] 实现 `listDevices(ctx):Promise<DeviceRow[]>`、`resolveTarget(device,ctx):Promise<Target>`、`checkTarget(target,ctx):Promise<void>`、`targetArgs(target):string[]` 和 `acquire(target,resource):Release`。资源释放用 finally，主机连接变更另持端点锁。所有旧设备工具在首次动作前解析一次，后续步骤复核但不重选。
- [x] 重跑 `单测 target`，核对模拟器记录。明确指定 A 后只能出现 A 的选择器。A 中途被替换时返回 TARGET_CHANGED，B 上没有派发或清理。冲突时报 BUSY，解除后可再次申请。

```js
assert.equal(errorCode(await call('adb_shell', {command:'id'})), 'DEVICE_AMBIGUOUS')
assert.equal(fixture.deviceCalls().length, 0)
```

**T02 记录**　5 个目标隔离用例先失败再通过。`npm run test:offline` 12/12 通过，模拟清单含未授权、离线、同名换 transport、A 掉线 B 仍在和并发写入。未对真机执行写操作。

### T03　主机端连接和设备信息 · F03、F04

**涉及文件**　新增 `src/tools/devices.ts`、`test/offline/devices.test.mjs`，修改注册、设备列表 schema 和发布清单。依赖 T02。

- [x] 写 `connect_zero_exit_offline`、`disconnect_requires_endpoint`、`reconnect_busy`、`partial_info`，提供 TCP、USB、模拟器、IPv6 和厂商缺失属性的设备列表。`单测 devices` 应先因缺少对应工具失败。
- [x] 实现 `changeConnection(input,ctx):Promise<ConnectionResult>` 与 `deviceInfo(target,ctx):Promise<DeviceInfo>`。注册 `adb_connection` 和 `adb_device_info`，复用 T02 列表解析供 `adb_devices.format=json`。对相同端点的活动租约、已连接、已断开和超时逐项处理。
- [x] 重跑 `单测 devices`。确认连接失败不会误报成功，重连先断再连且不使用全局命令，缺少密度仍可读型号。跑批次离线验收，单独交付到此时清单为 12 项。

**T03 记录**　2026-12-22 在 dev 的 0e0b543 上进行本地开发，尚未发布。旧版缺少连接、设备画像和列表 JSON，模拟用例先失败。完成后确认 12 个工具，保留两个资源。以下是批次 A 复核结果。

| 检查 | 结果 |
|---|---|
| Node 24.14.0、26.5.0，锁文件 SDK 1.9.0 | `npm run test:offline` 各 32/32，均包含构建和隔离发布握手 |
| 新打包 tgz 在仓库外离线安装，SDK 1.32.3、Zod 3.25.76 | 12 项精确清单，离线测试 32/32，未引用工作区 dist |
| 原始 `npm test` | 模拟设备通过，HOME 等操作只在模拟器中执行 |
| 实际安装包只读查询，Platform Tools 36.0.2 | 2 台 USB、1 台 TCP。SDK 28、34、28，与各自 getprop 一致。省略目标返回 DEVICE_AMBIGUOUS |
| 连接、断开、重连和故障注入 | 只在模拟环境验证。未断开真实设备。V1、V2 的完整验收仍待授权场景执行 |

**审查与修正**　延迟快照跨越重连、观察到同序列号掉线重现、并发关闭 stdio 遗留子进程、跨工具同路径写入、主机名解析为 IP、轮询超时阶段缺失均已补失败用例后修复。另回归发布版本的 namespace 和调试日志脱敏。

**实现取舍**　复用本计划跟踪任务，未新建工作树或另建进度表。为解决 T02 同路径冲突，提前把默认截图和 XML 的远端路径改成随机独占名称，显式 UI 输出保留，不删除。完整文件提交策略由 T04、T09 承接。真机列表出现前导零 IPv4，按 ADB 返回的原始序列号识别，不擅自改写为其他地址。无 transport ID 时无法发现两次观察之间完全不可见的瞬断，锁仅覆盖当前服务进程。

## B. 文件和图片

### T04　路径传输与文件生命周期 · F02

**涉及文件**　新增 `src/core/artifacts.ts`、`src/tools/transfer.ts`、`test/offline/transfer.test.mjs`，修改两项旧 schema 和注册。依赖 T02。

- [ ] 写 `destination_created_during_pull`、`pull_persists`、`push_one_source`、`reject_symlink_escape`、`cancel_transfer`。先跑 `单测 transfer`，复现关闭 Base64 后无持久文件。模拟同名文件、含空格和中文路径、空文件、目录、空间不足、超限、远端不支持安全提交。
- [ ] 实现 `resolveInput(path):Promise<string>`、`reserveOutput(path?,suffix?):Promise<PendingFile>`。`PendingFile` 暴露 `tempPath,commit():Promise<Artifact>,discard():Promise<void>`。按设计 4.3 和 5.3 校验真实父目录及文件类型，提交前再次验证，竞争创建时失败，不依赖先 exists 再覆盖式 rename。
- [ ] 实现 `pullFile(target,input,ctx)` 和 `pushFile(target,input,ctx)`，二者返回 `Promise<CallToolResult>`。路径与 Base64 校验在默认值应用之前完成。对新远端路径先独占暂存再提交，大小和哈希分块计算，失败只回收自有暂存。旧 Base64 的行为单独回归。
- [ ] 重跑 `单测 transfer`。模拟 16 MiB 文件往返，字节一致，MCP 仅返回元数据。原有文件在中途冲突、取消、磁盘满后仍可读取。对越界输入断言未发出传输命令。

### T05　AI 可读截图 · F01

**涉及文件**　新增 `src/tools/screenshot.ts`、`test/offline/screenshot.test.mjs`，修改 `src/index.ts` 中旧描述和 `src/types.ts` 中的模式字段。依赖 T04。

- [ ] 写 `png_default_and_legacy`、`oversized_png`、`malformed_png`、`fallback_cleanup`，先跑 `单测 screenshot`，验证原实现没有图片块。使用可解码的测试 PNG 与截断、错误签名、伪造长度样本。
- [ ] 实现 `capturePng(target,ctx):Promise<PendingFile>` 和 `formatScreenshot(file,input):Promise<CallToolResult>`。优先二进制直读，识别不支持后按设计降级。转出 inline 前检查尺寸和长度，file 模式完成提交，其余模式回收非持久文件。去除旧描述中的仅供人查看限制。
- [ ] 重跑 `单测 screenshot` 和全量脚本。显式 base64 不添加前缀，默认首块与旧测试兼容，超大图片返回可追踪文件或明确错误。

```js
const {content} = await call('dump_image', {device:'A'})
assert.match(content[0].text, /Screenshot captured/)
assert.equal(content[1].type, 'image')
assert.equal(content[1].mimeType, 'image/png')
assert.deepEqual(Buffer.from(content[1].data, 'base64'), fixture.png)
```

## C. 日志采集和检索

### T06　修复即时日志尾窗 · F05

**涉及文件**　新增 `src/tools/logcat.ts`、`test/offline/logcat.test.mjs`，修改原 `adb_logcat` 参数解析与注册。依赖 T02。

- [ ] 写 `terminal_newline`、`utf8_split`、`multiline_stack`、`unsupported_tail`、`forbidden_filter`。先跑 `单测 logcat`，输入 `one、two、three` 三行并以换行结尾，请求 2 行时应暴露只返回一行的问题。
- [ ] 实现 `decodeLines(stream):AsyncIterable<LogLine>` 和 `readTail(target,input,ctx):Promise<CallToolResult>`。解码器保存未完成 UTF-8 和最后的非空片段，处理超长行。新设备下推 `-t N`，遇到明确不支持再用 `-d` 流式保留尾窗。保留 tag、buffer、pid 等允许的过滤参数，动作冲突在调用前拒绝。
- [ ] 重跑 `单测 logcat`。验证 `lines` 默认与 0 为 50、负数或超过 2000 报错，超过 10 MiB 的模拟输出不导致全量缓存崩溃。256 KiB 截断明确可见。设备断线不得作为参数不支持进行二次采集。

```js
const reply = await call('adb_logcat', {device:'A', lines:2})
assert.equal(reply.content[0].text, 'two\nthree')
assert.deepEqual(fixture.lastDeviceArgv(), ['logcat','-t','2'])
```

### T07　会话管理与持续采集 · F05、F07、F12

**涉及文件**　新增 `src/core/sessions.ts`、`src/tools/log-session.ts`、`src/tools/log-store.ts`、`test/offline/sessions.test.mjs`、`test/offline/log-session.test.mjs`。修改 `src/index.ts` 退出处理和工具清单。依赖 T04、T06。

- [ ] 写 `one_owner_per_device`、`cancel_before_start_ack`、`eof_drains_children`、`stop_twice`、`bounded_rotation`、`disk_full`。先跑 `单测 sessions` 和 `单测 log-session`，覆盖空闲无日志时启动、设备端立即报错、用户取消与自动到时竞争。
- [ ] 实现 `reserve(kind,target):Session`、`get(kind,id,device?):Session`、`findLatest(kind,device):SessionView`、`finish(id,reason):Promise<SessionView>` 和 `shutdown():Promise<void>`。按设计 5.7 处理无 ID 的 status、保留期和上限。采用单一终态 Promise，退出路径统一处理 stdin end/close、SIGINT 和 SIGTERM。
- [ ] 实现 `openLogStore(session):Promise<LogStore>`，提供 `append(line),flush(),close()` 和分段元数据。以 16 KiB 单行、8 MiB 单段、4 段限制写入。先写成功再更新高水位。关闭流再封存有效字节数和文件摘要。通过可注入的小分段阈值做快速轮转测试，另测一次真实边界。
- [ ] 注册 `adb_log_session` 的 start、status、stop、cancel。`startLog(input,ctx):Promise<SessionView>` 启动前台管道，检查 spawn 错误和早退，不以收到第一行作为唯一成功条件。使用独立 1–3600 秒计时器，默认 600 秒。启动后到达的错误写入终态。采集器与查询请求分别持有取消信号。
- [ ] 重跑两组单测并检查 A 和 B 同时采集、同一设备重复启动失败、status 在采集时可读、取消后日志保留、stdin EOF 后无存活模拟进程。写入失败只终止对应会话，终态可解释缺口。

### T08　增量读取与字面检索 · F06

**涉及文件**　扩展 `src/tools/log-store.ts`、`src/tools/log-session.ts`，新增 `test/offline/log-query.test.mjs`。依赖 T07。

- [ ] 写 `cursor_resume`、`rotated_search_snapshot`、`no_match_progress`、`foreign_cursor`、`page_boundary_utf8`，先跑 `单测 log-query`。模拟搜索首屏后新增匹配行，下一页不能把新行纳入原快照。
- [ ] 实现 `queryLog(store,input,ctx):Promise<LogPage>`。页对象含 `records,nextCursor,hasMore`，search 另含 `endSeq`。游标校验会话、动作、条件、范围和保留边界。分页按扫描位置推进，先检查加入记录后的 JSON 字节数，再消费该匹配行。对管理器的旧会话可在保留期内继续读取已关闭日志。
- [ ] 补齐 read、search 的 schema 和说明。测试最大 200 条、响应 256 KiB、扫描 1 MiB、时间半开区间、关键词长度与返回空页。读页与删除旧分段竞争时要么读完持有的分段，要么明确报缺口。
- [ ] 重跑 `单测 log-query` 和全量脚本。在 T07 默认 4 段轮转后，过期游标得到 CURSOR_EXPIRED、新游标和缺失区间，不能出现重复 seq 或悄悄跳行。

```js
const p1 = data(await call('adb_log_session', {action:'read',sessionId,limit:2}))
const p2 = data(await call('adb_log_session', {action:'read',sessionId,cursor:p1.nextCursor,limit:2}))
assert.deepEqual([...p1.records,...p2.records].map(r => r.seq), [1,2,3,4])
```

## D. Android TV 交互

### T09　UI 查询与前台状态 · F08、F10

**涉及文件**　新增 `src/tools/ui.ts`、`src/tools/foreground.ts`、`test/offline/ui.test.mjs`、`test/offline/foreground.test.mjs` 和 `test/support/fixtures/ui/`。修改现有 `inspect_ui`、注册、依赖清单及锁文件。依赖 T04。

- [ ] 写 `preserve_user_output`、`query_intersection`、`snapshot_expired`、`reject_doctype` 和 `activity_differs_from_window`。准备电视桌面、弹窗、权限拒绝、厂商变体、多显示器、损坏 XML、自绘节点缺失等最小脱敏样本。先跑 `单测 ui`、`单测 foreground`。
- [ ] 实现 `dumpUi(target,ctx):Promise<string>` 和 `parseUi(xml):UiNode[]`，独占临时路径，复用 T04 的远端提交规则。限制 4 MiB、10000 节点、128 层，测试 DTD、畸形 bounds、XML 实体和中文。保留旧 XML 与旧 Base64 两种返回，用户输出文件不参与临时清理。
- [ ] 注册 `adb_ui_query`，实现 `queryUi(target,input,ctx):Promise<UiPage>`。存储带时间戳的最近快照，offset 大于 0 必须核对 snapshotId、目标与查询条件。超时 30 秒、换设备或快照已替换时明确返回重新查询指引。筛选后仍使用原树的 index 和 parentIndex。
- [ ] 注册 `adb_foreground`，实现 `parseForeground(activity,windows):Foreground`。单独保留来源和采样时间，仅 includeNode 时抓 UI。窗口与 Activity 不同要完整展示，UI 抓不到不能抹掉已知窗口。
- [ ] 重跑两组单测。确认无匹配、空树、解析失败、权限不足可区分。模拟用户输出已存在时，旧内容保留且无针对用户路径的 rm 命令。

### T10　遥控器按键序列 · F09、F12

**涉及文件**　新增 `src/tools/keyevent.ts`、`test/offline/keyevent.test.mjs`，修改注册与清单。依赖 T02，结合 T09 验证操作结果。

- [ ] 写 `single_and_sequence`、`validate_all_before_first_key`、`cancel_during_interval`、`uncertain_key` 和 `parallel_tv`。先跑 `单测 keyevent`，验证第一步发出前已校验全部键码、超时和间隔。
- [ ] 实现 `normalizeKeys(input):number[]`、`sendKeys(target,input,ctx):Promise<KeyReport>`。用明确映射表分别处理短名、Android 名称和允许的数字。按设计 5.6 串行发送 1–50 键，默认间隔 300 ms，等待可中断，末尾无延迟。失败时记录已确认前缀与结果未知的步骤。
- [ ] 重跑 `单测 keyevent` 和全量脚本。A 收到 RIGHT、CENTER 两个键，B 无指令。首键后取消则第二键永不派发。并发日志不中断，第二个同设备序列收到 BUSY。派发成功和焦点变化分别断言。

## E. 录屏与集成

### T11　受控录屏与定向停止 · F07、F11、F12

**涉及文件**　新增 `src/tools/record.ts`、`test/offline/record-control.test.mjs`。先实现内部控制器，至 T12 完成下载再公开注册。依赖 T07。

- [ ] 写 `record_finish_race`、`pid_reused`、`deadline_only`、`orphaned_start_ack`、`transport_replaced_before_stop`。先跑 `单测 record-control`。模拟 PID 相同但命令输出路径不同、无权读进程信息、客户端在收到 ID 前退出。
- [ ] 实现 `beginRecording(target,input,ctx):Promise<Recording>` 和 `requestStop(recording):Promise<StopMode>`。探测能力、目录、空间和输入参数，设备端指定 1–180 秒硬时限，默认 30 秒。固定包装脚本输出自身 PID 再 exec，控制信息与普通命令输出区分。仅身份验证通过后发一次定向 SIGINT。
- [ ] 接入 T07 生命周期。不能安全定向停止时等待硬时限，不用 killall 或按名称批量中止。启动响应丢失后可用 device 找回任务，维持槽位直到正常收尾或达到超时。明确不给替换后的连接发 signal、pull 或 rm。
- [ ] 重跑 `单测 record-control`，用可控时钟验证 5 秒宽限、主动停止和自然结束同一时刻只有一次完成回调，重复停止不再发信号，且其他设备录制不受影响。

### T12　MP4 落盘、校验与错误恢复 · F11

**涉及文件**　扩展 `src/tools/record.ts`，新增 `src/tools/mp4.ts`、`test/offline/record-output.test.mjs`，修改注册和发布清单。依赖 T11、T04。

- [ ] 写 `pull_only_after_exit`、`broken_mp4`、`out_of_space_keeps_remote`、`repeat_stop_one_download`。先跑 `单测 record-output`，构造合法盒结构、空 mdat、缺 moov、64 位盒长度和越界长度样本。
- [ ] 实现 `inspectMp4(path):Promise<MediaCheck>`，按文件偏移读取盒头，避免整段加载。`finalizeRecording(recording):Promise<Artifact>` 等设备端结束后再拉取、检查和提交，成功并再次核对目标才能清理远端。校验失败、空间不足和连接变化应在终态记录可恢复信息。
- [ ] 注册 `adb_screen_record` 的 start、status、stop、cancel。调用 stop 不等待长时间下载，允许跟踪 finalizing。取消后明确区分有效已保存文件、残片和未知状态。
- [ ] 重跑 `单测 record-output` 和全量脚本。并发 stop、限时和客户端关闭只有一次下载，失败后能看到保留路径和原因。模拟容器结构通过不代表真机可播放。

### T13　跨工具验收、安装包和交付 · F01–F12

**涉及文件**　新增 `test/offline/journey.test.mjs`、`test/device/phase1.mjs`、`test/packed.mjs`，修改 `test/release.mjs`、`test/test-client.ts`、`package.json`、`README.md` 和 `.github/workflows/release.yml` 的构建验证步骤。依赖所有前置任务。

- [ ] 写 `two_tv_journey` 和 `disconnect_mid_sequence`。按设计第 6 节演练，再注入 A 掉线、同序列号换 transport、主机文件冲突、日志轮转与录屏结束竞争。先在模拟器中移除一个预期调用，确认验收能捕捉证据缺失，再恢复。核对所有 F 编号都有对应输出。
- [ ] 现有真机脚本接收显式设备号，不允许只选列表第一项。新增脚本默认无设备号即退出，分只读、交互、文件、录屏和连接变更场景，要求传入相应授权测试目标、目录和开关。不要把旧 `npm test` 接入离线 CI。
- [ ] 补齐 README 的 17 个名字、参数互斥、限制、环境变量、取消语义、日志保留、截图升级和录屏恢复说明。检查 npm files、Docker 构建、版本、`mcpName` 和 `server.json`。不改发布触发条件，不把 MCP 配置、采集产物或测试数据放进包。
- [ ] 在 CI 构建阶段加入离线验收和 `node test/packed.mjs <实际生成的tgz路径>`。测试脚本在仓库外临时目录安装这一份 tarball，`--ignore-scripts --no-audit --no-fund`，使用模拟 ADB 并从安装后的 bin 启动。输出依赖版本与包文件列表，确认没有借用仓库 node_modules，入口和所有导入均可解析。以同一包进入后续已有流程，禁止另打第二份。
- [ ] 运行下方命令，预期无离线失败、17 个工具精确匹配、两个资源正常、旧接口用例全通过、打包文件没有缺失。上传包和线上验证不属于本任务。

```bash
npm run test:offline
pack_dir=$(mktemp -d)
npm pack --pack-destination "$pack_dir"
node test/packed.mjs "$pack_dir"/*.tgz
git diff --check
```

打包安装测试优先用本地缓存或 `--offline`，依赖未缓存时记录缺项，不能用工作区软链接代替安装验收。正常 CI 可按仓库的依赖安装策略执行。工作流的构建和发布权限继续隔离。

## 真机验收与放行

仅在有授权的测试设备上执行。记录平台工具版本、主机 Node 版本、服务 commit、设备系统/API、连接类型、设备匿名代号、用例时间与产物摘要。设备不支持或缺少环境标记为受限或未测，不计为成功。下表是执行时填写的记录，当前均未运行。

| 编号 | 环境和操作 | 可判定标准 | 状态 |
|---|---|---|---|
| V1 | 单设备、USB 与已授权 TCP 端点，依次连接、查信息、断开重连 | 对端状态与返回一致，缺失字段有警告，无全局断开 | 未测 |
| V2 | 两台设备并存，省略目标、指定 A 后在测试中断开 A | 前者明确拒绝，后者停止且 B 无按键、文件或清理操作 | 未测 |
| V3 | PNG、XML 与 16 MiB 测试文件往返，覆盖两类设备目录 | 图片可解码，XML 可读，文件 SHA-256 一致，同名旧文件保留。不支持的文件系统给出准确错误 | 未测 |
| V4 | 日志持续 10 分钟并执行 UI 操作，插入已知序号的测试标记 | 未轮转区间逐条可追溯，read 不重复，search 返回已知匹配，结束后文件可读 | 未测 |
| V5 | Android TV 原生控件、弹窗、自绘页面，执行 RIGHT、CENTER、BACK | 逐步比对截图、焦点与前台，焦点不可见时报告原因，不推断点击成功 | 未测 |
| V6 | 录制 20 秒后自动结束，再录一次提前停止。覆盖不支持信号的情形 | 有效 MP4 可打开并播放至尾部，停止方式可见，无错误删除。无对应机型时单列限制 | 未测 |
| V7 | 同时日志、录制、按键，分别测试显式 cancel 和关闭 stdio | 同机并行不中断，退出后无本地遗留子进程，远端录制在限定时长内结束，保留既有证据 | 未测 |

**暂停合入条件**　出现串机、原文件误删或覆盖、旧工具不可用、包内缺模块、任务无限驻留、损坏录屏被标为成功、日志缺口无提示中的任一项。涉及设备的能力不能只凭模拟器宣称可用。

**回退方式**　按任务边界撤回对应注册、实现、清单和文档，依赖于该任务的后续差异先回退。已安装用户可继续固定 `android-adb-mcp-server@1.0.1`，不替换既有发布包。回退前先停止活动任务并核对本地证据，不清空用户产物。每批在本文件勾选进度，记录验证命令、证据和未完成项，不另建平行进度表。
