# 玩家与伙伴的特别行装

进入伙伴的「行装与名字 → 挑选外观 → 特别行装」。使用 ModernYSM 2.6.6.6-5、允许服务器行装、开启居民显示后即可选择。有多个职业时分别保存。选「恢复普通行装」切回之前的搭配。语音中的人物、职业、授权、行囊仍属于同一位伙伴。切换时原工作和临时授权结束。

服务端只让主人看到自己的伙伴实体。**接收服务器目录的每位客户端都会缓存目录中的全部素材**。只放入服主可向所有这些玩家分发的原创或已获授权作品。不要放私人照片、专属皮肤、授权不明的同人包、个人语音或用户数据。插件不提供玩家上传、远程下载或解密接口。

玩家用「我的衣橱 → 特别衣装」。先选一套查看署名，点「试穿 12 秒」后可切换视角看正反面。只有自己的客户端会显示试穿。在这段时间内重开衣橱可确认，也可以等试穿结束。普通玩家可以直接选「穿上这套」，已开启衣装同步的朋友会看到结果。原生 YSM 可以选择已安装的特别衣装。服务端另核对可用目录和配色，居民或伙伴职业专属外观不可直接穿用。玩家和伙伴分别保存，个人确认后按完整摘要重连，缺少对应文件时保持普通外观。

## 给自己的作品做适配

先完成 [Wardrobe 构建](README.md)，离线转换还需 Pillow。准备一个本机目录，其中包含 plan.json、自己的模型目录或 ZIP 包。下面示例中的文件名、作品名、署名和授权说明都应换成作品的实际信息。

```json
{
  "models": [
    {
      "name": "渡口新衣",
      "gender": "通用",
      "source": "original",
      "geometry": "models/main.json",
      "texture": "textures/day.png",
      "credit": "项目作者 · 本服原创",
      "notice": "NOTICE.txt",
      "scale": 1
    }
  ]
}
```

