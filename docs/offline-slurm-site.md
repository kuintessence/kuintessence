# 离线 Slurm 普通用户站点

普通用户可通过 SSH 隧道连接平台，在 Slurm 集群提交作业并准备离线软件。本页以 HOME 共享、分区 `cn`、SSH Host `kq-service`、预置 Python 3 和 Apptainer modules 的站点为例；实际部署须替换分区、地址和运行环境。平台与站点应使用相互兼容的版本，集群操作由现场授权用户执行。

现场源码、配置模板和先 inventory 后发行的操作步骤见[普通用户站点工具包](../examples/slurm-user-site/README.md)，初始化见[SSH 接入手册](../examples/slurm-user-site/SSH-TUNNEL.md)。不要将云端 Ubuntu 测试发行直接用于未知 HPC。

## 网络：一个入口，两种客户端方式

默认 `ssh-forward`：Agent/CLI 使用真实 HTTPS URL，底层连接映射到 `127.0.0.1:18443`，SSH 转发到云端统一入口。平台域名和 Agent 域名使用不同 TLS SNI，共用入口端口。普通 API 经原有 HTTPS 网关，Agent SNI 透传到 Server direct mTLS listener；后者仍完成证书链、有效期、撤销与 Agent 身份校验。

可选 `http-proxy`：SSH 转发云端 HTTP CONNECT 代理端口，客户端显式使用本地代理。CONNECT 不解密 TLS。只设置系统 `HTTPS_PROXY` 不构成配置，必须设置 KQ 的传输模式。

| 参数 | 契约 |
| --- | --- |
| `KQ_TRANSPORT_MODE` | `ssh-forward` 或 `http-proxy`；不配置时保留既有客户端行为 |
| `KQ_ALLOWED_ORIGINS` | 空格分隔的 HTTPS origins，无 path；每个目的端必须在表内 |
| `KQ_FORWARD_MAP` | JSON，例如 `{"https://platform.example.com":{"host":"127.0.0.1","port":18443},"https://agent.example.com":{"host":"127.0.0.1","port":18443}}` |
| `KQ_HTTP_PROXY_URL` | HTTP 代理 origin；使用 SSH 认证，不支持 URL 内代理密码 |
| `KQ_TLS_CA_FILE` | 可选 PEM 信任包；同时覆盖业务入口和 Agent 服务端证书链 |
| `SERVER_HTTP_URL` | API base，如 `https://platform.example.com/platform` |
| `SERVER_GRPC_URL` | Agent SNI origin，如 `https://agent.example.com` |

初始化脚本根据两条业务 URL 自动生成 allowlist、连接映射及代理地址，写入 Agent 启动配置。额外业务域名须显式加入 `KQ_ALLOWED_ORIGINS` 并在网关配置对应路由。Bun fetch、HTTP/2、宿主 curl 均使用同一策略，保留 HTTP Host、TLS SNI 和预签名 path/query。自动重定向被拒绝，平台必须给机器客户端返回最终可达 URL。没有公网直连回退。

容器内 localhost 与登录节点不同；启用站点传输时拒绝旧的容器内 curl 下载，改用宿主 Agent 预先准备共享文件。计算节点不连接本地隧道。

## 云端准备

1. 按正常发布流程构建修改后的 Server、CLI 和 Agent。先执行数据库迁移，再启用 Server。新增迁移 `0073_classy_dagger.sql` 为 `file_transfers` 增加 nullable `resume_session`，`0074_neat_zarda.sql` 为 `agents` 增加 nullable `site_operations`，`0075_workflow_output_publications.sql` 增加普通 Workflow 输出发布 outbox，`0076_workflow_output_publication_pending_index.sql` 增加待处理记录局部索引，`0077_workflow_output_publication_intents.sql` 保存与 Workflow job 同事务创建的输出发布意图。先升级 Server，再升级 Agent：新版分片 URL 响应关联字段需要 Server 回显；旧 Server 不能为新 Agent 提供该保证。
2. 在既有 platform Docker network 上配置 `deploy/site-gateway/compose.yml`：`PLATFORM_HOST`、`AGENT_HOST`、`HTTP_GATEWAY_UPSTREAM`、`AGENT_MTLS_UPSTREAM` 均填实际值，两个主机名必须不同。`KQ_SITE_BIND` 默认 `127.0.0.1:18443`，供 SSH Host 转发。已有 HTTP 网关继续提供 TLS；Agent upstream 配置 `MTLS_MODE=direct` 及真实服务端证书。模板默认拒绝未知 SNI。
3. 校验 OCI `/v2/`、材料 API、对象 bucket 路径和认证挑战。对象 URL 由 Server 按统一入口签名，客户端不修改签名 authority；不能添加额外 S3 path prefix。普通 HTTP 网关的大文件路由关闭缓冲，设置适合大文件的超时。平台域名 DNS 从云端解析；集群通过连接映射无需解析该域名。
4. 正向代理模式可使用现有合规 HTTP CONNECT 代理。新增 `deploy/site-gateway/squid.conf.example` 提供只允许两个平台域名和 TCP 443 的配置样例；监听仅开放给 SSH 可达的内部地址，不做 TLS 解密。
5. 配置 `SITE_RELEASES_DIR` 并把同一个发布目录以只读卷挂载到 Server。未配置时不开放站点发布接口。签名私钥保留在发布端，不挂载到 Server 或集群。
6. 注册后核对本站 queue 与 Agent/partition 绑定；同时通过 `POST /platform/api/admin/cluster-file-roots` 登记所需的共享文件根，明确 `providerOrgId`、本站 `agentId`、绝对 `path`、`enabled=true` 和必要的 `visibleOrgIds`，再调用 `POST /platform/api/admin/cluster-file-roots/:id/check`。仅注册Agent不会自动授权文件访问；已有其他站点的文件根也不会覆盖新Agent。只开放实际输入/输出测试目录，不把整个HOME或本地状态盘开放。文件根缺失时手动传输会在创建记录前返回403，须先由有权限的操作者补根配置，再重试原创建请求；已有transferId时用原ID恢复。

