# 女仆玩家皮肤预设

把服务器已经选用的 SkinsRestorer 玩家皮肤放在原生女仆的外观目录里。适用于现代 64×64 皮肤，保留普通和细手臂以及皮肤的第二层纹理。模型使用车万女仆的原生走路和持物骨骼，玩家可以在原有外观菜单中给自己的女仆选择。外观切换沿用角色本有的 UUID、物品、职业、跟随和语音设置。

```powershell
python paper/integrations/touhou-maids/tools/build-player-skin-pack.py `
  --skin-directory E:/MC/server/plugins/SkinsRestorer/skins `
  --preset 'afu_flower_girl=花间少女' `
  --preset 'afu_anime_boy=动漫少年' `
  --output qiandengji-player-skins-1.0.0.zip
```

## 验收与发布

- 私有测试先把同一 ZIP 加到隔离服和 NeoForge 客户端的 `tlm_custom_pack`，用测试女仆从现有外观切换到两个预设，核对实体身份、皮肤、动作、语音与物品交互，再切回原外观。
- 对外分发沿用现有 `ClientPackDownloadUrls` 流程。发布前核对皮肤分发来源，使用相同 ZIP 与摘要。仍保留原有女仆模型目录及玩家当前选择。
- Java 原版客户端当前显示服务器的实体投影。基岩版使用 Geyser 的女仆模型包。两条入口的玩家皮肤显示需要各自验证，以上 ZIP 提供 NeoForge 原生外观。

Citizens 的玩家外形可以用于居民。女仆的主人右键菜单、物品交互、语音和技能仍以原实体为准。若为原版客户端加玩家外形，需在兼容协议保留原实体 ID 和右键路由，并实测语音定位、交互和重连时的显示清理。
