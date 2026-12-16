# 同行伙伴的特别行装

进入伙伴的「行装与名字 → 挑选外观 → 特别行装」。使用 ModernYSM 2.6.6.6-5、允许服务器行装、开启居民显示后即可选择。有多个职业时分别保存。选「恢复普通行装」切回之前的搭配。语音中的人物、职业、授权、行囊仍属于同一位伙伴。切换时原工作和临时授权结束。

服务端只让主人看到自己的伙伴实体。**接收服务器目录的每位客户端都会缓存目录中的全部素材**。只放入服主可向所有这些玩家分发的原创或已获授权作品。不要放私人照片、专属皮肤、授权不明的同人包、个人语音或用户数据。插件不提供玩家上传、远程下载或解密接口。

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
- 支持单份 Bedrock 方块几何，含新版 minecraft:geometry 和单个旧版 geometry.*，以及静态 8 至 512 像素 PNG。含这两项的展开式 YSM 或其他模型包可以显式选文件。逐面 UV 才能缩放。上限 128 根骨骼、224 个部件。聊天、原模组物品、行为、脚本、控制器和其他动画文件都不导入。使用新服自制动作。加密 .ysm 和依赖自定义运行时的外观不适用。
- 使用同一份固定的 [ModernYSM 编码器](https://github.com/hongshaoluobotou/ModernYSM/releases/tag/2.6.6.6-5)。每件原始数据最多 256 KiB，传输缓存最多 27 KiB，超出即退回调整源文件。输入归档不展开到磁盘。

```powershell
python -B wardrobe/companion_import.py --cache .lab --plan "$work/plan.json" --output "$work/candidate"
python -B wardrobe/it/owner_art.py --cache .lab
python -B wardrobe/it/owner_art.py --cache .lab --collection "$work/candidate"
```

输出路径必须尚未存在。只将通过检查的 candidate 整个目录在停服时安装为 plugins/QidengWardrobe/companions，保留 manifest.tsv、NOTICE.txt 和以 SHA-256 命名的二进制文件。随实例备份，切勿打进通用插件包。绑定按内容摘要记录。缺文件、摘要错误、条目重复时整批附加外观跳过，49 套内置行装仍可用。需要恢复时停服并还原先前备份的 companions 目录。

## 独立验收

内置 49 套时 148 项协议检查通过。用八套新生成的样例装满目录，180 项通过。重复项、坏摘要、损坏贴图、骨架环、越界尺寸、越界路径和额外脚本均有相应检查。

本机另验收两份千灯纪原创作品。可米·橘灯使用 Cormy / 萌悦的项目原创几何与贴图，基础骨架为 CC0，保留来源说明。巡风无人机由 jcs130 / Codex 创作，CC0。附加包的两件作品均使用新动作。未带入现役服务器的其他模型、配置、玩家身份或模组。51 项目录通过 162 项协议检查。普通玩家进入隔离 Paper 26.3 #277，使用真实 ModernYSM 和 Controlify 依次选用两套作品、恢复青枝药囊。每次均核对实际客户端模型编号、准星命中以及右键打开本人面板。关闭立体显示后回到普通人形。只有具有以上两份同名原创作品的操作者需加下列测试参数。

```powershell
python -B agents/it/partner_views.py --cache .lab --accept-eula --client-home "$lab" --modern-ysm ".lab/openysm-fabric-26.3-5.jar" --art-directory "$work/candidate"
```