统一入口部署示例（值由运维填写）：

```bash
export PLATFORM_HOST='平台证书中的域名'
export AGENT_HOST='Agent证书中的域名'
export HTTP_GATEWAY_UPSTREAM='已有HTTPS网关主机:端口'
export AGENT_MTLS_UPSTREAM='direct-mTLS监听主机:端口'
export PLATFORM_NETWORK='已有Docker网络名'
export KQ_SITE_BIND='127.0.0.1:18443'
docker compose -f deploy/site-gateway/compose.yml config
# 审阅渲染配置、证书、上游后，由部署方执行 up -d。
```

Nginx 模板依赖 stream/ssl_preread 模块；固定的 `nginx:1.27-alpine` 镜像已静态编译这些模块，无需 `load_module` 加载 `.so`。部署方须执行 `nginx -t`，并实际测试 HTTP/2 双向流；仅访问 HTTP health 不算运行检查。

## 签名站点发行包

平台通过以下只读接口交付：

- `GET /api/site-releases/:channel/manifest.json`：当前通道清单。
- `GET|HEAD /api/site-releases/releases/:sha256/:name`：固定清单目录下的签名及文件，支持 `Range: bytes=N-`、ETag、If-Range。

Web path 部署在上述地址前加 `/platform`。这些接口与既有 Agent 下载一样不授予注册或材料授权。只发布可公开分发、不含凭据的工具；受限软件继续走材料票据链路，不能放进公开发行目录。

manifest v1 必须包括 `sequence`（单调递增）、`serverRevision`（真实 40 位构建提交）、`stateFormat`、`architecture`、`minGlibc`、`cpuFlags`、`redistribution: unrestricted`，以及文件数组。每项包含 `name/role/size/sha256/executable`；必须各有一个 `agent` 和 `cli`。Spack 接入再提供 `runtime-sif`、`site-profile` 和可执行 `spack` 入口。

可选的签名字段 `serverProtocolRange: {"min":1,"max":1}` 表示发行支持的 Server 站点协议闭区间。Server 的 `GET /api/agent-binaries` 实时响应增加 `siteProtocolVersion`，来自运行代码的协议常量，不从磁盘上的二进制 manifest 或环境变量读取。新版 bootstrap 按协议范围判断兼容，`serverRevision` 保留构建来源含义；产品包版本和 Git commit 不用来推断协议兼容。协议版本须在破坏站点 HTTP/connectRPC/注册/传输契约时提升，`stateFormat` 继续单独约束状态迁移。范围只能覆盖实际验证过的协议，具体发布顺序见[准备手册](site-release-preparation.md)。

旧发行缺少该字段时仍严格要求 revision 相等；有范围但 Server 未报告协议或超出范围时拒绝安装和暂存，不消费注册 token、不切换当前发行。旧 bootstrap 不会自动获得此能力，须通过可信渠道更新。遇到 `Site release and deployed Server revisions differ`，核对报错中的两端 revision，再由发行方验证兼容并重新签名发布；不要手改已签名清单或删除已有注册身份。`GET /api/agent-binaries/manifest.json` 仍是原始构建文件，实时协议字段只在 `/api/agent-binaries` 响应提供。

失败安装依赖复用、旧 worker 停止证明及恢复验证证据使用 `slurm-site-v5`。旧 `slurm-site-v4` 已包含作业提交中标记、持久终态快照和 Slurm worker generation，但不能读取新增安装记录。初始化继续拒绝 v4→v5 原地激活及 v5→v4 普通回滚；旧站点须另行审查迁移，新站点可首次安装 v5。此字段是发行契约，不能为了允许切换而伪造相同值。

`spack` 入口可作为与同目录 SIF 配套的可移植启动脚本，支持平台现有 `SpackManager` 的版本/查询调用。其自身也需摘要校验。SIF 内的固定 `/opt/spack` 必须包含离线 solver/bootstrap 依赖；仅提供 Spack 源码压缩包不足以初始化受管运行环境。

```bash
# 一次生成 Ed25519 发布密钥；私钥权限 0600，公钥通过可信渠道放入现场配置。
openssl genpkey -algorithm ED25519 -out release-key.pem
chmod 600 release-key.pem
openssl pkey -in release-key.pem -pubout -out release-key.pub.pem
# 按发行准备手册填写request.json，构建独立CLI/Agent及可信附加文件：
bun deploy/site-release/prepare.ts request.json /tmp/kq-release-review
# 审核manifest.json和prepare.json后，单独签名发布：
bun deploy/site-release/publish.ts /tmp/kq-release-review/manifest.json /tmp/kq-release-review/artifacts /站点发布根目录 stable release-key.pem
```

发布工具校验复制后的文件大小和摘要、签名原始 manifest 字节，再原子切换通道指针；同一内容可重复发布，通道拒绝降低序号或复用序号发布不同内容，不重启服务。同一通道使用发布锁互斥，竞争者明确失败；崩溃遗留锁必须先核实发布进程已停止，不自动抢锁。清单 SHA-256 是不可变发行目录 ID。初始化端先取清单，再按其 digest 获取签名，避免通道切换时混用两次响应。

