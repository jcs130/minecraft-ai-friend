# Folkways 9c4de81 路网清理

这个目录只包含离线构建工具和回归测试。请使用本地获得的 Folkways Core NeoForge 1.21.1 原包和对应 Youer 服务端依赖。需要 Windows、PowerShell 7.4 或更高版本、JDK 21 及 ASM 9.10.1。

在本目录执行下列命令。将三个参数指向本机的原包、依赖根目录和 JDK 工具目录。

```powershell
./build-and-test.ps1 -InputJar $OriginalCoreJar -Libraries $ServerLibraries -JdkBin $JdkTools
```

输出位于新的 build/candidate 目录。脚本不会启动服务或写入 mods，不覆盖已有构建目录。完整产物须包含所有 3,661 项。仅 EdgeTerrain.class 发生变动。原包和候选继续使用同一模组 ID 和版本，不能同时装入。

| 校验对象 | SHA-256 |
|---|---|
| 9c4de81 原包 | 30bfb73a7953397c86ac51b3845fa8501afc170dfcef34260f81fccd33d23118 |
| 本次验证的包 | 58f20af050cb0efca601a28e10dcc552dacd7a7325273322ab0e41e2d69646c6 |

旧路段清理时可能已找不到整个分区，或分区中的单格反向索引。仅跳过不存在的那一格，继续清理其余格，保留共享路段并登记新路径。原生 Waypoints.link → track 用例在原版精确重现两处空指针，在修复包验证完整、两种缺失和混合缺失四种情形，同时检查重复追踪、dirty、retireTerrain 与 sync。另有四个直接移除检查。

本次仅修复清理过程。首次发生索引不一致的条件尚未从日志证实。原包升级时要用新版本源码重新复核，并在上游已修时撤下这个补丁。
