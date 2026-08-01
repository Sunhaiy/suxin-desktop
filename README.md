<div align="center">
  <img src="docs/product-logo.png" width="120" alt="SuXin Desktop Logo" />
  <h1>SuXin Desktop</h1>
  <p>集音乐、活动记录、备忘、动态壁纸、快捷面板和网络代理于一体的 Windows 桌面工具。</p>
</div>

## 应用截图

![SuXin Desktop 网络代理界面](docs/app-screenshot.jpg)

## 主要功能

- 本地音乐播放、媒体键控制、歌词与播放列表
- 活动时间、键鼠使用和应用切换统计
- 快速备忘与时间线管理
- 本地及在线动态壁纸
- `Ctrl + Space` 全局快捷面板
- Hysteria2 与 VLESS Reality 网络代理、订阅链接及节点 URI 导入
- 从正在运行的软件列表中多选应用，直接设置走代理、直连或跟随默认
- 系统代理、TUN 模式、节点测速和实时连接查看

## 安装

在 [Releases](https://github.com/Sunhaiy/suxin-desktop/releases) 下载最新的 `SuXin Desktop-*-x64-setup.exe`，运行安装程序即可。

支持 Windows 10/11 x64。当前安装包尚未进行商业代码签名，Windows SmartScreen 可能在首次运行时显示提示。

## 本地开发

需要 Node.js 20 或更高版本。

```bash
npm install
npm run dev
```

常用命令：

```bash
npm run build  # 构建应用
npm run dist   # 生成 Windows NSIS 安装包
```

安装包输出到 `dist-electron/`。代理核心与规则文件位于 `resources/`，构建时会一同打包。

## 数据存储

应用优先在项目或安装目录可写的位置保存音乐、活动记录、备忘和代理配置；无法写入时使用 Electron 的用户数据目录。代理订阅凭据通过 Electron `safeStorage` 加密后保存。