准备工具与签名发布独立，显式记录目标架构、Bun target、glibc/CPU、状态格式和源码是否含未提交修改；可绑定计算节点 inventory 的原始摘要，并在 `requireSpack=true` 时拒绝缺失或不匹配的 SIF/profile/Spack 入口。具体输入与审核步骤见[发行准备手册](site-release-preparation.md)。已构建 CLI 可以执行 `--help`，不通过启动 Agent main 验证产物。

Forge OCI 源码布局不等于 runtime SIF。科学软件的 recipe、lock、源码、resource、patch 及编译依赖继续通过现有离线交付导入、绑定和 material preflight。未完成闭包或未匹配本站 OS/CPU/MPI 的包不会因此变成可安装。匹配本站的 SIF、site profile 与材料需由平台准备和发布。明确启用离线传输的站点，在尚未安装且缺少可信闭包证明时不会显示“可安装”；仍可显式发起隔离安装审计，成功 build/verify 后才成为已安装。材料证明边界及原生 OCI 认证限制见[材料就绪说明](offline-slurm-material-readiness.md)。

受管软件的Workflow还须声明与已安装记录一致的完整Spack spec。解析器优先使用冻结软件revision的`spack.defaultSpec`，缺省为`package@version`；用例的`software.argumentList`可声明编译器、依赖和变体后缀，由执行器拼接后进行正常激活。已安装记录包含额外依赖约束时，只有`package@version`的简写不等于该完整spec。遇到`Workflow Spack activation failed`，先核对冻结revision及用例参数与本站安装记录，不重新编译、不修改ready记录，也不把PATH写入命令绕过激活。参数修正必须作为新的受治理用例版本发布，已冻结的失败Workflow不自动换版本续跑。

## 普通用户执行与恢复

`AGENT_SPACK_TRUST_MODE=single-user` 允许 root 或当前 UID 持有的已固定文件，仍检查所有者、父路径、摘要和只读 SIF；默认 `administrator` 保持原有保护。这个模式不隔离同一 Unix UID 的恶意进程。`AGENT_SPACK_EXECUTOR=slurm` 将 audit/install/verify/load worker 提交到 Slurm，`AGENT_SLURM_BIN_DIR`、`AGENT_SPACK_BUILD_PARTITION/ACCOUNT/QOS` 控制调用路径和资源归属。

初始化配置 `KQ_SPACK_MANAGED_MEMORY_MIB` 默认为 4096，允许 1024..1048576 MiB（1 TiB），贯通 Agent、Slurm、Apptainer 与 worker。Slurm 申请 `max(2048, budget)+512` MiB，必须不超过站点显式填写的 `KQ_SLURM_MEMORY_LIMIT_MIB`；对应 Agent 配置为 `AGENT_SPACK_SLURM_MEMORY_LIMIT_MIB`。小节点可按实际负载与容量明确配置，例如预算 2816 对应申请 3328 MiB，不降低容器隔离。新版普通用户受管初始化还要求新鲜、绑定分区/runtime/预算的计算节点隔离与能力报告。controller 保留明确终态时可在未开启 accounting 的站点完成维护对账；controller 与 accounting 均无记录时仍须保留现场，不推断作业已结束。

材料、SIF、site profile 和 worker staging 必须在共享盘。初始化复制 SIF/profile/Spack 时采用同目录临时文件、摘要校验和原子发布，中断重跑不会复用半件文件。默认 SQLite/WAL 和 Agent 锁放可靠持久本地盘。仅有共享 HOME 的站点可显式使用[回滚日志与 tmux 模式](../examples/slurm-user-site/SHARED-HOME.md)，它绑定单一主机并拒绝旧 WAL 发行；不静默更改既有数据库的存储方式。

`bootstrap ... check` 只读核验选定存储模式的目录、挂载和已有主机绑定；默认 local 模式拒绝 HOME、共享根和临时盘。同时有界查询所选 Slurm 分区是否存在且 UP，并分别报告 Python/Apptainer module、user-systemd、linger 的观测结果。它不提交作业、不建立云端连接，也不证明保留期限、account/QoS 授权或计算节点能力；这些仍须现场运行检查。

Slurm 构建先 `sbatch --hold`，保存带唯一 job name 的 `slurm.json`，再 release；身份未知、取消结果未确认时保留 staging 和 writer lock，不重复提交。worker 在计算节点采集 namespace 元数据。Apptainer 的网络隔离、PID namespace、cgroup 限额仍强制验证，未提供所需能力的集群会明确失败。

rootless Apptainer 的 cgroup 管理由**计算节点**的用户 systemd 提供；该管理器必须在整个作业期间存活，不能仅由 Slurm prolog 的短暂 PAM 会话启动。否则会话退出后的清理可能向 Apptainer scope 发送 SIGTERM，表现为退出 143。站点可通过正确的 Slurm/PAM 生命周期集成或管理员维护的用户管理器实现；登录节点的 linger 不证明计算节点已具备该能力，普通用户初始化不会自动更改系统策略。

managed install 当前保持容器本地 tmpfs scratch，并由 worker 检查其边界。Apptainer 的 `sessiondir max size` 默认可能只有 64 MiB，无法承载真实源码、solver 和构建临时文件；站点需提供足够容量并结合 worker cgroup 内存预算。例如，站点管理员可将 sessiondir 容量设为 2048 MiB，并为 managed worker 配置 2816 MiB 内存；source audit 仍使用独立 2048 MiB cgroup。容量需结合实际 DAG 和节点余量确定，普通用户不能覆盖站点策略。source audit 使用独立私有磁盘 scratch；失败保留目录会占共享盘配额，应确认没有活动 worker 后再归档清理。

