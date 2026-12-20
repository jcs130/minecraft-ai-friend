# 千灯纪与栖灯的开发和发布

两服共享 `main`。源码可以一起演进，构建、上线和回滚按目标服务器分别进行。维护者从同一提交开工，通过 PR 保留评审和验收记录。

| 本次要改什么 | 源码与运行环境 | 至少验证什么 |
| --- | --- | --- |
| 千灯纪 Youer | [千灯纪入口](paper/README.md)、`paper/plugins/` 和对应的 `paper/integrations/`，沿用千灯纪的 Java 和模组环境 | [主仓检查](.github/workflows/public-source.yml)中的相关 JDK 21 作业、变更模块的独立测试及[运维说明](paper/docs/OPERATIONS.md) |
| 栖灯纯 Paper 26.3 | [栖灯入口](paper/qideng/README.md)，JDK 25。浮岛还使用 [HUD 原型](paper/integrations/qiandeng-hud-pilot/README.md)和 `assets/cloud-city/` | [栖灯检查](.github/workflows/qideng-checks.yml)、[对应玩法的回环验收](paper/qideng/ACCEPTANCE.md) |
| MC 核心 | [agent-mc-world](packages/agent-mc-world/AGENTS.md) | 核心构建和针对性测试，涉及公共接口时分别验两端适配。栖灯对接步骤见 [SDK 联测](paper/qideng/CORE_PROBE.md) |
| 栖灯网站与客户端 | [网站和下载](paper/qideng/portal/README.md) | Node 22、网站测试、离线重建、核对文件清单和摘要。网站可单独发布 |

## 从同一条主干工作

在干净的工作副本中执行下列命令。将示例分支名和工作目录换成本次任务名。多人并行时，每个任务有独立工作树和构建输出。

```sh
git fetch origin main
git worktree add --no-track -b feat/qideng-example ../qideng-example origin/main
cd ../qideng-example
git diff --check
```

完成修改和验证后，将短分支推到自己的远端并以 `main` 为目标提交 PR。说明受影响的服务器、实测命令和结果、未验证项、状态兼容性和回滚方式。多人共用的分支保留提交历史，禁止强推覆盖协作者。合并后，新任务重新从 `origin/main` 开始。

`feat/qideng-pure-paper-26.3` 的旧基线为 `c3d0cf4f3`。历史报告和旧版下载保留当时的分支名与摘要。已发布网页可能仍引用该分支，待确认外部链接和协作工作树均已迁移再单独清理。

## 栖灯的检查和打包

在 `paper/qideng` 使用 Python 3.12、PyYAML 6 和 JDK 25。首次需要下载固定摘要的构建依赖。以下命令不启动服务器。

```sh
python -B verify.py --quest
python -B -m unittest discover -s agents/tests
python -B cloud/release/rebuild.py --compile-only --cache .lab
cd portal
npm ci --ignore-scripts --no-audit --no-fund
npm test
```

- `--compile-only` 编译完整插件集合，适用于开发中的代码。默认 `rebuild.py` 会把编译结果与当前基线逐字节对照，适合复验已有版本。
- 新版发布前按目标版本更新上一个基线、模块变更范围、清单和摘要。旧 qd30 增量仅允许浮岛插件变化，新的伙伴版本应单列发布并验证数据兼容性。保留已发布文件及其旧摘要。
- 用独立测试世界和合成身份实测。托管玩家、个人伙伴、居民各自管理身份和动作。禁止同一个真实角色同时接入两服或把测试身份写入正式资料。

## 双服独立发布

合并 PR 只改变仓库。两服分别记录实际发布的提交号、目标、插件清单、资源包、数据库迁移、验收结果和回滚版本。共享核心升级需由各消费端分别选择要采用的版本。

1. 明确目标服和允许替换的文件。检查旧版是否可以读取迁移后的数据，备份该服的代码和必要数据。
2. 在对应环境独立验证，按该服已有维护流程发布。禁止把整个 `paper/` 复制到运行目录。两服隔离世界、数据库、账号、语音、密钥、模型、监听端口和进程。
3. 上线后读回版本和健康状态，复验变更玩法。异常时只回退受影响目标的产物。涉及数据恢复时先核实新增进度和迁移兼容性，防止覆盖玩家的新记录。
