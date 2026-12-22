# Android ADB MCP 第一阶段设计方案

2026-12-22 · 设计提案，待评审 · [开发计划](../plans/2026-12-22-adb-mcp-phase-1.md)

**要解决的问题**　开发者在同一台电脑上连接多台电视或盒子，用 Codex 指定一台复现故障。在操作遥控器的同时持续抓日志和录屏，随后按时间顺序确认前台应用、焦点、截图和日志，并在主机上拿到可复查的文件。另一台设备不应被操作。即使复现过程中断线，也要清楚知道执行到了哪一步、哪些证据可用。

**决策状态**　已确定范围是下表 12 项，保留现有用户的调用方式。接口名、默认值、资源限制、批次划分均为本方案建议，尚未实现或发布。所有路径相对 `android_adb_mcp` 仓库根目录。

## 1. 交付范围和验收索引

| 编号 | 用户能力 | 对外入口 | 最小可验收结果 | 开发任务 |
|---|---|---|---|---|
| F01 | AI 直接查看截图 | 扩展 `dump_image` | 客户端收到可解码 PNG 图片块，旧 Base64 可用 | T05 |
| F02 | 本地路径上传与下载 | 扩展 `adb_push`、`adb_pull` | 本地文件往返字节一致，返回后文件仍存在 | T04 |
| F03 | 连接、断开、重连 | 新增 `adb_connection` | 只操作指定 TCP 端点，复查实际状态 | T03 |
| F04 | 设备详细信息 | 新增 `adb_device_info`，扩展 `adb_devices` | 型号、系统、ABI、显示、连接信息可查，缺字段可解释 | T03 |
| F05 | 持续采集和保存日志 | 扩展 `adb_logcat`，新增 `adb_log_session` | 采集期间仍可操作，停采后文件可读 | T06、T07 |
| F06 | 增量读取和搜索 | `adb_log_session` | 分页不重不漏，轮转后显式报告缺口 | T08 |
| F07 | 超时与取消 | 所有执行路径、长任务的 `cancel` | 取消后不再发出业务步骤，子进程可回收 | T01、T07、T11 |
| F08 | 前台应用与焦点 | 新增 `adb_foreground` | 分开报告 Activity、焦点窗口和可选焦点控件 | T09 |
| F09 | 遥控器按键与序列 | 新增 `adb_keyevent` | 有序、可取消，准确报告完成前缀 | T10 |
| F10 | 结构化控件查询 | 新增 `adb_ui_query`，保留 `inspect_ui` | 按 ID、文本和焦点筛选，能区分空结果和采集失败 | T09 |
| F11 | 录屏与下载 | 新增 `adb_screen_record` | 主动停止或到时自动收尾，可下载和播放 MP4 | T11、T12 |
| F12 | 多设备隔离 | 统一选机、资源锁、会话归属 | A 断开后不向 B 发送后续操作 | T02、T07、T10、T11、T13 |

**不在本期**　无线配对、端口转发、批量群控、无人值守脚本、自动规划焦点路线、目录同步、跨 MCP 进程恢复、常驻服务、音频录制、自动分析黑屏或播放器内部指标。保留现有 Shell、安装、AM、PM 能力，不为每个子命令再注册工具。不绑定业务应用包名、机型、IP 或内部网络。

## 2. 基线与选型

基线为 `dev` 快进合入的 `0e0b543`，与 `master` 和 `v1.0.1` 指向同一提交。后续重构请以此提交的文件为参照。