worker 优先查询 Slurm controller，核验精确 JobId、JobName、JobState、ExitCode 与 `Requeue=0`；controller 明确报告作业 ID 已不存在时才回退 accounting。accounting 未启用不妨碍仍由 controller 证明的等待、终态收集或显式恢复；没有记录或身份冲突仍保留现场，不视为已停止。丢失提交响应时，唯一的实时 squeue 记录可用于接管原作业，不重复 sbatch。

Slurm 内存请求为 `max(2048, AGENT_SPACK_MANAGED_MEMORY_MIB) + 512` MiB，覆盖固定 2 GiB source audit 与配置的 managed worker 预算并保留余量；默认请求 4608 MiB，配置 managed 2048 时请求 2560 MiB。该请求不改变 worker 内部隔离限额或宿主内存准入检查。预算必须覆盖 Spack recipe 加载、编译子进程和 tmpfs 的总峰值，不能只按软件可执行文件大小估算。调度器明确返回 `OUT_OF_MEMORY` 时，平台提示提高 managed 预算及匹配的 Slurm 申请；`FAILED 137:0` 或 `0:9` 仅报告进程被杀并建议检查资源，不将任意 stderr 中的 OOM 字样当作证明。

| 中断点 | 行为／恢复 |
| --- | --- |
| SSH 断线 | 用户服务保活重启；Agent 重连，运行中的 Slurm 作业不取消；仍在准备输入的派发不被重连误判为失败 |
| 网关 HTTP/2 平滑重启 | 收到 GOAWAY 后为新请求重新建立经过验证的隧道；已接受的旧流继续完成。新隧道 TLS 验证失败也不主动终止旧流；不会重放已经提交到流中的业务消息 |
| 普通作业提交后 Agent 崩溃或 sbatch 返回丢失 | 提交前保存完整 spec 和输出约定；返回未知、空/无效 ID 或提交进程被终止时保留记录；重连/重启以及默认每 30 秒串行查询同一 UUID 的 squeue/sacct，默认 sacct 查询失败时自动回退严格 controller 对账（精确 UUID comment、稳定名称及 account/当前 UID；controller 无保留记录仍视为不确定），恢复同一作业；查不到或不确定时不上报虚假失败、不重复提交。查询有超时，未知状态继续重试；未知提交的取消也须先确认真实 scheduler ID |
| 用户取消 | scancel 成功仅代表请求受理；Slurm 必须返回同一 ID 的明确终态后才清理输入和账本、发送取消确认。取消失败或仍运行时保留撤销记录，周期重试；关停不会重新接管已撤销作业 |
| 材料下载 | 保留 digest 绑定的部分文件，新实例从已有长度续传；完成后全量摘要校验才发布 |
| 登录节点对象下载 | 已授权 NetDrive 大小和摘要绑定 `.part`，短读自动重试，URL续签后继续；整件校验及原子发布，详见[下载与上传恢复](offline-slurm-multipart-recovery.md) |
| 材料票据过期 | Agent 私钥签名申请新票据，Server 核验当前证书、连接身份、权限、operation 和同一 manifest；签名时间窗口 60 秒 |
| 构建中断 | 相同 staging 重入查询旧作业；进程重启后用 `kq site recover-spack` 核对原 owner、operation、release、staging 和 Slurm 唯一终态，追加恢复记录后重新安装；见[恢复命令](offline-slurm-recovery.md) |
| 作业输出采集暂时失败 | 普通作业遇到已识别的临时 I/O 错误，保留活动账本并重试原作业的采集；新版已有真实终态快照时，重启后直接采集，不再依赖 Slurm/accounting 历史；旧记录仍需查询历史。不重新提交。缺文件、权限或安全错误不冒充网络故障；见[输出采集恢复](slurm-submission-recovery.md) |
| 结果上传 | Agent 保存分片摘要与 ETag；Server 保存 owner/Agent/source/target/uploadId 绑定，无长期 bearer token |
| 普通 Workflow 输出发布中断 | 普通 Workflow 在 job 提交事务内保存 intent，终态及采集事实持久化后可自动补建 publication；再复用逐文件 transferId、上传会话及已发布结果；全部文件提交成功后才释放工作目录。DAG 状态与文件恢复分开，见[输出发布恢复](workflow-output-recovery.md) |
| Server 重启 | 普通 Workflow 已入库 publication 自动扫描恢复；用户手动传输通过下述接口显式恢复，重新授权后复用同一上传会话，不重跑科学作业 |
| 科学应用被终止 | 需要应用自己的 checkpoint；KQ 不推断计算检查点 |

恢复传输使用已登录平台客户端调用 `POST /platform/api/files/transfers/<id>/resume`。仅允许恢复自己的 failed 传输，重查来源授权和集群路径权限。Agent 在线且原始输出未改变、对象存储会话未被清理时可跳过已上传分片。取消 failed 传输会清理其持久上传会话。若对象存储已完成该 uploadId，Server 使用持久 completion 重放最终提交，校验实际对象 SHA-256 并返回原 file id；网盘记录与授权 outbox 同事务。此时 Agent 可以离线。若 uploadId 与对象都已被清理，须新建传输。详见[最终提交恢复](offline-slurm-multipart-recovery.md)。

