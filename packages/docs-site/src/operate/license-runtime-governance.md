# License、Runtime 与受限材料治理

## License policy

每个生态资产带有结构化 `LicensePolicy`：

- `classification`：`open-source`、`source-available`、`proprietary` 或 `unknown`。
- SPDX 或自定义 identifier、官方 terms/notice URL 和 provenance。
- acceptance、provider source/install、consumer use entitlement。
- redistribution 和 auto-install 策略。

软件的许可要求会沿用到软件用例和工作流。许可分类为 `unknown` 时默认不能自动安装。若策略为 `review-required`，同一版本的算力中心源码/安装授权和使用方运行授权都要经平台批准且仍有效。策略为 `denied` 时，审批不能解除自动安装限制。

在算力中心的「可用性预览」或 Spack 软件详情的「集群可用性」中，按集群核对各项阻断原因。无法核对许可策略时，请软件管理员检查发布版本及其策略。若缺少条款确认，请核对许可条款，使用方运行授权获批后即可满足这项确认，无需再提交一份声明。使用预装版本也要满足适用的授权要求。

## 授权声明与审核

组织管理员在 `/software` 展开「授权与发布管理」，在「License 授权声明」选择软件版本、申请组织和用途，填写证据引用与非敏感摘要。按本地时间填写「有效期至」，留空表示长期有效。不要上传合同、密钥、POTCAR 或其他受限文件，也不要在证据引用、摘要或审核意见中写入敏感内容。相同声明已经待审或获批时无需重复提交。用途相同但证据不同的声明可分别送审。

平台管理员在同一页按软件版本、用途和证据引用区分声明。选择「核对声明」，核对申请主体、提交人、提交时间、有效期和证据摘要后，可填写审核意见，批准或拒绝待审声明。过期声明无法批准。已批准的声明可填写原因后撤销。再次打开记录可查原审核结果及撤销信息。意见和撤销原因对平台管理员及有权查看相应审计记录的人员可见。

若其他管理员已处理同一声明，页面会提示冲突并刷新列表，请重新核对最新记录。已拒绝或已撤销的声明不能重新批准，如需重新授权请提交新声明。批准结果用于软件可用性检查、用例提交和工作流提交，过期或撤销立即失效。其他仍有效的授权和独立的安装限制继续按各自的策略生效。

## Sandbox runtime binding

首个逻辑 contract 为 `python-3.12-stdlib-v1`。算力中心在 `/cp/software` 的“受管 Runtime 与受限材料”填写 provider org、Agent、已签名 runtime profile ID 和 digest。

未绑定时脚本仍可浏览，提交会返回 `RUNTIME_CONTRACT_UNBOUND`。绑定被撤销或签名不匹配时也会拒绝提交。

## VASP POTCAR 映射

算力中心将 POTCAR 文件保存在 Agent 的受限本地目录，在 `/cp/software` 登记 selector、版本、元素集合和 fingerprint。界面和数据库只保存这些 metadata。

VASP placement 同时要求：

1. provider source/install entitlement 已批准。
2. consumer use entitlement 已批准。
3. selector 属于当前 provider 和 Agent，且元素集合完整。

条件不满足时，页面会提示处理方法，例如配置对应 Agent 的本地映射，或选择包含全部所需元素的 selector。
