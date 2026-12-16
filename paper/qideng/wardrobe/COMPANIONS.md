# 玩家与伙伴的特别行装

进入伙伴的「行装与名字 → 挑选外观 → 特别行装」。使用 ModernYSM 2.6.6.6-5、允许服务器行装、开启居民显示后即可选择。有多个职业时分别保存。选「恢复普通行装」切回之前的搭配。语音中的人物、职业、授权、行囊仍属于同一位伙伴。切换时原工作和临时授权结束。

服务端只让主人看到自己的伙伴实体。**接收服务器目录的每位客户端都会缓存目录中的全部素材**。只放入服主可向所有这些玩家分发的原创或已获授权作品。不要放私人照片、专属皮肤、授权不明的同人包、个人语音或用户数据。插件不提供玩家上传、远程下载或解密接口。

玩家用「我的衣橱 → 特别衣装」。先选一套查看署名，点「试穿 12 秒」后可切换视角看正反面。只有自己的客户端会显示试穿。在这段时间内重开衣橱可确认，也可以等试穿结束。普通玩家可以直接选「穿上这套」，已开启衣装同步的朋友会看到结果。外部客户端不能直接指定目录中的居民服饰、特别衣装或伙伴服饰。玩家和伙伴分别保存，个人确认后按完整摘要重连，缺少对应文件时保持普通外观。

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

- 一次编入 1 至 8 套。gender 为男、女或通用。credit 为公开的简短署名，notice 可指定详细说明。模型包和导入计划都留在服主管理的本机目录。
- 展开式作品支持单份 Bedrock 方块几何，含新版 minecraft:geometry 和单个旧版 geometry.*，静态 PNG 每边 8 至 2048 像素。逐面 UV 才能缩放。最多 384 根骨骼、4096 个部件。显式选几何和贴图，使用新服动作。不会导入源包的脚本、控制器或其他文件。
- 完整的本服授权 .ysm 使用独立入口。计划中的每项只填 name、gender、source、credit、sha256、variant、notice。source 指向来自本机的原包，最多 2 MiB。variant 是实际纹理名，notice 是公开署名文本。只给明确标为 CC0 的旧版 15 作品提供额外的 normalize 值 v15-cc0。以固定的 [ModernYSM 编码器](https://github.com/hongshaoluobotou/ModernYSM/releases/tag/2.6.6.6-5) 在离线子进程中验证原包，按客户端读取的网络布局生成单独封装的 .qdc，核对模型、纹理和动画等内容。版本号相同不代表文件和网络布局相同，勿直接改后缀。
- 每个新增传输缓存上限为展开式 1 MiB、完整原包 2 MiB，附加总计最多 3 MiB。按 24 KiB 分段，每个观看者每两刻发至多三帧。不要使用未经核实或包含个人资料的包。

```powershell
python -B wardrobe/companion_import.py --cache .lab --plan "$work/plan.json" --output "$work/candidate"
python -B wardrobe/it/owner_art.py --cache .lab
python -B wardrobe/it/owner_art.py --cache .lab --collection "$work/candidate"
```

输出路径必须尚未存在。只将通过检查的 candidate 整个目录在停服时安装为 plugins/QidengWardrobe/companions，保留 manifest.tsv、NOTICE.txt 和以 SHA-256 命名的二进制文件。随实例备份，切勿打进通用插件包。绑定按内容摘要记录。缺文件、摘要错误、条目重复时整批附加外观跳过，49 套内置行装仍可用。需要恢复时停服并还原先前备份的 companions 目录。

## 独立验收

内置 49 套通过 148 项检查。测试用 2048 贴图、密集网格和自制巡风无人机验证了大模型缓存重组。实际服务器的附加目录保留大肥鱼原包（作者 cc）、夜灯医师（Plague Doctor，哥斯拉 / Fllz，CC0）和巡风无人机（jcs130 / Codex，CC0）。未沿用旧版可米。模型原件、署名文件、转换缓存和服务器的私有导入计划均不随源码或公版插件发布。

实际附加目录共 52 项，122 帧，1107 项检查通过。包括逐段对读、误用目录键、伪造摘要、缓存损坏、重复条目、异常路径和恢复基础衣橱。普通账号进入隔离 Paper 26.3 #277，使用真实 ModernYSM 和 Controlify 轮流试穿三套作品、恢复青枝药囊，每次核对客户端实体、材质、准星命中和本人手册。玩家另测第三人称正背面、超时还原、重开确认。第二个未安装 YSM 的协议 777 客户端选择不同服饰，第一位实际读回两件不同的衣装。重登后保留，分别恢复普通皮肤通过。

```powershell
$opts = @('--cache','.lab','--accept-eula','--client-home',$lab,'--modern-ysm','.lab/openysm-fabric-26.3-5.jar','--art-directory',"$work/candidate")
python -B agents/it/partner_views.py @opts
python -B agents/it/partner_views.py @opts --player-outfits
```

第一项图形验收期望候选含巡风无人机和至少一款不同的适配衣装。第二项用候选头两款。无附加目录时省略 --art-directory 及其参数，第一项仍能验证基础衣橱。