材料 Range 当前节省 SSH/集群链路字节：Server 仍读取并校验完整 Registry blob 后跳过前缀，不声称内部 Registry 链路已节省同样流量。Agent 的主机下载、材料缓存与上传本地 spool 新增字节/inode admission，明确它不代表共享盘用户配额。部分文件和上传回执继续保留恢复；站点维护可清理无引用工具发行、旧完整材料和已有终态证明的过期失败现场。手动清理、可选空闲 timer、一致 SQLite 备份与跨格式恢复步骤见[站点维护](slurm-site-maintenance.md)。

## 更新、诊断与现场运行检查

初始化工具支持 `check/doctor/install/stage/prepare-capabilities/activate/rollback/services/maintain`。首次注册可用终端隐藏输入，或 `KQ_REGISTRATION_TOKEN_FILE` 指定私密文件/标准输入；复用身份前验证完整配置与证书，注册结果不明时保留证据、不重复注册。默认更新 timer 每六小时检查、随机延迟最多 30 分钟，只暂存。暂存检查签名、摘要及profile绑定，不因旧计算能力报告过期而阻止拉取；启用新Spack配置仍要求新鲜且匹配的能力报告。激活或回滚须显式设置 `KQ_MAINTENANCE_WINDOW=1`，停止 Agent，并成功取得同一状态锁；仍有 Slurm 构建或其状态不明时拒绝激活。stateFormat 不同会拒绝切换。版本序号和发行摘要作为一条原子反降级记录写入，再发布暂存指针；普通激活也检查该记录，只有显式 rollback 能回退且不会降低已接受序号。完整命令见现场工具包说明，完整部署清单与运行顺序见[交付清单](offline-slurm-acceptance.md)。

平台 Agent 卡片新增可展开的站点运行状态，分别展示连接方式、单用户/管理员信任边界、安装执行位置、材料、安装、作业、传输和更新。报告只包含枚举、计数、时间与摘要；不上传本机路径、URL、token 或自由文本错误。报告过期或 Agent 离线时明确标为最后观测；旧 Agent 显示未上报。诊断证据为 `doctor.json`、`status.json`、systemd journal 和 Slurm `slurm.json`。

`kq site doctor` 使用现存 Agent 证书的签名证明自动取得短期诊断材料，检查 HTTPS、注册身份、独立 HTTP/2 mTLS 双向流、材料 HTTP GET、对象 GET/PUT 与 multipart 上传/下载。独立诊断流不注册或替换运行中的 Agent。没有凭据或服务未提供诊断端点时报告 `not-tested` 并返回非零，不能算通过。材料探针验证传输链路，真实 Spack 材料授权与闭包仍由安装运行检查验证。

平台须启用 `NETDRIVE_ENABLED`，正确配置 `NETDRIVE_PUBLIC_URL` 为无 path 的可达 origin。显式出口配置无效时启动失败，不回退内部地址。诊断对象使用独立 `site-diagnostics/` 前缀、五分钟会话，客户端结束时清理，服务定时清理失败会重试。Server 重启会失去内存中的探针会话，因此部署方还须为该前缀配置对象生命周期和未完成分片清理；不要把该策略应用到用户数据。

网关平滑排空发送 GOAWAY 后，原有流继续完成，新请求共用重新校验 TLS 的新会话；TCP 已断开的流按消息回执与持久作业账本恢复。

现场运行检查顺序：两种网络模式的注册与 mTLS 双向流 → modules 作业 → 空缓存离线材料安装与真实软件作业 → SSH 中断 → Agent SIGKILL → 材料续传/票据过期 → 上传失败与 Server 重启恢复 → 更新损坏/不兼容和回滚。每项核对 jobId、uploadId、digest 与文件内容；未进行真实现场运行检查前不标记生产就绪。

## 现场发布与适用范围

部署前仍须准备本站 OS/CPU/glibc、编译器与 MPI 匹配的签名 CLI/Agent、SIF、Spack 入口、site profile、lock 与完整离线材料。`module avail` 不是计算节点可运行证据；先执行 modules 小作业，再验真实软件。工具包的 `result.json` 提供版本化、脱敏的计算节点 inventory；编译器/MPI 只对明确选择的 module 做版本探测。该报告用于准备本站发行物，不证明整个异构分区或 Apptainer 隔离能力。

构建恢复先确认旧 Slurm worker 已停止且不会重新排队，并私密保留失败 attempt。相同 spec、材料、profile、runtime 下可在原 record/prefix 恢复：独立只读 Slurm 验证已完成依赖的安装清单、依赖闭包与文件内容；安装前后重查摘要、权限和 mtime，未完成根包重新构建，最后另起完整验证才发布 ready。不承诺从任意编译指令继续。无法证明原 owner 停止、缺少 staging 绑定、依赖损坏或 Slurm 记账不明确时拒绝，保留现场给站点调查。更新自动下载与维护激活分开，回滚必须满足相同 stateFormat 与停止 Agent/构建的条件。

## 导入集群的 Environment Modules

在与作业相同的登录环境中收集可见清单。Tcl Environment Modules 5 可用下面的命令包含隐藏模块。Lmod 可用 `module --terse --show_hidden avail`。对于分层 MODULEPATH，先加载站点要求的编译器或 MPI，再分别收集各层清单。

```bash
module -t avail --all > modules.txt 2>&1
```

在 **算力中心 → 软件 → 集群策略 → 集群详情 → 本地 Environment Modules** 合并清单文件，核对数量并保存。合并按完整名称去重，名称行保留已有 external 配置，三列行更新对应配置。编辑框可直接删除已下线模块。两人并发保存时，后提交的一方需要先重新载入。每份文本支持 2 MB，每个 Agent 最多 20,000 行有效模块。

