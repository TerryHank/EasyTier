# EasyTier GUI：静默登录自启与自动组网

这是 TerryHank 基于官方最新源码补回桌面自启功能的非官方构建，GUI 版本为 2.7.1-autostart.1。

上游基线：EasyTier/EasyTier main，提交 0fa443bc4bda7d645afd2bd93bd2650e13a60cac（2026-12-21）。行为参考官方 v2.4.5 的 GUI 自启动流程。保留上游 LGPL-3.0 许可证，组网核心与协议没有为此功能做修改。

## 使用

1. 使用安装包升级，或将便携包完整解压到固定目录。程序与 DLL、驱动文件应放在一起。
2. 正常启动 GUI，同意 Windows 管理员授权。使用“普通模式”，运行一次你希望以后自动启动的网络。
3. 在窗口底部菜单点击“开机静默启动并自动组网”。多个已启用网络均可记住。
4. 下次登录当前 Windows 账户后，GUI 在后台启动，恢复记住的网络；点击托盘图标可显示窗口。

成功停止、禁用或删除的网络会从自启列表移除。退出 GUI 会保留记忆。手动双击打开 GUI 时显示窗口，不自动恢复网络。没有记忆时不会擅自启动所有保存的网络，先运行一次所需网络即可。

通过“关闭开机静默启动与自动组网”可撤销登录启动。旧版 CMD 创建且有明确来源标记的登录任务会在新任务注册并校验后停用，原始备份仍保留。移动便携版目录后请关闭并重新开启自启动。

此功能在用户登录后生效。登录前自动联网仍使用原有服务模式。安装设置时需要当前账户的管理员权限；计划任务以最高权限启动，后续登录无需再次确认 UAC。

保留官方应用标识 com.kkrainbow.easytier，以复用已有 GUI 配置。升级前可用 GUI 导出 TOML 留存备份。新版上游的其他配置迁移要求见官方 2.7.x 发布说明。

## 构建与验证

Windows x64：Rust 1.95（MSVC）、Node.js 22、pnpm 11.25、protoc 35.1、Visual Studio C++ Build Tools、Windows SDK。

先在仓库根目录安装依赖：

```text
pnpm --filter easytier-gui... install --frozen-lockfile
pnpm --dir tauri-plugin-vpnservice build
pnpm --dir easytier-gui exec vitest run --config vitest.autostart.config.ts
```

从 easytier/third_party/x86_64 复制 DLL 与 SYS 文件到 easytier-gui/src-tauri 后：

```text
pnpm --dir easytier-gui exec tauri build --target x86_64-pc-windows-msvc --bundles nsis --ci -- --locked
```

完整构建、Rust 参数分流测试、真实 Windows 任务开关、隔离 WebView 配置下的双网络恢复和普通启动测试见 .github/workflows/windows-autostart.yml。集成测试的临时调试端口仅对测试子进程设置，发布程序不启用调试端口。

构建包未使用官方代码签名；发布时须提供 SHA256SUMS。CI 检查登录启动参数对应行为，不代替实体机器的重启与真实对端连通验收。
