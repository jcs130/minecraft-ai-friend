# 同行伙伴画面资源

- 六张原创人物头像来自专门为千灯纪绘制的职业图集。可用 JDK 25 运行 `java society/art/CompanionAtlas.java <原画图集> society/companion`，本目录提供转换后的六张 192 像素肖像。按巡灯向导、旅店学徒、见习药师、行脚记事员、修桥匠和林间斥候排列。
- 十八张试衣图从同一套三维模型和贴图生成。可运行 `python -B wardrobe/tools/tryon.py --browser <Chromium 路径>`。每件衣服分别渲染前后两面。没有截取或复制其他模组的美术。
- 行囊侧板内的固定中文提示用 [缝合像素字体](https://github.com/TakWolf/fusion-pixel-font/releases/tag/2026.11.10) 排印。作者为 Fusion Pixel Font Project Authors，字体采用 [SIL OFL 1.1](https://github.com/TakWolf/fusion-pixel-font/blob/master/LICENSE-OFL)。`society/art/companion_labels.py --font <10px monospaced BDF 压缩包>` 只生成固定字样的图片。资源包不含外部字体文件。按钮、名字和动态内容保留原生文字。
- `society/traveller.py` 绘制纹样、行囊、头像框和图标。代码与素材均只使用服内独立命名空间。未接受资源包的玩家继续使用原版交互。

本轮 18 张试衣图各不相同，生成脚本对尺寸和身份逐项核验。资源包两次独立构建的 SHA-256 均为 `eec4778540aa925656168fde505f450badef78b06aa0df496e6dff7668159cd2`。