也可以在已登录 KQ 的运维机上用 CLI 同步，集群登录节点只负责列出模块。以下 Bash 示例适用于 Tcl Modules。等 SSH 成功退出后再预览；分层站点应先把各层完整输出合并到同一文件。

```bash
ssh hpc-login "bash -lc 'module -t avail --all 2>&1'" > modules.txt &&
  kq agent sync-modules "$AGENT_ID" modules.txt --org "$PROVIDER_ORG_ID"
```

预览中的 `added`、`updated`、`missing` 分别列出新增、修改 external、此次未见的模块。默认保留未见项，已有 external 在导入纯名称行时保留。核对文件和预览中的 `revision` 后，用同一文件和选项执行以下命令。相同清单重复同步不会增加修订号。

```bash
kq agent sync-modules "$AGENT_ID" modules.txt --org "$PROVIDER_ORG_ID" --apply "$REVISION"
```

若需移除已下线模块，在预览和应用时都加 `--prune`，先核对 `removed` 里的每一项。仅对覆盖所有层的完整清单使用该选项；清单为空或修订号失配时会中止。移除批准配方引用的模块会使该配方暂时无法提交。

需要在 Spack 中使用的软件可按下列方式加入清单。三列分别为 module 名、带版本的 Spack spec、站点确认的绝对安装前缀，以制表符分隔。页面可导出已配置条目的 `packages.yaml`。文件合并只登记模块名或显式填写的映射。要确认程序在某分区可运行，仍需在计算节点加载、运行并核对版本或链接库。

```bash
printf 'zlib/1.3_gcc\tzlib@1.3\t/opt/site/zlib/1.3\n' >> modules.txt
```

## 用站点批准的配方提交原生 Spack 构建

在没有作业级 user namespace 或 cgroup 委派的 Slurm 分区，算力中心管理员可从同一详情页提交已批准的原生构建。构建以普通作业账号执行，具有该账号的文件权限。仅登记已审阅、可公开再分发的配方和源码，由站点签名发行通道交付到集群。受许可材料需要走各自的受治理安装流程。

使用原生配方的站点可在新版启动器的 `site.env` 设置 `KQ_ENABLE_SPACK=1` 和 `KQ_SPACK_MODE=native`。此模式通过普通 Slurm 作业执行站点批准的配方，Agent 升级只需 Agent 和 CLI 发行。默认的 `managed` 模式继续校验计算节点隔离、SIF 和站点 profile。

部署者在 Server 的 `SITE_RELEASES_DIR/native-builds/<providerOrgId>/<agentId>.json` 登记一个数组，每项批准一个 spec、一个队列与一组材料。该目录只供 Server 读取。以下摘要与路径均为示例，应替换为站点验收过的值。

```json
[{
  "spec": "example@1.0",
  "queueId": "site-cpu",
  "manifest": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "lockDigest": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  "files": ["native-build.py", "recipes.tar.gz", "spack.tar.gz", "example.tar.gz"],
  "releaseRoot": "/shared/kq/releases",
  "store": "/shared/kq/native-store",
  "workRoot": "/shared/kq/jobs",
  "resources": {"cpus": 2, "memoryMb": 4096, "wallTimeSec": 1200},
  "modules": [{"name": "zlib/1.3_gcc", "external": {"spec": "zlib@1.3", "prefix": "/opt/site/zlib/1.3"}}]
}]
```

同一 Agent 可按队列分别批准相同 spec。每个 `(queueId, spec)` 填写一条记录，材料、资源、模块和 lock 可以随队列变化。在详情页按按钮上的队列选择目标。

登录节点先经 KQ 下载并验签，将列出的 tool 文件暂存到 `releaseRoot/<manifest>/`。在原生构建按钮提交时，Server 复核算力中心管理权限、集群软件策略、当前 module 配置及队列归属。提交人的队列权限、取消和查询沿用 KQ 作业接口。工作目录按请求隔离。构建作业复验每个输入的 SHA-256，加载列出的模块，并将选定 externals 写入 `KQ_NATIVE_PACKAGES` 指向的文件。站点的 `native-build.py` 负责离线具体化、安装到 `KQ_NATIVE_STORE`、实际运行并检查软件，以及写出 `spack.lock` 和 `result.json`。回执必须含调度器的完整 `jobId` 和 lock 的 `lockSha256`。站点变更配方、ABI、模块或 lock 后需更新批准记录。

在集群详情的验证历史中展开“查看该环境的试运行记录”，可按环境逐页查看 Slurm 作业和样例回执，每页 50 条。平台使用原 Slurm 作业的探针记录和回执摘要定位获准方案；同一目录下的另一份配方不会替代原方案。映射发生变更后，新提交的验证、试运行及使用该环境的普通作业会重新核对映射。历史回执仍可查阅。提交后打开作业详情查看调度状态和回执。原生作业与容器式受管安装分别记账。原生作业成功不会向受管软件库存登记可用性。网页在提交原生构建、external 验证、上游验证或环境试运行前保存本次请求标识。若浏览器断线，在同一标签页刷新后点击 **恢复提交并查看原作业**。平台按提交人和请求标识找回原作业，同时校验机构、Agent 和输入是否一致。API 调用者可用 UUID 作为 `Idempotency-Key`，重试时沿用同一值。

批准记录的 `lockDigest` 可通过 `python3 packages/server/src/services/native-spack-lock.py /path/to/spack.lock` 计算。它按键排序并固定根节点顺序，仍包含每个具体依赖、变体、DAG hash 及 external 绑定。每次作业回执中的 `lockSha256` 对应原始文件字节。