- 一次编入 1 至 24 套。gender 为男、女或通用。credit 为公开的简短署名，notice 可指定详细说明。模型包和导入计划都留在服主管理的本机目录。
- 展开式作品支持单份 Bedrock 方块几何，含新版 minecraft:geometry 和单个旧版 geometry.*，静态 PNG 每边 8 至 2048 像素。逐面 UV 才能缩放。最多 384 根骨骼、4096 个部件。显式选几何和贴图，使用新服动作。不会导入源包的脚本、控制器或其他文件。
- 完整的本服授权 .ysm 使用独立入口。计划中的每项只填 name、gender、source、credit、sha256、variant、notice。source 指向来自本机的原包，最多 2 MiB。variant 是实际纹理名，notice 是公开署名文本。旧版 15 的 CC0 作品可填 normalize 值 v15-cc0。旧版 4 的 v4-cc0 只对已核验的艾莲芙原始摘要开放。以固定的 [ModernYSM 编码器](https://github.com/hongshaoluobotou/ModernYSM/releases/tag/2.6.6.6-5) 在离线子进程中验证原包，按客户端读取的网络布局生成单独封装的 .qdc，核对模型、纹理和动画等内容。版本号相同不代表文件和网络布局相同，勿直接改后缀。
- 每个新增传输缓存上限为展开式 1 MiB、完整原包 2 MiB，附加总计最多 3 MiB。按 24 KiB 分段，每个观看者每两刻发至多三帧。不要使用未经核实或包含个人资料的包。

```powershell
python -B wardrobe/companion_import.py --cache .lab --plan "$work/plan.json" --output "$work/candidate"
python -B wardrobe/it/owner_art.py --cache .lab
python -B wardrobe/it/owner_art.py --cache .lab --collection "$work/candidate"
```

输出路径必须尚未存在。只将通过检查的 candidate 整个目录在停服时安装为 plugins/QidengWardrobe/companions，保留 manifest.tsv、NOTICE.txt 和以 SHA-256 命名的二进制文件。随实例备份，切勿打进通用插件包。绑定按内容摘要记录。缺文件、摘要错误、条目重复时整批附加外观跳过，49 套内置行装仍可用。需要恢复时停服并还原先前备份的 companions 目录。

## qd22 的原创伙伴与预设

不需要旧服、账号、语音或外部模型就能生成星砂、栖柚、砚雪和南弦。先按 [Wardrobe 编译](README.md) 准备依赖，在 `paper/qideng` 用一个尚不存在的目录操作。

```powershell
$work = Join-Path (Resolve-Path .lab) "four-travellers"
python -B wardrobe/travellers.py --output $work
python -B wardrobe/companion_import.py --cache .lab --plan "$work/plan.json" --output "$work/built"
python -B wardrobe/it/owner_art.py --cache .lab --collection "$work/built"
python -B wardrobe/it/profile_pins.py
python -B wardrobe/presets.py --collection "$work/built" --output "$work/model-roles.tsv"
python -B agents/it/studio.py --cache .lab --accept-eula --art-directory "$work/built" --role-cards "$work/model-roles.tsv"
```

最后一条仅在本人已同意 Minecraft EULA 后运行。它启动一次性回环服，验证两名普通玩家的独立设置、声音、见面语、行囊和重启恢复。四份源目录均由本仓库的几何、材质和骨骼代码生成。不要将源目录、转换计划或测试工具装入服务器。

停服并冷备后，装入完整的 `built` 作为 `plugins/QidengWardrobe/companions`，角色表放在 `plugins/QidengAgents/model-roles.tsv`。整组切换和回滚。启动查 `modelProfiles=4` 与 `outfits=53`，同时确认两人的菜单和重登。给已有服务器扩充时先将全部选定源素材编成同一目录，原来的目录及数据库要留在备份中。服主另配三份本机原作时为 7 与 56。旧的可米和外观重建版均未选入。

`presets.tsv` 每行绑定审核时的模型 SHA-256 与名称。导出程序还会核对实际字节。即使文件改成同名，也不能继承另一份形象的声音或立绘。自定义资料可用 `--cards` 提供同表头的独立文件。请逐一核实权利、模型版本、贴图、画像索引与声部。模型原包与服务端传输缓存均不进通用发布包。

服主可用 `agents/it/audition.py --output <空闲新目录> --greetings` 在本机准备固定问候。依赖本机 Cormy-TTS 和匹配的音色表，输出不含任何玩家会话。只安装生成的 `greetings` 子目录到 `plugins/QidengSkyVoice/greetings`。在同目录上一级的 `partner.properties` 中选 `backend=cormy`。只有主人开启收听且当前身份、距离和身体都有效时才发送。目录不完整或校验错误会拒用固定片段。

## 独立验收

内置 49 套通过 148 项检查。另用八套临时样本验证导入上限、几何约束、ZIP 路径和脚本隔离。测试用的样本不进入正式目录。单独执行 `owner_art.py` 时，`--cache` 必须与 `wardrobe/assemble.py` 使用的目录相同，以便找到校验过的 ModernYSM 读取器。

[本服 qd22](../reports/QD22-LIVE.md) 额外安装了四份原创行装、大肥鱼原包（作者 cc）、夜灯医师（Plague Doctor，哥斯拉 / Fllz，CC0）和巡风无人机（jcs130 / Codex，CC0）。可米的旧版和概念图重建版都未安装。模型原件、署名文件、转换缓存和服务器的私有导入计划均不随源码或公版插件发布。

使用与线上相同的完整目录，合计 56 项，134 帧，1,227 项检查通过。覆盖逐段对读、错误目录键、伪造摘要、缓存损坏、重复条目、异常路径和恢复基础衣橱。七份角色资料从同一目录重新生成，与线上配表逐字节一致。

`owner_art.py` 输出的 `optionalBytes` 和 `remainingBytes` 按测试实例实际编码后的附加缓存计算。`availableSlots` 是剩下的条目数。不要按 ZIP 包或源码目录的磁盘大小判断能否装入。每次增加模型时都要用完整目录复验。

普通账号进入隔离 Paper 26.3 #277，使用真实 ModernYSM 和 Controlify 虚拟手柄验证七份预设对应的客户端实体、材质、姓名和互动。玩家另测第三人称正背面、超时还原、重开确认。第二个未安装 YSM 的协议 777 客户端选择不同服饰，第一位实际读回两件不同的衣装。重登后保留，分别恢复普通皮肤通过。

图形验收在 Windows 的[独立客户端测试目录](../reports/QD8.md)执行。`$lab` 指向已准备的 26.3 客户端，`$work` 指向前面重建四位伙伴的目录。`.lab` 中需有同版 ModernYSM，以及 [pad.py](../society/it/pad.py) 中列出的 Controlify 4.1.0 与 YACL 3.9.12。下面两次测试分开执行，只供已经同意 Minecraft EULA 的操作者使用。

```powershell
$opts = @('--cache','.lab','--accept-eula','--client-home',$lab,'--modern-ysm','.lab/openysm-fabric-26.3-5.jar')
python -B agents/it/partner_views.py @opts --art-directory "$work/built" --role-cards "$work/model-roles.tsv"
python -B agents/it/partner_views.py @opts --art-directory "$work/built" --player-outfits
```

第一项逐套核对角色表中的名字、身体和材质。试穿环节用女声旅店学徒，目录至少要有两套，且至少有一套适合她的女款或通用款。若有巡风无人机，还会测试它的专用按钮。第二项用目录前两套，核对两名玩家的独立外观。只验基础衣橱时可执行 `python -B agents/it/partner_views.py @opts`。
