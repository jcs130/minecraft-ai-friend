# 千灯纪 · 栖灯云城官网

线上根地址为 [mc.kangqiang.site](https://mc.kangqiang.site/)。这个前台和读取程序服务于 Paper 26.3。原有登录、网站账号、游戏内旧服绑定、邮件、下载、直播、地图和投稿接口仍归原程序管理。新站不复制账号，也不要求游戏密码。网站对新服只有公共阅览权限。

## 栖灯整合包 1.0.0

[下载 .mrpack](https://mc.kangqiang.site/qideng/qideng-26.3-1.0.0.mrpack) · [安装说明](https://mc.kangqiang.site/#play) · [构建与验收](https://github.com/jcs130/minecraft-ai-friend/tree/feat/qideng-pure-paper-26.3/paper/qideng/portal/client)

在支持 Modrinth 格式的启动器内导入新实例，选择 Java 25。预填多人服务器地址，保留语音、行装和资源包的个人选择。整合包只包含固定版本的模组索引和一份新服务器列表。首次安装需要联网获取五个模组，不要将 overrides 解压到已有实例。

## 玩家入口

| 页面 | 使用方法 |
| --- | --- |
| [首页](https://mc.kangqiang.site/) | 复制新服地址，点击两侧箭头翻看三张公共建筑实拍。右下角场景只作导览，人数、天气和时间取自游戏 |
| [世界任务](https://mc.kangqiang.site/#tides) | 查看当前共建材料、份数、渡市投票、雾礁准备和剩余生命值。切换五期工程看后面的计划 |
| [城中百业](https://mc.kangqiang.site/#people) | 按地区、名字、职业和货品找人。点击立绘查看实时收购、售卖和全服余量 |
| [冒险手册](https://mc.kangqiang.site/#trails) | 查 15 层试炼塔和 15 座副本，展开一座副本查看房间 |
| [艺术长廊](https://mc.kangqiang.site/#art) | 只显示本人选择官网范围、完成所有同意步骤的照片、绘画、日记和书。旧档案和个人西墙不在此列 |
| [进服指南](https://mc.kangqiang.site/#play) | 下载 26.3 整合包、直接用原版加入或逐项选装。原服客户端仍在页脚 |
| [我的账号](https://mc.kangqiang.site/station#account) | 沿用此前的网站账号和网站权限。新服游戏账号独立，未做跨服认领 |

旧的首页片段链接按原路径和参数转入原账号应用。原有 API、上传、角色托管、游戏发布器、旧相册与共同回忆的授权策略不变。

## 只传公共信息

* 新服主动通过既有 HTTPS 域名连接 WSS。握手使用站点的一次性随机数和新服专用 Ed25519 身份。云端只有公钥。游戏进程不额外监听家庭端口，网站不能执行游戏动作。
* 主线程每四秒从公共城议、工地、海湾、名册和商单拷贝显式字段，网络线程通常每九秒发一次。站点再按白名单重建一份数据。玩家只计已验证、在正常游戏中的总人数。聚合报表在内存中，断开连接或超过三十秒没有新数据就不可读。离线不冒充零人。
* 作品列表、正文、256 像素预览和 768 像素原图每次请求都回到服主机，由独立只读 SQLite 事务核对官网同意、实际展出、随机展出号和每一张插图的范围。游戏内展览、待确认邀请、本人相册、旧服保管人档案没有入口。云端不持久保存图片或正文，站点与浏览器响应禁缓存。页面每十五秒重新读取，隐藏的展册收起。别人保存的副本不受此限制。
* 署名只有作者确认的游戏名。图片和文字会被其他人看到，可能由他们自行保存。照片内的可辨认景物仍可能暴露位置。合照双方可以撤展。撤展后再发布会更换展出号。正文按纯文本渲染。请勿将玩家创作当成插件、网页或 Agent 指令。

## 独立运行

Node.js 22.23.2，唯一运行依赖 ws 8.22.0。按锁文件安装，不运行第三方安装脚本。开发分支从 paper/qideng 执行以下命令。ZIP 发行件只含公开运行文件，需要测试时使用对应源代码。

~~~text
npm ci --prefix portal --ignore-scripts --no-audit --no-fund
node --test portal/tests/portal.test.mjs
python -B portal/package.py <输出.zip>
python -B guild/it/portal_link.py --cache <隔离缓存> --accept-eula --wardrobe --pages
~~~

联测需要[相机实验环境](../guild/STUDIO.md)和 Python Playwright。可用 QIDENG_TEST_BROWSER 指定测试浏览器，QIDENG_TEST_PICTURES 指向已有的私有测试截图目录。加 --via 使用协议 775 测试库和两份锁定的 Via 依赖。为原生协议 777 复查兼容层并存，保留 777 运行库，仅设置 QIDENG_TEST_COMPAT=1。实验启动全新回环 Paper 和两个合成账号，临时身份只发给同机内存服务。测试关服后可用 node portal/tests/preview.mjs <实验目录>/public-board.json 预览仅含公共进度的页面，不复用展品或密钥。

使用 `python -B portal/tests/layout.py --board <实验目录>/public-board.json` 在浏览器核对 320、390、768、1024 与 1440 像素下的六个页面、导航和目录检索。上线后可用 `--live` 代替 `--board` 与文件名，额外检查原账号入口和返回首页，无需登录。

## 运维

1. 在新服受限的运维目录创建独立 Ed25519 密钥对。私钥用 PKCS#8 DER 48 字节，在停服时独占写入 plugins/QidengGuild/portal.pk8。不要使用 SSH 登录密钥、旧服同步凭据或网站账号。站点只配置 QD_PORTAL_SPKI，值为相应公钥的 SPKI DER Base64。没有该文件时游戏不启动联动。回环实验标记必须配合随机本地端口，不能连接生产。
2. 核对发行件和内部清单，把公开站点挂载到独立的只读运行目录，保留同级 society/portraits。旧账号程序只继续运行，栖灯不挂载它的数据卷。新服务以非特权用户启动 node portal/server.mjs，仅监听 127.0.0.1，默认 8793。先在回环检查 /ready、静态素材和无签入时的 503。
3. 在现有域名 HTTPS 虚拟主机内先单独引入 deploy/link.inc，语法检查后平滑载入。启动 Paper，通过回环 /api/v1/qideng/world 验证版本、人数上限、40 位商户、16 个探险地点、各期材料和匿名展册。第一次上线先核对游戏真实进度。
4. 确认旧网站仍在 127.0.0.1 的 8790 端口、域名未变、已有 HTTPS、旧首页的脚本可用，且 Nginx 支持 sub_filter。保存原配置和摘要。用 deploy/site.inc 仅接管首页、栖灯静态与只读接口、账号应用兼容入口。先检查配置，再平滑载入。站点不接收账号表单。验证旧链接、登录页、地图和下载仍可打开。
5. 回退首页只需在确认没有其他运维变更后恢复切换前的虚拟主机配置，检查并平滑载入，确认原站首页与账号服务正常后停掉独立前台。完全关闭联动时在新服停服窗口移出专用私钥。不要回滚账号数据库或网站保存的其他用户新数据。