## 从集群详情接入并验证软件

已绑定的 Slurm、PBS Pro 和 Torque 登录节点可从集群详情扫描 module、登记 external 并导出 Spack 配置。Environment Modules 和已有 Spack 是两个可选的软件来源。没有模块系统时，扫描显示“本站未配置”，保留上次清单与 external 映射。若要复用已有 Spack，在集群详情展开 **软件扫描与配置 → 查看或导入已有的 Spack 软件**，按 spec 选择 **导入预装**。Agent 通过 `spack find --json` 核对现有安装。Slurm 接入包使用 `KQ_ENABLE_SPACK=1`、`KQ_SPACK_MODE=native` 和已有可执行文件的绝对路径 `KQ_SITE_SPACK_PATH` 启用只读接入。

使用模块的站点需要让 Agent 登录环境能运行 `module`。站点使用自定义初始化脚本时，在 Agent 服务环境设置 `KQ_MODULE_INIT` 为其绝对路径，再重启服务并重扫。初始化脚本应可重复加载，且在执行作业的节点上以同一绝对路径可读。配置该路径后，扫描与原生作业会优先加载它。普通 PBS Pro 和 Torque 作业显式携带该路径，作业自行设置的值优先。扫描失败时保留上次清单，并区分命令缺失、初始化脚本失败与前置模块加载失败。原生构建、队列验证与环境试运行沿用站点批准的队列和配方。在 PBS Pro 和 Torque 上，配方应从 `KQ_NATIVE_JOB_ID` 读取带服务器后缀的完整作业号。Slurm 配方仍可读取 `SLURM_JOB_ID`。


1. 在 **算力中心 → 集群** 打开目标资源集群并选择 **接入 Agent**。也可从 Agent 注册页选择机构、可用区下的集群，或就地新建。签发后即可在集群详情看到待接入的 Agent。已有 Agent 在本机构的“待绑定的 Agent”中补选集群；旧的未兑换令牌可在注册页补选后继续使用。
2. 按注册页命令在登录节点兑换令牌。Server 一次写入令牌使用时间、证书、机构归属和资源台账绑定。集群详情可分别核对心跳、调度器、队列与软件清单。仍有 Agent 或有效注册令牌的集群需先解除绑定或撤销令牌才能删除。
3. 在集群详情展开 **软件扫描与配置 → 扫描 Environment Modules**。支持扫描的 Agent 经 mTLS 上线后首次自动扫描；默认每 24 小时一次，间隔可设为 0 关闭周期。需要查看分层模块时，每行填一组编译器／MPI 模块，按实际加载顺序排列。离线请求会等待重连。结果列出各环境的时间、模块数和错误；扫描保留人工录入项与 external，管理员可核对“本次未发现”后编辑清单。
4. 在清单录入或合并 external 的完整模块名、固定 spec、绝对前缀。打开目标队列的配方详情，从许可目录中的映射选择模块，填写要检验的相对路径，例如 `bin/example` 或 `lib/libexample.so`。可在同一次验证中添加多个模块。网页提交管理员核对过的 spec 和前缀；映射被其他人修改时，需刷新清单后重新选择探针。平台在队列分配的计算节点上逐个加载模块、运行程序的 `--version` 或加载共享库，成功后才允许应用该配置。
5. 原生安装先核对发行摘要、各材料的名称、大小与 SHA-256、模块映射及依赖锁，再选择 **批准材料并提交离线验证**。登录节点从 KQ 获取缺少的材料并验签。作业详情提供调度状态、日志、取消和输出。成功时记录安装树中实际存在的 DAG、前缀及配置文件摘要。
6. 验证只读上游时，在相同配方、队列下选择站点许可的另一棵安装树。验证作业使用空的本地安装目录，执行 `spack find` 与 `spack location`，核对已验证 DAG 的安装前缀并运行站点探针。此操作只访问现场共享文件系统。Registry 在线上游导入使用平台另行配置的出口代理。
7. 验证作业成功后选择 **应用此版本**。同一队列只有一个当前版本；要回退，可对历史成功记录再次选择应用。失败或取消的作业保留原配置。已提交作业保持提交时固定的配置。保留安装树中的已验证前缀及已加载模块，直至引用它们的作业结束。

普通作业可在提交 JSON 中指定 `"nativeProfileJobId": "<已应用的验证作业 UUID>"` 及 `"schedulingStrategy": {"queueId":"site-cpu"}`。平台 Workflow 的 Bare `SoftwareUsecaseComputing` 节点可填相同字段，并设 `schedulingStrategy: {type: Manual, queues: [site-cpu]}`。服务端在作业入库时固定配置，作业在自己的工作目录创建私有 Spack 配置。集群页也提供该版本的 shell 加载命令。

### 从网页申请首份站点方案

在集群的“软件扫描与配置”中展开 **初始站点方案**。填入本站已绑定的批处理队列 ID、受站点控制的 `siteEnv`、发行缓存目录 `releaseRoot`、作业目录 `workRoot`、安装目录 `store` 和作业资源，再填平台已发布的 `发行 SHA-256/包名@版本`。需要接入 external 或只读上游时，可以按下例的结构填写 `externalRoots`、`profileTools`。配置仅填写路径，凭据保留在现场。

平台管理员在同一面板核对申请的全部路径、资源和发行后批准。每个队列可批准一份初始方案。获准后，算力中心可以继续申请目录、上游和签名配方，登录节点通过原 KQ 通道拉取材料并验签。已有部署文件的站点继续读取原方案。

