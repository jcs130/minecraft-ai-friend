# 栖灯云城核心

从仓库根目录进入 `paper/qideng`。用 Python 3.10+ 和 JDK 25，设置 `JAVA_HOME` 或将 java、javac 放进 PATH。

```sh
python -B build.py
python -B core/it/lab.py --accept-eula
```

第二条仅供已同意 [Minecraft EULA](https://aka.ms/MinecraftEULA) 的测试者使用。脚本只创建新的回环测试服，随机端口，关闭公网、RCON 和远程管理入口，控制台走子进程管道。测试身份使用未认证的原版 777 协议，绝不要把离线测试配置用于对外服务。普通玩家无需安装模组。等待两轮登录、指令、停服完成，检查 `PASS`。协议探针无法验证图形界面、正版认证及真人操作。

构建脚本从 Paper 26.3 #277 包内提取 API 和编译依赖，不引用服务端内部类，不需要安装 Gradle。两条命令均可加 `--cache <独立目录>`，默认使用此目录下的 `.lab/`。首次下载并核验锁定的 Paper 和 Mojang JAR，也可自行预置同名文件。产物在 `core/build/qideng-core.jar`。二进制、世界和本机日志不入库。