| 可复查事实 | 对设计的影响 |
|---|---|
| [执行器](../../../src/index.ts#L62) 固定 `adb`、UTF-8 和 10 MiB，未接入取消。Smithery 已传 `ADB_PATH` | 分开短文本、二进制和长流，统一执行路径与截止时间 |
| [选机](../../../src/index.ts#L285) 只在传入设备时加 `-s`，资源 `adb://devices` 已使用 `devices -l` | 共用设备解析器，避免多步操作中隐式重选 |
| [截图](../../../src/index.ts#L666) 和 [UI](../../../src/index.ts#L421) 使用固定设备路径，可能清理用户指定文件 | 截图优先直读，UI 使用独占临时文件，记录所有权 |
| [传输](../../../src/index.ts#L571) 退出时删除临时文件，[参数](../../../src/types.ts#L61) 提前填入默认值 | 明确文件归属，先判互斥再应用默认值 |
| [日志](../../../src/index.ts#L533) 先读全量再切片，末尾换行占一行 | 设备端限量，主机端有界分行，流式采集单独管理 |
| [发布测试](../../../test/release.mjs) 对工具名做精确比较，[npm 包](../../../package.json) 仅包含 `dist/*.js` 等文件 | 同批更新精确清单，验证嵌套 JS 实际进入安装包 |
| [现有测试](../../../test/test-client.ts) 需要真机，校验默认截图首条文本 | 离线测试使用模拟 ADB，真机用显式目标，维持旧首条内容 |

### 2.1 比较过的实现方式

| 方案 | 优点 | 代价和适用范围 |
|---|---|---|
| 继续在 `index.ts` 逐个增加命令 | 小修复改动少 | 长任务、取消和文件回收会在各工具重复，多设备约束难统一 |
| **推荐沿用单进程 stdio，按能力抽取共享模块** | 延续 npx 安装和现有 SDK，单进程内能统一管理目标与资源 | 进程退出即结束任务，必须可靠清理并保留已写文件 |
| 另建本地后台服务和持久任务库 | 跨客户端共享任务 | 需要额外安装、鉴权、升级与守护进程，本阶段没有跨进程恢复需求 |

### 2.2 模块及调用方向

```text
MCP stdio → index.ts 组装与生命周期 → tools/ 参数与结果适配
                                      ├─ devices → 主机 adb 命令
                                      ├─ 设备操作 → target → runner → 子进程
                                      └─ 日志和录屏 → sessions → runner
                                                        ↓
                                              artifacts 持久文件与临时文件
```

- `src/index.ts` 保留 shebang、服务版本、两个资源、注册与退出协调。按功能迁移现有 handler，无须一次性重写。
- `src/core/runner.ts` 管理命令、二进制、退出码、信号和错误。`target.ts` 管理设备列表、目标复核与锁。`artifacts.ts` 管理本地路径、暂存、配额和提交。`sessions.ts` 管理内存会话、时限、终态与收尾。
- `src/tools/` 按工具域组织。设备、文件、截图、日志、UI、前台、按键、录屏只依赖必要的 core 接口。日志分段和游标归日志模块，录屏 PID 和 MP4 归录屏模块。
- 保留 TypeScript、NodeNext、Zod 3 和 MCP stdio。仓库锁定 SDK 1.9.0，npm 消费者可解析到较新的兼容版本。使用 SDK 的 `CallToolResult` 和回调的 `extra.signal`，替代自定义的纯文本响应和缺失信号的类型。首期结构化结果用一个 `text` 块封装 JSON，图片用标准 `image` 块。不假定所有客户端都支持 `structuredContent`。

## 3. 对外约定

### 3.1 兼容性

最终为 **10 个原有工具 + 7 个新增工具**。原名、`device` 参数、`adb://version` 和 `adb://devices` 均保留。`adb_shell`、`adb_install`、`adb_activity_manager`、`adb_package_manager` 只接入公共执行与选机，不改变业务语义。`adb_devices` 默认维持原表头和文本。旧的结构化参数兼容规则见各节。原工具对无歧义的正常请求维持首块类型，以下变化需在迁移说明中突出说明。

- 多个设备条目、超大输出、用户路径冲突和会改变采集动作的过滤参数会收到明确反馈。不能因新限制静默丢失数据或改投设备。
- `dump_image` 默认新增图片块。对结果数组长度敏感的客户端可显式使用 `mode:"status"`。
- 升级不改变 Codex 的全局配置。版本、标签与发布单独决定，兼容性评审须检查旧客户端与限制变化是否适合原版本线。

### 3.2 参数、响应与错误

`device` 为 ADB 序列号原文，不用模糊匹配。`timeoutMs` 为一次调用的总预算，含排队、子步骤与重试，建议普通命令 15 秒，文件、安装和录屏下载 120 秒，输入范围 100–300000 ms。后台任务存活时长用独立字段，不能由一次工具调用的超时推断。客户端自身截止时间更短时以取消信号为准。

新查询和显式 JSON 模式的成功结果将以下对象序列化到 `content[0].text`。`device` 在主机级查询中可为 null。时间戳为 UTC，耗时用单调时钟，文件大小以字节计。

```json
{"ok":true,"device":"TV-A","elapsedMs":32,"data":{"state":"device","sdk":30},"warnings":[]}
```

已进入工具的业务错误返回 `isError:true`，首个文本块包含下例对象。旧工具保留可读错误摘要，追加稳定的错误码。协议或输入 schema 本身不合法时允许 SDK 直接拒绝，不执行 ADB。

```json
{"ok":false,"code":"DEVICE_AMBIGUOUS","message":"请指定 device","retryable":false,"details":{"onlineCount":2}}
```

| 类别 | 主要错误码 | 恢复方式 |
|---|---|---|
| 环境与设备 | `ADB_NOT_FOUND`、`NO_DEVICE`、`DEVICE_AMBIGUOUS`、`DEVICE_OFFLINE`、`UNAUTHORIZED`、`TARGET_CHANGED` | 查询设备并显式重选，禁止自动重放操作 |
| 命令与资源 | `INVALID_ARGUMENT`、`SNAPSHOT_EXPIRED`、`TIMEOUT`、`CANCELLED`、`OUTPUT_LIMIT`、`ADB_FAILED`、`UNSUPPORTED`、`BUSY` | 显示阶段与完成进度，缩小请求或等待，不清空其他任务 |
| 文件 | `PATH_DENIED`、`FILE_EXISTS`、`NO_SPACE`、`TRANSFER_FAILED`、`INVALID_MEDIA` | 原文件不动，反馈可恢复产物 |
| 会话 | `SESSION_NOT_FOUND`、`SESSION_MISMATCH`、`CURSOR_INVALID`、`CURSOR_EXPIRED`、`SESSION_LIMIT` | 依据所属设备和可读边界恢复，不伪造连续数据 |

只把 MCP 协议写入 stdout。stderr 只记事件、工具名、匿名目标、耗时、退出状态和错误码。默认不记录完整 shell 参数、设备序列号、日志正文、截图、敏感路径或 Base64。原始采集文件可能含隐私，保存在本机，未经显式要求不上传。

## 4. 共享执行和隔离

### 4.1 命令执行与取消 · F07

1. 启动探测、资源和全部工具统一读取 `ADB_PATH`，未配置才查 PATH。无 ADB 时服务仍能握手和列出工具，执行时报告错误。主机侧用参数数组，`shell:false`，短文本保留 10 MiB 硬限制，长流使用 `spawn` 和背压，二进制全程用 Buffer 或文件流。
2. 区分主机参数与设备端 shell 解析。只有原有通用 Shell 接受命令正文。新增操作使用固定命令、枚举、数字校验和设备端参数转义，不把查询关键词、文件名或按键拼入可执行表达式。保留旧 Shell、AM、PM 的受信任客户端前提，不能把路径限制视为整个服务的沙箱。
3. 以退出码、信号、命令专属判据判断成功。无害 stderr 作为警告，`connect` 即便退出码为零仍复查状态。非零退出不因输出中出现 `Success` 被忽略。
4. 请求取消或超时只终止该次调用持有的本地子进程，先请求退出，2 秒后仍未退出再强制回收。等待 close、回收定时器、流、锁和私有暂存。清理独立限时，不能重新派发业务指令。未知远端执行结果标记 `remoteState:"unknown"`。不承诺撤销已生效的按键或 Shell 操作。
5. MCP 客户端取消后可能收不到任何响应。验收看进程、文件和后续操作。后台启动成功返回会话后，后续 `status/read` 的取消只影响该次查询。启动中取消立即停止派发后续业务步骤，已启动的采集交由会话管理器收尾，未收到 ID 的情况见 5.7。显式 `cancel` 结束指定任务。停止请求途中客户端离开，已开始的安全收尾继续完成。

### 4.2 设备选择与调度 · F12

- 主机发现、版本和连接操作不走隐式选机。其他新旧工具先取 `devices -l`。只有恰好一个条目且状态为 `device` 时允许省略目标。没有条目报 `NO_DEVICE`，多个条目即便仅一个在线也报 `DEVICE_AMBIGUOUS`。显式目标失效、未授权或离线分别报告，不回退到默认设备。
- 固定目标 `{serial, transportId?}`。支持 transport ID 时使用 `adb -t ID`，否则全程显式 `-s SERIAL`。多步写入、传输、远端信号与清理前复核绑定，发现断开、同序列号换 transport 或重连代次变化，结束原任务并报告 `TARGET_CHANGED`。缺少 transport ID 的设备只能按序列号与已观察到的连接状态保守判断，不能保证检测所有瞬时换机。
- 采用进程内按设备分组的互斥操作。按键序列持有输入锁，UI dump 持有采集锁，写同一路径持有目标路径锁，冲突立即返回 `BUSY`。每台设备允许一份日志和一份录屏并行，均不占用前述输入锁。每个进程最多 8 个活动后台任务。`status/stop/cancel` 不能排在自己任务的长锁后。
- 连接变更与获取设备操作租约互斥。目标有活动任务或进行中的设备操作时拒绝主动断开、重连。显式连接变化不得影响其他设备。没有进程全局的“当前设备”。不同 MCP 实例之间不保证互斥，跨实例使用随机唯一文件名，避免清理别人的文件。

### 4.3 文件所有权

建议默认输出目录 `~/.android-adb-mcp/artifacts`，可由启动环境 `ADB_MCP_OUTPUT_DIR` 指定。`ADB_MCP_INPUT_DIR` 为允许上传的新路径根目录，默认同输出目录。项目构建文件可通过配置输入根直接上传。路径相对各自的根解析，绝对路径也必须落在根内。这里的“本地”指运行 MCP 的主机或容器。

- 新路径模式限普通文件，拒绝越界、符号链接穿越、设备文件、目录和已存在的输出。校验真实父路径，私有目录和文件在支持的平台设为 `0700/0600`。服务端配置根目录，工具参数不能扩大范围。原 `adb_install.apkPath` 维持已有语义。
- 同目录创建独占随机暂存文件，完成并校验后以不覆盖已有目的文件的方式提交，例如同卷硬链接再删除暂存。无法保证不覆盖时明确失败。持久结果至少包括 `localPath, bytes, sha256`，哈希指本地字节，只有独立比较设备端摘要后才报告双端一致。
- 远端只清理本次拥有的路径，临时目录用独占创建和随机 ID。不得根据用户输入直接执行删除。持久化输出由用户保留，不在进程退出时清空。失败或中断返回清理状态，必要时列出本次遗留路径。

## 5. 工具行为

### 5.1 连接和设备画像 · F03、F04

| 入口 | 请求 | 结果和约束 |
|---|---|---|
| `adb_connection` | `action=connect/disconnect/reconnect`，`endpoint` 必填，`timeoutMs?` | 支持显式 IPv4、主机名或方括号 IPv6 加端口 1–65535。校验无额外参数，拒绝空目标、通配、批量和无端口输入。仅访问请求指定的端点 |
| `adb_devices` | `format=text/json`，默认 text | JSON 包含 `serial,state,transportId,model,product,connection`，缺失字段为 null 或 unknown |
| `adb_device_info` | `device?,timeoutMs?` | 返回序列号、连接类型、厂商、型号、Android 版本、SDK 整数、ABI 列表、物理与覆盖分辨率、密度和字段级警告 |

连接使用主机端 `adb connect endpoint`，断开只用带端点的 `disconnect`。重连限 TCP，按目标执行断开再连接，若原本不存在则直接连接。不使用全局 `reconnect offline`、`kill-server` 或自动配对。已有在线连接再次 connect、缺失连接再次 disconnect 返回 `changed:false`。每次变更后轮询设备列表，成功条件分别为指定端点在线或已消失。返回 `previousState,state,changed,serial`。只接受明确匹配的序列号或命令返回且经设备列表确认的规范化端点，无法唯一关联就拒绝。诊断部分成功时按字段降级，连接丢失时整体失败。

### 5.2 截图 · F01

`dump_image({device?,mode?,asBase64?,localPath?,timeoutMs?})`。先处理显式参数组合，禁止 Zod 默认值掩盖互斥冲突。

| 请求 | 返回 |
|---|---|
| 省略 mode 和 asBase64 | 首块保留 `Screenshot captured successfully`，第二块为标准 MCP `image` |
| `mode:"image"` | 只返回 `{type:"image",mimeType:"image/png",data:…}`，data 为 PNG 的 Base64 |
| `mode:"file"` | 持久化为 PNG，返回文件元数据。仅此模式允许指定 `localPath` |
| `mode:"base64"` 或旧 `asBase64:true` | 仅返回原始 Base64 文本 |
| `mode:"status"` 或旧 `asBase64:false` | 保留单条成功文本，不持久化 |

同时显式给出 mode 和 asBase64 报参数冲突。优先 `exec-out screencap -p` 直接取二进制，确认不支持才使用独占设备文件、pull 和 finally 清理。检查 PNG 签名、尺寸、块完整性和结束块，损坏或空文件报 `INVALID_MEDIA`。内联原始图片建议最多 4 MiB，自动模式超过阈值改为落盘并在首块给出路径与原因，显式图片或 Base64 模式报 `OUTPUT_LIMIT` 并提示 file。文件模式也设 64 MiB 硬上限。受保护视频区域可能不可见，不从纯黑截图推断播放故障。

### 5.3 上传与下载 · F02

| 调用 | 建议语义 |
|---|---|
| `adb_pull({remotePath,localPath,device?})` | 直接拉到主机暂存，完成后提交到 localPath 并返回元数据 |
| `adb_pull({remotePath,asBase64:false})` | 未指定 localPath 时自动生成持久文件，返回可用路径，修复空结果 |
| `adb_pull({remotePath})` 或仅显式 `asBase64:true` | 保留旧 Base64 文本，上限 4 MiB，超过时提示改用路径 |
| `adb_push({localPath,remotePath,device?})` | 直接将主机文件送至设备，无需模型转码 |
| `adb_push({fileBase64,remotePath,device?})` | 保留旧模式，校验编码并限制解码后 4 MiB |

`localPath` 与显式 `asBase64:true` 在 pull 中冲突。push 的两个来源必须恰有一个。远端使用绝对文件路径，拒绝目录、控制字符和路径穿越。下载前验证普通文件类型，传输中监测写入体积并设可配置上限 `ADB_MCP_MAX_FILE_BYTES`，建议默认 512 MiB。不要用 Node 全量读取路径模式的大文件。

新上传使用同目录唯一暂存，校验大小，有条件时比对摘要。默认拒绝覆盖，新增 `overwrite:true` 仅允许替换明确指定的普通文件。若远端不支持安全提交，返回 `UNSUPPORTED` 并回收暂存。旧 Base64 上传保留覆盖目标普通文件的语义，同样先暂存再替换，不能保证替换安全时显式拒绝。取消后仅清理本次暂存，不删除原有或已成功提交的文件。

优先验收电视的 `/sdcard/Download`，也验证 `/data/local/tmp`，两者都用授权测试子目录。按目标目录探测同卷提交能力，避免仅依靠硬链接。新建目标可用经过验证的无覆盖移动，须复核源是否消失和目标是否为本次内容。无法提供无覆盖保证则拒绝并报告支持的路径。新路径上传仅在用户显式允许覆盖时才使用同卷替换。`inspect_ui.outputPath` 复用不覆盖提交规则。在不支持安全提交的机型上，默认 UI XML 读取仍可用，指定输出路径则报告限制。

### 5.4 单次日志与持续采集 · F05、F06

**现有 `adb_logcat`** 保留 `device,lines,filter` 和文本输出，默认 50 行，正整数上限 2000。设备支持时使用 `logcat -t N` 限制读取，主机端再取最后 N 个物理行，消除末尾单个换行产生的伪空行，保留内部空行。旧设备对不支持的参数退到 `-d` 流式尾窗，受时间及字节预算约束。旧 `lines:0` 沿用 50，负值不再无限输出，提示改用持续采集。`filter` 保留 tag 优先级表达式及经验证的只读过滤选项，明确支持 `-s`、`-b`、`-v`、`--pid`，禁止清空、写设备文件、重新定义行数等冲突动作。返回超过 256 KiB 时保留尾部整行并显式注明截断。

**新增 `adb_log_session`** 使用一个入口和 action。`start` 接受 `device?,buffers?,tags?,pid?,durationSec?,tailLines?`。建议默认 `buffers=["main","system","crash"]`、时限 600 秒，允许 1–3600 秒。默认从新事件采集，支持 `-T` 时以设备侧起始时间为界，显式 `tailLines:1..2000` 则允许带入历史。旧设备无法可靠识别起点时标记 `historyIncluded:true`，不得承诺零历史。buffer 仅取支持的集合，显式请求不支持的过滤条件不得悄悄放宽。固定 PID 不承诺随应用重启更新。采集采用前台 `adb logcat` 管道，由 MCP 主机负责计时、关闭和回收子进程，不在设备上另起脱离连接的后台任务。设备端硬时限只针对录屏。主机异常中断后不承诺远端日志读取即时退出。设备时间和主机接收时间分开标注。

例如 `{"action":"start","device":"TV-A","tags":["MediaCodec:I","*:S"],"buffers":["main"],"durationSec":120}`。tags 为 ADB tag 与优先级字符串数组，buffers 为缓冲区名数组，pid 为可选的正整数。保存的日志行保留设备侧原文，receivedAt 只表示主机收取时间。

| action | 参数 | 结果 |
|---|---|---|
| `start` | 上述过滤条件 | `sessionId,device,state,startedAt,initialCursor,directory,historyIncluded`，错误启动不能返回假成功 |
| `status` | `sessionId` 或显式 `device` 找回 ID | 状态、累计行数、当前分段、留存字节、最早可读位置、丢失计数和最近错误 |
| `read` | `sessionId,cursor?,limit?` | 顺序增量记录、`nextCursor,hasMore` |
| `search` | `sessionId,query,cursor?,limit?,from?,to?` | 按字面子串与主机 UTC 接收时间区间 `[from,to)` 搜索，返回匹配记录、分页位置、快照上界 |
| `stop` / `cancel` | `sessionId` | 触发唯一收尾，返回终态或 `stopping`。终态列出已关闭文件、行数和缺口，取消不抹去已采集内容 |

- 按 UTF-8 流式解码，处理中文跨块、CRLF、多行堆栈和尾部未换行，按物理行编号。每条 JSONL 记录为 `{seq,receivedAt,text,truncated}`。单行保留最多 16 KiB 的有效 UTF-8，余下字节跳过并标记。写入完成再推进可读高水位，写入背压传到子进程。
- 每会话保留最多 4 个分段，单段 8 MiB，含当前段。完整一行不跨文件。每段记录起止 seq，按稀疏偏移索引定位。先删最老的已关闭自有分段再轮转，删除失败停止并报错。达到容量时提供 `droppedThroughSeq`，不以缺失段充当空结果。`ENOSPC` 停采，最后一行未完成时标明有效字节边界。
- 游标绑定 `sessionId,action,nextSeq`，search 另绑定查询条件摘要和首次搜索时的 `endSeq`。游标不可跨会话或改条件复用。无游标从最早保留位置开始，并报告已轮转区间。显式过期报 `CURSOR_EXPIRED`，给出新的起始游标与缺失区间。下一游标从最后扫描的行之后开始，不能越过因返回大小而未发出的匹配行。空结果也推进扫描位置。
- 每页默认 50、最多 200 条，总响应不超过 256 KiB，单次最多扫描 1 MiB。行号从 1 开始，每个会话独立递增。`read` 到末尾后原游标可读后续追加。`search` 的上界固定，新记录需发起新搜索。默认字面、区分大小写，query 长 1–256 个字符。本期不支持任意正则、跨会话检索或长期索引服务。

### 5.5 前台、焦点与控件 · F08、F10

- `adb_foreground({device?,includeNode?,timeoutMs?})`，includeNode 默认 false，取 `dumpsys activity activities` 和 `dumpsys window windows`，必要时退回对应服务的完整有界输出。识别 `topResumedActivity/mResumedActivity`、`mCurrentFocus/mFocusedApp` 等来源。返回 `resumedActivity,focusedWindow,focusedNode,source,sampledAt,warnings`，组件分别带 package 和 class。弹窗、系统权限页或输入法可能与恢复态 Activity 不同，不把一者覆盖另一者。多显示器无明确主焦点时报告候选和歧义。
- `includeNode:true` 再抓一份 UI 树，取 `focused=true` 节点，不能用 `selected` 或可点击代替。记录各次采样时间，切页中出现冲突则警告，禁止伪装成原子快照。部分解析失败返回 null 和原因，完全无可用来源报错。
- `inspect_ui` 默认继续返回 XML，`asBase64:true` 保留文本编码。默认远端改为独占临时路径。传入 `outputPath` 时视为用户要求保留的设备输出，已存在则拒绝，不无条件删除。先在自有私有路径采集，再按不覆盖规则提交。
- `adb_ui_query({device?,resourceId?,text?,textContains?,className?,focused?,clickable?,limit?,offset?,snapshotId?})` 同时传入的字段取交集，精确匹配与字面包含区分。返回精简节点 `{index,parentIndex,resourceId,text,description,className,focused,clickable,enabled,bounds}`，bounds 为 `[left,top,right,bottom]` 或 null。无命中是成功空数组。树不可用、权限受限或 XML 损坏均不得返回成功空树。
- 首次查询抓取 XML 生成 `snapshotId`，同一调用方后续偏移分页必须带同一设备和快照。每设备仅保留最近一次查询快照 30 秒，默认 50 条、最多 200 条，返回 `total,nextOffset,snapshotId`。过期返回 `SNAPSHOT_EXPIRED` 并要求重查第一页。解析前限制 4 MiB，拒绝 DTD 与外部实体，限制 10000 节点、深度 128。采用经审核、支持 NodeNext 的 SAX 解析器，按节点顺序提取属性。自绘或视频层缺少节点时建议使用截图佐证。

### 5.6 遥控器单键与序列 · F09

`adb_keyevent({device?,key?,keys?,intervalMs?,timeoutMs?})`。`key` 和 `keys` 二选一，序列 1–50 个元素，间隔默认 300 ms，范围 0–5000 ms，不在最后一键后等待。建议开放 `UP/DOWN/LEFT/RIGHT/CENTER/BACK/HOME/MENU/ENTER/PLAY_PAUSE/CHANNEL_UP/CHANNEL_DOWN` 及其对应的 Android KEYCODE 名或数值，统一解析为白名单键码。执行前校验整串，拒绝未知键或预计间隔已超预算的请求。

同设备一次只允许一个序列。每一步复核设备，再调用 `input keyevent`。每个步骤记录序号、派发时间和结果，失败或取消立即停止。结果给出 `confirmedCount,failedIndex,uncertainIndex,steps`，下标从 0 开始，退出码为零仅说明派发完成。超时中的按键可能已生效，不自动重试。用 `adb_foreground` 或 `adb_ui_query` 独立确认界面结果。原始 `adb_shell` 属于高级接口，不保证其自定义按键与该序列互斥。

### 5.7 后台生命周期和录屏 · F07、F11、F12

```text
starting → running → stopping → finalizing → completed / cancelled / failed
    └──────── 启动失败或取消 ────────────────→ failed / cancelled
```

- 会话由当前 MCP 进程生成随机 ID，记录 kind、固定目标、创建时间、状态、子进程和产物。除下述按设备找回 ID 的 status 外，后续请求必须使用正确的工具与 ID，可选 device 仅作一致性校验。状态和本地日志读取不依赖设备在线。终态最多保留 30 分钟或最近 64 条，先到为准，过期不删除持久文件。
- 正常结束、停止、取消、异常退出和超时争用同一个收尾 Promise。第一个终止意图决定正常或取消，清理或下载失败优先记 failed。重复 stop 返回同一状态和结果，不重复发信号、不重复下载。`stdin end/close`、SIGINT、SIGTERM 统一停止接收，最多 10 秒回收本地任务。异常断电不能保证清理，录屏由设备端硬时限兜底。
- `adb_screen_record` 的 `start` 接受 `device?,durationSec?,size?,bitRate?,localPath?`。默认 30 秒，1–180 秒，显式尺寸为正偶数 `宽x高`，码率为正整数 bps，未提供则用设备默认。先探测设备命令、目标可写性和可用空间。`screenrecord` 始终带 `--time-limit`，远端用独有 MP4 路径。返回 `sessionId,state,stopMode,deadline`。未支持录屏明确报 `UNSUPPORTED`。
- 若任一后台任务启动后、返回 ID 前请求被取消，标记 `cancelRequested` 并进入 stopping。按类型执行正常取消收尾。录屏不能安全发信号时允许持续到预设硬时限，占用该设备录屏槽位直到收尾或超出宽限期。进程仍在时允许两类工具调用 `{action:"status",device:"TV-A"}` 省略 sessionId，显式序列号仅查询本进程该类型的活动会话或最近一条终态，以找回 ID。其他查询或操作都必须带 ID。已退出的进程不能找回会话。
- 采用固定设备端包装脚本，先输出自身 PID，再 `exec screenrecord` 保持 PID。取得 PID 后核对进程名、唯一输出路径及可读的进程启动标识。`stopMode:"signal"` 需要能可靠核对身份。主动 stop 时再次核对目标和进程，定向发送一次 SIGINT。禁止按进程名批量停止。不能验证身份时 `stopMode:"deadline"`，stop 立即报告 `stopping` 和预计结束时间，等待设备自然封装，不声称已停。若已确认换机禁止继续操作。
- `stop/cancel` 必须指定 `sessionId`，允许立即返回 stopping 或 finalizing，调用方通过 `status` 查询终态。stop 与自动到时的后台收尾都等待远端退出，拉到主机暂存，检查 MP4 顶层盒长度及 `ftyp/moov/mdat` 后提交，返回路径、大小、摘要和停止原因。格式检查不能替代播放验收。cancel 也必须安全停止，尽量保留可恢复片段并标明是否完整。断线、主机空间不足或拉取失败都保留已知远端文件位置并提示使用 `adb_pull` 手动恢复。仅在本地文件确认成功且仍能核实目标时删除本次自有远端文件。
- SIGINT 后超过 5 秒未收尾，降级等待原始硬时限加 5 秒，再报告远端结果未知。宿主退出早于远端结束时停止本地等待，记录受限恢复信息。录屏不保证受保护内容可见，不采集音频。真实电视须验收正常到时、主动停止、设备不支持信号控制以及下载后实际播放。

## 6. 一次可复查的验收场景

下表为拟议调用样例，不代表当前工具已经实现。用真实返回的 `sessionId`、`nextCursor` 替换示例中的 L、R、C。每个步骤保存结果或错误码。

| 步骤 | 工具 | 参数示例 | 验收点 |
|---|---|---|---|
| 1 | `adb_devices` | `{"format":"json"}` | 同时发现 TV-A、TV-B |
| 2 | `adb_log_session` | `{"action":"start","device":"TV-A","durationSec":120}` | 返回 L，开始保存 |
| 3 | `adb_screen_record` | `{"action":"start","device":"TV-A","durationSec":20}` | 返回 R，日志持续增长 |
| 4 | `adb_keyevent` | `{"device":"TV-A","keys":["RIGHT","CENTER"],"intervalMs":300}` | 已确认派发两键 |
| 5 | `adb_foreground` | `{"device":"TV-A","includeNode":true}` | 可比较应用、窗口与控件 |
| 6 | `dump_image` | `{"device":"TV-A","mode":"image"}` | 直接收到 PNG |
| 7 | `adb_log_session` | `{"action":"read","sessionId":"L","limit":20}` | 返回 C，下一次 read 从 C 继续 |
| 8 | `adb_log_session` | `{"action":"search","sessionId":"L","query":"MediaCodec"}` | 独立搜索，原 read 游标不变 |
| 9 | `adb_screen_record` | `{"action":"stop","sessionId":"R"}` | 用 status 等到终态，验证 MP4 可播放 |
| 10 | `adb_log_session` | `{"action":"stop","sessionId":"L"}` | 验证日志文件、缺口、任务均已收尾 |

再做一次故障演练，在序列执行中模拟 A 掉线，确认 B 收到的设备操作为零。对已经执行的步骤只报告证据，不补发。允许设备发现操作查询主机列表。

## 7. 评审重点与依据

实现前优先确认三项产品选择。默认截图是否允许追加图片块，文件输入输出是否按配置目录约束，首期会话是否只在当前 MCP 进程内有效。以上建议兼顾旧调用、文件可控和单命令安装。若需跨重启恢复或开放任意主机路径，需要另做生命周期或权限设计。

- [ADB 命令手册](https://android.googlesource.com/platform/packages/modules/adb/+/refs/heads/main/docs/user/adb.1.md) 说明主机连接、序列号与 transport ID 选机。[Android ADB 指南](https://developer.android.com/tools/adb) 说明截图原始流和录屏时限。
- [Logcat 选项源码](https://android.googlesource.com/platform/system/logging/+/refs/heads/main/logcat/logcat.cpp) 区分限量退出与持续采集。[screenrecord 信号处理](https://android.googlesource.com/platform/frameworks/av/+/refs/heads/main/cmds/screenrecord/screenrecord.cpp) 给出正常停止依据，厂商差异须用目标设备确认。
- [MCP 工具内容类型](https://modelcontextprotocol.io/specification/2025-06-18/server/tools) 和 [MCP 取消语义](https://modelcontextprotocol.io/specification/2025-06-18/basic/utilities/cancellation) 用于核对返回类型、请求生命周期和取消后行为。