### 为站点设置原生配方发行通道

站点首次接入时，部署者可以把原批准数组放入下列对象的 `approved` 字段，旧记录保留原审核摘要和作业历史。在 `channels` 中配置站点许可的材料通道、路径和资源。日常配方通过 KQ 签名发行更新，管理员在网页上逐次审批。以下为虚构路径。

```json
{
  "approved": [],
  "channels": [{
    "channel": "site-native-recipes",
    "queueId": "site-cpu",
    "releaseRoot": "/shared/kq/releases",
    "workRoot": "/shared/kq/jobs",
    "store": "/shared/kq/native-store",
    "siteEnv": "/home/site/kq/site.env",
    "resources": {"cpus": 2, "memoryMb": 4096, "wallTimeSec": 1200},
    "externalRoots": ["/opt/site/software"],
    "profileTools": {
      "spack": "/shared/kq/runtime/spack/bin/spack",
      "trees": ["/shared/site/spack-store"],
      "probe": ["bin/example", "--version"]
    }
  }]
}
```

发行中包含角色为 `tool` 的 `native-recipes.json`，内容为配方数组。每项包含上例批准数组中的 `spec`、`lockDigest`、`modules`、`files`；`files` 包含受信任的 `native-build.py` 和构建需要的全部 KQ tool 材料。`siteEnv` 是登录节点上站点控制的配置文件。KQ 使用该文件中的 HTTPS 入口、隧道、CA 和 Ed25519 公钥。Server 校验目录文件的发行摘要，登录节点验签并逐件校验，计算作业再次验证实际输入。应将程序和共享库探针的 `externalRoots` 限于站点维护的受信软件树。

## 站点调度器的内存请求

普通 Slurm 站点保持 `KQ_SCHEDULER_MEMORY_MODE=auto` 即可。每次 Agent 启动读取 `sbatch --help`，并通过既有分区清单读取 `DefMemPerCPU`、`MaxMemPerCPU`。分区按 CPU 计费内存且客户端支持时使用 `--mem-per-cpu`，将作业总 MiB 除以总 CPU 数后向上取整。按节点请求时使用 `--mem`。客户端没有公布可用内存参数时，普通作业省略该指令，由调度器分配默认内存。探测只查询客户端和控制器，不提交探测作业。

管理员可为隐藏了策略的站点指定 `per-cpu`、`per-node` 或 `omit`。直接配置 Agent 时对应 `AGENT_SCHEDULER_MEMORY_MODE`。PBS Pro 和 Torque 上线时查询 `qmgr -c "list resource mem"`，调度器明确报告资源不存在时省略内存请求。旧版本缺少查询命令时沿用该调度器原有内存语法，管理员也可指定 `omit`。内存估算仍用于平台选队列。需要显式资源预留的隔离作业及受管 Spack 在没有可用内存参数时会报告原因。已提交作业的调度资源保持原值。

### 同名模块和批量登记

在扫描计划中分别填写各组编译器及 MPI 模块。清单以加载顺序标识同名软件，如 `gcc/12 > mpi/4 > example/1`。清单文件第一列也使用此格式，未指定环境的旧清单继续按默认环境读取。Spack 导出的 `modules` 包含前置模块。计算节点按选定环境验证，每个验证作业对同一模块名称只能选择一个环境。

展开“批量登记 external”，每页预览 20 个待登记项。单一可识别版本、唯一安装目录且有探针的项可一起确认。同一环境出现相同推断 spec、多个候选目录或缺少探针时，逐项核对。登记完成后，在目标队列运行文件探针及业务样例。

在软件验证历史中勾选“浏览全部验证历史”，按队列和验证结果查找并重新应用旧版本。验证上游树时，可在 **浏览全部验证历史** 的对应构建记录上直接选择树，使用该次验证的 DAG。试运行和普通作业加载已验证环境时，若计算节点需要初始化 module，将使用站点配置的 `KQ_MODULE_INIT`。工作流编辑器中，选择 Bare 用例后可设置批处理队列和生效环境；修改队列后须重新选择环境。

### 扫描覆盖与批量核对进度

在扫描设置中，对已成功扫描的环境点击 **检查下一批 module 的层级声明**。每次用 `module show` 检查最多 20 项，列出声明子 MODULEPATH 的候选项与检查失败项。把候选加入计划并保存，下一轮会分别报告各层的软件数量、时间和错误。最多配置 32 组，每组最多 4 个有序前置模块。动态生成、未在 `module show` 中呈现的层级可手工填写。

批量 external 预览会在当前浏览器标签页按账号会话、机构、Agent 及扫描时间保存逐项结果、页码和勾选情况。刷新后可接着检查剩余项，或重查本页待核对项。新扫描会使旧预览失效。应用或回退队列环境时，会重新核对当前获准方案、上游及 module 的 scope、spec、prefix；发生变化时，先重新验证再应用。

“本次未发现”逐个比较扫描成功的加载环境。扫描失败或未纳入本轮计划的环境保留原清单。单项和批量登记 external 时，平台在保存事务内同时核对扫描时间和清单版本。移出计划的层会立即退出扫描候选。等待新扫描期间，平台也会拒绝根据旧页面新登记或修改该层的 external。

仅通过 Tcl 或 Lmod 的 `PATH` 声明软件的站点，可以从指向 `<prefix>/bin` 的路径发现安装目录。批量预览检查候选程序的可执行权限和共享库的可读权限，实际运行仍在目标队列内验证。
